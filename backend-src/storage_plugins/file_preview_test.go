package storage_plugins

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestFilePreviewValidation(t *testing.T) {
	for _, formats := range [][]FilePreviewFormat{
		{}, {{Extensions: []string{".txt"}, Kind: "html"}},
		{{Extensions: []string{"../txt"}, Kind: "text"}},
		{{Extensions: []string{".txt", ".txt"}, Kind: "text"}},
	} {
		if validateFilePreviewFormats(formats) == nil {
			t.Fatalf("accepted invalid formats: %#v", formats)
		}
	}
	if err := validateFilePreviewResult(FilePreviewResult{Kind: "text", Content: "", Encoding: "utf-8"}, "text"); err != nil {
		t.Fatal("empty file rejected", err)
	}
	for _, result := range []FilePreviewResult{
		{Kind: "html", Content: "<script>bad()</script>", Encoding: "utf-8"},
		{Kind: "text", Content: "a\x00b", Encoding: "utf-8"},
		{Kind: "text", Content: strings.Repeat("x", FilePreviewMaxContentBytes+1), Encoding: "utf-8"},
	} {
		if validateFilePreviewResult(result, "text") == nil {
			t.Fatalf("accepted invalid result kind=%s length=%d", result.Kind, len(result.Content))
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
	if err != nil || len(providers) != 1 || providers[0].ID != plugin.ID {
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
	result, err := m.PreviewFile(context.Background(), plugin.ID, file, ".md", "auto")
	if err != nil || result.Content != content || result.Kind != "markdown" || result.Encoding != "utf-8" {
		t.Fatalf("preview=%#v error=%v", result, err)
	}
	if _, err := file.Stat(); err != nil {
		t.Fatal("borrowed file closed", err)
	}
	if _, err := m.PreviewFile(context.Background(), plugin.ID, file, ".pdf", "auto"); err == nil {
		t.Fatal("accepted unclaimed extension")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := m.PreviewFile(ctx, plugin.ID, file, ".md", "auto"); err == nil {
		t.Fatal("ignored cancellation")
	}
	if _, err := m.PreviewFile(context.Background(), plugin.ID, file, ".md", "guess"); err == nil {
		t.Fatal("accepted unknown encoding")
	}
	if err := m.SetLibraryExtensionEnabled(plugin.ID, false); err != nil {
		t.Fatal(err)
	}
	providers, err = m.FilePreviewProviders(context.Background(), ".md")
	if err != nil || len(providers) != 0 {
		t.Fatal("disabled provider discovered", err)
	}
	if _, err := m.PreviewFile(context.Background(), plugin.ID, file, ".md", "auto"); err == nil {
		t.Fatal("disabled provider executed")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.libraryRuntimes) != 0 || len(m.librarySlots) != 0 || len(m.libraryDiscoverySlots) != 0 {
		t.Fatal("preview runtime leaked")
	}
}
