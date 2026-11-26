package mcp

// Extensions MCP：把「用户装的 Agent Skill」与「用户自装 MCP server 的只读工具」交给外部
// Agent，与 desktop / zine / editor 三台桥并列。
//
// 与前三条桥的关键差别：**工具目录是动态的**。前三条的工具在编译期就定死了（catalog.json），
// 而这里取决于用户此刻装了哪些 Skill、配了哪些 MCP server、那些 server 报了什么工具。
// 所以这条场景的 tools/list 不在本地算，而是问运行中的应用（`/tools`）—— 应用手里才有
// agent_extensions 的实时快照。拿不到时退化成 catalog.json 里的两条 Skill 工具，
// 至少让 Agent 知道「有 Skill 这回事」，而不是整条能力面消失。
//
// 为什么只暴露只读工具：写/执行/删除类工具需要用户在应用里逐次批准（内建 Agent 有审批卡，
// 外部 Agent 没有）。把这类工具列出来再拒绝调用，只会诱导模型反复试探，所以干脆不列，
// 场景说明里写清楚原因。

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

const (
	// ExtensionsMCPServerName 是暴露给各 CLI 的 server 名（Claude Code 拼成
	// mcp__extensions__mcp_<server>_<tool>）。
	ExtensionsMCPServerName = "extensions"

	// ExtensionsMCPToolCallPath 是回环桥上的工具调用入口；取值与另三条相同，
	// 但挂在自己的监听与 token 上。
	ExtensionsMCPToolCallPath = "/tools/call"
	// ExtensionsMCPToolListPath 取回动态工具目录（含静态两条 Skill 工具）。
	ExtensionsMCPToolListPath = "/tools"

	// ExtensionsMCPListAgentSkills 列出已启用且校验通过的 Skill 元数据。
	ExtensionsMCPListAgentSkills = "list_agent_skills"
	// ExtensionsMCPReadAgentSkill 读一份 Skill 的 SKILL.md 或它引用的某个文件。
	ExtensionsMCPReadAgentSkill = "read_agent_skill"
	ExtensionsMCPRuntimeEnv     = "EMULSION_AGENT_RUNTIME"
	ExtensionsMCPRuntimeHeader  = "X-Emulsion-Agent-Runtime"
)

const (
	extensionsMCPListTimeout  = 5 * time.Second
	extensionsMCPListCacheTTL = 30 * time.Second
)

// ExtensionsMCPStaticTools 是 catalog.json 里 extensions 场景的两条 Skill 工具。
func ExtensionsMCPStaticTools() []MCPTool {
	return catalogTools(catalogSceneExtensions)
}

// ExtensionsMCPStaticToolNames 供应用登记 ExternalMCPServer 时展示。
func ExtensionsMCPStaticToolNames() []string {
	tools := ExtensionsMCPStaticTools()
	names := make([]string, 0, len(tools))
	for _, tool := range tools {
		names = append(names, tool.Name)
	}
	return names
}

// extensionsMCPScene 描述 extensions 场景。工具目录由应用给（动态），失败时退化成静态两条。
func extensionsMCPScene(client *MCPHTTPClient) mcpScene {
	return mcpScene{
		serverName:   "emulsion-extensions",
		instructions: catalogInstructions(catalogSceneExtensions),
		tools: func() []MCPTool {
			if client == nil {
				return ExtensionsMCPStaticTools()
			}
			if tools := client.dynamicToolList(); len(tools) > 0 {
				return tools
			}
			return ExtensionsMCPStaticTools()
		},
		toolCallPath:       ExtensionsMCPToolCallPath,
		toolListPath:       ExtensionsMCPToolListPath,
		bridgeLabel:        "Extensions MCP",
		unavailableMessage: "extension tools are unavailable: the Emulsion desktop app is not reachable",
		toolErrorFallback:  "extension tool call failed",
	}
}

// NewExtensionsMCPHTTPClient 建 extensions 场景的回环客户端；超时与体积上限与另三条一致。
func NewExtensionsMCPHTTPClient(baseURL, token, runtimeBackend string) *MCPHTTPClient {
	client := newMCPHTTPClient(baseURL, token, extensionsMCPScene(nil))
	client.runtimeBackend = runtimeBackend
	return client
}

// NewExtensionsMCPStdioServer 用 extensions 场景建一台 stdio MCP 服务。目录要从应用拿，
// 所以这里的 client 必须带 toolListPath（由 NewExtensionsMCPHTTPClient 构造）。
func NewExtensionsMCPStdioServer(client *MCPHTTPClient) *MCPStdioServer {
	return &MCPStdioServer{client: client, scene: extensionsMCPScene(client)}
}

// dynamicToolList 返回应用此刻的工具目录；失败或过期时返回 nil（调用方退化成静态目录）。
func (c *MCPHTTPClient) dynamicToolList() []MCPTool {
	if c.listPath == "" {
		return nil
	}
	c.cacheMu.Lock()
	if !c.cachedAt.IsZero() && time.Since(c.cachedAt) < extensionsMCPListCacheTTL && c.cachedTools != nil {
		cached := append([]MCPTool(nil), c.cachedTools...)
		c.cacheMu.Unlock()
		return cached
	}
	c.cacheMu.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), extensionsMCPListTimeout)
	defer cancel()
	tools, err := c.fetchToolList(ctx)
	if err != nil {
		return nil
	}
	c.cacheMu.Lock()
	c.cachedTools = append([]MCPTool(nil), tools...)
	c.cachedAt = time.Now()
	c.cacheMu.Unlock()
	return tools
}

func (c *MCPHTTPClient) fetchToolList(ctx context.Context) ([]MCPTool, error) {
	if c.baseURL == "" {
		return nil, fmt.Errorf("%s bridge 未启动：应用可能未运行", c.label)
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+c.listPath, nil)
	if err != nil {
		return nil, err
	}
	if c.token != "" {
		request.Header.Set("Authorization", "Bearer "+c.token)
	}
	response, err := c.client.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%s 工具目录读取失败：HTTP %d", c.label, response.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, ZineMCPMaxResponseBytes))
	if err != nil {
		return nil, err
	}
	var payload struct {
		Tools []struct {
			Name        string          `json:"name"`
			Description string          `json:"description"`
			InputSchema json.RawMessage `json:"inputSchema"`
		} `json:"tools"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, err
	}
	tools := make([]MCPTool, 0, len(payload.Tools))
	for _, tool := range payload.Tools {
		name := strings.TrimSpace(tool.Name)
		if name == "" {
			continue
		}
		schema := tool.InputSchema
		if len(schema) == 0 {
			schema = json.RawMessage(`{"type":"object","properties":{}}`)
		}
		tools = append(tools, MCPTool{Name: name, Description: tool.Description, InputSchema: schema})
	}
	return tools, nil
}
