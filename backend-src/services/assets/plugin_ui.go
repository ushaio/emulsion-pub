package assets

import (
	"fmt"
	"log"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"

	"mo-gallery-desktop/storage_plugins"
)

const pluginUIPrefix = "/__plugin-ui/"

// pluginUIAssetTypes is the allowlist of file kinds a plugin UI may ship. The
// iframe only ever needs markup, styles, scripts, fonts and images, so native
// modules, executables, archives and source maps stay out — a UI package must
// not be usable as a second, unchecked delivery channel for plugin code.
var pluginUIAssetTypes = map[string]string{
	".html":  "text/html; charset=utf-8",
	".htm":   "text/html; charset=utf-8",
	".css":   "text/css; charset=utf-8",
	".js":    "text/javascript; charset=utf-8",
	".mjs":   "text/javascript; charset=utf-8",
	".json":  "application/json; charset=utf-8",
	".svg":   "image/svg+xml",
	".png":   "image/png",
	".jpg":   "image/jpeg",
	".jpeg":  "image/jpeg",
	".webp":  "image/webp",
	".gif":   "image/gif",
	".avif":  "image/avif",
	".ico":   "image/x-icon",
	".woff":  "font/woff",
	".woff2": "font/woff2",
	".ttf":   "font/ttf",
	".otf":   "font/otf",
	".txt":   "text/plain; charset=utf-8",
}

// PluginUIHandler serves the static assets of a plugin's declared ui@1 surface
// as /__plugin-ui/{pluginId}/{asset path...}.
//
// The tree is rooted at the directory of the manifest-declared entry, resolved
// host-side from the installed manifest path — never from renderer input — so a
// plugin can only publish the UI subtree it explicitly declared. Symlinks are
// refused outright and containment is re-checked on the resolved path, which
// keeps a crafted package from walking out of its own directory.
//
// Every response carries the headers the sandbox depends on: no-store (a plugin
// update or rollback must not leave a stale interface behind), an explicit
// content type, and for the entry document a CSP that pins the UI to its own
// asset tree and forbids all network access.
type PluginUIHandler struct {
	manager *storage_plugins.Manager
}

func NewPluginUIHandler(manager *storage_plugins.Manager) *PluginUIHandler {
	return &PluginUIHandler{manager: manager}
}

func (h *PluginUIHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	// Path shape: /__plugin-ui/{pluginId}/{asset path...}
	rest := strings.TrimPrefix(r.URL.Path, pluginUIPrefix)
	slash := strings.Index(rest, "/")
	if slash <= 0 || slash == len(rest)-1 {
		rejectPluginUI(w, r, "path must be /__plugin-ui/{pluginId}/{asset}")
		return
	}
	pluginID, assetPath := rest[:slash], rest[slash+1:]
	if !validPluginMediaSegment(pluginID) || !validPluginMediaKey(assetPath) {
		rejectPluginUI(w, r, "unsafe plugin id or asset path")
		return
	}
	contentType, allowed := pluginUIAssetTypes[strings.ToLower(path.Ext(assetPath))]
	if !allowed {
		rejectPluginUI(w, r, "asset type is not servable")
		return
	}
	if h.manager == nil {
		rejectPluginUI(w, r, "storage plugin manager is unavailable")
		return
	}
	root, err := h.manager.PluginUIRoot(pluginID)
	if err != nil {
		// 绝大多数线上/本地 404 都落在这一条：不是插件没声明 ui@1，就是安装包里
		// 没带上 ui 目录（打包脚本漏拷时正是这样）。窗口里只会显示一行纯文本，
		// 把原因写进日志是唯一的线索。
		rejectPluginUI(w, r, err.Error())
		return
	}
	resolved, ok := resolvePluginUIAsset(root, filepath.Join(root, filepath.FromSlash(assetPath)))
	if !ok {
		rejectPluginUI(w, r, fmt.Sprintf("asset is missing from the plugin ui tree (%s)", root))
		return
	}

	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cross-Origin-Resource-Policy", "cross-origin")
	// The iframe is sandboxed without allow-same-origin, so its document has an
	// opaque origin: even requests back to this same host are cross-origin and
	// need an explicit grant. The grant is read-only and carries no credentials.
	w.Header().Set("Access-Control-Allow-Origin", "*")
	if strings.HasPrefix(contentType, "text/html") {
		w.Header().Set("Content-Security-Policy", pluginUIContentSecurityPolicy(r))
	}
	// 记下每一个被服务的资源与请求 Host：一次配置界面会连着取 css/js，看这几行
	// 就能分清「浏览器压根没来取脚本」和「脚本取到了但桥接没走通」，而 CSP 里的
	// 来源正是按 r.Host 拼的（插件界面跑在不透明源上，只能用显式来源）。
	log.Printf("[plugin-ui] 服务 %s → %s (host=%q)", r.URL.Path, resolved, r.Host)
	w.Header().Set("Content-Type", contentType)
	servePluginUIFile(w, r, resolved)
}

// servePluginUIFile 写出已经解析好的资源文件。
//
// 刻意不用 http.ServeFile：它会**无条件**把任何以 `/index.html` 结尾的 URL 重定向
// 成它所在目录（标准库 net/http/fs.go 里那句 `localRedirect(w, r, "./")`），而
// 插件界面的入口正叫 index.html —— 于是浏览器转去请求 /__plugin-ui/<pluginId>/，
// 又被本处理器按「缺少 asset 段」拒掉，插件窗口里就是一整窗「404 page not found」。
// ServeContent 没有这段路径特判，文件的 HEAD / Range / Last-Modified 语义照旧。
func servePluginUIFile(w http.ResponseWriter, r *http.Request, resolved string) {
	file, err := os.Open(resolved)
	if err != nil {
		rejectPluginUI(w, r, "cannot open asset: "+err.Error())
		return
	}
	defer func() { _ = file.Close() }()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		rejectPluginUI(w, r, "asset is not a regular file")
		return
	}
	http.ServeContent(w, r, info.Name(), info.ModTime(), file)
}

// rejectPluginUI 先记下拒绝原因再回 404。插件界面加载失败时，窗口里只有 Go 的
// 一行纯文本「404 page not found」——没有日志就只能靠猜：是路径拼错、插件没装
// 好、插件没声明 ui@1，还是安装包里漏了 ui 目录。
func rejectPluginUI(w http.ResponseWriter, r *http.Request, reason string) {
	log.Printf("[plugin-ui] 拒绝 %s %s：%s", r.Method, r.URL.Path, reason)
	http.NotFound(w, r)
}

// resolvePluginUIAsset refuses symlinks and verifies that candidate really sits
// below root once both are fully resolved. Lstat is deliberate: a symlink to a
// regular file reports ModeSymlink, so IsRegular already rejects it, and
// resolving root too keeps platforms whose temp or data directories are
// themselves symlinked (macOS /var, Windows short names) from false negatives.
func resolvePluginUIAsset(root, candidate string) (string, bool) {
	info, err := os.Lstat(candidate)
	if err != nil || !info.Mode().IsRegular() {
		return "", false
	}
	resolved, err := filepath.EvalSymlinks(candidate)
	if err != nil {
		return "", false
	}
	resolvedRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		return "", false
	}
	if !withinDirectory(resolvedRoot, resolved) {
		return "", false
	}
	return resolved, true
}

// withinDirectory reports whether candidate is root itself or a descendant.
func withinDirectory(root, candidate string) bool {
	relative, err := filepath.Rel(root, candidate)
	if err != nil {
		return false
	}
	return relative == "." || (relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator)) && !filepath.IsAbs(relative))
}

// pluginUIContentSecurityPolicy pins the plugin UI document to its own asset
// tree and forbids every network sink. Sources are expressed against the host
// the iframe was actually served from: a sandboxed document has an opaque
// origin, so 'self' would match nothing and silently break the plugin's own
// scripts. connect-src 'none' is the guarantee that the UI cannot exfiltrate
// anything — a plugin that needs the network does it in its runtime process.
func pluginUIContentSecurityPolicy(r *http.Request) string {
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	origin := scheme + "://" + r.Host
	return strings.Join([]string{
		"default-src 'none'",
		"script-src 'unsafe-inline' " + origin,
		"style-src 'unsafe-inline' " + origin,
		"img-src " + origin + " data: blob:",
		"font-src " + origin,
		"media-src " + origin,
		"connect-src 'none'",
		"form-action 'none'",
		"frame-src 'none'",
		"object-src 'none'",
		"worker-src 'none'",
		"base-uri 'none'",
		"frame-ancestors " + origin,
	}, "; ")
}
