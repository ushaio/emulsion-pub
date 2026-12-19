/**
 * 本地草稿 → 发布助手要用的「发布视图」。
 *
 * 为什么单独抽一层：发布助手要展示与执行的都是**发布那一刻**的样子 —— 摘要、字数、
 * 图片数、公众号封面候选、公众号正文 HTML、小红书要复制的纯文本。这些全都要从草稿的
 * 富文本字段推导，且列表摘要 / 预览 / 执行发布三条路径必须同一套口径。
 * 上一版把推导写在页面里，结果是三处口径各不相同：字数恒为 0、图片数不显示、
 * 小红书那条「复制正文」把 TipTap 的 HTML 源码整段塞进了剪贴板。
 *
 * 只做纯函数推导，不碰状态、不发请求：调用方（`components/publish-assistant/PublishAssistantPanel.tsx`）
 * 负责取值与落库。
 */
import { resolveAssetUrl } from '@/lib/api'
import type { PhotoDto } from '@/lib/api/types'
import { buildWechatBodyHtml } from '@/lib/content/wechat-article'
import { richTextToPlainText } from '@/lib/content/plain-text'
import { moContentToMarkdown } from '@/lib/editor/mo-content'

export type DraftEditorType = 'tiptap' | 'milkdown'

/** 正文里的一张图：本地地址用于预览，公网地址用于封面 / 外发。 */
export interface DraftImageRef {
  /** 网页里可直接显示（本地素材走 `/__articles/...`，站点图是站点绝对地址）。 */
  displayUrl: string
  /** 可被外部抓取的 http(s) 地址；本地还没上传的图没有这个值。 */
  remoteUrl?: string
  /** 来源说明，封面选择器里给一句「这张图从哪来」。 */
  source: 'content' | 'photo'
}

export interface DraftPublishSnapshot {
  editorType: DraftEditorType
  title: string
  /** 纯文本摘要（列表里给一行上下文）。 */
  excerpt: string
  /** 纯文本字数（不含空白），列表里的「N 字」。 */
  characters: number
  /** 正文里的图（按出现顺序、去重）。 */
  images: DraftImageRef[]
  /** 公众号封面候选：只留能公网抓取的图。 */
  coverCandidates: DraftImageRef[]
  savedAt: number
}

const HTML_IMG_SRC_RE = /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi
const ATTR_SRC_RE = /\bsrc\s*=\s*["']([^"']+)["']/g
const MARKDOWN_IMG_RE = /!\[[^\]]*\]\(([^)\s]+)\)/g

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 草稿实际该用哪套渲染 / 解析。
 *
 * `editorType` 只是「编辑器当前用哪个」的记录，**会落后于实际内容**：老草稿从 TipTap 切到
 * Milkdown 后字段仍是 `tiptap`，但 `tiptapContent` 已经空了、真正的内容在 `milkContent` 里。
 * 所以声明只在「它指向的字段真有内容」时才生效；否则按另一个字段走（两边都有内容时仍信声明，
 * 避免把残留副本当正文）。
 */
export function draftEditorTypeOf(record: Record<string, unknown>): DraftEditorType {
  // mo-editor 记录（moContent 为原生文档 JSON）：有内容时按 Markdown（milkdown）路径渲染 / 解析
  if (record.editorType === 'mo-editor') {
    const mo = moContentToMarkdown(text(record.moContent))
    if (mo.trim()) return 'milkdown'
    const milk = text(record.milkContent)
    const tiptap = text(record.tiptapContent)
    if (milk.trim()) return 'milkdown'
    return tiptap.trim() ? 'tiptap' : 'milkdown'
  }
  const declared =
    record.editorType === 'milkdown' || record.editorType === 'tiptap' ? record.editorType : null
  const milk = text(record.milkContent)
  const tiptap = text(record.tiptapContent)
  if (declared === 'milkdown') return milk.trim() || !tiptap.trim() ? 'milkdown' : 'tiptap'
  if (declared === 'tiptap') return tiptap.trim() || !milk.trim() ? 'tiptap' : 'milkdown'
  return milk.trim() && !tiptap.trim() ? 'milkdown' : 'tiptap'
}

/** 该编辑器对应的正文字段；为空时退回另一个字段，避免「换了编辑器就整篇空白」。 */
function richContentOf(record: Record<string, unknown>): string {
  if (record.editorType === 'mo-editor') {
    const mo = moContentToMarkdown(text(record.moContent))
    if (mo.trim()) return mo
  }
  const tiptap = text(record.tiptapContent)
  const milk = text(record.milkContent)
  return draftEditorTypeOf(record) === 'milkdown' ? milk || tiptap : tiptap || milk
}

/**
 * 草稿 → 纯文本（保留段落换行）。
 *
 * 具体解析交给 `lib/content/plain-text`：那一层按**内容**判断是 HTML 还是 Markdown，
 * 不看 `editorType`（它会落后于实际内容，见该文件头注）。这里只负责从草稿记录里取字段。
 *
 * 不用 `stripStoryContentToPlainText`：它把所有空白（含换行）压成一个空格，粘到小红书
 * 会变成一整段；预览摘要用它没问题，但要复制出去就得保留段落。
 */
export function draftPlainBodyOf(record: Record<string, unknown>): string {
  return richTextToPlainText({
    editorType: text(record.editorType) || null,
    tiptapContent: text(record.tiptapContent) || null,
    milkContent: text(record.milkContent) || null,
    moContent: text(record.moContent) || null,
  })
}

/** 正文里的图片地址（去重，过滤掉会话级 blob / 待上传占位）。 */
function imageUrlsOf(content: string): string[] {
  const found = new Set<string>()
  const push = (raw: string | undefined) => {
    const value = (raw ?? '').trim()
    if (!value) return
    if (/^(data:|blob:|uploading:\/\/)/i.test(value)) return
    found.add(value)
  }
  for (const match of content.matchAll(HTML_IMG_SRC_RE)) push(match[1])
  for (const match of content.matchAll(MARKDOWN_IMG_RE)) push(match[1])
  for (const match of content.matchAll(ATTR_SRC_RE)) push(match[1])
  return [...found]
}

function isAbsoluteHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value)
}

/** 一个图片地址 → 预览地址 + 可外发的公网地址。 */
function toImageRef(raw: string, source: DraftImageRef['source']): DraftImageRef {
  const resolved = resolveAssetUrl(raw) || raw
  const remoteUrl = isAbsoluteHttpUrl(resolved)
    ? resolved
    : isAbsoluteHttpUrl(raw)
      ? raw
      : undefined
  return { displayUrl: resolved, remoteUrl, source }
}

/**
 * 草稿记录里带的照片快照（博客草稿有 `photos`，叙事草稿没有）。
 * 导出给发布预览用：公众号预览要按 photoId 把正文里的图解析成可显示的地址。
 */
export function draftPhotosOf(record: Record<string, unknown>): PhotoDto[] {
  const raw = record.photos
  if (!Array.isArray(raw)) return []
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) => ({
      id: text(item.id),
      title: text(item.title),
      url: text(item.url) || null,
      thumbnailUrl: text(item.thumbnailUrl) || null,
      tags: text(item.tags),
      isFeatured: Boolean(item.isFeatured),
      createdAt: text(item.createdAt),
    }))
    .filter((photo) => photo.id !== '' || photo.url !== null) as unknown as PhotoDto[]
}

/** 草稿 → 列表摘要 + 发布所需的图片清单（同一篇只算一次）。 */
export function draftSnapshotOf(
  record: Record<string, unknown>,
  fallbackTitle: string,
): DraftPublishSnapshot {
  const content = richContentOf(record)
  const images: DraftImageRef[] = []
  const seen = new Set<string>()
  const pushImage = (ref: DraftImageRef) => {
    if (!ref.displayUrl || seen.has(ref.displayUrl)) return
    seen.add(ref.displayUrl)
    images.push(ref)
  }
  for (const url of imageUrlsOf(content)) pushImage(toImageRef(url, 'content'))
  // 照片快照放后面：正文引用通常与它是同一张图，去重后不会重复；但正文一张都没插时，
  // 素材库里的照片一样能当封面。
  for (const photo of draftPhotosOf(record)) {
    if (photo.url) pushImage(toImageRef(photo.url, 'photo'))
  }

  const body = draftPlainBodyOf(record)
  return {
    editorType: draftEditorTypeOf(record),
    title: fallbackTitle,
    excerpt: body.replace(/\s+/g, ' ').slice(0, 140),
    characters: body.replace(/\s/g, '').length,
    images,
    coverCandidates: images.filter((image) => Boolean(image.remoteUrl)),
    savedAt: typeof record.savedAt === 'number' ? record.savedAt : 0,
  }
}

/** 小红书要复制出去的纯文本：标题 + 空行 + 正文。 */
export function draftPlainTextOf(record: Record<string, unknown>, title: string): string {
  const body = draftPlainBodyOf(record)
  return [title.trim(), body].filter(Boolean).join('\n\n')
}

/**
 * 公众号草稿的正文 HTML（与「复制为公众号文章」同一套口径：内联样式 + 绝对图片地址）。
 * 序列化后为空说明正文没内容，调用方应拦下发布。
 */
export function draftWechatHtmlOf(record: Record<string, unknown>): string {
  const isMoEditor = record.editorType === 'mo-editor'
  const moMarkdown = isMoEditor ? moContentToMarkdown(text(record.moContent)) : ''
  return buildWechatBodyHtml({
    editorType: draftEditorTypeOf(record),
    tiptapContent: text(record.tiptapContent) || null,
    milkContent: moMarkdown.trim() ? moMarkdown : text(record.milkContent) || null,
    photos: draftPhotosOf(record),
  })
}

/** 列表里的时间：一天内说「N 小时前」，更早给日期。 */
export function formatSavedAt(timestamp: number): string {
  if (!timestamp) return '未知时间'
  const diff = Date.now() - timestamp
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  const date = new Date(timestamp)
  const sameYear = date.getFullYear() === new Date().getFullYear()
  return sameYear
    ? `${date.getMonth() + 1} 月 ${date.getDate()} 日`
    : `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
