package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// 内建智能体（MOAgent）的「执行命令」工具：在用户自己的文章工作区里跑一条命令。
//
// 权限由前端工具把关（调用前必须先拿到 AgentToolApprovalBar 的「允许本次」，
// 风险等级 execute 不提供「记住 / 本会话允许」），这一层只负责执行与限流：
// 工作目录限定在文章工作区内、不可交互（stdin 为空）、超时可控、输出有上限。
const (
	agentCommandDefaultTimeoutSeconds = 30
	agentCommandMaxTimeoutSeconds     = 120
	agentCommandOutputLimit           = 20000 // stdout / stderr 各自的上限（字节）
)

// AiAgentCommandResult 是一条命令的执行结果，前端直接作为工具返回值交给模型。
type AiAgentCommandResult struct {
	Command    string `json:"command"`
	Shell      string `json:"shell"`
	Cwd        string `json:"cwd"`
	ExitCode   int    `json:"exitCode"`
	Stdout     string `json:"stdout"`
	Stderr     string `json:"stderr"`
	Truncated  bool   `json:"truncated"`
	TimedOut   bool   `json:"timedOut"`
	DurationMs int64  `json:"durationMs"`
}

// RunAgentCommand 在文章工作区内执行一条命令并返回结果（内建智能体的「执行命令」工具）。
//
// cwd 留空表示文章工作区根目录；传入时必须位于文章工作区内（越界直接报错）。
// timeoutSeconds 留空按 agentCommandDefaultTimeoutSeconds 处理，上限 agentCommandMaxTimeoutSeconds。
func (a *App) RunAgentCommand(command string, cwd string, timeoutSeconds int) (*AiAgentCommandResult, error) {
	workspace := strings.TrimSpace(a.GetArticleWorkspaceDir())
	if workspace == "" {
		return nil, errors.New("文章工作区未配置")
	}
	// 工作区可能还没建（用户从未保存过文章）：先建出来，否则每条命令都会以
	// 「目录不存在」失败，模型只会看到一句看不懂的 chdir 报错。
	_ = os.MkdirAll(workspace, 0o755)
	return runAgentCommandInWorkspace(workspace, command, cwd, timeoutSeconds)
}

// runAgentCommandInWorkspace 是执行主体；与 App 解耦，便于单元测试。
func runAgentCommandInWorkspace(workspace string, command string, cwd string, timeoutSeconds int) (*AiAgentCommandResult, error) {
	command = strings.TrimSpace(command)
	if command == "" {
		return nil, errors.New("命令不能为空")
	}
	workDir, err := resolveAgentCommandCwd(workspace, cwd)
	if err != nil {
		return nil, err
	}
	timeout := agentCommandTimeout(timeoutSeconds)

	shellPath, shellArgs, shellLabel := resolveAgentCommandShell()
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	cmd := exec.CommandContext(ctx, shellPath, append(shellArgs, command)...)
	cmd.Dir = workDir
	cmd.Stdin = nil // 不提供交互：命令若等待输入会直接读到 EOF，而不是把会话挂住
	cmd.SysProcAttr = agentCommandSysProcAttr()
	cmd.Cancel = func() error { return killAgentCommandTree(cmd) }
	cmd.WaitDelay = 3 * time.Second

	stdout := &agentCommandWriter{limit: agentCommandOutputLimit}
	stderr := &agentCommandWriter{limit: agentCommandOutputLimit}
	cmd.Stdout = stdout
	cmd.Stderr = stderr

	startedAt := time.Now()
	runErr := cmd.Run()
	result := &AiAgentCommandResult{
		Command:    command,
		Shell:      shellLabel,
		Cwd:        workDir,
		Stdout:     strings.TrimRight(stdout.String(), "\r\n"),
		Stderr:     strings.TrimRight(stderr.String(), "\r\n"),
		Truncated:  stdout.truncated || stderr.truncated,
		DurationMs: time.Since(startedAt).Milliseconds(),
	}
	if ctx.Err() == context.DeadlineExceeded {
		result.TimedOut = true
		result.ExitCode = -1
		timeoutNotice := fmt.Sprintf("\n[超时] 命令超过 %s 已被终止（可用 timeoutSeconds 放宽，上限 %d 秒）",
			timeout, agentCommandMaxTimeoutSeconds)
		result.Stderr = strings.TrimRight(result.Stderr+timeoutNotice, "\n")
		return result, nil
	}
	if runErr != nil {
		var exitErr *exec.ExitError
		if errors.As(runErr, &exitErr) {
			result.ExitCode = exitErr.ExitCode()
			return result, nil
		}
		return nil, fmt.Errorf("命令启动失败：%w", runErr)
	}
	return result, nil
}

func agentCommandTimeout(timeoutSeconds int) time.Duration {
	if timeoutSeconds <= 0 {
		return agentCommandDefaultTimeoutSeconds * time.Second
	}
	if timeoutSeconds > agentCommandMaxTimeoutSeconds {
		timeoutSeconds = agentCommandMaxTimeoutSeconds
	}
	return time.Duration(timeoutSeconds) * time.Second
}

// resolveAgentCommandCwd 把请求的工作目录解析成绝对路径，并确保它落在文章工作区内。
// 解析后的软链接目标也参与判断，避免用链接绕开限定。
func resolveAgentCommandCwd(workspace string, requested string) (string, error) {
	root, err := filepath.Abs(workspace)
	if err != nil {
		return "", fmt.Errorf("文章工作区路径无效：%w", err)
	}
	target := root
	if trimmed := strings.TrimSpace(requested); trimmed != "" {
		if filepath.IsAbs(trimmed) {
			target = trimmed
		} else {
			target = filepath.Join(root, trimmed)
		}
	}
	abs, err := filepath.Abs(target)
	if err != nil {
		return "", fmt.Errorf("工作目录无效：%w", err)
	}
	if info, statErr := os.Stat(abs); statErr != nil {
		return "", fmt.Errorf("工作目录不存在：%s", abs)
	} else if !info.IsDir() {
		return "", fmt.Errorf("工作目录不是文件夹：%s", abs)
	}
	resolved := abs
	if real, realErr := filepath.EvalSymlinks(abs); realErr == nil {
		resolved = real
	}
	resolvedRoot := root
	if real, realErr := filepath.EvalSymlinks(root); realErr == nil {
		resolvedRoot = real
	}
	rel, relErr := filepath.Rel(resolvedRoot, resolved)
	if relErr != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("工作目录必须位于文章工作区内（%s），当前请求：%s", resolvedRoot, resolved)
	}
	return resolved, nil
}

// resolveAgentCommandShell 选择执行命令的 shell：
//   - Windows：优先 Git for Windows 自带的 bash（路径是 Windows 语义，模型看到的
//     路径与实际一致），其次系统 cmd；不主动挑 WSL 的 bash —— 它会把工作目录
//     映射成 /mnt/<盘符>/…，与工具描述里给出的 Windows 路径对不上。
//   - macOS：bash，缺失时退回 sh。
func resolveAgentCommandShell() (string, []string, string) {
	if runtime.GOOS == "windows" {
		for _, candidate := range windowsBashCandidates() {
			if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
				return candidate, []string{"-c"}, "bash"
			}
		}
		if shell, err := exec.LookPath("cmd"); err == nil {
			return shell, []string{"/c"}, "cmd"
		}
		return "cmd", []string{"/c"}, "cmd"
	}
	if bash, err := exec.LookPath("bash"); err == nil {
		return bash, []string{"-c"}, "bash"
	}
	return "/bin/sh", []string{"-c"}, "sh"
}

func windowsBashCandidates() []string {
	candidates := []string{}
	for _, root := range []string{os.Getenv("ProgramFiles"), os.Getenv("ProgramFiles(x86)"), os.Getenv("ProgramW6432")} {
		if strings.TrimSpace(root) == "" {
			continue
		}
		candidates = append(candidates, filepath.Join(root, "Git", "bin", "bash.exe"))
	}
	if local := strings.TrimSpace(os.Getenv("LOCALAPPDATA")); local != "" {
		candidates = append(candidates, filepath.Join(local, "Programs", "Git", "bin", "bash.exe"))
	}
	return candidates
}

// agentCommandWriter 收集命令输出，超过上限后继续接受字节但不再保存，
// 并记住「被截断」，这样写侧不会因为写失败而让子进程收到 EPIPE。
type agentCommandWriter struct {
	limit     int
	buffer    []byte
	truncated bool
}

func (w *agentCommandWriter) Write(p []byte) (int, error) {
	if remaining := w.limit - len(w.buffer); remaining > 0 {
		if len(p) <= remaining {
			w.buffer = append(w.buffer, p...)
		} else {
			w.buffer = append(w.buffer, p[:remaining]...)
			w.truncated = true
		}
	} else if len(p) > 0 {
		w.truncated = true
	}
	return len(p), nil
}

func (w *agentCommandWriter) String() string {
	if w == nil {
		return ""
	}
	return string(w.buffer)
}

var _ io.Writer = (*agentCommandWriter)(nil)
