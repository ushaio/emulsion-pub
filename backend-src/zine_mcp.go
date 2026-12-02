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

// Zine MCP 桥：外部 CLI Agent 的 MCP 客户端会 spawn 一个 stdio 服务进程
// （`emulsion --zine-mcp`），那个进程只负责说 MCP 协议，真正的工具执行在这里 ——
// 回环 HTTP + capability token 一路发到前端，由编辑器宿主校验并落盘。
//
// 结构刻意与 automationBridge 一致（描述符文件 + token + 事件往返 + 回填绑定），
// 因为那套机制已经在用，且同样满足「只监听回环、只认随机 token」。
const (
	zineMCPDescriptorName = "zine-mcp.json"
	zineMCPMaxBodyBytes   = 4 << 20
	// zineMCPCallTimeout 要略短于 stdio 侧 HTTP 客户端的超时，这样超时错误由
	// 有更多上下文的一端报出来（能说清是「前端没回」而不是「连接断了」）。
	zineMCPCallTimeout = 100 * time.Second
)

// 环境变量由启动外部 CLI 的那一侧注入（见 services/agent_runtime 的 MCP 配置），
// stdio 桥优先读它们；读不到再退化到描述符文件。
const (
	zineMCPEnvURL   = "EMULSION_ZINE_MCP_URL"
	zineMCPEnvToken = "EMULSION_ZINE_MCP_TOKEN"
)

type zineMCPDescriptor struct {
	Version   int    `json:"version"`
	URL       string `json:"url"`
	Token     string `json:"token"`
	PID       int    `json:"pid"`
	StartedAt string `json:"startedAt"`
}

type zineMCPCall struct {
	ID        string          `json:"id"`
	RequestID string          `json:"requestId"`
	Tool      string          `json:"tool"`
	Arguments json.RawMessage `json:"arguments"`
}

type zineMCPBridge struct {
	app            *App
	token          string
	descriptorPath string
	baseURL        string
	server         *http.Server
	listener       net.Listener

	mu      sync.Mutex
	pending map[string]chan string
}

// startZineMCPServer 常开（不依赖 dev 开关）：外部 CLI Agent 只在用户把 Agent
// 设成外部 CLI 时才被启动，而那时它需要这个入口。未配置外部 Agent 的机器上，
// 它只是一个空闲的回环监听。
func (a *App) startZineMCPServer() {
	token, err := randomAutomationToken(32)
	if err != nil {
		log.Printf("创建 Zine MCP token 失败: %v", err)
		return
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		log.Printf("启动 Zine MCP 监听失败: %v", err)
		return
	}

	port := listener.Addr().(*net.TCPAddr).Port
	bridge := &zineMCPBridge{
		app:            a,
		token:          token,
		descriptorPath: filepath.Join(config.StateDir(), zineMCPDescriptorName),
		baseURL:        fmt.Sprintf("http://127.0.0.1:%d", port),
		listener:       listener,
		pending:        make(map[string]chan string),
	}
	mux := http.NewServeMux()
	mux.HandleFunc(mcp.ZineMCPToolCallPath, bridge.handleToolCall)
	bridge.server = &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 3 * time.Second,
	}

	descriptor := zineMCPDescriptor{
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
	if err := os.MkdirAll(config.StateDir(), 0o700); err != nil {
		log.Printf("创建 Zine MCP 描述符目录失败: %v", err)
		_ = listener.Close()
		return
	}
	if err := os.WriteFile(bridge.descriptorPath, descriptorJSON, 0o600); err != nil {
		log.Printf("写入 Zine MCP 描述符失败: %v", err)
		_ = listener.Close()
		return
	}

	a.zineMCP = bridge
	log.Printf("Zine MCP 桥已就绪: %s", bridge.baseURL)
	go func() {
		if err := bridge.server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Printf("Zine MCP 服务异常退出: %v", err)
		}
	}()
}

func (b *zineMCPBridge) authorised(r *http.Request) bool {
	provided := strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
	if len(provided) != len(b.token) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(provided), []byte(b.token)) == 1
}

func writeZineMCPJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		log.Printf("写入 Zine MCP 响应失败: %v", err)
	}
}

func (b *zineMCPBridge) handleToolCall(w http.ResponseWriter, r *http.Request) {
	if !b.authorised(r) {
		writeZineMCPJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorised"})
		return
	}
	if r.Method != http.MethodPost {
		writeZineMCPJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "method not allowed"})
		return
	}
	requestID := strings.TrimSpace(r.Header.Get(mcp.ZineMCPRequestIDHeader))
	if requestID == "" {
		writeZineMCPJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "zine request identity required"})
		return
	}
	var input struct {
		Tool      string          `json:"tool"`
		Arguments json.RawMessage `json:"arguments"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, zineMCPMaxBodyBytes)).Decode(&input); err != nil {
		writeZineMCPJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid tool call body"})
		return
	}
	input.Tool = strings.TrimSpace(input.Tool)
	if !mcp.IsZineMCPTool(input.Tool) {
		writeZineMCPJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "unsupported zine tool"})
		return
	}
	result, err := b.execute(r.Context(), requestID, input.Tool, input.Arguments)
	if err != nil {
		writeZineMCPJSON(w, http.StatusGatewayTimeout, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write([]byte(result))
}

// execute 把一次工具调用交给前端（编辑器宿主持有真实项目、授权与撤销栈），
// 并等它回填结果。
func (b *zineMCPBridge) execute(ctx context.Context, requestID, tool string, arguments json.RawMessage) (string, error) {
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

	b.app.emitEvent("zine:mcp:request", zineMCPCall{ID: id, RequestID: requestID, Tool: tool, Arguments: arguments})
	timer := time.NewTimer(zineMCPCallTimeout)
	defer timer.Stop()
	select {
	case result := <-response:
		return result, nil
	case <-ctx.Done():
		return "", ctx.Err()
	case <-timer.C:
		return "", errors.New("Zine 工具调用超时：请确认 zine 编辑器已打开该项目")
	}
}

// CompleteZineMCPCall 由前端在工具执行完后回填（Wails 绑定）。
func (a *App) CompleteZineMCPCall(requestID, payload string) {
	if a.zineMCP == nil || requestID == "" {
		return
	}
	a.zineMCP.mu.Lock()
	response := a.zineMCP.pending[requestID]
	a.zineMCP.mu.Unlock()
	if response == nil {
		return
	}
	select {
	case response <- payload:
	default:
	}
}

// bridgeCommand 返回 MCP 客户端该 spawn 的进程：应用自身带上 --zine-mcp。
// 不需要 --config：描述符固定在 SettingsDir（与自定义配置文件路径无关）。
func (b *zineMCPBridge) bridgeCommand() (string, []string) {
	executable, err := os.Executable()
	if err != nil || strings.TrimSpace(executable) == "" {
		return "", nil
	}
	return executable, []string{"--zine-mcp"}
}

func (b *zineMCPBridge) bridgeEnv() map[string]string {
	return map[string]string{zineMCPEnvURL: b.baseURL, zineMCPEnvToken: b.token}
}

// bridgeReady 报告回环监听是否真的起来了：监听失败时字段为空。
func (b *zineMCPBridge) bridgeReady() bool {
	return b != nil && b.baseURL != "" && b.token != ""
}

func (b *zineMCPBridge) close() {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if b.server != nil {
		_ = b.server.Shutdown(ctx)
	}
	data, err := os.ReadFile(b.descriptorPath)
	if err != nil {
		return
	}
	var descriptor zineMCPDescriptor
	if json.Unmarshal(data, &descriptor) == nil && descriptor.Token == b.token {
		_ = os.Remove(b.descriptorPath)
	}
}

// startZineMCPStdioBridge 是 `--zine-mcp` 模式：作为 MCP 客户端 spawn 的子进程，
// 用 stdio 说协议，用回环 HTTP 找应用。它绝不往 stdout 写协议以外的任何东西。
func startZineMCPStdioBridge() {
	baseURL := strings.TrimSpace(os.Getenv(zineMCPEnvURL))
	token := strings.TrimSpace(os.Getenv(zineMCPEnvToken))
	if baseURL == "" || token == "" {
		// 没有环境变量（例如用户手工把 CLI 配成指向本程序）时读应用写的描述符。
		descriptorURL, descriptorToken, err := readZineMCPDescriptor()
		if err != nil {
			log.Printf("读取 Zine MCP 描述符失败: %v", err)
		} else {
			baseURL, token = descriptorURL, descriptorToken
		}
	}
	server := mcp.NewZineMCPStdioServer(mcp.NewZineMCPHTTPClient(baseURL, token, os.Getenv(mcp.ZineMCPRequestIDEnv)))
	if err := server.Serve(context.Background(), os.Stdin, os.Stdout); err != nil {
		log.Printf("Zine MCP stdio 会话结束: %v", err)
	}
}

func readZineMCPDescriptor() (string, string, error) {
	data, err := os.ReadFile(filepath.Join(config.StateDir(), zineMCPDescriptorName))
	if err != nil {
		return "", "", err
	}
	var descriptor zineMCPDescriptor
	if err := json.Unmarshal(data, &descriptor); err != nil {
		return "", "", err
	}
	return strings.TrimSpace(descriptor.URL), descriptor.Token, nil
}
