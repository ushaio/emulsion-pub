/**
 * 编辑器自动化目标的统一注册表。
 *
 * ## 为什么需要这一层
 *
 * 桌面里同时存在三个富文本编辑器包（`@mo-gallery/milkdown`、`@mo-gallery/tiptap-editor`、
 * `@mo-gallery/mo-editor`），页面用哪个由内容来源决定：新稿是 Milkdown，只有历史内容才
 * 还是 TipTap。以前这一层直接按 TipTap 的 handle 写死（`automationTypeText` /
 * `automationPressKey` / `toolbarQuerySelector`），于是：
 *
 *  - 用 Milkdown 写稿的页面根本没有被注册，Agent 看到的是「没有打开的编辑器」；
 *  - 即使注册上了，能力是按 TipTap 的接口调的，换个编辑器就报「方法不存在」。
 *
 * 现在编辑器自己**声明**它支持哪些能力（`EditorAutomationCapability`），这一层只负责
 * 按能力分派。新增一个编辑器包时，只要提供一个 adapter，不需要改调用方——调用方问的是
 * 「能不能设标题」，而不是「你是不是 TipTap」。
 *
 * ## 为什么不是 if/else 判断编辑器种类
 *
 * 「种类」是实现的偶然事实，「能力」才是调用方需要的东西。TipTap 与 Milkdown 都能设
 * 标题，MoEditor 不能；按种类分派会把「能不能」写死在每处调用点，三者稍有差异就要散开
 * 改。能力表让差异只有一个声明点。
 */
import type { MilkdownEditorHandle } from '@mo-gallery/milkdown'
import type { NarrativeTipTapEditorHandle } from '@mo-gallery/tiptap-editor'

import { requestDirectWriteConfirmation } from '@/lib/agent/permission'

export type EditorKindName = 'milkdown' | 'tiptap' | 'mo-editor'
export type EditorDocumentKind = 'story' | 'blog'

/**
 * 编辑器能力。调用方据此决定「这个动作能不能做」，而不是去 try/catch。
 */
export interface EditorAutomationCapability {
  /** 读正文（Markdown / HTML）与结构化 JSON。 */
  readText: boolean
  /** 整体替换正文。 */
  replaceContent: boolean
  /** 走输入通道打字（Markdown 输入规则会生效）。 */
  typeText: boolean
  /** 发一次按键（含快捷键）。 */
  pressKey: boolean
  /** 设置选区。 */
  setSelection: boolean
  /** 读选区与块类型。 */
  readSelection: boolean
  /** 读格式状态（块类型 / mark / 对齐 / 字号 / 字体 / 颜色 / 列表 / 引用）。 */
  readFormatState: boolean
  /** 执行格式命令（改组标题 / 加粗 / 对齐 / 字体字号颜色 / 列表 / 撤销重做）。 */
  applyFormat: boolean
  /** 读列表项渲染度量（字号、::marker）。只有依赖渲染层的编辑器能回答。 */
  readListMetrics: boolean
}

/** 所有能力全开：多数编辑器 adapter 都是这一档。 */
export const FULL_EDITOR_CAPABILITY: EditorAutomationCapability = {
  readText: true,
  replaceContent: true,
  typeText: true,
  pressKey: true,
  setSelection: true,
  readSelection: true,
  readFormatState: true,
  applyFormat: true,
  readListMetrics: true,
}

/**
 * 格式命令的枚举取值。这是跨编辑器的公共词汇表：TipTap 与 Milkdown 各自把它翻译成
 * 自己 schema 上的操作，语义保持一致（同样的命令在两篇稿子上得到同样的结果）。
 */
export type EditorFormatCommand =
  | { command: 'toggleMark'; mark: 'bold' | 'italic' | 'underline' | 'strike' | 'code' }
  | { command: 'setParagraph' }
  | { command: 'setHeading'; level: 1 | 2 | 3 | 4 | 5 | 6 }
  | { command: 'setAlign'; align: 'left' | 'center' | 'right' }
  | { command: 'toggleList'; list: 'bulletList' | 'orderedList' }
  | { command: 'toggleBlockquote' }
  | { command: 'clearFormatting' }
  | { command: 'setFontSize'; value: string | null }
  | { command: 'setFontFamily'; value: string | null }
  | { command: 'setTextColor'; value: string | null }
  | { command: 'setBackgroundColor'; value: string | null }
  | { command: 'undo' }
  | { command: 'redo' }

export interface EditorFormatResult {
  ok: boolean
  reason?: string
}

/** 格式状态。两个编辑器给出同样的字段，缺省（不支持的能力）为 null / false。 */
export interface EditorFormatState {
  /** 底层编辑器的种类，便于调用方在报告里说清「这是在哪个编辑器上做的」。 */
  editorKind: EditorKindName
  blockType: string
  headingLevel: 1 | 2 | 3 | 4 | 5 | 6 | null
  marks: Array<'bold' | 'italic' | 'underline' | 'strike' | 'code'>
  align: 'left' | 'center' | 'right'
  fontSize: string | null
  fontFamily: string | null
  color: string | null
  backgroundColor: string | null
  inBulletList: boolean
  inOrderedList: boolean
  inBlockquote: boolean
  canUndo: boolean
  canRedo: boolean
  editable: boolean
}

/** 一次编辑器操作的结果。失败原因直接交给调用方转述。 */
export interface EditorSelectionState {
  from: number
  to: number
  anchor: number
  head: number
  empty: boolean
  blockType: string
  marks: string[]
  editable: boolean
  focused: boolean
}

export interface EditorListMetric {
  index: number
  text: string
  listType: string | null
  depth: number
  liFontSize: string
  markerFontSize: string
  liFontFamily: string
  markerFontFamily: string
  inlineStyle: string
}

/**
 * 一个编辑器 adapter：把不同编辑器包的 handle 收敛成同一组操作。
 *
 * 每个方法都是可选的 —— 不支持的能力留空，能力表里对应项为 false，调用方据此拒绝，
 * 而不是在运行时撞一个「方法不是函数」。
 */
export interface EditorAutomationAdapter {
  kind: EditorKindName
  capability: EditorAutomationCapability
  /** 读正文。返回 Markdown 或 HTML，由 `format` 说明。 */
  getValue?: () => { content: string; format: 'markdown' | 'html' }
  getJson?: () => unknown
  /** 整体替换正文。Milkdown 要等用户处理差异浮窗，所以允许返回 Promise。 */
  setContent?: (content: string) => boolean | Promise<boolean>
  typeText?: (text: string) => boolean
  pressKey?: (input: EditorKeyInput) => boolean
  setSelection?: (from: number, to?: number) => boolean
  getSelection?: () => EditorSelectionState | null
  getFormatState?: () => EditorFormatState | null
  applyFormat?: (command: EditorFormatCommand) => EditorFormatResult
  getListMetrics?: () => EditorListMetric[]
  focus?: () => void
}

export interface EditorKeyInput {
  key: string
  code?: string
  ctrlKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
  metaKey?: boolean
}

interface AutomationTarget {
  documentId: string
  documentKind: EditorDocumentKind
  adapter: EditorAutomationAdapter
  registeredAt: number
}

const targets = new Map<string, AutomationTarget>()

function targetKey(documentKind: EditorDocumentKind, documentId: string) {
  return `${documentKind}:${documentId}`
}

/**
 * 注册一个编辑器目标。返回注销函数。
 *
 * 同一个 `{documentKind, documentId}` 后注册者生效：页签切换时旧实例可能还没卸载，
 * 但它已经不是用户眼前那一个了。
 */
export function registerEditorTarget(
  documentId: string,
  documentKind: EditorDocumentKind,
  adapter: EditorAutomationAdapter,
): () => void {
  const key = targetKey(documentKind, documentId)
  const target: AutomationTarget = { documentId, documentKind, adapter, registeredAt: Date.now() }
  targets.set(key, target)
  return () => {
    if (targets.get(key) === target) targets.delete(key)
  }
}

/** 按目标定位；省略时取最近注册的那一个。 */
export function resolveEditorTarget(params: {
  documentId?: unknown
  documentKind?: unknown
}): AutomationTarget | null {
  const documentId = typeof params.documentId === 'string' ? params.documentId : ''
  const documentKind = params.documentKind === 'blog' ? 'blog' : params.documentKind === 'story' ? 'story' : null
  if (documentId && documentKind) return targets.get(targetKey(documentKind, documentId)) ?? null
  if (documentId) return [...targets.values()].find((target) => target.documentId === documentId) ?? null
  return [...targets.values()].toSorted((left, right) => right.registeredAt - left.registeredAt)[0] ?? null
}

/** 当前注册了哪些目标（含能力表），供 `editor_status` 回答「能在这上面做什么」。 */
export function listEditorTargets(): Array<{
  documentId: string
  documentKind: EditorDocumentKind
  editorKind: EditorKindName
  capability: EditorAutomationCapability
  registeredAt: number
}> {
  return [...targets.values()]
    .toSorted((left, right) => right.registeredAt - left.registeredAt)
    .map((target) => ({
      documentId: target.documentId,
      documentKind: target.documentKind,
      editorKind: target.adapter.kind,
      capability: target.adapter.capability,
      registeredAt: target.registeredAt,
    }))
}

/** 是否至少有一个目标（决定要不要把编辑器工具摆到模型面前）。 */
export function hasEditorTarget(): boolean {
  return targets.size > 0
}

/**
 * 把 Milkdown 的 handle 包成 adapter。
 *
 * Milkdown 是桌面当前的主编辑器：正文是 Markdown，格式状态与命令都由共享包
 * `@mo-gallery/milkdown` 的 `editor-commands.ts` 提供，因此这里只做形状适配。
 */
export function createMilkdownAdapter(handle: MilkdownEditorHandle, kind: EditorKindName = 'milkdown'): EditorAutomationAdapter {
  return {
    kind,
    capability: FULL_EDITOR_CAPABILITY,
    getValue: () => ({ content: handle.getValue(), format: 'markdown' }),
    setContent: async (content) => {
      // Milkdown 的 handle 没有 setValue：整篇替换走 applyTextEdit 的整篇语义，
      // 它自带一次事务与撤销，并会挂出字级差异等用户接受。必须等 Promise 落地：
      // 提前回 true 会让模型以为已经改过，实际用户还在看差异、甚至可能拒绝。
      const result = await handle.applyTextEdit({ replace: content, scope: 'document' })
      if (result.ok) return true
      throw new Error(result.reason ?? '编辑器没有写入这次整体替换。')
    },
    setSelection: (from, to) => handle.setSelection(from, to),
    getFormatState: () => {
      const state = handle.getFormatState()
      if (!state) return null
      return { ...state, editorKind: kind }
    },
    applyFormat: (command) => handle.executeFormatCommand(command),
    focus: () => handle.focus(),
  }
}

/**
 * 把 TipTap 的 handle 包成 adapter。TipTap 现在只服务历史内容（`NarrativeTipTapEditor`），
 * 但它保留了按键注入与列表度量这类更细的能力。
 */
export function createTipTapAdapter(handle: NarrativeTipTapEditorHandle, kind: EditorKindName = 'tiptap'): EditorAutomationAdapter {
  return {
    kind,
    capability: FULL_EDITOR_CAPABILITY,
    getValue: () => ({ content: handle.getValue(), format: 'html' }),
    getJson: () => handle.getJsonValue(),
    setContent: async (content) => {
      // TipTap 没有差异浮窗：按当前业务权限档位补一次确认。只读拒绝、完全访问直接写、
      // 用户确认档等审批卡。这样 `editor_set_content` 在两种编辑器上都不会绕过用户。
      const confirmed = await requestDirectWriteConfirmation({
        tool: 'editor_set_content',
        parameterSummary: `整体替换正文（${content.length} 字符）`,
      })
      if (!confirmed.ok) throw new Error(confirmed.error)
      handle.setValue(content)
      return true
    },
    typeText: (text) => handle.automationTypeText(text),
    pressKey: (input) => handle.automationPressKey(input),
    setSelection: (from, to) => handle.automationSetSelection(from, to),
    getSelection: () => {
      const state = handle.getAutomationState()
      if (!state) return null
      return {
        from: state.selection.from,
        to: state.selection.to,
        anchor: state.selection.anchor,
        head: state.selection.head,
        empty: state.selection.empty,
        blockType: state.blockType,
        marks: state.marks,
        editable: state.editable,
        focused: state.focused,
      }
    },
    getFormatState: () => {
      const state = handle.getFormatState()
      return state ? { ...state, editorKind: kind } : null
    },
    applyFormat: (command) => handle.executeFormatCommand(toTipTapCommand(command)),
    focus: () => handle.focus(),
  }
}

/**
 * 公共命令 → TipTap 命令。
 *
 * 两套枚举本就同名同义（见 `NarrativeEditorFormatCommand`），这里是唯一需要转换的地方：
 * `setParagraph` 在 TipTap 那边是 `{command:'setBlock', block:'paragraph'}`，
 * `toggleBlockquote` 是 `{command:'toggleBlockquote'}` —— 统一在这一处映射，调用方看不到差异。
 */
function toTipTapCommand(command: EditorFormatCommand): Parameters<NarrativeTipTapEditorHandle['executeFormatCommand']>[0] {
  switch (command.command) {
    case 'setParagraph':
      return { command: 'setBlock', block: 'paragraph' }
    case 'setHeading':
      return { command: 'setBlock', block: 'heading', level: command.level }
    case 'toggleBlockquote':
      return { command: 'setBlockquote' }
    default:
      return command as Parameters<NarrativeTipTapEditorHandle['executeFormatCommand']>[0]
  }
}
