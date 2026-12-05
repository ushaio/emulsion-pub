package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"mo-gallery-desktop/services/official"
)

func TestWechatPublishUsesBoundAccountPartition(t *testing.T) {
	const accountID = "fixture-account"
	vault := official.NewWeChatWebSessionVaultAt(filepath.Join(t.TempDir(), "sessions.json"))
	if err := vault.SaveFor(accountID, official.WeChatWebSession{
		UserName: "bound", Token: "old", Cookies: map[string]string{"fixture": "expired"},
	}); err != nil {
		t.Fatal(err)
	}
	t.Setenv("EMULSION_RPC_TOKEN", "fixture-token")
	currentAccount := "bound"
	bridge := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path != "/wechat-article" || req.Header.Get("X-Wechat-Account") != accountID ||
			req.Header.Get("Authorization") != "Bearer fixture-token" || req.Header.Get("Cookie") != "" {
			t.Error("request did not use the account-scoped browser callback")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		fmt.Fprintf(w, `<script>var d={ t:"fresh",user_name:"%s" };</script>`, currentAccount)
	}))
	defer bridge.Close()
	previous := electronCallbackBase
	electronCallbackBase = bridge.URL
	t.Cleanup(func() { electronCallbackBase = previous })
	controller := wechatWebController{vault: vault, client: &official.WeChatWebClient{BaseURL: "http://127.0.0.1:1"}}
	_, live, err := controller.publishSession(context.Background(), accountID)
	if err != nil || len(live.Cookies) != 0 || live.Token != "fresh" {
		t.Fatalf("could not use the current account session: %v", err)
	}
	currentAccount = "different"
	if client, _, err := controller.publishSession(context.Background(), accountID); client != nil || err == nil {
		t.Fatal("accepted a different official account")
	}
}

func TestWechatPublishArticleLimits(t *testing.T) {
	valid := wechatWebPublishInput{Title: strings.Repeat("图", 32), Author: strings.Repeat("人", 16), Digest: strings.Repeat("字", 120), ContentHTML: strings.Repeat("文", 19999), CoverURL: "https://example.com/cover.jpg"}
	if err := validateWechatArticle(valid, true); err != nil {
		t.Fatal(err)
	}
	for name, change := range map[string]func(*wechatWebPublishInput){
		"title":       func(v *wechatWebPublishInput) { v.Title += "字" },
		"author":      func(v *wechatWebPublishInput) { v.Author += "字" },
		"digest":      func(v *wechatWebPublishInput) { v.Digest += "字" },
		"body":        func(v *wechatWebPublishInput) { v.ContentHTML += "字" },
		"empty body":  func(v *wechatWebPublishInput) { v.ContentHTML = " " },
		"cover":       func(v *wechatWebPublishInput) { v.CoverURL = "" },
		"local cover": func(v *wechatWebPublishInput) { v.CoverURL = "file:///cover" },
	} {
		t.Run(name, func(t *testing.T) {
			v := valid
			change(&v)
			if validateWechatArticle(v, true) == nil {
				t.Fatal("invalid article accepted")
			}
		})
	}
	valid.CoverURL = ""
	if err := validateWechatArticle(valid, false); err != nil {
		t.Fatal(err)
	}
}

func TestWechatDraftImages(t *testing.T) {
	for _, test := range []struct {
		name                string
		denyCover, denyBody bool
	}{
		{name: "shared cover"}, {name: "cover denied", denyCover: true}, {name: "body denied", denyBody: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			var uploads, drafts int
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/cover.png", "/body.png":
					if r.Header.Get("Cookie") != "" {
						t.Error("platform cookie sent to image origin")
					}
					if (r.URL.Path == "/cover.png" && test.denyCover) || (r.URL.Path == "/body.png" && test.denyBody) {
						w.WriteHeader(403)
						return
					}
					_, _ = w.Write([]byte("\x89PNG\r\n\x1a\n"))
				case "/cgi-bin/filetransfer":
					uploads++
					fmt.Fprintf(w, `{"base_resp":{"ret":0},"content":"%d","cdn_url":"https://mmbiz.qpic.cn/%d"}`, uploads, uploads)
				case "/cgi-bin/operate_appmsg":
					drafts++
					if r.FormValue("thumb_media_id0") != "1" {
						t.Error("missing saved cover")
					}
					got := r.FormValue("content0")
					if strings.Count(got, "https://mmbiz.qpic.cn/1") != 2 || !strings.Contains(got, "https://mmbiz.qpic.cn/2") || strings.Contains(got, "127.0.0.1") {
						t.Errorf("body %s", got)
					}
					fmt.Fprint(w, `{"appMsgId":"123"}`)
				default:
					t.Error(r.URL.Path)
				}
			}))
			defer srv.Close()
			client := &official.WeChatWebClient{HTTP: srv.Client(), BaseURL: srv.URL}
			session := official.WeChatWebSession{Token: "fixture", Cookies: map[string]string{"sid": "fixture"}, Ticket: "fixture", UserName: "fixture"}
			body := fmt.Sprintf(`<p>A&amp;B</p><img src="%[1]s/cover.png"><img src="%[1]s/cover.png"><img src="%[1]s/body.png">`, srv.URL)
			var steps []string
			id, err := createWechatArticleDraft(context.Background(), client, session, wechatWebPublishInput{Title: "文章", CoverURL: srv.URL + "/cover.png", ContentHTML: body}, func(stage int, message string) {
				steps = append(steps, fmt.Sprintf("%d:%s", stage, message))
			})
			want := []string{"1:正在上传公众号封面"}
			if !test.denyCover {
				want = append(want, "1:正在处理正文第 1 张图片", "1:正在处理正文第 2 张图片", "1:正在处理正文第 3 张图片")
				if !test.denyBody {
					want = append(want, "2:正在将图文保存到微信草稿箱")
				}
			}
			if strings.Join(steps, "|") != strings.Join(want, "|") {
				t.Fatalf("incorrect publication progress: %v", steps)
			}
			if test.denyCover || test.denyBody {
				if err == nil || !strings.Contains(err.Error(), "403") || drafts != 0 || id != "" {
					t.Fatalf("drafts=%d id=%q err=%v", drafts, id, err)
				}
				return
			}
			if err != nil || drafts != 1 || uploads != 2 || id != "123" {
				t.Fatalf("drafts=%d uploads=%d id=%q err=%v", drafts, uploads, id, err)
			}
		})
	}
}
