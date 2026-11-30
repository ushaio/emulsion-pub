package assets

import (
	"mo-gallery-desktop/services/official"
	"net/http"
	"strings"
)

// Wails v3 invokes the configured asset Handler for every request and applies
// Middleware around the whole asset chain. The old v2 fallback-handler model
// no longer applies: middleware must delegate non-dynamic routes to `next`.

// The routing table therefore lives in middleware, whose default branch
// delegates to `next`. Returning http.NotFound from that branch would shadow
// frontend/dist entirely and leave the app answering 404 for every asset.
//
// One deliberate behaviour change: reserved prefixes are now intercepted before
// the static FS instead of after a miss, so a file inside frontend/dist can no
// longer shadow /__zine/*, /__local-library/*, /__articles/* or the plugin media
// prefix. Those paths belong to the backend, so letting the middleware win is
// the safe order.
//
// NewDesktopAssetMiddleware intercepts the application's dynamic asset routes and
// hands everything else to the Wails asset server, which serves the embedded
// frontend (or, with FRONTEND_DEVSERVER_URL set, the Vite dev server).
//
// articleAssets 是文章工作区里本地素材的只读入口（/__articles/<draftKey>/<name>）。
// pluginUI 是插件 ui@1 配置界面的静态入口（/__plugin-ui/<pluginId>/<asset>）。
// pluginIcon 是插件自带 logo 的入口（/__plugin-icon/<pluginId>）。
func NewDesktopAssetMiddleware(pluginMedia, pluginUI, pluginIcon, zine, local, officialCloud, articleAssets http.Handler) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch {
			case strings.HasPrefix(r.URL.Path, official.OfficialCloudPrefix):
				if officialCloud == nil {
					http.NotFound(w, r)
				} else {
					officialCloud.ServeHTTP(w, r)
				}
			case zine != nil && isZineAssetPath(r.URL.Path):
				zine.ServeHTTP(w, r)
			case local != nil && strings.HasPrefix(r.URL.Path, localLibraryPrefix):
				local.ServeHTTP(w, r)
			case articleAssets != nil && strings.HasPrefix(r.URL.Path, ArticleAssetsPrefix):
				articleAssets.ServeHTTP(w, r)
			case pluginUI != nil && strings.HasPrefix(r.URL.Path, pluginUIPrefix):
				pluginUI.ServeHTTP(w, r)
			case pluginIcon != nil && strings.HasPrefix(r.URL.Path, pluginIconPrefix):
				pluginIcon.ServeHTTP(w, r)
			case pluginMedia != nil && strings.HasPrefix(r.URL.Path, pluginMediaPrefix):
				pluginMedia.ServeHTTP(w, r)
			default:
				next.ServeHTTP(w, r)
			}
		})
	}
}

const localLibraryPrefix = "/__local-library/"

func isZineAssetPath(path string) bool {
	switch path {
	case "/__zine/cjk-font", "/__zine/font-info", "/__zine/font", "/__zine/image":
		return true
	}
	return false
}
