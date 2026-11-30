package config

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestApplicationDataDefaultRoot(t *testing.T) {
	base := t.TempDir()
	t.Setenv("APPDATA", base)
	t.Setenv("HOME", base)
	t.Setenv("XDG_CONFIG_HOME", base)
	t.Setenv("EMULSION_DATA_DIR", "unused")
	if err := os.Unsetenv("EMULSION_DATA_DIR"); err != nil {
		t.Fatal(err)
	}
	want := filepath.Join(base, "Emulsion", "data")
	if runtime.GOOS == "darwin" {
		want = filepath.Join(base, "Library", "Application Support", "Emulsion", "data")
	}
	if got := ConfigDir(); got != want {
		t.Fatalf("ConfigDir() = %q, want %q", got, want)
	}
}

func TestApplicationDataOverrideAndConfigPersistence(t *testing.T) {
	base := t.TempDir()
	root := filepath.Join(base, "个人 数据")
	t.Setenv("APPDATA", base)
	t.Setenv("EMULSION_DATA_DIR", root)
	legacy := filepath.Join(base, "mo-gallery-desktop", "keep.txt")
	if err := os.MkdirAll(filepath.Dir(legacy), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(legacy, []byte("legacy"), 0600); err != nil {
		t.Fatal(err)
	}
	if got := ConfigDir(); got != filepath.Join(root, "data") {
		t.Fatalf("ConfigDir() = %q, want the explicit root's data child", got)
	}
	for name, got := range map[string]string{"db": DBDir(), "config": SettingsDir(), "logs": LogDir(), "cache": CacheDir(), "workspaces/articles": DefaultArticleWorkspaceDir()} {
		if want := filepath.Join(root, "data", name); got != want {
			t.Errorf("%s directory = %q, want %q", name, got, want)
		}
	}
	cfg, err := Load("")
	if err != nil {
		t.Fatal(err)
	}
	cfg.UI.Language = "zh"
	if err := cfg.Save(""); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(root, "data", "config", "config.json")); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(legacy); err != nil || string(data) != "legacy" {
		t.Fatalf("legacy data modified: %s, %v", data, err)
	}
	custom := filepath.Join(base, "explicit", "config.json")
	if _, err := Load(custom); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(custom); err != nil {
		t.Fatal(err)
	}
}

func TestApplicationDataStartupValidation(t *testing.T) {
	base := t.TempDir()
	t.Setenv("APPDATA", base)
	t.Setenv("HOME", base)
	t.Setenv("XDG_CONFIG_HOME", base)
	invalidRoots := []string{"", "relative/profile", filepath.VolumeName(base) + string(filepath.Separator)}
	if runtime.GOOS == "windows" {
		invalidRoots = append(invalidRoots, `/profile`, `\profile`)
	}
	for _, invalid := range invalidRoots {
		t.Run(invalid, func(t *testing.T) {
			t.Setenv("EMULSION_DATA_DIR", invalid)
			if err := InitializeAppData(); err == nil {
				t.Fatalf("InitializeAppData accepted %q", invalid)
			}
			if _, err := Load(""); err == nil {
				t.Fatalf("Load accepted %q", invalid)
			}
		})
	}
	if entries, err := os.ReadDir(base); err != nil || len(entries) != 0 {
		t.Fatalf("invalid roots wrote application data: %v, %v", entries, err)
	}
	file := filepath.Join(base, "not-a-directory")
	if err := os.WriteFile(file, []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("EMULSION_DATA_DIR", file)
	if err := InitializeAppData(); err == nil {
		t.Fatal("accepted a regular file as data root")
	}
	root := filepath.Join(base, "custom", "资料")
	t.Setenv("EMULSION_DATA_DIR", root)
	if err := InitializeAppData(); err != nil {
		t.Fatal(err)
	}
	if os.Getenv("EMULSION_DATA_DIR") != root || AppDataDir() != root {
		t.Fatal("root not exported to descendant processes")
	}
	if want := filepath.Join(root, "webview2"); WebviewDataDir() != want {
		t.Fatalf("native profile = %q, want %q", WebviewDataDir(), want)
	}
}
