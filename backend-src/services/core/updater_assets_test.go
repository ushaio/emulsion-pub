package core

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestInstallerReleaseAssets(t *testing.T) {
	var release releaseDocument
	if err := json.Unmarshal([]byte(`{"assets":[
		{"name":"emulsion-0.8.3.1-windows-amd64-portable.zip"},
		{"name":"emulsion-0.8.3.1-windows-amd64-setup.exe"},
		{"name":"emulsion-0.8.3.1-macos-universal.pkg"},
		{"name":"emulsion-0.8.3.1-macos-arm64.pkg"},
		{"name":"emulsion-0.8.3.1-linux-amd64.AppImage"},
		{"name":"emulsion-0.8.3.1-linux-amd64.deb"},
		{"name":"emulsion-0.8.3.1-linux-amd64.rpm"},
		{"name":"emulsion-0.8.3.1-linux-arm64.deb"},
		{"name":"emulsion-0.8.3.1-linux-arm64.rpm"}
	]}`), &release); err != nil {
		t.Fatal(err)
	}
	for _, fixture := range []struct {
		name, platform, arch, manager, asset, mode string
	}{
		{"Windows", "windows", "amd64", "", "emulsion-0.8.3.1-windows-amd64-setup.exe", "installer"},
		{"macOS native", "darwin", "arm64", "", "emulsion-0.8.3.1-macos-arm64.pkg", "installer"},
		{"macOS universal", "darwin", "amd64", "", "emulsion-0.8.3.1-macos-universal.pkg", "installer"},
		// Linux 已不再支持：即使清单里仍有 deb/rpm/AppImage，也不得选中任何一项。
		{"Linux deb amd64", "linux", "amd64", "dpkg", "", ""},
		{"Linux rpm arm64", "linux", "arm64", "rpm", "", ""},
	} {
		t.Run(fixture.name, func(t *testing.T) {
			binDir := t.TempDir()
			t.Setenv("PATH", binDir)
			if fixture.manager != "" {
				name := fixture.manager
				if runtime.GOOS == "windows" {
					name += ".exe"
					t.Setenv("PATHEXT", ".EXE")
				}
				if err := os.WriteFile(filepath.Join(binDir, name), nil, 0o755); err != nil {
					t.Fatal(err)
				}
			}
			asset := selectReleaseAsset(release, fixture.platform, fixture.arch)
			if fixture.asset == "" {
				if asset != nil {
					t.Fatalf("expected no compatible installer, got %#v", asset)
				}
				return
			}
			if asset == nil || asset.Name != fixture.asset || asset.InstallMode != fixture.mode {
				t.Fatalf("selected %#v, want %s (%s)", asset, fixture.asset, fixture.mode)
			}
		})
	}
}
