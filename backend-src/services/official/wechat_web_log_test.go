package official

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/services/core"
)

func TestWeChatRequestLogsResultWithoutChangingResponse(t *testing.T) {
	t.Setenv("EMULSION_DATA_DIR", t.TempDir())
	const body = `{"base_resp":{"ret":200013,"err_msg":"频率限制 token=RESPONSE_SECRET"},"content":"PRIVATE_BODY"}`
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, body) }))
	defer server.Close()
	ctx := core.WithWeChatTrace(context.Background(), "request-session", "account", "draft")
	req, _ := http.NewRequestWithContext(ctx, "POST", server.URL+"/cgi-bin/operate_appmsg?sub=create&token=URL_SECRET", strings.NewReader("PRIVATE_ARTICLE"))
	client := &WeChatWebClient{HTTP: server.Client()}
	resp, err := client.doAccount(req, WeChatWebSession{Cookies: map[string]string{"slave_sid": "COOKIE_SECRET"}})
	if err != nil {
		t.Fatal(err)
	}
	got, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	if err := resp.Body.Close(); err != nil {
		t.Fatal(err)
	}
	if string(got) != body {
		t.Fatal("logging changed the response")
	}
	raw, err := os.ReadFile(filepath.Join(config.LogDir(), "wechat.log"))
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`"ret":"200013"`, `"status":200`, `"path":"/cgi-bin/operate_appmsg"`, `"sub":"create"`, `"requestId":`, `"durationMs":`} {
		if !strings.Contains(string(raw), want) {
			t.Fatalf("missing %s: %s", want, raw)
		}
	}
	for _, secret := range []string{"RESPONSE_SECRET", "PRIVATE_BODY", "URL_SECRET", "PRIVATE_ARTICLE", "COOKIE_SECRET"} {
		if strings.Contains(string(raw), secret) {
			t.Fatalf("leaked %s", secret)
		}
	}
}

func TestWeChatRequestLogsStringBusinessCodes(t *testing.T) {
	for _, payload := range []string{`{"base_resp":{"ret":"200013","err_msg":"freq control"}}`, `{"ret":"200013","errmsg":"freq control"}`} {
		t.Run(payload, func(t *testing.T) {
			t.Setenv("EMULSION_DATA_DIR", t.TempDir())
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, payload) }))
			defer server.Close()
			ctx := core.WithWeChatTrace(context.Background(), "search", "account", "search_accounts")
			req, _ := http.NewRequestWithContext(ctx, "GET", server.URL+"/cgi-bin/searchbiz", nil)
			client := &WeChatWebClient{HTTP: server.Client()}
			resp, err := client.doAccount(req, WeChatWebSession{})
			if err != nil {
				t.Fatal(err)
			}
			io.Copy(io.Discard, resp.Body)
			resp.Body.Close()
			raw, err := os.ReadFile(filepath.Join(config.LogDir(), "wechat.log"))
			if err != nil || !strings.Contains(string(raw), "200013") || !strings.Contains(string(raw), "freq control") {
				t.Fatalf("lost business code: %s %v", raw, err)
			}
		})
	}
}
