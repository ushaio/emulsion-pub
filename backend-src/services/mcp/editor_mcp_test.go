package mcp

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

// editor 目录只做**编辑器操作**：状态、读正文与格式、落笔、选区、格式命令、
// 列表度量，以及草稿库的读 / 等保存 / 恢复 / 比对。导航、位置查询、可达性探测与
// 联网检索刻意不在这里 —— 那是 desktop 场景的职责，而 editor 场景会同时注入
// desktop。这条断言就是「目录不膨胀」的守门人。
func TestEditorMCPToolCatalogIsStable(t *testing.T) {
	want := []string{
		EditorMCPEditorStatus,
		EditorMCPEditorOpenDocument,
		EditorMCPEditorGetState,
		EditorMCPEditorGetFormatState,
		EditorMCPEditorSetContent,
		EditorMCPEditorTypeText,
		EditorMCPEditorPressKey,
		EditorMCPEditorSetSelection,
		EditorMCPEditorApplyFormat,
		EditorMCPEditorListMetrics,
		EditorMCPDraftGet,
		EditorMCPDraftWaitSaved,
		EditorMCPDraftRestore,
		EditorMCPEditorCompareDraft,
	}
	tools := EditorMCPTools()
	if len(tools) != len(want) {
		t.Fatalf("expected %d editor tools, got %d: %v", len(want), len(tools), EditorMCPToolNames())
	}
	for index, name := range want {
		if tools[index].Name != name {
			t.Fatalf("tool %d = %q, want %q", index, tools[index].Name, name)
		}
		if !json.Valid(tools[index].InputSchema) {
			t.Fatalf("%s carries an invalid JSON schema: %s", name, tools[index].InputSchema)
		}
		if strings.TrimSpace(tools[index].Description) == "" {
			t.Fatalf("%s must describe itself; the model only sees this text", name)
		}
	}
	if names := EditorMCPToolNames(); len(names) != len(want) {
		t.Fatalf("EditorMCPToolNames() = %v", names)
	}
}

// 非编辑器职责的工具不能混进来：它们是 desktop 场景的，重复出现会让「这一轮该用哪
// 条写通道」变成看模型碰巧挑中了谁。
func TestEditorMCPCatalogExcludesNonEditorTools(t *testing.T) {
	forbidden := []string{
		"emulsion_status",
		"app_navigate",
		"app_location",
		"editor_focus",
		"web_search",
		"decide",
		"ops_read_radar",
		"ops_add_link",
		"photos_context",
		"article_propose_draft",
		"page_read_context",
		"page_apply_edit",
		// 这些是「模拟点击真实工具栏」的旧工具，已由 editor_apply_format 取代。
		"editor_toolbar_state",
		"editor_toolbar_click",
		"editor_toolbar_select",
		"editor_toolbar_color",
	}
	for _, name := range forbidden {
		if IsEditorMCPTool(name) {
			t.Fatalf("%q must not be part of the editor catalog", name)
		}
	}
}

// 每个工具都声明成闭合对象：多传字段应当在协议层就被拒。
func TestEditorMCPToolSchemasAreClosedObjects(t *testing.T) {
	for _, tool := range EditorMCPTools() {
		schema := string(tool.InputSchema)
		if !strings.Contains(schema, `"type":"object"`) {
			t.Fatalf("%s is not an object schema: %s", tool.Name, schema)
		}
		if !strings.Contains(schema, `"additionalProperties":false`) {
			t.Fatalf("%s must close its schema: %s", tool.Name, schema)
		}
	}
}

// 会改动文档或落盘的工具必须说明它们受 Agent 业务权限档位约束，不能写成「直接提交」，
// 否则模型会把等待审批 / 只读拒绝误当成已经落盘。
func TestEditorMCPMutatingToolsDisclosePermissionBehavior(t *testing.T) {
	committing := map[string]string{
		EditorMCPEditorSetContent:  "writes only after the user confirms",
		EditorMCPDraftRestore:      "follows the Agent permission mode",
		EditorMCPEditorApplyFormat: "asks the user first in confirm mode",
	}
	byName := map[string]MCPTool{}
	for _, tool := range EditorMCPTools() {
		byName[tool.Name] = tool
	}
	for name, phrase := range committing {
		tool, ok := byName[name]
		if !ok {
			t.Fatalf("missing tool %s", name)
		}
		if !strings.Contains(tool.Description, phrase) {
			t.Fatalf("%s must state its permission behavior: %s", name, tool.Description)
		}
	}
}

// editor_apply_format 的命令词汇表必须与前端 targets.ts 的 EditorFormatCommand 一致：
// 枚举里少一项，模型就会收到「未知的格式命令」；多一项，前端会静默拒绝。
func TestEditorMCPApplyFormatVocabularyMatchesTheFrontend(t *testing.T) {
	var schema string
	for _, tool := range EditorMCPTools() {
		if tool.Name == EditorMCPEditorApplyFormat {
			schema = string(tool.InputSchema)
		}
	}
	if schema == "" {
		t.Fatal("editor_apply_format is missing from the catalog")
	}
	commands := []string{
		"toggleMark", "setParagraph", "setHeading", "setAlign", "toggleList",
		"toggleBlockquote", "clearFormatting", "setFontSize", "setFontFamily",
		"setTextColor", "setBackgroundColor", "undo", "redo",
	}
	for _, command := range commands {
		if !strings.Contains(schema, `"`+command+`"`) {
			t.Fatalf("apply-format schema is missing command %q", command)
		}
	}
	marks := []string{"bold", "italic", "underline", "strike", "code"}
	for _, mark := range marks {
		if !strings.Contains(schema, `"`+mark+`"`) {
			t.Fatalf("apply-format schema is missing mark %q", mark)
		}
	}
	for _, align := range []string{"left", "center", "right"} {
		if !strings.Contains(schema, `"`+align+`"`) {
			t.Fatalf("apply-format schema is missing align %q", align)
		}
	}
	for _, list := range []string{"bulletList", "orderedList"} {
		if !strings.Contains(schema, `"`+list+`"`) {
			t.Fatalf("apply-format schema is missing list %q", list)
		}
	}
}

// 三个场景互不越界：editor 桥只放行 editor 工具。
func TestIsEditorMCPToolSeparatesTheScenes(t *testing.T) {
	if !IsEditorMCPTool(EditorMCPEditorGetFormatState) {
		t.Fatal("editor_get_format_state must be accepted by the editor server")
	}
	if IsEditorMCPTool(ZineMCPReadSpread) {
		t.Fatal("a zine tool must not be accepted by the editor server")
	}
	if IsEditorMCPTool(DesktopMCPPageReadContext) {
		t.Fatal("a desktop tool must not be accepted by the editor server")
	}
	if IsZineMCPTool(EditorMCPEditorGetFormatState) || IsDesktopMCPTool(EditorMCPEditorGetFormatState) {
		t.Fatal("an editor tool must not be accepted by the other servers")
	}
}

// editor 场景的 initialize / tools/list 必须报自己的名字与说明，而不是 zine 或 desktop 的。
func TestEditorMCPStdioServesItsOwnScene(t *testing.T) {
	client := &fakeZineMCPClient{payload: json.RawMessage(`{"ok":true,"data":{}}`)}
	server := NewEditorMCPStdioServer(client)
	input := strings.Join([]string{
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}`,
		`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`,
		`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"editor_status","arguments":{}}}`,
	}, "\n") + "\n"

	var out strings.Builder
	if err := server.Serve(context.Background(), strings.NewReader(input), &out); err != nil {
		t.Fatalf("Serve failed: %v", err)
	}
	decoder := json.NewDecoder(strings.NewReader(out.String()))

	var init struct {
		Result struct {
			ServerInfo struct {
				Name string `json:"name"`
			} `json:"serverInfo"`
			Instructions string `json:"instructions"`
		} `json:"result"`
	}
	if err := decoder.Decode(&init); err != nil {
		t.Fatalf("decode initialize: %v", err)
	}
	if init.Result.ServerInfo.Name != "emulsion-editor" {
		t.Fatalf("serverInfo.name = %q", init.Result.ServerInfo.Name)
	}
	// 场景说明必须讲清两条写通道的分工，并点名编辑器工具 —— 这是 Agent 唯一的仲裁依据。
	for _, phrase := range []string{"page_apply_edit", "editor_apply_format", "editor_get_format_state"} {
		if !strings.Contains(init.Result.Instructions, phrase) {
			t.Fatalf("instructions must mention %q: %s", phrase, init.Result.Instructions)
		}
	}

	var list struct {
		Result struct {
			Tools []struct {
				Name string `json:"name"`
			} `json:"tools"`
		} `json:"result"`
	}
	if err := decoder.Decode(&list); err != nil {
		t.Fatalf("decode tools/list: %v", err)
	}
	if len(list.Result.Tools) != len(EditorMCPTools()) {
		t.Fatalf("tools/list returned %d tools", len(list.Result.Tools))
	}

	var call struct {
		Result struct {
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	if err := decoder.Decode(&call); err != nil {
		t.Fatalf("decode tools/call: %v", err)
	}
	if call.Result.IsError {
		t.Fatal("a successful tool payload must not be reported as isError")
	}
}
