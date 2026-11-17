package storage_plugins

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image/jpeg"
	"io"
	"os"
	"regexp"
	"strings"
	"time"
)

const ErrorImagePreviewRequired = "image_preview_plugin_required"
const previewMaxBytes int64 = 32 << 20
const previewMaxPixels int64 = 80_000_000
const jsSafeInteger int64 = 1<<53 - 1

// No paths cross the protocol. A provider can only select a JPEG range in input.
type ImagePreviewFormat struct {
	Extensions []string `json:"extensions"`
	Format     string   `json:"format"`
	MimeType   string   `json:"mimeType"`
}
type ImagePreviewRange struct {
	MimeType string `json:"mimeType"`
	Offset   int64  `json:"offset"`
	Length   int64  `json:"length"`
	Width    int64  `json:"width"`
	Height   int64  `json:"height"`
}

func ImagePreviewRequired() error {
	return fmt.Errorf("%s: 请安装并启用对应的图像预览插件，然后修复缩略图 / Install and enable an image preview plugin, then repair thumbnails", ErrorImagePreviewRequired)
}

var previewExtension = regexp.MustCompile(`^\.[a-z0-9]{1,16}$`)

func validatePreviewFormats(formats []ImagePreviewFormat) error {
	if len(formats) == 0 || len(formats) > 32 {
		return errors.New("invalid preview formats")
	}
	seen := map[string]bool{}
	for _, f := range formats {
		if len(f.Format) == 0 || len(f.Format) > 64 || !strings.HasPrefix(f.MimeType, "image/") || len(f.MimeType) > 128 || len(f.Extensions) == 0 || len(f.Extensions) > 16 {
			return errors.New("invalid preview format")
		}
		for _, ext := range f.Extensions {
			if !previewExtension.MatchString(ext) || seen[ext] {
				return errors.New("invalid or duplicate preview extension")
			}
			seen[ext] = true
		}
	}
	return nil
}

// ExtractImagePreview borrows one already-open regular file. It never opens its
// name, and validates the result against this same descriptor before returning.
// Each operation resolves the live catalog; no provider or disabled state cache.
func (m *Manager) ExtractImagePreview(ctx context.Context, file *os.File, extension string, maxBytes, maxPixels int64) ([]byte, error) {
	if m == nil {
		return nil, ImagePreviewRequired()
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() < 0 || info.Size() > jsSafeInteger {
		return nil, errors.New("invalid preview input")
	}
	extension = strings.ToLower(extension)
	if !previewExtension.MatchString(extension) {
		return nil, errors.New("invalid preview extension")
	}
	maxBytes = min(maxBytes, previewMaxBytes)
	maxPixels = min(maxPixels, previewMaxPixels)
	if maxBytes <= 0 || maxPixels <= 0 {
		return nil, errors.New("invalid preview limits")
	}
	for _, p := range m.ListPlugins() {
		if !p.Installed || !descriptorSupportsContribution(p, "image-preview", "1") {
			continue
		}
		if _, err := m.extensionPluginVersion(p.ID, "image-preview"); err != nil {
			continue
		}
		r, _, err := m.openExtensionRuntime(ctx, p.ID, false, "image-preview")
		if err != nil {
			return nil, err
		}
		data, matched, err := func() ([]byte, bool, error) {
			defer r.Close()
			stop := context.AfterFunc(ctx, func() { _ = r.Close() })
			defer stop()
			var formats struct {
				Formats []ImagePreviewFormat `json:"formats"`
			}
			if err := r.runtime.request(ctx, "image-preview.getFormats", nil, &formats); err != nil {
				return nil, false, err
			}
			if err := validatePreviewFormats(formats.Formats); err != nil {
				return nil, false, err
			}
			matched := false
			for _, f := range formats.Formats {
				for _, ext := range f.Extensions {
					matched = matched || ext == extension
				}
			}
			if !matched {
				return nil, false, nil
			}
			id, err := randomTransferID()
			if err != nil {
				return nil, true, err
			}
			r.runtime.mu.Lock()
			r.runtime.transfers[id] = transfer{file: file, size: info.Size(), borrowed: true, budgeted: true, remainingBytes: 128 << 20, remainingCalls: 4096}
			r.runtime.mu.Unlock()
			defer r.runtime.unregisterTransfer(id)
			var result ImagePreviewRange
			input := map[string]any{"input": TransferHandle{ID: id, Size: info.Size()}, "extension": extension, "maxPreviewBytes": maxBytes, "maxPixels": maxPixels}
			if err := r.runtime.request(ctx, "image-preview.extract", input, &result); err != nil {
				return nil, true, err
			}
			data, err := validateImagePreview(ctx, file, info, result, maxBytes, maxPixels)
			if err != nil {
				return nil, true, err
			}
			version, err := m.extensionPluginVersion(p.ID, "image-preview")
			if err != nil || version != r.Version {
				return nil, true, errors.New("image preview provider changed or disabled")
			}
			select {
			case <-r.runtime.closed:
				return nil, true, errors.New("image preview provider stopped")
			default:
			}
			return data, true, nil
		}()
		if err != nil {
			return nil, err
		}
		if matched {
			return data, nil
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return nil, ImagePreviewRequired()
}

type previewContextReader struct {
	ctx    context.Context
	reader io.Reader
}

func (r previewContextReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.reader.Read(p)
}

// PreviewFormats reports the image formats every installed and enabled
// image-preview plugin declares. The library uses it to learn which extensions
// are images while a plugin is installed, so callers should only run it when the
// installed or enabled set may have changed: answering starts the plugins.
func (m *Manager) PreviewFormats(ctx context.Context) []ImagePreviewFormat {
	if m == nil {
		return nil
	}
	claimed := map[string]bool{}
	result := []ImagePreviewFormat{}
	for _, p := range m.ListPlugins() {
		if !p.Installed || !descriptorSupportsContribution(p, "image-preview", "1") {
			continue
		}
		if _, err := m.extensionPluginVersion(p.ID, "image-preview"); err != nil {
			continue
		}
		formats, err := m.previewFormatsFrom(ctx, p.ID)
		if err != nil {
			continue
		}
		for _, format := range formats {
			extensions := make([]string, 0, len(format.Extensions))
			for _, ext := range format.Extensions {
				if claimed[ext] {
					continue
				}
				claimed[ext] = true
				extensions = append(extensions, ext)
			}
			if len(extensions) == 0 {
				continue
			}
			result = append(result, ImagePreviewFormat{Extensions: extensions, Format: format.Format, MimeType: format.MimeType})
		}
	}
	return result
}

func (m *Manager) previewFormatsFrom(ctx context.Context, id string) ([]ImagePreviewFormat, error) {
	openCtx, cancelOpen := context.WithTimeout(ctx, 10*time.Second)
	defer cancelOpen()
	runtime, _, err := m.openExtensionRuntime(openCtx, id, true, "image-preview")
	if err != nil {
		return nil, err
	}
	defer runtime.Close()
	requestCtx, cancelRequest := context.WithTimeout(ctx, 5*time.Second)
	defer cancelRequest()
	var formats struct {
		Formats []ImagePreviewFormat `json:"formats"`
	}
	if err := runtime.runtime.request(requestCtx, "image-preview.getFormats", nil, &formats); err != nil {
		return nil, err
	}
	if err := validatePreviewFormats(formats.Formats); err != nil {
		return nil, err
	}
	return formats.Formats, nil
}

func validateImagePreview(ctx context.Context, file *os.File, before os.FileInfo, result ImagePreviewRange, maxBytes, maxPixels int64) ([]byte, error) {
	if result.MimeType != "image/jpeg" || result.Offset < 0 || result.Offset > jsSafeInteger || result.Length <= 0 || result.Length > min(maxBytes, previewMaxBytes) || result.Offset > before.Size() || result.Length > before.Size()-result.Offset || result.Width <= 0 || result.Height <= 0 || result.Width > 65535 || result.Height > 65535 || result.Width > min(maxPixels, previewMaxPixels)/result.Height {
		return nil, errors.New("image preview range or dimensions exceed limits")
	}
	data := make([]byte, int(result.Length))
	if _, err := io.ReadFull(previewContextReader{ctx, io.NewSectionReader(file, result.Offset, result.Length)}, data); err != nil {
		return nil, errors.New("preview input read failed")
	}
	config, err := jpeg.DecodeConfig(bytes.NewReader(data))
	if err != nil || int64(config.Width) != result.Width || int64(config.Height) != result.Height {
		return nil, errors.New("image preview JPEG dimensions mismatch")
	}
	decoded, err := jpeg.Decode(previewContextReader{ctx, bytes.NewReader(data)})
	if err != nil {
		return nil, fmt.Errorf("invalid preview JPEG: %w", err)
	}
	if int64(decoded.Bounds().Dx()) != result.Width || int64(decoded.Bounds().Dy()) != result.Height {
		return nil, errors.New("decoded preview dimensions mismatch")
	}
	after, err := file.Stat()
	if err != nil || !os.SameFile(before, after) || before.Size() != after.Size() || !before.ModTime().Equal(after.ModTime()) {
		return nil, errors.New("image preview source changed")
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return data, nil
}
