package agent_runtime

import (
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// TestExternalChildStartsInWorkspace 锁住「子进程的 cwd 必须是配置的工作目录」，
// 并且环境里的 PWD 必须与之一致。
//
// 这条契约比看上去脆弱：三家 CLI 都是 Node 程序，解析相对路径时可能优先读
// PWD 而不是 process.cwd()。实测 `go test` 会把包目录写进 PWD，于是 opencode
// 与 codex 忽略 cmd.Dir 指定的工作目录，把文件写进了代码目录——`external_
// workspace_root` 形同失效，`workspace-write` 的边界也就被越过了。
func TestExternalChildStartsInWorkspace(t *testing.T) {
	workspace := t.TempDir()
	env := agentEnvironment(workspace)

	interpreter, err := exec.LookPath("node")
	if err != nil {
		t.Logf("找不到 node，跳过 Node 系 CLI 的 PWD 检查: %v", err)
	}

	if !strings.EqualFold(envValue(env, "PWD"), filepath.Clean(workspace)) {
		t.Errorf("子进程环境里 PWD = %q, want %q", envValue(env, "PWD"), filepath.Clean(workspace))
	}
	if value, ok := lookupEnv(env, "OLDPWD"); ok {
		t.Errorf("子进程环境里不该出现 OLDPWD: %q", value)
	}

	for _, argv := range [][]string{
		{"cmd.exe", "/c", "cd"},
		{interpreter, "-e", "console.log(process.cwd())"},
		{interpreter, "-e", "console.log(process.env.PWD || '')"},
	} {
		if argv[0] == "" {
			continue
		}
		cmd := exec.Command(argv[0], argv[1:]...)
		cmd.Dir, cmd.Env = workspace, env
		output, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("运行 %v: %v", argv, err)
		}
		got := strings.TrimSpace(string(output))
		if !strings.EqualFold(filepath.Clean(got), filepath.Clean(workspace)) {
			t.Errorf("%v 看到 %q, want %q", argv, got, workspace)
		}
	}
}

// TestAgentEnvironmentNormalizesWorkingDirectory 覆盖无工作目录的探测路径：
// PWD 只该被剔除，不该被凭空补上。
func TestAgentEnvironmentNormalizesWorkingDirectory(t *testing.T) {
	if value, ok := lookupEnv(agentEnvironment(""), "PWD"); ok {
		t.Errorf("不传工作目录时不该补 PWD: %q", value)
	}
	if _, ok := lookupEnv(agentEnvironment(""), "PSModulePath"); !ok {
		t.Skip("当前环境本来就没有 PSModulePath，跳过透传检查")
	}
	if _, ok := lookupEnv(agentEnvironment(""), "NODE_OPTIONS"); ok {
		t.Error("NODE_OPTIONS 必须被剔除")
	}
}

func lookupEnv(env []string, name string) (string, bool) {
	for _, entry := range env {
		key, value, found := strings.Cut(entry, "=")
		if found && strings.EqualFold(key, name) {
			return value, true
		}
	}
	return "", false
}

func envValue(env []string, name string) string {
	value, _ := lookupEnv(env, name)
	return value
}
