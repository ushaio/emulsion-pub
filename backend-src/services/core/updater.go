package core

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mo-gallery-desktop/appdata"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// 更新清单的缓存时长：这段时间内的自动检查复用上一次结果，手动检查（force）绕过它。
	updateCheckCacheTTL = 15 * time.Minute
)

// 自有更新清单（唯一来源）：发布流程把清单写到 R2 的 `releases/latest.json`，
// 官网 `/api/desktop/releases/latest` 是它的转发入口（见 build/publish-r2.mjs 与 docs/update-manifest.md）。
//
// 客户端不再访问 github.com：更新检查与更新包下载都只走自有域，既不受第三方站点
// 的可达性影响，也不再消耗 GitHub 的速率额度。两个地址按顺序尝试，第一个成功的
// 即采信：官网入口便于观察，官网不可用时直接读 R2 对象。
//
// 清单是 schema_version 2：`releases.<platform>` 分平台挂版本/时间/说明，`assets[]` 带
// platform/arch/install_mode/version 字段。清单顶层没有全局版本——各平台版本本来就可能不同，
// 所以版本、发布时间、说明都只从本平台那一条读。选包按字段匹配，文件名后缀表只作兜底。
//
// 用 var 而不是 const：测试要把它指到 httptest 服务器上。
var releaseManifestURLs = []string{
	"https://mo.shaio.top/api/desktop/releases/latest",
	"https://mo-dl.shaio.top/releases/latest.json",
}

// 更新清单的体积上限（2MB 够用：清单只放版本、说明与资产列表）。
const maxReleaseBodyBytes = 2 << 20

// 自有下载域的域名后缀白名单：R2 自定义域（如 mo-dl.shaio.top），以及将来可能换上的
// 国内 CDN。用「后缀」而不是逐个列举主机名，是为了换 CDN 时不必给已装客户端发版。
// 边界要说清：`shaio.top.evil.example` 不是它的子域，必须拒绝。
const ownedReleaseDomain = "shaio.top"

// isOwnedReleaseHost 判断主机是否属于自有下载域（含任意子域）。
func isOwnedReleaseHost(host string) bool {
	host = strings.ToLower(host)
	return host == ownedReleaseDomain || strings.HasSuffix(host, "."+ownedReleaseDomain)
}

type UpdateAsset struct {
	Name        string `json:"name"`
	DownloadURL string `json:"downloadUrl"`
	Size        int64  `json:"size"`
	Digest      string `json:"digest"`
	Platform    string `json:"platform"`
	Arch        string `json:"arch"`
	InstallMode string `json:"installMode"`
	Version     string `json:"version,omitempty"`
}

type UpdateInfo struct {
	CurrentVersion  string       `json:"currentVersion"`
	LatestVersion   string       `json:"latestVersion"`
	UpdateAvailable bool         `json:"updateAvailable"`
	ReleaseURL      string       `json:"releaseUrl"`
	PublishedAt     string       `json:"publishedAt"`
	Notes           string       `json:"notes"`
	Asset           *UpdateAsset `json:"asset,omitempty"`
}

type UpdateDownloadProgress struct {
	Downloaded int64   `json:"downloaded"`
	Total      int64   `json:"total"`
	Percent    float64 `json:"percent"`
}

// UpdateDownloadState 是后台下载任务的快照。
//
// 下载在 Go 侧独立 goroutine 里跑，界面只是观察者：切标签、切页面、整页重载
// （Electron 的 RPC 连接甚至可能因超时被主进程断开）都不影响任务本身。界面重新
// 进来时用这份快照恢复进度与「已下载」状态，而不是把任务挂在某次 RPC 调用上。
type UpdateDownloadState struct {
	Downloading bool                   `json:"downloading"`
	Downloaded  bool                   `json:"downloaded"`
	Path        string                 `json:"path"`
	Name        string                 `json:"name"`
	InstallMode string                 `json:"installMode"`
	Progress    UpdateDownloadProgress `json:"progress"`
	Error       string                 `json:"error"`
}

// releaseLane 是清单里一个平台的发布信息（schema_version 2 的 `releases.<platform>`）。
// 各平台版本允许不一致（macOS 可以先发 0.9.7、Windows 还停在 0.9.5），所以版本号、发布时间与
// 发布说明挂在平台这一层，而不是清单顶层；客户端只读自己平台那一条。
type releaseLane struct {
	Version     string `json:"version"`
	PublishedAt string `json:"published_at"`
	Notes       string `json:"notes"`
}

// releaseAsset 是清单里的一个文件。platform / arch / install_mode / version 由发布流程写入，
// 官网与客户端按字段直接匹配，不用再从文件名里猜；老清单没有这些字段时回落到后缀匹配。
type releaseAsset struct {
	Name               string `json:"name"`
	BrowserDownloadURL string `json:"browser_download_url"`
	Size               int64  `json:"size"`
	Digest             string `json:"digest"`
	Platform           string `json:"platform"`
	Arch               string `json:"arch"`
	InstallMode        string `json:"install_mode"`
	Version            string `json:"version"`
}

// releaseDocument 是更新清单的解码结构（schema_version 2）。清单顶层只有 schema_version /
// html_url / generated_at 与两个集合：版本属于平台，不属于这份文件。
type releaseDocument struct {
	SchemaVersion int                    `json:"schema_version"`
	HTMLURL       string                 `json:"html_url"`
	Releases      map[string]releaseLane `json:"releases"`
	Assets        []releaseAsset         `json:"assets"`
}

type UpdateService struct {
	mu             sync.Mutex
	manifestClient *http.Client
	downloadClient *http.Client
	downloadDir    string
	selectedAsset  *UpdateAsset
	downloadedPath string
	// 已下载包的版本与安装方式。cacheInfo 只在「最新版本已经不是这个包」时清空
	// 已下载状态：同版本的一次手动检查不能让界面丢掉刚刚下好的安装包。
	downloadedVersion string
	downloadedName    string
	downloadedMode    string
	downloading       bool
	progress          UpdateDownloadProgress
	lastError         string
	cachedInfo        *UpdateInfo
	cachedAt          time.Time
}

func NewUpdateService(configDir string) *UpdateService {
	return &UpdateService{
		manifestClient: &http.Client{Timeout: 30 * time.Second},
		downloadClient: &http.Client{
			Transport: &http.Transport{
				Proxy:                 http.ProxyFromEnvironment,
				ResponseHeaderTimeout: 30 * time.Second,
			},
			CheckRedirect: validateDownloadRedirect,
		},
		downloadDir: appdata.New(configDir).Updates,
	}
}

func (s *UpdateService) Check(ctx context.Context, currentVersion string, force bool) (*UpdateInfo, error) {
	currentVersion = normalizeVersion(currentVersion)
	if _, ok := parseVersion(currentVersion); !ok {
		return nil, errors.New("当前应用版本无效")
	}
	if !force {
		s.mu.Lock()
		cachedInfo := cloneUpdateInfo(s.cachedInfo)
		cachedAt := s.cachedAt
		s.mu.Unlock()
		if cachedInfo != nil && time.Since(cachedAt) < updateCheckCacheTTL {
			cachedInfo.CurrentVersion = currentVersion
			cachedInfo.UpdateAvailable = compareVersions(cachedInfo.LatestVersion, currentVersion) > 0
			return cachedInfo, nil
		}
	}

	userAgent := "mo-gallery-desktop/" + currentVersion

	// 按顺序问自有清单，第一个成功的即采信。清单结构化、没有速率限制，也不依赖
	// github.com 是否可达——这正是「让用户不经过 GitHub 也能检查与下载更新」的落点。
	// force 只影响缓存：手动检查一定会重新取清单，但同样不会去访问第三方站点。
	failures := make([]string, 0, len(releaseManifestURLs))
	for _, manifestURL := range releaseManifestURLs {
		release, err := s.fetchRelease(ctx, manifestURL, userAgent)
		if err != nil {
			failures = append(failures, err.Error())
			continue
		}
		info, err := buildUpdateInfo(release, currentVersion)
		if err != nil {
			failures = append(failures, err.Error())
			continue
		}
		s.cacheInfo(info)
		return info, nil
	}

	return nil, fmt.Errorf("检查更新失败：自有更新清单不可用（%s）", strings.Join(failures, "；"))
}

// fetchRelease 取一份自有更新清单（与 Release 同形的 JSON）。
func (s *UpdateService) fetchRelease(ctx context.Context, rawURL, userAgent string) (*releaseDocument, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", userAgent)

	resp, err := s.manifestClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("请求更新清单失败: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("更新清单返回 HTTP %d", resp.StatusCode)
	}

	var release releaseDocument
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxReleaseBodyBytes)).Decode(&release); err != nil {
		return nil, fmt.Errorf("解析更新清单失败: %w", err)
	}
	return &release, nil
}

// buildUpdateInfo 把一份清单折叠成面向界面的更新信息。两个清单地址内容一致，所以只有
// 这一份实现，选包与发布说明的处理不会在两个入口之间跑偏。
func buildUpdateInfo(release *releaseDocument, currentVersion string) (*UpdateInfo, error) {
	asset := selectReleaseAsset(*release, runtime.GOOS, runtime.GOARCH)
	lane, hasLane := release.Releases[manifestPlatformName(runtime.GOOS)]
	// 版本只认本平台：资产自带 version 字段 → 资产名里的版本 → 本平台 lane。
	// 清单顶层没有「全局版本」可退，这正是结构要保证的事。
	latestVersion := ""
	if asset != nil {
		latestVersion = normalizeVersion(asset.Version)
		if latestVersion == "" {
			latestVersion = versionFromAssetName(asset.Name)
		}
	}
	if latestVersion == "" && hasLane {
		latestVersion = normalizeVersion(lane.Version)
	}
	if _, ok := parseVersion(latestVersion); !ok {
		return nil, errors.New("最新版本号无效")
	}
	updateAvailable := compareVersions(latestVersion, currentVersion) > 0
	if asset == nil {
		// 本平台没有可用资产时不要提示「有更新」，否则用户点了却没包可下。
		updateAvailable = false
	}

	// 发布时间与说明跟着 lane 走；lane 版本必须与选中的资产一致，不能拿别的版本的说明凑。
	publishedAt := ""
	notes := ""
	if hasLane && normalizeVersion(lane.Version) == latestVersion {
		publishedAt = lane.PublishedAt
		notes = releaseNotesForVersion(lane.Notes, latestVersion)
	}

	return &UpdateInfo{
		CurrentVersion:  currentVersion,
		LatestVersion:   latestVersion,
		UpdateAvailable: updateAvailable,
		ReleaseURL:      release.HTMLURL,
		PublishedAt:     publishedAt,
		Notes:           notes,
		Asset:           asset,
	}, nil
}

// manifestPlatformName 把 runtime.GOOS 对齐到清单里的平台名（清单用 macos，Go 用 darwin）。
func manifestPlatformName(goos string) string {
	switch goos {
	case "windows":
		return "windows"
	case "darwin":
		return "macos"
	case "linux":
		return "linux"
	}
	return ""
}

// versionFromAssetName 从 `emulsion-<version>-<platform...>` 里取版本；取不到返回空串。
// 版本本身可能带 -prerelease，所以用已知平台段（-windows- / -macos- / -linux-）定位分隔。
func versionFromAssetName(name string) string {
	const prefix = "emulsion-"
	if !strings.HasPrefix(name, prefix) {
		return ""
	}
	rest := strings.TrimPrefix(name, prefix)
	for _, marker := range []string{"-windows-", "-macos-", "-linux-"} {
		if index := strings.Index(rest, marker); index > 0 {
			return normalizeVersion(rest[:index])
		}
	}
	return ""
}

func (s *UpdateService) cacheInfo(info *UpdateInfo) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.cachedInfo = cloneUpdateInfo(info)
	s.cachedAt = time.Now()
	if info.UpdateAvailable && info.Asset != nil {
		asset := *info.Asset
		s.selectedAsset = &asset
	} else {
		s.selectedAsset = nil
	}
	// 已下载的包只在本平台最新版本变化时作废；同版本重复检查不能把安装入口抹掉。
	if s.downloadedPath != "" && normalizeVersion(info.LatestVersion) != s.downloadedVersion {
		s.downloadedPath = ""
		s.downloadedVersion = ""
		s.downloadedName = ""
		s.downloadedMode = ""
	}
}

func cloneUpdateInfo(info *UpdateInfo) *UpdateInfo {
	if info == nil {
		return nil
	}
	cloned := *info
	if info.Asset != nil {
		asset := *info.Asset
		cloned.Asset = &asset
	}
	return &cloned
}

// StartDownload 启动后台下载并立即返回。任务在独立 goroutine 里跑，发起它的那次调用
// （RPC / 窗口）断开、切页或整页重载都不会中断它；进度经 progress 回调推送，终态由
// DownloadState 读取。
func (s *UpdateService) StartDownload(ctx context.Context, progress func(UpdateDownloadProgress)) error {
	s.mu.Lock()
	if s.downloading {
		s.mu.Unlock()
		return errors.New("更新正在下载")
	}
	if s.selectedAsset == nil {
		s.mu.Unlock()
		return errors.New("请先检查更新")
	}
	asset := *s.selectedAsset
	// 「一开始就能判定不对」的错误同步返回，用户点下去立刻有反馈；网络与写盘错误
	// 记进 lastError，由状态快照报告。
	if err := validateAssetURL(asset.DownloadURL); err != nil {
		s.mu.Unlock()
		return err
	}
	if !strings.HasPrefix(strings.ToLower(asset.Digest), "sha256:") {
		s.mu.Unlock()
		return errors.New("更新包缺少 SHA-256 校验值")
	}
	version := ""
	if s.cachedInfo != nil {
		version = s.cachedInfo.LatestVersion
	}
	s.downloading = true
	s.progress = UpdateDownloadProgress{Total: asset.Size}
	s.lastError = ""
	s.mu.Unlock()

	go s.runDownload(ctx, asset, version, progress)
	return nil
}

// DownloadState 返回下载任务快照：界面切走再回来、或整页重载后据此恢复进度与
// 「已下载」，而不是重新发起一次下载。
func (s *UpdateService) DownloadState() UpdateDownloadState {
	s.mu.Lock()
	defer s.mu.Unlock()
	state := UpdateDownloadState{
		Downloading: s.downloading,
		Progress:    s.progress,
		Error:       s.lastError,
	}
	if s.downloadedPath != "" && !s.downloading {
		state.Downloaded = true
		state.Path = s.downloadedPath
		state.Name = s.downloadedName
		state.InstallMode = s.downloadedMode
	}
	return state
}

func (s *UpdateService) runDownload(ctx context.Context, asset UpdateAsset, version string, progress func(UpdateDownloadProgress)) {
	defer func() {
		s.mu.Lock()
		s.downloading = false
		s.mu.Unlock()
	}()

	report := func(p UpdateDownloadProgress) {
		s.mu.Lock()
		s.progress = p
		s.mu.Unlock()
		if progress != nil {
			progress(p)
		}
	}
	fail := func(err error) {
		s.mu.Lock()
		s.lastError = err.Error()
		s.mu.Unlock()
	}

	if err := os.MkdirAll(s.downloadDir, 0o700); err != nil {
		fail(fmt.Errorf("创建更新目录失败: %w", err))
		return
	}

	targetPath := filepath.Join(s.downloadDir, filepath.Base(asset.Name))

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, asset.DownloadURL, nil)
	if err != nil {
		fail(err)
		return
	}
	req.Header.Set("User-Agent", "mo-gallery-desktop-updater")
	resp, err := s.downloadClient.Do(req)
	if err != nil {
		fail(fmt.Errorf("下载更新失败: %w", err))
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		fail(fmt.Errorf("下载更新失败: HTTP %d", resp.StatusCode))
		return
	}

	partialFile, err := os.CreateTemp(s.downloadDir, ".update-*.part")
	if err != nil {
		fail(fmt.Errorf("创建更新文件失败: %w", err))
		return
	}
	partialPath := partialFile.Name()
	file := partialFile
	completed := false
	defer func() {
		_ = file.Close()
		if !completed {
			_ = os.Remove(partialPath)
		}
	}()

	hash := sha256.New()
	total := asset.Size
	if total <= 0 {
		total = resp.ContentLength
	}
	// 先报一次 0/总量：首块数据到达前界面就能显示文件大小。
	report(UpdateDownloadProgress{Total: total})
	written, err := copyWithProgress(file, io.TeeReader(resp.Body, hash), total, report)
	if err != nil {
		fail(fmt.Errorf("保存更新失败: %w", err))
		return
	}
	if err := file.Close(); err != nil {
		fail(fmt.Errorf("保存更新失败: %w", err))
		return
	}
	if asset.Size > 0 && written != asset.Size {
		fail(fmt.Errorf("更新包大小不匹配: 期望 %d，实际 %d", asset.Size, written))
		return
	}
	expectedDigest := strings.TrimPrefix(strings.ToLower(asset.Digest), "sha256:")
	actualDigest := hex.EncodeToString(hash.Sum(nil))
	if actualDigest != expectedDigest {
		fail(errors.New("更新包校验失败，文件可能不完整"))
		return
	}
	_ = os.Remove(targetPath)
	if err := os.Rename(partialPath, targetPath); err != nil {
		fail(fmt.Errorf("完成更新下载失败: %w", err))
		return
	}
	completed = true

	s.mu.Lock()
	s.downloadedPath = targetPath
	s.downloadedVersion = normalizeVersion(version)
	s.downloadedName = asset.Name
	s.downloadedMode = asset.InstallMode
	s.mu.Unlock()
}

func (s *UpdateService) OpenDownloaded() (bool, error) {
	s.mu.Lock()
	path := s.downloadedPath
	asset := s.selectedAsset
	s.mu.Unlock()
	if path == "" || asset == nil {
		return false, errors.New("尚未下载更新包")
	}
	if _, err := os.Stat(path); err != nil {
		return false, errors.New("已下载的更新包不存在，请重新下载")
	}

	switch runtime.GOOS {
	case "windows":
		if err := exec.Command(path).Start(); err != nil {
			return false, fmt.Errorf("启动安装程序失败: %w", err)
		}
		return true, nil
	case "darwin":
		if err := exec.Command("open", path).Start(); err != nil {
			return false, fmt.Errorf("打开安装程序失败: %w", err)
		}
		return false, nil
	default:
		// 桌面端只发布 Windows 与 macOS，其它平台不再提供更新包。
		return false, fmt.Errorf("当前平台不支持更新安装: %s", runtime.GOOS)
	}
}

func validateAssetURL(raw string) error {
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme != "https" {
		return errors.New("更新包下载地址无效")
	}
	host := strings.ToLower(parsed.Hostname())
	// 只放行自有下载域（R2 自定义域 / 将来的 CDN）：对象键由发布流程决定，不限定路径。
	// 更新包一律从自有域下载，所以这里不再给 github.com 留口子。
	if isOwnedReleaseHost(host) {
		return nil
	}
	return errors.New("更新包下载地址无效")
}

func validateDownloadRedirect(req *http.Request, _ []*http.Request) error {
	if req.URL.Scheme != "https" {
		return errors.New("更新包重定向地址必须使用 HTTPS")
	}
	host := strings.ToLower(req.URL.Hostname())
	// 自有域必须在这里放行：R2 走的是 Cloudflare 边缘，通常直接返回对象、没有跳转，
	// 但换成「CDN → 对象存储」的接法就一定会 302。漏放行的表现是下载以
	//「更新包重定向到了不受信任的主机」告终，而不是清单读不到，容易查错方向。
	if isOwnedReleaseHost(host) {
		return nil
	}
	return errors.New("更新包重定向到了不受信任的主机")
}

func copyWithProgress(dst io.Writer, src io.Reader, total int64, progress func(UpdateDownloadProgress)) (int64, error) {
	buffer := make([]byte, 256*1024)
	var written int64
	for {
		count, readErr := src.Read(buffer)
		if count > 0 {
			n, writeErr := dst.Write(buffer[:count])
			written += int64(n)
			if writeErr != nil {
				return written, writeErr
			}
			if n != count {
				return written, io.ErrShortWrite
			}
			if progress != nil {
				percent := float64(0)
				if total > 0 {
					percent = float64(written) / float64(total) * 100
				}
				progress(UpdateDownloadProgress{Downloaded: written, Total: total, Percent: percent})
			}
		}
		if readErr == io.EOF {
			return written, nil
		}
		if readErr != nil {
			return written, readErr
		}
	}
}

func selectReleaseAsset(release releaseDocument, platform, arch string) *UpdateAsset {
	// 桌面端只发布 Windows 与 macOS：Linux 资产即便出现在清单里也不选。
	if platform != "windows" && platform != "darwin" {
		return nil
	}

	// 1) 结构化匹配（schema_version 2）：平台 / 架构 / 安装方式三个字段与 runtime.GOOS / GOARCH
	//    直接对齐，不再依赖文件名的后缀表。下载页与客户端共用同一套字段，匹配规则只有一份。
	if asset := selectStructuredAsset(release, platform, arch); asset != nil {
		return asset
	}

	// 2) 文件名后缀兜底：兼容还没有结构化字段的老清单（客户端落后于发布侧时照样能更新）。
	return selectLegacyAsset(release, platform, arch)
}

// selectStructuredAsset 按字段选包：精确架构优先，其次 universal，最后接受未标注架构的条目；
// 只认 installer（portable 包不能用来覆盖安装）。
func selectStructuredAsset(release releaseDocument, platform, arch string) *UpdateAsset {
	platformName := manifestPlatformName(platform)
	if platformName == "" {
		return nil
	}
	for _, wantArch := range []string{arch, "universal", ""} {
		for _, candidate := range release.Assets {
			if candidate.Platform != platformName || candidate.Arch != wantArch {
				continue
			}
			mode := candidate.InstallMode
			if mode == "" {
				mode = "installer"
			}
			if mode != "installer" {
				continue
			}
			return &UpdateAsset{
				Name: candidate.Name, DownloadURL: candidate.BrowserDownloadURL,
				Size: candidate.Size, Digest: candidate.Digest, Platform: platform,
				Arch: arch, InstallMode: mode, Version: normalizeVersion(candidate.Version),
			}
		}
	}
	return nil
}

// selectLegacyAsset 是 v1 清单的选包规则（按文件名后缀），只在结构化匹配失败时使用。
func selectLegacyAsset(release releaseDocument, platform, arch string) *UpdateAsset {
	patterns := []struct {
		suffix      string
		installMode string
	}{}
	switch platform {
	case "windows":
		patterns = append(patterns, struct {
			suffix      string
			installMode string
		}{"-windows-" + arch + "-setup.exe", "installer"})
	case "darwin":
		patterns = append(patterns,
			struct{ suffix, installMode string }{"-macos-" + arch + ".dmg", "installer"},
			struct{ suffix, installMode string }{"-macos-universal.dmg", "installer"},
			struct{ suffix, installMode string }{"-macos-" + arch + ".pkg", "installer"},
			struct{ suffix, installMode string }{"-macos-universal.pkg", "installer"},
		)
	}

	for _, pattern := range patterns {
		for _, candidate := range release.Assets {
			if strings.HasSuffix(candidate.Name, pattern.suffix) {
				return &UpdateAsset{
					Name: candidate.Name, DownloadURL: candidate.BrowserDownloadURL,
					Size: candidate.Size, Digest: candidate.Digest, Platform: platform,
					Arch: arch, InstallMode: pattern.installMode, Version: normalizeVersion(candidate.Version),
				}
			}
		}
	}
	return nil
}

type semanticVersion struct {
	major, minor, patch, revision int
	prerelease                    string
}

func normalizeVersion(value string) string {
	return strings.TrimPrefix(strings.TrimSpace(value), "v")
}

func parseVersion(value string) (semanticVersion, bool) {
	value = normalizeVersion(value)
	core, prerelease, _ := strings.Cut(value, "-")
	parts := strings.Split(core, ".")
	if len(parts) != 3 && len(parts) != 4 {
		return semanticVersion{}, false
	}
	numbers := make([]int, 4)
	for index, part := range parts {
		number, err := strconv.Atoi(part)
		if err != nil || number < 0 {
			return semanticVersion{}, false
		}
		numbers[index] = number
	}
	return semanticVersion{numbers[0], numbers[1], numbers[2], numbers[3], prerelease}, true
}

func compareVersions(left, right string) int {
	a, aOK := parseVersion(left)
	b, bOK := parseVersion(right)
	if !aOK || !bOK {
		return 0
	}
	for _, pair := range [][2]int{{a.major, b.major}, {a.minor, b.minor}, {a.patch, b.patch}, {a.revision, b.revision}} {
		if pair[0] < pair[1] {
			return -1
		}
		if pair[0] > pair[1] {
			return 1
		}
	}
	if a.prerelease == b.prerelease {
		return 0
	}
	if a.prerelease == "" {
		return 1
	}
	if b.prerelease == "" {
		return -1
	}
	return strings.Compare(a.prerelease, b.prerelease)
}

func releaseNotesForVersion(body, version string) string {
	scanner := bufio.NewScanner(strings.NewReader(body))
	lines := make([]string, 0)
	found := false
	for scanner.Scan() {
		line := scanner.Text()
		if strings.HasPrefix(line, "## ") {
			if found {
				break
			}
			fields := strings.Fields(strings.TrimPrefix(line, "## "))
			if len(fields) > 0 && normalizeVersion(fields[0]) == normalizeVersion(version) {
				found = true
			}
		}
		if found {
			lines = append(lines, line)
		}
	}
	if !found {
		return strings.TrimSpace(body)
	}
	return strings.TrimSpace(strings.Join(lines, "\n"))
}
