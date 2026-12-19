/**
 * TipTap 编辑器在叙事页的包装层：把 TipTap 句柄适配成 `NarrativeMilkdownEditorHandle`
 * （即 `MilkdownEditorHandle` 契约），这样在 TipTap / Milkdown / mo-editor 三个编辑器之间
 * 切换时，页面（保存、素材插入、上传占位、状态栏）仍走同一套调用。
 *
 * 注意：TipTap 的正文格式是 HTML，`getValue()` 返回 HTML；其余两个编辑器返回 Markdown。
 */

import { forwardRef, useEffect, useRef } from 'react'
import type { ReactNode, RefObject } from 'react'
import NarrativeTipTapEditor from '@/components/NarrativeTipTapEditor'
import type { NarrativeTipTapEditorHandle } from '@/components/NarrativeTipTapEditor'
import { buildMediaMarkdown } from '@mo-gallery/milkdown'
import type {
  MilkdownEditorHandle,
  MilkdownFormatCommand,
  MilkdownFormatResult,
  MilkdownKeyInput,
  MilkdownTextEdit,
  MilkdownTextEditResult,
} from '@mo-gallery/milkdown'
import type { NarrativeMilkdownEditorHandle } from '@/components/NarrativeMilkdownEditor'

export interface NarrativeTipTapStoryEditorProps {
  value: string
  contentVersion?: string | number
  readOnly?: boolean
  placeholder?: string
  className?: string
  target?: { documentId: string; documentKind: 'story' }
  onChange: (html: string) => void
  onPasteFiles?: (files: File[]) => void | Promise<void>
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
  onAiTaskLockChange?: (locked: boolean) => void
}

function createAdaptedHandle(tapRef: RefObject<NarrativeTipTapEditorHandle | null>): MilkdownEditorHandle {
  const getTap = () => tapRef.current
  return {
    getValue: () => getTap()?.getValue() ?? '',
    insertMarkdown: (markdown) => {
      getTap()?.insertMarkdown(markdown)
    },
    insertMedia: (media) => {
      getTap()?.insertMarkdown(buildMediaMarkdown(media))
    },
    focus: () => {
      getTap()?.focus()
    },
    applyTextEdit: async (_edit: MilkdownTextEdit): Promise<MilkdownTextEditResult> => {
      return { ok: false, reason: 'TipTap 编辑器暂不支持文字定位替换，请切换编辑器后再试。' }
    },
    insertImageUploadPlaceholder: ({ uploadId, fileName, imageWidth, imageHeight }) => {
      getTap()?.insertImageUploadPlaceholder({
        uploadId,
        fileName,
        imageWidth: imageWidth ?? 800,
        imageHeight: imageHeight ?? 600,
      })
    },
    resolveImageUploadPlaceholder: (uploadId, image) => {
      return getTap()?.resolveImageUploadPlaceholder(uploadId, {
        src: image.src,
        alt: image.alt,
        photoId: image.photoId,
      }) ?? false
    },
    failImageUploadPlaceholder: (uploadId) => {
      getTap()?.failImageUploadPlaceholder(uploadId)
    },
    refreshUploadPreviews: () => {
      // TipTap 的占位卡由编辑器自己渲染，没有需要宿主动画的本地预览表
    },
    getFormatState: () => (getTap()?.getFormatState() ?? null) as unknown as ReturnType<MilkdownEditorHandle['getFormatState']>,
    executeFormatCommand: (command: MilkdownFormatCommand): MilkdownFormatResult => {
      const tap = getTap()
      if (!tap) return { ok: false, reason: '编辑器尚未就绪' }
      return tap.executeFormatCommand(command as unknown as Parameters<typeof tap.executeFormatCommand>[0]) as unknown as MilkdownFormatResult
    },
    setSelection: (from, to) => getTap()?.automationSetSelection(from, to) ?? false,
    setSelectionAtPoint: () => false,
    setContent: (content) => {
      const tap = getTap()
      if (!tap) return false
      tap.setValue(content)
      return true
    },
    typeText: (text) => getTap()?.automationTypeText(text) ?? false,
    pressKey: (input: MilkdownKeyInput) => {
      const tap = getTap()
      if (!tap) return false
      return tap.automationPressKey(input as unknown as Parameters<typeof tap.automationPressKey>[0])
    },
    getListMetrics: () => [] as unknown as ReturnType<MilkdownEditorHandle['getListMetrics']>,
  }
}

export const NarrativeTipTapStoryEditor = forwardRef<NarrativeMilkdownEditorHandle, NarrativeTipTapStoryEditorProps>(
  function NarrativeTipTapStoryEditor(props, ref) {
    const {
      value,
      contentVersion,
      className,
      target,
      onChange,
      onPasteFiles,
      toolbarAfterRedoAction,
      statusBar,
      onAiTaskLockChange,
    } = props

    const tapRef = useRef<NarrativeTipTapEditorHandle | null>(null)
    const adaptedRef = useRef<MilkdownEditorHandle | null>(null)
    if (!adaptedRef.current) adaptedRef.current = createAdaptedHandle(tapRef)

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

    return (
      <NarrativeTipTapEditor
        ref={tapRef}
        value={value}
        onChange={onChange}
        contentVersion={contentVersion}
        placeholder={props.placeholder}
        className={className}
        documentId={target?.documentId}
        documentKind={target?.documentKind}
        onPasteFiles={onPasteFiles}
        toolbarAfterRedoAction={
          toolbarAfterRedoAction
            ? { ...toolbarAfterRedoAction, icon: toolbarAfterRedoAction.icon ?? null }
            : undefined
        }
        statusBar={statusBar}
        onAiTaskLockChange={onAiTaskLockChange}
      />
    )
  },
)

NarrativeTipTapStoryEditor.displayName = 'NarrativeTipTapStoryEditor'
export default NarrativeTipTapStoryEditor