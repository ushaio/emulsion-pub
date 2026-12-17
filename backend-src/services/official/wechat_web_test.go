package official

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestParseWeChatHome(t *testing.T) {
	html := `<!doctype html><script>var data = { t: "TOKEN_ABC", user_name: "gh_123", nick_name: "我的号" };</script>`
	token, userName, nickName, ok := ParseWeChatHome(html)
	if !ok {
		t.Fatal("expected ok=true")
	}
	if token != "TOKEN_ABC" || userName != "gh_123" || nickName != "我的号" {
		t.Fatalf("unexpected parse: %q %q %q", token, userName, nickName)
	}
}

func TestParseWeChatHome_NotLoggedIn(t *testing.T) {
	if _, _, _, ok := ParseWeChatHome("<html>请扫码登录</html>"); ok {
		t.Fatal("expected ok=false for login page")
	}
}

func TestParseWeChatHome_TokenButNoUserName(t *testing.T) {
	// 登录页里可能也有 `t: "..."` 之类的片段，但没有 user_name——不能算已登录。
	if _, _, _, ok := ParseWeChatHome(`<script>var x = { t: "abc" };</script>`); ok {
		t.Fatal("expected ok=false when user_name missing")
	}
	if _, _, _, ok := ParseWeChatHome(`<script>var x = { t: "abc", user_name: "" };</script>`); ok {
		t.Fatal("expected ok=false when user_name empty")
	}
}

func TestBuildWeChatDraftForm(t *testing.T) {
	form := BuildWeChatDraftForm("TK", WeChatWebArticle{Title: "标题", ContentHTML: "<p>正文</p>"})
	if form.Get("title0") != "标题" || form.Get("content0") != "<p>正文</p>" || form.Get("token") != "TK" {
		t.Fatalf("unexpected form: %v", form)
	}
}

func TestWechatPublishedJSONPage(t *testing.T) {
	page, err := extractWeChatPublishPage(`{"base_resp":{"ret":0},"publish_page":"{\"total_count\":0,\"publish_list\":[]}"}`)
	if err != nil || page != `{"total_count":0,"publish_list":[]}` {
		t.Fatalf("page=%s err=%v", page, err)
	}
}

func TestListPublishedRecordEncoding(t *testing.T) {
	plain := `{"appmsgex":[{"appmsgid":7,"title":"标题含 &quot; 和 &","link":"https://example.org/?a=1&b=2"}]}`
	escaped := `{&quot;appmsgex&quot;:[{&quot;appmsgid&quot;:7,&quot;title&quot;:&quot;标题含 &amp;quot; 和 &amp;&quot;,&quot;link&quot;:&quot;https://example.org/?a=1&amp;b=2&quot;}]}`
	for _, tc := range []struct {
		name   string
		record string
	}{{"json", plain}, {"html", escaped}, {"malformed", `{&quot;appmsgex&quot;:`}} {
		t.Run(tc.name, func(t *testing.T) {
			page, err := json.Marshal(map[string]any{"total_count": 1, "publish_list": []map[string]string{{"publish_info": tc.record}}})
			if err != nil {
				t.Fatal(err)
			}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if tc.name == "json" {
					json.NewEncoder(w).Encode(map[string]any{"base_resp": map[string]int{"ret": 0}, "publish_page": string(page)})
					return
				}
				fmt.Fprintf(w, "<script>var publish_page = %s;</script>", page)
			}))
			defer server.Close()
			client := WeChatWebClient{BaseURL: server.URL, HTTP: server.Client()}
			items, err := client.ListPublished(context.Background(), WeChatWebSession{Token: "fixture", Cookies: map[string]string{"sid": "fixture"}}, 0, 20)
			if tc.name == "malformed" {
				if err == nil {
					t.Fatal("accepted incomplete publication record")
				}
				return
			}
			if err != nil || len(items) != 1 || items[0].AppMsgID != 7 || items[0].Title != "标题含 &quot; 和 &" || items[0].Link != "https://example.org/?a=1&b=2" {
				t.Fatalf("items=%+v err=%v", items, err)
			}
		})
	}
}

func TestUpdateWechatWebDraftStaleID(t *testing.T) {
	for _, tc := range []struct {
		name     string
		body     string
		appMsgID string
		stale    bool
	}{
		{"update 320002", `{"base_resp":{"ret":320002}}`, "987", true},
		{"update 320003", `{"base_resp":{"ret":"320003"}}`, "987", true},
		{"create 320003 is not stale", `{"base_resp":{"ret":320003}}`, "", false},
		{"update other ret", `{"base_resp":{"ret":200002}}`, "987", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Write([]byte(tc.body))
			}))
			client := &WeChatWebClient{BaseURL: server.URL, HTTP: server.Client()}
			_, err := client.PublishDraft(context.Background(), WeChatWebSession{Token: "fixture", Cookies: map[string]string{"session": "fixture"}},
				WeChatWebArticle{AppMsgID: tc.appMsgID, Title: "标题"})
			server.Close()
			if err == nil {
				t.Fatal("expected error")
			}
			if IsWeChatDraftStale(err) != tc.stale {
				t.Fatalf("stale=%v, want %v (err=%v)", IsWeChatDraftStale(err), tc.stale, err)
			}
		})
	}
}

func draftListFixture() string {
	return `{"base_resp":{"ret":0},"app_msg_info":{` +
		`"file_cnt":{"draft_count":2,"app_msg_cnt":1,"app_msg_sent_cnt":1,"img_cnt":3,"total":4},` +
		`"item":[` +
		`{"app_id":100002263,"title":"旧草稿","img_url":"https://example.org/cover.jpg","update_time":"1796000000","multi_item":[{"title":"旧草稿"}]},` +
		`{"app_id":"100002343","title":"","create_time":"1796000100","multi_item":[{"title":"新草稿"}]}` +
		`],"next_offset":0,"search_cnt":0}}`
}

func TestListWechatDrafts(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if q.Get("action") != "list" || q.Get("type") != "77" || q.Get("item_show_type") != "0" {
			t.Errorf("unexpected draft list query: %s", r.URL.RawQuery)
		}
		if q.Get("query") != "" {
			t.Errorf("list request should not search: %s", r.URL.RawQuery)
		}
		if r.Header.Get("X-Requested-With") != "XMLHttpRequest" || !strings.Contains(r.Header.Get("Referer"), "action=list_card") {
			t.Errorf("unexpected draft list headers: %+v", r.Header)
		}
		w.Write([]byte(draftListFixture()))
	}))
	defer server.Close()
	client := &WeChatWebClient{BaseURL: server.URL, HTTP: server.Client()}
	session := WeChatWebSession{Token: "fixture", Cookies: map[string]string{"session": "fixture"}}

	drafts, total, err := client.ListDrafts(context.Background(), session, 0, 10)
	if err != nil || total != 2 || len(drafts) != 2 {
		t.Fatalf("drafts=%+v total=%d err=%v", drafts, total, err)
	}
	if drafts[0].AppMsgID != 100002263 || drafts[0].Title != "旧草稿" || drafts[0].UpdateTime != 1796000000 ||
		drafts[0].Cover != "https://example.org/cover.jpg" || drafts[0].ItemCount != 1 {
		t.Fatalf("unexpected first draft: %+v", drafts[0])
	}
	if drafts[1].AppMsgID != 100002343 || drafts[1].Title != "新草稿" || drafts[1].UpdateTime != 1796000100 {
		t.Fatalf("unexpected second draft: %+v", drafts[1])
	}

	exists, draft, err := client.DraftExists(context.Background(), session, "100002343")
	if err != nil || !exists || draft.AppMsgID != 100002343 {
		t.Fatalf("exists=%v draft=%+v err=%v", exists, draft, err)
	}
	exists, _, err = client.DraftExists(context.Background(), session, "999")
	if err != nil || exists {
		t.Fatalf("missing draft exists=%v err=%v", exists, err)
	}
}

func TestSearchWechatDrafts(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if q.Get("action") != "list" || q.Get("type") != "77" || q.Get("query") != "编辑器测试" || q.Get("isFromOldMsg") != "" {
			t.Errorf("unexpected draft search query: %s", r.URL.RawQuery)
		}
		w.Write([]byte(`{"base_resp":{"ret":0},"app_msg_info":{` +
			`"file_cnt":{"draft_count":26},` +
			`"item":[{"app_id":100002185,"title":"编辑器测试","update_time":"1796000000","multi_item":[{"title":"编辑器测试"}]}],` +
			`"next_offset":20,"search_cnt":1}}`))
	}))
	defer server.Close()
	client := &WeChatWebClient{BaseURL: server.URL, HTTP: server.Client()}
	session := WeChatWebSession{Token: "fixture", Cookies: map[string]string{"session": "fixture"}}

	page, err := client.SearchDrafts(context.Background(), session, " 编辑器测试 ", 0, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Items) != 1 || page.Items[0].Title != "编辑器测试" || page.Items[0].AppMsgID != 100002185 {
		t.Fatalf("unexpected search items: %+v", page.Items)
	}
	if page.DraftCount != 26 || page.SearchCount != 1 || page.NextOffset != 20 {
		t.Fatalf("unexpected search page: %+v", page)
	}
}

func TestUpdateWechatWebDraft(t *testing.T) {
	for _, test := range []struct {
		body    string
		success bool
	}{
		{`{"base_resp":{"ret":0}}`, true}, {`{"appMsgId":"987"}`, true},
		{`{"appMsgId":"111"}`, false}, {`{}`, false}, {`{"ret":-1}`, false},
	} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Query().Get("sub") != "update" || r.FormValue("AppMsgId") != "987" ||
				r.FormValue("fileid0") != "42" || r.FormValue("cdn_url0") != "https://example.org/cover" ||
				r.FormValue("cdn_url_back0") != r.FormValue("cdn_url0") || r.FormValue("show_cover_pic0") != "0" {
				t.Error("草稿更新请求的编号或封面不正确")
			}
			w.Write([]byte(test.body))
		}))
		client := &WeChatWebClient{BaseURL: server.URL, HTTP: server.Client()}
		id, err := client.PublishDraft(context.Background(), WeChatWebSession{Token: "fixture", Cookies: map[string]string{"session": "fixture"}},
			WeChatWebArticle{AppMsgID: "987", Title: "更新", CoverThumbMediaID: "42", CoverCDNURL: "https://example.org/cover"})
		server.Close()
		if (err == nil) != test.success || (test.success && id != "987") {
			t.Fatalf("response %s: id=%s err=%v", test.body, id, err)
		}
	}
}

func TestWeChatDraftUsesEnteredDigest(t *testing.T) {
	for digest, auto := range map[string]string{"": "1", "这家循环商店的故事": "0"} {
		form := BuildWeChatDraftForm("fixture", WeChatWebArticle{Digest: digest, Author: "作者"})
		if form.Get("digest0") != digest || form.Get("auto_gen_digest0") != auto || form.Get("author0") != "作者" {
			t.Fatalf("unexpected author or digest settings: %v", form)
		}
	}
}

func TestPublishDraft_Success(t *testing.T) {
	var gotTitle, gotToken, gotCookie, gotOrigin string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/cgi-bin/operate_appmsg" {
			t.Errorf("unexpected path: %s", r.URL.Path)
		}
		if r.URL.Query().Get("sub") != "create" || r.URL.Query().Get("type") != "77" {
			t.Errorf("unexpected query: %s", r.URL.RawQuery)
		}
		gotToken = r.URL.Query().Get("token")
		gotOrigin = r.Header.Get("Origin")
		if c, err := r.Cookie("slave_sid"); err == nil {
			gotCookie = c.Value
		}
		_ = r.ParseForm()
		gotTitle = r.PostFormValue("title0")
		_, _ = w.Write([]byte(`{"appMsgId":"1234567890","base_resp":{"ret":"0","err_msg":"ok"},"ret":"0"}`))
	}))
	defer server.Close()

	client := &WeChatWebClient{HTTP: server.Client(), BaseURL: server.URL}
	session := WeChatWebSession{Token: "TK", Cookies: map[string]string{"slave_sid": "SID"}}
	id, err := client.PublishDraft(context.Background(), session, WeChatWebArticle{Title: "标题", ContentHTML: "<p>正文</p>"})
	if err != nil {
		t.Fatalf("publish failed: %v", err)
	}
	if id != "1234567890" {
		t.Fatalf("unexpected appMsgId: %q", id)
	}
	if gotTitle != "标题" || gotToken != "TK" || gotCookie != "SID" || gotOrigin == "" {
		t.Fatalf("request not built as expected: title=%q token=%q cookie=%q origin=%q", gotTitle, gotToken, gotCookie, gotOrigin)
	}
}

func TestPublishDraft_RetError(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"base_resp":{"ret":200003,"err_msg":"invalid token"}}`))
	}))
	defer server.Close()
	client := &WeChatWebClient{HTTP: server.Client(), BaseURL: server.URL}
	session := WeChatWebSession{Token: "TK", Cookies: map[string]string{"a": "b"}}
	if _, err := client.PublishDraft(context.Background(), session, WeChatWebArticle{Title: "t"}); err == nil {
		t.Fatal("expected error on non-zero ret")
	}
}

func TestCheckAuth(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, err := r.Cookie("slave_sid"); err != nil {
			t.Errorf("cookie not forwarded")
		}
		_, _ = w.Write([]byte(`<script>var d={ t: "NEW_TOKEN", user_name: "gh_x", nick_name: "号" };</script>`))
	}))
	defer server.Close()
	client := &WeChatWebClient{HTTP: server.Client(), BaseURL: server.URL}
	got, err := client.CheckAuth(context.Background(), WeChatWebSession{Cookies: map[string]string{"slave_sid": "S"}})
	if err != nil {
		t.Fatalf("checkauth: %v", err)
	}
	if got.Token != "NEW_TOKEN" || got.UserName != "gh_x" {
		t.Fatalf("unexpected session: %+v", got)
	}
}

func TestWechatHomeDistinguishesLoginFromUnknown(t *testing.T) {
	for _, tc := range []struct {
		name    string
		status  int
		body    string
		expired bool
	}{
		{"changed layout", 200, "<main>控制台</main>", false},
		{"upstream unavailable", 503, "temporary error", false},
		{"access restricted", 403, "verification required", false},
		{"login required", 401, "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer server.Close()
			client := &WeChatWebClient{HTTP: server.Client(), BaseURL: server.URL}
			_, err := client.CheckAuth(context.Background(), WeChatWebSession{})
			if err == nil || errors.Is(err, ErrWeChatNotLoggedIn) != tc.expired {
				t.Fatalf("unexpected login verdict: %v", err)
			}
		})
	}
}

func TestWechatAccountRequestUsesCurrentBrowserSession(t *testing.T) {
	currentAccount := "first"
	var drafts int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/":
			if r.Header.Get("Cookie") != "" {
				t.Error("forwarded stored cookies")
			}
			_, _ = fmt.Fprintf(w, `<script>var d={t:"current",user_name:"%s"}</script>`, currentAccount)
		case "/cgi-bin/operate_appmsg":
			drafts++
			if r.URL.Query().Get("token") != "current" {
				t.Error("draft did not use the verified session")
			}
			_, _ = w.Write([]byte(`{"appMsgId":"123"}`))
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
		}
	}))
	defer server.Close()
	base := &WeChatWebClient{BaseURL: server.URL}
	calls := 0
	client := base.WithAccountRequest(func(req *http.Request) (*http.Response, error) {
		calls++
		return server.Client().Do(req)
	})
	session, err := client.CheckAuth(context.Background(), WeChatWebSession{})
	if err != nil || session.UserName != currentAccount || len(session.Cookies) != 0 {
		t.Fatal("could not verify the current partition")
	}
	id, err := client.PublishDraft(context.Background(), session, WeChatWebArticle{Title: "fixture", ContentHTML: "<p>fixture</p>"})
	if err != nil || id != "123" || calls != 2 || drafts != 1 {
		t.Fatalf("calls=%d drafts=%d err=%v", calls, drafts, err)
	}
}

func TestSessionStore_EncryptedRoundTrip(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "wechat-web-session.json")
	store := NewWeChatWebSessionStoreAt(path)

	session := WeChatWebSession{Token: "SECRET_TOKEN", Cookies: map[string]string{"slave_sid": "SECRET_SID"}, NickName: "号"}
	if err := store.Save(session); err != nil {
		t.Fatalf("save: %v", err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if strings.Contains(string(raw), "SECRET_TOKEN") || strings.Contains(string(raw), "SECRET_SID") {
		t.Fatal("session stored in plaintext — encryption not applied")
	}
	loaded, ok := store.Load()
	if !ok || loaded.Token != "SECRET_TOKEN" || loaded.Cookies["slave_sid"] != "SECRET_SID" {
		t.Fatalf("roundtrip mismatch: ok=%v %+v", ok, loaded)
	}
	if err := store.Clear(); err != nil {
		t.Fatalf("clear: %v", err)
	}
	if _, ok := store.Load(); ok {
		t.Fatal("expected empty after clear")
	}
}

// 同一台机器上多个公众号账号必须各自持有一份会话，且互不影响——
// 这是「所有平台多账号」在会话层的底座（每个账号一条密文，键是账号 ID）。
func TestWeChatWebSessionVault_MultiAccount(t *testing.T) {
	dir := t.TempDir()
	vault := NewWeChatWebSessionVaultAt(filepath.Join(dir, "wechat-web-sessions.json"))

	a := WeChatWebSession{Token: "TOKEN_A", Cookies: map[string]string{"slave_sid": "SID_A"}, NickName: "A号"}
	b := WeChatWebSession{Token: "TOKEN_B", Cookies: map[string]string{"slave_sid": "SID_B"}, NickName: "B号"}
	if err := vault.SaveFor("acc_a", a); err != nil {
		t.Fatalf("save a: %v", err)
	}
	if err := vault.SaveFor("acc_b", b); err != nil {
		t.Fatalf("save b: %v", err)
	}

	gotA, ok := vault.LoadFor("acc_a")
	if !ok || gotA.Token != "TOKEN_A" || gotA.Cookies["slave_sid"] != "SID_A" {
		t.Fatalf("account a mismatch: ok=%v %+v", ok, gotA)
	}
	gotB, ok := vault.LoadFor("acc_b")
	if !ok || gotB.Token != "TOKEN_B" || gotB.Cookies["slave_sid"] != "SID_B" {
		t.Fatalf("account b mismatch: ok=%v %+v", ok, gotB)
	}
	if _, ok := vault.LoadFor("acc_missing"); ok {
		t.Fatal("unknown account must not resolve to another account's session")
	}
	if all := vault.List(); len(all) != 2 {
		t.Fatalf("expected 2 sessions, got %d", len(all))
	}

	// 清一个账号不能动到另一个。
	if err := vault.ClearFor("acc_a"); err != nil {
		t.Fatalf("clear a: %v", err)
	}
	if _, ok := vault.LoadFor("acc_a"); ok {
		t.Fatal("account a should be gone")
	}
	if gotB, ok := vault.LoadFor("acc_b"); !ok || gotB.Token != "TOKEN_B" {
		t.Fatalf("account b must survive clearing a: ok=%v %+v", ok, gotB)
	}
}

// 单账号时代的文件要能迁到账号键下，且迁移后原文件被清掉（不重复迁移）。
func TestWeChatWebSessionVault_AdoptLegacy(t *testing.T) {
	dir := t.TempDir()
	legacy := NewWeChatWebSessionStoreAt(filepath.Join(dir, "wechat-web-session.json"))
	if err := legacy.Save(WeChatWebSession{Token: "OLD", Cookies: map[string]string{"slave_sid": "OLD_SID"}, NickName: "旧号"}); err != nil {
		t.Fatalf("save legacy: %v", err)
	}
	vault := NewWeChatWebSessionVaultAt(filepath.Join(dir, "wechat-web-sessions.json"))

	if !vault.AdoptLegacy("acc_legacy", legacy) {
		t.Fatal("expected legacy session to be adopted")
	}
	got, ok := vault.LoadFor("acc_legacy")
	if !ok || got.Token != "OLD" || got.Cookies["slave_sid"] != "OLD_SID" {
		t.Fatalf("adopted session mismatch: ok=%v %+v", ok, got)
	}
	if _, ok := legacy.Load(); ok {
		t.Fatal("legacy file should be cleared after adoption")
	}
	if vault.AdoptLegacy("acc_legacy", legacy) {
		t.Fatal("second adoption should be a no-op")
	}
}
