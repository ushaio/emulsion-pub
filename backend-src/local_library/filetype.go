package local_library

import (
	"path/filepath"
	"sort"
	"strings"
	"sync"

	"mo-gallery-desktop/storage_plugins"
)

// File categories are derived from the file's extension instead of being stored
// per asset. The whitelists in this file describe what the library can handle on
// its own; every other extension stays a plain file, and an installed plugin can
// claim an extension by declaring it as a preview format.
const (
	CategoryImage = "image"
	CategoryVideo = "video"
	CategoryAudio = "audio"
	CategoryFile  = "file"
)

// builtinImageExtensions are the still images the library decodes by itself,
// either natively or through the embedded preview of a RAW container. Formats
// that only exist through an image-preview plugin are deliberately absent: with
// no plugin installed they are plain files, exactly like any other unknown
// extension, and they join the image set again once a plugin declares them.
var builtinImageExtensions = map[string]struct{}{
	".jpg": {}, ".jpeg": {}, ".png": {}, ".bmp": {}, ".webp": {}, ".gif": {}, ".avif": {},
	".heic": {}, ".heif": {}, ".tif": {}, ".tiff": {}, ".cr2": {}, ".cr3": {},
	".nef": {}, ".arw": {}, ".dng": {}, ".raf": {}, ".rw2": {},
}

var videoExtensionSet = map[string]struct{}{".mp4": {}, ".mov": {}}
var audioExtensionSet = map[string]struct{}{
	".mp3": {}, ".m4a": {}, ".aac": {}, ".wav": {}, ".flac": {}, ".ogg": {},
}

// pluginPreviewFormat is one extension claimed by an enabled image-preview
// plugin, together with the format and MIME type the plugin reports for it.
type pluginPreviewFormat struct {
	Format   string
	MimeType string
}

var pluginPreviewFormats = struct {
	mu          sync.RWMutex
	byExtension map[string]pluginPreviewFormat
}{byExtension: map[string]pluginPreviewFormat{}}

// SetPluginPreviewFormats replaces the extensions claimed by plugins. It is
// called when the installed/enabled plugin set changes, never per asset.
func SetPluginPreviewFormats(formats []storage_plugins.ImagePreviewFormat) {
	next := map[string]pluginPreviewFormat{}
	for _, format := range formats {
		for _, ext := range format.Extensions {
			ext = NormalizeExtension(ext)
			if ext == "" {
				continue
			}
			if _, exists := next[ext]; exists {
				continue
			}
			next[ext] = pluginPreviewFormat{Format: strings.ToLower(format.Format), MimeType: format.MimeType}
		}
	}
	pluginPreviewFormats.mu.Lock()
	pluginPreviewFormats.byExtension = next
	pluginPreviewFormats.mu.Unlock()
}

// PluginPreviewExtensions returns the extensions plugins currently claim, sorted.
func PluginPreviewExtensions() []string {
	pluginPreviewFormats.mu.RLock()
	defer pluginPreviewFormats.mu.RUnlock()
	result := make([]string, 0, len(pluginPreviewFormats.byExtension))
	for ext := range pluginPreviewFormats.byExtension {
		result = append(result, ext)
	}
	sort.Strings(result)
	return result
}

// PluginImageFormat reports the format and MIME type a plugin declared for an
// extension the library cannot decode itself.
func PluginImageFormat(ext string) (format, mimeType string, ok bool) {
	pluginPreviewFormats.mu.RLock()
	defer pluginPreviewFormats.mu.RUnlock()
	entry, ok := pluginPreviewFormats.byExtension[NormalizeExtension(ext)]
	if !ok {
		return "", "", false
	}
	return entry.Format, entry.MimeType, true
}

// NormalizeExtension lowercases an extension and makes sure it starts with a dot.
func NormalizeExtension(ext string) string {
	ext = strings.ToLower(strings.TrimSpace(ext))
	if ext == "" {
		return ""
	}
	if !strings.HasPrefix(ext, ".") {
		ext = "." + ext
	}
	return ext
}

// CategoryOfExtension returns image, video, audio or file for an extension.
func CategoryOfExtension(ext string) string {
	ext = NormalizeExtension(ext)
	if ext == "" {
		return CategoryFile
	}
	if IsImageExtension(ext) {
		return CategoryImage
	}
	if _, ok := videoExtensionSet[ext]; ok {
		return CategoryVideo
	}
	if _, ok := audioExtensionSet[ext]; ok {
		return CategoryAudio
	}
	return CategoryFile
}

// CategoryOfPath is CategoryOfExtension for a full path.
func CategoryOfPath(path string) string {
	return CategoryOfExtension(filepath.Ext(path))
}

// IsImageExtension reports whether the library or an installed plugin can
// produce a preview for the extension.
func IsImageExtension(ext string) bool {
	ext = NormalizeExtension(ext)
	if _, ok := builtinImageExtensions[ext]; ok {
		return true
	}
	pluginPreviewFormats.mu.RLock()
	_, ok := pluginPreviewFormats.byExtension[ext]
	pluginPreviewFormats.mu.RUnlock()
	return ok
}

// IsBuiltinImageExtension reports whether the library decodes the extension
// without a plugin.
func IsBuiltinImageExtension(ext string) bool {
	_, ok := builtinImageExtensions[NormalizeExtension(ext)]
	return ok
}

func IsVideoExtension(ext string) bool {
	_, ok := videoExtensionSet[NormalizeExtension(ext)]
	return ok
}

func IsAudioExtension(ext string) bool {
	_, ok := audioExtensionSet[NormalizeExtension(ext)]
	return ok
}

// IsPlayableExtension reports whether the frontend can play the file.
func IsPlayableExtension(ext string) bool {
	ext = NormalizeExtension(ext)
	if _, ok := videoExtensionSet[ext]; ok {
		return true
	}
	_, ok := audioExtensionSet[ext]
	return ok
}

// IsPlayableCategory reports whether a category is playable media.
func IsPlayableCategory(category string) bool {
	return category == CategoryVideo || category == CategoryAudio
}

// TimedCategoryOfExtension reports the video/audio category of an extension.
func TimedCategoryOfExtension(ext string) (string, bool) {
	switch CategoryOfExtension(ext) {
	case CategoryVideo:
		return CategoryVideo, true
	case CategoryAudio:
		return CategoryAudio, true
	}
	return "", false
}

// imageExtensions returns every extension the library currently treats as an
// image, built-in formats first and plugin formats after, sorted.
func imageExtensions() []string {
	pluginPreviewFormats.mu.RLock()
	result := make([]string, 0, len(builtinImageExtensions)+len(pluginPreviewFormats.byExtension))
	for ext := range builtinImageExtensions {
		result = append(result, ext)
	}
	for ext := range pluginPreviewFormats.byExtension {
		if _, builtin := builtinImageExtensions[ext]; builtin {
			continue
		}
		result = append(result, ext)
	}
	pluginPreviewFormats.mu.RUnlock()
	sort.Strings(result)
	return result
}

func videoExtensions() []string { return sortedExtensions(videoExtensionSet) }
func audioExtensions() []string { return sortedExtensions(audioExtensionSet) }

// builtinImageExtensionsList is the still-image whitelist without the formats a
// plugin may claim, sorted for stable SQL and tests.
func builtinImageExtensionsList() []string { return sortedExtensions(builtinImageExtensions) }

// playableExtensionsList is every video and audio extension, sorted.
func playableExtensionsList() []string {
	return append(videoExtensions(), audioExtensions()...)
}

// legacyPluginImageExtensions are the formats earlier builds indexed as images
// even though only a preview plugin can decode them. The schema-25 migration uses
// the list once to clear the errors those rows carry.
var legacyPluginImageExtensions = []string{".3fr"}

// extensionLiterals renders a whitelist as SQL string literals. Only the
// compile-time maps above are ever passed in — never a file name — and every
// entry is a lowercase ".ext", so the interpolation cannot carry a quote.
func extensionLiterals(exts []string) string {
	parts := make([]string, 0, len(exts))
	for _, ext := range exts {
		parts = append(parts, "'"+NormalizeExtension(ext)+"'")
	}
	if len(parts) == 0 {
		return "''"
	}
	return strings.Join(parts, ",")
}

// imageExtensionPredicate builds a literal-only predicate for the still-image
// whitelist (built-in plus plugin-declared). It exists for statements that take
// no bound parameters; callers with a parameterised query should use
// imageExtensionsSQL so the values are bound instead.
func imageExtensionPredicate(column string) string {
	return "lower(" + column + ") IN (" + extensionLiterals(imageExtensions()) + ")"
}

// builtinImagePredicate is imageExtensionPredicate restricted to the formats the
// host decodes itself. Pipelines that open the file's own pixels (face
// analysis, embeddings) use it: a plugin can extract a JPEG preview for the
// grid, but it cannot hand the host a decodable bitmap, so those formats must
// stay out of decode-heavy work whether or not a plugin is installed.
func builtinImagePredicate(column string) string {
	return "lower(" + column + ") IN (" + extensionLiterals(builtinImageExtensionsList()) + ")"
}

func sortedExtensions(set map[string]struct{}) []string {
	result := make([]string, 0, len(set))
	for ext := range set {
		result = append(result, ext)
	}
	sort.Strings(result)
	return result
}

// extensionInSQL builds "lower(column) IN (?,?,...)" for a set of extensions.
// The column is a SQL identifier chosen by this package, never user input.
func extensionInSQL(column string, exts []string) (string, []any) {
	if len(exts) == 0 {
		return "0", nil
	}
	args := make([]any, len(exts))
	for i, ext := range exts {
		args[i] = NormalizeExtension(ext)
	}
	return "lower(" + column + ") IN (" + strings.TrimSuffix(strings.Repeat("?,", len(exts)), ",") + ")", args
}

// imageExtensionsSQL filters a column down to the extensions that currently
// count as images, including the ones plugins claim.
func imageExtensionsSQL(column string) (string, []any) {
	return extensionInSQL(column, imageExtensions())
}

// playableExtensionsSQL filters a column down to video and audio extensions.
func playableExtensionsSQL(column string) (string, []any) {
	return extensionInSQL(column, append(videoExtensions(), audioExtensions()...))
}

// videoExtensionsSQL filters a column down to video extensions.
func videoExtensionsSQL(column string) (string, []any) {
	return extensionInSQL(column, videoExtensions())
}
