package agent_extensions

import "testing"

// 期望值由渲染层同一个算法（renderer/src/lib/agent/extensions.ts 的
// buildAgentMcpToolName）在 node 里算出来：两边若漂移，这里先红。
func TestMCPToolExposedNameMatchesRenderer(t *testing.T) {
	cases := []struct {
		serverID string
		toolName string
		want     string
	}{
		{"srv1", "search_notes", "mcp_srv1_search_notes"},
		{"a-very-long-server-identifier-here", "a-very-long-tool-name-that-needs-truncation", "mcp_a-very-long-serv_a-very-long-tool-name-th_e6fd792d"},
		{"工具服", "读文件", "mcp_server_tool"},
		{"", "", "mcp_server_tool"},
		{"srv.1", "tool/with spaces", "mcp_srv_1_tool_with_spaces"},
	}
	for _, tc := range cases {
		if got := MCPToolExposedName(tc.serverID, tc.toolName); got != tc.want {
			t.Fatalf("MCPToolExposedName(%q, %q) = %q, want %q", tc.serverID, tc.toolName, got, tc.want)
		}
	}
}

func TestMCPToolExposedNameIsStable(t *testing.T) {
	name := MCPToolExposedName("srv1", "search_notes")
	if again := MCPToolExposedName("srv1", "search_notes"); again != name {
		t.Fatalf("同名输入得到不同结果: %q vs %q", name, again)
	}
	if len(MCPToolExposedName("server-identifier-that-is-quite-long", "tool-name-that-is-also-quite-long-for-truncation")) > 64 {
		t.Fatalf("工具名超过 64 字符上限")
	}
}
