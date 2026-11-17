package agent_runtime

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

// npm 生成的 .cmd 包装脚本模板：先探测 "%dp0%\node.exe" 当解释器，再把它后面
// 的 JS 入口当真正的目标。
const npmShimTemplate = `@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\node.exe" (
  SET "_prog=%dp0%\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=;%
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\node_modules\@openai\codex\bin\codex.js" %*
`

func writeFile(t *testing.T, path string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(""), 0o644); err != nil {
		t.Fatal(err)
	}
}

// 回归测试：包装脚本里的 "%dp0%\node.exe" 是解释器而不是目标。一旦把它当成
// 目标，Codex 会被记成 node.exe，版本号变成 node 的，启动时还丢掉 JS 入口。
func TestResolveShimPrefersScriptOverInterpreter(t *testing.T) {
	dir := t.TempDir()
	node := filepath.Join(dir, "node.exe")
	script := filepath.Join(dir, "node_modules", "@openai", "codex", "bin", "codex.js")
	writeFile(t, node)
	writeFile(t, script)
	shim := filepath.Join(dir, "codex.cmd")
	if err := os.WriteFile(shim, []byte(npmShimTemplate), 0o644); err != nil {
		t.Fatal(err)
	}
	executable, args, ok := resolveShimTarget(shim)
	if !ok {
		t.Fatal("resolveShimTarget returned ok=false")
	}
	if executable != node {
		t.Fatalf("executable = %q, want %q", executable, node)
	}
	if !reflect.DeepEqual(args, []string{script}) {
		t.Fatalf("args = %#v, want %#v", args, []string{script})
	}
}

// pnpm 的包装脚本直接把 store 里的原生 exe 作为目标，路径里带 ".."。
func TestResolveShimPrefersNativeExecutable(t *testing.T) {
	root := t.TempDir()
	bin := filepath.Join(root, "bin")
	if err := os.MkdirAll(bin, 0o755); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(root, "global", "v11", "hash", "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe")
	writeFile(t, target)
	shim := filepath.Join(bin, "claude.cmd")
	content := "@ECHO off\r\n\"" + `%~dp0` + `\..\global\v11\hash\node_modules\@anthropic-ai\claude-code\bin\claude.exe" %*` + "\r\n"
	if err := os.WriteFile(shim, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	executable, args, ok := resolveShimTarget(shim)
	if !ok {
		t.Fatal("resolveShimTarget returned ok=false")
	}
	if executable != target {
		t.Fatalf("executable = %q, want %q", executable, target)
	}
	if len(args) != 0 {
		t.Fatalf("args = %#v, want none", args)
	}
}

// 解析不出可启动目标时必须返回 false，这样设置页会提示"没找到"，而不是把
// .cmd 这类 Windows 无法直接启动的路径写进 profile。
func TestResolveShimRejectsUnresolvableWrapper(t *testing.T) {
	dir := t.TempDir()
	shim := filepath.Join(dir, "tool.ps1")
	content := "$basedir=Split-Path $MyInvocation.MyCommand.Definition -Parent\n& \"$basedir/node_modules/pkg/bin/cli.js\" $args\n"
	if err := os.WriteFile(shim, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	if executable, _, ok := resolveShimTarget(shim); ok {
		t.Fatalf("expected ok=false, got executable %q", executable)
	}
}

func TestExpandPresetPattern(t *testing.T) {
	t.Setenv("MO_GALLERY_DETECT_TEST", `C:\probe`)
	if got, want := expandPresetPattern(`%MO_GALLERY_DETECT_TEST%\claude.exe`), `C:\probe\claude.exe`; got != want {
		t.Fatalf("expandPresetPattern = %q, want %q", got, want)
	}
	// 未定义的环境变量原样保留，调用方据此跳过该候选。
	if got, want := expandPresetPattern(`%MO_GALLERY_UNDEFINED_TEST%\x.exe`), `%MO_GALLERY_UNDEFINED_TEST%\x.exe`; got != want {
		t.Fatalf("expandPresetPattern = %q, want %q", got, want)
	}
	home, err := os.UserHomeDir()
	if err != nil {
		t.Skip("no home directory")
	}
	if got, want := expandPresetPattern(`~/.local/bin/claude`), filepath.FromSlash(filepath.Join(home, ".local/bin/claude")); got != want {
		t.Fatalf("expandPresetPattern = %q, want %q", got, want)
	}
}

// 每个预设都必须能返回一个候选（可不可用另说），否则设置页会漏掉一整行。
func TestDetectExternalAgentsReturnsEveryPreset(t *testing.T) {
	candidates := DetectExternalAgents(nil)
	presets := ExternalAgentPresets()
	if len(candidates) != len(presets) {
		t.Fatalf("got %d candidates for %d presets", len(candidates), len(presets))
	}
	for index, preset := range presets {
		if candidates[index].Kind != preset.Kind || candidates[index].Label != preset.Label {
			t.Fatalf("candidate %d = %#v, want kind %q label %q", index, candidates[index], preset.Kind, preset.Label)
		}
	}
}
