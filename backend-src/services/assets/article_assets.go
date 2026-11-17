package assets

import (
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"strings"
)

// ArticleAssetsPrefix 是文章工作区里本地素材（原图字节）的只读入口。
//
// URL 形状：/__articles/<draftKey>/<localName>
//   - 前端把它当预览地址：它跟工作区里的真实文件一一对应，跨重启依然有效，
//     不像 blob: URL 会随会话失效；
//   - 上传前也可以 fetch 它把字节拿回来变成 File。
//
// 中转一下的意义在于：草稿里不再塞整张图的 base64，字节始终只有工作区里那一份。
const ArticleAssetsPrefix = "/__articles/"

// ArticleAssetSource 读取文章工作区 assets/ 下的一条素材。
//
// 接口定在 services、实现放在 db：services（usage.go）已经依赖 db，
// 反过来 db 依赖 services 会成环，所以这里靠结构匹配解耦。
type ArticleAssetSource interface {
	OpenArticleAsset(key, localName string) (io.ReadSeekCloser, string, fs.FileInfo, error)
}

// NewArticleAssetHandler 提供文章素材的只读路由。
func NewArticleAssetHandler(source ArticleAssetSource) http.Handler {
	return &articleAssetHandler{source: source}
}

type articleAssetHandler struct {
	source ArticleAssetSource
}

func (h *articleAssetHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if h.source == nil {
		http.NotFound(w, r)
		return
	}
	// 用 EscapedPath 而不是 Path：r.URL.Path 已经被 net/http 解码过一次，
	// 再解码一次会把素材名里的字面 % 当成转义序列（50%off.png 会 404、
	// a%41b.png 会被解成 aAb.png），EscapedPath 给出的正是「编码过一次」的形状。
	key, name, ok := parseArticleAssetPath(r.URL.EscapedPath())
	if !ok {
		http.NotFound(w, r)
		return
	}
	content, mime, info, err := h.source.OpenArticleAsset(key, name)
	if err != nil {
		// 素材被外部删掉或改名都会走到这里：预览退化成占位图即可，
		// 这是「文件夹是唯一真相」的必然结果，不是异常。
		http.NotFound(w, r)
		return
	}
	defer content.Close()
	if mime != "" {
		w.Header().Set("Content-Type", mime)
	}
	// 同一个 entryId 的字节可能被重新导入覆盖，所以不做长缓存；
	// ServeContent 会按 ModTime 处理 Last-Modified 与 304。
	w.Header().Set("Cache-Control", "private, no-cache")
	http.ServeContent(w, r, info.Name(), info.ModTime(), content)
}

// parseArticleAssetPath 从（编码过一次的）请求路径里取出草稿键与素材文件名。
//
// 传入的应当是 r.URL.EscapedPath()：URL 里的素材名按 encodeURIComponent 编码，
// 这里解一次恰好还原成工作区里的真实文件名。
func parseArticleAssetPath(path string) (key, name string, ok bool) {
	if !strings.HasPrefix(path, ArticleAssetsPrefix) {
		return "", "", false
	}
	parts := strings.SplitN(strings.TrimPrefix(path, ArticleAssetsPrefix), "/", 2)
	if len(parts) != 2 {
		return "", "", false
	}
	key, err := url.PathUnescape(parts[0])
	if err != nil {
		return "", "", false
	}
	name, err = url.PathUnescape(parts[1])
	if err != nil {
		return "", "", false
	}
	if !safeArticleURLSegment(key) || !safeArticleURLSegment(name) {
		return "", "", false
	}
	return key, name, true
}

// safeArticleURLSegment 拒绝任何可能跳出文章目录的形状。
// 目录名与素材名允许含中文（articles.safeSegment 保留汉字），
// 但不允许出现路径分隔符或 . / .. 这类特殊段。
func safeArticleURLSegment(value string) bool {
	if value == "" || value == "." || value == ".." {
		return false
	}
	return !strings.ContainsAny(value, `/\`)
}
