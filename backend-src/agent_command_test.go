package main

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestAgentCommandTimeoutClamps(t *testing.T) {
	cases := []struct {
		name    string
		input   int
		wantSec int
	}{
		{name: "默认", input: 0, wantSec: agentCommandDefaultTimeoutSeconds},
		{name: "负数按默认", input: -5, wantSec: agentCommandDefaultTimeoutSeconds},
		{name: "正常值", input: 45, wantSec: 45},
		{name: "超上限夹取", input: 10_000, wantSec: agentCommandMaxTimeoutSeconds},
	}
	for _, testCase := range cases {
		if got := int(agentCommandTimeout(testCase.input).Seconds()); got != testCase.wantSec {
			t.Fatalf("%s: timeout = %d 秒，期望 %d 秒", testCase.name, got, testCase.wantSec)
		}
	}
}

func TestResolveAgentCommandCwdGuardsWorkspace(t *testing.T) {
	root := t.TempDir()
	nested := filepath.Join(root, "story", "content")
	if err := os.MkdirAll(nested, 0o755); err != nil {
		t.Fatalf("准备目录失败：%v", err)
	}
	outside := t.TempDir()

	resolvedRoot, err := resolveAgentCommandCwd(root, "")
	if err != nil {
		t.Fatalf("空 cwd 应回落到工作区根目录，实际报错：%v", err)
	}
	if !strings.HasPrefix(resolvedRoot, filepath.VolumeName(root)) {
		t.Fatalf("解析结果不像绝对路径：%s", resolvedRoot)
	}

	resolvedNested, err := resolveAgentCommandCwd(root, filepath.Join("story", "content"))
	if err != nil {
		t.Fatalf("相对子目录应被接受：%v", err)
	}
	if !strings.HasSuffix(resolvedNested, filepath.Join("story", "content")) {
		t.Fatalf("相对子目录解析错误：%s", resolvedNested)
	}

	if _, err := resolveAgentCommandCwd(root, nested); err != nil {
		t.Fatalf("工作区内的绝对路径应被接受：%v", err)
	}
	if _, err := resolveAgentCommandCwd(root, outside); err == nil {
		t.Fatal("工作区外的绝对路径必须被拒绝")
	}
	if _, err := resolveAgentCommandCwd(root, filepath.Join("..", "..", filepath.Base(outside))); err == nil {
		t.Fatal("用 .. 逃出工作区必须被拒绝")
	}
	if _, err := resolveAgentCommandCwd(root, filepath.Join("story", "不存在的目录")); err == nil {
		t.Fatal("不存在的目录必须被拒绝")
	}
}

func TestAgentCommandWriterTruncatesButKeepsAccepting(t *testing.T) {
	writer := &agentCommandWriter{limit: 5}
	if written, err := writer.Write([]byte("abcdefg")); err != nil || written != 7 {
		t.Fatalf("Write 应报告全部字节已消费：written=%d err=%v", written, err)
	}
	if got := writer.String(); got != "abcde" {
		t.Fatalf("内容应被截断到上限：%q", got)
	}
	if !writer.truncated {
		t.Fatal("应记录被截断")
	}

	second := &agentCommandWriter{limit: 5}
	_, _ = second.Write([]byte("abc"))
	_, _ = second.Write([]byte("def"))
	if got := second.String(); got != "abcde" {
		t.Fatalf("跨多次写入应继续填满到上限：%q", got)
	}
}

func TestRunAgentCommandInWorkspaceRunsEcho(t *testing.T) {
	root := t.TempDir()
	result, err := runAgentCommandInWorkspace(root, "echo hello-agent", "", 15)
	if err != nil {
		t.Fatalf("执行 echo 失败：%v", err)
	}
	if result.ExitCode != 0 {
		t.Fatalf("退出码应为 0，实际 %d（stderr=%s）", result.ExitCode, result.Stderr)
	}
	if !strings.Contains(result.Stdout, "hello-agent") {
		t.Fatalf("stdout 应包含回显内容：%q", result.Stdout)
	}
	if result.Cwd == "" || result.Shell == "" {
		t.Fatalf("结果应带工作目录与 shell 标识：%+v", result)
	}
	if result.TimedOut || result.Truncated {
		t.Fatalf("不应该标记超时或截断：%+v", result)
	}
}

func TestRunAgentCommandInWorkspaceReportsExitCode(t *testing.T) {
	root := t.TempDir()
	result, err := runAgentCommandInWorkspace(root, "exit 3", "", 15)
	if err != nil {
		t.Fatalf("执行 exit 3 失败：%v", err)
	}
	if result.ExitCode != 3 {
		t.Fatalf("退出码应原样带出，实际 %d", result.ExitCode)
	}
}

func TestRunAgentCommandInWorkspaceTimesOut(t *testing.T) {
	root := t.TempDir()
	command := "sleep 5"
	if runtime.GOOS == "windows" {
		// ping 是最省事的跨 shell 等待手段（cmd 与 bash 都可执行）。
		command = "ping -n 6 127.0.0.1 > /dev/null || ping -n 6 127.0.0.1 > NUL"
	}
	result, err := runAgentCommandInWorkspace(root, command, "", 1)
	if err != nil {
		t.Fatalf("超时场景不应返回错误，实际：%v", err)
	}
	if !result.TimedOut {
		t.Fatalf("应标记超时：%+v", result)
	}
	if !strings.Contains(result.Stderr, "超时") {
		t.Fatalf("stderr 应说明超时：%q", result.Stderr)
	}
}

func TestRunAgentCommandInWorkspaceRejectsEmptyCommand(t *testing.T) {
	if _, err := runAgentCommandInWorkspace(t.TempDir(), "   ", "", 5); err == nil {
		t.Fatal("空命令必须被拒绝")
	}
}
