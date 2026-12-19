'use client'

import { memo } from 'react'
import { MilkdownContent } from '@mo-gallery/milkdown/content'
import { resolveAssetUrl } from '@/lib/api/core'
import { sanitizeLegacyHtml } from '@/lib/content/sanitize-legacy-html'
import { moContentToMarkdown } from '@/lib/editor/mo-content'
import type { EditorType, PhotoDto } from '@/lib/api/types'

interface StoryRichContentProps {
  editorType: EditorType
  tiptapContent: string
  milkContent?: string | null
  /** mo-editor 记录：渲染时转成 Markdown 后走 Milkdown 分支 */
  moContent?: string | null
  imageUrls?: Record<string, string>
  photos?: PhotoDto[]
  cdnDomain?: string
  /**
   * 只读正文里的待上传占位卡（`:::media{kind=upload uploadId=…}`）回显本地预览图。
   * 与叙事编辑器同一口径：按 uploadId 现取 blob: / 资源库缩略图，绝不写进正文。
   */
  resolveUploadPreview?: (uploadId: string) => string | undefined
  /**
   * 是否显示待上传项的上传状态浮层。预览一律传 false：预览只该复刻发布后的样子，
   * 「待上传 / 上传中 / 失败」是编辑器里的内部状态。
   */
  showUploadStatus?: boolean
  className?: string
}

export const StoryRichContent = memo(function StoryRichContent({
  editorType,
  tiptapContent,
  milkContent,
  moContent,
  photos,
  imageUrls,
  cdnDomain,
  resolveUploadPreview,
  showUploadStatus,
  className,
}: StoryRichContentProps) {
  if (editorType === 'milkdown' || editorType === 'mo-editor') return <MilkdownContent content={editorType === 'mo-editor' ? moContentToMarkdown(moContent) : milkContent ?? ''} className={className} resolveMediaUrl={(src, photoId) => {
    const resolved = resolveAssetUrl(photos?.find((photo) => photo.id === photoId)?.url || src, cdnDomain)
    return imageUrls?.[resolved] ?? resolved
  }} resolveUploadPreview={resolveUploadPreview} showUploadStatus={showUploadStatus} />
  return (
    <div
      className={className}
      dangerouslySetInnerHTML={{ __html: sanitizeLegacyHtml(tiptapContent) }}
    />
  )
})
