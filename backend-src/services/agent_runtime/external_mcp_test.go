package agent_runtime

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// zineMCPFixture 是桌面注入的那种 MCP server 定义：命令含 Windows 反斜杠、参数、环境变量。
func zineMCPFixture(dir string) ExternalMCPServer {
	return ExternalMCPServer{
		Name:    "zine",
		Command: filepath.Join(dir, "Emulsion App", "emulsion.exe"),
		Args:    []string{"--zine-mcp"},
		Env: map[string]string{
			"EMULSION_ZINE_MCP_URL":   "http://127.0.0.1:63575",
			"EMULSION_ZINE_MCP_TOKEN": "deadbeef",
		},
		Tools: []string{"zine_read_spread", "zine_submit_operations"},
	}
}

func TestPrepareExternalMCPWithoutServersAddsNothing(t *testing.T) {
	args, cleanup, err := prepareExternalMCP(ExternalOptions{Kind: ExternalKindClaudeCode})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	defer cleanup()
	if len(args) != 0 {
		t.Fatalf("expected no args, got %v", args)
	}
}

func TestCodexMCPSerializesApplicationDataRoot(t *testing.T) {
	server := zineMCPFixture(t.TempDir())
	root := filepath.Join(t.TempDir(), "个人 数据")
	server.Env["EMULSION_DATA_DIR"] = root
	args, cleanup, err := prepareCodexMCPArgs([]ExternalMCPServer{server})
	if err != nil {
		t.Fatal(err)
	}
	defer cleanup()
	want := `"EMULSION_DATA_DIR"=` + tomlString(root)
	if !strings.Contains(strings.Join(args, "\n"), want) {
		t.Fatalf("explicit MCP root missing from Codex configuration: %v", args)
	}
}

// prepareExternalMCP 对未知预设必须报错：多一种预设而忘记接线时不能静默丢弃场景能力。
func TestPrepareExternalMCPRejectsUnknownKind(t *testing.T) {
	_, _, err := prepareExternalMCP(ExternalOptions{
		Kind:       "some-new-cli",
		MCPServers: []ExternalMCPServer{zineMCPFixture(t.TempDir())},
	})
	if err == nil {
		t.Fatal("expected an error for an unknown preset")
	}
}

func TestPrepareExternalMCPClaudeWritesConfigAndAllowsTools(t *testing.T) {
	server := zineMCPFixture(t.TempDir())
	args, cleanup, err := prepareExternalMCP(ExternalOptions{
		Kind:       ExternalKindClaudeCode,
		MCPServers: []ExternalMCPServer{server},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(args) < 3 || !strings.HasPrefix(args[0], "--mcp-config=") {
		t.Fatalf("expected --mcp-config first, got %v", args)
	}
	if args[1] != "--strict-mcp-config" {
		t.Fatalf("expected --strict-mcp-config, got %v", args)
	}
	// 逐条授权：非交互模式下未授权的 MCP 工具会直接失败。
	for _, tool := range server.Tools {
		want := "--allowedTools=mcp__zine__" + tool
		if !containsArg(args, want) {
			t.Fatalf("missing %s in %v", want, args)
		}
	}
	// 所有 flag 都必须是单值形式：可变参数写法会把 prompt 一起吃掉。
	for _, arg := range args {
		if arg == "--allowedTools" || arg == "--mcp-config" {
			t.Fatalf("flag %q must be passed as --flag=value", arg)
		}
	}

	path := strings.TrimPrefix(args[0], "--mcp-config=")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read generated config: %v", err)
	}
	var payload struct {
		MCPServers map[string]struct {
			Command string            `json:"command"`
			Args    []string          `json:"args"`
			Env     map[string]string `json:"env"`
		} `json:"mcpServers"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		t.Fatalf("generated config is not valid JSON: %v", err)
	}
	entry, ok := payload.MCPServers["zine"]
	if !ok {
		t.Fatalf("generated config has no zine server: %s", raw)
	}
	if entry.Command != server.Command || len(entry.Args) != 1 || entry.Args[0] != "--zine-mcp" {
		t.Fatalf("unexpected server entry: %+v", entry)
	}
	if entry.Env["EMULSION_ZINE_MCP_TOKEN"] != "deadbeef" {
		t.Fatalf("env not passed through: %+v", entry.Env)
	}

	cleanup()
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("cleanup left the temp config behind: %v", err)
	}
}

func TestPrepareExternalMCPClaudeAllowsWholeServerWithoutToolList(t *testing.T) {
	server := zineMCPFixture(t.TempDir())
	server.Tools = nil
	args, cleanup, err := prepareExternalMCP(ExternalOptions{
		Kind:       ExternalKindClaudeCode,
		MCPServers: []ExternalMCPServer{server},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	defer cleanup()
	if !containsArg(args, "--allowedTools=mcp__zine") {
		t.Fatalf("expected server-level allowance, got %v", args)
	}
}

func TestPrepareExternalMCPCodexUsesTOMLOverrides(t *testing.T) {
	server := zineMCPFixture(t.TempDir())
	args, _, err := prepareExternalMCP(ExternalOptions{
		Kind:       ExternalKindCodex,
		MCPServers: []ExternalMCPServer{server},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	joined := strings.Join(args, " ")
	// 反斜杠必须被转义成 TOML 基本字符串里的 \\，否则 codex 解析出的路径是错的。
	escaped := strings.ReplaceAll(server.Command, `\`, `\\`)
	if !strings.Contains(joined, "mcp_servers.zine.command=\""+escaped+"\"") {
		t.Fatalf("command override missing or unescaped: %v", args)
	}
	if !strings.Contains(joined, `mcp_servers.zine.args=["--zine-mcp"]`) {
		t.Fatalf("args override missing: %v", args)
	}
	// env 用带引号的键（TOML 里永远合法），值也必须转义。
	if !strings.Contains(joined, `mcp_servers.zine.env={"EMULSION_ZINE_MCP_TOKEN"="deadbeef"`) {
		t.Fatalf("env override missing: %v", args)
	}
	// -c 的值必须是独立一段，不能和 key 挤在同一个参数里。
	for index, arg := range args {
		if arg != "-c" {
			continue
		}
		if index+1 >= len(args) || !strings.Contains(args[index+1], "=") {
			t.Fatalf("-c without a key=value argument: %v", args)
		}
	}
}

func TestPrepareExternalMCPOpenCodeWritesWorkspaceConfig(t *testing.T) {
	workspace := t.TempDir()
	server := zineMCPFixture(t.TempDir())
	args, _, err := prepareExternalMCP(ExternalOptions{
		Kind:          ExternalKindOpenCode,
		WorkspaceRoot: workspace,
		MCPServers:    []ExternalMCPServer{server},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(args) != 0 {
		t.Fatalf("opencode needs no extra argv, got %v", args)
	}
	raw, err := os.ReadFile(filepath.Join(workspace, "opencode.json"))
	if err != nil {
		t.Fatalf("read opencode config: %v", err)
	}
	var payload struct {
		MCP map[string]struct {
			Type        string            `json:"type"`
			Command     []string          `json:"command"`
			Environment map[string]string `json:"environment"`
			Enabled     bool              `json:"enabled"`
		} `json:"mcp"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		t.Fatalf("opencode config is not valid JSON: %v", err)
	}
	entry, ok := payload.MCP["zine"]
	if !ok {
		t.Fatalf("opencode config has no zine server: %s", raw)
	}
	if entry.Type != "local" || !entry.Enabled {
		t.Fatalf("unexpected opencode entry: %+v", entry)
	}
	if len(entry.Command) != 2 || entry.Command[0] != server.Command || entry.Command[1] != "--zine-mcp" {
		t.Fatalf("opencode command must be executable + args: %+v", entry.Command)
	}
	if entry.Environment["EMULSION_ZINE_MCP_URL"] != "http://127.0.0.1:63575" {
		t.Fatalf("opencode env missing: %+v", entry.Environment)
	}
}

func TestPrepareExternalMCPOpenCodeNeedsWorkspace(t *testing.T) {
	_, _, err := prepareExternalMCP(ExternalOptions{
		Kind:       ExternalKindOpenCode,
		MCPServers: []ExternalMCPServer{zineMCPFixture(t.TempDir())},
	})
	if err == nil {
		t.Fatal("expected an error without a workspace root")
	}
}

func TestUsableExternalMCPServersSkipsIncompleteEntries(t *testing.T) {
	usable := usableExternalMCPServers([]ExternalMCPServer{
		{Name: "", Command: "x"},
		{Name: "y", Command: ""},
		{Name: "z", Command: "x"},
	})
	if len(usable) != 1 || usable[0].Name != "z" {
		t.Fatalf("unexpected usable set: %+v", usable)
	}
}

func containsArg(args []string, want string) bool {
	for _, arg := range args {
		if arg == want {
			return true
		}
	}
	return false
}
