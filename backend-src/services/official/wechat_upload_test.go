package official

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

var tinyPNG, _ = base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")

func TestUploadImageMaterialRequiresTicket(t *testing.T) {
	c := &WeChatWebClient{BaseURL: "http://127.0.0.1:1"}
	_, err := c.UploadImageMaterial(context.Background(), WeChatWebSession{Token: "t", Cookies: map[string]string{"sid": "1"}}, "https://example.com/a.png")
	if err != ErrWeChatCoverUnavailable {
		t.Fatalf("want ErrWeChatCoverUnavailable, got %v", err)
	}
}

func TestUploadImageMaterialUsesWebFiletransfer(t *testing.T) {
	var gotQuery map[string]string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/cover.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(tinyPNG)
		case r.URL.Path == "/cgi-bin/filetransfer":
			gotQuery = map[string]string{
				"action":    r.URL.Query().Get("action"),
				"f":         r.URL.Query().Get("f"),
				"ticket":    r.URL.Query().Get("ticket"),
				"ticket_id": r.URL.Query().Get("ticket_id"),
				"token":     r.URL.Query().Get("token"),
			}
			if err := r.ParseMultipartForm(4 << 20); err != nil {
				t.Errorf("multipart parse: %v", err)
			} else if _, _, err := r.FormFile("file"); err != nil {
				t.Errorf("missing file field: %v", err)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"base_resp": map[string]any{"ret": 0, "err_msg": "ok"},
				"content":   "MPFILE_123",
				"cdn_url":   "https://mmbiz.qpic.cn/x",
			})
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	c := &WeChatWebClient{HTTP: srv.Client(), BaseURL: srv.URL}
	session := WeChatWebSession{
		Token: "tok", Cookies: map[string]string{"sid": "1"},
		UserName: "gh_user", Ticket: "0123456789abcdef0123456789abcdef01234567", SvrTime: 1700000000,
	}
	material, err := c.UploadImageMaterial(context.Background(), session, srv.URL+"/cover.png")
	if err != nil {
		t.Fatalf("upload: %v", err)
	}
	if material.FileID != "MPFILE_123" || material.CDNURL != "https://mmbiz.qpic.cn/x" {
		t.Fatalf("unexpected material %+v", material)
	}
	if gotQuery["action"] != "upload_material" || gotQuery["f"] != "json" ||
		gotQuery["ticket"] == "" || gotQuery["ticket_id"] != "gh_user" || gotQuery["token"] != "tok" {
		t.Fatalf("unexpected query: %+v", gotQuery)
	}
}

func TestUploadImageMaterialEmptyResponseIsClearError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/cover.png" {
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(tinyPNG)
			return
		}
		w.WriteHeader(http.StatusOK) // 空 body
	}))
	defer srv.Close()

	c := &WeChatWebClient{HTTP: srv.Client(), BaseURL: srv.URL}
	session := WeChatWebSession{
		Token: "tok", Cookies: map[string]string{"sid": "1"},
		UserName: "gh_user", Ticket: "0123456789abcdef0123456789abcdef01234567", SvrTime: 1700000000,
	}
	_, err := c.UploadImageMaterial(context.Background(), session, srv.URL+"/cover.png")
	if err == nil || !strings.Contains(err.Error(), "空响应") {
		t.Fatalf("want empty-response error, got %v", err)
	}
}
