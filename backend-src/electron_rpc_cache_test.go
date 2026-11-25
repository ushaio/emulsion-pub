package main

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

// 升级后仍显示旧界面的回归点：assets/* 可以长期缓存，但 index.html 与 SPA 兜底
// 必须每次回源，否则装了新包仍会加载旧 index.html 和旧 bundle。
func TestSPAHandlerCacheHeaders(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "index.html"), []byte("<!doctype html><html></html>"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "assets", "app-abc123.js"), []byte("console.log(1)"), 0o644); err != nil {
		t.Fatal(err)
	}

	handler := spaHandler(root)
	cases := []struct {
		path string
		want string
		code int
	}{
		{"/", "no-store", 200},
		// http.FileServer 会把 /index.html 301 到 ./，这是标准行为；
		// 关键是这次响应也带 no-cache，不被缓存。
		{"/index.html", "no-cache", 301},
		{"/assets/app-abc123.js", "public, max-age=31536000, immutable", 200},
		{"/settings", "no-store", 200},
	}
	for _, tc := range cases {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest("GET", tc.path, nil))
		if got := rec.Header().Get("Cache-Control"); got != tc.want {
			t.Errorf("%s Cache-Control = %q，期望 %q", tc.path, got, tc.want)
		}
		if rec.Code != tc.code {
			t.Errorf("%s 状态码 = %d，期望 %d", tc.path, rec.Code, tc.code)
		}
	}
}
