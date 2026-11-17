package assets

import (
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

// fakeArticleAssets 用临时文件冒充文章素材源，只关心路径解析与响应语义。
type fakeArticleAssets struct {
	dir string
}

func (f fakeArticleAssets) OpenArticleAsset(key, localName string) (io.ReadSeekCloser, string, fs.FileInfo, error) {
	file, err := os.Open(filepath.Join(f.dir, key, localName))
	if err != nil {
		return nil, "", nil, err
	}
	info, err := file.Stat()
	if err != nil {
		file.Close()
		return nil, "", nil, err
	}
	return file, "image/png", info, nil
}

func TestParseArticleAssetPath(t *testing.T) {
	cases := []struct {
		path string
		key  string
		name string
		ok   bool
	}{
		{path: "/__articles/story_editor_1/entry__a.png", key: "story_editor_1", name: "entry__a.png", ok: true},
		{path: "/__articles/blog_draft_2/%E7%B4%A0%E6%9D%90__%E7%85%A7%E7%89%87.png", key: "blog_draft_2", name: "素材__照片.png", ok: true},
		{path: "/__articles/%E6%96%87%E7%AB%A0--ab12cd/a%20b.png", key: "文章--ab12cd", name: "a b.png", ok: true},
		// 素材名里带字面 % 的文件：编码一次再解一次必须还原成真实文件名
		{path: "/__articles/story_editor_1/entry__50%25off.png", key: "story_editor_1", name: "entry__50%off.png", ok: true},
		// 缺段、空段、特殊段与分隔符都必须被拒绝
		{path: "/__articles/only-key"},
		{path: "/__articles/"},
		{path: "/__articles/key/"},
		{path: "/__articles//name.png"},
		{path: "/__articles/key/../secret"},
		{path: "/__articles/key/..%2F..%2Fsecret"},
		{path: "/__articles/key/sub/dir.png"},
		{path: "/__articles/key/%2Fetc%2Fpasswd"},
		{path: "/__articles/key/%zz.png"},
		{path: "/__local-library/thumbnail/1"},
	}
	for _, tc := range cases {
		key, name, ok := parseArticleAssetPath(tc.path)
		if ok != tc.ok {
			t.Fatalf("parseArticleAssetPath(%q) ok = %v, want %v", tc.path, ok, tc.ok)
		}
		if !tc.ok {
			continue
		}
		if key != tc.key || name != tc.name {
			t.Fatalf("parseArticleAssetPath(%q) = (%q, %q), want (%q, %q)", tc.path, key, name, tc.key, tc.name)
		}
	}
}

func TestArticleAssetHandlerServesAsset(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "story_editor_1")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	body := []byte("png-bytes")
	if err := os.WriteFile(filepath.Join(dir, "entry__a.png"), body, 0o600); err != nil {
		t.Fatal(err)
	}

	handler := NewArticleAssetHandler(fakeArticleAssets{dir: root})
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/__articles/story_editor_1/entry__a.png", nil))

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", recorder.Code)
	}
	if got := recorder.Body.Bytes(); string(got) != string(body) {
		t.Fatalf("body = %q, want %q", got, body)
	}
	if got := recorder.Header().Get("Content-Type"); got != "image/png" {
		t.Fatalf("content-type = %q, want image/png", got)
	}
	if got := recorder.Header().Get("Cache-Control"); got != "private, no-cache" {
		t.Fatalf("cache-control = %q, want private, no-cache", got)
	}
}

// 素材名里带字面 % 的文件（真实文件 50%off.png）必须能取到：请求路径是
// entry__50%25off.png，而 net/http 已经把 URL.Path 解码成 entry__50%off.png，
// 路由要按原始（转义）路径解一次 —— 对已解码的路径再解一次会 404。
func TestArticleAssetHandlerServesPercentName(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "story_editor_1")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	const localName = "entry__50%off.png"
	body := []byte("percent-bytes")
	if err := os.WriteFile(filepath.Join(dir, localName), body, 0o600); err != nil {
		t.Fatal(err)
	}

	handler := NewArticleAssetHandler(fakeArticleAssets{dir: root})
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/__articles/story_editor_1/entry__50%25off.png", nil)
	if got := request.URL.Path; got != "/__articles/story_editor_1/"+localName {
		t.Fatalf("test premise broken: URL.Path = %q", got)
	}
	handler.ServeHTTP(recorder, request)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusOK)
	}
	if got := recorder.Body.Bytes(); string(got) != string(body) {
		t.Fatalf("body = %q, want %q", got, body)
	}
}

func TestArticleAssetHandlerErrors(t *testing.T) {
	root := t.TempDir()
	handler := NewArticleAssetHandler(fakeArticleAssets{dir: root})

	cases := []struct {
		name   string
		method string
		path   string
		want   int
	}{
		{name: "post rejected", method: http.MethodPost, path: "/__articles/k/n.png", want: http.StatusMethodNotAllowed},
		{name: "missing asset", method: http.MethodGet, path: "/__articles/k/n.png", want: http.StatusNotFound},
		{name: "bad path", method: http.MethodGet, path: "/__articles/k", want: http.StatusNotFound},
		{name: "traversal", method: http.MethodGet, path: "/__articles/k/..%2F..%2Fsecret", want: http.StatusNotFound},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			handler.ServeHTTP(recorder, httptest.NewRequest(tc.method, tc.path, nil))
			if recorder.Code != tc.want {
				t.Fatalf("status = %d, want %d", recorder.Code, tc.want)
			}
		})
	}
}

func TestArticleAssetHandlerHeadAndNilSource(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "quick_story_draft")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "entry__a.png"), []byte("bytes"), 0o600); err != nil {
		t.Fatal(err)
	}

	head := httptest.NewRecorder()
	NewArticleAssetHandler(fakeArticleAssets{dir: root}).
		ServeHTTP(head, httptest.NewRequest(http.MethodHead, "/__articles/quick_story_draft/entry__a.png", nil))
	if head.Code != http.StatusOK {
		t.Fatalf("HEAD status = %d, want 200", head.Code)
	}
	if head.Body.Len() != 0 {
		t.Fatalf("HEAD body length = %d, want 0", head.Body.Len())
	}

	// 源为空（工作区不可用）时按 404 处理，不能 panic。
	nilSource := httptest.NewRecorder()
	NewArticleAssetHandler(nil).ServeHTTP(nilSource, httptest.NewRequest(http.MethodGet, "/__articles/k/n.png", nil))
	if nilSource.Code != http.StatusNotFound {
		t.Fatalf("nil source status = %d, want 404", nilSource.Code)
	}
}
