package core

import (
	"encoding/json"
	"runtime"
	"testing"
)

// 各平台版本允许不一致：v2 清单按 releases.<platform> 给版本，v1 老清单只能靠「本平台资产名里的
// 版本」判断。这里用的是 v1 形状，验证兜底路径不会被别的平台的新版本带跑。
func TestUpdateInfoUsesPlatformAssetVersion(t *testing.T) {
	if runtime.GOOS != "windows" && runtime.GOOS != "darwin" {
		t.Skip("只在有受支持资产后缀的平台验证")
	}
	currentName := testAssetName("0.9.2")
	otherName := "emulsion-0.9.4-windows-amd64-setup.exe"
	if runtime.GOOS == "windows" {
		otherName = "emulsion-0.9.4-macos-universal.dmg"
	}
	payload, _ := json.Marshal(map[string]any{
		"tag_name":     "v0.9.4",
		"html_url":     "https://mo.shaio.top/download",
		"published_at": "2026-01-02T03:04:05Z",
		"body":         "## v0.9.4\nmac 新版本",
		"assets": []map[string]any{
			{"name": currentName, "browser_download_url": "https://mo-dl.shaio.top/releases/0.9.2/" + currentName, "size": 1, "digest": testDigest},
			{"name": otherName, "browser_download_url": "https://mo-dl.shaio.top/releases/0.9.4/" + otherName, "size": 1, "digest": testDigest},
		},
	})
	var release releaseDocument
	if err := json.Unmarshal(payload, &release); err != nil {
		t.Fatal(err)
	}

	info, err := buildUpdateInfo(&release, "0.9.2")
	if err != nil {
		t.Fatal(err)
	}
	if info.LatestVersion != "0.9.2" || info.UpdateAvailable {
		t.Fatalf("当前平台资产是 0.9.2，应判定无更新，实际 %#v", info)
	}
	if info.Asset == nil || info.Asset.Name != currentName {
		t.Fatalf("应选中本平台资产，实际 %#v", info.Asset)
	}

	newer, err := buildUpdateInfo(&release, "0.9.1")
	if err != nil {
		t.Fatal(err)
	}
	if !newer.UpdateAvailable || newer.LatestVersion != "0.9.2" {
		t.Fatalf("当前 0.9.1 应提示更新到本平台的 0.9.2，实际 %#v", newer)
	}
}

// Electron 的 macOS 产物是 .dmg；更新器必须能选中它。
func TestMacOSDmgAssetSelection(t *testing.T) {
	var release releaseDocument
	if err := json.Unmarshal([]byte(`{"assets":[
		{"name":"emulsion-0.9.4-macos-arm64.dmg","browser_download_url":"https://mo-dl.shaio.top/releases/0.9.4/emulsion-0.9.4-macos-arm64.dmg","size":1,"digest":"sha256:0000000000000000000000000000000000000000000000000000000000000000"}
	]}`), &release); err != nil {
		t.Fatal(err)
	}
	asset := selectReleaseAsset(release, "darwin", "arm64")
	if asset == nil || asset.Name != "emulsion-0.9.4-macos-arm64.dmg" {
		t.Fatalf("应选中 macOS dmg，实际 %#v", asset)
	}
}
