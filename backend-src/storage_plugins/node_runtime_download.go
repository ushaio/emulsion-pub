package storage_plugins

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mo-gallery-desktop/appdata"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// 下载/安装官方 Node 运行时的进度阶段。
const (
	nodeRuntimePhaseDownloading = "downloading"
	nodeRuntimePhaseVerifying   = "verifying"
	nodeRuntimePhaseExtracting  = "extracting"
	nodeRuntimePhaseInstalling  = "installing"
	nodeRuntimePhaseDone        = "done"
)

// 运行时来源，与 NodeRuntimeStatus.Source 的取值一致。
const (
	nodeRuntimeSourceBundled    = "bundled"
	nodeRuntimeSourceElectron   = "electron"
	nodeRuntimeSourceDownloaded = "downloaded"
	nodeRuntimeSourceSystem     = "system"
)

const (
	nodeRuntimeInstallMarkerName    = "node-runtime-install.json"
	nodeRuntimeDownloadTimeout      = 30 * time.Minute
	nodeRuntimeDownloadUserAgent    = "mo-gallery-desktop-node-runtime"
	nodeRuntimeProgressIntervalByte = 256 * 1024
)

// NodeRuntimeStatus 是界面需要的运行时现状快照。它只描述「现在能不能用、用哪一份」，
// 不包含下载进度（那由 NodeRuntimeProgress 事件给出）。
type NodeRuntimeStatus struct {
	Available          bool   `json:"available"`
	Source             string `json:"source,omitempty"` // bundled | electron | downloaded | system
	Version            string `json:"version,omitempty"`
	Path               string `json:"path,omitempty"`
	RecommendedVersion string `json:"recommendedVersion"`
	MinimumVersion     string `json:"minimumVersion"`
	DownloadURL        string `json:"downloadUrl,omitempty"`
	Downloaded         bool   `json:"downloaded"`
	DownloadedVersion  string `json:"downloadedVersion,omitempty"`
	AllowSystemNode    bool   `json:"allowSystemNode"`
	// EmbeddedVersion 是应用自带的 Electron 内置 Node 的版本（不校验门槛）。
	// 它用来解释「为什么内置这一档没被采用」——例如 Electron 33 只有 20.18.1。
	EmbeddedVersion string `json:"embeddedVersion,omitempty"`
	// EmbeddedAcceptable 表示内置 Node 版本达标（不代表它一定是当前采用的那一份）。
	EmbeddedAcceptable bool   `json:"embeddedAcceptable"`
	SystemNodeVersion  string `json:"systemNodeVersion,omitempty"`
	// SystemNodeAcceptable 表示 PATH 上的系统 Node 存在且版本达标（不代表当前已启用）。
	SystemNodeAcceptable bool `json:"systemNodeAcceptable"`
}

// NodeRuntimeProgress 是下载/安装进度事件。
type NodeRuntimeProgress struct {
	Phase    string `json:"phase"`
	Received int64  `json:"received"`
	Total    int64  `json:"total"`
	Percent  int    `json:"percent"`
}

// nodeRuntimeInstall 记录「这一份下载来的运行时确实是我们校验通过后装下来的」：
// 版本、平台、官方归档哈希。解析时要求它存在且与当前平台/版本匹配。
type nodeRuntimeInstall struct {
	Version       string `json:"version"`
	Platform      string `json:"platform"`
	ArchiveSHA256 string `json:"archiveSha256"`
	SourceURL     string `json:"sourceUrl,omitempty"`
	InstalledAt   string `json:"installedAt,omitempty"`
}

func nodeRuntimeBundleRoot(configDir string) string {
	return filepath.Join(appdata.New(configDir).Runtimes, "node-"+BundledNodeRuntimeVersion)
}

func nodeRuntimeInstallMarkerPath(bundleRoot string) string {
	return filepath.Join(bundleRoot, nodeRuntimeInstallMarkerName)
}

func nodeRuntimeTargetPath(bundleRoot, platform string) string {
	name := "node"
	if runtime.GOOS == "windows" && platform == "windows-amd64" {
		name = "node.exe"
	}
	return filepath.Join(bundleRoot, platform, name)
}

func readNodeRuntimeInstall(bundleRoot, platform string) (nodeRuntimeInstall, error) {
	var install nodeRuntimeInstall
	data, err := os.ReadFile(nodeRuntimeInstallMarkerPath(bundleRoot))
	if err != nil {
		return install, err
	}
	if err := json.Unmarshal(data, &install); err != nil {
		return install, fmt.Errorf("解析 Node 运行时安装记录失败: %w", err)
	}
	archive, ok := nodeRuntimeArchiveFor(platform)
	if !ok {
		return install, fmt.Errorf("当前平台 %s 没有可下载的官方 Node 归档", platform)
	}
	if install.Platform != platform || install.Version != archive.Version || !strings.EqualFold(install.ArchiveSHA256, archive.ArchiveSHA256) {
		return install, errors.New("Node 运行时安装记录与当前平台或版本不匹配")
	}
	return install, nil
}

func writeNodeRuntimeInstall(bundleRoot string, install nodeRuntimeInstall) error {
	data, err := json.MarshalIndent(install, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	return writeFileAtomic(nodeRuntimeInstallMarkerPath(bundleRoot), data, 0o644)
}

// downloadedNodeRuntimeVersion 只看安装记录（用于区分「从没下过」与「下过但校验不过」）。
func downloadedNodeRuntimeVersion(bundleRoot, platform string) (string, bool) {
	install, err := readNodeRuntimeInstall(bundleRoot, platform)
	if err != nil {
		return "", false
	}
	return install.Version, true
}

// verifiedDownloadedNodeRuntime 校验已下载的运行时：安装记录匹配 + 可执行文件存在、
// 版本与记录一致且不低于门槛。下载时已核对过官方归档哈希，这里不再重算整包。
func verifiedDownloadedNodeRuntime(bundleRoot, platform string) (string, string, error) {
	install, err := readNodeRuntimeInstall(bundleRoot, platform)
	if err != nil {
		return "", "", err
	}
	return resolveNodeRuntimeTree(bundleRoot, platform, "已下载的 Node 运行时", install.Version, false)
}

// NodeRuntimeStatus 返回当前运行时现状。
func (m *Manager) NodeRuntimeStatus(ctx context.Context) NodeRuntimeStatus {
	status := NodeRuntimeStatus{
		RecommendedVersion: BundledNodeRuntimeVersion,
		MinimumVersion:     MinimumNodeRuntimeVersion,
		AllowSystemNode:    m.systemNodeAllowed(),
	}
	if err := contextError(ctx); err != nil {
		return status
	}
	platform, err := platformKey()
	if err != nil {
		return status
	}
	if archive, ok := nodeRuntimeArchiveFor(platform); ok {
		status.DownloadURL = archive.DownloadURL()
	}
	bundleRoot := nodeRuntimeBundleRoot(m.configDir)
	// 内置这一档即使不达标也要报出版本：界面才解释得清「为什么现在用的是别的那份」。
	if version, ok := electronNodeVersion(); ok {
		status.EmbeddedVersion = version
		status.EmbeddedAcceptable = nodeRuntimeVersionAtLeast(version, MinimumNodeRuntimeVersion)
	}
	if version, ok := downloadedNodeRuntimeVersion(bundleRoot, platform); ok {
		status.Downloaded = true
		status.DownloadedVersion = version
	}
	if path, version, err := resolveNodeRuntimeTree(m.runtimeRoot, platform, "随包 Node 运行时", "", true); err == nil {
		status.Available, status.Source, status.Version, status.Path = true, nodeRuntimeSourceBundled, version, path
	} else if path, version, err := resolveElectronRuntime(electronRuntimePathFromEnv()); err == nil {
		// 应用自带的 Electron 里就有一份 Node（ELECTRON_RUN_AS_NODE 模式）；它随应用版本走，
		// 既不需要用户下载，也不会和插件契约脱节，所以排在官方下载那一档之前。
		status.Available, status.Source, status.Version, status.Path = true, nodeRuntimeSourceElectron, version, path
	} else if path, version, err := verifiedDownloadedNodeRuntime(bundleRoot, platform); err == nil {
		status.Available, status.Source, status.Version, status.Path = true, nodeRuntimeSourceDownloaded, version, path
	}
	if path, version, err := systemNodeRuntimePath(); err == nil {
		status.SystemNodeVersion = version
		status.SystemNodeAcceptable = true
		if !status.Available && m.systemNodeAllowed() {
			status.Available, status.Source, status.Version, status.Path = true, nodeRuntimeSourceSystem, version, path
		}
	}
	return status
}

// InstallNodeRuntime 下载官方归档、校验 SHA-256、解出 node 可执行文件并装到
// <configDir>/runtimes/node-<版本>/<平台>/。已经装好且校验通过时是空操作。
func (m *Manager) InstallNodeRuntime(ctx context.Context, progress func(NodeRuntimeProgress)) (NodeRuntimeStatus, error) {
	report := func(phase string, received, total int64) {
		if progress == nil {
			return
		}
		event := NodeRuntimeProgress{Phase: phase, Received: received, Total: total}
		if total > 0 {
			event.Percent = int(received * 100 / total)
		}
		progress(event)
	}
	if err := contextError(ctx); err != nil {
		return NodeRuntimeStatus{}, err
	}
	platform, err := platformKey()
	if err != nil {
		return NodeRuntimeStatus{}, err
	}
	archive, ok := nodeRuntimeArchiveFor(platform)
	if !ok {
		return NodeRuntimeStatus{}, &PluginError{Code: ErrorRuntimeMissing, Message: fmt.Sprintf("当前平台 %s 没有可下载的官方 Node 归档", platform)}
	}
	bundleRoot := nodeRuntimeBundleRoot(m.configDir)
	if _, _, err := verifiedDownloadedNodeRuntime(bundleRoot, platform); err == nil {
		report(nodeRuntimePhaseDone, 0, 0)
		return m.NodeRuntimeStatus(ctx), nil
	}
	tempDir, err := os.MkdirTemp("", "mo-gallery-node-runtime-")
	if err != nil {
		return NodeRuntimeStatus{}, err
	}
	defer os.RemoveAll(tempDir)
	archivePath := filepath.Join(tempDir, archive.FileName)
	client := &http.Client{Timeout: nodeRuntimeDownloadTimeout}
	if err := downloadNodeRuntimeArchive(ctx, client, archive, archivePath, func(received, total int64) {
		report(nodeRuntimePhaseDownloading, received, total)
	}); err != nil {
		return NodeRuntimeStatus{}, err
	}
	report(nodeRuntimePhaseVerifying, 0, 0)
	if err := verifyFileHash(archivePath, archive.ArchiveSHA256); err != nil {
		return NodeRuntimeStatus{}, fmt.Errorf("Node 运行时归档校验失败：%w", err)
	}
	report(nodeRuntimePhaseExtracting, 0, 0)
	extracted := filepath.Join(tempDir, filepath.Base(archive.Executable))
	if err := extractNodeRuntimeExecutable(archivePath, archive, extracted); err != nil {
		return NodeRuntimeStatus{}, err
	}
	report(nodeRuntimePhaseInstalling, 0, 0)
	target := nodeRuntimeTargetPath(bundleRoot, platform)
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return NodeRuntimeStatus{}, err
	}
	if err := copyFileAtomic(extracted, target, 0o755); err != nil {
		return NodeRuntimeStatus{}, err
	}
	if err := writeNodeRuntimeInstall(bundleRoot, nodeRuntimeInstall{
		Version:       archive.Version,
		Platform:      platform,
		ArchiveSHA256: archive.ArchiveSHA256,
		SourceURL:     archive.DownloadURL(),
		InstalledAt:   time.Now().UTC().Format(time.RFC3339),
	}); err != nil {
		return NodeRuntimeStatus{}, err
	}
	if _, _, err := verifiedDownloadedNodeRuntime(bundleRoot, platform); err != nil {
		return NodeRuntimeStatus{}, fmt.Errorf("安装后的 Node 运行时校验失败：%w", err)
	}
	report(nodeRuntimePhaseDone, 0, 0)
	return m.NodeRuntimeStatus(ctx), nil
}

func downloadNodeRuntimeArchive(ctx context.Context, client *http.Client, archive nodeRuntimeArchive, target string, progress func(received, total int64)) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, archive.DownloadURL(), nil)
	if err != nil {
		return err
	}
	request.Header.Set("User-Agent", nodeRuntimeDownloadUserAgent)
	response, err := client.Do(request)
	if err != nil {
		return fmt.Errorf("下载 Node 运行时失败：%w", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("下载 Node 运行时失败：HTTP %d", response.StatusCode)
	}
	file, err := os.Create(target)
	if err != nil {
		return err
	}
	written := int64(0)
	reported := int64(0)
	buffer := make([]byte, 64*1024)
	for {
		count, readErr := response.Body.Read(buffer)
		if count > 0 {
			if _, writeErr := file.Write(buffer[:count]); writeErr != nil {
				_ = file.Close()
				return fmt.Errorf("写入 Node 运行时归档失败：%w", writeErr)
			}
			written += int64(count)
			if progress != nil && written-reported >= nodeRuntimeProgressIntervalByte {
				reported = written
				progress(written, response.ContentLength)
			}
		}
		if errors.Is(readErr, io.EOF) {
			break
		}
		if readErr != nil {
			_ = file.Close()
			return fmt.Errorf("下载 Node 运行时中断：%w", readErr)
		}
	}
	if err := file.Close(); err != nil {
		return err
	}
	if progress != nil {
		progress(written, response.ContentLength)
	}
	return nil
}

func extractNodeRuntimeExecutable(archivePath string, archive nodeRuntimeArchive, target string) error {
	entry := archive.Directory + "/" + archive.Executable
	if strings.HasSuffix(archive.FileName, ".zip") {
		reader, err := zip.OpenReader(archivePath)
		if err != nil {
			return fmt.Errorf("打开 Node 运行时归档失败：%w", err)
		}
		defer func() { _ = reader.Close() }()
		for _, file := range reader.File {
			if file.Name != entry {
				continue
			}
			source, err := file.Open()
			if err != nil {
				return err
			}
			defer func() { _ = source.Close() }()
			return copyFileAtomicFrom(source, target, 0o755)
		}
		return fmt.Errorf("Node 运行时归档里没有 %s", entry)
	}
	file, err := os.Open(archivePath)
	if err != nil {
		return err
	}
	defer func() { _ = file.Close() }()
	uncompressed, err := gzip.NewReader(file)
	if err != nil {
		return fmt.Errorf("解压 Node 运行时归档失败：%w", err)
	}
	defer func() { _ = uncompressed.Close() }()
	reader := tar.NewReader(uncompressed)
	for {
		header, err := reader.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return fmt.Errorf("读取 Node 运行时归档失败：%w", err)
		}
		if header.Name != entry {
			continue
		}
		return copyFileAtomicFrom(reader, target, 0o755)
	}
	return fmt.Errorf("Node 运行时归档里没有 %s", entry)
}

// copyFileAtomicFrom 先把内容写进目标同目录的临时文件，再改名到位：中途失败不会留下
// 半个可执行文件，重跑也不会看到「文件存在但内容不全」的假运行时。
func copyFileAtomicFrom(source io.Reader, target string, mode os.FileMode) error {
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return err
	}
	temp, err := os.CreateTemp(filepath.Dir(target), filepath.Base(target)+".tmp-")
	if err != nil {
		return err
	}
	tempName := temp.Name()
	if _, err := io.Copy(temp, source); err != nil {
		_ = temp.Close()
		_ = os.Remove(tempName)
		return err
	}
	if err := temp.Close(); err != nil {
		_ = os.Remove(tempName)
		return err
	}
	if err := os.Chmod(tempName, mode); err != nil {
		_ = os.Remove(tempName)
		return err
	}
	if err := os.Rename(tempName, target); err != nil {
		_ = os.Remove(tempName)
		return err
	}
	return nil
}

func copyFileAtomic(source, target string, mode os.FileMode) error {
	file, err := os.Open(source)
	if err != nil {
		return err
	}
	defer func() { _ = file.Close() }()
	return copyFileAtomicFrom(file, target, mode)
}

func writeFileAtomic(target string, data []byte, mode os.FileMode) error {
	return copyFileAtomicFrom(strings.NewReader(string(data)), target, mode)
}
