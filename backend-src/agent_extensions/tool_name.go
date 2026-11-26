package agent_extensions

// 外部 Agent 看到的 MCP 工具名。
//
// 渲染层给内建模型注册同一个用户的 MCP 工具时用的是 buildAgentMcpToolName
// （renderer/src/lib/agent/extensions.ts），算法必须逐字一致：否则同一个 server 的同一个
// 工具，在内建 Agent 里叫 mcp_xxx_yyy、在 Claude Code 里叫 mcp_xxx_yyy_2，用户的提示词
// 与历史记录就会指向两个不同的名字。因此这里复刻那套算法（含 FNV-1a 哈希与截断规则），
// 并用 agent_extensions/tool_name_test.go 钉住 JS 侧算出来的样例值。

import (
	"fmt"
	"regexp"
	"strings"
)

var (
	mcpToolNameUnsafe       = regexp.MustCompile(`[^a-zA-Z0-9_-]+`)
	mcpToolNameEdgeUnderscore = regexp.MustCompile(`^_+|_+$`)
)

// MCPToolExposedName 把 {serverID, toolName} 折成一个对外工具名。
func MCPToolExposedName(serverID, toolName string) string {
	sanitize := func(value string) string {
		return mcpToolNameEdgeUnderscore.ReplaceAllString(
			mcpToolNameUnsafe.ReplaceAllString(strings.TrimSpace(value), "_"),
			"",
		)
	}
	server := sanitize(serverID)
	if server == "" {
		server = "server"
	}
	tool := sanitize(toolName)
	if tool == "" {
		tool = "tool"
	}
	base := "mcp_" + server + "_" + tool
	// 名字来自 ASCII 清洗，因此按字节截断与 JS 的 slice 等价。
	if len(base) <= 64 {
		return base
	}
	truncated := "mcp_" + clamp(server, 16) + "_" + clamp(tool, 24) + "_" + mcpToolNameHash(serverID+"::"+toolName)
	if len(truncated) > 64 {
		truncated = truncated[:64]
	}
	return truncated
}

func clamp(value string, limit int) string {
	if len(value) <= limit {
		return value
	}
	return value[:limit]
}

// mcpToolNameHash 是 FNV-1a 32 位，按 UTF-16 码元喂入 —— 与 JS 的 charCodeAt 同一口径，
// 这样带中文的 server id 也能算出同样的后缀。
func mcpToolNameHash(value string) string {
	var hash uint32 = 0x811c9dc5
	for _, r := range value {
		if r <= 0xFFFF {
			hash ^= uint32(r)
			hash *= 0x01000193
			continue
		}
		code := uint32(r) - 0x10000
		hash ^= 0xD800 + (code >> 10)
		hash *= 0x01000193
		hash ^= 0xDC00 + (code & 0x3FF)
		hash *= 0x01000193
	}
	return fmt.Sprintf("%08x", hash)
}
