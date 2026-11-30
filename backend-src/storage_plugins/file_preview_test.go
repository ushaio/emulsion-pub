package storage_plugins

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestFilePreviewValidation(t *testing.T) {
	for _, formats := range [][]FilePreviewFormat{
		{}, {{Extensions: []string{"txt"}}},
		{{Extensions: []string{"../txt"}}},
		{{Extensions: []string{".txt", ".txt"}}},
	} {
		if validateFilePreviewFormats(formats) == nil {
			t.Fatalf("accepted invalid formats: %#v", formats)
		}
	}

}

func TestFilePreviewOfficialPlugin(t *testing.T) {
	m, err := NewManager(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	m.SetDeveloperMode(true)
	defer m.StopAll()
	source, err := filepath.Abs("../../../mo-gallery-plugin/plugins/text-preview")
	if err != nil {
		t.Fatal(err)
	}
	plugin, err := m.InstallPlugin(source)
	if err != nil {
		t.Fatal(err)
	}
	providers, err := m.FilePreviewProviders(context.Background(), ".md")
	if err != nil || len(providers) != 1 || providers[0].ID != plugin.ID || providers[0].Entry != "ui/index.html" {
		t.Fatalf("providers=%v error=%v", providers, err)
	}
	path := filepath.Join(t.TempDir(), "example.md")
	content := "# 你好\n\n**Markdown** <script>never executed</script>\n"
	if err := os.WriteFile(path, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
	file, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	call := FilePreviewCall{PluginVersion: plugin.Version, Method: "preview", Params: json.RawMessage(`{"encoding":"auto"}`)}
	raw, err := m.InvokeFilePreview(context.Background(), plugin.ID, file, ".md", call)
	var result struct{ Content, Kind, Encoding string }
	if err == nil {
		err = json.Unmarshal(raw, &result)
	}
	if err != nil || result.Content != content || result.Kind != "markdown" || result.Encoding != "utf-8" {
		t.Fatalf("preview=%#v error=%v", result, err)
	}
	if _, err := file.Stat(); err != nil {
		t.Fatal("borrowed file closed", err)
	}
	if _, err := m.InvokeFilePreview(context.Background(), plugin.ID, file, ".pdf", call); err == nil {
		t.Fatal("accepted unclaimed extension")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := m.InvokeFilePreview(ctx, plugin.ID, file, ".md", call); err == nil {
		t.Fatal("ignored cancellation")
	}
	if _, err := m.InvokeFilePreview(context.Background(), plugin.ID, file, ".md", FilePreviewCall{PluginVersion: "stale", Method: "preview", Params: json.RawMessage(`{}`)}); err == nil {
		t.Fatal("accepted stale plugin version")
	}
	if err := m.SetLibraryExtensionEnabled(plugin.ID, false); err != nil {
		t.Fatal(err)
	}
	providers, err = m.FilePreviewProviders(context.Background(), ".md")
	if err != nil || len(providers) != 0 {
		t.Fatal("disabled provider discovered", err)
	}
	if _, err := m.InvokeFilePreview(context.Background(), plugin.ID, file, ".md", call); err == nil {
		t.Fatal("disabled provider executed")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.libraryRuntimes) != 0 || len(m.librarySlots) != 0 || len(m.libraryDiscoverySlots) != 0 {
		t.Fatal("preview runtime leaked")
	}
}
