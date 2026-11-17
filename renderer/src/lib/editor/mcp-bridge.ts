/**
 * 外部 CLI Agent 的 editor 场景桥（前端半边）。
 *
 * 链路：CLI 的 MCP 客户端 → `emulsion --editor-mcp`（stdio，见 services/mcp/editor_mcp.go）
 * → 应用回环 HTTP（根目录 editor_mcp.go）→ 这里 → `lib/editor/automation.ts` 的执行体。
 *
 * ## 只做编辑器操作
 *
 * 这个桥刻意不含应用导航、位置查询、可达性探测 —— 那些是 desktop 目录的职责。
 * 每一轮都会把 desktop / zine / editor 三份目录一起交给 Agent（见
 * `externalMCPServers`），一个工具目录只回答一件事，模型才不会为了「改个标题」
 * 先去点界面。
 *
 * ## 不再是模拟点击
 *
 * 格式操作走 `editor_apply_format`，直接调用编辑器命令（TipTap chain / ProseMirror
 * command），不再去找工具栏按钮并 `.click()`。点击依赖工具栏此刻被渲染、按钮没被禁用、
 * 取色菜单要先展开；命令是编辑器唯一的事实来源，且作用范围与点按钮一致（当前选区）。
 *
 * ## 编辑器种类由 targets.ts 判断
 *
 * 这里只按「方法名 → 能力」调用，具体是 Milkdown 还是 TipTap 由 `lib/editor/targets.ts`
 * 注册的 adapter 决定。换编辑器不改这一层。
 */
import { Events } from '@wailsio/runtime'

import { GetLocalDraft, SaveLocalDraft } from '@/../bindings/mo-gallery-desktop/app'
import { CompleteEditorMCPCall } from '@/lib/api/editor-ai-bridge'
import { executeAutomationCommand, type AutomationCommand, type EditorFormatCommand } from '@/lib/editor/automation'

export const EDITOR_MCP_REQUEST_EVENT = 'editor:mcp:request'

/** Go 侧发来的一次工具调用。 */
export interface EditorMcpCall {
  id: string
  tool: string
  arguments?: Record<string, unknown> | null
}

type ToolName =
  | 'editor_status'
  | 'editor_open_document'
  | 'editor_get_state'
  | 'editor_get_format_state'
  | 'editor_set_content'
  | 'editor_type_text'
  | 'editor_press_key'
  | 'editor_set_selection'
  | 'editor_apply_format'
  | 'editor_list_metrics'
  | 'draft_get'
  | 'draft_wait_saved'
  | 'draft_restore'
  | 'editor_compare_draft'

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message
  if (typeof error === 'string' && error.trim()) return error
  return fallback
}

function ok(data: unknown): string {
  return JSON.stringify({ ok: true, data })
}

function failed(message: string): string {
  return JSON.stringify({ ok: false, error: message })
}

/** 只带 documentId / documentKind，省略时让宿主取最近注册的目标。 */
function targetParams(args: Record<string, unknown>): Record<string, unknown> {
  return {
    ...(typeof args.documentId === 'string' && args.documentId ? { documentId: args.documentId } : {}),
    ...(args.documentKind === 'story' || args.documentKind === 'blog' ? { documentKind: args.documentKind } : {}),
  }
}

async function runAutomation(method: string, params: Record<string, unknown> = {}) {
  const command: AutomationCommand = { id: `editor-mcp-${crypto.randomUUID()}`, method, params }
  return await executeAutomationCommand(command)
}

/** drafts.db 直读：不开 automation 通道也能用，因为它是 Wails 绑定而不是 HTTP 端点。 */
async function draftGet(key: string) {
  const raw = await GetLocalDraft(key)
  if (!raw) return null
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return raw
  }
}

function draftSavedAt(data: unknown): number {
  if (!data || typeof data !== 'object') return 0
  const value = (data as { savedAt?: unknown }).savedAt
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * draft_wait_saved：轮询到 savedAt 前进为止。上限与 Go 侧旧实现一致（30s），默认 5s。
 * 轮询间隔 75ms 是原实现的取值 —— 再快只会把主线程烧在 JSON.parse 上。
 */
async function draftWaitSaved(key: string, afterSavedAt: number, timeoutMs: number) {
  const budget = Math.min(Math.max(timeoutMs || 5000, 100), 30000)
  const deadline = Date.now() + budget
  while (Date.now() < deadline) {
    const data = await draftGet(key)
    if (data !== null && draftSavedAt(data) > afterSavedAt) return data
    await new Promise(resolve => window.setTimeout(resolve, 75))
  }
  throw new Error('draft autosave timed out')
}

/** 结构比较：忽略对象 key 顺序（ProseMirror JSON 的键序不稳定）。 */
function canonicalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeJson)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, canonicalizeJson(entry)]),
    )
  }
  return value
}

function structurallyEqualJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(canonicalizeJson(left)) === JSON.stringify(canonicalizeJson(right))
}

/** 把工具入参翻译成公共格式命令（词汇表定义在 targets.ts）。 */
function readFormatCommand(args: Record<string, unknown>): EditorFormatCommand {
  const command = typeof args.command === 'string' ? args.command : ''
  const value = typeof args.value === 'string' ? args.value : null
  switch (command) {
    case 'toggleMark': {
      const mark = args.mark
      if (mark !== 'bold' && mark !== 'italic' && mark !== 'underline' && mark !== 'strike' && mark !== 'code') {
        throw new Error('toggleMark 需要 mark: bold | italic | underline | strike | code')
      }
      return { command: 'toggleMark', mark }
    }
    case 'setParagraph':
      return { command: 'setParagraph' }
    case 'setHeading': {
      const level = Number(args.level)
      if (![1, 2, 3, 4, 5, 6].includes(level)) throw new Error('setHeading 需要 level: 1-6')
      return { command: 'setHeading', level: level as 1 | 2 | 3 | 4 | 5 | 6 }
    }
    case 'setAlign': {
      const align = args.align
      if (align !== 'left' && align !== 'center' && align !== 'right') {
        throw new Error('setAlign 需要 align: left | center | right')
      }
      return { command: 'setAlign', align }
    }
    case 'toggleList': {
      const list = args.list
      if (list !== 'bulletList' && list !== 'orderedList') {
        throw new Error('toggleList 需要 list: bulletList | orderedList')
      }
      return { command: 'toggleList', list }
    }
    case 'toggleBlockquote':
      return { command: 'toggleBlockquote' }
    case 'clearFormatting':
      return { command: 'clearFormatting' }
    case 'setFontSize':
      return { command: 'setFontSize', value }
    case 'setFontFamily':
      return { command: 'setFontFamily', value }
    case 'setTextColor':
      return { command: 'setTextColor', value }
    case 'setBackgroundColor':
      return { command: 'setBackgroundColor', value }
    case 'undo':
      return { command: 'undo' }
    case 'redo':
      return { command: 'redo' }
    default:
      throw new Error(`未知的格式命令：${command || '(空)'}`)
  }
}

async function handleCall(call: EditorMcpCall): Promise<string> {
  const args: Record<string, unknown> = call.arguments ?? {}
  switch (call.tool as ToolName) {
    case 'editor_status':
      return ok(await runAutomation('status', {}))
    case 'editor_get_state':
      return ok(await runAutomation('get_state', targetParams(args)))
    case 'editor_get_format_state':
      return ok(await runAutomation('get_format_state', targetParams(args)))
    case 'editor_list_metrics':
      return ok(await runAutomation('list_metrics', targetParams(args)))
    case 'editor_open_document': {
      const documentId = typeof args.documentId === 'string' ? args.documentId.trim() : ''
      const documentKind = args.documentKind === 'blog' ? 'blog' : args.documentKind === 'story' ? 'story' : null
      if (!documentId || !documentKind) return failed('documentId 与 documentKind 都是必填。')
      const source = args.source === 'database' ? 'database' : 'draft'
      return ok(await runAutomation('open_document', { documentId, documentKind, source }))
    }
    case 'editor_set_content': {
      const content = typeof args.content === 'string' ? args.content : ''
      if (!content.trim()) return failed('content 不能为空。')
      return ok(await runAutomation('set_content', { ...targetParams(args), content }))
    }
    case 'editor_type_text': {
      const text = typeof args.text === 'string' ? args.text : ''
      if (!text) return failed('text 不能为空。')
      return ok(await runAutomation('type_text', { ...targetParams(args), text }))
    }
    case 'editor_press_key': {
      const key = typeof args.key === 'string' ? args.key : ''
      if (!key) return failed('key 不能为空。')
      return ok(await runAutomation('press_key', {
        ...targetParams(args),
        key,
        ...(typeof args.code === 'string' ? { code: args.code } : {}),
        ctrlKey: args.ctrlKey === true,
        altKey: args.altKey === true,
        shiftKey: args.shiftKey === true,
        metaKey: args.metaKey === true,
      }))
    }
    case 'editor_set_selection': {
      const from = typeof args.from === 'number' ? args.from : NaN
      if (!Number.isInteger(from) || from < 1) return failed('from 必须是正整数。')
      return ok(await runAutomation('set_selection', {
        ...targetParams(args),
        from,
        ...(typeof args.to === 'number' ? { to: args.to } : {}),
      }))
    }
    case 'editor_apply_format': {
      let format: EditorFormatCommand
      try {
        format = readFormatCommand(args)
      } catch (error) {
        return failed(errorMessage(error, '格式命令不合法。'))
      }
      return ok(await runAutomation('apply_format', { ...targetParams(args), format }))
    }
    case 'draft_get': {
      const key = typeof args.key === 'string' ? args.key.trim() : ''
      if (!key) return failed('key 不能为空。')
      return ok(await draftGet(key))
    }
    case 'draft_wait_saved': {
      const key = typeof args.key === 'string' ? args.key.trim() : ''
      if (!key) return failed('key 不能为空。')
      const afterSavedAt = typeof args.afterSavedAt === 'number' ? args.afterSavedAt : 0
      const timeoutMs = typeof args.timeoutMs === 'number' ? args.timeoutMs : 5000
      return ok(await draftWaitSaved(key, afterSavedAt, timeoutMs))
    }
    case 'draft_restore': {
      const key = typeof args.key === 'string' ? args.key.trim() : ''
      const data = args.data
      if (!key || !data || typeof data !== 'object') return failed('key 与完整的 data 都是必填。')
      await SaveLocalDraft(key, JSON.stringify(data))
      return ok(await draftGet(key))
    }
    case 'editor_compare_draft': {
      const key = typeof args.key === 'string' ? args.key.trim() : ''
      if (!key) return failed('key 不能为空。')
      const [stateResult, draft] = await Promise.all([
        runAutomation('get_state', targetParams(args)),
        draftGet(key),
      ])
      // get_state 的返回形状是 {target, editor, selection}；比较要的是 editor 那一半。
      const editor = (stateResult && typeof stateResult === 'object'
        ? (stateResult as { editor?: Record<string, unknown> }).editor
        : undefined) ?? null
      const persisted = draft && typeof draft === 'object' ? draft as Record<string, unknown> : null
      return ok({
        editor,
        persisted,
        equal: {
          // 正文格式因编辑器而异（Markdown / HTML），因此两边按原样比较。
          content: Boolean(editor && persisted && editor.content === persisted.content),
          json: Boolean(editor && persisted && structurallyEqualJson(editor.json, persisted.contentJson)),
        },
      })
    }
    default:
      return failed(`未知的 editor 工具：${call.tool}`)
  }
}

/**
 * 内建模型直接执行同一个工具。
 *
 * 外部 CLI 走「stdio → 回环 HTTP → 事件」那条链路，内建模型没有事件可等，所以这里
 * 把同一个执行体直接暴露出来。返回解析后的信封，而不是 JSON 字符串。
 */
export async function executeEditorMcpTool(
  tool: string,
  args?: Record<string, unknown> | null,
): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  try {
    const raw = await handleCall({ id: 'builtin', tool, arguments: args ?? null })
    const parsed = JSON.parse(raw) as { ok?: boolean; data?: unknown; error?: unknown }
    if (parsed?.ok === true) return { ok: true, data: parsed.data }
    return { ok: false, error: typeof parsed?.error === 'string' && parsed.error ? parsed.error : 'editor 工具执行失败' }
  } catch (error) {
    return { ok: false, error: errorMessage(error, 'editor 工具执行失败') }
  }
}

/**
 * 注册桥。返回取消订阅函数；应用启动时在主窗口注册一次即可（与 zine / desktop 桥
 * 同样的做法 —— 事件是广播的，第二个窗口再订阅会把同一次调用应答两遍）。
 */
export function initializeEditorMcpBridge(): () => void {
  return Events.On(EDITOR_MCP_REQUEST_EVENT, (event: { data?: EditorMcpCall } | EditorMcpCall) => {
    const call = (event as { data?: EditorMcpCall })?.data ?? (event as EditorMcpCall)
    if (!call?.id) return
    void handleCall({ id: call.id, tool: call.tool, arguments: call.arguments ?? null })
      .then(payload => CompleteEditorMCPCall(call.id, payload))
      .catch(error => CompleteEditorMCPCall(call.id, failed(errorMessage(error, 'editor 工具调用失败'))))
  })
}
