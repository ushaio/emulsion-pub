package storage_plugins

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDataLayoutPluginSettingsAndAssets(t *testing.T) {
	root := t.TempDir()
	settings := filepath.Join(root, "config")
	if err := os.MkdirAll(settings, 0700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"plugin-settings.json", "library-extensions.json"} {
		if err := os.WriteFile(filepath.Join(settings, name), []byte(`{"fixture":true}`), 0600); err != nil {
			t.Fatal(err)
		}
	}
	m, err := NewManager(root)
	if err != nil {
		t.Fatal(err)
	}
	if m.pluginDir != filepath.Join(root, "extensions", "plugin") {
		t.Fatalf("plugin directory: %s", m.pluginDir)
	}
	if m.PluginEnabled("fixture") {
		t.Fatal("stored plugin switch not read from config")
	}
	if err := m.loadLibrarySettingsLocked(); err != nil {
		t.Fatal(err)
	}
	if !m.libraryDisabled["fixture"] {
		t.Fatal("stored extension switch not read from config")
	}
	if !strings.HasPrefix(nodeRuntimeBundleRoot(root), filepath.Join(root, "runtimes")+string(filepath.Separator)) {
		t.Fatal("managed Node outside runtimes")
	}
}
