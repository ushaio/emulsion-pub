package local_library

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"

	"mo-gallery-desktop/storage_plugins"
)

func (m *Manager) handleFilePreview(w http.ResponseWriter, r *http.Request, scope assetScope, id AssetID, formatsOnly bool) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if (formatsOnly && r.Method != http.MethodGet) || (!formatsOnly && r.Method != http.MethodPost) {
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
		_ = json.NewEncoder(w).Encode(map[string]any{"providers": providers})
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
	var call storage_plugins.FilePreviewCall
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, storage_plugins.FilePreviewMaxRequestBytes))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&call); err != nil {
		http.Error(w, "FILE_PREVIEW_INVALID_CALL", http.StatusBadRequest)
		return
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		http.Error(w, "FILE_PREVIEW_INVALID_CALL", http.StatusBadRequest)
		return
	}
	result, err := m.extensions.InvokeFilePreview(ctx, r.URL.Query().Get("plugin"), file, extension, call)
	if err != nil {
		http.Error(w, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(result)
}
