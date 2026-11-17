package main

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	local_library "mo-gallery-desktop/local_library"
)

// ─── Local Library · AI 改图 ─────────────────────────

// RegisterLocalAssetRepaintResultParams is the renderer's request to turn one
// freshly generated AI image into a library asset derived from sourceAssetId.
//
// The image travels as a URL — the local editor-ai temp URL or a data URL —
// exactly like SaveMessageImageToLocalLibrary. Bytes never cross the binding,
// so a 30MB result costs no JSON serialization.
type RegisterLocalAssetRepaintResultParams struct {
	SourceAssetID string `json:"sourceAssetId"`
	ImageURL      string `json:"imageUrl"`
	// SourceName is the source asset's file name; the result is named after it
	// with an "_repaint_<hex>" marker so a generated photo stays recognizable in
	// the library. The extension is always taken from the actual bytes.
	SourceName string `json:"sourceName"`
	Provider   string `json:"provider,omitempty"`
	Model      string `json:"model,omitempty"`
	Prompt     string `json:"prompt,omitempty"`
	ImageSize  string `json:"imageSize,omitempty"`
}

// RegisterLocalAssetRepaintResult writes an AI repaint result next to its source
// photo as a new asset and records the derivation edge.
//
// The source file is never modified: the result lands in the source's own folder
// under a generated name, and a name collision falls back to the library's
// numbering rule. Registration only happens here — after the upstream request
// already succeeded — so a failed or cancelled generation leaves no asset behind.
func (a *App) RegisterLocalAssetRepaintResult(params RegisterLocalAssetRepaintResultParams) (local_library.RepaintResultDTO, error) {
	if a.LocalLibrary == nil {
		return local_library.RepaintResultDTO{}, errors.New("本地资源库未初始化")
	}
	if a.EditorAi == nil {
		return local_library.RepaintResultDTO{}, errors.New("AI 服务未初始化")
	}

	tempFile, err := os.CreateTemp("", "mo-gallery-repaint-*")
	if err != nil {
		return local_library.RepaintResultDTO{}, err
	}
	tempPath := tempFile.Name()
	if err := tempFile.Close(); err != nil {
		os.Remove(tempPath)
		return local_library.RepaintResultDTO{}, err
	}
	defer os.Remove(tempPath)

	if err := a.EditorAi.DownloadMessageImageToFile(params.ImageURL, tempPath); err != nil {
		return local_library.RepaintResultDTO{}, err
	}
	data, err := os.ReadFile(tempPath)
	if err != nil {
		return local_library.RepaintResultDTO{}, err
	}

	fileName, err := repaintResultFileName(params.SourceName, data)
	if err != nil {
		return local_library.RepaintResultDTO{}, err
	}

	return a.LocalLibrary.RegisterRepaintResult(local_library.RegisterRepaintResultInput{
		SourceAssetID: local_library.AssetID(params.SourceAssetID),
		FileName:      fileName,
		Data:          data,
		Provider:      strings.TrimSpace(params.Provider),
		Model:         strings.TrimSpace(params.Model),
		Prompt:        params.Prompt,
		ImageSize:     strings.TrimSpace(params.ImageSize),
	})
}

// ListLocalAssetDerivations answers both directions of one asset's derivation
// graph: which assets it produced, and which asset it came from.
func (a *App) ListLocalAssetDerivations(id string) (local_library.AssetDerivationsDTO, error) {
	if a.LocalLibrary == nil {
		return local_library.AssetDerivationsDTO{}, errors.New("本地资源库未初始化")
	}
	return a.LocalLibrary.ListAssetDerivations(local_library.AssetID(id))
}

// repaintResultFileName builds "<source name>_repaint_<hex><ext>". The extension
// comes from the actual bytes, never from the URL or the source photo: a provider
// that answers a PNG request with a JPEG must not end up mislabeled on disk.
func repaintResultFileName(sourceName string, data []byte) (string, error) {
	base := strings.TrimSpace(sourceName)
	base = strings.TrimSuffix(base, filepath.Ext(base))
	if base == "" || base == "." || base == ".." {
		base = "photo"
	}
	token := make([]byte, 4)
	if _, err := rand.Read(token); err != nil {
		return "", err
	}
	return base + "_repaint_" + hex.EncodeToString(token) + repaintImageExtension(data), nil
}

// repaintImageExtension maps the sniffed content type to the extension the
// library's media pipeline expects. The set matches the MIME whitelist the local
// editor-ai service already enforces upstream.
func repaintImageExtension(data []byte) string {
	switch http.DetectContentType(data) {
	case "image/jpeg":
		return ".jpg"
	case "image/webp":
		return ".webp"
	case "image/gif":
		return ".gif"
	case "image/avif":
		return ".avif"
	default:
		return ".png"
	}
}
