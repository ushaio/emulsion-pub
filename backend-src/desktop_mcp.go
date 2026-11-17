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

// Desktop MCP 桥：与 zine 那条（zine_mcp.go）同构 —— 外部 CLI Agent 的 MCP 客户端
// spawn 一个 stdio 服务进程（`emulsion --desktop-mcp`），那个进程只说 MCP 协议，
// 真正的工具执行在这里：回环 HTTP + capability token 一路发到前端，由前端回答
// 「用户此刻打开的是哪一页」。
//
// 为什么另起一条桥而不是复用 zine 那条：两条桥的授权范围不同（zine 是读写影集，
// desktop 是读当前页面），token 与监听分开可以让「给 Codex 配 zine」和「给 Claude
// Code 配 desktop」互不牵连；代价只是多一个描述符文件。
const (
	desktopMCPDescriptorName = "desktop-mcp.json"
	desktopMCPMaxBodyBytes   = 4 << 20
	// desktopMCPCallTimeout 与 zine 同理：要略短于 stdio 侧 HTTP 客户端的超时，
	// 这样超时错误由更清楚上下文的一端报出来。
	desktopMCPCallTimeout = 100 * time.Second
)

// 环境变量由启动外部 CLI 的那一侧注入（见 app.go / services/agent_runtime 的 MCP
// 配置），stdio 桥优先读它们；读不到再退化到描述符文件。
const (
	desktopMCPEnvURL   = "EMULSION_DESKTOP_MCP_URL"
	desktopMCPEnvToken = "EMULSION_DESKTOP_MCP_TOKEN"
)

type desktopMCPDescriptor struct {
	Version   int    `json:"version"`
	URL       string `json:"url"`
	Token     string `json:"token"`
	PID       int    `json:"pid"`
	StartedAt string `json:"startedAt"`
}

type desktopMCPCall struct {
	ID        string          `json:"id"`
	Tool      string          `json:"tool"`
	Arguments json.RawMessage `json:"arguments"`
}

type desktopMCPBridge struct {
	app            *App
	token          string
	descriptorPath string
	baseURL        string
	server         *http.Server
	listener       net.Listener

	mu      sync.Mutex
	pending map[string]chan string
}

// startDesktopMCPServer 常开（不依赖 dev 开关）：外部 CLI Agent 只在用户把 Agent
// 设成外部 CLI 时才被启动，而那时它需要这个入口。未配置外部 Agent 的机器上，
// 它只是一个空闲的回环监听。
func (a *App) startDesktopMCPServer() {
	token, err := randomAutomationToken(32)
	if err != nil {
		log.Printf("创建 Desktop MCP token 失败: %v", err)
		return
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		log.Printf("启动 Desktop MCP 监听失败: %v", err)
		return
	}

	port := listener.Addr().(*net.TCPAddr).Port
	bridge := &desktopMCPBridge{
		app:            a,
		token:          token,
		descriptorPath: filepath.Join(config.SettingsDir(), desktopMCPDescriptorName),
		baseURL:        fmt.Sprintf("http://127.0.0.1:%d", port),
		listener:       listener,
		pending:        make(map[string]chan string),
	}
	mux := http.NewServeMux()
	mux.HandleFunc(mcp.DesktopMCPToolCallPath, bridge.handleToolCall)
	bridge.server = &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 3 * time.Second,
	}

	descriptor := desktopMCPDescriptor{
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
		log.Printf("创建 Desktop MCP 描述符目录失败: %v", err)
		_ = listener.Close()
		return
	}
	if err := os.WriteFile(bridge.descriptorPath, descriptorJSON, 0o600); err != nil {
		log.Printf("写入 Desktop MCP 描述符失败: %v", err)
		_ = listener.Close()
		return
	}

	a.desktopMCP = bridge
	log.Printf("Desktop MCP 桥已就绪: %s", bridge.baseURL)
	go func() {
		if err := bridge.server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Printf("Desktop MCP 服务异常退出: %v", err)
		}
	}()
}

func (b *desktopMCPBridge) authorised(r *http.Request) bool {
	provided := strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
	if len(provided) != len(b.token) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(provided), []byte(b.token)) == 1
}

func writeDesktopMCPJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		log.Printf("写入 Desktop MCP 响应失败: %v", err)
	}
}

func (b *desktopMCPBridge) handleToolCall(w http.ResponseWriter, r *http.Request) {
	if !b.authorised(r) {
		writeDesktopMCPJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorised"})
		return
	}
	if r.Method != http.MethodPost {
		writeDesktopMCPJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "method not allowed"})
		return
	}
	var input struct {
		Tool      string          `json:"tool"`
		Arguments json.RawMessage `json:"arguments"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, desktopMCPMaxBodyBytes)).Decode(&input); err != nil {
		writeDesktopMCPJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid tool call body"})
		return
	}
	input.Tool = strings.TrimSpace(input.Tool)
	if !mcp.IsDesktopMCPTool(input.Tool) {
		writeDesktopMCPJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "unsupported desktop tool"})
		return
	}
	result, err := b.execute(r.Context(), input.Tool, input.Arguments)
	if err != nil {
		writeDesktopMCPJSON(w, http.StatusGatewayTimeout, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write([]byte(result))
}

// execute 把一次工具调用交给前端（只有前端知道用户打开了哪一页），并等它回填结果。
func (b *desktopMCPBridge) execute(ctx context.Context, tool string, arguments json.RawMessage) (string, error) {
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

	b.app.emitEvent("desktop:mcp:request", desktopMCPCall{ID: id, Tool: tool, Arguments: arguments})
	timer := time.NewTimer(desktopMCPCallTimeout)
	defer timer.Stop()
	select {
	case result := <-response:
		return result, nil
	case <-ctx.Done():
		return "", ctx.Err()
	case <-timer.C:
		return "", errors.New("Desktop 工具调用超时：请确认应用里已经打开了一个页面")
	}
}

// CompleteDesktopMCPCall 由前端在工具执行完后回填（Wails 绑定）。
func (a *App) CompleteDesktopMCPCall(requestID, payload string) {
	if a.desktopMCP == nil || requestID == "" {
		return
	}
	a.desktopMCP.mu.Lock()
	response := a.desktopMCP.pending[requestID]
	a.desktopMCP.mu.Unlock()
	if response == nil {
		return
	}
	select {
	case response <- payload:
	default:
	}
}

// bridgeCommand 返回 MCP 客户端该 spawn 的进程：应用自身带上 --desktop-mcp。
// 与 zine 一样不需要 --config：描述符固定在 SettingsDir。
func (b *desktopMCPBridge) bridgeCommand() (string, []string) {
	executable, err := os.Executable()
	if err != nil || strings.TrimSpace(executable) == "" {
		return "", nil
	}
	return executable, []string{"--desktop-mcp"}
}

func (b *desktopMCPBridge) bridgeEnv() map[string]string {
	return map[string]string{desktopMCPEnvURL: b.baseURL, desktopMCPEnvToken: b.token}
}

// bridgeReady 报告回环监听是否真的起来了：监听失败时字段为空。
func (b *desktopMCPBridge) bridgeReady() bool {
	return b != nil && b.baseURL != "" && b.token != ""
}

func (b *desktopMCPBridge) close() {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if b.server != nil {
		_ = b.server.Shutdown(ctx)
	}
	data, err := os.ReadFile(b.descriptorPath)
	if err != nil {
		return
	}
	var descriptor desktopMCPDescriptor
	if json.Unmarshal(data, &descriptor) == nil && descriptor.Token == b.token {
		_ = os.Remove(b.descriptorPath)
	}
}

// startDesktopMCPStdioBridge 是 `--desktop-mcp` 模式：作为 MCP 客户端 spawn 的
// 子进程，用 stdio 说协议，用回环 HTTP 找应用。它绝不往 stdout 写协议以外的任何东西。
func startDesktopMCPStdioBridge() {
	baseURL := strings.TrimSpace(os.Getenv(desktopMCPEnvURL))
	token := strings.TrimSpace(os.Getenv(desktopMCPEnvToken))
	if baseURL == "" || token == "" {
		// 没有环境变量（例如用户手工把 CLI 配成指向本程序）时读应用写的描述符。
		descriptorURL, descriptorToken, err := readDesktopMCPDescriptor()
		if err != nil {
			log.Printf("读取 Desktop MCP 描述符失败: %v", err)
		} else {
			baseURL, token = descriptorURL, descriptorToken
		}
	}
	server := mcp.NewDesktopMCPStdioServer(mcp.NewDesktopMCPHTTPClient(baseURL, token))
	if err := server.Serve(context.Background(), os.Stdin, os.Stdout); err != nil {
		log.Printf("Desktop MCP stdio 会话结束: %v", err)
	}
}

func readDesktopMCPDescriptor() (string, string, error) {
	data, err := os.ReadFile(filepath.Join(config.SettingsDir(), desktopMCPDescriptorName))
	if err != nil {
		return "", "", err
	}
	var descriptor desktopMCPDescriptor
	if err := json.Unmarshal(data, &descriptor); err != nil {
		return "", "", err
	}
	return strings.TrimSpace(descriptor.URL), descriptor.Token, nil
}
