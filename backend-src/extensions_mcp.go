package main

// Extensions MCP 桥：把「用户装的 Agent Skill」与「用户自装 MCP server 的只读工具」交给
// 外部 CLI Agent（Claude Code / Codex / opencode / mastra）。
//
// 与 desktop / zine / editor 三条桥同构：外部 Agent 的 MCP 客户端 spawn 一个 stdio 进程
// （`emulsion --extensions-mcp`），那个进程只说 MCP 协议；真正的执行在这里，经回环 HTTP
// 回到运行中的应用。
//
// 与前三条桥的差别只有一处，但很关键：**执行不走前端**。Skill 文件与 MCP server 的进程、
// 凭据、授权、审计全在 Go 侧的 agent_extensions 里，所以这条桥的 handler 直接调管理器，
// 不存在「等渲染层回填」那一跳；也因此它的工具目录可以随用户的安装/配置即时变化
// （desktop 等三条是编译期固定的）。
//
// 只读才有工具：写 / 执行 / 删除类 MCP 工具需要用户在应用里逐次批准，而外部 Agent 没有
// 审批卡。把它们列出来再一律拒绝，只会让模型反复试探；所以干脆不列，并在场景说明里写明
// 原因（见 catalog.json 的 extensions.instructions）。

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
	"time"

	"mo-gallery-desktop/agent_extensions"
	"mo-gallery-desktop/config"
	"mo-gallery-desktop/services/mcp"
)

const (
	extensionsMCPDescriptorName = "extensions-mcp.json"
	extensionsMCPMaxBodyBytes   = 4 << 20
	// 比 stdio 侧 HTTP 客户端的 120s 略短，让超时错误由上下文更清楚的一端报出来。
	extensionsMCPCallTimeout = 110 * time.Second
)

const (
	extensionsMCPEnvURL   = "EMULSION_EXTENSIONS_MCP_URL"
	extensionsMCPEnvToken = "EMULSION_EXTENSIONS_MCP_TOKEN"
)

type extensionsMCPDescriptor struct {
	Version   int    `json:"version"`
	URL       string `json:"url"`
	Token     string `json:"token"`
	PID       int    `json:"pid"`
	StartedAt string `json:"startedAt"`
}

type extensionsMCPBridge struct {
	token          string
	descriptorPath string
	baseURL        string
	server         *http.Server
	listener       net.Listener
}

// startExtensionsMCPServer 常开，理由与另三条一致：未配置外部 Agent 时它只是一个空闲的
// 回环监听；配置了就需要入口已经在那儿。
func (a *App) startExtensionsMCPServer() {
	token, err := randomAutomationToken(32)
	if err != nil {
		log.Printf("创建 Extensions MCP token 失败: %v", err)
		return
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		log.Printf("启动 Extensions MCP 监听失败: %v", err)
		return
	}
	port := listener.Addr().(*net.TCPAddr).Port
	bridge := &extensionsMCPBridge{
		token:          token,
		descriptorPath: filepath.Join(config.SettingsDir(), extensionsMCPDescriptorName),
		baseURL:        fmt.Sprintf("http://127.0.0.1:%d", port),
		listener:       listener,
	}
	mux := http.NewServeMux()
	mux.HandleFunc(mcp.ExtensionsMCPToolListPath, a.handleExtensionsMCPToolList(bridge))
	mux.HandleFunc(mcp.ExtensionsMCPToolCallPath, a.handleExtensionsMCPToolCall(bridge))
	bridge.server = &http.Server{Handler: mux, ReadHeaderTimeout: 3 * time.Second}

	descriptor := extensionsMCPDescriptor{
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
		log.Printf("创建 Extensions MCP 描述符目录失败: %v", err)
		_ = listener.Close()
		return
	}
	if err := os.WriteFile(bridge.descriptorPath, descriptorJSON, 0o600); err != nil {
		log.Printf("写入 Extensions MCP 描述符失败: %v", err)
		_ = listener.Close()
		return
	}

	a.extensionsMCP = bridge
	log.Printf("Extensions MCP 桥已就绪: %s", bridge.baseURL)
	go func() {
		if err := bridge.server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Printf("Extensions MCP 服务异常退出: %v", err)
		}
	}()
}

func (b *extensionsMCPBridge) authorised(r *http.Request) bool {
	provided := strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
	if len(provided) != len(b.token) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(provided), []byte(b.token)) == 1
}

func writeExtensionsMCPJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		log.Printf("写入 Extensions MCP 响应失败: %v", err)
	}
}

// handleExtensionsMCPToolList 返回「此刻」的工具目录：静态两条 Skill 工具 + 用户 server 的
// 只读工具。stdout 那一侧会把它转发给 MCP 客户端（见 services/mcp/extensions_mcp.go）。
func (a *App) handleExtensionsMCPToolList(bridge *extensionsMCPBridge) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !bridge.authorised(r) {
			writeExtensionsMCPJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorised"})
			return
		}
		if r.Method != http.MethodGet {
			writeExtensionsMCPJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "method not allowed"})
			return
		}
		tools := a.extensionsMCPTools()
		type wireTool struct {
			Name        string          `json:"name"`
			Description string          `json:"description"`
			InputSchema json.RawMessage `json:"inputSchema"`
		}
		payload := struct {
			Tools []wireTool `json:"tools"`
		}{Tools: make([]wireTool, 0, len(tools))}
		for _, tool := range tools {
			payload.Tools = append(payload.Tools, wireTool{
				Name:        tool.Name,
				Description: tool.Description,
				InputSchema: tool.InputSchema,
			})
		}
		writeExtensionsMCPJSON(w, http.StatusOK, payload)
	}
}

func (a *App) handleExtensionsMCPToolCall(bridge *extensionsMCPBridge) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !bridge.authorised(r) {
			writeExtensionsMCPJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorised"})
			return
		}
		if r.Method != http.MethodPost {
			writeExtensionsMCPJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "method not allowed"})
			return
		}
		runtimeBackend := r.Header.Get(mcp.ExtensionsMCPRuntimeHeader)
		if runtimeBackend != config.AIAgentBackendMastra && runtimeBackend != config.AIAgentBackendExternal {
			writeExtensionsMCPJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Extensions MCP 缺少有效的宿主运行时身份"})
			return
		}
		var input struct {
			Tool      string          `json:"tool"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, extensionsMCPMaxBodyBytes)).Decode(&input); err != nil {
			writeExtensionsMCPJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid tool call body"})
			return
		}
		input.Tool = strings.TrimSpace(input.Tool)
		if input.Tool == "" || len(input.Arguments) == 0 {
			input.Arguments = json.RawMessage(`{}`)
		}
		ctx, cancel := context.WithTimeout(r.Context(), extensionsMCPCallTimeout)
		defer cancel()
		result, err := a.executeExtensionsMCPTool(ctx, input.Tool, input.Arguments, runtimeBackend)
		if err != nil {
			writeExtensionsMCPJSON(w, http.StatusOK, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write([]byte(result))
	}
}

// extensionsMCPTools 组装外部 Agent 看到的目录。
//
// 只读才对：非只读工具（write / execute / delete）没有审批入口，列出来只会诱导模型反复
// 试探，所以这里直接过滤掉，场景说明里已经写明原因。名字用与渲染层完全一致的算法
// （agent_extensions.MCPToolExposedName），同一个工具在两个后端不会变成两个名字。
func (a *App) extensionsMCPTools() []mcp.MCPTool {
	tools := mcp.ExtensionsMCPStaticTools()
	if a.AgentExtensions == nil {
		return tools
	}
	used := make(map[string]struct{}, len(tools))
	for _, tool := range tools {
		used[tool.Name] = struct{}{}
	}
	for _, server := range a.AgentExtensions.ListMCPServers() {
		if !server.Enabled {
			continue
		}
		for _, tool := range server.Tools {
			if tool.RiskClass != agent_extensions.RiskRead {
				continue
			}
			base := agent_extensions.MCPToolExposedName(server.ID, tool.Name)
			name := base
			// 撞名时与渲染层同样退化成 base[:60]_n，而不是静默覆盖。
			for suffix := 2; ; suffix++ {
				if _, taken := used[name]; !taken {
					break
				}
				prefix := base
				if len(prefix) > 60 {
					prefix = prefix[:60]
				}
				name = fmt.Sprintf("%s_%d", prefix, suffix)
			}
			used[name] = struct{}{}
			description := strings.TrimSpace(tool.Description)
			if description == "" {
				description = tool.Name
			}
			tools = append(tools, mcp.MCPTool{
				Name:        name,
				Description: fmt.Sprintf("%s: %s", server.Name, description),
				InputSchema: normalizeExposedSchema(tool.InputSchema),
			})
		}
	}
	return tools
}

// normalizeExposedSchema 与渲染层 normalizeAgentToolSchema 同口径：顶层必须是 object、
// 有 properties、去掉 $schema、required 只保留确实声明过的字段。
func normalizeExposedSchema(schema map[string]any) json.RawMessage {
	normalized := map[string]any{"type": "object", "properties": map[string]any{}}
	for key, value := range schema {
		if key == "$schema" {
			continue
		}
		normalized[key] = value
	}
	normalized["type"] = "object"
	properties, ok := normalized["properties"].(map[string]any)
	if !ok || properties == nil {
		properties = map[string]any{}
		normalized["properties"] = properties
	}
	if required, ok := normalized["required"].([]any); ok {
		kept := make([]any, 0, len(required))
		for _, item := range required {
			name, ok := item.(string)
			if !ok {
				continue
			}
			if _, declared := properties[name]; declared {
				kept = append(kept, name)
			}
		}
		if len(kept) == 0 {
			delete(normalized, "required")
		} else {
			normalized["required"] = kept
		}
	} else {
		delete(normalized, "required")
	}
	raw, err := json.Marshal(normalized)
	if err != nil {
		return json.RawMessage(`{"type":"object","properties":{}}`)
	}
	return json.RawMessage(raw)
}

// executeExtensionsMCPTool 执行一次工具调用，返回模型直接读到的载荷：
// 成功是 JSON（字段要按名取），失败是 {"ok":false,"error":…} 信封（stdio 侧据此翻 isError）。
func (a *App) executeExtensionsMCPTool(ctx context.Context, tool string, arguments json.RawMessage, runtimeBackend string) (string, error) {
	switch tool {
	case mcp.ExtensionsMCPListAgentSkills:
		return a.listAgentSkillsPayload()
	case mcp.ExtensionsMCPReadAgentSkill:
		return a.readAgentSkillPayload(arguments, runtimeBackend)
	}
	// 其余都是用户 MCP server 的工具代理：名字 → {server, tool} 由目录现场解析，
	// 这样目录变了也不需要缓存映射表。
	if strings.HasPrefix(tool, "mcp_") {
		return a.proxyUserMCPTool(ctx, tool, arguments)
	}
	return "", fmt.Errorf("未知的 extensions 工具：%s", tool)
}

func (a *App) listAgentSkillsPayload() (string, error) {
	if a.AgentExtensions == nil {
		return "", errors.New("Agent 扩展管理器未就绪")
	}
	type summary struct {
		SkillID     string `json:"skillId"`
		Name        string `json:"name"`
		Description string `json:"description"`
	}
	summaries := make([]summary, 0)
	for _, skill := range a.AgentExtensions.ListSkills() {
		if !skill.Enabled || skill.ValidationStatus != "valid" {
			continue
		}
		summaries = append(summaries, summary{
			SkillID:     skill.ID,
			Name:        skill.Name,
			Description: skill.Description,
		})
	}
	raw, err := json.Marshal(map[string]any{"skills": summaries})
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

func (a *App) readAgentSkillPayload(arguments json.RawMessage, runtimeBackend string) (string, error) {
	if a.AgentExtensions == nil {
		return "", errors.New("Agent 扩展管理器未就绪")
	}
	var input struct {
		SkillID string `json:"skillId"`
		Path    string `json:"path"`
	}
	if err := json.Unmarshal(arguments, &input); err != nil {
		return "", fmt.Errorf("参数格式不对：%v", err)
	}
	skillID := strings.TrimSpace(input.SkillID)
	if skillID == "" {
		return "", errors.New("缺少 skillId：先调用 list_agent_skills 拿到 id")
	}
	path := strings.TrimSpace(input.Path)
	if path == "" {
		path = "SKILL.md"
	}
	// 与内建模型同一条规则：只有已启用且校验通过的 Skill 可读。
	enabled := false
	for _, skill := range a.AgentExtensions.ListSkills() {
		if skill.ID == skillID && skill.Enabled && skill.ValidationStatus == "valid" {
			enabled = true
			break
		}
	}
	if !enabled {
		return "", fmt.Errorf("Skill %s 未启用或校验未通过，不能在外部 Agent 里读取", skillID)
	}
	resource, err := a.ReadAgentSkillResource(skillID, path)
	if err != nil {
		return "", err
	}
	if resource.Manifest != nil && resource.Manifest.RequiredRuntime != "" && resource.Manifest.RequiredRuntime != runtimeBackend {
		return "", fmt.Errorf("Skill %s 需要 %s 运行时，当前为 %s；请切换 Agent 后重试", resource.Skill.Name, resource.Manifest.RequiredRuntime, runtimeBackend)
	}
	raw, err := json.Marshal(map[string]any{
		"skillId":    skillID,
		"name":       resource.Skill.Name,
		"path":       resource.Path,
		"content":    resource.Content,
		"references": resource.References,
		"manifest":   resource.Manifest,
	})
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

// proxyUserMCPTool 把 mcp_<server>_<tool> 翻回 {serverID, toolName} 并交给管理器。
// 只读工具自动批准（用户在设置里启用这个 server 即视为同意读取，且每次调用都会留审计）；
// 非只读工具即便被手工构造出来也不执行 —— 审批入口只在应用内，外部 Agent 不能绕过。
func (a *App) proxyUserMCPTool(ctx context.Context, exposedName string, arguments json.RawMessage) (string, error) {
	if a.AgentExtensions == nil {
		return "", errors.New("Agent 扩展管理器未就绪")
	}
	var serverID, toolName, riskClass string
	for _, server := range a.AgentExtensions.ListMCPServers() {
		if !server.Enabled {
			continue
		}
		for _, tool := range server.Tools {
			if agent_extensions.MCPToolExposedName(server.ID, tool.Name) != exposedName {
				continue
			}
			serverID, toolName, riskClass = server.ID, tool.Name, tool.RiskClass
			break
		}
		if serverID != "" {
			break
		}
	}
	if serverID == "" {
		return "", fmt.Errorf("没有这个工具：%s（可能对应的 MCP server 已停用，或工具已变化）", exposedName)
	}
	if riskClass != agent_extensions.RiskRead {
		return "", fmt.Errorf("工具 %s 属于 %s 类操作，需要在应用里由用户批准；外部 Agent 不能执行写操作", toolName, riskClass)
	}
	var args map[string]any
	if err := json.Unmarshal(arguments, &args); err != nil || args == nil {
		args = map[string]any{}
	}
	result, err := a.AgentExtensions.CallMCPTool(agent_extensions.MCPToolCallInput{
		ServerID:     serverID,
		ToolName:     toolName,
		Arguments:    args,
		Approved:     true,
		Remember:     false,
		InvocationID: fmt.Sprintf("extensions-mcp-%d", time.Now().UnixNano()),
	})
	if err != nil {
		return "", err
	}
	if result.PermissionRequired {
		// 理论上只读 + Approved 不会走到这里；真走到了也要说清楚，而不是假装执行过。
		return "", fmt.Errorf("工具 %s 需要用户在应用里批准后才能调用", toolName)
	}
	if result.IsError {
		return errorPayloadFromAny(result.Content)
	}
	raw, err := json.Marshal(map[string]any{
		"serverID": serverID,
		"tool":     toolName,
		"content":  result.Content,
	})
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

// errorPayloadFromAny 把 MCP 工具的错误内容包成 stdio 侧认识的失败信封。
func errorPayloadFromAny(content any) (string, error) {
	message := "MCP 工具返回了错误"
	switch value := content.(type) {
	case string:
		if strings.TrimSpace(value) != "" {
			message = value
		}
	case []any:
		for _, item := range value {
			entry, ok := item.(map[string]any)
			if !ok {
				continue
			}
			if text, ok := entry["text"].(string); ok && strings.TrimSpace(text) != "" {
				message = text
			}
		}
	}
	raw, err := json.Marshal(map[string]any{"ok": false, "error": message})
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

func (b *extensionsMCPBridge) close() {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if b.server != nil {
		_ = b.server.Shutdown(ctx)
	}
	data, err := os.ReadFile(b.descriptorPath)
	if err != nil {
		return
	}
	var descriptor extensionsMCPDescriptor
	if json.Unmarshal(data, &descriptor) == nil && descriptor.Token == b.token {
		_ = os.Remove(b.descriptorPath)
	}
}

// bridgeCommand 返回 MCP 客户端该 spawn 的进程：应用自身带上 --extensions-mcp。
func (b *extensionsMCPBridge) bridgeCommand() (string, []string) {
	executable, err := os.Executable()
	if err != nil || strings.TrimSpace(executable) == "" {
		return "", nil
	}
	return executable, []string{"--extensions-mcp"}
}

func (b *extensionsMCPBridge) bridgeEnv() map[string]string {
	return map[string]string{extensionsMCPEnvURL: b.baseURL, extensionsMCPEnvToken: b.token}
}

func (b *extensionsMCPBridge) bridgeReady() bool {
	return b != nil && b.baseURL != "" && b.token != ""
}

// startExtensionsMCPStdioBridge 是 `--extensions-mcp` 模式：作为 MCP 客户端 spawn 的子进程，
// 用 stdio 说协议、用回环 HTTP 找应用。绝不往 stdout 写协议以外的东西。
func startExtensionsMCPStdioBridge() {
	baseURL := strings.TrimSpace(os.Getenv(extensionsMCPEnvURL))
	token := strings.TrimSpace(os.Getenv(extensionsMCPEnvToken))
	if baseURL == "" || token == "" {
		descriptorURL, descriptorToken, err := readExtensionsMCPDescriptor()
		if err != nil {
			log.Printf("读取 Extensions MCP 描述符失败: %v", err)
		} else {
			baseURL, token = descriptorURL, descriptorToken
		}
	}
	runtimeBackend := strings.TrimSpace(os.Getenv(mcp.ExtensionsMCPRuntimeEnv))
	if runtimeBackend != config.AIAgentBackendMastra && runtimeBackend != config.AIAgentBackendExternal {
		log.Printf("Extensions MCP 缺少有效的宿主运行时身份，请由应用启动")
		return
	}
	server := mcp.NewExtensionsMCPStdioServer(mcp.NewExtensionsMCPHTTPClient(baseURL, token, runtimeBackend))
	if err := server.Serve(context.Background(), os.Stdin, os.Stdout); err != nil {
		log.Printf("Extensions MCP stdio 会话结束: %v", err)
	}
}

func readExtensionsMCPDescriptor() (string, string, error) {
	data, err := os.ReadFile(filepath.Join(config.SettingsDir(), extensionsMCPDescriptorName))
	if err != nil {
		return "", "", err
	}
	var descriptor extensionsMCPDescriptor
	if err := json.Unmarshal(data, &descriptor); err != nil {
		return "", "", err
	}
	return strings.TrimSpace(descriptor.URL), descriptor.Token, nil
}
