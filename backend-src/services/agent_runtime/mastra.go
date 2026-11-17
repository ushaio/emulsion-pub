package agent_runtime

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Mastra sidecar 的目录与协议常量，见 design.md 第 2、3 节。它们是 Go 侧与
// runtime/mastra 之间的硬契约：入口文件名、依赖树标记、stdin 协议版本。
const (
	// MastraRuntimeEntryFile 是 sidecar 入口文件名，位于运行时根目录下。
	MastraRuntimeEntryFile = "main.mjs"
	// MastraRuntimeModulesDir 是运行时根目录里必须存在的依赖树目录。开发态由
	// runtime/mastra 的 `pnpm install` 装出来，发行态由打包脚本 stage 出来：
	// 没有它就等于没装，只在 main.mjs 存在时启动会在 import 阶段才炸。
	MastraRuntimeModulesDir = "node_modules"
	// MastraRunRequestVersion 是 stdin 协议的版本号。
	MastraRunRequestVersion = 1
	// DefaultMastraMaxSteps 是 profile 未配置步数上限时的缺省值。
	DefaultMastraMaxSteps = 12
)

// mastraStderrLimit 是保留的 stderr 字节上限。sidecar 的日志全走 stderr，超出部分
// 只读不存，避免一个刷屏的依赖把内存吃光。
const mastraStderrLimit = 64 * 1024

// MastraOptions configures one Mastra sidecar turn.
//
// 每轮一个子进程，无常驻状态：取消 = 杀进程树（与 DSH / 外部 CLI 一致）。会话历史
// 由调用方拼进 task 文本，sidecar 自己不留上下文。
type MastraOptions struct {
	// Root 是 sidecar 根目录（必须含 main.mjs 与 node_modules），由
	// ResolveMastraRuntimeRoot 解析：开发态是仓库里的 runtime/mastra，发行态是
	// <exe 目录>/resources/mastra。
	Root string
	// NodePath 是随包的受校验 Node 可执行文件（与 DSH 共用一份）。
	NodePath string
	// BaseURL 是桌面本地模型代理，形如 http://127.0.0.1:<port>/v1。sidecar 只拿到
	// 地址，密钥由代理侧注入，因此它永远不持有凭据。
	BaseURL string
	// Model 是 provider:model 引用，原样交给代理解析。
	Model string
	// Instructions 是 Agent 身份提示（profile 的 system prompt），可为空。
	Instructions string
	// MaxSteps 是单轮步数上限；<=0 时用 DefaultMastraMaxSteps。
	MaxSteps int
	// Temperature 是本轮采样温度；0 表示不指定（与 config 的 omitempty 同义）。
	Temperature float64
	// ReasoningEffort 是 low/medium/high；其它取值（含空串）按不指定处理。
	ReasoningEffort string
	// Images 是本轮附图（已读成字节并由 NewMastraImage 编码）。空表示纯文本轮次。
	// 「能不能带图」不在这里判断：那由本轮实际使用的模型是否标记视觉能力决定，见
	// services.AgentRuntimeService.streamMastra。
	Images []MastraImage
	// MCPServers 是本场景要交给 sidecar 的 MCP 服务（见
	// AgentRuntimeService.externalMCPServers），原样写进 RunRequest。
	MCPServers []ExternalMCPServer
	// Workspace 是本轮子进程的工作目录（cwd），也是 sidecar 里 Agent 的 cwd。
	Workspace string
}

// MastraImage 是本轮附图在 RunRequest 里的一项（design.md §2 的 images）。
//
// Data 是原始字节的 base64（StdEncoding），**不带** `data:` 前缀：sidecar 自己拼
// data URL 交给模型。编码方式属于硬契约，因此统一由 NewMastraImage 生成，调用方不
// 直接拼字符串。
type MastraImage struct {
	MediaType string `json:"mediaType"`
	Data      string `json:"data"`
}

// NewMastraImage 把已读出的图片字节编码成协议里的 image part。
func NewMastraImage(mediaType string, data []byte) MastraImage {
	return MastraImage{
		MediaType: strings.ToLower(strings.TrimSpace(mediaType)),
		Data:      base64.StdEncoding.EncodeToString(data),
	}
}

// mastraRunRequest 是写进 sidecar stdin 的唯一一行 JSON（design.md §2）。
//
// 字段名是协议的一部分，不能跟着 Go 命名习惯走；mcpServers 里的数组/对象一律按
// 非空值序列化（空切片 → []、空 map → {}），避免 sidecar 校验时遇到 null。
type mastraRunRequest struct {
	Version         int               `json:"version"`
	BaseURL         string            `json:"baseURL"`
	Model           string            `json:"model"`
	Instructions    string            `json:"instructions,omitempty"`
	Task            string            `json:"task"`
	MaxSteps        int               `json:"maxSteps"`
	Temperature     float64           `json:"temperature,omitempty"`
	ReasoningEffort string            `json:"reasoningEffort,omitempty"`
	Images          []MastraImage     `json:"images,omitempty"`
	MCPServers      []mastraMCPServer `json:"mcpServers"`
}

// mastraMCPServer 是 ExternalMCPServer 在协议里的形状。Tools 是白名单，sidecar
// 只把列出的工具交给模型（各自的 server 前缀由 sidecar 去掉）。
type mastraMCPServer struct {
	Name    string            `json:"name"`
	Command string            `json:"command"`
	Args    []string          `json:"args"`
	Env     map[string]string `json:"env"`
	Tools   []string          `json:"tools"`
}

type mastraRuntime struct {
	options  MastraOptions
	mu       sync.Mutex
	started  bool
	closed   bool
	sessions map[string]context.CancelFunc
}

// NewMastraRuntime returns a Runtime that drives the bundled Mastra sidecar as a
// short-lived child process per turn.
func NewMastraRuntime(options MastraOptions) Runtime {
	return &mastraRuntime{options: options, sessions: make(map[string]context.CancelFunc)}
}

func (r *mastraRuntime) Start(_ context.Context) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return errors.New("Mastra runtime 已关闭")
	}
	if _, _, err := r.commandSpec(); err != nil {
		return err
	}
	workspace := strings.TrimSpace(r.options.Workspace)
	if workspace == "" {
		return errors.New("Mastra 工作目录未设置")
	}
	if !filepath.IsAbs(workspace) {
		return errors.New("Mastra 工作目录必须是绝对路径")
	}
	if strings.TrimSpace(r.options.BaseURL) == "" {
		return errors.New("Mastra 缺少本地模型代理地址")
	}
	if strings.TrimSpace(r.options.Model) == "" {
		return errors.New("Mastra Agent 未配置主模型")
	}
	r.started = true
	return nil
}

func (r *mastraRuntime) NewSession(_ context.Context, _ SessionOptions) (string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.started || r.closed {
		return "", errors.New("Mastra runtime 未启动")
	}
	return randomID("mastra")
}

// Prompt runs one turn: spawn `<node> <root>/main.mjs`, write the RunRequest as a
// single stdin line, then forward every stdout NDJSON line as one Event.
//
// 结算规则：stdout 上出现 stop 或 error 才算 sidecar 自己收了尾；进程退出码非 0，
// 或者退出码为 0 却什么收尾事件都没发，都由这里补一个 error 事件——静默的成功比
// 明确的失败更糟，界面会把半截回答当成完整回答。
func (r *mastraRuntime) Prompt(ctx context.Context, sessionID, text string) (<-chan Event, error) {
	if sessionID == "" || strings.TrimSpace(text) == "" {
		return nil, errors.New("Mastra session/task 不能为空")
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.started || r.closed {
		return nil, errors.New("Mastra runtime 未启动")
	}
	if _, exists := r.sessions[sessionID]; exists {
		return nil, errors.New("Mastra session 正在运行")
	}
	command, entry, err := r.commandSpec()
	if err != nil {
		return nil, err
	}
	payload, err := json.Marshal(r.runRequest(text))
	if err != nil {
		return nil, fmt.Errorf("生成 Mastra RunRequest 失败: %w", err)
	}
	payload = append(payload, '\n')
	if ctx == nil {
		ctx = context.Background()
	}
	workspace := strings.TrimSpace(r.options.Workspace)
	processCtx, cancel := context.WithCancel(ctx)
	cmd := exec.CommandContext(processCtx, command, entry)
	// cwd 就是本轮工作目录：sidecar 里的 Agent 以它为相对路径基准，MCP 子进程由
	// 它继承，与 DSH / 外部 CLI 的约定一致。
	cmd.Dir, cmd.Env = workspace, agentEnvironment(workspace)
	// 写入内容一次性入队，os/exec 在拷贝完后关闭管道的写端——协议要求 sidecar
	// 「读完即关闭 stdin」，因此这里不需要常驻的 stdin writer。
	cmd.Stdin = bytes.NewReader(payload)
	cmd.WaitDelay = 2 * time.Second
	// 复用 DSH 那条进程树终止逻辑：Windows 上 sidecar 会派生 MCP 子进程，只杀
	// 父进程会留下孤儿。
	configureDSHProcess(cmd)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		cancel()
		return nil, err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		cancel()
		_ = stdout.Close()
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		cancel()
		_ = stdout.Close()
		_ = stderr.Close()
		return nil, fmt.Errorf("启动 Mastra sidecar 失败: %w", err)
	}
	r.sessions[sessionID] = cancel
	events := make(chan Event, 16)
	go func() {
		defer close(events)
		defer cancel()
		defer func() { r.mu.Lock(); delete(r.sessions, sessionID); r.mu.Unlock() }()
		diagnostics := make(chan string, 1)
		go func() {
			// 只留前 64KB 做诊断，其余读到丢弃：sidecar 可能被某个依赖刷屏，读空
			// 管道是必须的（否则子进程会阻塞在 stderr 上），记住全部则没有必要。
			data, _ := io.ReadAll(io.LimitReader(stderr, mastraStderrLimit))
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
		settled, streamErr := readMastraEvents(stdout, emit)
		if streamErr != nil {
			cancel()
		}
		waitErr := cmd.Wait()
		detail := <-diagnostics
		emitFinal := func(event Event) {
			select {
			case events <- event:
			case <-processCtx.Done():
			}
		}
		if ctx.Err() != nil {
			// 客户端取消 / 应用退出：调用方自己知道这一轮被中断了，不再补事件。
			return
		}
		if streamErr != nil {
			emitFinal(Event{Kind: EventError, Error: streamErr.Error()})
			return
		}
		if waitErr != nil {
			message := fmt.Sprintf("Mastra sidecar 退出失败: %v", waitErr)
			if truncated := externalDiagnostic(detail); truncated != "" {
				message += ": " + truncated
			}
			emitFinal(Event{Kind: EventError, Error: message})
			return
		}
		if !settled {
			message := "Mastra sidecar 未给出结束事件（stop/error），这一轮不算完成"
			if truncated := externalDiagnostic(detail); truncated != "" {
				message += ": " + truncated
			}
			emitFinal(Event{Kind: EventError, Error: message})
		}
	}()
	return events, nil
}

// RespondPermission 恒返回错误：MVP 没有审批通道。需要用户确认的动作属于 Desktop
// MCP 工具自己（渲染层弹确认），不走 agent runtime 的权限升级。
func (r *mastraRuntime) RespondPermission(_ context.Context, _ string, _ string) error {
	return errors.New("Mastra backend 不支持权限升级")
}

func (r *mastraRuntime) Cancel(_ context.Context, sessionID string) error {
	r.mu.Lock()
	cancel := r.sessions[sessionID]
	r.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	return nil
}

func (r *mastraRuntime) Close() error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.closed = true
	for _, cancel := range r.sessions {
		cancel()
	}
	return nil
}

// commandSpec 解析启动目标：绝对路径的 Node 可执行文件 + 绝对路径的 main.mjs。
// 两者都必须存在：缺运行时（没打包 / 开发态没 pnpm install）时给出明确的中文错误，
// 而不是让用户在子进程的 MODULE_NOT_FOUND 里猜。
func (r *mastraRuntime) commandSpec() (string, string, error) {
	root := strings.TrimSpace(r.options.Root)
	if root == "" {
		return "", "", errors.New("Mastra 运行时未安装；请重新安装桌面端（开发态先在 runtime/mastra 执行 pnpm install）")
	}
	node := strings.TrimSpace(r.options.NodePath)
	if node == "" {
		return "", "", errors.New("Mastra 运行时缺少 Node 可执行文件；请重新安装桌面端或在设置中安装 Node 运行时")
	}
	if err := validateRegularFile(node, "Mastra Node runtime"); err != nil {
		return "", "", err
	}
	entry, err := filepath.Abs(filepath.Join(root, MastraRuntimeEntryFile))
	if err != nil {
		return "", "", err
	}
	if err := validateRegularFile(entry, "Mastra sidecar 入口"); err != nil {
		return "", "", fmt.Errorf("Mastra 运行时未安装: %v", err)
	}
	return node, entry, nil
}

// runRequest 把选项拍平成 stdin 协议里的那一行。空白的 MCP server 条目丢弃：名称
// 或命令缺一项就无法启动，交给 sidecar 只会得到更难读的报错。
func (r *mastraRuntime) runRequest(task string) mastraRunRequest {
	maxSteps := r.options.MaxSteps
	if maxSteps <= 0 {
		maxSteps = DefaultMastraMaxSteps
	}
	servers := make([]mastraMCPServer, 0, len(r.options.MCPServers))
	for _, server := range r.options.MCPServers {
		name := strings.TrimSpace(server.Name)
		command := strings.TrimSpace(server.Command)
		if name == "" || command == "" {
			continue
		}
		args := make([]string, 0, len(server.Args))
		args = append(args, server.Args...)
		env := make(map[string]string, len(server.Env))
		for key, value := range server.Env {
			env[key] = value
		}
		tools := make([]string, 0, len(server.Tools))
		tools = append(tools, server.Tools...)
		servers = append(servers, mastraMCPServer{Name: name, Command: command, Args: args, Env: env, Tools: tools})
	}
	// images 只搬运：能不能带图由调用方（模型能力）裁决，这里不再二次判断。空切片
	// 走 omitempty，不带图的 RunRequest 逐字不变。
	images := make([]MastraImage, 0, len(r.options.Images))
	for _, image := range r.options.Images {
		if strings.TrimSpace(image.Data) == "" {
			continue
		}
		images = append(images, image)
	}
	return mastraRunRequest{
		Version:         MastraRunRequestVersion,
		BaseURL:         strings.TrimRight(strings.TrimSpace(r.options.BaseURL), "/"),
		Model:           strings.TrimSpace(r.options.Model),
		Instructions:    strings.TrimSpace(r.options.Instructions),
		Task:            task,
		MaxSteps:        maxSteps,
		Temperature:     r.options.Temperature,
		ReasoningEffort: normalizeReasoningEffort(r.options.ReasoningEffort),
		Images:          images,
		MCPServers:      servers,
	}
}

// readMastraEvents 逐行解析 sidecar 的 NDJSON 输出。settled 表示这一轮已经收到了
// 明确的收尾事件（stop 或 error）；false 说明 sidecar 中途掉了，调用方据此补一个
// error 事件，绝不把半截回答当成功。
//
// 单行上限 16MB，与前端的行解析一致：MCP 工具的结果可以很大（整页文本），但再大
// 就是 bug 而不是数据。
func readMastraEvents(reader io.Reader, emit func(Event) bool) (bool, error) {
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 64*1024), 16*1024*1024)
	settled := false
	total := Usage{}
	for scanner.Scan() {
		line := scanner.Bytes()
		if len(bytes.TrimSpace(line)) == 0 {
			continue
		}
		event, ok, err := decodeMastraEvent(line)
		if err != nil {
			return settled, err
		}
		if !ok {
			continue
		}
		if event.Kind == EventUsage && event.Usage != nil {
			total.InputTokens += event.Usage.InputTokens
			total.OutputTokens += event.Usage.OutputTokens
			total.ReasoningTokens += event.Usage.ReasoningTokens
			total.CacheReadTokens += event.Usage.CacheReadTokens
			total.Used += event.Usage.Used
			if total.Used == 0 {
				total.Used = total.InputTokens + total.OutputTokens
			}
			used := total
			event.Usage = &used
		}
		if event.Kind == EventStop || event.Kind == EventError {
			settled = true
		}
		if !emit(event) {
			return settled, context.Canceled
		}
	}
	if err := scanner.Err(); err != nil {
		return settled, fmt.Errorf("读取 Mastra sidecar 输出失败: %w", err)
	}
	return settled, nil
}

// decodeMastraEvent 把一行 stdout 还原成 Event。sidecar 直接发 Event 同构 JSON
// （字段名用其 json tag），因此这里只做形状校验与少量兜底：
//
//   - 非法 JSON 是错误（sidecar 是我们自己的，混进非 JSON 说明协议坏了）；
//   - 未知 kind 忽略（允许 sidecar 先于宿主升级）；
//   - workspace / permission_request 这两类 sidecar 不该发，忽略。
func decodeMastraEvent(raw []byte) (Event, bool, error) {
	var event Event
	if err := json.Unmarshal(raw, &event); err != nil {
		return Event{}, false, fmt.Errorf("Mastra sidecar 输出不是有效 JSON: %w", err)
	}
	switch event.Kind {
	case EventMessageChunk, EventThoughtChunk:
		if event.Text == "" {
			return Event{}, false, nil
		}
		return event, true, nil
	case EventMessageFinal, EventToolCall, EventToolCallUpdate, EventStop:
		return event, true, nil
	case EventUsage:
		if event.Usage == nil {
			return Event{}, false, nil
		}
		return event, true, nil
	case EventError:
		if strings.TrimSpace(event.Error) == "" {
			event.Error = "Mastra sidecar 返回未知错误"
		}
		return event, true, nil
	default:
		return Event{}, false, nil
	}
}
