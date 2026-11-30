package assets

import (
	"net/http"
	"path/filepath"
	"strings"

	"mo-gallery-desktop/storage_plugins"
)

const pluginIconPrefix = "/__plugin-icon/"

// pluginIconTypes is a deliberately narrow allowlist: a plugin logo is a raster
// image, never a page, script, font or archive. SVG is also refused on purpose:
// plugin packages are untrusted, and a same-origin SVG opened directly could
// execute script in the app's origin. Anything outside this list falls back to
// the built-in placeholder instead of being served.
var pluginIconTypes = map[string]string{
	".png":  "image/png",
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif":  "image/gif",
}

// defaultPluginIconSVG is the host-side placeholder used when a plugin declares
// no icon or the declared file is missing. It is a plain puzzle silhouette so
// the renderer can use the same CSS mask treatment for every plugin, including
// third-party plugins that never shipped artwork.
const defaultPluginIconSVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><g transform="translate(12 12) scale(.86) translate(-12 -12)"><path fill="#000" d="M15.39 4.39a1 1 0 0 0 1.68-.474 2.5 2.5 0 1 1 3.014 3.015 1 1 0 0 0-.474 1.68l1.683 1.682a2.414 2.414 0 0 1 0 3.414L19.61 15.39a1 1 0 0 1-1.68-.474 2.5 2.5 0 1 0-3.014 3.015 1 1 0 0 1 .474 1.68l-1.683 1.682a2.414 2.414 0 0 1-3.414 0L8.61 19.61a1 1 0 0 0-1.68.474 2.5 2.5 0 1 1-3.014-3.015 1 1 0 0 0 .474-1.68l-1.683-1.682a2.414 2.414 0 0 1 0-3.414L4.39 8.61a1 1 0 0 1 1.68.474 2.5 2.5 0 1 0 3.014-3.015 1 1 0 0 1-.474-1.68l1.683-1.682a2.414 2.414 0 0 1 3.414 0z"/></g></svg>`

// PluginIconHandler serves an installed plugin's own logo as
// /__plugin-icon/{pluginId}. The path is resolved from the manifest inside the
// installed version directory; the renderer only ever sees this stable URL.
//
// Every unknown id, missing declaration or non-image extension gets the same
// built-in placeholder rather than a 404: the settings and marketplace lists
// render icons for plugins that are not installed yet, and a missing image
// should look like a generic plugin, not like a broken layout.
type PluginIconHandler struct {
	manager *storage_plugins.Manager
}

func NewPluginIconHandler(manager *storage_plugins.Manager) *PluginIconHandler {
	return &PluginIconHandler{manager: manager}
}

func (h *PluginIconHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cross-Origin-Resource-Policy", "cross-origin")

	pluginID := strings.TrimPrefix(r.URL.Path, pluginIconPrefix)
	if id, _, ok := strings.Cut(pluginID, "/"); ok {
		pluginID = id
	}
	if !validPluginMediaSegment(pluginID) || h.manager == nil {
		h.serveDefault(w, r)
		return
	}
	resolved, err := h.manager.PluginIconPath(pluginID)
	if err != nil {
		h.serveDefault(w, r)
		return
	}
	contentType, ok := pluginIconTypes[strings.ToLower(filepath.Ext(resolved))]
	if !ok {
		h.serveDefault(w, r)
		return
	}
	w.Header().Set("Content-Type", contentType)
	servePluginUIFile(w, r, resolved)
}

func (h *PluginIconHandler) serveDefault(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "image/svg+xml")
	if r.Method == http.MethodHead {
		w.WriteHeader(http.StatusOK)
		return
	}
	_, _ = w.Write([]byte(defaultPluginIconSVG))
}
