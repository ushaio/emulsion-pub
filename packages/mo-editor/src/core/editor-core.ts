import type { MoMark, MoNode } from '../model/types.ts'
import { clamp, collectLeafBlocks, docSize, findAncestorPath, findLeafAt, findTextblockAt, getInlineMarksAt, mapNodeAt } from '../model/document.ts'
import { Schema, defaultSchema } from '../model/schema.ts'
import type { SchemaSpec } from '../model/schema.ts'
import { emptyDoc } from '../model/document.ts'
import { parseMarkdown, serializeMarkdown } from '../serialize/markdown.ts'
import { renderHTML, renderTextContent } from '../serialize/html.ts'
import type { MoEditorPlugin, MoEditorPluginContext } from '../plugin.ts'
import {
  clearFormatting,
  deleteSelection as deleteSelectionCommand,
  deleteRange,
  insertBlockNodes,
  insertInlineNodes,
  insertText as insertTextCommand,
  joinBackward,
  joinForward,
  removeMark,
  selectAll as selectAllCommand,
  setAlign as setAlignCommand,
  setBlockType,
  setMark,
  setSelection as setSelectionCommand,
  splitBlock as splitBlockCommand,
  toggleBlockquote,
  toggleList,
  toggleMark,
} from './commands.ts'
import { clampSelection, createEditorState, selectionRange, withState } from './state.ts'
import type { EditorState, MoCommand } from './state.ts'

export type MoEditorFormatMark = 'bold' | 'italic' | 'underline' | 'strike' | 'code'

export interface MoEditorFormatState {
  blockType: string
  headingLevel: 1 | 2 | 3 | 4 | 5 | 6 | null
  marks: MoEditorFormatMark[]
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

/** 与 `renderer/src/lib/editor/targets.ts` 共用的格式命令词汇表。 */
export type MoEditorFormatCommand =
  | { command: 'toggleMark'; mark: MoEditorFormatMark }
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

export interface MoEditorFormatResult {
  ok: boolean
  reason?: string
}

export type MoEditorChangeOrigin = 'user' | 'api' | 'history' | 'system'

export interface MoEditorChangeEvent {
  state: EditorState
  previous: EditorState
  origin: MoEditorChangeOrigin
  markdown: string
}

export interface MoEditorCoreOptions {
  schema?: Schema
  plugins?: MoEditorPlugin[]
  initialMarkdown?: string
  initialDoc?: MoNode
  readOnly?: boolean
  root?: HTMLElement | null
}

interface HistorySnapshot {
  doc: EditorState['doc']
  selection: EditorState['selection']
}

interface PluginEntry {
  plugin: MoEditorPlugin
  storage: Map<string, unknown>
  commands: Map<string, () => boolean>
  context: MoEditorPluginContext
  cleanup?: () => void
}

interface ApplyOptions {
  tag?: string
  origin?: MoEditorChangeOrigin
  addToHistory?: boolean
}

const TEXT_STYLE_ATTR: Record<string, string> = {
  setFontSize: 'fontSize',
  setFontFamily: 'fontFamily',
  setTextColor: 'color',
  setBackgroundColor: 'backgroundColor',
}

function resolveSchema(base: Schema | undefined, plugins: MoEditorPlugin[]): Schema {
  const extenders = plugins.filter((plugin) => typeof plugin.extendSchema === 'function')
  if (!base && extenders.length === 0) return defaultSchema
  const initial = base ?? defaultSchema
  let spec: SchemaSpec = {
    topNode: initial.topNode,
    nodes: { ...initial.nodes },
    marks: { ...initial.marks },
  }
  for (const plugin of extenders) spec = plugin.extendSchema!(spec)
  return new Schema(spec)
}

/**
 * 编辑器核心：持有不可变状态、撤销 / 重做栈、插件与订阅。
 * 不依赖 DOM；DOM 视图、React 组件、测试与未来的协同层都只通过它读写文档。
 */
export class MoEditorCore {
  readonly schema: Schema
  readOnly: boolean
  root: HTMLElement | null
  /** 连续输入合并进同一次撤销的间隔（毫秒）。 */
  historyGroupingMs = 800

  private currentState: EditorState
  private undoStack: HistorySnapshot[] = []
  private redoStack: HistorySnapshot[] = []
  private listeners = new Set<(event: MoEditorChangeEvent) => void>()
  private selectionListeners = new Set<(state: EditorState) => void>()
  private entries: PluginEntry[] = []
  private lastHistoryAt = 0
  private lastHistoryTag = ''
  private destroyed = false
  private readonly plugins: MoEditorPlugin[]

  constructor(options: MoEditorCoreOptions = {}) {
    this.plugins = options.plugins ?? []
    this.schema = resolveSchema(options.schema, this.plugins)
    const doc = this.normalizeDoc(options)
    this.currentState = createEditorState(this.schema, doc)
    this.readOnly = Boolean(options.readOnly)
    this.root = options.root ?? null
    this.setupPlugins()
  }

  private normalizeDoc(options: MoEditorCoreOptions): MoNode & { type: 'doc'; content: MoNode[] } {
    if (options.initialDoc) {
      if (options.initialDoc.type === 'doc' && options.initialDoc.content) {
        return options.initialDoc as EditorState['doc']
      }
      return { type: 'doc', content: [options.initialDoc] }
    }
    if (options.initialMarkdown !== undefined) {
      const markdown = this.transformMarkdown(options.initialMarkdown)
      return parseMarkdown(markdown, this.schema)
    }
    return emptyDoc(this.schema)
  }

  private transformMarkdown(markdown: string): string {
    return this.plugins.reduce((value, plugin) => plugin.transformMarkdown?.(value) ?? value, markdown)
  }

  private setupPlugins() {
    for (const plugin of this.plugins) {
      const commands = new Map<string, () => boolean>()
      const storage = new Map<string, unknown>()
      const context: MoEditorPluginContext = {
        root: this.root,
        storage,
        core: this,
        registerCommand: (id, command) => {
          commands.set(id, () => Boolean(command()))
          commands.set(`${plugin.id}:${id}`, () => Boolean(command()))
        },
        unregisterCommand: (id) => {
          commands.delete(id)
          commands.delete(`${plugin.id}:${id}`)
        },
      }
      for (const [id, command] of Object.entries(plugin.commands ?? {})) {
        commands.set(id, () => Boolean(command(context)))
        commands.set(`${plugin.id}:${id}`, () => Boolean(command(context)))
      }
      const cleanup = plugin.onLoad?.(context)
      this.entries.push({
        plugin,
        storage,
        commands,
        context,
        cleanup: typeof cleanup === 'function' ? cleanup : undefined,
      })
    }
  }

  // -------------------------------------------------------------------------
  // 状态访问
  // -------------------------------------------------------------------------

  get state(): EditorState {
    return this.currentState
  }

  get doc(): EditorState['doc'] {
    return this.currentState.doc
  }

  get selection(): EditorState['selection'] {
    return this.currentState.selection
  }

  get pluginsList(): MoEditorPlugin[] {
    return [...this.plugins]
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0
  }

  // -------------------------------------------------------------------------
  // 事务与历史
  // -------------------------------------------------------------------------

  apply(next: EditorState | null, options: ApplyOptions = {}): boolean {
    if (this.destroyed || !next) return false
    if (next === this.currentState) return false
    const origin = options.origin ?? 'user'
    if (this.readOnly && origin === 'user') return false
    const previous = this.currentState
    if (next.doc === previous.doc) {
      // 仅选区 / storedMarks 变化：不改文档、不进历史，只通知选区订阅者（工具栏状态随之刷新）
      this.currentState = next
      for (const listener of this.selectionListeners) listener(next)
      return true
    }
    const history = options.addToHistory !== false && origin !== 'history'
    if (history) {
      const now = Date.now()
      const tag = options.tag ?? ''
      const coalesce = tag === 'typing' && this.lastHistoryTag === 'typing' && now - this.lastHistoryAt < this.historyGroupingMs && this.undoStack.length > 0
      if (!coalesce) this.undoStack.push({ doc: previous.doc, selection: previous.selection })
      this.lastHistoryAt = now
      this.lastHistoryTag = tag
      this.redoStack = []
    }
    this.currentState = next
    const markdown = serializeMarkdown(next.doc, this.schema)
    const event: MoEditorChangeEvent = { state: next, previous, origin, markdown }
    for (const listener of this.listeners) listener(event)
    for (const entry of this.entries) entry.plugin.onChange?.(markdown, entry.context)
    for (const listener of this.selectionListeners) listener(next)
    return true
  }

  command(fn: MoCommand, options: ApplyOptions = {}): boolean {
    return this.apply(fn(this.currentState), options)
  }

  undo(): boolean {
    if (this.readOnly) return false
    const snapshot = this.undoStack.pop()
    if (!snapshot) return false
    const previous = this.currentState
    this.redoStack.push({ doc: previous.doc, selection: previous.selection })
    this.currentState = {
      ...previous,
      doc: snapshot.doc,
      selection: clampSelection(snapshot.doc, snapshot.selection),
      storedMarks: null,
    }
    this.lastHistoryTag = ''
    const markdown = serializeMarkdown(this.currentState.doc, this.schema)
    const event: MoEditorChangeEvent = { state: this.currentState, previous, origin: 'history', markdown }
    for (const listener of this.listeners) listener(event)
    for (const entry of this.entries) entry.plugin.onChange?.(markdown, entry.context)
    for (const listener of this.selectionListeners) listener(this.currentState)
    return true
  }

  redo(): boolean {
    if (this.readOnly) return false
    const snapshot = this.redoStack.pop()
    if (!snapshot) return false
    const previous = this.currentState
    this.undoStack.push({ doc: previous.doc, selection: previous.selection })
    this.currentState = {
      ...previous,
      doc: snapshot.doc,
      selection: clampSelection(snapshot.doc, snapshot.selection),
      storedMarks: null,
    }
    this.lastHistoryTag = ''
    const markdown = serializeMarkdown(this.currentState.doc, this.schema)
    const event: MoEditorChangeEvent = { state: this.currentState, previous, origin: 'history', markdown }
    for (const listener of this.listeners) listener(event)
    for (const entry of this.entries) entry.plugin.onChange?.(markdown, entry.context)
    for (const listener of this.selectionListeners) listener(this.currentState)
    return true
  }

  clearHistory() {
    this.undoStack = []
    this.redoStack = []
    this.lastHistoryTag = ''
  }

  // -------------------------------------------------------------------------
  // 选区
  // -------------------------------------------------------------------------

  setSelection(anchor: number, head: number = anchor): boolean {
    const next = setSelectionCommand(this.currentState, anchor, head)
    if (next.selection.anchor === this.currentState.selection.anchor && next.selection.head === this.currentState.selection.head) return false
    this.currentState = next
    for (const listener of this.selectionListeners) listener(next)
    return true
  }

  /** 视图同步 DOM 选区时调用：只在选区变化时静默更新，不产生事务 / 历史。 */
  syncSelectionFromDom(anchor: number, head: number): boolean {
    return this.setSelection(anchor, head)
  }

  // -------------------------------------------------------------------------
  // 文档读写
  // -------------------------------------------------------------------------

  getMarkdown(): string {
    return serializeMarkdown(this.currentState.doc, this.schema)
  }

  getHTML(): string {
    return renderHTML(this.currentState.doc, this.schema)
  }

  getJSON(): MoNode {
    return this.currentState.doc
  }

  getText(): string {
    return renderTextContent(this.currentState.doc)
  }

  getSize(): number {
    return docSize(this.currentState.doc)
  }

  setDoc(doc: MoNode, options: { addToHistory?: boolean; origin?: MoEditorChangeOrigin } = {}): boolean {
    const normalized: EditorState['doc'] =
      doc.type === 'doc' && doc.content ? (doc as EditorState['doc']) : { type: 'doc', content: [doc] }
    const error = this.schema.validate(normalized)
    if (error.length > 0) throw new Error(`文档结构非法：${error[0]}`)
    const next: EditorState = {
      ...this.currentState,
      doc: normalized,
      selection: clampSelection(normalized, this.currentState.selection),
      storedMarks: null,
    }
    if (options.addToHistory === false) this.clearHistory()
    return this.apply(next, { origin: options.origin ?? 'api', addToHistory: options.addToHistory })
  }

  setMarkdown(markdown: string, options: { addToHistory?: boolean; origin?: MoEditorChangeOrigin } = {}): boolean {
    const doc = parseMarkdown(this.transformMarkdown(markdown), this.schema)
    return this.setDoc(doc, options)
  }

  resetMarkdown(markdown: string): void {
    const doc = parseMarkdown(this.transformMarkdown(markdown), this.schema)
    this.currentState = createEditorState(this.schema, doc)
    this.clearHistory()
    const event: MoEditorChangeEvent = {
      state: this.currentState,
      previous: this.currentState,
      origin: 'system',
      markdown: serializeMarkdown(doc, this.schema),
    }
    for (const listener of this.listeners) listener(event)
    for (const listener of this.selectionListeners) listener(this.currentState)
  }

  // -------------------------------------------------------------------------
  // 编辑命令
  // -------------------------------------------------------------------------

  insertText(text: string): boolean {
    return this.command((state) => insertTextCommand(state, text), { tag: 'typing', origin: 'user' })
  }

  splitBlock(): boolean {
    return this.command((state) => splitBlockCommand(state), { origin: 'user' })
  }

  deleteSelection(): boolean {
    return this.command((state) => deleteSelectionCommand(state), { origin: 'user' })
  }

  deleteRange(from: number, to: number): boolean {
    return this.command((state) => deleteRange(state, from, to), { origin: 'user' })
  }

  joinBackward(): boolean {
    return this.command((state) => joinBackward(state), { origin: 'user' })
  }

  joinForward(): boolean {
    return this.command((state) => joinForward(state), { origin: 'user' })
  }

  insertMarkdown(markdown: string): boolean {
    const doc = parseMarkdown(this.transformMarkdown(markdown), this.schema)
    return this.command((state) => insertBlockNodes(state, doc.content ?? []), { origin: 'user' })
  }

  insertBlock(node: MoNode): boolean {
    return this.command((state) => insertBlockNodes(state, [node]), { origin: 'user' })
  }

  insertHorizontalRule(): boolean {
    return this.insertBlock(this.schema.createNode('horizontalRule'))
  }

  insertInlineNodes(nodes: MoNode[]): boolean {
    return this.command((state) => insertInlineNodes(state, nodes), { origin: 'user' })
  }

  insertHardBreak(): boolean {
    return this.insertInlineNodes([this.schema.createNode('hardBreak')])
  }

  /** 插入一个原样保留的块级指令（媒体卡 / 样式容器等），原文从 markdown 往返读出。 */
  insertDirectiveBlock(raw: string): boolean {
    return this.insertBlock(this.schema.createNode('directiveBlock', { raw }))
  }

  /**
   * 按原文定位并更新某个指令块（上传占位解析 / 失败标记等）。`updater` 返回 null 时删除该块。
   */
  updateDirectiveBlock(
    matcher: (raw: string) => boolean,
    updater: (raw: string) => string | null,
  ): boolean {
    const { doc, schema } = this.currentState
    const leaf = collectLeafBlocks(doc, schema).find(
      (entry) => entry.node.type === 'directiveBlock' && matcher(String(entry.node.attrs?.raw ?? '')),
    )
    if (!leaf) return false
    const nextRaw = updater(String(leaf.node.attrs?.raw ?? ''))
    const nextDoc = mapNodeAt(doc, leaf.path, () =>
      nextRaw === null ? null : { ...leaf.node, attrs: { raw: nextRaw } },
    )
    const safeDoc: EditorState['doc'] =
      (nextDoc.content ?? []).length > 0
        ? nextDoc
        : { ...nextDoc, content: [schema.createNode('paragraph', undefined, [])] }
    // 指令块是原子节点且内容长度不变，保持用户当前光标 / 选区不跳动
    const selection = clampSelection(safeDoc, this.currentState.selection)
    return this.apply(withState(this.currentState, safeDoc, selection), { origin: 'api' })
  }

  selectAll(): boolean {
    return this.apply(selectAllCommand(this.currentState), { addToHistory: false, origin: 'user' })
  }

  toggleMark(type: string, attrs?: Record<string, unknown>): boolean {
    const mark: MoMark = attrs ? { type, attrs } : { type }
    return this.command((state) => toggleMark(state, mark), { origin: 'user' })
  }

  setMark(type: string, attrs?: Record<string, unknown>): boolean {
    return this.command((state) => setMark(state, { type, attrs }), { origin: 'user' })
  }

  removeMark(type: string, attrs?: Record<string, unknown> | null): boolean {
    return this.command((state) => removeMark(state, type, attrs), { origin: 'user' })
  }

  setBlockType(type: string, attrs?: Record<string, unknown>): boolean {
    return this.command((state) => setBlockType(state, type, attrs), { origin: 'user' })
  }

  setAlign(align: 'left' | 'center' | 'right'): boolean {
    return this.command((state) => setAlignCommand(state, align), { origin: 'user' })
  }

  toggleList(listType: 'bulletList' | 'orderedList'): boolean {
    return this.command((state) => toggleList(state, listType), { origin: 'user' })
  }

  toggleBlockquote(): boolean {
    return this.command((state) => toggleBlockquote(state), { origin: 'user' })
  }

  clearFormatting(): boolean {
    return this.command((state) => clearFormatting(state), { origin: 'user' })
  }

  // -------------------------------------------------------------------------
  // 格式状态与命令
  // -------------------------------------------------------------------------

  getFormatState(): MoEditorFormatState {
    const { doc, selection, storedMarks } = this.currentState
    const { from } = selectionRange(this.currentState)
    const leaf = findTextblockAt(doc, this.schema, from) ?? findLeafAt(doc, this.schema, from)
    const blockType = leaf?.node.type ?? 'paragraph'
    const level = Number(leaf?.node.attrs?.level ?? 1)
    const headingLevel = blockType === 'heading' ? (clamp(level, 1, 6) as 1 | 2 | 3 | 4 | 5 | 6) : null
    const marks = normalizeMarksSafe(
      storedMarks ??
        (leaf?.textblock ? getInlineMarksAt(leaf.node.content ?? [], from - (leaf.start + 1)) : []),
    )
    const markNames: MoEditorFormatMark[] = ['bold', 'italic', 'underline', 'strike', 'code']
    const textStyle = marks.find((mark) => mark.type === 'textStyle')?.attrs ?? {}
    const path = leaf?.path ?? []
    const alignRaw = String(leaf?.node.attrs?.textAlign ?? 'left')
    const align = alignRaw === 'center' || alignRaw === 'right' ? alignRaw : 'left'
    return {
      blockType,
      headingLevel,
      marks: markNames.filter((name) => marks.some((mark) => mark.type === name)),
      align,
      fontSize: textStyle.fontSize != null ? String(textStyle.fontSize) : null,
      fontFamily: textStyle.fontFamily != null ? String(textStyle.fontFamily) : null,
      color: textStyle.color != null ? String(textStyle.color) : null,
      backgroundColor: textStyle.backgroundColor != null ? String(textStyle.backgroundColor) : null,
      inBulletList: Boolean(findAncestorPath(doc, path, 'bulletList')),
      inOrderedList: Boolean(findAncestorPath(doc, path, 'orderedList')),
      inBlockquote: Boolean(findAncestorPath(doc, path, 'blockquote')),
      canUndo: this.canUndo,
      canRedo: this.canRedo,
      editable: !this.readOnly,
    }
  }

  executeFormatCommand(command: MoEditorFormatCommand): MoEditorFormatResult {
    if (this.readOnly) return { ok: false, reason: '编辑器为只读状态' }
    switch (command.command) {
      case 'toggleMark':
        return { ok: this.toggleMark(command.mark) }
      case 'setParagraph':
        return { ok: this.setBlockType('paragraph') }
      case 'setHeading':
        return { ok: this.setBlockType('heading', { level: command.level }) }
      case 'setAlign':
        return { ok: this.setAlign(command.align) }
      case 'toggleList':
        return { ok: this.toggleList(command.list) }
      case 'toggleBlockquote':
        return { ok: this.toggleBlockquote() }
      case 'clearFormatting':
        return { ok: this.clearFormatting() }
      case 'setFontSize':
      case 'setFontFamily':
      case 'setTextColor':
      case 'setBackgroundColor': {
        const attr = TEXT_STYLE_ATTR[command.command]
        if (command.value === null) return { ok: this.removeMark('textStyle', { [attr]: null }) }
        return { ok: this.setMark('textStyle', { [attr]: command.value }) }
      }
      case 'undo':
        return { ok: this.undo() }
      case 'redo':
        return { ok: this.redo() }
      default:
        return { ok: false, reason: '不支持的格式命令' }
    }
  }

  // -------------------------------------------------------------------------
  // 插件与订阅
  // -------------------------------------------------------------------------

  runPluginCommand(id: string, ...args: unknown[]): boolean {
    void args
    for (const entry of this.entries) {
      const command = entry.commands.get(id)
      if (command) return command()
    }
    return false
  }

  handlePluginKeyDown(event: KeyboardEvent): boolean {
    for (const entry of this.entries) {
      if (entry.plugin.handleKeyDown?.(event, entry.context)) return true
    }
    return false
  }

  subscribe(listener: (event: MoEditorChangeEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  subscribeSelection(listener: (state: EditorState) => void): () => void {
    this.selectionListeners.add(listener)
    return () => this.selectionListeners.delete(listener)
  }

  attachRoot(root: HTMLElement | null) {
    this.root = root
  }

  setReadOnly(value: boolean) {
    if (this.readOnly === value) return
    this.readOnly = value
    for (const listener of this.selectionListeners) listener(this.currentState)
  }

  /** 组件卸载会调用 destroy；StrictMode 下再次挂载时用它重新初始化插件。 */
  ensureAlive() {
    if (!this.destroyed) return
    this.destroyed = false
    this.entries = []
    this.setupPlugins()
  }

  destroy() {
    if (this.destroyed) return
    this.destroyed = true
    for (const entry of this.entries) entry.cleanup?.()
    this.entries = []
    this.listeners.clear()
    this.selectionListeners.clear()
  }
}

function normalizeMarksSafe(marks: MoMark[]): MoMark[] {
  return [...marks].sort((a, b) => a.type.localeCompare(b.type))
}