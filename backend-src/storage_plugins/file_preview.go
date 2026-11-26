package storage_plugins

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

const FilePreviewMaxInputBytes int64 = 1 << 20
const FilePreviewMaxContentBytes = 512 << 10

type FilePreviewFormat struct {
	Extensions []string `json:"extensions"`
	Kind       string   `json:"kind"`
}

type FilePreviewProvider struct {
	ID      string              `json:"id"`
	Name    string              `json:"name"`
	Version string              `json:"version"`
	Formats []FilePreviewFormat `json:"formats"`
}

type FilePreviewResult struct {
	Kind     string `json:"kind"`
	Content  string `json:"content"`
	Encoding string `json:"encoding"`
}

func validateFilePreviewFormats(formats []FilePreviewFormat) error {
	if len(formats) == 0 || len(formats) > 32 {
		return errors.New("FILE_PREVIEW_INVALID_FORMATS")
	}
	seen := map[string]bool{}
	for _, format := range formats {
		if (format.Kind != "text" && format.Kind != "markdown") || len(format.Extensions) == 0 || len(format.Extensions) > 64 {
			return errors.New("FILE_PREVIEW_INVALID_FORMATS")
		}
		for _, ext := range format.Extensions {
			if !previewExtension.MatchString(ext) || seen[ext] {
				return errors.New("FILE_PREVIEW_INVALID_FORMATS")
			}
			seen[ext] = true
		}
	}
	return nil
}

func filePreviewKind(formats []FilePreviewFormat, extension string) string {
	for _, format := range formats {
		if slices.Contains(format.Extensions, extension) {
			return format.Kind
		}
	}
	return ""
}

func readFilePreviewFormats(ctx context.Context, runtime *LibraryRuntime) ([]FilePreviewFormat, error) {
	var response struct {
		Formats []FilePreviewFormat `json:"formats"`
	}
	if err := runtime.runtime.request(ctx, "file-preview.getFormats", nil, &response); err != nil {
		return nil, err
	}
	if err := validateFilePreviewFormats(response.Formats); err != nil {
		return nil, err
	}
	return response.Formats, nil
}

func (m *Manager) FilePreviewProviders(ctx context.Context, extension string) ([]FilePreviewProvider, error) {
	result := []FilePreviewProvider{}
	if m == nil {
		return nil, errors.New("FILE_PREVIEW_UNAVAILABLE")
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	for _, plugin := range m.ListPlugins() {
		if !plugin.Installed || !descriptorSupportsContribution(plugin, "file-preview", "1") {
			continue
		}
		m.mu.Lock()
		err := m.loadLibrarySettingsLocked()
		if err == nil {
			err = m.loadPluginSettingsLocked()
		}
		disabled := m.libraryDisabled[plugin.ID] || m.pluginDisabled[plugin.ID]
		m.mu.Unlock()
		if err != nil {
			return nil, err
		}
		if disabled {
			continue
		}
		formats, err := func() ([]FilePreviewFormat, error) {
			runtime, _, err := m.openExtensionRuntime(ctx, plugin.ID, true, "file-preview")
			if err != nil {
				return nil, err
			}
			defer runtime.Close()
			stop := context.AfterFunc(ctx, func() { _ = runtime.Close() })
			defer stop()
			return readFilePreviewFormats(ctx, runtime)
		}()
		if err != nil {
			return nil, fmt.Errorf("FILE_PREVIEW_PROVIDER_FAILED: %s: %w", plugin.ID, err)
		}
		if filePreviewKind(formats, extension) != "" {
			result = append(result, FilePreviewProvider{ID: plugin.ID, Name: plugin.Name, Version: plugin.Version, Formats: formats})
		}
	}
	return result, ctx.Err()
}

func validateFilePreviewResult(result FilePreviewResult, kind string) error {
	if result.Kind != kind || !utf8.ValidString(result.Content) || strings.ContainsRune(result.Content, 0) || len(result.Encoding) == 0 || len(result.Encoding) > 64 {
		return errors.New("FILE_PREVIEW_INVALID_RESULT")
	}
	if len(result.Content) > FilePreviewMaxContentBytes {
		return errors.New("FILE_PREVIEW_TOO_LARGE")
	}
	return nil
}

func (m *Manager) PreviewFile(ctx context.Context, pluginID string, file *os.File, extension, encoding string) (FilePreviewResult, error) {
	var result FilePreviewResult
	if !slices.Contains([]string{"auto", "utf-8", "utf-16le", "utf-16be", "gb18030", "big5"}, encoding) {
		return result, errors.New("FILE_PREVIEW_INVALID_ENCODING")
	}
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return result, errors.New("FILE_PREVIEW_INVALID_INPUT")
	}
	if info.Size() > FilePreviewMaxInputBytes {
		return result, errors.New("FILE_PREVIEW_TOO_LARGE")
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	runtime, _, err := m.openExtensionRuntime(ctx, pluginID, false, "file-preview")
	if err != nil {
		return result, fmt.Errorf("FILE_PREVIEW_UNAVAILABLE: %w", err)
	}
	defer runtime.Close()
	stop := context.AfterFunc(ctx, func() { _ = runtime.Close() })
	defer stop()
	formats, err := readFilePreviewFormats(ctx, runtime)
	if err != nil {
		return result, err
	}
	kind := filePreviewKind(formats, extension)
	if kind == "" {
		return result, errors.New("FILE_PREVIEW_UNSUPPORTED")
	}
	id, err := randomTransferID()
	if err != nil {
		return result, err
	}
	runtime.runtime.mu.Lock()
	runtime.runtime.transfers[id] = transfer{file: file, size: info.Size(), borrowed: true, budgeted: true, remainingBytes: FilePreviewMaxInputBytes, remainingCalls: 64}
	runtime.runtime.mu.Unlock()
	defer runtime.runtime.unregisterTransfer(id)
	request := map[string]any{"input": TransferHandle{ID: id, Size: info.Size()}, "extension": extension, "encoding": encoding, "maxContentBytes": FilePreviewMaxContentBytes}
	var raw json.RawMessage
	if err := runtime.runtime.request(ctx, "file-preview.preview", request, &raw); err != nil {
		return result, err
	}
	var wire struct {
		Kind     string  `json:"kind"`
		Content  *string `json:"content"`
		Encoding string  `json:"encoding"`
	}
	if !utf8.Valid(raw) || json.Unmarshal(raw, &wire) != nil || wire.Content == nil {
		return result, errors.New("FILE_PREVIEW_INVALID_RESULT")
	}
	result = FilePreviewResult{Kind: wire.Kind, Content: *wire.Content, Encoding: wire.Encoding}
	if err := validateFilePreviewResult(result, kind); err != nil {
		return FilePreviewResult{}, err
	}
	after, err := file.Stat()
	if err != nil || after.Size() != info.Size() || !after.ModTime().Equal(info.ModTime()) {
		return FilePreviewResult{}, errors.New("FILE_PREVIEW_SOURCE_CHANGED")
	}
	version, err := m.extensionPluginVersion(pluginID, "file-preview")
	if err != nil || version != runtime.Version {
		return FilePreviewResult{}, errors.New("FILE_PREVIEW_UNAVAILABLE")
	}
	select {
	case <-runtime.runtime.closed:
		return FilePreviewResult{}, errors.New("FILE_PREVIEW_UNAVAILABLE")
	default:
	}
	return result, ctx.Err()
}
