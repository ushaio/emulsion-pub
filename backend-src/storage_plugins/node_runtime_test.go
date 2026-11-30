package storage_plugins

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// 自 0.8.6 起运行时不再随包签名：解析器按「应用包内 → 官方下载 → 系统 PATH（需显式允许）」
// 的顺序回退，版本门槛是 22.19.0，官方归档与 Windows 可执行文件的哈希在
// node_runtime_spec.go 里钉死。这些用例覆盖纯逻辑部分（不启动真实 Node）。

func TestParseNodeRuntimeVersion(t *testing.T) {
	for _, fixture := range []struct {
		input string
		want  [3]int
		ok    bool
	}{
		{input: "22.23.2", want: [3]int{22, 23, 2}, ok: true},
		{input: "v22.23.2", want: [3]int{22, 23, 2}, ok: true},
		{input: " 22.19.0 ", want: [3]int{22, 19, 0}, ok: true},
		{input: "22.23", want: [3]int{22, 23, 0}, ok: true},
		{input: "23.0.0-rc.1", want: [3]int{23, 0, 0}, ok: true},
		{input: "v22.23.2+sha.deadbeef", want: [3]int{22, 23, 2}, ok: true},
		{input: "", ok: false},
		{input: "twenty-two", ok: false},
		{input: "22", ok: false},
	} {
		parsed, ok := parseNodeRuntimeVersion(fixture.input)
		if ok != fixture.ok {
			t.Fatalf("parseNodeRuntimeVersion(%q) ok = %v; want %v", fixture.input, ok, fixture.ok)
		}
		if ok && parsed != fixture.want {
			t.Fatalf("parseNodeRuntimeVersion(%q) = %v; want %v", fixture.input, parsed, fixture.want)
		}
	}
}

func TestValidateNodeRuntimeVersionEnforcesMinimum(t *testing.T) {
	for _, version := range []string{"22.19.0", "22.19.1", "22.23.2", "23.0.0", "v22.23.2"} {
		if err := validateNodeRuntimeVersion(version, "系统 Node 运行时"); err != nil {
			t.Fatalf("validateNodeRuntimeVersion(%q) = %v; want success", version, err)
		}
	}
	for _, version := range []string{"", "22.18.9", "20.11.0", "21.7.3", "nonsense"} {
		err := validateNodeRuntimeVersion(version, "系统 Node 运行时")
		if err == nil {
			t.Fatalf("validateNodeRuntimeVersion(%q) = nil; want error", version)
		}
		var pluginErr *PluginError
		if !errors.As(err, &pluginErr) || pluginErr.Code != ErrorRuntimeMissing {
			t.Fatalf("validateNodeRuntimeVersion(%q) error = %v; want runtime-missing PluginError", version, err)
		}
	}
	tooOld := validateNodeRuntimeVersion("22.18.9", "系统 Node 运行时")
	if !strings.Contains(tooOld.Error(), "需要 Node 22.19.0 及以上") {
		t.Fatalf("too-old error = %v; want minimum-version hint", tooOld)
	}
}

// TestNodeRuntimeArchivesArePinned 保证每个平台都有一份官方归档、哈希是 64 位十六进制，
// 且下载地址只指向 nodejs.org（不做自建镜像）。
func TestNodeRuntimeArchivesArePinned(t *testing.T) {
	for _, platform := range supportedPlatformKeys {
		archive, ok := nodeRuntimeArchiveFor(platform)
		if !ok {
			t.Fatalf("platform %s has no pinned runtime archive", platform)
		}
		if archive.Version != BundledNodeRuntimeVersion {
			t.Fatalf("platform %s pins version %q; want %q", platform, archive.Version, BundledNodeRuntimeVersion)
		}
		if archive.Executable == "" || archive.Directory == "" {
			t.Fatalf("platform %s has an incomplete archive description: %+v", platform, archive)
		}
		if !isSHA256Hex(archive.ArchiveSHA256) {
			t.Fatalf("platform %s archive hash %q is not a SHA-256", platform, archive.ArchiveSHA256)
		}
		if archive.ExecutableSHA256 != "" && !isSHA256Hex(archive.ExecutableSHA256) {
			t.Fatalf("platform %s executable hash %q is not a SHA-256", platform, archive.ExecutableSHA256)
		}
		url := archive.DownloadURL()
		if !strings.HasPrefix(url, nodeRuntimeDownloadBaseURL+"/v"+archive.Version+"/") || !strings.HasSuffix(url, archive.FileName) {
			t.Fatalf("platform %s download URL = %q; want an official dist URL", platform, url)
		}
	}
	// Windows 是唯一发布可执行文件自身哈希的平台，校验时依赖它。
	windows, ok := nodeRuntimeArchiveFor("windows-amd64")
	if !ok || windows.ExecutableSHA256 == "" {
		t.Fatal("windows-amd64 must pin the node.exe hash")
	}
}

// TestResolveNodeRuntimeTreeRejectsMissingRuntime 覆盖「目录在但可执行文件不在」这一最常见的
// 半成品状态（构建时没有准备运行时、下载中断等）。
func TestResolveNodeRuntimeTreeRejectsMissingRuntime(t *testing.T) {
	root := t.TempDir()
	platform, err := platformKey()
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := resolveNodeRuntimeTree(root, platform, "随包 Node 运行时", "", true); err == nil {
		t.Fatal("resolveNodeRuntimeTree on an empty root = nil; want error")
	}
	if err := verifyBundledNodeRuntime(""); err == nil {
		t.Fatal("verifyBundledNodeRuntime(\"\") = nil; want error")
	}
}

// TestDownloadedRuntimeRequiresInstallRecord 确认「没有安装记录」的下载目录不会被当作可用运行时，
// 且解析器会在三层都失败时给出中文提示（不触碰网络与真实 Node）。
func TestDownloadedRuntimeRequiresInstallRecord(t *testing.T) {
	platform, err := platformKey()
	if err != nil {
		t.Fatal(err)
	}
	bundleRoot := nodeRuntimeBundleRoot(t.TempDir())
	if _, _, err := verifiedDownloadedNodeRuntime(bundleRoot, platform); err == nil {
		t.Fatal("verifiedDownloadedNodeRuntime without an install record = nil; want error")
	}
	if version, ok := downloadedNodeRuntimeVersion(bundleRoot, platform); ok || version != "" {
		t.Fatalf("downloadedNodeRuntimeVersion = (%q, %v); want empty and false", version, ok)
	}
	archive, ok := nodeRuntimeArchiveFor(platform)
	if !ok {
		t.Fatalf("platform %s has no pinned archive", platform)
	}
	install := nodeRuntimeInstall{Version: BundledNodeRuntimeVersion, Platform: platform, ArchiveSHA256: archive.ArchiveSHA256, SourceURL: archive.DownloadURL(), InstalledAt: "2026-10-07T00:00:00Z"}
	if err := writeNodeRuntimeInstall(bundleRoot, install); err != nil {
		t.Fatal(err)
	}
	if version, ok := downloadedNodeRuntimeVersion(bundleRoot, platform); !ok || version != BundledNodeRuntimeVersion {
		t.Fatalf("downloadedNodeRuntimeVersion = (%q, %v); want (%q, true)", version, ok, BundledNodeRuntimeVersion)
	}
	// 记录在但可执行文件缺失：必须仍然不可用（否则会在启动插件时才失败）。
	if _, _, err := verifiedDownloadedNodeRuntime(bundleRoot, platform); err == nil {
		t.Fatal("verifiedDownloadedNodeRuntime with a record but no binary = nil; want error")
	}
	markerPath := nodeRuntimeInstallMarkerPath(bundleRoot)
	data, err := os.ReadFile(markerPath)
	if err != nil {
		t.Fatal(err)
	}
	var stored nodeRuntimeInstall
	if err := json.Unmarshal(data, &stored); err != nil {
		t.Fatal(err)
	}
	if stored.Version != BundledNodeRuntimeVersion || stored.Platform != platform {
		t.Fatalf("stored install record = %+v; want version %q on %q", stored, BundledNodeRuntimeVersion, platform)
	}
	if target := nodeRuntimeTargetPath(bundleRoot, platform); !strings.HasPrefix(target, bundleRoot) || filepath.Base(target) == "" {
		t.Fatalf("nodeRuntimeTargetPath(%q, %q) = %q; want a path inside the bundle root", bundleRoot, platform, target)
	}
}

// TestResolveNodeExecutableWithoutAnyRuntime 覆盖生产默认配置（不随包、未下载、不允许系统 Node）：
// 必须报 runtime-missing，并提示可以下载官方 Node 或改用系统 Node。
func TestResolveNodeExecutableWithoutAnyRuntime(t *testing.T) {
	resolver := NodeRuntimeResolver{VerifyBundle: true}
	_, err := resolver.ResolveNodeExecutable(context.Background())
	if err == nil {
		t.Fatal("ResolveNodeExecutable without any configured runtime = nil; want error")
	}
	var pluginErr *PluginError
	if !errors.As(err, &pluginErr) || pluginErr.Code != ErrorRuntimeMissing {
		t.Fatalf("ResolveNodeExecutable error = %v; want runtime-missing PluginError", err)
	}
	if !strings.Contains(err.Error(), "未找到可用的 Node 运行时") {
		t.Fatalf("error = %v; want the download-or-system-node hint", err)
	}
}

// TestResolveNodeExecutableUsesSystemNodeWhenAllowed 覆盖第三级回落：只有显式打开开关
// 才会使用 PATH 上的 Node，且版本必须达标。
func TestResolveNodeExecutableUsesSystemNodeWhenAllowed(t *testing.T) {
	expected, version, err := systemNodeRuntimePath()
	if err != nil {
		t.Skipf("system Node is unavailable or below the minimum: %v", err)
	}
	resolver := NodeRuntimeResolver{AllowSystemNode: true}
	path, err := resolver.ResolveNodeExecutable(context.Background())
	if err != nil {
		t.Fatalf("ResolveNodeExecutable with AllowSystemNode = %v; want the system Node", err)
	}
	if path != expected {
		t.Fatalf("ResolveNodeExecutable = %q; want the system Node %q", path, expected)
	}
	if !nodeRuntimeVersionAtLeast(version, MinimumNodeRuntimeVersion) {
		t.Fatalf("system Node %q is below the minimum %q but was accepted", version, MinimumNodeRuntimeVersion)
	}
}

// TestCachedNodeRuntimeVersionReusesProbeUntilFileChanges 覆盖插件目录列表的耗时根因：
// 探测一次要启动进程，发现流程会对每个 Node 插件解析一次运行时，所以同一份运行时
// 必须只探测一次；文件变了（安装/替换）或探测失败时必须重新探测。
func TestCachedNodeRuntimeVersionReusesProbeUntilFileChanges(t *testing.T) {
	path := filepath.Join(t.TempDir(), "node")
	if err := os.WriteFile(path, []byte("first-runtime"), 0o755); err != nil {
		t.Fatal(err)
	}
	calls := 0
	probe := func(string) (string, error) {
		calls++
		return fmt.Sprintf("22.19.%d", calls), nil
	}
	for i := 0; i < 3; i++ {
		version, err := cachedNodeRuntimeVersion(path, probe)
		if err != nil {
			t.Fatalf("cachedNodeRuntimeVersion #%d = %v; want success", i, err)
		}
		if version != "22.19.1" {
			t.Fatalf("cachedNodeRuntimeVersion #%d = %q; want the first probe result", i, version)
		}
	}
	if calls != 1 {
		t.Fatalf("probe called %d times for one unchanged runtime; want 1", calls)
	}

	// 替换运行时（大小/修改时间变化）→ 旧结果必须失效。
	if err := os.WriteFile(path, []byte("second-runtime-replaced"), 0o755); err != nil {
		t.Fatal(err)
	}
	version, err := cachedNodeRuntimeVersion(path, probe)
	if err != nil {
		t.Fatal(err)
	}
	if version != "22.19.2" || calls != 2 {
		t.Fatalf("after replacing the runtime: version = %q calls = %d; want %q and 2", version, calls, "22.19.2")
	}

	// 探测失败不缓存：暂时被挡住（杀软、IO）时下次仍要重试。
	blockedPath := filepath.Join(t.TempDir(), "node-blocked")
	if err := os.WriteFile(blockedPath, []byte("blocked-runtime"), 0o755); err != nil {
		t.Fatal(err)
	}
	blockedCalls := 0
	blocked := func(string) (string, error) {
		blockedCalls++
		return "", errors.New("probe blocked")
	}
	if _, err := cachedNodeRuntimeVersion(blockedPath, blocked); err == nil {
		t.Fatal("cachedNodeRuntimeVersion with a failing probe = nil; want error")
	}
	if _, err := cachedNodeRuntimeVersion(blockedPath, blocked); err == nil {
		t.Fatal("cachedNodeRuntimeVersion with a failing probe (second call) = nil; want error")
	}
	if blockedCalls != 2 {
		t.Fatalf("failing probe was called %d times; want 2 (failures must not be cached)", blockedCalls)
	}
}

// TestElectronRunAsNodeEnvironmentOnlyForInjectedBinary 覆盖「运行时换成了应用自带的
// Electron」这条链路：只有命令确实是主进程注入的那份可执行文件时才补
// ELECTRON_RUN_AS_NODE=1，其它 node.exe 不受影响（否则会把普通 Node 也带进这个模式）。
func TestElectronRunAsNodeEnvironmentOnlyForInjectedBinary(t *testing.T) {
	electron := filepath.Join(t.TempDir(), "Emulsion.exe")
	t.Setenv(electronBinaryEnv, electron)
	if got := electronRunAsNodeEnvironment(electron); len(got) != 1 || got[0] != electronRunAsNodeEnv {
		t.Fatalf("electronRunAsNodeEnvironment(electron) = %v; want [%q]", got, electronRunAsNodeEnv)
	}
	if got := electronRunAsNodeEnvironment(filepath.Join(t.TempDir(), "node.exe")); len(got) != 0 {
		t.Fatalf("electronRunAsNodeEnvironment(other binary) = %v; want nil", got)
	}
	// 相对路径不认：这条路径只能是 Electron 主进程告诉我们的绝对路径。
	t.Setenv(electronBinaryEnv, "electron.exe")
	if got := electronRunAsNodeEnvironment("electron.exe"); len(got) != 0 {
		t.Fatalf("relative EMULSION_ELECTRON_BINARY was accepted: %v", got)
	}
	// Electron 主进程没注入（例如被别的方式拉起）时整条逻辑关闭。
	t.Setenv(electronBinaryEnv, "")
	if got := electronRunAsNodeEnvironment(electron); len(got) != 0 {
		t.Fatalf("electronRunAsNodeEnvironment without injected binary = %v; want nil", got)
	}
}

// TestResolveElectronRuntimeReportsMissingBinary 确认 Electron 这一档失败时是
// runtime-missing（会被解析器当成「这一档不可用、继续回落」），而不是 panic 或误判可用。
func TestResolveElectronRuntimeReportsMissingBinary(t *testing.T) {
	if _, _, err := resolveElectronRuntime(""); err == nil {
		t.Fatal("resolveElectronRuntime(\"\") = nil; want error")
	}
	if _, _, err := resolveElectronRuntime(filepath.Join(t.TempDir(), "missing", "Emulsion.exe")); err == nil {
		t.Fatal("resolveElectronRuntime(missing binary) = nil; want error")
	} else {
		var pluginErr *PluginError
		if !errors.As(err, &pluginErr) || pluginErr.Code != ErrorRuntimeMissing {
			t.Fatalf("resolveElectronRuntime(missing binary) error = %v; want runtime-missing PluginError", err)
		}
	}
	// 文件在但执行不了（不是真正的可执行文件）：探测失败必须转成 runtime-missing。
	impostor := filepath.Join(t.TempDir(), "Emulsion.exe")
	if err := os.WriteFile(impostor, []byte("not an executable"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, _, err := resolveElectronRuntime(impostor); err == nil {
		t.Fatal("resolveElectronRuntime(not an executable) = nil; want error")
	} else {
		var pluginErr *PluginError
		if !errors.As(err, &pluginErr) || pluginErr.Code != ErrorRuntimeMissing {
			t.Fatalf("resolveElectronRuntime(not an executable) error = %v; want runtime-missing PluginError", err)
		}
	}
}

func isSHA256Hex(value string) bool {	if len(value) != 64 {
		return false
	}
	for _, char := range value {
		switch {
		case char >= '0' && char <= '9':
		case char >= 'a' && char <= 'f':
		default:
			return false
		}
	}
	return true
}
