/**
 * 编辑器自动化 / editor MCP 共用的执行层。
 *
 * ## 这一层现在做什么
 *
 * 它只负责三件事：
 *  1. 应用级动作（导航、当前路由、打开文档）—— 这些与编辑器种类无关；
 *  2. 把「方法名」翻译成「对某个编辑器目标的某个操作」；
 *  3. 从 adapter 声明的能力表判断能不能做，而不是假设底下是 TipTap。
 *
 * ## 为什么不再按 TipTap 写死
 *
 * 桌面里有三个编辑器包（Milkdown / TipTap / MoEditor），页面用哪个取决于内容来源。
 * 以前的实现把 `automationTypeText` / `automationPressKey` / 工具栏 DOM 选择器直接写在
 * 这里，于是只有注册成 TipTap 目标的编辑器才被认出来，格式操作还得靠点真实按钮 ——
 * 工具栏没渲染、按钮被禁用、菜单没展开就失败。
 *
 * 现在：
 *  - 每个编辑器在 `targets.ts` 里注册 adapter，并声明自己的能力；
 *  - 格式操作走编辑器命令（`applyFormat`），不点 DOM；
 *  - 不支持的能力由能力表提前拒绝，返回可读原因而不是「方法不是函数」。
 */
import * as App from '@/../bindings/mo-gallery-desktop/app'
import { Events } from '@wailsio/runtime'

import { isWailsRuntimeAvailable } from '@/lib/desktop/wails-runtime'

import {
  hasEditorTarget,
  listEditorTargets,
  resolveEditorTarget,
  type EditorAutomationAdapter,
  type EditorDocumentKind,
  type EditorFormatCommand,
  type EditorFormatResult,
  type EditorFormatState,
  type EditorKeyInput,
  type EditorListMetric,
  type EditorSelectionState,
} from './targets'

type EditorKind = EditorDocumentKind
type DocumentSource = 'draft' | 'database'

export type { EditorFormatCommand, EditorFormatResult, EditorFormatState }

const MENU_PATHS = {
  home: '/home',
  library: '/library?source=local',
  'local-library': '/library?source=local',
  'cloud-library': '/library?source=cloud',
  photos: '/library?source=cloud',
  albums: '/library?source=cloud&view=albums',
  'film-rolls': '/library?source=cloud&view=film-rolls',
  upload: '/library?source=cloud&action=upload',
  'photo-journal': '/photo-journal',
  design: '/design',
  'ai-assistant': '/ai-assistant',
  inspiration: '/inspiration',
  // 智能体广场是灵感工坊的一个页签；自动化按「灵感页 + 指定页签」导航。
  agents: '/inspiration?tab=agents',
  storage: '/storage',
  settings: '/settings',
  friends: '/friends',
} as const

interface AutomationCommand {
  id: string
  method: string
  params?: Record<string, unknown>
}

/** 编辑器自动化命令的传输形状：editor MCP 桥与 automation 通道共用。 */
export type { AutomationCommand }

interface AutomationAppBridge {
  CompleteAutomationCommand(requestId: string, result: string): Promise<void>
}

let unsubscribe: (() => void) | null = null
let navigateApp: ((path: string) => void) | null = null
let readLocation: (() => { path: string; menu: string; search: string }) | null = null

function appBridge() {
  return isWailsRuntimeAvailable() ? App : null
}

/** 能力不足时抛出带方法名的可读错误，调用方（MCP）原样转述给模型。 */
function requireAdapter(
  params: Record<string, unknown>,
  capability: keyof EditorAutomationAdapter['capability'],
): EditorAutomationAdapter {
  const target = resolveEditorTarget(params)
  if (!target) throw new Error('没有可用的编辑器：用户可能不在文章编辑页。')
  if (!target.adapter.capability[capability]) {
    throw new Error(`当前编辑器（${target.adapter.kind}）不支持这个操作。`)
  }
  return target.adapter
}

function listMetrics(adapter: EditorAutomationAdapter): EditorListMetric[] {
  if (adapter.getListMetrics) return adapter.getListMetrics()
  // 需要渲染度量而 adapter 没提供时如实说明，而不是返回一个空数组（那会被读成
  // 「文档里没有列表」）。
  throw new Error('当前编辑器不提供列表渲染度量。')
}

/** 统一的「目标 + 能力」描述，供状态类返回体使用。 */
function targetDescriptor(params: Record<string, unknown>) {
  const target = resolveEditorTarget(params)
  if (!target) throw new Error('没有可用的编辑器：用户可能不在文章编辑页。')
  return {
    documentId: target.documentId,
    documentKind: target.documentKind,
    editorKind: target.adapter.kind,
    capability: target.adapter.capability,
    registeredAt: target.registeredAt,
  }
}

function selectionState(adapter: EditorAutomationAdapter): EditorSelectionState {
  const selection = adapter.getSelection?.()
  if (selection) return selection
  // 只声明了 readFormatState 的编辑器也能回答一部分：块类型来自格式状态，
  // 选区位置如实缺省为 0 / empty。
  if (adapter.getFormatState) {
    const format = adapter.getFormatState()
    if (!format) throw new Error('编辑器尚未就绪。')
    return {
      from: 0,
      to: 0,
      anchor: 0,
      head: 0,
      empty: true,
      blockType: format.blockType,
      marks: format.marks,
      editable: format.editable,
      focused: false,
    }
  }
  throw new Error(`当前编辑器（${adapter.kind}）不提供选区信息。`)
}

function editorBody(adapter: EditorAutomationAdapter) {
  if (!adapter.getValue) throw new Error(`当前编辑器（${adapter.kind}）不提供正文。`)
  const value = adapter.getValue()
  return {
    content: value.content,
    format: value.format,
    json: adapter.getJson?.() ?? null,
    formatState: adapter.getFormatState?.() ?? null,
  }
}

async function waitForTarget(documentKind: EditorKind, documentId: string) {
  const deadline = Date.now() + 7000
  while (Date.now() < deadline) {
    const target = resolveEditorTarget({ documentId, documentKind })
    if (target) return target
    await new Promise((resolve) => window.setTimeout(resolve, 50))
  }
  throw new Error(`Timed out waiting for ${documentKind} editor ${documentId}`)
}

async function executeCommand(command: AutomationCommand) {
  const params = command.params ?? {}

  // ── 应用级动作：与编辑器种类无关 ──────────────────────────────
  if (command.method === 'status') {
    const availableTargets = listEditorTargets()
    return { availableTargets, activeTarget: availableTargets[0] ?? null }
  }

  if (command.method === 'navigate') {
    const menu = typeof params.menu === 'string' ? params.menu : ''
    const path = MENU_PATHS[menu as keyof typeof MENU_PATHS]
    if (!path) throw new Error(`Unsupported Emulsion menu: ${menu}`)
    if (!navigateApp) throw new Error('Emulsion navigation is not ready')
    navigateApp(path)
    return { menu, path }
  }

  if (command.method === 'location') {
    if (!readLocation) throw new Error('Emulsion location is not ready')
    const location = readLocation()
    const availableTargets = listEditorTargets()
    return { ...location, activeTarget: availableTargets[0] ?? null }
  }

  if (command.method === 'open_document') {
    const documentId = typeof params.documentId === 'string' ? params.documentId.trim() : ''
    const documentKind = params.documentKind === 'blog' ? 'blog' : params.documentKind === 'story' ? 'story' : null
    const source: DocumentSource = params.source === 'database' ? 'database' : 'draft'
    if (!documentId || !documentKind) throw new Error('documentId and documentKind are required')
    if (!navigateApp) throw new Error('Emulsion navigation is not ready')

    const query = new URLSearchParams({
      automationDocument: documentId,
      automationKind: documentKind,
      automationSource: source,
    })
    navigateApp(`/photo-journal?${query.toString()}`)
    // Let React Router commit the query change and the editor host apply the
    // requested source before reading the target state. Story and blog tabs
    // stay mounted while hidden, so the existing target may otherwise be
    // returned before its source-switch effect runs.
    await new Promise((resolve) => window.setTimeout(resolve, 100))
    const target = await waitForTarget(documentKind, documentId)
    target.adapter.focus?.()
    return {
      target: targetDescriptor({ documentId, documentKind }),
      source,
      editor: editorBody(target.adapter),
    }
  }

  // ── 编辑器动作：按 adapter 的能力分派 ─────────────────────────
  switch (command.method) {
    case 'focus': {
      const adapter = requireAdapter(params, 'readText')
      adapter.focus?.()
      return { target: targetDescriptor(params), editor: editorBody(adapter) }
    }
    case 'get_state': {
      // 只读正文也算「读」，所以门槛是 readText；选区与格式状态按 adapter 的能力给出。
      const adapter = requireAdapter(params, 'readText')
      return {
        target: targetDescriptor(params),
        editor: editorBody(adapter),
        selection: adapter.capability.readSelection || adapter.capability.readFormatState
          ? selectionState(adapter)
          : null,
      }
    }
    case 'get_format_state': {
      const adapter = requireAdapter(params, 'readFormatState')
      if (!adapter.getFormatState) throw new Error(`当前编辑器（${adapter.kind}）不提供格式状态。`)
      const format = adapter.getFormatState()
      if (!format) throw new Error('编辑器尚未就绪。')
      return { target: targetDescriptor(params), format }
    }
    case 'set_content': {
      const content = typeof params.content === 'string' ? params.content : ''
      if (!content.trim()) throw new Error('content must be a non-empty string')
      const adapter = requireAdapter(params, 'replaceContent')
      if (!adapter.setContent) throw new Error(`当前编辑器（${adapter.kind}）不支持整体替换。`)
      if (!await adapter.setContent(content)) throw new Error('编辑器拒绝了这次整体替换。')
      return { target: targetDescriptor(params), editor: editorBody(adapter) }
    }
    case 'type_text': {
      const text = typeof params.text === 'string' ? params.text : ''
      if (!text) throw new Error('text must be a non-empty string')
      const adapter = requireAdapter(params, 'typeText')
      if (!adapter.typeText || !adapter.typeText(text)) throw new Error('编辑器拒绝了这次文本输入。')
      return { target: targetDescriptor(params), editor: editorBody(adapter) }
    }
    case 'press_key': {
      const key = typeof params.key === 'string' ? params.key : ''
      if (!key) throw new Error('key must be a non-empty string')
      const input: EditorKeyInput = {
        key,
        code: typeof params.code === 'string' ? params.code : undefined,
        ctrlKey: params.ctrlKey === true,
        altKey: params.altKey === true,
        shiftKey: params.shiftKey === true,
        metaKey: params.metaKey === true,
      }
      const adapter = requireAdapter(params, 'pressKey')
      if (!adapter.pressKey || !adapter.pressKey(input)) throw new Error('编辑器拒绝了这次按键。')
      return { target: targetDescriptor(params), editor: editorBody(adapter) }
    }
    case 'set_selection': {
      const from = typeof params.from === 'number' ? params.from : NaN
      const to = typeof params.to === 'number' ? params.to : from
      if (!Number.isInteger(from) || !Number.isInteger(to)) throw new Error('from must be a positive integer')
      const adapter = requireAdapter(params, 'setSelection')
      if (!adapter.setSelection || !adapter.setSelection(from, to)) throw new Error('编辑器拒绝了这次选区。')
      return { target: targetDescriptor(params), selection: selectionState(adapter) }
    }
    case 'apply_format': {
      const format = typeof params.format === 'object' && params.format !== null
        ? params.format as EditorFormatCommand
        : null
      if (!format || typeof format.command !== 'string') throw new Error('format 必须是一个命令对象。')
      const adapter = requireAdapter(params, 'applyFormat')
      if (!adapter.applyFormat) throw new Error(`当前编辑器（${adapter.kind}）不支持格式命令。`)
      const result = adapter.applyFormat(format)
      if (!result.ok) throw new Error(result.reason ?? '格式命令未生效。')
      return {
        target: targetDescriptor(params),
        applied: format,
        format: adapter.getFormatState?.() ?? null,
      }
    }
    case 'list_metrics': {
      const adapter = requireAdapter(params, 'readListMetrics')
      return { target: targetDescriptor(params), lists: listMetrics(adapter) }
    }
    default:
      throw new Error(`Unsupported editor automation method: ${command.method}`)
  }
}

/**
 * 执行一条自动化命令。
 *
 * 导出是为了让 editor 场景的 MCP 桥（`lib/editor/mcp-bridge.ts`）复用同一份执行体：
 * 编辑器实例、选区、工具栏都只在渲染层，工具调用与自动化命令说的是同一件事，没有
 * 理由写两遍。两条通道的差别只在「谁来调用」与授权模型，不在执行。
 */
export async function executeAutomationCommand(command: AutomationCommand): Promise<unknown> {
  return await executeCommand(command)
}

function ensureAutomationListener() {
  if (unsubscribe) return
  unsubscribe = Events.On('emulsion:automation:command', (event) => {
    const command = event.data as AutomationCommand | undefined
    const bridge = appBridge()
    if (!bridge || !command?.id) return

    void executeCommand(command)
      .then((data) => bridge.CompleteAutomationCommand(command.id, JSON.stringify({ ok: true, data })))
      .catch((error) => bridge.CompleteAutomationCommand(command.id, JSON.stringify({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      })))
  })
}

export function registerAutomationNavigator(navigate: (path: string) => void) {
  navigateApp = navigate
  return () => {
    if (navigateApp === navigate) navigateApp = null
  }
}

export function registerAutomationLocation(
  location: () => { path: string; menu: string; search: string },
) {
  readLocation = location
  return () => {
    if (readLocation === location) readLocation = null
  }
}

export function initializeEditorAutomation() {
  if (!appBridge()) return () => {}
  ensureAutomationListener()
  return () => {
    unsubscribe?.()
    unsubscribe = null
  }
}

/** 现在是否有可驱动的编辑器（决定要不要把编辑器工具摆到模型面前）。 */
export function hasEditableTarget(): boolean {
  return hasEditorTarget()
}

/** 等一帧：让刚 dispatch 的改动反映到 DOM（渲染度量类断言需要）。 */
export async function nextPaint(): Promise<void> {
  await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
}
