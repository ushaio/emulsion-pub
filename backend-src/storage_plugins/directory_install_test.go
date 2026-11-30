package storage_plugins

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDirectoryInstallationInEveryBuild(t *testing.T) {
	for _, development := range []bool{false, true} {
		name := "production"
		if development {
			name = "development"
		}
		t.Run(name, func(t *testing.T) {
			manager, err := NewManager(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			manager.SetDeveloperMode(development)
			defer manager.StopAll()
			source := t.TempDir()
			manifest := `{"id":"directory-test","version":"1.0.0","coreApiVersion":"1","runtime":{"type":"node","version":"node22","entry":"main.mjs"},"contributions":[{"domain":"file-preview","apiVersion":"1","capabilities":["preview"]}],"permissions":[],"ui":{"entry":"ui/index.html"}}`
			writeManifest := func(value string) {
				t.Helper()
				if err := os.WriteFile(filepath.Join(source, "manifest.json"), []byte(value), 0600); err != nil {
					t.Fatal(err)
				}
			}
			writeManifest(manifest)
			if err := os.MkdirAll(filepath.Join(source, "ui"), 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(source, "ui", "index.html"), []byte("<!doctype html><title>Viewer</title>"), 0600); err != nil {
				t.Fatal(err)
			}
			if _, err := manager.InstallSystemPlugin(source); err == nil {
				t.Fatal("missing entry accepted")
			}
			if err := os.WriteFile(filepath.Join(source, "main.mjs"), []byte("export {}\n"), 0600); err != nil {
				t.Fatal(err)
			}
			writeManifest(strings.Replace(manifest, `"ui/index.html"`, `"ui/missing.html"`, 1))
			if _, err := manager.InstallSystemPlugin(source); err == nil {
				t.Fatal("missing viewer UI accepted")
			}
			writeManifest(strings.Replace(manifest, `"permissions":[]`, `"permissions":["unknown:permission"]`, 1))
			if _, err := manager.InstallSystemPlugin(source); err == nil {
				t.Fatal("invalid permissions accepted")
			}
			writeManifest(strings.Replace(manifest, `"main.mjs"`, `"../main.mjs"`, 1))
			if _, err := manager.InstallSystemPlugin(source); err == nil {
				t.Fatal("entry outside directory accepted")
			}
			writeManifest(manifest)
			plugin, err := manager.InstallSystemPlugin(source)
			if err != nil {
				t.Fatal(err)
			}
			if plugin.ID != "directory-test" || !plugin.Installed {
				t.Fatalf("unexpected plugin: %#v", plugin)
			}
			installed, err := os.ReadFile(filepath.Join(filepath.Dir(plugin.ManifestPath), "main.mjs"))
			if err != nil || string(installed) != "export {}\n" {
				t.Fatalf("installed entry: %q, %v", installed, err)
			}
		})
	}
}
