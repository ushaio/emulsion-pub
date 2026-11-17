package local_library

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	// maxRepaintPromptLength bounds the prompt stored with a derivation. It is a
	// storage guard, not a provider limit: below it the user's prompt is stored
	// verbatim, and above it the request is rejected rather than silently
	// truncated.
	maxRepaintPromptLength = 8000
	// repaintMetadataLength caps the short provider identifiers recorded next to
	// a derivation.
	repaintMetadataLength = 256
)

// RegisterRepaintResultInput is one AI repaint result waiting to become a
// library asset. Data is the encoded image exactly as the provider returned it
// (it has already passed the upstream MIME and size validation), and FileName is
// the caller's proposed name, e.g. "photo_repaint_1a2b3c4d.png".
type RegisterRepaintResultInput struct {
	SourceAssetID AssetID `json:"sourceAssetId"`
	FileName      string  `json:"fileName"`
	Data          []byte  `json:"-"`
	Provider      string  `json:"provider,omitempty"`
	Model         string  `json:"model,omitempty"`
	Prompt        string  `json:"prompt,omitempty"`
	ImageSize     string  `json:"imageSize,omitempty"`
}

// RepaintResultDTO carries the freshly registered asset back to the caller: the
// new identity, the URLs the renderer needs for the before/after view, and the
// derivation metadata so a history list can render immediately.
type RepaintResultDTO struct {
	AssetID       AssetID   `json:"assetId"`
	SourceAssetID AssetID   `json:"sourceAssetId"`
	DerivationID  string    `json:"derivationId"`
	Kind          string    `json:"kind"`
	RelativePath  string    `json:"relativePath"`
	FileName      string    `json:"fileName"`
	ByteSize      int64     `json:"byteSize"`
	ModifiedAtNS  int64     `json:"modifiedAtNs"`
	Width         int       `json:"width"`
	Height        int       `json:"height"`
	PreviewStatus string    `json:"previewStatus"`
	ThumbnailURL  string    `json:"thumbnailUrl"`
	PreviewURL    string    `json:"previewUrl"`
	OriginalURL   string    `json:"originalUrl"`
	Provider      string    `json:"provider,omitempty"`
	Model         string    `json:"model,omitempty"`
	Prompt        string    `json:"prompt,omitempty"`
	ImageSize     string    `json:"imageSize,omitempty"`
	CreatedAt     time.Time `json:"createdAt"`
}

// RegisterRepaintResult writes an AI-generated image next to its source photo
// as a new asset and records that it was derived from that photo.
//
// It never touches the source and never overwrites an existing file: the result
// lands in the source's own folder under the proposed name, and a name collision
// falls back to the library's numbering rule. The original's bytes and mtime are
// therefore untouched by construction.
//
// It shares assetFileMutationMu with the editor, move and rename paths, so the
// registration cannot interleave with a move that would invalidate the source
// path between the stat and the write.
func (m *Manager) RegisterRepaintResult(input RegisterRepaintResultInput) (RepaintResultDTO, error) {
	if !isOpaqueID(string(input.SourceAssetID)) {
		return RepaintResultDTO{}, newError(ErrAssetNotFound, "资产标识无效", nil)
	}
	fileName, err := normalizeRepaintFileName(input.FileName)
	if err != nil {
		return RepaintResultDTO{}, err
	}
	if len(input.Data) == 0 {
		return RepaintResultDTO{}, newError(ErrInvalidPath, "改图结果为空", nil)
	}
	if utf8.RuneCountInString(input.Prompt) > maxRepaintPromptLength {
		return RepaintResultDTO{}, newError(ErrInvalidPath, "改图提示词过长", map[string]any{"maxLength": maxRepaintPromptLength})
	}

	session, err := m.requireAvailableSession()
	if err != nil {
		return RepaintResultDTO{}, err
	}

	m.assetFileMutationMu.Lock()
	defer m.assetFileMutationMu.Unlock()

	source, err := session.store.derivativeSource(session.ctx, input.SourceAssetID)
	if err != nil {
		return RepaintResultDTO{}, err
	}
	if source.Availability != "active" {
		return RepaintResultDTO{}, newError(ErrAssetNotFound, "资产当前不可用", map[string]any{"assetId": input.SourceAssetID})
	}
	if !IsImageCategory(source.Category) {
		return RepaintResultDTO{}, newError(ErrUnsupportedFile, "仅图片支持 AI 改图", map[string]any{
			"assetId": input.SourceAssetID, "category": source.Category,
		})
	}

	// Same folder as the source, under the proposed name, numbered only if that
	// name is already taken on disk.
	candidate := repaintSiblingPath(source.RelativePath, fileName)
	if _, err := resolveWithinRoot(session.root, candidate); err != nil {
		return RepaintResultDTO{}, err
	}
	relativePath := availableRepaintPath(session.root, candidate)

	written, err := m.registerWrittenImage(session, relativePath, input.Data, true)
	if err != nil {
		return RepaintResultDTO{}, err
	}

	createdAt := time.Now().UTC()
	edge := assetDerivationEdge{
		ID:            newID(),
		AssetID:       written.AssetID,
		SourceAssetID: input.SourceAssetID,
		Kind:          assetDerivationKindRepaint,
		Provider:      boundedString(strings.TrimSpace(input.Provider), repaintMetadataLength),
		Model:         boundedString(strings.TrimSpace(input.Model), repaintMetadataLength),
		Prompt:        input.Prompt,
		ImageSize:     boundedString(strings.TrimSpace(input.ImageSize), repaintMetadataLength),
		CreatedAt:     createdAt.UnixMilli(),
	}
	// The edge and the「AI改图」tag land in one transaction: a registered result
	// that is missing the tag the UI promises would be a silent half-write.
	if err := session.store.insertAssetDerivationWithTag(session.ctx, edge, assetDerivationRepaintTagName); err != nil {
		return RepaintResultDTO{}, err
	}
	m.emitSessionEvent(session, "asset_derivations_updated")
	// The tag list and this asset's own tags changed too, so the workbench has to
	// reload the organization data, not just the grid.
	m.emitSessionEvent(session, "organization_updated")

	width, height, err := session.store.assetDimensions(session.ctx, written.AssetID)
	if err != nil {
		return RepaintResultDTO{}, err
	}
	return RepaintResultDTO{
		AssetID:       written.AssetID,
		SourceAssetID: input.SourceAssetID,
		DerivationID:  edge.ID,
		Kind:          edge.Kind,
		RelativePath:  written.RelativePath,
		FileName:      written.FileName,
		ByteSize:      written.ByteSize,
		ModifiedAtNS:  written.ModifiedAtNS,
		Width:         width,
		Height:        height,
		// A fresh write always re-queues the thumbnail, so the renderer can show
		// a generating state until the asset_preview_updated event arrives.
		PreviewStatus: "pending",
		ThumbnailURL:  written.ThumbnailURL,
		PreviewURL:    written.PreviewURL,
		OriginalURL:   written.OriginalURL,
		Provider:      edge.Provider,
		Model:         edge.Model,
		Prompt:        edge.Prompt,
		ImageSize:     edge.ImageSize,
		CreatedAt:     createdAt,
	}, nil
}

// IsImageCategory reports whether the derived category is a still image.
// Everything else — video, audio and unclassified files — has no pixels to use
// as a reference and is refused before any request or write happens.
func IsImageCategory(category string) bool {
	return category == CategoryImage
}

// normalizeRepaintFileName accepts a plain file name and rejects anything that
// could escape the source's folder.
func normalizeRepaintFileName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" || name == "." || name == ".." || name != filepath.Base(name) ||
		strings.ContainsAny(name, `/\`) {
		return "", newError(ErrInvalidPath, "改图结果文件名无效", map[string]any{"fileName": name})
	}
	return name, nil
}

// repaintSiblingPath places the result in the source's own folder, using the
// forward-slash relative paths the rest of the library stores.
func repaintSiblingPath(sourceRelative, fileName string) string {
	dir := path.Dir(sourceRelative)
	if dir == "." || dir == "/" || dir == "" {
		return fileName
	}
	return dir + "/" + fileName
}

// availableRepaintPath keeps the proposed name when it is free and only falls
// back to the library's "(n)" numbering when a file already occupies it. This is
// deliberately not nextAvailableAssetName, which always numbers: a generated
// "<name>_repaint_<hex>.png" is normally unique, and numbering it unconditionally
// would hide that from the user.
func availableRepaintPath(root, relative string) string {
	if _, err := os.Lstat(filepath.Join(root, filepath.FromSlash(relative))); errors.Is(err, os.ErrNotExist) {
		return relative
	}
	return nextAvailableAssetName(root, relative, map[string]struct{}{})
}

// assetDimensions reads back the scan-measured size of a freshly registered
// asset so the caller can lay out the before/after view without decoding the
// image again.
func (s *store) assetDimensions(ctx context.Context, id AssetID) (width, height int, err error) {
	err = s.db.QueryRowContext(ctx, `SELECT width,height FROM assets WHERE id=?`, id).Scan(&width, &height)
	if errors.Is(err, sql.ErrNoRows) {
		err = newError(ErrAssetNotFound, "资产不存在", map[string]any{"assetId": id})
	}
	return width, height, err
}
