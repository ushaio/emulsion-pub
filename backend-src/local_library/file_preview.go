package local_library

import (
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"

	"mo-gallery-desktop/storage_plugins"
)

func (m *Manager) handleFilePreview(w http.ResponseWriter, r *http.Request, scope assetScope, id AssetID, formatsOnly bool) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	if scope.session != nil {
		stop := context.AfterFunc(scope.session.ctx, cancel)
		defer stop()
	}
	path, _, category, err := m.resolveAssetRequest(ctx, scope, id, "original", "")
	if err != nil || category != CategoryFile {
		http.Error(w, "FILE_PREVIEW_ASSET_UNAVAILABLE", http.StatusNotFound)
		return
	}
	extension := strings.ToLower(filepath.Ext(path))
	if formatsOnly {
		providers, err := m.extensions.FilePreviewProviders(ctx, extension)
		if err != nil {
			http.Error(w, err.Error(), http.StatusUnprocessableEntity)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"providers": providers, "maxInputBytes": storage_plugins.FilePreviewMaxInputBytes, "maxContentBytes": storage_plugins.FilePreviewMaxContentBytes})
		return
	}
	file, err := openVerifiedWithinRoot(scope.root, path)
	if err != nil {
		http.Error(w, "FILE_PREVIEW_ASSET_UNAVAILABLE", http.StatusNotFound)
		return
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || strconv.FormatInt(info.ModTime().UnixNano(), 10) != r.URL.Query().Get("v") {
		http.Error(w, "FILE_PREVIEW_SOURCE_CHANGED", http.StatusConflict)
		return
	}
	result, err := m.extensions.PreviewFile(ctx, r.URL.Query().Get("plugin"), file, extension, r.URL.Query().Get("encoding"))
	if err != nil {
		http.Error(w, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(result)
}
