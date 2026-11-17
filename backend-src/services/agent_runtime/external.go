package agent_runtime

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

// 外部 CLI Agent 的内置预设标识。取值必须与 config.AIAgentExternalKind* 一致，
// 由 config 侧的测试保证。
const (
	ExternalKindClaudeCode = "claude-code"
	ExternalKindCodex      = "codex"
	ExternalKindOpenCode   = "opencode"
)

// ExternalOptions configures one locally installed CLI coding agent.
type ExternalOptions struct {
	// Kind is the built-in preset the profile was derived from.
	Kind string
	// Executable is an absolute path that can be passed straight to
	// CreateProcess: a native binary, or an interpreter such as node. It is
	// never resolved through PATH at runtime — the profile pins it.
	Executable string
	// ExecutableArgs precede the preset's own flags. They carry the script
	// path when Executable is an interpreter.
	ExecutableArgs []string
	// WorkspaceRoot is the child process working directory. External CLIs
	// derive their file sandbox boundary from it.
	WorkspaceRoot string
	// Model is the preset's native model spec. Empty means "use whatever the
	// CLI has configured on its own".
	Model string
	// MCPServers are scenario capabilities handed to the CLI over MCP. They are
	// resolved by the caller (see AgentRuntimeService.externalMCPServers) and
	// injected per preset in external_mcp.go.
	MCPServers []ExternalMCPServer
	// PermissionMode is one of the Permission* constants.
	PermissionMode string
	// ImageFiles are absolute paths of this turn's attached images, already
	// staged *inside* WorkspaceRoot. They are appended per preset as single-value
	// flags; an empty slice leaves argv byte-for-byte identical to a text turn.
	ImageFiles []string
	// ReasoningEffort is this turn's requested thinking level. Only "low",
	// "medium" and "high" are honoured; anything else (including empty) means
	// "not specified" and leaves the CLI's own configuration in charge, so a
	// text turn stays byte-for-byte identical to what it was before this field
	// existed. The value goes straight into argv, so it is normalized before
	// use instead of being trusted (see normalizeReasoningEffort).
	ReasoningEffort string
}

type externalRuntime struct {
	options  ExternalOptions
	mu       sync.Mutex
	started  bool
	closed   bool
	sessions map[string]context.CancelFunc
}

// NewExternalRuntime returns a Runtime that drives one installed CLI agent as a
// short-lived child process per turn, so cancellation cannot leak a process
// between conversations.
func NewExternalRuntime(options ExternalOptions) Runtime {
	return &externalRuntime{options: options, sessions: make(map[string]context.CancelFunc)}
}

func (r *externalRuntime) Start(_ context.Context) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return errors.New("外部 Agent runtime 已关闭")
	}
	if _, err := externalArgv(r.options); err != nil {
		return err
	}
	if r.options.WorkspaceRoot == "" {
		return errors.New("外部 Agent 工作目录未设置")
	}
	r.started = true
	return nil
}

func (r *externalRuntime) NewSession(_ context.Context, _ SessionOptions) (string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.started || r.closed {
		return "", errors.New("外部 Agent runtime 未启动")
	}
	return randomID("external")
}

// Prompt runs one turn. The prompt always travels over stdin: the desktop task
// body is allowed 512 KiB while a Windows command line caps out near 32 KiB, so
// argv is never asked to carry it.
func (r *externalRuntime) Prompt(ctx context.Context, sessionID, text string) (<-chan Event, error) {
	if sessionID == "" || strings.TrimSpace(text) == "" {
		return nil, errors.New("外部 Agent session/task 不能为空")
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.started || r.closed {
		return nil, errors.New("外部 Agent runtime 未启动")
	}
	if _, exists := r.sessions[sessionID]; exists {
		return nil, errors.New("外部 Agent session 正在运行")
	}
	argv, err := externalArgv(r.options)
	if err != nil {
		return nil, err
	}
	// 场景化 MCP：拿不到就直接失败，不做「只能聊天不能改稿」的静默降级。
	mcpArgs, cleanupMCP, err := prepareExternalMCP(r.options)
	if err != nil {
		return nil, err
	}
	argv = append(argv, mcpArgs...)
	if ctx == nil {
		ctx = context.Background()
	}
	processCtx, cancel := context.WithCancel(ctx)
	cmd := exec.CommandContext(processCtx, argv[0], argv[1:]...)
	// MCP 配置（如 Claude Code 的 --mcp-config 临时文件）要活到子进程读完它，
	// 因此清理放在 Wait 之后；失败路径上也各清一次。
	cleanupMCPOnce := sync.OnceFunc(cleanupMCP)
	cmd.Dir, cmd.Env = r.options.WorkspaceRoot, agentEnvironment(r.options.WorkspaceRoot)
	cmd.Stdin = strings.NewReader(text)
	cmd.WaitDelay = 2 * time.Second
	// 复用 DSH 那条进程树终止逻辑：Windows 上 CLI 会派生子进程，只杀父进程会留下孤儿。
	configureDSHProcess(cmd)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		cancel()
		cleanupMCPOnce()
		return nil, err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		cancel()
		_ = stdout.Close()
		cleanupMCPOnce()
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		cancel()
		_ = stdout.Close()
		_ = stderr.Close()
		cleanupMCPOnce()
		return nil, fmt.Errorf("启动外部 Agent 失败: %w", err)
	}
	r.sessions[sessionID] = cancel
	adapter := newExternalAdapter(r.options.Kind)
	events := make(chan Event, 16)
	go func() {
		defer close(events)
		defer cancel()
		defer func() { r.mu.Lock(); delete(r.sessions, sessionID); r.mu.Unlock() }()
		diagnostics := make(chan string, 1)
		go func() {
			data, _ := io.ReadAll(io.LimitReader(stderr, 16*1024))
			_, _ = io.Copy(io.Discard, stderr)
			diagnostics <- strings.TrimSpace(string(data))
		}()
		emit := func(event Event) bool {
			select {
			case events <- event:
				return true
			case <-processCtx.Done():
				return false
			}
		}
		finalSeen, streamErr := readExternalEvents(stdout, adapter, emit)
		if streamErr != nil {
			cancel()
		}
		waitErr := cmd.Wait()
		detail := <-diagnostics
		cleanupMCPOnce()
		emitFinal := func(event Event) {
			select {
			case events <- event:
			case <-processCtx.Done():
			}
		}
		if ctx.Err() != nil {
			return
		}
		if streamErr != nil {
			emitFinal(Event{Kind: EventError, Error: streamErr.Error()})
			return
		}
		if waitErr != nil {
			message := fmt.Sprintf("外部 Agent 退出失败: %v", waitErr)
			if truncated := externalDiagnostic(detail); truncated != "" {
				message += ": " + truncated
			}
			emitFinal(Event{Kind: EventError, Error: message})
			return
		}
		if !finalSeen {
			// 一些 CLI 在退出码为 0 时并不给出明确的收尾事件。此时以适配器
			// 记录的最后一段完整文本补齐回答，避免整轮结果被丢弃。
			if text := strings.TrimSpace(adapter.FinalText()); text != "" {
				emitFinal(Event{Kind: EventMessageFinal, Text: text})
			} else {
				emitFinal(Event{Kind: EventError, Error: "外部 Agent 未返回任何回答"})
				return
			}
		}
		emit(Event{Kind: EventStop, StopReason: "completed"})
	}()
	return events, nil
}

func (r *externalRuntime) RespondPermission(_ context.Context, _ string, _ string) error {
	return errors.New("外部 Agent 后端不支持权限升级；请在 Agent 设置中调整权限模式")
}

func (r *externalRuntime) Cancel(_ context.Context, sessionID string) error {
	r.mu.Lock()
	cancel := r.sessions[sessionID]
	r.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	return nil
}

func (r *externalRuntime) Close() error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.closed = true
	for _, cancel := range r.sessions {
		cancel()
	}
	return nil
}

// externalCommand 组装「可执行文件 + 已存参数前缀」（不含子命令与预设 flag），
// 并校验这个目标真的能直接交给 CreateProcess。跑一轮与列模型清单共用同一套校验。
func externalCommand(executable string, args []string) ([]string, error) {
	executable = strings.TrimSpace(executable)
	if executable == "" {
		return nil, errors.New("外部 Agent 未配置可执行文件；请在 Agent 设置中检测并选择")
	}
	if !filepath.IsAbs(executable) {
		return nil, errors.New("外部 Agent 可执行文件必须是绝对路径")
	}
	switch strings.ToLower(filepath.Ext(executable)) {
	case ".cmd", ".bat", ".ps1", ".psm1", ".vbs":
		return nil, fmt.Errorf("外部 Agent 需要真实可执行目标，不能直接启动 %s 包装脚本；请重新检测", filepath.Ext(executable))
	}
	return append([]string{executable}, args...), nil
}

// externalArgv 组装完整 argv（含 argv[0]）。返回的每一段都是单值，绝不用
// Claude Code 里 --allowedTools 那种可变参数 flag——它会把后续 prompt 一起吃掉。
func externalArgv(options ExternalOptions) ([]string, error) {
	argv, err := externalCommand(options.Executable, options.ExecutableArgs)
	if err != nil {
		return nil, err
	}
	images, err := validatedImageFiles(options)
	if err != nil {
		return nil, err
	}
	kind := strings.TrimSpace(options.Kind)
	model := strings.TrimSpace(options.Model)
	mode := strings.TrimSpace(options.PermissionMode)
	switch kind {
	case ExternalKindClaudeCode:
		// prompt 走 stdin；不给 positional prompt（Windows argv 上限），也不给
		// --allowedTools 那种书写形式（可变参数）。claude 没有原生图片 flag，
		// 图片路径随 task 文本一起走 stdin（见 streamExternal）。
		argv = append(argv, "-p", "--output-format", "stream-json", "--verbose")
		if model != "" {
			argv = append(argv, "--model="+model)
		}
		argv = append(argv, reasoningArgs(options)...)
		argv = append(argv, "--permission-mode", claudePermissionMode(mode))
	case ExternalKindCodex:
		argv = append(argv, "exec", "--json", "--skip-git-repo-check")
		if model != "" {
			argv = append(argv, "-m", model)
		}
		argv = append(argv, reasoningArgs(options)...)
		argv = append(argv, codexSandboxArgs(mode)...)
		// 每张图一个单值 `-i <path>`（实测 `codex exec --help`：`-i, --image <FILE>`）。
		// 绝不能写成 `--image <a> <b>`：可变参数会继续吃后面的参数。
		argv = append(argv, imageFlagArgs("-i", images)...)
		// 结尾的 "-" 是 stdin sentinel，只在纯文本轮次追加——绝不能无条件加回。
		// codex 的 `-i` 是 clap append 的 `Vec<PathBuf>`（可变参数），实测
		// `codex exec -i <file> -` 会把结尾的 "-" 当成一张真实的图片路径：codex 先
		// 报一次 "placeholder, not a real path (os error 2)" 的假图片错误，再照常从
		// stdin 读 prompt。于是每一轮带图对话都平白多一个坏附件。实测
		// `codex exec -i <file>`（不加 sentinel）同样会打印 "Reading prompt from
		// stdin..." 并从 stdin 读到 prompt，且没有那条假错误——所以 sentinel 在带图
		// 时既不必要又有害。带图时省略；无图时保留，既与改动前的 argv 逐字符一致，
		// 也继续压掉 "Reading additional input from stdin..." 横幅（该横幅走 stderr，
		// 不影响 NDJSON stdout）。
		if len(images) == 0 {
			argv = append(argv, "-")
		}
	case ExternalKindOpenCode:
		argv = append(argv, "run", "--format", "json")
		if model != "" {
			argv = append(argv, "-m", model)
		}
		argv = append(argv, reasoningArgs(options)...)
		// opencode 没有分级沙箱：--auto 会把非显式拒绝的权限请求全部自动批准，
		// 因此只挂在最宽的档位上。
		if mode == PermissionDangerFullAccess {
			argv = append(argv, "--auto")
		}
		// 实测 `opencode run --help`：`-f, --file <file>`，同样每图一个单值 flag。
		argv = append(argv, imageFlagArgs("-f", images)...)
	default:
		return nil, fmt.Errorf("未知的外部 Agent 预设: %q", kind)
	}
	return argv, nil
}

// reasoningArgs 把思考强度映射成各 CLI 自己的旋钮。上游可能送来任意字符串，而
// 这些参数会原样进 argv，所以只放行三档；其余（含空串）一律返回 nil，让 CLI 用它
// 自己的配置——这也是「不带思考强度的一轮 argv 一个字符都不变」的实现。
//
// 三个旋钮都是在本机实测过的：
//   - claude：`claude --help` → `--effort <low|medium|high|xhigh|max>`，取低中高三档。
//   - codex：`codex exec -c model_reasoning_effort=<level>`（配置键实测存在于
//     codex.exe 的字符串里；`-c` 就是 `--config`）。
//   - opencode：`opencode run --variant <level>`（provider-specific reasoning effort）。
func reasoningArgs(options ExternalOptions) []string {
	effort := normalizeReasoningEffort(options.ReasoningEffort)
	if effort == "" {
		return nil
	}
	switch strings.TrimSpace(options.Kind) {
	case ExternalKindClaudeCode:
		return []string{"--effort", effort}
	case ExternalKindCodex:
		return []string{"-c", "model_reasoning_effort=" + effort}
	case ExternalKindOpenCode:
		return []string{"--variant", effort}
	default:
		return nil
	}
}

// normalizeReasoningEffort 只放行三档思考强度。它会原样进 argv，所以宁可丢弃也不
// 透传：上游（HTTP 请求体 / 前端）送来的任何其它取值都按「不指定」处理。
func normalizeReasoningEffort(value string) string {
	normalized := strings.ToLower(strings.TrimSpace(value))
	switch normalized {
	case "low", "medium", "high":
		return normalized
	}
	return ""
}

// imageFlagArgs 把图片路径展开成「每图一个单值 flag」。这些 CLI 的 flag 是可变
// 参数形式，但展开成重复的单值 flag 更安全：不会在 flag 值之后继续吞掉 prompt。
func imageFlagArgs(flag string, images []string) []string {
	args := make([]string, 0, len(images)*2)
	for _, image := range images {
		args = append(args, flag, image)
	}
	return args
}

// validatedImageFiles 对图片路径做一层防御校验：必须是绝对路径，且确实落在本轮
// WorkspaceRoot 之内。CLI 的文件沙箱边界就是 cwd，把沙箱外的路径写进 argv 等于
// 给 CLI 一个它读不到的路径（或读到不该读的东西），所以宁可整轮失败。
func validatedImageFiles(options ExternalOptions) ([]string, error) {
	if len(options.ImageFiles) == 0 {
		return nil, nil
	}
	root := strings.TrimSpace(options.WorkspaceRoot)
	if root == "" {
		return nil, errors.New("外部 Agent 图片输入缺少工作目录")
	}
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return nil, fmt.Errorf("外部 Agent 图片工作目录无效: %w", err)
	}
	result := make([]string, 0, len(options.ImageFiles))
	for _, image := range options.ImageFiles {
		path := strings.TrimSpace(image)
		if path == "" {
			continue
		}
		if !filepath.IsAbs(path) {
			return nil, fmt.Errorf("外部 Agent 图片路径必须是绝对路径: %q", path)
		}
		rel, err := filepath.Rel(absRoot, filepath.Clean(path))
		if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
			return nil, fmt.Errorf("外部 Agent 图片路径不在本轮工作目录内: %q", path)
		}
		// 词法比较挡不住重解析点：路径可以字面上在 root 内、实际被符号链接 / NTFS
		// junction 引到 root 外。能解析出来就再比一次解析后的路径（把已知存在的
		// 逃逸挡在 argv 之外）；解析不出来（文件尚未落盘等）时不在这里拦——真正
		// 权威的沙箱检查在落盘侧（StageAgentImages 的 assertAgentDirInsideWorkspace），
		// 它保证写进 argv 的每个路径都是刚在 workspace 内真实写出来的。
		if resolved, resolveErr := filepath.EvalSymlinks(filepath.Clean(path)); resolveErr == nil {
			if resolvedRoot, rootErr := filepath.EvalSymlinks(absRoot); rootErr == nil {
				resolvedRel, relErr := filepath.Rel(resolvedRoot, resolved)
				if relErr != nil || resolvedRel == "." || resolvedRel == ".." ||
					strings.HasPrefix(resolvedRel, ".."+string(filepath.Separator)) || filepath.IsAbs(resolvedRel) {
					return nil, fmt.Errorf("外部 Agent 图片路径解析后不在本轮工作目录内: %q", path)
				}
			}
		}
		result = append(result, filepath.Clean(path))
	}
	return result, nil
}

// claudePermissionMode 把统一档位映射到 Claude Code 的 --permission-mode。
// plan 会拒绝一切写入，是这里唯一有意义的只读档；default 会在非交互模式下
// 首次写入就卡住，不能用作 workspace-write。
func claudePermissionMode(mode string) string {
	switch mode {
	case PermissionReadOnly:
		return "plan"
	case PermissionDangerFullAccess:
		return "bypassPermissions"
	default:
		return "acceptEdits"
	}
}

// codexSandboxArgs 把统一档位映射到 Codex 的沙箱开关。
func codexSandboxArgs(mode string) []string {
	switch mode {
	case PermissionReadOnly:
		return []string{"-s", "read-only"}
	case PermissionDangerFullAccess:
		return []string{"--dangerously-bypass-approvals-and-sandbox"}
	default:
		return []string{"-s", "workspace-write"}
	}
}

// readExternalEvents 逐行读取 CLI 的 stdout。与 DSH 不同，这里对无法解析的
// 行一律降级成诊断文本：三家 CLI 都会往 stdout 混非 JSON 横幅，任何一行都不
// 值得让整轮失败。
func readExternalEvents(reader io.Reader, adapter externalAdapter, emit func(Event) bool) (bool, error) {
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 64*1024), 16*1024*1024)
	finalSeen := false
	total := Usage{}
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		if line[0] != '{' || !json.Valid(line) {
			if !emit(Event{Kind: EventThoughtChunk, Text: string(line)}) {
				return finalSeen, context.Canceled
			}
			continue
		}
		for _, event := range adapter.Handle(line) {
			switch event.Kind {
			case EventMessageFinal:
				finalSeen = true
			case EventUsage:
				if event.Usage == nil {
					continue
				}
				total.InputTokens += event.Usage.InputTokens
				total.OutputTokens += event.Usage.OutputTokens
				total.ReasoningTokens += event.Usage.ReasoningTokens
				total.CacheReadTokens += event.Usage.CacheReadTokens
				total.Used += event.Usage.Used
				used := total
				event.Usage = &used
			case EventError:
				if !emit(event) {
					return finalSeen, context.Canceled
				}
				return finalSeen, errors.New(event.Error)
			}
			if !emit(event) {
				return finalSeen, context.Canceled
			}
		}
	}
	if err := scanner.Err(); err != nil {
		return finalSeen, fmt.Errorf("读取外部 Agent 输出失败: %w", err)
	}
	return finalSeen, nil
}

// agentEnvironment 复制当前环境并剔除 Desktop 自己注入的变量。外部 CLI Agent
// 自己的凭据（ANTHROPIC_*/OPENAI_* 等）必须原样透传——用户就是靠它们登录的，
// 覆盖掉等于把 CLI 弄坏。
//
// PWD/OLDPWD 是 POSIX shell 的残留，必须剔除后按真实工作目录重写：这三家 CLI
// 都是 Node 程序，解析相对路径时可能优先读 PWD 而不是 process.cwd()，一个过期
// 的 PWD 会让它们在配置外的目录里读写文件。实测 `go test` 就会把包目录塞进
// PWD，于是 opencode/codex 忽略了 cmd.Dir 指定的工作目录。
func agentEnvironment(workspaceRoot string) []string {
	env := make([]string, 0, len(os.Environ())+1)
	for _, entry := range os.Environ() {
		key, _, _ := strings.Cut(entry, "=")
		switch strings.ToUpper(key) {
		case "DSH_HOME", "DSH_PERMISSION_MODE", "MO_GALLERY_DSH_KEY", "NODE_OPTIONS", "NODE_PATH", "PWD", "OLDPWD":
			continue
		}
		env = append(env, entry)
	}
	if workspaceRoot != "" {
		env = append(env, "PWD="+workspaceRoot)
	}
	return env
}

const externalDiagnosticLimit = 4096

// secretEnvNamePattern 匹配可能持有凭据的环境变量名。外部 CLI 会把用户自己的
// key 原样写进 stderr，而这段文本会被持久化到消息元数据里，所以先抹掉。
var secretEnvNamePattern = regexp.MustCompile(`(?i)KEY|TOKEN|SECRET|PASSWORD`)

// externalDiagnostic 截断 stderr 诊断并抹掉其中的环境变量凭据。
func externalDiagnostic(detail string) string {
	detail = strings.TrimSpace(detail)
	if detail == "" {
		return ""
	}
	for _, entry := range os.Environ() {
		name, value, found := strings.Cut(entry, "=")
		if !found || len(value) < 8 || !secretEnvNamePattern.MatchString(name) {
			continue
		}
		detail = strings.ReplaceAll(detail, value, "[redacted]")
	}
	if len(detail) > externalDiagnosticLimit {
		detail = detail[:externalDiagnosticLimit] + "…"
	}
	return detail
}

// rawJSONValue 把内联的 JSON 片段还原成 any，失败时返回原始字符串，避免因为
// 一个工具参数不合法就丢掉整个工具调用。
func rawJSONValue(raw json.RawMessage) any {
	if len(raw) == 0 {
		return nil
	}
	var value any
	if err := json.Unmarshal(raw, &value); err != nil {
		return string(raw)
	}
	return value
}
