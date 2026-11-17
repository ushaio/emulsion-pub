package local_library

import (
	"context"
	"mo-gallery-desktop/storage_plugins"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func installedPreviewTestContext(t *testing.T) context.Context {
	t.Helper()
	source := os.Getenv("MO_TEST_PREVIEW_PLUGIN")
	if source == "" {
		t.Skip("set MO_TEST_PREVIEW_PLUGIN to the unpacked image-preview plugin for integration tests")
	}
	plugins, err := storage_plugins.NewManager(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	plugins.SetDeveloperMode(true)
	if _, err := plugins.InstallPlugin(source); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(plugins.StopAll)
	return context.WithValue(context.Background(), imagePreviewContextKey{}, imagePreviewProvider(plugins))
}

func TestImagePreviewActual3FRPlugin(t *testing.T) {
	ctx := installedPreviewTestContext(t)
	path := write3FRFixture(t, "plugin.3fr")
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	result := inspectMediaContext(ctx, path, info)
	if result.PreviewStatus != "pending" || result.Width != threeFRPreviewWidth || result.Height != threeFRPreviewHeight {
		t.Fatalf("inspection: %+v", result)
	}
	if _, err := decodeImageContext(ctx, path); err != nil {
		t.Fatal(err)
	}
	rendered, err := renderJPEGDerivative(ctx, path, filepath.Join(t.TempDir(), "thumb.jpg"), thumbnailSizePolicy(), 1)
	if err != nil || len(rendered.Colors) == 0 {
		t.Fatalf("thumbnail: %+v %v", rendered, err)
	}
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if _, err := rawPreviewForFile(ctx, f, validateOriginalViewDimensions); err != nil {
		t.Fatal(err)
	}
	if _, err := embeddedRAWPreviewWithValidator(context.Background(), f, validateDimensions); err == nil || !strings.Contains(err.Error(), storage_plugins.ErrorImagePreviewRequired) {
		t.Fatal("legacy fallback", err)
	}
	plugins := ctx.Value(imagePreviewContextKey{}).(*storage_plugins.Manager)
	for _, p := range plugins.ListPlugins() {
		if p.Installed {
			if err := plugins.SetLibraryExtensionEnabled(p.ID, false); err != nil {
				t.Fatal(err)
			}
		}
	}
	if _, err := decodeImageContext(ctx, path); err == nil || !strings.Contains(err.Error(), storage_plugins.ErrorImagePreviewRequired) {
		t.Fatal("disabled provider cached", err)
	}
}
