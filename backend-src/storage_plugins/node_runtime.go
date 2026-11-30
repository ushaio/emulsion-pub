package storage_plugins

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// BundledNodeRuntimeVersion 是「下载哪一份官方归档、界面推荐哪一版」的版本号。
// 它与存储插件 API 版本无关：升级 Node 不应悄悄改变插件宿主契约。
//
// 22.23.2 是插件宿主、人脸插件与 Agent runtime 依赖树（undici、@earendil-works/pi-ai、
// @earendil-works/pi-telemetry）声明 node >= 22.19.0 之后选定的推荐版本。
// 注意：自 0.8.6 起它不再是「必须完全相等」的硬门槛，实际门槛见
// MinimumNodeRuntimeVersion。
const BundledNodeRuntimeVersion = "22.23.2"

// MinimumNodeRuntimeVersion 是运行时可以工作的最低 Node 版本：依赖树声明的
// node >= 22.19.0。低于它的运行时（含 Node 22.14 及更早）无法启动插件宿主、
// 人脸插件与 Agent runtime 这些依赖 Node 的组件。
const MinimumNodeRuntimeVersion = "22.19.0"

// electronBinaryEnv 由 Electron 主进程在拉起 Go sidecar 时注入：应用自带的那份
// Electron 可执行文件（打包后就是应用自己的 .exe，开发态是 node_modules 里的
// electron.exe）。Electron 把 Node 编进了同一个二进制，带 ELECTRON_RUN_AS_NODE=1
// 启动时它就是一个完整的 Node —— 所以这份运行时是「随应用走」的，不需要另装。
const electronBinaryEnv = "EMULSION_ELECTRON_BINARY"

// electronRunAsNodeEnv 让 Electron 可执行文件进入 Node 模式。
const electronRunAsNodeEnv = "ELECTRON_RUN_AS_NODE=1"

func validateNodeRuntime(manifest Manifest) error {
	if manifest.Runtime != RuntimeNode22 {
		return &PluginError{
			Code:    ErrorRuntimeMissing,
			Message: fmt.Sprintf("unsupported bundled Node runtime %q; supported runtime is %s", manifest.Runtime, RuntimeNode22),
		}
	}
	return nil
}

// resolveNodeRuntimeTree 校验 <root>/<platform>/node[.exe] 并返回路径与版本：
// 必须是常规文件、能报告版本、版本不低于门槛；expectedVersion 非空时还要求版本完全相等；
// verifyPinned 为真且该版本正好是钉死的那一版时，再核对官方公布的 node(.exe) 哈希。
func resolveNodeRuntimeTree(root, platform, label, expectedVersion string, verifyPinned bool) (string, string, error) {
	nodePath, err := nodeRuntimePath(root, platform)
	if err != nil {
		return "", "", &PluginError{Code: ErrorRuntimeMissing, Message: label + "路径无效", Cause: err}
	}
	if err := validateRegularFile(nodePath, label); err != nil {
		return "", "", &PluginError{Code: ErrorRuntimeMissing, Message: label + "不可用", Cause: err}
	}
	version, err := readNodeRuntimeVersion(nodePath)
	if err != nil {
		return "", "", &PluginError{Code: ErrorRuntimeMissing, Message: label + "无法报告版本", Cause: err}
	}
	if expectedVersion != "" && version != expectedVersion {
		return "", "", &PluginError{
			Code:    ErrorRuntimeMissing,
			Message: fmt.Sprintf("%s版本与安装记录不一致（%s != %s）", label, version, expectedVersion),
		}
	}
	if err := validateNodeRuntimeVersion(version, label); err != nil {
		return "", "", err
	}
	if verifyPinned {
		if archive, ok := nodeRuntimeArchiveFor(platform); ok && archive.ExecutableSHA256 != "" && version == archive.Version {
			if err := verifyFileHash(nodePath, archive.ExecutableSHA256); err != nil {
				return "", "", &PluginError{Code: ErrorRuntimeMissing, Message: label + "校验失败", Cause: err}
			}
		}
	}
	return nodePath, version, nil
}

// verifyBundledNodeRuntime 校验应用包内的运行时目录。
func verifyBundledNodeRuntime(root string) error {
	if strings.TrimSpace(root) == "" {
		return &PluginError{Code: ErrorRuntimeMissing, Message: "bundled Node runtime directory is not configured"}
	}
	platform, err := platformKey()
	if err != nil {
		return err
	}
	_, _, err = resolveNodeRuntimeTree(root, platform, "随包 Node 运行时", "", true)
	return err
}

// systemNodeRuntimePath 在 PATH 上找 Node 并做版本门槛校验。
//
// 系统 Node 是「用户机器上本来就有」的运行时，无法用官方哈希钉死，因此只在用户显式开启
// 「允许使用系统 Node」时才参与解析（开发构建同样允许，见 Manager.SetDeveloperMode）。
func systemNodeRuntimePath() (string, string, error) {
	path, err := exec.LookPath("node")
	if err != nil {
		return "", "", &PluginError{Code: ErrorRuntimeMissing, Message: "系统 Node 运行时不在 PATH 上", Cause: err}
	}
	if resolved, resolveErr := filepath.EvalSymlinks(path); resolveErr == nil {
		path = resolved
	}
	if abs, absErr := filepath.Abs(path); absErr == nil {
		path = abs
	}
	if err := validateExecutable(path); err != nil {
		return "", "", &PluginError{Code: ErrorRuntimeMissing, Message: "系统 Node 运行时不可执行", Cause: err}
	}
	version, err := readNodeRuntimeVersion(path)
	if err != nil {
		return "", "", &PluginError{Code: ErrorRuntimeMissing, Message: "系统 Node 运行时无法报告版本", Cause: err}
	}
	if err := validateNodeRuntimeVersion(version, "系统 Node 运行时"); err != nil {
		return "", "", err
	}
	return path, version, nil
}

// nodeRuntimeVersionCache 记住每个可执行文件的一次 `<node> --version` 探测结果。
// 键里带上文件身份（大小 + 修改时间），因此运行时被安装、替换或删除后会自动重新探测，
// 不需要额外的失效调用。
//
// 为什么必须缓存：探测要启动一个进程（Windows 上实测约 55ms），而插件目录发现
// （discoverManifests）会对每个 Node 插件解析一次运行时，于是每次 ListPlugins /
// ListSources 都要付出 N 次进程启动（7 个插件实测约 375ms）。运行时在运行期只由
// 「安装/替换运行时、改 Node 开关」改变，命中缓存与实时解析结果等价。
var nodeRuntimeVersionCache = struct {
	mu      sync.Mutex
	entries map[string]nodeRuntimeVersionEntry
}{entries: map[string]nodeRuntimeVersionEntry{}}

type nodeRuntimeVersionEntry struct {
	size    int64
	modTime time.Time
	version string
}

func readNodeRuntimeVersion(path string) (string, error) {
	return cachedNodeRuntimeVersion(path, probeNodeRuntimeVersion)
}

// cachedNodeRuntimeVersion 按文件身份复用探测结果；probe 只在该文件第一次出现或
// 发生变化时被调用。失败不进缓存：运行时被暂时挡住（杀毒软件、IO 抖动）时下次仍重试。
func cachedNodeRuntimeVersion(path string, probe func(string) (string, error)) (string, error) {
	return cachedNodeRuntimeVersionFor(path, path, probe)
}

// cachedNodeRuntimeVersionFor 与 cachedNodeRuntimeVersion 相同，但缓存键可与路径分开：
// 同一个可执行文件在不同启动方式下（例如 Electron 的 Node 模式）报告的版本不同，
// 不能共用一条缓存。
func cachedNodeRuntimeVersionFor(key, path string, probe func(string) (string, error)) (string, error) {
	info, err := os.Stat(path)
	if err != nil {
		return probe(path)
	}
	nodeRuntimeVersionCache.mu.Lock()
	entry, ok := nodeRuntimeVersionCache.entries[key]
	nodeRuntimeVersionCache.mu.Unlock()
	if ok && entry.size == info.Size() && entry.modTime.Equal(info.ModTime()) {
		return entry.version, nil
	}
	version, err := probe(path)
	if err != nil {
		return "", err
	}
	nodeRuntimeVersionCache.mu.Lock()
	nodeRuntimeVersionCache.entries[key] = nodeRuntimeVersionEntry{size: info.Size(), modTime: info.ModTime(), version: version}
	nodeRuntimeVersionCache.mu.Unlock()
	return version, nil
}

func probeNodeRuntimeVersion(path string) (string, error) {
	return probeNodeRuntimeVersionWithEnv(path)
}

// probeNodeRuntimeVersionWithEnv 在额外的环境变量下执行 `<node> --version`。
// Electron 的 Node 模式必须带 ELECTRON_RUN_AS_NODE=1，否则启动的是整个应用。
func probeNodeRuntimeVersionWithEnv(path string, extraEnv ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, path, "--version")
	if len(extraEnv) > 0 {
		command.Env = append(os.Environ(), extraEnv...)
	}
	configureHiddenProcess(command)
	output, err := command.Output()
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(strings.TrimPrefix(string(output), "v")), nil
}

func nodeRuntimePath(root, platform string) (string, error) {
	relative := filepath.ToSlash(filepath.Join(platform, "node"))
	if runtime.GOOS == "windows" && platform == "windows-amd64" {
		relative = filepath.ToSlash(filepath.Join(platform, "node.exe"))
	}
	return resolvePackagePath(root, relative)
}

// electronRuntimePathFromEnv 返回 Electron 主进程注入的应用自带可执行文件路径。
// 空白或相对路径都当作「没有配置」：这条路径只能是主进程告诉我们的那一份，
// 不接受渲染层、插件清单或 shell 环境里的任意值。
func electronRuntimePathFromEnv() string {
	path := strings.TrimSpace(os.Getenv(electronBinaryEnv))
	if path == "" || !filepath.IsAbs(path) {
		return ""
	}
	return path
}

// sameRuntimePath 比较两份可执行文件是否是同一个文件（Windows 上忽略大小写）。
func sameRuntimePath(left, right string) bool {
	leftAbs, leftErr := filepath.Abs(left)
	rightAbs, rightErr := filepath.Abs(right)
	if leftErr != nil || rightErr != nil {
		return false
	}
	if runtime.GOOS == "windows" {
		return strings.EqualFold(leftAbs, rightAbs)
	}
	return leftAbs == rightAbs
}

// electronRunAsNodeEnvironment 判断某个命令是不是应用自带的 Electron 可执行文件：
// 是的话，把这个进程当 Node 跑还需要补一个 ELECTRON_RUN_AS_NODE=1。
//
// 所有 Node 子进程（存储插件、人脸、embedding、插件宿主）都经这里取追加环境，
// 所以「运行时换成了 Electron」不需要在每个 spawn 点各写一遍。
func electronRunAsNodeEnvironment(command string) []string {
	electron := electronRuntimePathFromEnv()
	if electron == "" || strings.TrimSpace(command) == "" {
		return nil
	}
	if !sameRuntimePath(command, electron) {
		return nil
	}
	return []string{electronRunAsNodeEnv}
}

// electronNodeVersion 返回应用自带 Electron 内置 Node 的版本（不校验门槛）：
// 设置页用它说明「内置这一档为什么没被采用」。
func electronNodeVersion() (string, bool) {
	path := electronRuntimePathFromEnv()
	if path == "" {
		return "", false
	}
	if err := validateRegularFile(path, "应用自带 Electron 运行时"); err != nil {
		return "", false
	}
	version, err := cachedNodeRuntimeVersionFor("electron:"+path, path, func(probed string) (string, error) {
		return probeNodeRuntimeVersionWithEnv(probed, electronRunAsNodeEnv)
	})
	if err != nil {
		return "", false
	}
	return version, true
}

// resolveElectronRuntime 校验「Electron 可执行文件 + ELECTRON_RUN_AS_NODE」这条运行时。
//
// 它和应用包内的 Node 目录一样属于「随应用发布、不需要用户下载」的一档：版本由
// Electron 决定（process.versions.node），所以这里仍旧走同一道版本门槛 —— 低于
// MinimumNodeRuntimeVersion 的 Electron 会被拒掉，解析继续回落到官方下载或系统 Node。
func resolveElectronRuntime(path string) (string, string, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return "", "", &PluginError{Code: ErrorRuntimeMissing, Message: "应用自带的 Electron 运行时没有配置路径"}
	}
	if !filepath.IsAbs(path) {
		return "", "", &PluginError{Code: ErrorRuntimeMissing, Message: "应用自带的 Electron 运行时路径必须是绝对路径"}
	}
	if err := validateRegularFile(path, "应用自带 Electron 运行时"); err != nil {
		return "", "", err
	}
	if err := validateExecutable(path); err != nil {
		return "", "", err
	}
	version, err := cachedNodeRuntimeVersionFor("electron:"+path, path, func(probed string) (string, error) {
		return probeNodeRuntimeVersionWithEnv(probed, electronRunAsNodeEnv)
	})
	if err != nil {
		return "", "", &PluginError{Code: ErrorRuntimeMissing, Message: "应用自带 Electron 运行时无法报告 Node 版本", Cause: err}
	}
	if err := validateNodeRuntimeVersion(version, "应用自带 Electron 运行时"); err != nil {
		return "", "", err
	}
	return path, version, nil
}
