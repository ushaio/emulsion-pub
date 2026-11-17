package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/services/mcp"
)

// Editor MCP 桥：与 zine_mcp.go / desktop_mcp.go 同构 —— 外部 CLI Agent 的 MCP 客户端
// spawn 一个 stdio 服务进程（`emulsion --editor-mcp`），那个进程只说 MCP 协议，真正的
// 工具执行在这里：回环 HTTP + capability token 一路发到前端，由前端驱动真实的 TipTap
// 编辑器。
//
// 这条桥取代了原来的 Node 包 `packages/emulsion-mcp`：那套实现要 spawn node、读
// automation.json、再把请求转回应用的自动化端点，工具名与语义都单独维护。现在三条
// 场景（zine / desktop / editor）共用同一台协议机、同一套 token 机制、同一个可执行
// 文件，少一个 Node 运行时依赖，也不再让「第三个 MCP 长得不一样」成为理解成本。
//
// 与 automation 通道的关系：两者都能驱动编辑器，但用途不同 —— automation 是开发期
// 自动化（`--automation` 开关、无授权模型、给测试脚本用），editor MCP 是产品能力
// （常开、跟随外部 Agent 运行、工具目录对外宣传）。
const (
	editorMCPDescriptorName = "editor-mcp.json"
	editorMCPMaxBodyBytes   = 4 << 20
	// editorMCPCallTimeout 与另两条桥同理：略短于 stdio 侧 HTTP 客户端的超时，让超时
	// 错误由掌握更多上下文的一端报出来。
	editorMCPCallTimeout = 100 * time.Second
)

// 环境变量由启动外部 CLI 的那一侧注入（见 app.go 的 MCP 配置），stdio 桥优先读
// 它们；读不到再退化到描述符文件（用户手工把 CLI 指向本程序时走这条路）。
const (
	editorMCPEnvURL   = "EMULSION_EDITOR_MCP_URL"
	editorMCPEnvToken = "EMULSION_EDITOR_MCP_TOKEN"
)

type editorMCPDescriptor struct {
	Version   int    `json:"version"`
	URL       string `json:"url"`
	Token     string `json:"token"`
	PID       int    `json:"pid"`
	StartedAt string `json:"startedAt"`
}

type editorMCPCall struct {
	ID        string          `json:"id"`
	Tool      string          `json:"tool"`
	Arguments json.RawMessage `json:"arguments"`
}

type editorMCPBridge struct {
	app            *App
	token          string
	descriptorPath string
	baseURL        string
	server         *http.Server
	listener       net.Listener

	mu      sync.Mutex
	pending map[string]chan string
}

// startEditorMCPServer 常开（不依赖 automation 开关）：外部 CLI Agent 只在用户把
// Agent 设成外部 CLI 时才被启动，而那时它需要这个入口。未配置外部 Agent 的机器上，
// 它只是一个空闲的回环监听。
func (a *App) startEditorMCPServer() {
	token, err := randomAutomationToken(32)
	if err != nil {
		log.Printf("创建 Editor MCP token 失败: %v", err)
		return
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		log.Printf("启动 Editor MCP 监听失败: %v", err)
		return
	}

	port := listener.Addr().(*net.TCPAddr).Port
	bridge := &editorMCPBridge{
		app:            a,
		token:          token,
		descriptorPath: filepath.Join(config.SettingsDir(), editorMCPDescriptorName),
		baseURL:        fmt.Sprintf("http://127.0.0.1:%d", port),
		listener:       listener,
		pending:        make(map[string]chan string),
	}
	mux := http.NewServeMux()
	mux.HandleFunc(mcp.EditorMCPToolCallPath, bridge.handleToolCall)
	bridge.server = &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 3 * time.Second,
	}

	descriptor := editorMCPDescriptor{
		Version:   1,
		URL:       bridge.baseURL,
		Token:     token,
		PID:       os.Getpid(),
		StartedAt: time.Now().UTC().Format(time.RFC3339Nano),
	}
	descriptorJSON, err := json.MarshalIndent(descriptor, "", "  ")
	if err != nil {
		_ = listener.Close()
		return
	}
	if err := os.MkdirAll(config.SettingsDir(), 0o700); err != nil {
		log.Printf("创建 Editor MCP 描述符目录失败: %v", err)
		_ = listener.Close()
		return
	}
	if err := os.WriteFile(bridge.descriptorPath, descriptorJSON, 0o600); err != nil {
		log.Printf("写入 Editor MCP 描述符失败: %v", err)
		_ = listener.Close()
		return
	}

	a.editorMCP = bridge
	log.Printf("Editor MCP 桥已就绪: %s", bridge.baseURL)
	go func() {
		if err := bridge.server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Printf("Editor MCP 服务异常退出: %v", err)
		}
	}()
}

func (b *editorMCPBridge) authorised(r *http.Request) bool {
	provided := strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
	if len(provided) != len(b.token) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(provided), []byte(b.token)) == 1
}

func writeEditorMCPJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		log.Printf("写入 Editor MCP 响应失败: %v", err)
	}
}

func (b *editorMCPBridge) handleToolCall(w http.ResponseWriter, r *http.Request) {
	if !b.authorised(r) {
		writeEditorMCPJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorised"})
		return
	}
	if r.Method != http.MethodPost {
		writeEditorMCPJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "method not allowed"})
		return
	}
	var input struct {
		Tool      string          `json:"tool"`
		Arguments json.RawMessage `json:"arguments"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, editorMCPMaxBodyBytes)).Decode(&input); err != nil {
		writeEditorMCPJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid tool call body"})
		return
	}
	input.Tool = strings.TrimSpace(input.Tool)
	if !mcp.IsEditorMCPTool(input.Tool) {
		writeEditorMCPJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "unsupported editor tool"})
		return
	}
	result, err := b.execute(r.Context(), input.Tool, input.Arguments)
	if err != nil {
		writeEditorMCPJSON(w, http.StatusGatewayTimeout, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write([]byte(result))
}

// execute 把一次工具调用交给前端（编辑器实例、选区与工具栏都只存在于渲染层），并等
// 它回填结果。
func (b *editorMCPBridge) execute(ctx context.Context, tool string, arguments json.RawMessage) (string, error) {
	id, err := randomAutomationToken(12)
	if err != nil {
		return "", err
	}
	if len(arguments) == 0 {
		arguments = json.RawMessage(`{}`)
	}
	response := make(chan string, 1)
	b.mu.Lock()
	b.pending[id] = response
	b.mu.Unlock()
	defer func() {
		b.mu.Lock()
		delete(b.pending, id)
		b.mu.Unlock()
	}()

	b.app.emitEvent("editor:mcp:request", editorMCPCall{ID: id, Tool: tool, Arguments: arguments})
	timer := time.NewTimer(editorMCPCallTimeout)
	defer timer.Stop()
	select {
	case result := <-response:
		return result, nil
	case <-ctx.Done():
		return "", ctx.Err()
	case <-timer.C:
		return "", errors.New("Editor 工具调用超时：请确认应用里已经打开了对应的编辑器")
	}
}

// CompleteEditorMCPCall 由前端在工具执行完后回填（Wails 绑定）。
func (a *App) CompleteEditorMCPCall(requestID, payload string) {
	if a.editorMCP == nil || requestID == "" {
		return
	}
	a.editorMCP.mu.Lock()
	response := a.editorMCP.pending[requestID]
	a.editorMCP.mu.Unlock()
	if response == nil {
		return
	}
	select {
	case response <- payload:
	default:
	}
}

// bridgeCommand 返回 MCP 客户端该 spawn 的进程：应用自身带上 --editor-mcp。
// 与另两条桥一样不需要 --config：描述符固定在 SettingsDir。
func (b *editorMCPBridge) bridgeCommand() (string, []string) {
	executable, err := os.Executable()
	if err != nil || strings.TrimSpace(executable) == "" {
		return "", nil
	}
	return executable, []string{"--editor-mcp"}
}

func (b *editorMCPBridge) bridgeEnv() map[string]string {
	return map[string]string{editorMCPEnvURL: b.baseURL, editorMCPEnvToken: b.token}
}

// bridgeReady 报告回环监听是否真的起来了：监听失败时字段为空。
func (b *editorMCPBridge) bridgeReady() bool {
	return b != nil && b.baseURL != "" && b.token != ""
}

func (b *editorMCPBridge) close() {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if b.server != nil {
		_ = b.server.Shutdown(ctx)
	}
	data, err := os.ReadFile(b.descriptorPath)
	if err != nil {
		return
	}
	var descriptor editorMCPDescriptor
	if json.Unmarshal(data, &descriptor) == nil && descriptor.Token == b.token {
		_ = os.Remove(b.descriptorPath)
	}
}

// startEditorMCPStdioBridge 是 `--editor-mcp` 模式：作为 MCP 客户端 spawn 的子进程，
// 用 stdio 说协议，用回环 HTTP 找应用。它绝不往 stdout 写协议以外的任何东西。
func startEditorMCPStdioBridge() {
	baseURL := strings.TrimSpace(os.Getenv(editorMCPEnvURL))
	token := strings.TrimSpace(os.Getenv(editorMCPEnvToken))
	if baseURL == "" || token == "" {
		// 没有环境变量（例如用户手工把 CLI 配成指向本程序）时读应用写的描述符。
		descriptorURL, descriptorToken, err := readEditorMCPDescriptor()
		if err != nil {
			log.Printf("读取 Editor MCP 描述符失败: %v", err)
		} else {
			baseURL, token = descriptorURL, descriptorToken
		}
	}
	server := mcp.NewEditorMCPStdioServer(mcp.NewEditorMCPHTTPClient(baseURL, token))
	if err := server.Serve(context.Background(), os.Stdin, os.Stdout); err != nil {
		log.Printf("Editor MCP stdio 会话结束: %v", err)
	}
}

func readEditorMCPDescriptor() (string, string, error) {
	data, err := os.ReadFile(filepath.Join(config.SettingsDir(), editorMCPDescriptorName))
	if err != nil {
		return "", "", err
	}
	var descriptor editorMCPDescriptor
	if err := json.Unmarshal(data, &descriptor); err != nil {
		return "", "", err
	}
	return strings.TrimSpace(descriptor.URL), descriptor.Token, nil
}
