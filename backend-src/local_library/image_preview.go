package local_library

import (
	"bytes"
	"context"
	"image/jpeg"
	"mo-gallery-desktop/storage_plugins"
	"os"
	"path/filepath"
	"strings"
)

// Immutable, per-operation injection; never a process-wide decoder hook.
type imagePreviewProvider interface {
	ExtractImagePreview(context.Context, *os.File, string, int64, int64) ([]byte, error)
}
type imagePreviewContextKey struct{}

func (m *Manager) imagePreviewContext(ctx context.Context) context.Context {
	m.mu.RLock()
	provider := m.extensions
	m.mu.RUnlock()
	if provider == nil {
		return ctx
	}
	return context.WithValue(ctx, imagePreviewContextKey{}, imagePreviewProvider(provider))
}
func pluginPreview(ctx context.Context, file *os.File, extension string, validate func(int, int) error) ([]byte, error) {
	provider, _ := ctx.Value(imagePreviewContextKey{}).(imagePreviewProvider)
	if provider == nil {
		return nil, storage_plugins.ImagePreviewRequired()
	}
	data, err := provider.ExtractImagePreview(ctx, file, strings.ToLower(extension), 32<<20, 80_000_000)
	if err != nil {
		return nil, err
	}
	config, err := jpeg.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	if err := validate(config.Width, config.Height); err != nil {
		return nil, err
	}
	return data, nil
}
func rawPreviewForFile(ctx context.Context, file *os.File, validate func(int, int) error) ([]byte, error) {
	if strings.EqualFold(filepath.Ext(file.Name()), ".3fr") {
		return pluginPreview(ctx, file, ".3fr", validate)
	}
	return embeddedRAWPreviewWithValidator(ctx, file, validate)
}
