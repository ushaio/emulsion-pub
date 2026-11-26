package mcp

// Editor MCP：把 TipTap 编辑器的实时读写交给外部 CLI Agent（Claude Code / Codex /
// opencode）。
//
// 与 zine / desktop 的关系：三者共用同一台协议机（见 zine_mcp.go 的 mcpScene），差别
// 只有场景说明、工具目录与执行落点。
//   - zine    → 影集跨页，走操作批次（校验 / 模拟 / 可撤销改动集）。
//   - desktop → 当前打开的那一篇文章，走 find/replace + 用户确认浮窗。
//   - editor  → 编辑器实例本身：读实时正文与格式状态、落笔、按枚举命令改格式。
//
// 这个目录**只**包含编辑器操作。导航、位置查询、可达性探测与联网检索都不在这里 ——
// 那些是 desktop 目录的职责（三份目录每轮一起注入，见
// services/agent/agent_runtime_service.go 的 externalMCPServers）。一个目录只回答
// 一件事，Agent 才不会为了「改个标题」先去点界面。
//
// 关于实现方式：格式操作直接调用编辑器命令（TipTap chain / ProseMirror command），
// 不再模拟点击真实工具栏。点击依赖工具栏此刻被渲染、按钮没被禁用、取色菜单要先展开；
// 命令是编辑器唯一的事实来源，作用范围与点按钮一致（当前选区），且不随 UI 结构变化。
//
// 关于编辑器种类：桌面里有三个编辑器包（Milkdown / TipTap / MoEditor），页面用哪个取决
// 于内容来源。工具目录不假设种类 —— 它只说「读格式、改格式」，由
// frontend/src/lib/editor/targets.ts 里的 adapter 决定底下是谁，能力不足时返回可读原因。
const (
	// EditorMCPEditorStatus 列出当前注册的编辑器目标及其能力。
	EditorMCPEditorStatus = "editor_status"
	// EditorMCPEditorOpenDocument 打开一篇 story / blog 并等到编辑器就绪。
	EditorMCPEditorOpenDocument = "editor_open_document"
	// EditorMCPEditorGetState 读实时正文、选区与块类型。
	EditorMCPEditorGetState = "editor_get_state"
	// EditorMCPEditorGetFormatState 读格式状态（块类型 / 标题级别 / mark / 对齐 /
	// 字号 / 字体 / 颜色 / 列表 / 引用 / 撤销栈）。
	EditorMCPEditorGetFormatState = "editor_get_format_state"
	// EditorMCPEditorSetContent 整体替换正文。
	EditorMCPEditorSetContent = "editor_set_content"
	// EditorMCPEditorTypeText 走文本输入通道打字（Markdown 输入规则会生效）。
	EditorMCPEditorTypeText = "editor_type_text"
	// EditorMCPEditorPressKey 走 keymap 发一次按键。
	EditorMCPEditorPressKey = "editor_press_key"
	// EditorMCPEditorSetSelection 把选区放到指定文档位置。
	EditorMCPEditorSetSelection = "editor_set_selection"
	// EditorMCPEditorApplyFormat 执行一条格式命令（mark / 块类型 / 对齐 / 列表 / 引用 /
	// 字号 / 字体 / 颜色 / 撤销 / 重做）。
	EditorMCPEditorApplyFormat = "editor_apply_format"
	// EditorMCPEditorListMetrics 读列表项的渲染度量（含 ::marker）。
	EditorMCPEditorListMetrics = "editor_list_metrics"
	// EditorMCPDraftGet 读一条已落盘的草稿。
	EditorMCPDraftGet = "draft_get"
	// EditorMCPDraftWaitSaved 等一次自动保存落地。
	EditorMCPDraftWaitSaved = "draft_wait_saved"
	// EditorMCPDraftRestore 把草稿快照写回 drafts.db。
	EditorMCPDraftRestore = "draft_restore"
	// EditorMCPEditorCompareDraft 比实时正文与落盘草稿是否一致。
	EditorMCPEditorCompareDraft = "editor_compare_draft"

	// EditorMCPServerName 是暴露给各 CLI 的 server 名（Claude Code 会拼成
	// mcp__editor__<tool>）。
	EditorMCPServerName = "editor"

	// EditorMCPToolCallPath 是回环桥上的工具调用入口。与 zine / desktop 取值相同，
	// 但挂在自己的监听与 token 上。
	EditorMCPToolCallPath = "/tools/call"
)

// EditorMCPTools returns the editor tool catalog. Order is stable: tools/list output is
// part of what the model sees, so it must not shuffle between turns.
func EditorMCPTools() []MCPTool {
	return catalogTools(catalogSceneEditor)
}

// EditorMCPToolNames returns the catalog's names, for CLI allow-lists.
func EditorMCPToolNames() []string {
	tools := EditorMCPTools()
	names := make([]string, 0, len(tools))
	for _, tool := range tools {
		names = append(names, tool.Name)
	}
	return names
}

// IsEditorMCPTool reports whether a tool name belongs to this server. The app bridge
// refuses anything else before the request reaches the frontend.
func IsEditorMCPTool(name string) bool {
	for _, tool := range EditorMCPTools() {
		if tool.Name == name {
			return true
		}
	}
	return false
}

// editorMCPScene 描述 editor 场景。文案同样构成对 Agent 可见的界面。
func editorMCPScene() mcpScene {
	return mcpScene{
		serverName:         "emulsion-editor",
		instructions:       catalogInstructions(catalogSceneEditor),
		tools:              EditorMCPTools,
		toolCallPath:       EditorMCPToolCallPath,
		bridgeLabel:        "Editor MCP",
		unavailableMessage: "editor tools are unavailable: the Emulsion desktop app is not reachable",
		toolErrorFallback:  "editor tool call failed",
	}
}

// NewEditorMCPStdioServer 用 editor 场景配置建一台 stdio MCP 服务：协议部分与
// zine / desktop 完全相同，工具执行由运行中的应用转交前端。
func NewEditorMCPStdioServer(client MCPToolClient) *MCPStdioServer {
	return &MCPStdioServer{client: client, scene: editorMCPScene()}
}

// NewEditorMCPHTTPClient 建 editor 场景的回环客户端；超时与体积上限与另两个场景一致。
func NewEditorMCPHTTPClient(baseURL, token string) *MCPHTTPClient {
	return newMCPHTTPClient(baseURL, token, editorMCPScene())
}
