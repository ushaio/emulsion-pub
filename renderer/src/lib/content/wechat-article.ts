/**
 * 复制为公众号文章（desktop 端适配层）。
 *
 * 与 web 端 `mo-gallery-web/src/lib/wechat-article.ts` 同构：格式化的活都在共享包
 * `@mo-gallery/tiptap-editor` 里（`formatWechatArticleHtml` 给每个标签注入公众号需要的
 * 内联样式、`copyHtmlToClipboard` 同时写 `text/html` 与 `text/plain` 到剪贴板），
 * 本文件只做两端各自不同的一步 —— 按本端的图片地址规则把正文里的图解析成公众号编辑器
 * 能直接抓取的 URL（web 用站点 CDN，desktop 用本地站点会话）。
 *
 * 两种正文都要转成 HTML：TipTap 的正文本身就是 HTML；Milkdown 的正文用 `MilkdownContent`
 * 的静态渲染结果 —— 与预览、发布页同一套渲染口径（含 `<br />` 词元、媒体卡），
 * 这样「预览里看到的样子」与「粘进公众号的样子」才是同一个来源。
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MilkdownContent } from '@mo-gallery/milkdown/content'
import { decorateMilkdownMediaForWechat } from '@mo-gallery/milkdown/media'
import { copyWechatArticleToClipboard, formatWechatArticleHtml } from '@mo-gallery/tiptap-editor'
import { resolveAssetUrl } from '@/lib/api/core'
import { findStoryPhotoById } from './story-rich-content'
import { moContentToMarkdown } from '@/lib/editor/mo-content'
import type { EditorType, PhotoDto } from '@/lib/api/types'

/** 正文来源：编辑器里的故事 / 博客，或调用方已经拼好的正文 HTML。 */
type WechatBodySource = {
  /** 已上传照片：正文里的图片地址按它解析成可被公众号抓取的绝对地址；缺省时保留原文地址。 */
  photos?: PhotoDto[]
} & (
  | { editorType: EditorType; tiptapContent?: string | null; milkContent?: string | null; moContent?: string | null }
  | { content: string }
)

/** 正文里的图片地址 → 可被公众号抓取的绝对地址（按 data-photo-id 或 URL 反查照片记录）。 */
function resolveStoryCopyAssetUrl(rawUrl: string, photos: PhotoDto[], cdnDomain?: string, photoId?: string | null) {
  const matchedById = findStoryPhotoById(photos, photoId || undefined)
  if (matchedById) return resolveAssetUrl(matchedById.url, cdnDomain)

  const trimmed = rawUrl.trim()
  if (!trimmed) return ''
  const normalizedUrl = trimmed.replace(/\s*=\s*\d+x\s*$/, '').trim()
  const matchedPhoto = photos.find((photo) => photo.url === normalizedUrl || photo.thumbnailUrl === normalizedUrl)

  if (matchedPhoto) return resolveAssetUrl(matchedPhoto.url, cdnDomain)
  if (/^(https?:\/\/|data:|blob:|uploading:\/\/)/i.test(normalizedUrl)) return normalizedUrl
  return resolveAssetUrl(normalizedUrl, cdnDomain)
}

function getFormatOptions(photos: PhotoDto[], cdnDomain?: string) {
  return {
    resolveImageUrl: (rawUrl: string, photoId?: string | null) => (
      resolveStoryCopyAssetUrl(rawUrl, photos, cdnDomain, photoId)
    ),
    decorate(root: HTMLElement) {
      decorateMilkdownMediaForWechat(root)
      for (const span of root.querySelectorAll<HTMLElement>('p > span:only-child')) {
        if (span.textContent === '.' && span.style.color === 'transparent' && span.style.fontSize === '1px' && span.style.lineHeight === '1px') {
          span.replaceWith(root.ownerDocument.createElement('br'))
        }
      }
    },
  }
}

function getWechatContent(story: WechatBodySource, cdnDomain?: string) {
  const photos = story.photos ?? []
  if ('content' in story) return { content: story.content, photos }
  const isMilkdownLike = story.editorType === 'milkdown' || story.editorType === 'mo-editor'
  const content = isMilkdownLike
    ? renderToStaticMarkup(createElement(MilkdownContent, {
        content: story.editorType === 'mo-editor' ? moContentToMarkdown(story.moContent) : story.milkContent ?? '',
        resolveMediaUrl: (url, photoId) => resolveStoryCopyAssetUrl(url, photos, cdnDomain, photoId),
        // 复制出去的是「发布后的样子」：待上传素材不带上传状态文案。
        // 也刻意不传 resolveUploadPreview —— 那是会话级 blob: / 缩略图地址，粘到公众号里必然裂图，
        // 取不到就落成中性的「图片暂不可用」位（照片保存后已上传，走的是正常分支）。
        showUploadStatus: false,
      }))
    : story.tiptapContent ?? ''
  return { content, photos }
}

/**
 * 复制为公众号文章：标题 + 正文（注入公众号内联样式，剪贴板里同时带纯文本兜底）。
 * 返回写进剪贴板的 HTML，调用方一般只用它做成功 / 失败判断。
 */
export async function copyStoryAsWechatArticle(story: WechatBodySource & { title: string }, cdnDomain?: string) {
  const content = getWechatContent(story, cdnDomain)
  return await copyWechatArticleToClipboard({ ...content, title: story.title }, getFormatOptions(content.photos, cdnDomain))
}

export function buildWechatBodyHtml(story: WechatBodySource, cdnDomain?: string): string {
  const content = getWechatContent(story, cdnDomain)
  return formatWechatArticleHtml({ ...content, title: '' }, getFormatOptions(content.photos, cdnDomain))
}
