package storage_plugins

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"slices"
	"time"
	"unicode/utf8"
)

const FilePreviewMaxReadBytes int64 = 64 << 20
const FilePreviewMaxResultBytes = 3 << 20
const FilePreviewMaxRequestBytes = 64 << 10

var filePreviewMethod = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9._-]{0,63}$`)

type FilePreviewFormat struct {
	Extensions []string `json:"extensions"`
}

type FilePreviewProvider struct {
	ID      string              `json:"id"`
	Name    string              `json:"name"`
	Version string              `json:"version"`
	Entry   string              `json:"entry"`
	Formats []FilePreviewFormat `json:"formats"`
}

type FilePreviewCall struct {
	PluginVersion string          `json:"pluginVersion"`
	Method        string          `json:"method"`
	Params        json.RawMessage `json:"params"`
}

func validateFilePreviewCall(call FilePreviewCall) error {
	if !filePreviewMethod.MatchString(call.Method) || len(call.PluginVersion) == 0 || len(call.PluginVersion) > 64 || len(call.Params) > FilePreviewMaxRequestBytes || !json.Valid(call.Params) {
		return errors.New("FILE_PREVIEW_INVALID_CALL")
	}
	return nil
}

func validateFilePreviewFormats(formats []FilePreviewFormat) error {
	if len(formats) == 0 || len(formats) > 32 {
		return errors.New("FILE_PREVIEW_INVALID_FORMATS")
	}
	seen := map[string]bool{}
	for _, format := range formats {
		if len(format.Extensions) == 0 || len(format.Extensions) > 64 {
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

func filePreviewSupports(formats []FilePreviewFormat, extension string) bool {
	for _, format := range formats {
		if slices.Contains(format.Extensions, extension) {
			return true
		}
	}
	return false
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
		if filePreviewSupports(formats, extension) && plugin.UI != nil {
			result = append(result, FilePreviewProvider{ID: plugin.ID, Name: plugin.Name, Version: plugin.Version, Entry: plugin.UI.Entry, Formats: formats})
		}
	}
	return result, ctx.Err()
}

func validateFilePreviewResult(result json.RawMessage) error {
	if len(result) > FilePreviewMaxResultBytes {
		return errors.New("FILE_PREVIEW_RESULT_TOO_LARGE")
	}
	if !utf8.Valid(result) || !json.Valid(result) {
		return errors.New("FILE_PREVIEW_INVALID_RESULT")
	}
	return nil
}

func (m *Manager) InvokeFilePreview(ctx context.Context, pluginID string, file *os.File, extension string, call FilePreviewCall) (json.RawMessage, error) {
	var result json.RawMessage
	if err := validateFilePreviewCall(call); err != nil {
		return nil, err
	}
	version, err := m.extensionPluginVersion(pluginID, "file-preview")
	if err != nil || version != call.PluginVersion {
		return nil, errors.New("FILE_PREVIEW_UNAVAILABLE")
	}

	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return result, errors.New("FILE_PREVIEW_INVALID_INPUT")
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
	if !filePreviewSupports(formats, extension) {
		return result, errors.New("FILE_PREVIEW_UNSUPPORTED")
	}
	id, err := randomTransferID()
	if err != nil {
		return result, err
	}
	runtime.runtime.mu.Lock()
	runtime.runtime.transfers[id] = transfer{file: file, size: info.Size(), borrowed: true, budgeted: true, remainingBytes: FilePreviewMaxReadBytes, remainingCalls: 1024}
	runtime.runtime.mu.Unlock()
	defer runtime.runtime.unregisterTransfer(id)
	request := map[string]any{"input": TransferHandle{ID: id, Size: info.Size()}, "extension": extension, "method": call.Method, "params": call.Params}
	if runtime.Version != call.PluginVersion {
		return nil, errors.New("FILE_PREVIEW_UNAVAILABLE")
	}
	if err := runtime.runtime.request(ctx, "file-preview.invoke", request, &result); err != nil {
		return nil, err
	}
	if err := validateFilePreviewResult(result); err != nil {
		return nil, err
	}

	after, err := file.Stat()
	if err != nil || after.Size() != info.Size() || !after.ModTime().Equal(info.ModTime()) {
		return nil, errors.New("FILE_PREVIEW_SOURCE_CHANGED")
	}
	version, err = m.extensionPluginVersion(pluginID, "file-preview")
	if err != nil || version != runtime.Version {
		return nil, errors.New("FILE_PREVIEW_UNAVAILABLE")
	}
	select {
	case <-runtime.runtime.closed:
		return nil, errors.New("FILE_PREVIEW_UNAVAILABLE")
	default:
	}
	return result, ctx.Err()
}
