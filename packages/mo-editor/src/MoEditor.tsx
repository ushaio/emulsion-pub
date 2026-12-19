'use client'

import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import { MoEditorCore } from './core/editor-core.ts'
import type {
  MoEditorFormatCommand,
  MoEditorFormatResult,
  MoEditorFormatState,
} from './core/editor-core.ts'
import { MoDomView } from './view/dom-view.ts'
import type { MoEditorPlugin } from './plugin.ts'
import type { MoEditorRuntime } from './runtime.ts'
import type { MoJsonContent } from './model/types.ts'
import './mo-editor.css'

export type { MoJsonContent }

export interface MoEditorProps {
  value?: string
  onChange?: (value: string) => void
  onJsonChange?: (value: MoJsonContent) => void
  contentVersion?: string | number
  placeholder?: string
  className?: string
  language?: 'zh' | 'en'
  readOnly?: boolean
  onPasteFiles?: (files: File[]) => void | Promise<void>
  toolbarAfterRedoAction?: {
    title: string
    onClick: () => void
    icon: React.ReactNode
    disabled?: boolean
  }
  /** 兼容旧包装层的运行时信息；核心编辑能力不依赖它。 */
  runtime?: MoEditorRuntime
  documentId?: string
  documentKind?: 'story' | 'blog'
  plugins?: MoEditorPlugin[]
  showToolbar?: boolean
  /** 底部状态栏：传入即渲染（与 Milkdown 的 statusBar 形态一致） */
  statusBar?: {
    materialCount?: number
    trailing?: React.ReactNode
  }
  /** 正文图片地址解析（与 Milkdown 的 resolveMediaUrl 同义） */
  resolveMediaUrl?: (src: string, photoId?: string) => string
  /** 待上传项的本地预览图 */
  resolveUploadPreview?: (uploadId: string) => string | undefined
  onError?: (error: Error) => void
}

export interface MoEditorHandle {
  getValue: () => string
  setValue: (markdown: string) => void
  getMarkdown: () => string
  setMarkdown: (markdown: string) => void
  getJsonValue: () => MoJsonContent
  setJsonValue: (doc: MoJsonContent) => void
  insertMarkdown: (markdown: string) => void
  insertText: (text: string) => void
  focus: () => void
  setSelection: (anchor: number, head?: number) => void
  setSelectionAtPoint: (point: { left: number; top: number }, options?: { snap?: 'block' }) => boolean
  insertDirectiveBlock: (raw: string) => boolean
  updateDirectiveBlock: (matcher: (raw: string) => boolean, updater: (raw: string) => string | null) => boolean
  getFormatState: () => MoEditorFormatState
  executeFormatCommand: (command: MoEditorFormatCommand) => MoEditorFormatResult
  undo: () => void
  redo: () => void
  runPluginCommand: (id: string, ...args: unknown[]) => boolean
}

const LABELS = {
  zh: {
    bold: '加粗',
    italic: '斜体',
    underline: '下划线',
    strike: '删除线',
    code: '行内代码',
    link: '链接',
    paragraph: '正文',
    heading: '标题',
    bulletList: '无序列表',
    orderedList: '有序列表',
    quote: '引用',
    codeBlock: '代码块',
    divider: '分隔线',
    textColor: '字体颜色',
    background: '字体背景',
    fontFamily: '字体',
    fontSize: '字号',
    fontSizeDec: '减小字号',
    fontSizeInc: '增大字号',
    undo: '撤销',
    redo: '重做',
    source: '源文本',
    placeholder: '开始写作…',
    clearColor: '恢复默认',
    linkUrl: '链接地址',
    linkTitle: '标题（可选）',
    applyLink: '应用',
    removeLink: '移除链接',
    cancel: '取消',
  },
  en: {
    bold: 'Bold',
    italic: 'Italic',
    underline: 'Underline',
    strike: 'Strikethrough',
    code: 'Inline code',
    link: 'Link',
    paragraph: 'Paragraph',
    heading: 'Heading',
    bulletList: 'Bullet list',
    orderedList: 'Ordered list',
    quote: 'Quote',
    codeBlock: 'Code block',
    divider: 'Divider',
    textColor: 'Text color',
    background: 'Text background',
    fontFamily: 'Font',
    fontSize: 'Font size',
    fontSizeDec: 'Decrease font size',
    fontSizeInc: 'Increase font size',
    undo: 'Undo',
    redo: 'Redo',
    source: 'Source',
    placeholder: 'Start writing…',
    clearColor: 'Reset',
    linkUrl: 'Link URL',
    linkTitle: 'Title (optional)',
    applyLink: 'Apply',
    removeLink: 'Remove link',
    cancel: 'Cancel',
  },
} as const

const FONT_FAMILIES: Array<{ value: string; zh: string; en: string; css: string }> = [
  { value: 'sans', zh: '无衬线', en: 'Sans', css: 'ui-sans-serif, system-ui, sans-serif' },
  { value: 'song', zh: '宋体', en: 'Songti', css: '"SimSun", "STSong", "Songti SC", "Noto Serif SC", serif' },
  { value: 'hei', zh: '黑体', en: 'Heiti', css: '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif' },
  { value: 'pingfang', zh: '苹方', en: 'PingFang', css: '"PingFang SC", "PingFang TC", "Hiragino Sans GB", sans-serif' },
  { value: 'kai', zh: '楷体', en: 'Kaiti', css: '"KaiTi", "STKaiti", "Kaiti SC", serif' },
  { value: 'mono', zh: '等宽', en: 'Monospace', css: 'ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, monospace' },
  { value: 'optima', zh: 'Optima', en: 'Optima', css: '"Optima", "Optima-Regular", "PingFang TC", "Helvetica Neue", sans-serif' },
]

const FONT_SIZES = [12, 14, 16, 18, 20, 24, 28, 32, 36, 48]
const DEFAULT_FONT_SIZE = 16

// 与 packages/milkdown/src/color-palette.tsx 的预设色板保持同一套颜色
const BASE_COLORS = [
  '#ffffff', '#ffd6d6', '#ffdeb0', '#ffffc8', '#c8ff00', '#70f0d0', '#a9c8ff', '#ffabd1', '#ff83a8',
  '#d8d8d8', '#ff9f9f', '#ffb58f', '#ffff00', '#6cff78', '#00e8e8', '#72a9ff', '#d94aa8', '#ff4770',
  '#b5b5b5', '#d99e9e', '#ff5d20', '#ffd84a', '#00c900', '#16c8e8', '#087dff', '#a638ef', '#ff2442',
  '#8b8b8b', '#864444', '#ff3c00', '#ffa900', '#36a64b', '#40a9d1', '#064cff', '#7950d8', '#d91f43',
  '#000000', '#8e0d00', '#ff4545', '#d4ac3e', '#247900', '#067da6', '#071db8', '#7a82ac', '#ae173f',
]

type IconName =
  | 'bold' | 'italic' | 'underline' | 'strike' | 'code' | 'link'
  | 'bulletList' | 'orderedList' | 'quote' | 'codeBlock' | 'divider'
  | 'textColor' | 'background' | 'minus' | 'plus' | 'undo' | 'redo' | 'chevron' | 'source'

const ICON_PATHS: Record<IconName, string[]> = {
  bold: ['M6 4h7a4 4 0 0 1 0 8H6z', 'M6 12h8a4 4 0 0 1 0 8H6z'],
  italic: ['M19 4h-9', 'M14 20H5', 'M15 4 9 20'],
  underline: ['M6 4v6a6 6 0 0 0 12 0V4', 'M4 20h16'],
  strike: ['M16 4H9a3 3 0 0 0-2.8 4', 'M14 12a4 4 0 0 1 0 8H6', 'M4 12h16'],
  code: ['m16 18 6-6-6-6', 'M8 6l-6 6 6 6'],
  link: ['M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71', 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71'],
  bulletList: ['M8 6h13', 'M8 12h13', 'M8 18h13', 'M3 6h.01', 'M3 12h.01', 'M3 18h.01'],
  orderedList: ['M10 6h11', 'M10 12h11', 'M10 18h11', 'M4 6h1v4', 'M4 10h2', 'M6 18H4c0-1 2-2 2-3s-1-1.5-2-1'],
  quote: ['M7 7h4v5H7z', 'M13 7h4v5h-4z', 'M7 12c0 2-1 3.5-3 4', 'M13 12c0 2-1 3.5-3 4'],
  codeBlock: ['m10 9-3 3 3 3', 'M14 9l3 3-3 3', 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z'],
  divider: ['M4 12h16'],
  textColor: ['M7 17 12 4l5 13', 'M9 12h6', 'M4 21h16'],
  background: ['M5 5h14v14H5z', 'm8 16 4-9 4 9', 'M10 13h4'],
  minus: ['M5 12h14'],
  plus: ['M12 5v14', 'M5 12h14'],
  undo: ['M9 14 4 9l5-5', 'M4 9h10a6 6 0 0 1 0 12h-3'],
  redo: ['m15 14 5-5-5-5', 'm20 9H10a6 6 0 0 0 0 12h3'],
  chevron: ['m6 9 6 6 6-6'],
  source: ['m10 8-4 4 4 4', 'm14 8 4 4-4 4'],
}

function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICON_PATHS[name].map((d, index) => <path key={index} d={d} />)}
    </svg>
  )
}

type ToolbarButton = {
  id: string
  label: string
  icon: IconName
  active?: boolean
  disabled?: boolean
  run: (core: MoEditorCore) => void
}

type OpenMenu = 'heading' | 'fontFamily' | 'fontSize' | 'textColor' | 'background' | 'link' | null

export const MoEditor = forwardRef<MoEditorHandle, MoEditorProps>(function MoEditor(props, ref) {
  const {
    value,
    onChange,
    onJsonChange,
    contentVersion,
    placeholder,
    className,
    language = 'zh',
    readOnly = false,
    onPasteFiles,
    toolbarAfterRedoAction,
    runtime,
    plugins,
    showToolbar = true,
    statusBar,
    resolveMediaUrl,
    resolveUploadPreview,
    onError,
  } = props

  const coreRef = useRef<MoEditorCore | null>(null)
  if (!coreRef.current) {
    coreRef.current = new MoEditorCore({
      initialMarkdown: value ?? '',
      plugins: plugins ?? [],
      readOnly,
    })
  }
  const core = coreRef.current
  const viewRef = useRef<MoDomView | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const toolbarRef = useRef<HTMLDivElement>(null)
  const onChangeRef = useRef(onChange)
  const onJsonChangeRef = useRef(onJsonChange)
  const onPasteFilesRef = useRef(onPasteFiles)
  const onErrorRef = useRef(onError)
  const resolveMediaUrlRef = useRef(resolveMediaUrl)
  const resolveUploadPreviewRef = useRef(resolveUploadPreview)
  onChangeRef.current = onChange
  onJsonChangeRef.current = onJsonChange
  onPasteFilesRef.current = onPasteFiles
  onErrorRef.current = onError
  resolveMediaUrlRef.current = resolveMediaUrl
  resolveUploadPreviewRef.current = resolveUploadPreview

  const labels = LABELS[language]
  const [formatState, setFormatState] = useState<MoEditorFormatState>(() => core.getFormatState())
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null)
  const [showSource, setShowSource] = useState(false)
  const [linkUrl, setLinkUrl] = useState('')
  const [linkTitle, setLinkTitle] = useState('')
  const [bubble, setBubble] = useState<{ top: number; left: number; visible: boolean }>({ top: 0, left: 0, visible: false })

  // 挂载 DOM 视图
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    // StrictMode 双挂载：上一次卸载已 destroy 核心，这里重新拉起插件
    core.ensureAlive()
    const view = new MoDomView(core, container, {
      placeholder: placeholder ?? labels.placeholder,
      readOnly: core.readOnly,
      language,
      onPasteFiles: (files) => onPasteFilesRef.current?.(files),
      onError: (error) => onErrorRef.current?.(error instanceof Error ? error : new Error(String(error))),
      resolveMediaUrl: (src, photoId) => resolveMediaUrlRef.current?.(src, photoId) ?? src,
      resolveUploadPreview: (uploadId) => resolveUploadPreviewRef.current?.(uploadId),
    })
    viewRef.current = view
    return () => {
      view.destroy()
      viewRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [core])

  // 预览 / 地址解析变化时重绘（不改文档，仅刷新媒体卡片显示）
  useEffect(() => {
    viewRef.current?.render(true)
  }, [resolveMediaUrl, resolveUploadPreview])

  // 占位符 / 只读状态同步到视图
  useEffect(() => {
    viewRef.current?.setPlaceholder(placeholder ?? labels.placeholder)
  }, [placeholder, labels.placeholder])

  useEffect(() => {
    core.setReadOnly(readOnly)
    viewRef.current?.setReadOnly(readOnly)
    setFormatState(core.getFormatState())
  }, [core, readOnly])

  // 外部 value / contentVersion 变化时回填（本地输入回传的同值不会触发重置）
  const versionRef = useRef(contentVersion)
  useEffect(() => {
    const versionChanged = contentVersion !== versionRef.current
    versionRef.current = contentVersion
    if (value === undefined) return
    if (!versionChanged && value === core.getMarkdown()) return
    core.resetMarkdown(value)
    setFormatState(core.getFormatState())
  }, [core, value, contentVersion])

  // 用 ref 读取最新值，避免 selectionchange 监听因状态变化反复重绑
  const readOnlyRef = useRef(readOnly)
  const showSourceRef = useRef(showSource)
  readOnlyRef.current = readOnly
  showSourceRef.current = showSource

  // 选中文本时的悬浮工具栏（Milkdown Crepe Toolbar 的对齐版本）
  const updateBubble = useCallback(() => {
    if (readOnlyRef.current || showSourceRef.current) {
      setBubble((current) => (current.visible ? { ...current, visible: false } : current))
      return
    }
    const selection = window.getSelection()
    const canvas = containerRef.current?.querySelector('.mo-editor-canvas')
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed || !canvas) {
      setBubble((current) => (current.visible ? { ...current, visible: false } : current))
      return
    }
    const range = selection.getRangeAt(0)
    if (!canvas.contains(range.commonAncestorContainer)) {
      setBubble((current) => (current.visible ? { ...current, visible: false } : current))
      return
    }
    const rect = range.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) return
    const left = Math.min(window.innerWidth - 190, Math.max(8, rect.left + rect.width / 2 - 150))
    const top = Math.max(8, rect.top - 46)
    setBubble({ top, left, visible: true })
  }, [])

  // 订阅状态：更新工具栏 + 通知宿主
  useEffect(() => {
    const unsubscribeChange = core.subscribe((event) => {
      setFormatState(core.getFormatState())
      if (event.origin === 'system') return
      onChangeRef.current?.(event.markdown)
      onJsonChangeRef.current?.(core.getJSON() as MoJsonContent)
    })
    const unsubscribeSelection = core.subscribeSelection(() => {
      setFormatState(core.getFormatState())
      updateBubble()
    })
    return () => {
      unsubscribeChange()
      unsubscribeSelection()
    }
  }, [core, updateBubble])

  useEffect(() => {
    const onSelectionChange = () => updateBubble()
    document.addEventListener('selectionchange', onSelectionChange)
    window.addEventListener('scroll', onSelectionChange, true)
    window.addEventListener('resize', onSelectionChange)
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange)
      window.removeEventListener('scroll', onSelectionChange, true)
      window.removeEventListener('resize', onSelectionChange)
    }
  }, [updateBubble])

  useEffect(() => {
    if (showSource) setBubble((current) => ({ ...current, visible: false }))
  }, [showSource])

  // 卸载时销毁核心（插件清理等）
  useEffect(() => {
    return () => {
      core.destroy()
    }
  }, [core])

  // 点击工具栏外部时收起菜单
  useEffect(() => {
    if (!openMenu) return
    const onPointerDown = (event: MouseEvent) => {
      if (toolbarRef.current?.contains(event.target as Node)) return
      setOpenMenu(null)
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [openMenu])

  useImperativeHandle(
    ref,
    () => ({
      getValue: () => core.getMarkdown(),
      setValue: (markdown: string) => {
        core.resetMarkdown(markdown)
        setFormatState(core.getFormatState())
        // 句柄写入（AI 改稿 / 整篇替换）需要通知宿主，父组件 state 才会跟进
        onChangeRef.current?.(core.getMarkdown())
        onJsonChangeRef.current?.(core.getJSON() as MoJsonContent)
      },
      getMarkdown: () => core.getMarkdown(),
      setMarkdown: (markdown: string) => {
        core.resetMarkdown(markdown)
        setFormatState(core.getFormatState())
        onChangeRef.current?.(core.getMarkdown())
        onJsonChangeRef.current?.(core.getJSON() as MoJsonContent)
      },
      getJsonValue: () => core.getJSON() as MoJsonContent,
      setJsonValue: (doc: MoJsonContent) => {
        core.setDoc(doc, { addToHistory: false, origin: 'api' })
        core.clearHistory()
        setFormatState(core.getFormatState())
        onChangeRef.current?.(core.getMarkdown())
        onJsonChangeRef.current?.(core.getJSON() as MoJsonContent)
      },
      insertMarkdown: (markdown: string) => {
        core.insertMarkdown(markdown)
      },
      insertText: (text: string) => {
        core.insertText(text)
      },
      focus: () => {
        viewRef.current?.focus()
      },
      setSelection: (anchor: number, head: number = anchor) => {
        if (core.setSelection(anchor, head)) viewRef.current?.restoreSelection()
      },
      setSelectionAtPoint: (point, options) => viewRef.current?.setSelectionAtPoint(point, options) ?? false,
      insertDirectiveBlock: (raw: string) => core.insertDirectiveBlock(raw),
      updateDirectiveBlock: (matcher, updater) => core.updateDirectiveBlock(matcher, updater),
      getFormatState: () => core.getFormatState(),
      executeFormatCommand: (command: MoEditorFormatCommand) => core.executeFormatCommand(command),
      undo: () => {
        core.undo()
      },
      redo: () => {
        core.redo()
      },
      runPluginCommand: (id: string, ...args: unknown[]) => core.runPluginCommand(id, ...args),
    }),
    [core],
  )

  const runCommand = useCallback((event: React.MouseEvent, action: () => void) => {
    event.preventDefault()
    action()
    setOpenMenu(null)
    viewRef.current?.focus()
  }, [])

  const runMenuAction = useCallback((action: () => void) => {
    action()
    setOpenMenu(null)
    viewRef.current?.focus()
  }, [])

  const fontFamilyLabel = useMemo(() => {
    const value = formatState.fontFamily
    if (!value) return language === 'zh' ? '字体' : 'Font'
    return FONT_FAMILIES.find((item) => item.value === value)?.[language] ?? value
  }, [formatState.fontFamily, language])

  const fontSizeLabel = formatState.fontSize
    ? `${parseInt(formatState.fontSize, 10) || formatState.fontSize}px`
    : language === 'zh' ? '字号' : 'Size'

  const stepFontSize = (delta: number) => {
    const current = formatState.fontSize ? parseInt(formatState.fontSize, 10) : DEFAULT_FONT_SIZE
    const next = Math.min(72, Math.max(10, (Number.isFinite(current) ? current : DEFAULT_FONT_SIZE) + delta))
    core.executeFormatCommand({ command: 'setFontSize', value: String(next) })
  }

  const toolbarButtons: ToolbarButton[] = [
    { id: 'bold', label: labels.bold, icon: 'bold', active: formatState.marks.includes('bold'), run: (instance) => instance.toggleMark('bold') },
    { id: 'italic', label: labels.italic, icon: 'italic', active: formatState.marks.includes('italic'), run: (instance) => instance.toggleMark('italic') },
    { id: 'strike', label: labels.strike, icon: 'strike', active: formatState.marks.includes('strike'), run: (instance) => instance.toggleMark('strike') },
    { id: 'code', label: labels.code, icon: 'code', active: formatState.marks.includes('code'), run: (instance) => instance.toggleMark('code') },
    { id: 'bulletList', label: labels.bulletList, icon: 'bulletList', active: formatState.inBulletList, run: (instance) => instance.toggleList('bulletList') },
    { id: 'orderedList', label: labels.orderedList, icon: 'orderedList', active: formatState.inOrderedList, run: (instance) => instance.toggleList('orderedList') },
    { id: 'quote', label: labels.quote, icon: 'quote', active: formatState.inBlockquote, run: (instance) => instance.toggleBlockquote() },
    { id: 'codeBlock', label: labels.codeBlock, icon: 'codeBlock', active: formatState.blockType === 'codeBlock', run: (instance) => instance.setBlockType(formatState.blockType === 'codeBlock' ? 'paragraph' : 'codeBlock') },
    { id: 'divider', label: labels.divider, icon: 'divider', run: (instance) => instance.insertHorizontalRule() },
  ]

  const resolvedTheme = runtime?.resolvedTheme ?? 'light'
  const charCount = core.getText().length
  const markdownSource = showSource ? core.getMarkdown() : ''

  return (
    <div
      className={`tiptap-editor mo-editor ${resolvedTheme === 'dark' ? 'tiptap-dark' : 'tiptap-light'} ${className ?? ''}`}
      data-editor="mo-editor"
    >
      {showToolbar && !readOnly && (
        <div className="mo-editor-top-bar" ref={toolbarRef}>
          <div className="mo-editor-top-bar-inner tiptap-toolbar-scroll" role="toolbar">
            {/* 段落 / 标题选择 */}
            <div className="mo-editor-menu-wrap">
              <button
                type="button"
                className="mo-editor-selector"
                title={labels.heading}
                aria-label={labels.heading}
                aria-expanded={openMenu === 'heading' ? true : undefined}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setOpenMenu(openMenu === 'heading' ? null : 'heading')}
              >
                <span>{formatState.headingLevel ? `${language === 'zh' ? '标题' : 'Heading'} ${formatState.headingLevel}` : labels.paragraph}</span>
                <Icon name="chevron" size={13} />
              </button>
              {openMenu === 'heading' && (
                <div className="mo-editor-dropdown" role="menu">
                  <button
                    type="button"
                    className={formatState.blockType === 'paragraph' ? 'is-active' : undefined}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => runMenuAction(() => core.setBlockType('paragraph'))}
                  >
                    {labels.paragraph}
                  </button>
                  {[1, 2, 3, 4, 5, 6].map((level) => (
                    <button
                      key={level}
                      type="button"
                      className={formatState.headingLevel === level ? 'is-active' : undefined}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => runMenuAction(() => core.setBlockType('heading', { level }))}
                    >
                      {language === 'zh' ? '标题' : 'Heading'} {level}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <span className="mo-editor-divider" />

            {/* 字体 / 颜色 / 字号 */}
            <div className="mo-editor-menu-wrap">
              <button
                type="button"
                className="mo-editor-selector"
                title={labels.fontFamily}
                aria-label={labels.fontFamily}
                aria-expanded={openMenu === 'fontFamily' ? true : undefined}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setOpenMenu(openMenu === 'fontFamily' ? null : 'fontFamily')}
              >
                <span>{fontFamilyLabel}</span>
                <Icon name="chevron" size={13} />
              </button>
              {openMenu === 'fontFamily' && (
                <div className="mo-editor-dropdown" role="menu">
                  {FONT_FAMILIES.map((font) => (
                    <button
                      key={font.value}
                      type="button"
                      className={formatState.fontFamily === font.value ? 'is-active' : undefined}
                      style={{ fontFamily: font.css }}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => runMenuAction(() => core.executeFormatCommand({ command: 'setFontFamily', value: font.value }))}
                    >
                      {font[language]}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="mo-editor-menu-wrap">
              <button
                type="button"
                className="mo-editor-icon-button mo-editor-color-trigger"
                title={labels.textColor}
                aria-label={labels.textColor}
                aria-expanded={openMenu === 'textColor' ? true : undefined}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setOpenMenu(openMenu === 'textColor' ? null : 'textColor')}
              >
                <Icon name="textColor" size={18} />
                <span className="mo-editor-color-bar" style={{ background: formatState.color ?? 'currentColor' }} />
              </button>
              {openMenu === 'textColor' && (
                <div className="mo-editor-color-popover" role="dialog" aria-label={labels.textColor}>
                  <div className="mo-editor-color-grid">
                    {BASE_COLORS.map((color) => (
                      <button
                        key={color}
                        type="button"
                        title={color}
                        style={{ background: color }}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => runMenuAction(() => core.executeFormatCommand({ command: 'setTextColor', value: color }))}
                      />
                    ))}
                  </div>
                  <button
                    type="button"
                    className="mo-editor-color-reset"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => runMenuAction(() => core.executeFormatCommand({ command: 'setTextColor', value: null }))}
                  >
                    {labels.clearColor}
                  </button>
                </div>
              )}
            </div>

            <div className="mo-editor-menu-wrap">
              <button
                type="button"
                className="mo-editor-icon-button mo-editor-color-trigger"
                title={labels.background}
                aria-label={labels.background}
                aria-expanded={openMenu === 'background' ? true : undefined}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setOpenMenu(openMenu === 'background' ? null : 'background')}
              >
                <Icon name="background" size={18} />
                <span className="mo-editor-color-bar" style={{ background: formatState.backgroundColor ?? 'transparent' }} />
              </button>
              {openMenu === 'background' && (
                <div className="mo-editor-color-popover" role="dialog" aria-label={labels.background}>
                  <div className="mo-editor-color-grid">
                    {BASE_COLORS.map((color) => (
                      <button
                        key={color}
                        type="button"
                        title={color}
                        style={{ background: color }}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => runMenuAction(() => core.executeFormatCommand({ command: 'setBackgroundColor', value: color }))}
                      />
                    ))}
                  </div>
                  <button
                    type="button"
                    className="mo-editor-color-reset"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => runMenuAction(() => core.executeFormatCommand({ command: 'setBackgroundColor', value: null }))}
                  >
                    {labels.clearColor}
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              className="mo-editor-icon-button"
              title={labels.fontSizeDec}
              aria-label={labels.fontSizeDec}
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => runCommand(event, () => stepFontSize(-1))}
            >
              <Icon name="minus" size={16} />
            </button>
            <div className="mo-editor-menu-wrap">
              <button
                type="button"
                className="mo-editor-selector"
                title={labels.fontSize}
                aria-label={labels.fontSize}
                aria-expanded={openMenu === 'fontSize' ? true : undefined}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setOpenMenu(openMenu === 'fontSize' ? null : 'fontSize')}
              >
                <span>{fontSizeLabel}</span>
                <Icon name="chevron" size={13} />
              </button>
              {openMenu === 'fontSize' && (
                <div className="mo-editor-dropdown mo-editor-size-dropdown" role="menu">
                  {FONT_SIZES.map((size) => (
                    <button
                      key={size}
                      type="button"
                      className={formatState.fontSize === `${size}px` ? 'is-active' : undefined}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => runMenuAction(() => core.executeFormatCommand({ command: 'setFontSize', value: String(size) }))}
                    >
                      {size}px
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button
              type="button"
              className="mo-editor-icon-button"
              title={labels.fontSizeInc}
              aria-label={labels.fontSizeInc}
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => runCommand(event, () => stepFontSize(1))}
            >
              <Icon name="plus" size={16} />
            </button>

            <span className="mo-editor-divider" />

            {toolbarButtons.map((button) => (
              <button
                key={button.id}
                type="button"
                title={button.label}
                aria-label={button.label}
                aria-pressed={button.active ? true : undefined}
                disabled={button.disabled}
                className={`mo-editor-icon-button${button.active ? ' is-active' : ''}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => runCommand(event, () => button.run(core))}
              >
                <Icon name={button.icon} size={18} />
              </button>
            ))}

            {/* 链接 */}
            <div className="mo-editor-menu-wrap">
              <button
                type="button"
                className="mo-editor-icon-button"
                title={labels.link}
                aria-label={labels.link}
                aria-expanded={openMenu === 'link' ? true : undefined}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  if (openMenu === 'link') {
                    setOpenMenu(null)
                    return
                  }
                  setLinkUrl('')
                  setLinkTitle('')
                  setOpenMenu('link')
                }}
              >
                <Icon name="link" size={18} />
              </button>
              {openMenu === 'link' && (
                <div className="mo-editor-link-popover" role="dialog" aria-label={labels.link}>
                  <label>
                    <span>{labels.linkUrl}</span>
                    <input
                      type="url"
                      value={linkUrl}
                      placeholder="https://"
                      onChange={(event) => setLinkUrl(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          const href = linkUrl.trim()
                          if (!href) return
                          runMenuAction(() => core.setMark('link', { href, title: linkTitle.trim() || null }))
                        }
                      }}
                    />
                  </label>
                  <label>
                    <span>{labels.linkTitle}</span>
                    <input type="text" value={linkTitle} onChange={(event) => setLinkTitle(event.target.value)} />
                  </label>
                  <div className="mo-editor-link-actions">
                    <button
                      type="button"
                      className="mo-editor-link-apply"
                      disabled={!linkUrl.trim()}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        const href = linkUrl.trim()
                        if (!href) return
                        runMenuAction(() => core.setMark('link', { href, title: linkTitle.trim() || null }))
                      }}
                    >
                      {labels.applyLink}
                    </button>
                    <button
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => runMenuAction(() => core.removeMark('link'))}
                    >
                      {labels.removeLink}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <span className="mo-editor-divider" />

            <button
              type="button"
              className="mo-editor-icon-button"
              title={labels.undo}
              aria-label={labels.undo}
              disabled={!formatState.canUndo}
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => runCommand(event, () => core.undo())}
            >
              <Icon name="undo" size={18} />
            </button>
            <button
              type="button"
              className="mo-editor-icon-button"
              title={labels.redo}
              aria-label={labels.redo}
              disabled={!formatState.canRedo}
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => runCommand(event, () => core.redo())}
            >
              <Icon name="redo" size={18} />
            </button>
            {toolbarAfterRedoAction ? (
              <button
                type="button"
                className="mo-editor-icon-button"
                title={toolbarAfterRedoAction.title}
                aria-label={toolbarAfterRedoAction.title}
                disabled={toolbarAfterRedoAction.disabled}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => runCommand(event, toolbarAfterRedoAction.onClick)}
              >
                {toolbarAfterRedoAction.icon}
              </button>
            ) : null}
          </div>
        </div>
      )}
      {bubble.visible && !readOnly && !showSource && (
        <div
          className="mo-editor-bubble"
          role="toolbar"
          aria-label={language === 'zh' ? '文本样式' : 'Text formatting'}
          style={{ top: bubble.top, left: bubble.left }}
        >
          {([
            { id: 'bold', icon: 'bold', label: labels.bold, mark: 'bold' },
            { id: 'italic', icon: 'italic', label: labels.italic, mark: 'italic' },
            { id: 'underline', icon: 'underline', label: labels.underline, mark: 'underline' },
            { id: 'strike', icon: 'strike', label: labels.strike, mark: 'strike' },
            { id: 'code', icon: 'code', label: labels.code, mark: 'code' },
          ] as const).map((item) => (
            <button
              key={item.id}
              type="button"
              title={item.label}
              aria-label={item.label}
              aria-pressed={formatState.marks.includes(item.mark) ? true : undefined}
              className={`mo-editor-icon-button${formatState.marks.includes(item.mark) ? ' is-active' : ''}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => runCommand(event, () => core.toggleMark(item.mark))}
            >
              <Icon name={item.icon} size={16} />
            </button>
          ))}
        </div>
      )}
      <div className="mo-editor-surface" ref={containerRef} hidden={showSource} />
      {showSource && (
        <textarea
          className="mo-editor-source"
          aria-label={language === 'zh' ? 'Markdown 源文本（只读）' : 'Markdown source (read only)'}
          value={markdownSource}
          readOnly
          spellCheck={false}
        />
      )}
      {statusBar && (
        <div className="mo-editor-status">
          <span>
            {charCount} {language === 'zh' ? '字' : 'characters'}
            {statusBar.materialCount !== undefined &&
              ` · ${statusBar.materialCount} ${language === 'zh' ? '张素材' : 'photos'}`}
          </span>
          <span className="mo-editor-status-actions">
            {statusBar.trailing}
            <button
              type="button"
              className="mo-editor-source-toggle"
              aria-pressed={showSource}
              onClick={() => setShowSource((current) => !current)}
            >
              <Icon name="source" size={14} />
              {labels.source}
            </button>
          </span>
        </div>
      )}
    </div>
  )
})

MoEditor.displayName = 'MoEditor'
export default MoEditor