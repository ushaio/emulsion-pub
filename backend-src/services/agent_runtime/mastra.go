package agent_runtime

// Mastra 后端的 Go 侧只做两件事：把一轮请求发给常驻的本地服务，以及把 SSE 事件流
// 还原成 Event。Agent 循环、工具调用、MCP 生命周期都在 Node 侧（runtime/mastra），
// 这里刻意不保留任何编排逻辑——否则「一个 Agent 套两个循环」的老问题会原样搬过来。
import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// Mastra 运行时的目录与协议常量。它们是 Go 侧与 runtime/mastra 之间的硬契约：
// 入口文件、依赖树标记、协议版本。
const (
	// MastraRuntimeEntryFile 是服务入口，位于运行时根目录下（tsc 产物）。
	MastraRuntimeEntryFile = "dist/index.js"
	// MastraRuntimeModulesDir 是运行时根目录里必须存在的依赖树目录。开发态由
	// runtime/mastra 的 `pnpm install` 装出来，发行态由打包脚本 stage 出来：
	// 没有它就等于没装，只在入口文件存在时启动会在 import 阶段才炸。
	MastraRuntimeModulesDir = "node_modules"
	// MastraRunRequestVersion 是 RunRequest 的版本号。
	MastraRunRequestVersion = 1
	// DefaultMastraMaxSteps 是 profile 未配置步数上限时的缺省值。
	DefaultMastraMaxSteps = 12
	// mastraMaxResponseBytes 是单条 SSE 事件的上限：MCP 工具结果可以很大（整页文本），
	// 但再大就是 bug 而不是数据。
	mastraMaxResponseBytes = 16 * 1024 * 1024
)

// MastraEndpoint 是常驻服务的连接信息，由 services/agent 的 supervisor 提供。
// 每次应用启动都会重新生成 token，因此它只在进程生命周期内有效。
type MastraEndpoint struct {
	BaseURL string // 形如 http://127.0.0.1:<port>，不带路径
	Token   string
}

// MastraOptions configures one turn. 会话历史由调用方拼进 task，服务自己不留上下文。
type MastraOptions struct {
	// BaseURL 是桌面本地模型代理，形如 http://127.0.0.1:<port>/v1。服务只拿到地址，
	// 密钥由代理侧注入，因此它永远不持有凭据。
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
	// 「能不能带图」不在这里判断：那由本轮实际使用的模型是否标记视觉能力决定。
	Images []MastraImage
	// MCPServers 是本场景要交给服务的 MCP 服务，原样写进 RunRequest。
	MCPServers    []ExternalMCPServer
	RequiredTools []string
	// Workspace 是本轮的工作目录（绝对路径）。常驻进程的 cwd 固定，工作目录只能
	// 跟着每一轮走；需要 cwd 的工具从 RunRequest 里取它。
	Workspace string
}

// MastraImage 是本轮附图在 RunRequest 里的一项。
//
// Data 是原始字节的 base64（StdEncoding），**不带** `data:` 前缀：服务自己拼 data URL
// 交给模型。编码方式属于硬契约，因此统一由 NewMastraImage 生成。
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

// mastraRunRequest 是 POST /run 的请求体。
//
// 字段名是协议的一部分，不能跟着 Go 命名习惯走；mcpServers 里的数组/对象一律按
// 非空值序列化（空切片 → []、空 map → {}），避免服务端校验时遇到 null。
type mastraRunRequest struct {
	Version         int               `json:"version"`
	BaseURL         string            `json:"baseURL"`
	Model           string            `json:"model"`
	Instructions    string            `json:"instructions,omitempty"`
	Task            string            `json:"task"`
	Workspace       string            `json:"workspace,omitempty"`
	MaxSteps        int               `json:"maxSteps"`
	Temperature     float64           `json:"temperature,omitempty"`
	ReasoningEffort string            `json:"reasoningEffort,omitempty"`
	Images          []MastraImage     `json:"images,omitempty"`
	MCPServers      []mastraMCPServer `json:"mcpServers"`
	RequiredTools   []string          `json:"requiredTools"`
}

// mastraMCPServer 是 ExternalMCPServer 在协议里的形状。Tools 是白名单，服务只把
// 列出的工具交给模型（各自的 server 前缀由服务去掉）。
type mastraMCPServer struct {
	Name    string            `json:"name"`
	Command string            `json:"command"`
	Args    []string          `json:"args"`
	Env     map[string]string `json:"env"`
	Tools   []string          `json:"tools"`
}

// mastraSession 是一轮在跑的请求：runID 用来发取消，cancel 用来收拾本地读取。
type mastraSession struct {
	runID  string
	cancel context.CancelFunc
}

type mastraRuntime struct {
	endpoint MastraEndpoint
	options  MastraOptions
	client   *http.Client

	mu       sync.Mutex
	started  bool
	closed   bool
	sessions map[string]*mastraSession
}

// NewMastraRuntime returns a Runtime that talks to the shared local Mastra service.
// 服务进程由 services/agent 的 supervisor 拉起并复用，这里的 Close 只结束本实例的
// 在跑轮次，不会杀掉服务。
func NewMastraRuntime(endpoint MastraEndpoint, options MastraOptions) Runtime {
	return &mastraRuntime{
		endpoint: endpoint,
		options:  options,
		// 不设整体超时：模型首 token 可能很慢，取消靠 ctx 与 /cancel。响应头超时只
		// 防「连上了但永远不回」，30 秒足够覆盖本地服务启动后的正常响应。
		client: &http.Client{
			Transport: &http.Transport{ResponseHeaderTimeout: 30 * time.Second},
		},
		sessions: make(map[string]*mastraSession),
	}
}

func (r *mastraRuntime) Start(_ context.Context) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return errors.New("Mastra runtime 已关闭")
	}
	if err := validateMastraEndpoint(r.endpoint); err != nil {
		return err
	}
	if strings.TrimSpace(r.options.BaseURL) == "" {
		return errors.New("Mastra 缺少本地模型代理地址")
	}
	if !strings.HasPrefix(strings.TrimSpace(r.options.BaseURL), "http://127.0.0.1:") {
		return errors.New("Mastra 模型地址必须指向本机回环代理")
	}
	if strings.TrimSpace(r.options.Model) == "" {
		return errors.New("Mastra Agent 未配置主模型")
	}
	workspace := strings.TrimSpace(r.options.Workspace)
	if workspace != "" && !filepathIsAbs(workspace) {
		return errors.New("Mastra 工作目录必须是绝对路径")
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

// Prompt runs one turn: POST /run, then forward every SSE Event until the stream
// settles.
//
// 结算规则：流里出现 stop 或 error 才算服务自己收了尾；连接断了却什么都没收尾，
// 由这里补一个 error 事件——静默的成功比明确的失败更糟。
func (r *mastraRuntime) Prompt(ctx context.Context, sessionID, text string) (<-chan Event, error) {
	if sessionID == "" || strings.TrimSpace(text) == "" {
		return nil, errors.New("Mastra session/task 不能为空")
	}
	r.mu.Lock()
	if !r.started || r.closed {
		r.mu.Unlock()
		return nil, errors.New("Mastra runtime 未启动")
	}
	if _, exists := r.sessions[sessionID]; exists {
		r.mu.Unlock()
		return nil, errors.New("Mastra session 正在运行")
	}
	r.mu.Unlock()

	payload, err := json.Marshal(r.runRequest(text))
	if err != nil {
		return nil, fmt.Errorf("生成 Mastra RunRequest 失败: %w", err)
	}
	if ctx == nil {
		ctx = context.Background()
	}
	processCtx, cancel := context.WithCancel(ctx)
	request, err := http.NewRequestWithContext(processCtx, http.MethodPost, r.endpoint.BaseURL+"/run", bytes.NewReader(payload))
	if err != nil {
		cancel()
		return nil, err
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "text/event-stream")
	request.Header.Set("Authorization", "Bearer "+r.endpoint.Token)
	response, err := r.client.Do(request)
	if err != nil {
		cancel()
		return nil, fmt.Errorf("连接 Mastra 服务失败: %w", err)
	}
	if response.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(response.Body, 4096))
		_ = response.Body.Close()
		cancel()
		return nil, fmt.Errorf("Mastra 服务拒绝请求（%d）: %s", response.StatusCode, strings.TrimSpace(string(body)))
	}
	runID := strings.TrimSpace(response.Header.Get("X-Run-Id"))

	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		_ = response.Body.Close()
		cancel()
		return nil, errors.New("Mastra runtime 已关闭")
	}
	r.sessions[sessionID] = &mastraSession{runID: runID, cancel: cancel}
	r.mu.Unlock()

	events := make(chan Event, 16)
	go func() {
		defer close(events)
		defer cancel()
		defer func() {
			r.mu.Lock()
			delete(r.sessions, sessionID)
			r.mu.Unlock()
		}()
		defer func() { _ = response.Body.Close() }()

		emit := func(event Event) bool {
			select {
			case events <- event:
				return true
			case <-processCtx.Done():
				return false
			}
		}
		settled, streamErr := readMastraEvents(response.Body, emit)
		if ctx.Err() != nil {
			// 调用方取消 / 应用退出：它自己知道这一轮被中断了，不再补事件。
			return
		}
		emitFinal := func(event Event) {
			select {
			case events <- event:
			case <-processCtx.Done():
			}
		}
		if streamErr != nil {
			emitFinal(Event{Kind: EventError, Error: streamErr.Error()})
			return
		}
		if !settled {
			emitFinal(Event{Kind: EventError, Error: "Mastra 服务未给出结束事件（stop/error），这一轮不算完成"})
		}
	}()
	return events, nil
}

// RespondPermission 恒返回错误：MVP 没有审批通道。需要用户确认的动作属于 MCP 工具
// 自己（渲染层弹确认），不走 agent runtime 的权限升级。
func (r *mastraRuntime) RespondPermission(_ context.Context, _ string, _ string) error {
	return errors.New("Mastra backend 不支持权限升级")
}

func (r *mastraRuntime) Cancel(ctx context.Context, sessionID string) error {
	r.mu.Lock()
	session := r.sessions[sessionID]
	r.mu.Unlock()
	if session == nil {
		return nil
	}
	// 先告诉服务端中止这一轮：只断本地读取会让 Node 侧的 Agent 继续烧 token。
	r.cancelRun(ctx, session.runID)
	session.cancel()
	return nil
}

func (r *mastraRuntime) Close() error {
	r.mu.Lock()
	r.closed = true
	for _, session := range r.sessions {
		session.cancel()
	}
	r.mu.Unlock()
	return nil
}

// cancelRun 是一次性通知，失败不影响取消语义：本地 ctx 已经断开，服务端那一轮也会
// 因为客户端断开而 abort。
func (r *mastraRuntime) cancelRun(parent context.Context, runID string) {
	if runID == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	body := strings.NewReader(fmt.Sprintf(`{"runId":%q}`, runID))
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, r.endpoint.BaseURL+"/cancel", body)
	if err != nil {
		return
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Authorization", "Bearer "+r.endpoint.Token)
	if parent != nil && parent.Err() != nil {
		return
	}
	response, err := r.client.Do(request)
	if err != nil {
		return
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 4096))
	_ = response.Body.Close()
}

// runRequest 把选项拍平成 POST /run 的请求体。空白的 MCP server 条目丢弃：名称或
// 命令缺一项就无法启动，交给服务只会得到更难读的报错。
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
		Workspace:       strings.TrimSpace(r.options.Workspace),
		MaxSteps:        maxSteps,
		Temperature:     r.options.Temperature,
		ReasoningEffort: normalizeReasoningEffort(r.options.ReasoningEffort),
		Images:          images,
		MCPServers:      servers,
		RequiredTools:   append([]string{}, r.options.RequiredTools...),
	}
}

// validateMastraEndpoint 校验连接信息：只接受本机回环地址与长度合理的 token。
// 这不是防御「恶意输入」，而是防御「配置错位」——把服务地址指到外网等于把 Agent
// 能力交出去，而空 token 会让服务端直接拒绝启动。
func validateMastraEndpoint(endpoint MastraEndpoint) error {
	baseURL := strings.TrimSpace(endpoint.BaseURL)
	if baseURL == "" {
		return errors.New("Mastra 服务地址为空")
	}
	parsed, err := url.Parse(baseURL)
	if err != nil {
		return fmt.Errorf("Mastra 服务地址不合法: %w", err)
	}
	if parsed.Scheme != "http" || parsed.Hostname() != "127.0.0.1" {
		return errors.New("Mastra 服务地址必须是 http://127.0.0.1:<port>")
	}
	if strings.TrimSpace(endpoint.Token) == "" {
		return errors.New("Mastra 服务缺少访问令牌")
	}
	return nil
}

// readMastraEvents 逐行解析 SSE 响应。settled 表示这一轮已经收到了明确的收尾事件
// （stop 或 error）；false 说明连接中途断了，调用方据此补一个 error 事件。
//
// 只认 `data: ` 行，其余字段（event / id / retry / 注释）一律忽略：协议里没有需要用
// 它们表达的东西，runId 走的是 X-Run-Id 响应头。
func readMastraEvents(reader io.Reader, emit func(Event) bool) (bool, error) {
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 64*1024), mastraMaxResponseBytes)
	settled := false
	total := Usage{}
	for scanner.Scan() {
		line := bytes.TrimRight(scanner.Bytes(), "\r")
		if len(bytes.TrimSpace(line)) == 0 {
			continue
		}
		if !bytes.HasPrefix(line, []byte("data:")) {
			continue
		}
		payload := bytes.TrimSpace(bytes.TrimPrefix(line, []byte("data:")))
		if len(payload) == 0 {
			continue
		}
		event, ok, err := decodeMastraEvent(payload)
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
		return settled, fmt.Errorf("读取 Mastra 事件流失败: %w", err)
	}
	return settled, nil
}

// decodeMastraEvent 把一行 data 还原成 Event。服务直接发 Event 同构 JSON（字段名用
// 其 json tag），因此这里只做形状校验与少量兜底：
//
//   - 非法 JSON 是错误（服务是我们自己的，混进非 JSON 说明协议坏了）；
//   - 未知 kind 忽略（允许服务先于宿主升级）；
//   - workspace / permission_request 这两类服务不该发，忽略。
func decodeMastraEvent(raw []byte) (Event, bool, error) {
	var event Event
	if err := json.Unmarshal(raw, &event); err != nil {
		return Event{}, false, fmt.Errorf("Mastra 事件不是有效 JSON: %w", err)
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
			event.Error = "Mastra 服务返回未知错误"
		}
		return event, true, nil
	default:
		return Event{}, false, nil
	}
}

// filepathIsAbs 放在这里而不是直接 import filepath：本文件其余部分只处理 URL 与
// 事件流，单独引一个路径库会让读者以为这里有文件访问。
func filepathIsAbs(path string) bool {
	if path == "" {
		return false
	}
	if path[0] == '/' {
		return true
	}
	return len(path) >= 3 && path[1] == ':' && (path[2] == '\\' || path[2] == '/')
}
