package mcp

import "encoding/json"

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

// editorMCPTargetProperties 是编辑器类工具共用的目标定位字段。省略则作用于最近
// 注册的那个编辑器目标；story 与 blog 可能同时挂载（页签切换时保留实例），所以
// 明确指定两个字段是确定性行为的前提。
const editorMCPTargetProperties = `"documentId":{"type":"string","description":"Editor target id. Omit to use the most recently registered target."},` +
	`"documentKind":{"type":"string","enum":["story","blog"],"description":"Editor kind. Pass together with documentId for deterministic targeting."}`

// editorMCPInstructions 会随 initialize 一起交给外部 Agent。它是场景说明而不是
// 工作流：先说清「你能碰到什么」，再说清「哪些动作没有二次确认」。本场景同时挂着
// desktop server，所以这段文案就是唯一的仲裁规则。
const editorMCPInstructions = `This desktop capability controls the live rich-text editor mounted in the app. It is one of several capabilities that may be attached in the same turn: the article (desktop) and zine tools can be present too, and the editor tools only work while an editor is actually mounted — if none is, they say so and you should ask the user to open the article or blog they mean.

The write channels are not interchangeable, so pick by what the user asked for:
- page_apply_edit (desktop server) rewrites the article body after the user reviews a word-level diff. Use it when the job is "rewrite / polish / shorten this text". The tool call is the confirmation step and the app still lets the user cancel.
- zine_submit_operations (zine server) changes a zine spread as one undoable batch. Use it only for zine layout work.
- The editor tools act on the live editor. There is NO per-call confirmation, so treat every mutating call as already committed, and verify with editor_get_state afterwards.

Which one to use:
- A request about the text itself ("tighten this paragraph", "add an opening", "polish the whole piece") → page_apply_edit.
- A request about zine layout (pages, photo slots, spreads) → the zine tools.
- A request about structure or formatting ("make this an H2", "bold the selection", "these lines should be a list", "set the body text to 18px") → editor_set_selection then editor_apply_format. Do not rewrite the whole body to change one attribute.

The tools:
- editor_status: which editor targets exist, their kind (milkdown / tiptap), and which formatting capabilities each one supports. Read this first — a capability that is false cannot be used on that target.
- editor_get_state: live body, format (markdown or html), structured JSON, selection and block type. Read it to find the positions editor_set_selection needs.
- editor_get_format_state: the document's formatting as the editor sees it — heading level, inline marks, alignment, font size, font family, text and background colour, list/quote membership, availability of undo/redo. Read this instead of guessing what the toolbar would show.
- editor_set_selection: place the selection before applying formatting. Formatting commands act on the current selection, exactly like the toolbar.
- editor_apply_format: one command from a closed vocabulary — toggleMark (bold/italic/underline/strike/code), setParagraph, setHeading (level 1-6), setAlign, toggleList (bulletList/orderedList), toggleBlockquote, clearFormatting, setFontSize, setFontFamily, setTextColor, setBackgroundColor, undo, redo. Anything outside this vocabulary must be reported to the user, not approximated.
- editor_set_content: replace the whole body in one call. Pass Markdown when the target's format is markdown, HTML when it is html — read editor_get_state first.
- editor_type_text / editor_press_key: drive the editor the way a person would, so Markdown input rules and keymaps run. Prefer editor_apply_format for formatting: it states intent explicitly and does not depend on keymaps.
- editor_list_metrics: computed font size of list items and their ::marker. That is a rendering question, so it cannot be answered from the document model.
- draft_get / draft_wait_saved / draft_restore / editor_compare_draft: inspect and repair persisted drafts. draft_restore overwrites drafts.db with no confirmation.

After a formatting call, read editor_get_format_state again to confirm the change landed rather than assuming it did.`

// EditorMCPTools returns the editor tool catalog. Order is stable: tools/list output is
// part of what the model sees, so it must not shuffle between turns.
func EditorMCPTools() []MCPTool {
	return []MCPTool{
		{
			Name: EditorMCPEditorStatus,
			Description: "List the editor targets currently mounted in the app, most recently registered first, most recent last read as active. " +
				"Each entry reports its kind (milkdown / tiptap) and a capability map: a false capability means that target cannot do it, so check before calling. " +
				"Story and blog tabs both stay mounted while hidden, so read this before targeting an editor by id.",
			InputSchema: json.RawMessage(`{"type":"object","properties":{},"additionalProperties":false}`),
		},
		{
			Name: EditorMCPEditorOpenDocument,
			Description: "Open a story or blog in the editor and wait until its target is ready. " +
				"The local draft is loaded by default; pass source \"database\" to ignore it. Returns the target descriptor (with its capabilities) and the resulting editor body.",
			InputSchema: json.RawMessage(`{"type":"object","properties":{` +
				`"documentId":{"type":"string","description":"Story or blog id."},` +
				`"documentKind":{"type":"string","enum":["story","blog"]},` +
				`"source":{"type":"string","enum":["draft","database"],"description":"Load the local draft (default) or the stored document."}` +
				`},"required":["documentId","documentKind"],"additionalProperties":false}`),
		},
		{
			Name: EditorMCPEditorGetState,
			Description: "Read the live editor: its body, the body's format (markdown or html), the structured JSON when the editor exposes it, " +
				"the current selection (from/to/anchor/head), block type and active marks. " +
				"Read it to find the positions editor_set_selection needs, and again after a write to confirm what actually changed.",
			InputSchema: json.RawMessage(`{"type":"object","properties":{` + editorMCPTargetProperties + `},"additionalProperties":false}`),
		},
		{
			Name: EditorMCPEditorGetFormatState,
			Description: "Read the document's formatting as the editor sees it: block type, heading level, active inline marks, alignment, " +
				"font size, font family, text colour, background colour, list/quote membership, and whether undo/redo are available. " +
				"Unlike poking at the rendered toolbar, this comes from the editor itself, so it is correct even when the toolbar is hidden or collapsed. " +
				"The result names the editor kind so you can tell which editor answered.",
			InputSchema: json.RawMessage(`{"type":"object","properties":{` + editorMCPTargetProperties + `},"additionalProperties":false}`),
		},
		{
			Name: EditorMCPEditorSetContent,
			Description: "Replace the whole body of the target editor in one call. Read editor_get_state first to learn whether the target expects " +
				"Markdown or HTML, and to keep any part of the current body you need. " +
				"This is a committed write with no confirmation step.",
			InputSchema: json.RawMessage(`{"type":"object","properties":{` + editorMCPTargetProperties + `,` +
				`"content":{"type":"string","description":"New body, in the target's format as reported by editor_get_state."}` +
				`},"required":["content"],"additionalProperties":false}`),
		},
		{
			Name: EditorMCPEditorTypeText,
			Description: "Type text through the editor's text-input handlers, so Markdown input rules run where the editor supports them " +
				"(a leading \"## \" becomes a heading, \"- \" a list item). " +
				"Use it instead of set_content when the resulting block structure should come from the editor itself.",
			InputSchema: json.RawMessage(`{"type":"object","properties":{` + editorMCPTargetProperties + `,` +
				`"text":{"type":"string","description":"Text to type at the current selection."}` +
				`},"required":["text"],"additionalProperties":false}`),
		},
		{
			Name: EditorMCPEditorPressKey,
			Description: "Send one key through the editor keymap — Enter, Backspace, Tab, arrows or a shortcut such as Ctrl+B. " +
				"Pass a structured event ({key, code, ctrlKey, altKey, shiftKey, metaKey}); do not fold modifiers into the key string. " +
				"Prefer editor_apply_format for formatting: it is explicit about intent and does not depend on keymap behaviour.",
			InputSchema: json.RawMessage(`{"type":"object","properties":{` + editorMCPTargetProperties + `,` +
				`"key":{"type":"string","description":"Key value, e.g. b or Enter."},` +
				`"code":{"type":"string","description":"Physical key code, e.g. KeyB. Needed by shortcuts that read event.code."},` +
				`"ctrlKey":{"type":"boolean"},"altKey":{"type":"boolean"},"shiftKey":{"type":"boolean"},"metaKey":{"type":"boolean"}` +
				`},"required":["key"],"additionalProperties":false}`),
		},
		{
			Name: EditorMCPEditorSetSelection,
			Description: "Place the editor selection at a document position. Positions must be positive integers; omit `to` for a collapsed caret. " +
				"Formatting commands act on this selection, so place it before calling editor_apply_format. Read editor_get_state to get the positions you need.",
			InputSchema: json.RawMessage(`{"type":"object","properties":{` + editorMCPTargetProperties + `,` +
				`"from":{"type":"integer","minimum":1},"to":{"type":"integer","minimum":1,"description":"Selection end; omit to collapse the selection."}` +
				`},"required":["from"],"additionalProperties":false}`),
		},
		{
			Name: EditorMCPEditorApplyFormat,
			Description: "Run exactly one formatting command on the current selection. It goes straight to the editor's own command layer, " +
				"so it works whether or not the toolbar is visible and does not depend on clicking rendered controls. " +
				"Pass `command` plus its own field: " +
				"`toggleMark` with `mark` (bold | italic | underline | strike | code); " +
				"`setParagraph`; `setHeading` with `level` (1-6); " +
				"`setAlign` with `align` (left | center | right); " +
				"`toggleList` with `list` (bulletList | orderedList); `toggleBlockquote`; `clearFormatting`; " +
				"`setFontSize` / `setFontFamily` with `value` (omit or null to clear); " +
				"`setTextColor` / `setBackgroundColor` with `value` (hex, or null to clear); `undo`; `redo`. " +
				"Returns the applied command plus the resulting format state, or a failure with a reason " +
				"(no selection, unsupported block, nothing to undo). There is no confirmation step.",
			InputSchema: json.RawMessage(`{"type":"object","properties":{` + editorMCPTargetProperties + `,` +
				`"command":{"type":"string","enum":["toggleMark","setParagraph","setHeading","setAlign","toggleList","toggleBlockquote","clearFormatting","setFontSize","setFontFamily","setTextColor","setBackgroundColor","undo","redo"]},` +
				`"mark":{"type":"string","enum":["bold","italic","underline","strike","code"],"description":"Required for toggleMark."},` +
				`"level":{"type":"integer","minimum":1,"maximum":6,"description":"Required for setHeading."},` +
				`"align":{"type":"string","enum":["left","center","right"],"description":"Required for setAlign."},` +
				`"list":{"type":"string","enum":["bulletList","orderedList"],"description":"Required for toggleList."},` +
				`"value":{"type":["string","null"],"description":"Font size, font family, or colour (#rrggbb). Null clears the attribute. Required for setFontSize / setFontFamily / setTextColor / setBackgroundColor."}` +
				`},"required":["command"],"additionalProperties":false}`),
		},
		{
			Name: EditorMCPEditorListMetrics,
			Description: "Read every list item's text, list type and depth together with the computed font size and family of the rendered item and its ::marker. " +
				"Use it when the request is about list numbering or bullet styling — that is a rendering question, so it cannot be answered from the document model alone.",
			InputSchema: json.RawMessage(`{"type":"object","properties":{` + editorMCPTargetProperties + `},"additionalProperties":false}`),
		},
		{
			Name: EditorMCPDraftGet,
			Description: "Read a persisted draft from the local drafts database by key, e.g. story_editor_<id> or blog_draft_<id>. " +
				"The returned `data` is the complete restore payload: keep it if you are about to do something destructive.",
			InputSchema: json.RawMessage(`{"type":"object","properties":{` +
				`"key":{"type":"string","description":"Draft key, e.g. story_editor_<storyId> or blog_draft_<blogId>."}` +
				`},"required":["key"],"additionalProperties":false}`),
		},
		{
			Name: EditorMCPDraftWaitSaved,
			Description: "Wait until a draft autosave has a savedAt newer than the baseline you pass (from a previous draft_get). Timeout is capped at 30 seconds (default 5). " +
				"Use it to confirm the editor really persisted a change before reporting success.",
			InputSchema: json.RawMessage(`{"type":"object","properties":{` +
				`"key":{"type":"string"},` +
				`"afterSavedAt":{"type":"integer","minimum":0,"description":"The savedAt value from the last draft_get."},` +
				`"timeoutMs":{"type":"integer","minimum":100,"maximum":30000}` +
				`},"required":["key","afterSavedAt"],"additionalProperties":false}`),
		},
		{
			Name: EditorMCPDraftRestore,
			Description: "Write a complete draft snapshot back to the local drafts database. Pass the whole `data` object a previous draft_get returned — a partial payload corrupts the draft. " +
				"There is no confirmation step, so only use it to undo a change you made yourself.",
			InputSchema: json.RawMessage(`{"type":"object","properties":{` +
				`"key":{"type":"string"},` +
				`"data":{"type":"object","description":"The complete data object previously returned by draft_get.","additionalProperties":true}` +
				`},"required":["key","data"],"additionalProperties":false}`),
		},
		{
			Name: EditorMCPEditorCompareDraft,
			Description: "Compare the live editor body with the persisted draft for one key: returns both sides plus content/json equality flags " +
				"(JSON compared structurally, ignoring object key order). Use it to verify that an edit reached drafts.db, not just the editor.",
			InputSchema: json.RawMessage(`{"type":"object","properties":{` + editorMCPTargetProperties + `,` +
				`"key":{"type":"string"}` +
				`},"required":["key"],"additionalProperties":false}`),
		},
	}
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
		instructions:       editorMCPInstructions,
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
