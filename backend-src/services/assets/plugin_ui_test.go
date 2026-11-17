package assets

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWithinDirectory(t *testing.T) {
	root := filepath.Join("C:", "plugins", "example", "ui")
	cases := []struct {
		name      string
		candidate string
		want      bool
	}{
		{"root itself", root, true},
		{"child", filepath.Join(root, "app.js"), true},
		{"nested child", filepath.Join(root, "assets", "logo.png"), true},
		{"sibling", filepath.Join("C:", "plugins", "example", "dist", "main.js"), false},
		{"parent", filepath.Join("C:", "plugins", "example"), false},
		{"unrelated", filepath.Join("C:", "Windows", "system32"), false},
	}
	for _, testCase := range cases {
		if got := withinDirectory(root, testCase.candidate); got != testCase.want {
			t.Errorf("%s: withinDirectory(%q, %q) = %v, want %v", testCase.name, root, testCase.candidate, got, testCase.want)
		}
	}
}

func TestResolvePluginUIAssetRejectsEscapes(t *testing.T) {
	root := filepath.Join(t.TempDir(), "ui")
	if err := os.MkdirAll(filepath.Join(root, "assets"), 0o755); err != nil {
		t.Fatalf("prepare ui tree: %v", err)
	}
	inside := filepath.Join(root, "assets", "app.js")
	if err := os.WriteFile(inside, []byte("void 0"), 0o644); err != nil {
		t.Fatalf("write asset: %v", err)
	}
	outside := filepath.Join(filepath.Dir(root), "main.js")
	if err := os.WriteFile(outside, []byte("void 0"), 0o644); err != nil {
		t.Fatalf("write outside asset: %v", err)
	}

	if _, ok := resolvePluginUIAsset(root, inside); !ok {
		t.Error("asset inside the ui tree must be served")
	}
	// The handler joins root and the URL path, so a traversal attempt arrives
	// here already resolved; containment must still hold.
	if _, ok := resolvePluginUIAsset(root, outside); ok {
		t.Error("asset outside the ui tree must be refused")
	}
	if _, ok := resolvePluginUIAsset(root, root); ok {
		t.Error("a directory must be refused")
	}
	if _, ok := resolvePluginUIAsset(root, filepath.Join(root, "missing.js")); ok {
		t.Error("a missing file must be refused")
	}

	link := filepath.Join(root, "linked.js")
	if err := os.Symlink(outside, link); err != nil {
		t.Skipf("symlinks unavailable on this platform: %v", err)
	}
	if _, ok := resolvePluginUIAsset(root, link); ok {
		t.Error("a symlink must be refused even when it points inside the tree")
	}
}

func TestPluginUIAssetTypeAllowlist(t *testing.T) {
	for _, extension := range []string{".html", ".css", ".js", ".mjs", ".svg", ".woff2", ".json"} {
		if _, ok := pluginUIAssetTypes[extension]; !ok {
			t.Errorf("expected %s to be servable", extension)
		}
	}
	// A UI package must not double as a delivery channel for executable code.
	for _, extension := range []string{".node", ".exe", ".dll", ".so", ".wasm", ".zip", ".map", ""} {
		if contentType, ok := pluginUIAssetTypes[extension]; ok {
			t.Errorf("expected %s to be refused, got %q", extension, contentType)
		}
	}
}

func TestPluginUIContentSecurityPolicyDeniesNetwork(t *testing.T) {
	request := httptest.NewRequest(http.MethodGet, "http://wails.localhost/__plugin-ui/example/ui/index.html", nil)
	policy := pluginUIContentSecurityPolicy(request)
	for _, required := range []string{
		"connect-src 'none'",
		"default-src 'none'",
		"form-action 'none'",
		"object-src 'none'",
		"base-uri 'none'",
		"frame-ancestors http://wails.localhost",
		"script-src 'unsafe-inline' http://wails.localhost",
	} {
		if !strings.Contains(policy, required) {
			t.Errorf("policy is missing %q: %s", required, policy)
		}
	}
	// A sandboxed document has an opaque origin, so 'self' would match nothing
	// and silently break the plugin's own scripts.
	if strings.Contains(policy, "'self'") {
		t.Errorf("policy must not rely on 'self': %s", policy)
	}
}

func TestPluginUIHandlerRejectsUnservableRequests(t *testing.T) {
	handler := NewPluginUIHandler(nil)
	cases := []struct {
		name   string
		method string
		path   string
		status int
	}{
		{"missing plugin segment", http.MethodGet, "/__plugin-ui/", http.StatusNotFound},
		{"missing asset", http.MethodGet, "/__plugin-ui/example", http.StatusNotFound},
		{"traversal segment", http.MethodGet, "/__plugin-ui/example/../main.js", http.StatusNotFound},
		{"dotdot asset", http.MethodGet, "/__plugin-ui/example/..%2Fmain.js", http.StatusNotFound},
		{"disallowed extension", http.MethodGet, "/__plugin-ui/example/ui/plugin.node", http.StatusNotFound},
		{"write method", http.MethodPost, "/__plugin-ui/example/ui/index.html", http.StatusMethodNotAllowed},
	}
	for _, testCase := range cases {
		request := httptest.NewRequest(testCase.method, testCase.path, nil)
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, request)
		if recorder.Code != testCase.status {
			t.Errorf("%s: status = %d, want %d", testCase.name, recorder.Code, testCase.status)
		}
	}
}

// 入口文档必须按 URL 原样返回。标准库的 http.ServeFile 会把任何以 /index.html
// 结尾的请求重定向到它所在的目录（net/http/fs.go 的 `localRedirect(w, r, "./")`），
// 而插件界面的入口正叫 index.html：那样浏览器会转去请求 /__plugin-ui/<pluginId>/，
// 被本处理器按「缺少 asset 段」拒掉，插件窗口里只剩一行 404。
func TestServePluginUIFileServesIndexHTMLWithoutRedirect(t *testing.T) {
	dir := t.TempDir()
	entry := filepath.Join(dir, "index.html")
	if err := os.WriteFile(entry, []byte("<!doctype html><p>plugin ui</p>"), 0o644); err != nil {
		t.Fatalf("write entry: %v", err)
	}

	request := httptest.NewRequest(http.MethodGet, "http://wails.localhost/__plugin-ui/example/index.html", nil)
	recorder := httptest.NewRecorder()
	servePluginUIFile(recorder, request, entry)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200: a redirect here hands the browser the directory URL", recorder.Code)
	}
	if location := recorder.Header().Get("Location"); location != "" {
		t.Errorf("redirected to %q, want the entry document itself", location)
	}
	if body := recorder.Body.String(); !strings.Contains(body, "plugin ui") {
		t.Errorf("body = %q, want the entry document", body)
	}
}
