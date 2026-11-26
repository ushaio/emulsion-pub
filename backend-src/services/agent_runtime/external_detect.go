package agent_runtime

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"
)

// externalProbeTimeout bounds one `--version` probe. Detection runs the three
// presets concurrently, so a hanging CLI cannot stall the settings button.
const externalProbeTimeout = 6 * time.Second

// ExternalAgentCandidate is one locally installed CLI agent offered to the user.
//
// Executable is what the profile has to persist: an absolute path that Windows
// can hand straight to CreateProcess. npm/pnpm shims are .cmd wrappers and
// cannot be started directly, so detection resolves them to the real target and
// reports an interpreter's script path through ExecutableArgs.
type ExternalAgentCandidate struct {
	Kind           string   `json:"kind"`
	Label          string   `json:"label"`
	Executable     string   `json:"executable,omitempty"`
	ExecutableArgs []string `json:"executableArgs,omitempty"`
	Version        string   `json:"version,omitempty"`
	Available      bool     `json:"available"`
	Detail         string   `json:"detail,omitempty"`
}

// ExternalAgentPreset describes one built-in preset: the command names it may be
// installed under, plus common locations that are not on PATH.
type ExternalAgentPreset struct {
	Kind     string
	Label    string
	Commands []string
	Patterns []string
}

// ExternalAgentPresets 返回内置预设。顺序即设置页的展示顺序。
func ExternalAgentPresets() []ExternalAgentPreset {
	return []ExternalAgentPreset{
		{
			Kind:     ExternalKindClaudeCode,
			Label:    "Claude Code",
			Commands: []string{"claude"},
			Patterns: []string{
				`%USERPROFILE%\.local\bin\claude.exe`,
				`%LOCALAPPDATA%\pnpm\global\*\*\node_modules\@anthropic-ai\claude-code\bin\claude.exe`,
				`%APPDATA%\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe`,
				`%NVM_SYMLINK%\node_modules\@anthropic-ai\claude-code\bin\claude.exe`,
				`~/.claude/local/claude`,
				`~/.local/bin/claude`,
				`/usr/local/bin/claude`,
				`/opt/homebrew/bin/claude`,
			},
		},
		{
			Kind:     ExternalKindCodex,
			Label:    "Codex",
			Commands: []string{"codex"},
			Patterns: []string{
				`%APPDATA%\npm\node_modules\@openai\codex\bin\codex.js`,
				`%LOCALAPPDATA%\pnpm\global\*\*\node_modules\@openai\codex\bin\codex.js`,
				`%NVM_SYMLINK%\node_modules\@openai\codex\bin\codex.js`,
				`~/.codex/bin/codex.exe`,
				`~/.local/bin/codex`,
				`/usr/local/bin/codex`,
				`/opt/homebrew/bin/codex`,
			},
		},
		{
			Kind:     ExternalKindOpenCode,
			Label:    "opencode",
			Commands: []string{"opencode"},
			Patterns: []string{
				`%LOCALAPPDATA%\opencode\bin\opencode.exe`,
				`%USERPROFILE%\.opencode\bin\opencode.exe`,
				`%LOCALAPPDATA%\pnpm\global\*\*\node_modules\opencode-ai\bin\opencode.exe`,
				`~/.opencode/bin/opencode`,
				`~/.local/bin/opencode`,
				`/usr/local/bin/opencode`,
				`/opt/homebrew/bin/opencode`,
			},
		},
	}
}

// DetectExternalAgents scans PATH and the presets' common install locations and
// returns one candidate per preset, in preset order.
func DetectExternalAgents(ctx context.Context) []ExternalAgentCandidate {
	if ctx == nil {
		ctx = context.Background()
	}
	presets := ExternalAgentPresets()
	candidates := make([]ExternalAgentCandidate, len(presets))
	var group sync.WaitGroup
	for index := range presets {
		group.Add(1)
		go func(index int, preset ExternalAgentPreset) {
			defer group.Done()
			candidates[index] = detectExternalPreset(ctx, preset)
		}(index, presets[index])
	}
	group.Wait()
	return candidates
}

func detectExternalPreset(ctx context.Context, preset ExternalAgentPreset) ExternalAgentCandidate {
	candidate := ExternalAgentCandidate{Kind: preset.Kind, Label: preset.Label}
	detail := ""
	for _, path := range presetCandidatePaths(preset) {
		executable, args, ok := resolveExternalTarget(path)
		if !ok {
			continue
		}
		version, err := probeExternalVersion(ctx, executable, args)
		if err != nil {
			detail = err.Error()
			continue
		}
		candidate.Executable = executable
		candidate.ExecutableArgs = args
		candidate.Version = version
		candidate.Available = true
		return candidate
	}
	if detail == "" {
		detail = "未在 PATH 或常见安装位置找到可直接启动的目标"
	}
	candidate.Detail = detail
	return candidate
}

// presetCandidatePaths 汇总 PATH 命中与常见安装位置，保持发现顺序并去重。
func presetCandidatePaths(preset ExternalAgentPreset) []string {
	seen := make(map[string]struct{}, len(preset.Commands)+len(preset.Patterns))
	paths := make([]string, 0, len(preset.Commands)+len(preset.Patterns))
	appendPath := func(path string) {
		path = strings.TrimSpace(path)
		if path == "" {
			return
		}
		if _, exists := seen[path]; exists {
			return
		}
		seen[path] = struct{}{}
		paths = append(paths, path)
	}
	for _, command := range preset.Commands {
		if resolved, err := exec.LookPath(command); err == nil {
			appendPath(resolved)
		}
	}
	for _, pattern := range preset.Patterns {
		expanded := expandPresetPattern(pattern)
		// 环境变量没解析出来时 %NAME% 还在，glob 只会白跑一趟。
		if expanded == "" || strings.Contains(expanded, "%") {
			continue
		}
		if !strings.ContainsAny(expanded, "*?[") {
			appendPath(expanded)
			continue
		}
		matches, err := filepath.Glob(expanded)
		if err != nil {
			continue
		}
		for _, match := range matches {
			appendPath(match)
		}
	}
	return paths
}

var presetEnvPattern = regexp.MustCompile(`%([A-Za-z_][A-Za-z0-9_]*)%`)

// expandPresetPattern 展开 %NAME% 环境变量与开头的 ~。结果统一走
// filepath.FromSlash：~ 那几条预置用正斜杠书写，直接拼起来会得到
// "C:\Users\x/.local/bin/claude" 这种混合分隔符并被原样存进 profile。
func expandPresetPattern(pattern string) string {
	expanded := presetEnvPattern.ReplaceAllStringFunc(pattern, func(token string) string {
		name := token[1 : len(token)-1]
		if value := os.Getenv(name); value != "" {
			return value
		}
		return token
	})
	if strings.HasPrefix(expanded, "~") {
		if home, err := os.UserHomeDir(); err == nil {
			expanded = home + expanded[1:]
		}
	}
	return filepath.FromSlash(expanded)
}

// resolveExternalTarget 把一个候选入口解析成可直接 CreateProcess 的目标。
func resolveExternalTarget(path string) (string, []string, bool) {
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return "", nil, false
	}
	if runtime.GOOS != "windows" {
		if info.Mode()&0o111 == 0 {
			return "", nil, false
		}
		return path, nil, true
	}
	switch strings.ToLower(filepath.Ext(path)) {
	case ".exe":
		return path, nil, true
	case ".cmd", ".bat", ".ps1", ".psm1":
		return resolveShimTarget(path)
	default:
		// Windows 上同名的无扩展名文件是 bash 版包装脚本，不能直接启动。
		return "", nil, false
	}
}

var (
	shimDirectoryPattern = regexp.MustCompile(`(?i)%~dp0|%dp0%`)
	shimAbsolutePattern  = regexp.MustCompile(`(?i)[A-Za-z]:\\[^"'\r\n]+?\.(?:exe|js|mjs|cjs)`)
)

// resolveShimTarget 读取 npm/pnpm 生成的包装脚本，找出它真正要启动的目标。
// 解析失败就返回 false——设置页宁可提示"没找到"，也不能把 .cmd 写进 profile。
func resolveShimTarget(shim string) (string, []string, bool) {
	content, err := os.ReadFile(shim)
	if err != nil {
		return "", nil, false
	}
	targets := shimTargetPaths(string(content), filepath.Dir(shim))
	for _, candidate := range targets {
		info, err := os.Stat(candidate)
		if err != nil || info.IsDir() {
			continue
		}
		switch strings.ToLower(filepath.Ext(candidate)) {
		case ".js", ".mjs", ".cjs":
			// npm/pnpm 的包装脚本先用 node 跑 JS 入口，JS 入口才是真正的目标。
			interpreter := shimInterpreter(targets)
			if interpreter == "" {
				return "", nil, false
			}
			return interpreter, []string{candidate}, true
		case ".exe":
			if isInterpreterName(strings.ToLower(filepath.Base(candidate))) {
				// "%dp0%\node.exe" 只是跑上面那个 JS 入口的解释器，不是这个
				// 命令的目标——误当成目标会得到 node 的版本号和一堆无参启动。
				continue
			}
			return candidate, nil, true
		}
	}
	return "", nil, false
}

// shimInterpreter 优先复用包装脚本自带的 node/bun/deno：它比 PATH 上的同名
// 可执行文件更贴近这个 shim 的安装位置（例如 nvm 的一份固定版本）。
func shimInterpreter(targets []string) string {
	for _, candidate := range targets {
		if !isInterpreterName(strings.ToLower(filepath.Base(candidate))) {
			continue
		}
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return candidate
		}
	}
	if node, err := exec.LookPath("node"); err == nil {
		return node
	}
	return ""
}

func isInterpreterName(base string) bool {
	switch base {
	case "node", "node.exe", "bun", "bun.exe", "deno", "deno.exe":
		return true
	default:
		return false
	}
}

// shimTargetPaths 从包装脚本里提取真实入口的绝对路径。脚本用 %~dp0 / %dp0% 指向
// 自身所在目录，因此先把它们展开成 shim 目录，再做路径清洗（那里通常带 ".."）。
func shimTargetPaths(content, shimDirectory string) []string {
	expanded := shimDirectoryPattern.ReplaceAllStringFunc(content, func(string) string {
		return shimDirectory
	})
	matches := shimAbsolutePattern.FindAllString(expanded, -1)
	paths := make([]string, 0, len(matches))
	for _, match := range matches {
		candidate := filepath.Clean(strings.TrimSpace(match))
		if candidate == "" || candidate == "." {
			continue
		}
		paths = append(paths, candidate)
	}
	return paths
}

// probeExternalVersion 用 `--version` 确认解析出的目标真的能跑起来，并顺手拿到
// 版本号显示在设置页。跑不起来就换下一个候选，而不是把半截路径存进 profile。
func probeExternalVersion(ctx context.Context, executable string, args []string) (string, error) {
	probeCtx, cancel := context.WithTimeout(ctx, externalProbeTimeout)
	defer cancel()
	argv := append(append([]string{}, args...), "--version")
	cmd := exec.CommandContext(probeCtx, executable, argv...)
	cmd.Env = agentEnvironment("")
	configureChildProcess(cmd)
	output, err := cmd.CombinedOutput()
	version := strings.TrimSpace(string(output))
	if err != nil {
		detail := externalDiagnostic(version)
		if detail == "" {
			return "", fmt.Errorf("无法运行 --version: %w", err)
		}
		return "", fmt.Errorf("无法运行 --version: %w（%s）", err, detail)
	}
	if index := strings.IndexByte(version, '\n'); index >= 0 {
		version = strings.TrimSpace(version[:index])
	}
	if version == "" {
		return "", errors.New("--version 没有输出")
	}
	return version, nil
}
