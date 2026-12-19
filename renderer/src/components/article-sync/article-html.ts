/**
 * 「云端 vs 本地」渲染式 diff 的适配层：把两侧正文各自渲染成 HTML。
 *
 * 关键约定是**渲染口径必须与发布/预览一致**，否则 diff 展示的就不是用户发布后看到的东西：
 *  - Milkdown 正文走 `MilkdownContent`（只读渲染器，不加载 Crepe），与预览弹窗、公众号复制同一套；
 *  - TipTap 正文走 `sanitizeLegacyHtml`（本站唯一的 HTML 净化口径）；
 *  - 两侧都先过 `prepareStoryContentForPreview` 回填图片地址，避免一边显图、一边显占位造成假差异。
 *
 * 渲染发生在打开 diff 时（一次），不在输入时，成本可以接受；结果交给 render-diff.ts 切块对齐。
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MilkdownContent } from '@mo-gallery/milkdown/content'
import { resolveAssetUrl } from '@/lib/api/core'
import type { PhotoDto } from '@/lib/api/types'
import { sanitizeLegacyHtml } from '@/lib/content/sanitize-legacy-html'
import { prepareStoryContentForPreview } from '@/lib/content/story-rich-content'
import { moContentToMarkdown } from '@/lib/editor/mo-content'

/** 参与渲染的一侧正文（本地草稿 / 远端文章的公共部分）。 */
export interface ArticleRenderSide {
  editorType?: string | null
  tiptapContent?: string | null
  milkContent?: string | null
  /** mo-editor 记录：渲染前转成 Markdown 后走 Milkdown 分支 */
  moContent?: string | null
}

/** 渲染只需要图片的地址，因此不要求完整的 PhotoDto。 */
export interface ArticleRenderPhoto {
  id: string
  url?: string | null
  thumbnailUrl?: string | null
}

/**
 * 把远端照片（`RemotePhoto` 只有 id + 地址）补成渲染器要的 `PhotoDto`。
 *
 * 只填渲染真正会读的字段：`prepareStoryContentForPreview` 用 id 找照片、用 url 解析地址，
 * MilkdownContent 的媒体卡同理；宽高等元数据在只读渲染里不参与布局，给 0 即可。
 */
export function toPreviewPhotos(photos: readonly ArticleRenderPhoto[] | undefined): PhotoDto[] {
  if (!photos || photos.length === 0) return []
  return photos.map((photo) => ({
    id: photo.id,
    title: '',
    tags: '',
    url: photo.url ?? null,
    thumbnailUrl: photo.thumbnailUrl ?? null,
    width: 0,
    height: 0,
    isFeatured: false,
    createdAt: '',
  }))
}

/**
 * 渲染一侧正文为 HTML。
 *
 * 内容选择带上兜底：Milkdown 草稿的 `milkContent` 为空（早期数据只存了 HTML）时退回 TipTap
 * 分支，这样「一侧空、一侧有」只会在真有差异时出现，而不是因为字段缺失。
 */
export function renderArticleSideHtml(
  side: ArticleRenderSide,
  photos: PhotoDto[],
  cdnDomain?: string,
): string {
  const isMoEditor = side.editorType === 'mo-editor'
  const milkContent = (isMoEditor ? moContentToMarkdown(side.moContent) : side.milkContent ?? '').trim()
  const tiptapContent = (side.tiptapContent ?? '').trim()
  const preferMilkdown = side.editorType === 'milkdown' || isMoEditor ? milkContent.length > 0 : milkContent.length > 0 && tiptapContent.length === 0

  if (preferMilkdown) {
    return renderMilkdownHtml(milkContent, photos, cdnDomain)
  }
  if (tiptapContent) {
    // TipTap 正文是 HTML 字符串：回填图片地址后净化，外面套一层 div 让 render-diff 有一致的顶层。
    return `<div>${sanitizeLegacyHtml(prepareStoryContentForPreview(tiptapContent, photos, cdnDomain))}</div>`
  }
  return ''
}

function renderMilkdownHtml(content: string, photos: PhotoDto[], cdnDomain?: string): string {
  return renderToStaticMarkup(
    createElement(MilkdownContent, {
      content,
      resolveMediaUrl: (url: string, photoId?: string) => resolveStoryPhotoUrl(url, photos, cdnDomain, photoId),
      // diff 里不显示「待上传」等会话状态：两侧都是库里的正文，上传状态与内容差异无关。
      showUploadStatus: false,
    }),
  )
}

/** 按 photoId 优先解析图片地址，取不到再按原地址走站点前缀规则。 */
function resolveStoryPhotoUrl(
  url: string,
  photos: PhotoDto[],
  cdnDomain: string | undefined,
  photoId?: string | null,
): string {
  const matchedById = photoId ? photos.find((photo) => photo.id === photoId) : undefined
  if (matchedById?.url) return resolveAssetUrl(matchedById.url, cdnDomain)

  const trimmed = (url ?? '').trim()
  if (!trimmed) return ''
  return resolveAssetUrl(trimmed, cdnDomain)
}
