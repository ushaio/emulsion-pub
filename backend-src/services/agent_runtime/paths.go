package agent_runtime

import (
	"os"
	"path/filepath"
	"strings"
)

// mastraRuntimeDirName 是随包 Mastra sidecar 的资源目录名。
const mastraRuntimeDirName = "mastra"

// ResolveMastraRuntimeRoot 定位随包的 Mastra 服务（dist/index.js + node_modules）。
// 与 inference 的定位逻辑同构：发行态看可执行文件旁边的 resources/mastra，
// 开发态先看 build/bin 下的 stage 结果，再看仓库里的 runtime/mastra（那里由
// `pnpm install` 装出依赖树、`pnpm build` 产出入口）。两者都没有时返回空串，调用方
// 据此报「Mastra 运行时未安装」——绝不退回 PATH 上的全局 node 包，那会让「随包」变成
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
		if development {
			candidates = append(candidates, devRepoMastraCandidates(dir)...)
		}
	}
	if working, err := os.Getwd(); development && err == nil {
		candidates = append(candidates,
			filepath.Join(working, "build", "bin", "resources", mastraRuntimeDirName),
			filepath.Join(working, "runtime", mastraRuntimeDirName),
		)
		candidates = append(candidates, devRepoMastraCandidates(working)...)
	}
	for _, candidate := range candidates {
		if hasMastraRuntimeFiles(candidate) {
			return candidate
		}
	}
	return ""
}

// devRepoMastraCandidates 把「开发态的仓库布局」补进候选：Electron 开发模式的可执行
// 文件在 `<repo>/backend/emulsion-backend.exe`，而 Mastra 运行时在
// `<repo>/backend-src/runtime/mastra` —— 两者不在同一层，只看可执行文件身边永远找不到。
// 于是从起点沿目录链向上探最多 4 层，每层试 `<ancestor>/runtime/mastra` 与
// `<ancestor>/backend-src/runtime/mastra`。
//
// 只在开发态启用。发行态不靠「爬目录」找资源：安装包里的落点由 resources/mastra、
// `<exe>/mastra` 两条固定候选覆盖，向上爬反而会撞到用户机器上同名的无关目录。
func devRepoMastraCandidates(start string) []string {
	if strings.TrimSpace(start) == "" {
		return nil
	}
	out := make([]string, 0, 8)
	dir := filepath.Clean(start)
	for depth := 0; depth < 4; depth++ {
		out = append(out,
			filepath.Join(dir, "runtime", mastraRuntimeDirName),
			filepath.Join(dir, "backend-src", "runtime", mastraRuntimeDirName),
		)
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}
	return out
}

// hasMastraRuntimeFiles 用入口文件 + 依赖树两处标记判断「装了还是没装」：只看入口文件
// 会把没跑过 pnpm install / pnpm build 的目录当成可用，等到子进程 import 才失败。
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
