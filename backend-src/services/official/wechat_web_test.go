package official

import (
	"context"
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
