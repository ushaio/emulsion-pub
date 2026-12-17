/**
 * 编辑器直控工具：内建模型与外部 CLI 共用同一条执行管线。
 *
 * 外部 CLI 走 editor MCP（stdio → 回环 HTTP → `editor:mcp:request`），内建模型没有
 * 事件可等，所以这里直接调用同一个执行体（`executeEditorMcpTool`）。工具名、入参与
 * 返回结构必须与 `services/mcp/editor_mcp.go` 的目录保持一致。
 *
 * 这些工具作用在「当前挂载的编辑器实例」上。业务写入受 Agent 权限档位约束
 * （只读拒绝 / 用户确认等待审批 / 完全访问直接执行）；改正文请优先用
 * `page_apply_edit`（有差异确认），格式 / 选区 / 实时状态才走这里。没有编辑器
 * 打开时工具会回一句可读的原因，或者用 editor_open_document 让应用打开一篇。
 */
import type { EditorAiRuntimeTool } from '@mo-gallery/ai-agent'
import { executeEditorMcpTool } from '@/lib/editor/mcp-bridge'
import { hasEditorTarget } from '@/lib/editor/targets'

export const EDITOR_STATUS_TOOL = 'editor_status'
export const EDITOR_OPEN_DOCUMENT_TOOL = 'editor_open_document'
export const EDITOR_GET_STATE_TOOL = 'editor_get_state'
export const EDITOR_GET_FORMAT_STATE_TOOL = 'editor_get_format_state'
export const EDITOR_SET_CONTENT_TOOL = 'editor_set_content'
export const EDITOR_TYPE_TEXT_TOOL = 'editor_type_text'
export const EDITOR_PRESS_KEY_TOOL = 'editor_press_key'
export const EDITOR_SET_SELECTION_TOOL = 'editor_set_selection'
export const EDITOR_APPLY_FORMAT_TOOL = 'editor_apply_format'
export const EDITOR_LIST_METRICS_TOOL = 'editor_list_metrics'
export const DRAFT_GET_TOOL = 'draft_get'
export const DRAFT_WAIT_SAVED_TOOL = 'draft_wait_saved'
export const DRAFT_RESTORE_TOOL = 'draft_restore'
export const EDITOR_COMPARE_DRAFT_TOOL = 'editor_compare_draft'

const TARGET_PROPERTIES = {
  documentId: { type: 'string', description: 'Editor target id. Omit to use the most recently registered target.' },
  documentKind: { type: 'string', enum: ['story', 'blog'], description: 'Editor kind. Pass together with documentId for deterministic targeting.' },
} as const

const TARGET_SCHEMA = {
  type: 'object',
  properties: TARGET_PROPERTIES,
  additionalProperties: false,
} as const

const EMPTY_SCHEMA = {
  type: 'object',
  properties: {},
  additionalProperties: false,
} as const

const DRAFT_KEY_PROPERTY = {
  type: 'string',
  description: 'Draft key, e.g. story_editor_<storyId> or blog_draft_<blogId>.',
} as const

const TOOL_DEFINITIONS: Record<string, { description: string; inputSchema: Record<string, unknown> }> = {
  [EDITOR_STATUS_TOOL]: {
    description: [
      'List the editor targets currently mounted in the app, most recently registered first.',
      'Each entry reports its kind (milkdown / tiptap) and a capability map: a false capability means that target cannot do it, so check before calling.',
    ].join(' '),
    inputSchema: EMPTY_SCHEMA as unknown as Record<string, unknown>,
  },
  [EDITOR_OPEN_DOCUMENT_TOOL]: {
    description: [
      'Open a story or blog in the editor and wait until its target is ready.',
      'The local draft is loaded by default; pass source "database" to ignore it.',
      'Use this when the user means a document that is not open yet — it navigates the app to that document.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        documentId: { type: 'string', description: 'Story or blog id.' },
        documentKind: { type: 'string', enum: ['story', 'blog'] },
        source: { type: 'string', enum: ['draft', 'database'], description: 'Load the local draft (default) or the stored document.' },
      },
      required: ['documentId', 'documentKind'],
      additionalProperties: false,
    } as unknown as Record<string, unknown>,
  },
  [EDITOR_GET_STATE_TOOL]: {
    description: [
      'Read the live editor: its body, the body format (markdown or html), the structured JSON when available, the current selection and active marks.',
      'Read it to find the positions editor_set_selection needs, and again after a write to confirm what actually changed.',
    ].join(' '),
    inputSchema: TARGET_SCHEMA as unknown as Record<string, unknown>,
  },
  [EDITOR_GET_FORMAT_STATE_TOOL]: {
    description: [
      'Read the document formatting as the editor sees it: block type, heading level, inline marks, alignment, font size, font family, colours, list/quote membership, undo/redo availability.',
      'This comes from the editor itself, so it is correct even when the toolbar is hidden.',
    ].join(' '),
    inputSchema: TARGET_SCHEMA as unknown as Record<string, unknown>,
  },
  [EDITOR_SET_CONTENT_TOOL]: {
    description: [
      'Replace the whole body of the target editor in one call.',
      'Read editor_get_state first to learn whether the target expects Markdown or HTML.',
      'This is a business write: Milkdown shows a diff, TipTap shows an approval card, and nothing is written until the user confirms; read-only mode refuses it. Prefer page_apply_edit when the job is rewriting text for the user to review.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        ...TARGET_PROPERTIES,
        content: { type: 'string', description: "New body, in the target's format as reported by editor_get_state." },
      },
      required: ['content'],
      additionalProperties: false,
    } as unknown as Record<string, unknown>,
  },
  [EDITOR_TYPE_TEXT_TOOL]: {
    description: [
      "Type text through the editor's text-input handlers, so Markdown input rules run where the editor supports them.",
      'Use it instead of editor_set_content when the resulting block structure should come from the editor itself.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        ...TARGET_PROPERTIES,
        text: { type: 'string', description: 'Text to type at the current selection.' },
      },
      required: ['text'],
      additionalProperties: false,
    } as unknown as Record<string, unknown>,
  },
  [EDITOR_PRESS_KEY_TOOL]: {
    description: [
      'Send one key through the editor keymap — Enter, Backspace, Tab, arrows or a shortcut such as Ctrl+B.',
      'Pass a structured event; do not fold modifiers into the key string. Prefer editor_apply_format for formatting.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        ...TARGET_PROPERTIES,
        key: { type: 'string', description: 'Key value, e.g. b or Enter.' },
        code: { type: 'string', description: 'Physical key code, e.g. KeyB. Needed by shortcuts that read event.code.' },
        ctrlKey: { type: 'boolean' },
        altKey: { type: 'boolean' },
        shiftKey: { type: 'boolean' },
        metaKey: { type: 'boolean' },
      },
      required: ['key'],
      additionalProperties: false,
    } as unknown as Record<string, unknown>,
  },
  [EDITOR_SET_SELECTION_TOOL]: {
    description: [
      'Place the editor selection at a document position. Positions must be positive integers; omit `to` for a collapsed caret.',
      'Formatting commands act on this selection, so place it before calling editor_apply_format.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        ...TARGET_PROPERTIES,
        from: { type: 'integer', minimum: 1 },
        to: { type: 'integer', minimum: 1, description: 'Selection end; omit to collapse the selection.' },
      },
      required: ['from'],
      additionalProperties: false,
    } as unknown as Record<string, unknown>,
  },
  [EDITOR_APPLY_FORMAT_TOOL]: {
    description: [
      "Run exactly one formatting command on the current selection, straight through the editor's own command layer.",
      'Commands: toggleMark (with mark), setParagraph, setHeading (with level 1-6), setAlign (with align), toggleList (with list), toggleBlockquote, clearFormatting, setFontSize / setFontFamily / setTextColor / setBackgroundColor (with value), undo, redo.',
      'It is a business write: in confirm mode the app asks the user first and in read-only mode it is refused; read editor_get_format_state afterwards to confirm what landed.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        ...TARGET_PROPERTIES,
        command: {
          type: 'string',
          enum: ['toggleMark', 'setParagraph', 'setHeading', 'setAlign', 'toggleList', 'toggleBlockquote', 'clearFormatting', 'setFontSize', 'setFontFamily', 'setTextColor', 'setBackgroundColor', 'undo', 'redo'],
        },
        mark: { type: 'string', enum: ['bold', 'italic', 'underline', 'strike', 'code'], description: 'Required for toggleMark.' },
        level: { type: 'integer', minimum: 1, maximum: 6, description: 'Required for setHeading.' },
        align: { type: 'string', enum: ['left', 'center', 'right'], description: 'Required for setAlign.' },
        list: { type: 'string', enum: ['bulletList', 'orderedList'], description: 'Required for toggleList.' },
        value: { type: ['string', 'null'], description: 'Font size, font family, or colour (#rrggbb). Null clears the attribute.' },
      },
      required: ['command'],
      additionalProperties: false,
    } as unknown as Record<string, unknown>,
  },
  [EDITOR_LIST_METRICS_TOOL]: {
    description: [
      "Read every list item's text, list type and depth together with the computed font size and family of the rendered item and its ::marker.",
      'Use it for questions about list numbering or bullet styling — that is a rendering question.',
    ].join(' '),
    inputSchema: TARGET_SCHEMA as unknown as Record<string, unknown>,
  },
  [DRAFT_GET_TOOL]: {
    description: [
      'Read a persisted draft from the local drafts database by key, e.g. story_editor_<id> or blog_draft_<id>.',
      'The returned data is the complete restore payload: keep it before doing something destructive.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: { key: DRAFT_KEY_PROPERTY },
      required: ['key'],
      additionalProperties: false,
    } as unknown as Record<string, unknown>,
  },
  [DRAFT_WAIT_SAVED_TOOL]: {
    description: [
      'Wait until a draft autosave has a savedAt newer than the baseline you pass (from a previous draft_get).',
      'Timeout is capped at 30 seconds (default 5). Use it to confirm the editor really persisted a change.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string' },
        afterSavedAt: { type: 'integer', minimum: 0, description: 'The savedAt value from the last draft_get.' },
        timeoutMs: { type: 'integer', minimum: 100, maximum: 30000 },
      },
      required: ['key', 'afterSavedAt'],
      additionalProperties: false,
    } as unknown as Record<string, unknown>,
  },
  [DRAFT_RESTORE_TOOL]: {
    description: [
      'Write a complete draft snapshot back to the local drafts database.',
      'Pass the whole data object a previous draft_get returned — a partial payload corrupts the draft. It is a business write: confirm mode asks the user first and read-only refuses it.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string' },
        data: { type: 'object', description: 'The complete data object previously returned by draft_get.', additionalProperties: true },
      },
      required: ['key', 'data'],
      additionalProperties: false,
    } as unknown as Record<string, unknown>,
  },
  [EDITOR_COMPARE_DRAFT_TOOL]: {
    description: [
      'Compare the live editor body with the persisted draft for one key: returns both sides plus content/json equality flags.',
      'Use it to verify that an edit reached drafts.db, not just the editor.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        ...TARGET_PROPERTIES,
        key: { type: 'string' },
      },
      required: ['key'],
      additionalProperties: false,
    } as unknown as Record<string, unknown>,
  },
}

async function execute(tool: string, value: unknown) {
  const args = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
  const result = await executeEditorMcpTool(tool, args)
  return result.ok ? result.data : { error: result.error }
}

export function buildEditorTools(): Record<string, EditorAiRuntimeTool> {
  return Object.fromEntries(Object.entries(TOOL_DEFINITIONS).map(([name, definition]) => [
    name,
    {
      description: definition.description,
      inputSchema: definition.inputSchema,
      execute: async (value: unknown) => await execute(name, value),
    },
  ]))
}

/**
 * 本轮提示：说清直控能力的边界 —— 改正文优先走带确认的 page_apply_edit，
 * 格式 / 选区 / 实时状态才走这里；没有编辑器时让模型先请用户打开或自己打开一篇。
 */
export function buildEditorToolsHint(): string {
  const state = hasEditorTarget()
    ? 'A live editor is mounted right now; read it with editor_get_state before acting, and verify formatting changes with editor_get_format_state.'
    : 'No editor is mounted right now. If the user means a specific story or blog, you may open it with editor_open_document; otherwise ask them to open the document.'
  return [
    'You have the live-editor tools (editor_status, editor_open_document, editor_get_state, editor_get_format_state, editor_set_content, editor_type_text, editor_press_key, editor_set_selection, editor_apply_format, editor_list_metrics, draft_get, draft_wait_saved, draft_restore, editor_compare_draft).',
    state,
    'Text rewrites ("polish this", "shorten this") belong to page_apply_edit, which shows the user a diff and writes only after they confirm. The editor tools are for formatting, selection, live state and drafts; their business writes follow the Agent permission mode — confirm mode waits for the user, read-only refuses, full-access applies immediately. Read the tool result before assuming anything landed.',
    'If the user is talking about a zine layout or an article that is not the mounted editor, use those capabilities instead.',
  ].join(' ')
}
