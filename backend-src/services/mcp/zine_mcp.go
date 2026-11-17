package mcp

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// Zine MCP：把 zine 场景的能力交给外部 CLI Agent（Claude Code / Codex / opencode）。
//
// 设计要点：
//   - 工具只暴露「读当前跨页快照」「读操作词汇表」「提交操作批次」三件事，不含任何
//     固定工作流：怎么改、改几次、先看什么，全部由 Agent 自己决定。
//   - 真正的写入走宿主既有管线（authorization 校验 → 模拟 → 提交为可撤销的改动集），
//     所以外部 Agent 拿不到绕过校验的写权限。
//   - 协议只在 stdio 这一侧实现（MCP 要求客户端能 spawn 一个进程）；进程内那一跳是
//     一条极简的 JSON 回环请求，避免把 MCP 协议实现两遍。
const (
	// ZineMCPReadSpread 读取当前跨页的完整快照与素材索引。
	ZineMCPReadSpread = "zine_read_spread"
	// ZineMCPOperationsGuide 返回受支持的 zine 操作词汇表（模型据此写操作）。
	ZineMCPOperationsGuide = "zine_operations_guide"
	// ZineMCPSubmitOperations 提交一个操作批次，由宿主校验并落成改动集。
	ZineMCPSubmitOperations = "zine_submit_operations"

	// ZineMCPServerName 是暴露给各 CLI 的 server 名（Claude Code 会拼成
	// mcp__zine__<tool>）。
	ZineMCPServerName = "zine"
	// ZineMCPProtocolVersion 是 stdio 侧回给客户端的协议版本。
	ZineMCPProtocolVersion = "2025-06-18"
)

// zineMCPInstructions 会随 initialize 一起交给外部 Agent：说明它现在处在什么
// 场景、可以调用哪些工具。它是「场景说明」而不是「工作流」——不规定步骤顺序。
const zineMCPInstructions = `This desktop capability is the Emulsion Zine editor (a photo-album layout project). It acts on the zine project currently loaded in the app; if none is loaded, the zine tools report that and you should ask the user to open a project instead of pretending to read one.

The article (desktop) and editor capabilities may be attached in the same turn. Use whichever matches what the user is actually asking about, and name the project/spread you are changing when it is not obvious.

Use the zine tools instead of guessing:
- zine_operations_guide: the exact operation vocabulary the host accepts.
- zine_read_spread: the current spread plus its stable revision and asset index.
- zine_submit_operations: submit one operation batch against that revision. The host validates target identity, authorization and the operation schema, simulates the batch, and commits it as an undoable change set. Deletions are refused unless the user authorized them.

Read before you write, and submit only operations you can justify from the snapshot. Anything you cannot express with the operation vocabulary must be reported to the user instead of being approximated.`

// MCPTool is one tool advertised to the external agent. 工具类型与场景无关：zine 与
// desktop 各有一份目录（ZineMCPTools / DesktopMCPTools），但共用这一个结构。
type MCPTool struct {
	Name        string
	Description string
	InputSchema json.RawMessage
}

// ZineMCPTool 是 MCPTool 在 zine 场景沿用的名字（别名：既有调用点与测试不受影响）。
type ZineMCPTool = MCPTool

// ZineMCPTools returns the tool catalog. Order is stable: tools/list output is
// part of what the model sees, so it must not shuffle between turns.
func ZineMCPTools() []MCPTool {
	return []MCPTool{
		{
			Name: ZineMCPReadSpread,
			Description: "Read the Zine spread the user currently has open: its revision, pages, text/image slots, geometry and the asset index available for assignment. " +
				"Pass the returned revision back to zine_submit_operations; a batch built on a stale revision is rejected instead of being applied to different content.",
			InputSchema: json.RawMessage(`{"type":"object","properties":{},"additionalProperties":false}`),
		},
		{
			Name: ZineMCPOperationsGuide,
			Description: "Return the operation vocabulary the Zine editor accepts (operation types, required fields, units and limits). " +
				"Read this before writing operations; unknown or malformed operations are rejected by the host.",
			InputSchema: json.RawMessage(`{"type":"object","properties":{},"additionalProperties":false}`),
		},
		{
			Name: ZineMCPSubmitOperations,
			Description: "Submit exactly one operation batch for the current spread. The host validates the batch against the revision from zine_read_spread, " +
				"checks authorization (deletions are refused unless the user allowed them), simulates it, and commits it as an undoable change set. " +
				"The user can undo the whole batch as one step.",
			InputSchema: json.RawMessage(`{"type":"object","properties":{` +
				`"baseRevision":{"type":"string","description":"The revision returned by zine_read_spread."},` +
				`"summary":{"type":"array","items":{"type":"string"},"description":"One short line per user-visible change; shown to the user in the change-set card."},` +
				`"operations":{"type":"array","items":{"type":"object","additionalProperties":true},"description":"Zine operations as described by zine_operations_guide."}` +
				`},"required":["baseRevision","summary","operations"],"additionalProperties":false}`),
		},
	}
}

// ZineMCPToolNames returns the catalog's names, for CLI allow-lists.
func ZineMCPToolNames() []string {
	tools := ZineMCPTools()
	names := make([]string, 0, len(tools))
	for _, tool := range tools {
		names = append(names, tool.Name)
	}
	return names
}

// IsZineMCPTool reports whether a tool name belongs to this server. The app
// bridge refuses anything else before the request reaches the editor.
func IsZineMCPTool(name string) bool {
	for _, tool := range ZineMCPTools() {
		if tool.Name == name {
			return true
		}
	}
	return false
}

// mcpScene 是一个 MCP 场景里全部「与协议无关」的可变部分。JSON-RPC 的处理与 stdio
// 传输本身不认识 zine 或文章，只认这份配置：再加一个场景只需要补一份工具目录 +
// 场景说明（见 desktop_mcp.go），不必复制整台协议机。
type mcpScene struct {
	// serverName 是 initialize 回给客户端的 serverInfo.name（与 CLI 配置里的
	// server 名相互独立，后者由应用注入）。
	serverName string
	// instructions 随 initialize 一起交给外部 Agent，说明它现在处在什么场景。
	instructions string
	// tools 是该场景对外宣传的工具目录。顺序必须稳定：tools/list 的内容会被模型
	// 看到，逐轮乱序会让它以为能力变了。
	tools func() []MCPTool
	// toolCallPath 是应用回环桥上的工具调用路径；每个场景有各自的监听与 token。
	toolCallPath string
	// bridgeLabel 用在回环 HTTP 客户端的错误文案里，让 Agent 一眼看出断的是哪条桥。
	bridgeLabel string
	// unavailableMessage 在应用不可达时代替工具结果交给 Agent。
	unavailableMessage string
	// toolErrorFallback 是工具失败但没有具体原因时的兜底文案。
	toolErrorFallback string
}

// zineMCPScene 描述 zine 场景。这里的文案与常量一起构成对 Agent 可见的界面，
// 改动属于用户可感知的行为。
func zineMCPScene() mcpScene {
	return mcpScene{
		serverName:         "emulsion-zine",
		instructions:       zineMCPInstructions,
		tools:              ZineMCPTools,
		toolCallPath:       ZineMCPToolCallPath,
		bridgeLabel:        "Zine MCP",
		unavailableMessage: "zine tools are unavailable: the Emulsion desktop app is not reachable",
		toolErrorFallback:  "zine tool call failed",
	}
}

// ZineMCPToolClient runs one tool call against the running desktop app. The
// stdio server owns its implementation; the app owns the other side.
type ZineMCPToolClient interface {
	CallZineMCPTool(ctx context.Context, tool string, arguments json.RawMessage) (json.RawMessage, error)
}

// MCPToolClient 是 ZineMCPToolClient 的中性名（每个场景的回环客户端都实现它）。
type MCPToolClient = ZineMCPToolClient

// zineMCPRequest is one JSON-RPC 2.0 request (or notification) on stdio.
type zineMCPRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type zineMCPError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type zineMCPResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Result  any             `json:"result,omitempty"`
	Error   *zineMCPError   `json:"error,omitempty"`
}

const (
	zineMCPMethodNotFound = -32601
	zineMCPInvalidParams  = -32602
)

// MCPStdioServer answers MCP over stdio. Initialize, tools/list and ping are
// served locally, so a client can connect and list the scene's capabilities
// even when the desktop app is not running; only tools/call needs the app.
//
// 一台服务器只服务一个场景（s.scene）；第二个场景换一份配置即可，协议机不用动。
type MCPStdioServer struct {
	client MCPToolClient
	scene  mcpScene
}

// ZineMCPStdioServer 是 MCPStdioServer 的旧名字（zine 是它的第一个场景）。
type ZineMCPStdioServer = MCPStdioServer

func NewZineMCPStdioServer(client MCPToolClient) *MCPStdioServer {
	return &MCPStdioServer{client: client, scene: zineMCPScene()}
}

// Serve reads newline-delimited JSON-RPC from in and writes responses to out until
// in reaches EOF.
//
// 按行读而不是用 json.Decoder：解码器遇到语法错误后不会前进，同一个坏行会被无限重复
// 解码（实测会把整个会话卡死）。行协议也正好是 MCP stdio 的传输形式。
func (s *MCPStdioServer) Serve(ctx context.Context, in io.Reader, out io.Writer) error {
	reader := bufio.NewReaderSize(in, 64*1024)
	encoder := json.NewEncoder(out)
	for {
		line, err := readZineMCPMessage(reader)
		if err != nil {
			if errors.Is(err, io.EOF) {
				return nil
			}
			// 单条超限的消息只毁掉它自己：回一个错误并继续读下一条（客户端 bug 不该让
			// 整个会话作废）。真正的读错误才结束会话。
			if errors.Is(err, errZineMCPMessageTooLarge) {
				if encodeErr := encoder.Encode(zineMCPResponse{
					JSONRPC: "2.0",
					Error:   &zineMCPError{Code: zineMCPInvalidParams, Message: "JSON-RPC message exceeds the size limit"},
				}); encodeErr != nil {
					return encodeErr
				}
				continue
			}
			return err
		}
		if len(bytes.TrimSpace(line)) == 0 {
			continue
		}
		if ctx != nil && ctx.Err() != nil {
			return ctx.Err()
		}
		var request zineMCPRequest
		if err := json.Unmarshal(line, &request); err != nil {
			// 单条坏消息不该带走整个会话：回一个解析错误，继续读下一行。
			if encodeErr := encoder.Encode(zineMCPResponse{
				JSONRPC: "2.0",
				Error:   &zineMCPError{Code: zineMCPInvalidParams, Message: "invalid JSON-RPC payload"},
			}); encodeErr != nil {
				return encodeErr
			}
			continue
		}
		response, isNotification := s.Handle(ctx, request)
		if isNotification {
			continue
		}
		if err := encoder.Encode(response); err != nil {
			return err
		}
	}
}

// ZineMCPMaxMessageBytes 是单条入站 JSON-RPC 消息的上限。操作批次可以很大（应用侧对
// 工具调用正文的上限是 4 MiB），因此这里留出同样的量级；超限的消息被丢掉并回一个解析
// 错误，而不是把内存吃光。
const ZineMCPMaxMessageBytes = 8 << 20

// errZineMCPMessageTooLarge 让 Serve 能区分「这一行太大」与「读失败」：前者要回错误并
// 继续读下一条，后者才结束会话。
var errZineMCPMessageTooLarge = errors.New("JSON-RPC 消息超过大小上限")

// readZineMCPMessage 读一条以换行结束的消息。超限时丢掉这一行的剩余部分并返回
// errZineMCPMessageTooLarge，保证下一条消息仍从头开始解析。
func readZineMCPMessage(reader *bufio.Reader) ([]byte, error) {
	var message []byte
	for {
		chunk, err := reader.ReadSlice('\n')
		if len(message)+len(chunk) > ZineMCPMaxMessageBytes {
			// 只有还没读到行尾（缓冲区满）时才需要丢弃剩余部分；err == nil 说明这一行
			// 已经结束，再 drain 会把下一行吃掉。
			if errors.Is(err, bufio.ErrBufferFull) {
				if drainErr := drainZineMCPLine(reader); drainErr != nil {
					return nil, drainErr
				}
			}
			return nil, errZineMCPMessageTooLarge
		}
		message = append(message, chunk...)
		if err == nil {
			return message, nil
		}
		if !errors.Is(err, bufio.ErrBufferFull) {
			// EOF 时把已读到的最后一行交出去（有些客户端不发结尾换行）。
			if errors.Is(err, io.EOF) && len(message) > 0 {
				return message, nil
			}
			return nil, err
		}
	}
}

func drainZineMCPLine(reader *bufio.Reader) error {
	for {
		_, err := reader.ReadSlice('\n')
		if err == nil {
			return nil
		}
		if !errors.Is(err, bufio.ErrBufferFull) {
			return err
		}
	}
}

// Handle answers one request. Notifications (requests without an id) return
// isNotification so the caller stays silent, as the protocol requires.
func (s *MCPStdioServer) Handle(ctx context.Context, request zineMCPRequest) (zineMCPResponse, bool) {
	notification := len(request.ID) == 0 || string(request.ID) == "null"
	if notification {
		return zineMCPResponse{}, true
	}
	response := zineMCPResponse{JSONRPC: "2.0", ID: request.ID}
	switch request.Method {
	case "initialize":
		response.Result = map[string]any{
			"protocolVersion": ZineMCPProtocolVersion,
			"capabilities":    map[string]any{"tools": map[string]any{"listChanged": false}},
			"serverInfo": map[string]any{
				"name":    s.scene.serverName,
				"version": "1.0.0",
			},
			"instructions": s.scene.instructions,
		}
	case "ping":
		response.Result = map[string]any{}
	case "tools/list":
		catalog := s.scene.tools()
		tools := make([]map[string]any, 0, len(catalog))
		for _, tool := range catalog {
			tools = append(tools, map[string]any{
				"name":        tool.Name,
				"description": tool.Description,
				"inputSchema": tool.InputSchema,
			})
		}
		response.Result = map[string]any{"tools": tools}
	case "resources/list":
		response.Result = map[string]any{"resources": []any{}}
	case "prompts/list":
		response.Result = map[string]any{"prompts": []any{}}
	case "tools/call":
		var params struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if err := json.Unmarshal(request.Params, &params); err != nil || strings.TrimSpace(params.Name) == "" {
			response.Error = &zineMCPError{Code: zineMCPInvalidParams, Message: "tools/call requires a tool name"}
			return response, false
		}
		arguments := params.Arguments
		if len(arguments) == 0 {
			arguments = json.RawMessage(`{}`)
		}
		if s.client == nil {
			response.Result = mcpToolError(s.scene.toolErrorFallback, s.scene.unavailableMessage)
			return response, false
		}
		result, err := s.client.CallZineMCPTool(ctx, params.Name, arguments)
		if err != nil {
			response.Result = mcpToolError(s.scene.toolErrorFallback, err.Error())
			return response, false
		}
		response.Result = mcpToolResult(result)
	default:
		response.Error = &zineMCPError{Code: zineMCPMethodNotFound, Message: fmt.Sprintf("unsupported method %q", request.Method)}
	}
	return response, false
}

// mcpToolResult wraps the app's JSON answer as MCP text content. Tool
// failures are reported as isError so the agent sees them as tool output rather
// than as a transport failure it cannot recover from.
func mcpToolResult(payload json.RawMessage) map[string]any {
	text := strings.TrimSpace(string(payload))
	if text == "" {
		text = "{}"
	}
	isError := false
	var envelope struct {
		OK    *bool  `json:"ok"`
		Error string `json:"error"`
	}
	if json.Unmarshal(payload, &envelope) == nil && envelope.OK != nil && !*envelope.OK {
		isError = true
		if envelope.Error != "" {
			text = envelope.Error
		}
	}
	return map[string]any{
		"content": []map[string]any{{"type": "text", "text": text}},
		"isError": isError,
	}
}

// mcpToolError 返回一条工具级失败（isError），fallback 是场景自己的兜底文案。
func mcpToolError(fallback, message string) map[string]any {
	if strings.TrimSpace(message) == "" {
		message = fallback
	}
	return map[string]any{
		"content": []map[string]any{{"type": "text", "text": message}},
		"isError": true,
	}
}

// ─── 进程内那一跳：stdio 桥 → 运行中的应用 ───

// MCPHTTPClient posts one tool call to the running app's loopback bridge.
// 传输本身与场景无关：路径与错误文案来自构造时的 mcpScene。
type MCPHTTPClient struct {
	baseURL string
	token   string
	path    string
	label   string
	client  *http.Client
}

// ZineMCPHTTPClient 是 MCPHTTPClient 的旧名字（zine 是第一个场景）。
type ZineMCPHTTPClient = MCPHTTPClient

// newMCPHTTPClient 是回环客户端的唯一构造点。
func newMCPHTTPClient(baseURL, token string, scene mcpScene) *MCPHTTPClient {
	return &MCPHTTPClient{
		baseURL: strings.TrimRight(baseURL, "/"),
		token:   token,
		path:    scene.toolCallPath,
		label:   scene.bridgeLabel,
		client:  &http.Client{Timeout: ZineMCPCallTimeout},
	}
}

func NewZineMCPHTTPClient(baseURL, token string) *MCPHTTPClient {
	return newMCPHTTPClient(baseURL, token, zineMCPScene())
}

// ZineMCPCallTimeout 单次工具调用的等待上限。超过就当作失败返回给 Agent，避免
// CLI 一直挂在一个没人回答的请求上。
const ZineMCPCallTimeout = 120 * time.Second

// ZineMCPMaxResponseBytes 限制回给 Agent 的正文大小：快照可能很大。
const ZineMCPMaxResponseBytes = 4 << 20

func (c *MCPHTTPClient) CallZineMCPTool(ctx context.Context, tool string, arguments json.RawMessage) (json.RawMessage, error) {
	if c.baseURL == "" {
		return nil, fmt.Errorf("%s bridge 未启动：应用可能未运行", c.label)
	}
	body, err := json.Marshal(struct {
		Tool      string          `json:"tool"`
		Arguments json.RawMessage `json:"arguments"`
	}{Tool: tool, Arguments: arguments})
	if err != nil {
		return nil, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+c.path, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Authorization", "Bearer "+c.token)
	response, err := c.client.Do(request)
	if err != nil {
		return nil, fmt.Errorf("%s bridge 不可达：%w", c.label, err)
	}
	defer func() { _ = response.Body.Close() }()
	payload, err := io.ReadAll(io.LimitReader(response.Body, ZineMCPMaxResponseBytes))
	if err != nil {
		return nil, err
	}
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%s bridge 返回 %d：%s", c.label, response.StatusCode, strings.TrimSpace(string(payload)))
	}
	if !json.Valid(payload) {
		return nil, fmt.Errorf("%s bridge 返回了非 JSON 响应", c.label)
	}
	return payload, nil
}

// ZineMCPToolCallPath 是应用回环桥上的工具调用入口。
const ZineMCPToolCallPath = "/tools/call"
