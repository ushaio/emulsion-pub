package core

import (
	"encoding/json"
	"runtime"
	"strings"
	"testing"
)

// v2 清单：版本 / 发布时间 / 说明挂在 releases.<platform>，客户端只读自己平台那一条。
func TestUpdateInfoUsesPlatformLane(t *testing.T) {
	if runtime.GOOS != "windows" && runtime.GOOS != "darwin" {
		t.Skip("只在桌面端支持的平台上验证")
	}
	ownPlatform := manifestPlatformName(runtime.GOOS)
	expectedVersion := "0.9.2"
	expectedNotes := "Windows 说明"
	expectedPublishedAt := "2026-01-02T03:04:05Z"
	if ownPlatform == "macos" {
		expectedVersion = "0.9.7"
		expectedNotes = "macOS 说明"
		expectedPublishedAt = "2026-02-03T04:05:06Z"
	}

	payload, _ := json.Marshal(map[string]any{
		"schema_version": 2,
		"html_url":       "https://mo.shaio.top/download",
		"generated_at":   "2026-01-02T03:04:05Z",
		"releases": map[string]any{
			"windows": map[string]any{"version": "0.9.2", "published_at": "2026-01-02T03:04:05Z", "notes": "## v0.9.2\nWindows 说明"},
			"macos":   map[string]any{"version": "0.9.7", "published_at": "2026-02-03T04:05:06Z", "notes": "## v0.9.7\nmacOS 说明"},
		},
		"assets": []map[string]any{
			{"name": "emulsion-0.9.2-windows-amd64-setup.exe", "platform": "windows", "arch": "amd64",
				"install_mode": "installer", "version": "0.9.2",
				"browser_download_url": "https://mo-dl.shaio.top/releases/0.9.2/emulsion-0.9.2-windows-amd64-setup.exe",
				"size":                 1024, "digest": testDigest},
			{"name": "emulsion-0.9.7-macos-arm64.dmg", "platform": "macos", "arch": "arm64",
				"install_mode": "installer", "version": "0.9.7",
				"browser_download_url": "https://mo-dl.shaio.top/releases/0.9.7/emulsion-0.9.7-macos-arm64.dmg",
				"size":                 1024, "digest": testDigest},
		},
	})
	var release releaseDocument
	if err := json.Unmarshal(payload, &release); err != nil {
		t.Fatal(err)
	}

	info, err := buildUpdateInfo(&release, expectedVersion)
	if err != nil {
		t.Fatal(err)
	}
	if info.LatestVersion != expectedVersion || info.UpdateAvailable {
		t.Fatalf("当前已是本平台最新版本，应判定无更新，实际 %#v", info)
	}
	if info.PublishedAt != expectedPublishedAt {
		t.Errorf("应取本平台 lane 的发布时间 %q，实际 %q", expectedPublishedAt, info.PublishedAt)
	}
	if !strings.Contains(info.Notes, expectedNotes) {
		t.Errorf("发布说明应取本平台 lane（%q），实际 %q", expectedNotes, info.Notes)
	}

	newerVersion := "0.9.1"
	if ownPlatform == "macos" {
		newerVersion = "0.9.6"
	}
	newer, err := buildUpdateInfo(&release, newerVersion)
	if err != nil {
		t.Fatal(err)
	}
	if !newer.UpdateAvailable || newer.LatestVersion != expectedVersion {
		t.Fatalf("应从 %s 提示更新到本平台的 %s，实际 %#v", newerVersion, expectedVersion, newer)
	}
}

// 结构化字段匹配：文件名不再按约定命名也能选中正确的包（下载页与客户端共用同一套字段）。
func TestSelectReleaseAssetPrefersStructuredFields(t *testing.T) {
	var release releaseDocument
	if err := json.Unmarshal([]byte(`{"assets":[
		{"name":"Emulsion Setup.exe","platform":"windows","arch":"amd64","install_mode":"installer","version":"0.9.7",
		 "browser_download_url":"https://mo-dl.shaio.top/releases/0.9.7/Emulsion%20Setup.exe","size":1,"digest":"sha256:0000000000000000000000000000000000000000000000000000000000000000"},
		{"name":"Emulsion Portable.zip","platform":"windows","arch":"amd64","install_mode":"portable","version":"0.9.7",
		 "browser_download_url":"https://mo-dl.shaio.top/releases/0.9.7/Emulsion%20Portable.zip","size":1,"digest":"sha256:0000000000000000000000000000000000000000000000000000000000000000"},
		{"name":"Emulsion Mac Installer.pkg","platform":"macos","arch":"arm64","install_mode":"installer","version":"0.9.7",
		 "browser_download_url":"https://mo-dl.shaio.top/releases/0.9.7/Emulsion%20Mac%20Installer.pkg","size":1,"digest":"sha256:0000000000000000000000000000000000000000000000000000000000000000"}
	]}`), &release); err != nil {
		t.Fatal(err)
	}

	windows := selectReleaseAsset(release, "windows", "amd64")
	if windows == nil || windows.Name != "Emulsion Setup.exe" {
		t.Fatalf("应按 platform/arch/install_mode 选中 Windows 安装包，实际 %#v", windows)
	}
	if windows.InstallMode != "installer" || windows.Version != "0.9.7" {
		t.Errorf("选中资产带错了元信息: %#v", windows)
	}

	mac := selectReleaseAsset(release, "darwin", "arm64")
	if mac == nil || mac.Name != "Emulsion Mac Installer.pkg" {
		t.Fatalf("应按字段选中 macOS 安装包，实际 %#v", mac)
	}

	// 只有 portable 包时不选：不能拿它覆盖安装。
	var portableOnly releaseDocument
	if err := json.Unmarshal([]byte(`{"assets":[
		{"name":"Emulsion Portable.zip","platform":"windows","arch":"amd64","install_mode":"portable","version":"0.9.7",
		 "browser_download_url":"https://mo-dl.shaio.top/releases/0.9.7/Emulsion%20Portable.zip","size":1,"digest":"sha256:0000000000000000000000000000000000000000000000000000000000000000"}
	]}`), &portableOnly); err != nil {
		t.Fatal(err)
	}
	if asset := selectReleaseAsset(portableOnly, "windows", "amd64"); asset != nil {
		t.Fatalf("portable 包不应被当作可安装更新，实际 %#v", asset)
	}
}

// lane 版本与选中的资产版本不一致时（清单写错），不能拿 lane 的说明与时间冒充这个资产。
// 清单顶层已经没有可退的全局说明，所以这里宁可让说明为空，也不显示错的版本说明。
func TestLaneNotesIgnoredWhenVersionMismatch(t *testing.T) {
	var release releaseDocument
	if err := json.Unmarshal([]byte(`{
		"schema_version":2,
		"html_url":"https://mo.shaio.top/download",
		"generated_at":"2026-01-02T03:04:05Z",
		"releases":{"windows":{"version":"0.9.7","published_at":"2026-02-03T04:05:06Z","notes":"## v0.9.7\n错配说明"}},
		"assets":[{"name":"emulsion-0.9.2-windows-amd64-setup.exe","platform":"windows","arch":"amd64","install_mode":"installer","version":"0.9.2",
			"browser_download_url":"https://mo-dl.shaio.top/releases/0.9.2/emulsion-0.9.2-windows-amd64-setup.exe","size":1,"digest":"sha256:0000000000000000000000000000000000000000000000000000000000000000"}]
	}`), &release); err != nil {
		t.Fatal(err)
	}
	info, err := buildUpdateInfo(&release, "0.9.1")
	if err != nil {
		t.Fatal(err)
	}
	if info.LatestVersion != "0.9.2" {
		t.Fatalf("版本应以资产为准，实际 %#v", info)
	}
	if strings.Contains(info.Notes, "错配说明") {
		t.Fatalf("lane 版本与资产不一致时不应采信该 lane 的说明，实际 %q", info.Notes)
	}
	if info.PublishedAt != "" {
		t.Errorf("lane 版本不一致时不应显示任何发布时间，实际 %q", info.PublishedAt)
	}
}
