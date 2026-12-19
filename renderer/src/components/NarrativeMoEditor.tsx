/**
 * mo-editor 的桌面端包装层。
 *
 * 页面（叙事编辑器）原本面向 `NarrativeMilkdownEditorHandle` 编程：保存读取、素材插入、
 * 上传占位解析、AI 改稿、拖放定位都走这套句柄。这里把自研 `MoEditor` 的句柄适配成
 * 同一套 `MilkdownEditorHandle` 契约，页面切换编辑器时不需要改调用方：
 *
 * - 正文格式：对外仍是 Markdown。进入 `MoEditor` 时由它的核心把 Markdown 解析成自己的
 *   文档模型（JSON 树），修改后任何一次 onChange 都序列化回 Markdown，所以切换编辑器
 *   内容自然携带；
 * - Milkdown 专有块：`::media{…}`（图片 / 图集 / 上传占位 / 链接卡）与 `:::text-style{…}`
 *   等容器在 mo-editor 中以原文保留（`directiveBlock`），上传占位的解析 / 失败也通过对
 *   指令原文的定点替换完成，切回 Milkdown 后仍按原格式解析；
 * - 自动化 / Agent：以 `kind: 'mo-editor'` 注册到 `targets.ts`，能力声明与 Milkdown 一致。
 */

import { forwardRef, useCallback, useEffect, useRef } from 'react'
import type { ReactNode, RefObject } from 'react'
import { MoEditor } from '@mo-gallery/mo-editor'
import type { MoEditorFormatCommand, MoEditorHandle } from '@mo-gallery/mo-editor'
import { buildMediaMarkdown } from '@mo-gallery/milkdown'
import { resolveAssetUrl } from '@/lib/api/core'
import type { PhotoDto } from '@/lib/api/types'
import type {
  MilkdownEditorHandle,
  MilkdownFormatCommand,
  MilkdownFormatResult,
  MilkdownKeyInput,
  MilkdownTextEdit,
  MilkdownTextEditResult,
} from '@mo-gallery/milkdown'
import type { NarrativeMilkdownEditorHandle } from '@/components/NarrativeMilkdownEditor'
import { createMilkdownAdapter, registerEditorTarget } from '@/lib/editor/targets'

export type NarrativeMoEditorHandle = NarrativeMilkdownEditorHandle

export interface NarrativeMoEditorProps {
  value: string
  onChange: (markdown: string) => void
  contentVersion?: string | number
  readOnly?: boolean
  placeholder?: string
  className?: string
  target?: { documentId: string; documentKind: 'story' }
  onPasteFiles?: (files: File[]) => void | Promise<void>
  token?: string | null
  photos?: PhotoDto[]
  cdnDomain?: string
  /** 待传项 id → 本地预览图（上传占位卡渲染预览用，与 Milkdown 同口径） */
  pendingPreviews?: Map<string, string>
  toolbarAfterRedoAction?: {
    title: string
    onClick: () => void
    icon?: ReactNode
    disabled?: boolean
  }
  statusBar?: {
    materialCount?: number
    trailing?: ReactNode
  }
  onError?: (error: Error) => void
  onAiTaskLockChange?: (locked: boolean) => void
  language?: 'zh' | 'en'
}

// ---------------------------------------------------------------------------
// 媒体指令（`::media{…}`）原文工具
// ---------------------------------------------------------------------------

function escapeDirectiveValue(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll("'", '&#39;')
}

function unescapeDirectiveValue(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
}

function buildDirective(name: string, attrs: Record<string, string | undefined>): string {
  const parts = Object.entries(attrs)
    .filter(([, value]) => value !== undefined && value !== '')
    .map(([key, value]) => `${key}="${escapeDirectiveValue(String(value))}"`)
  return `::${name}{${parts.join(' ')}}`
}

function directiveAttr(raw: string, key: string): string | null {
  const match = raw.match(new RegExp(`${key}="([^"]*)"`))
  return match ? unescapeDirectiveValue(match[1]) : null
}

function setDirectiveAttr(raw: string, key: string, value: string): string {
  const attr = `${key}="${escapeDirectiveValue(value)}"`
  const regex = new RegExp(`${key}="[^"]*"`)
  if (regex.test(raw)) return raw.replace(regex, attr)
  return raw.replace(/\}\s*$/, ` ${attr}}`)
}

/** 把指令里的上传占位替换成已上传的单图（画廊则只替换对应格子）。 */
function resolveUploadInDirective(raw: string, uploadId: string, image: { src: string; alt?: string; photoId?: string }): string {
  const kind = directiveAttr(raw, 'kind')
  if (kind === 'gallery') {
    const imagesRaw = directiveAttr(raw, 'images')
    if (imagesRaw) {
      try {
        const images = JSON.parse(imagesRaw)
        if (Array.isArray(images)) {
          const next = images.map((entry: unknown) => {
            if (!entry || typeof entry !== 'object' || (entry as Record<string, unknown>).uploadId !== uploadId) return entry
            const rest = { ...(entry as Record<string, unknown>) }
            delete rest.uploadId
            delete rest.status
            return {
              ...rest,
              src: image.src,
              ...(image.alt ? { alt: image.alt } : {}),
              ...(image.photoId ? { photoId: image.photoId } : {}),
            }
          })
          return setDirectiveAttr(raw, 'images', JSON.stringify(next))
        }
      } catch {
        // JSON 损坏：退回整条替换
      }
    }
  }
  const attrs: Record<string, string | undefined> = { kind: 'image', src: image.src }
  if (image.alt) attrs.title = image.alt
  if (image.photoId) attrs.photoId = image.photoId
  for (const key of ['width', 'align', 'caption']) {
    const value = directiveAttr(raw, key)
    if (value) attrs[key] = value
  }
  return buildDirective('media', attrs)
}

// ---------------------------------------------------------------------------
// MoEditor handle -> MilkdownEditorHandle
// ---------------------------------------------------------------------------

function createAdaptedHandle(moRef: RefObject<MoEditorHandle | null>): MilkdownEditorHandle {
  const getMo = () => moRef.current
  return {
    getValue: () => getMo()?.getMarkdown() ?? '',
    insertMarkdown: (markdown) => {
      getMo()?.insertMarkdown(markdown)
    },
    insertMedia: (media) => {
      getMo()?.insertMarkdown(buildMediaMarkdown(media))
    },
    focus: () => {
      getMo()?.focus()
    },
    applyTextEdit: async (edit: MilkdownTextEdit): Promise<MilkdownTextEditResult> => {
      const handle = getMo()
      if (!handle) return { ok: false, reason: '编辑器还没有就绪，稍后再试。' }
      const current = handle.getMarkdown()
      if (edit.scope === 'document') {
        handle.setValue(edit.replace)
        return { ok: true }
      }
      const find = edit.find ?? ''
      if (!find.trim()) return { ok: false, reason: '缺少要替换的原文。' }
      const index = current.indexOf(find)
      if (index < 0) return { ok: false, reason: '正文中找不到要修改的原文。' }
      if (current.indexOf(find, index + find.length) >= 0) {
        return { ok: false, reason: '要修改的原文在正文中出现多次，无法唯一定位。' }
      }
      handle.setValue(current.slice(0, index) + edit.replace + current.slice(index + find.length))
      return { ok: true }
    },
    insertImageUploadPlaceholder: ({ uploadId, fileName, status }) => {
      const raw = buildDirective('media', { kind: 'upload', uploadId, title: fileName, status: status ?? 'uploading' })
      getMo()?.insertDirectiveBlock(raw)
    },
    resolveImageUploadPlaceholder: (uploadId, image) => {
      const escaped = escapeDirectiveValue(uploadId)
      return (
        getMo()?.updateDirectiveBlock(
          (raw) => raw.includes(`uploadId="${escaped}"`),
          (raw) => resolveUploadInDirective(raw, uploadId, image),
        ) ?? false
      )
    },
    failImageUploadPlaceholder: (uploadId) => {
      const escaped = escapeDirectiveValue(uploadId)
      getMo()?.updateDirectiveBlock(
        (raw) => raw.includes(`uploadId="${escaped}"`),
        (raw) => setDirectiveAttr(raw, 'status', 'failed'),
      )
    },
    refreshUploadPreviews: () => {
      // mo-editor 的占位卡只显示文件名与状态，没有需要刷新的本地预览
    },
    getFormatState: () => getMo()?.getFormatState() ?? null,
    executeFormatCommand: (command: MilkdownFormatCommand): MilkdownFormatResult => {
      const handle = getMo()
      if (!handle) return { ok: false, reason: '编辑器尚未就绪' }
      return handle.executeFormatCommand(command as MoEditorFormatCommand)
    },
    setSelection: (from, to) => {
      getMo()?.setSelection(from, to)
      return true
    },
    setSelectionAtPoint: (point, options) => getMo()?.setSelectionAtPoint(point, options) ?? false,
    setContent: (content) => {
      const handle = getMo()
      if (!handle) return false
      handle.setValue(content)
      return true
    },
    typeText: (text) => {
      const handle = getMo()
      if (!handle) return false
      handle.insertText(text)
      return true
    },
    pressKey: (input: MilkdownKeyInput) => {
      const handle = getMo()
      if (!handle) return false
      const mod = Boolean(input.ctrlKey || input.metaKey)
      const key = input.key.toLowerCase()
      if (mod && key === 'z') {
        if (input.shiftKey) handle.redo()
        else handle.undo()
        return true
      }
      if (mod && key === 'y') {
        handle.redo()
        return true
      }
      const markMap: Record<string, 'bold' | 'italic' | 'underline' | 'code'> = {
        b: 'bold',
        i: 'italic',
        u: 'underline',
        e: 'code',
      }
      if (mod && markMap[key]) {
        handle.executeFormatCommand({ command: 'toggleMark', mark: markMap[key] })
        return true
      }
      if (!mod && !input.altKey && input.key.length === 1) {
        handle.insertText(input.key)
        return true
      }
      return false
    },
    getListMetrics: () => [] as unknown as ReturnType<MilkdownEditorHandle['getListMetrics']>,
  }
}

// ---------------------------------------------------------------------------
// React 包装层
// ---------------------------------------------------------------------------

export const NarrativeMoEditor = forwardRef<NarrativeMoEditorHandle, NarrativeMoEditorProps>(
  function NarrativeMoEditor(props, ref) {
    const {
      value,
      onChange,
      contentVersion,
      readOnly = false,
      placeholder,
      className,
      target,
      onPasteFiles,
      token,
      photos,
      cdnDomain,
      pendingPreviews,
      toolbarAfterRedoAction,
      statusBar,
      onError,
      onAiTaskLockChange,
      language = 'zh',
    } = props

    const moRef = useRef<MoEditorHandle | null>(null)
    const previewsRef = useRef(pendingPreviews)
    previewsRef.current = pendingPreviews
    const resolveMediaUrl = useCallback((src: string, photoId?: string) => {
      const photo = photoId ? photos?.find((entry) => entry.id === photoId) : undefined
      return resolveAssetUrl(photo?.url || src, cdnDomain)
    }, [cdnDomain, photos])
    const resolveUploadPreview = useCallback((uploadId: string) => previewsRef.current?.get(uploadId), [pendingPreviews])
    void token
    const adaptedRef = useRef<MilkdownEditorHandle | null>(null)
    if (!adaptedRef.current) adaptedRef.current = createAdaptedHandle(moRef)

    useEffect(() => {
      const handle = adaptedRef.current
      if (!handle) return
      if (typeof ref === 'function') ref(handle)
      else if (ref) ref.current = handle
      return () => {
        if (typeof ref === 'function') ref(null)
        else if (ref) ref.current = null
      }
    }, [ref])

    useEffect(() => {
      onAiTaskLockChange?.(false)
    }, [onAiTaskLockChange])

    useEffect(() => {
      if (!target || !adaptedRef.current) return
      return registerEditorTarget(target.documentId, target.documentKind, createMilkdownAdapter(adaptedRef.current, 'mo-editor'))
    }, [target?.documentId, target?.documentKind])

    return (
      <MoEditor
        ref={moRef}
        value={value}
        onChange={onChange}
        contentVersion={contentVersion}
        readOnly={readOnly}
        placeholder={placeholder}
        className={className}
        onPasteFiles={onPasteFiles}
        resolveMediaUrl={resolveMediaUrl}
        resolveUploadPreview={resolveUploadPreview}
        toolbarAfterRedoAction={
          toolbarAfterRedoAction
            ? { ...toolbarAfterRedoAction, icon: toolbarAfterRedoAction.icon ?? null }
            : undefined
        }
        statusBar={statusBar}
        onError={onError}
        language={language}
      />
    )
  },
)

NarrativeMoEditor.displayName = 'NarrativeMoEditor'
export default NarrativeMoEditor