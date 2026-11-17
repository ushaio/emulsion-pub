package agent_runtime

import (
	"os"
	"path/filepath"
	"runtime"
)

// ResolveDSHRuntimeRoot locates the platform-specific sidecar shipped with the
// desktop executable. An explicit root is useful for development and tests.
func ResolveDSHRuntimeRoot(explicit string, development bool) string {
	platform := dshPlatformKey()
	candidates := make([]string, 0, 10)
	if explicit != "" {
		candidates = append(candidates, filepath.Join(explicit, platform), explicit)
	}
	if env := os.Getenv("MO_GALLERY_DSH_ROOT"); development && env != "" {
		candidates = append(candidates, filepath.Join(env, platform), env)
	}
	candidates = append(candidates, installedDSHRuntimeCandidates()...)
	if working, err := os.Getwd(); development && err == nil {
		candidates = append(candidates, filepath.Join(working, "build", "bin", "resources", "dsh", platform))
	}
	// 安装包只带一个 dsh-runtime.tar 时，上面这些目录都不存在；把首次解压的
	// 目标目录也放进候选，解压完成后就能解析到（见 dsh_payload.go）。
	if DSHPayloadRoot(explicit, development) != "" {
		candidates = append(candidates, DefaultDSHPayloadCacheRoot())
	}
	for _, candidate := range candidates {
		if hasDSHRuntimeFiles(candidate) {
			return candidate
		}
	}
	return ""
}

// installedDSHRuntimeCandidates 列出可执行文件旁的 DSH 目录树位置，覆盖
// Windows 安装目录与 macOS app bundle 两种排布。
func installedDSHRuntimeCandidates() []string {
	platform := dshPlatformKey()
	executable, err := os.Executable()
	if err != nil {
		return nil
	}
	dir := filepath.Dir(executable)
	return []string{
		filepath.Join(dir, "resources", "dsh", platform),
		filepath.Join(dir, "dsh", platform),
		filepath.Join(dir, "..", "Resources", "dsh", platform),
		filepath.Join(dir, "..", "resources", "dsh", platform),
		filepath.Join(dir, "..", "lib", "emulsion", "dsh", platform),
	}
}

// DSHPayloadRoot 返回随包单文件载荷（dsh-runtime.tar）所在目录；没有载荷时
// 返回空串，调用方继续按"已解压目录树"处理（开发流程与旧安装包走这条）。
func DSHPayloadRoot(explicit string, development bool) string {
	platform := dshPlatformKey()
	candidates := make([]string, 0, 10)
	if explicit != "" {
		candidates = append(candidates,
			filepath.Join(explicit, "dsh-payload", platform),
			filepath.Join(explicit, platform, "dsh-payload"),
		)
	}
	if env := os.Getenv("MO_GALLERY_DSH_ROOT"); development && env != "" {
		candidates = append(candidates, filepath.Join(env, "dsh-payload", platform))
	}
	if executable, err := os.Executable(); err == nil {
		dir := filepath.Dir(executable)
		candidates = append(candidates,
			filepath.Join(dir, "resources", "dsh-payload", platform),
			filepath.Join(dir, "dsh-payload", platform),
			filepath.Join(dir, "..", "Resources", "dsh-payload", platform),
			filepath.Join(dir, "..", "resources", "dsh-payload", platform),
			filepath.Join(dir, "..", "lib", "emulsion", "dsh-payload", platform),
		)
	}
	if working, err := os.Getwd(); development && err == nil {
		candidates = append(candidates, filepath.Join(working, "build", "bin", "resources", "dsh-payload", platform))
	}
	for _, candidate := range candidates {
		if HasDSHPayload(candidate) {
			return candidate
		}
	}
	return ""
}

func dshPlatformKey() string {
	platform := runtime.GOOS + "-" + runtime.GOARCH
	if runtime.GOOS == "windows" && runtime.GOARCH == "amd64" {
		return "windows-amd64"
	}
	if runtime.GOOS == "darwin" && runtime.GOARCH == "amd64" {
		return "darwin-amd64"
	}
	if runtime.GOOS == "darwin" && runtime.GOARCH == "arm64" {
		return "darwin-arm64"
	}
	return platform
}

func hasDSHRuntimeFiles(root string) bool {
	if root == "" {
		return false
	}
	info, err := os.Stat(root)
	return err == nil && info.IsDir()
}

// mastraRuntimeDirName 是随包 Mastra sidecar 的资源目录名。
const mastraRuntimeDirName = "mastra"

// ResolveMastraRuntimeRoot 定位随包的 Mastra sidecar（main.mjs + node_modules）。
// 与 inference 的定位逻辑同构：发行态看可执行文件旁边的 resources/mastra，
// 开发态先看 build/bin 下的 stage 结果，再看仓库里的 runtime/mastra（那里由
// `pnpm install` 装出依赖树）。两者都没有时返回空串，调用方据此报
// 「Mastra 运行时未安装」——绝不退回 PATH 上的全局 node 包，那会让「随包」变成
// 「碰巧装了」。
func ResolveMastraRuntimeRoot(explicit string, development bool) string {
	candidates := make([]string, 0, 10)
	if explicit != "" {
		candidates = append(candidates, explicit)
	}
	if env := os.Getenv("MO_GALLERY_MASTRA_ROOT"); development && env != "" {
		candidates = append(candidates, env)
	}
	if executable, err := os.Executable(); err == nil {
		dir := filepath.Dir(executable)
		candidates = append(candidates,
			// 安装包：resources/mastra（另有平铺布局的历史包袱）。
			filepath.Join(dir, "resources", mastraRuntimeDirName),
			filepath.Join(dir, mastraRuntimeDirName),
			// macOS 应用包：Contents/MacOS/<exe> → Contents/Resources/mastra。
			filepath.Join(dir, "..", "Resources", mastraRuntimeDirName),
			filepath.Join(dir, "..", "resources", mastraRuntimeDirName),
			filepath.Join(dir, "..", "lib", "emulsion", mastraRuntimeDirName),
		)
	}
	if working, err := os.Getwd(); development && err == nil {
		candidates = append(candidates,
			filepath.Join(working, "build", "bin", "resources", mastraRuntimeDirName),
			filepath.Join(working, "runtime", mastraRuntimeDirName),
		)
	}
	for _, candidate := range candidates {
		if hasMastraRuntimeFiles(candidate) {
			return candidate
		}
	}
	return ""
}

// hasMastraRuntimeFiles 用入口文件 + 依赖树两处标记判断「装了还是没装」：只看
// main.mjs 会把没跑过 pnpm install 的目录当成可用，等到子进程 import 才失败。
func hasMastraRuntimeFiles(root string) bool {
	if root == "" {
		return false
	}
	entry, err := os.Stat(filepath.Join(root, MastraRuntimeEntryFile))
	if err != nil || !entry.Mode().IsRegular() {
		return false
	}
	modules, err := os.Stat(filepath.Join(root, MastraRuntimeModulesDir))
	return err == nil && modules.IsDir()
}
