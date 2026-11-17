/**
 * 当前文章的「可读快照」—— AI 调用 `page_read_context` 时拿到的那份文本。
 *
 * 文章的磁盘形态本来就是为这件事准备的：一篇文章一个文件夹，正文是 `content/milkdown.md`，
 * 本地素材在 `assets/` 里。快照里报三样东西：
 *
 * 1. 文件夹绝对路径 —— 外部 CLI 的工作目录就是文章工作区，可以直接读原文件；
 * 2. 正文 Markdown —— 内建 Agent 读起来最省事；
 * 3. 正文配图的引用 —— 站内照片给绝对地址，本地素材给它在文章文件夹里的位置。
 *
 * 这份文本是**工具结果**，不是随附在用户消息里的正文：读不读、读多长都由 AI 自己决定
 * （offset/limit 分页，见下）。因此这里不带任何图片字节 —— 图片塞进工具结果只会把上下文
 * 撑爆，而外部 CLI 本来就能自己打开 assets/ 里的文件。
 */
import { getMilkdownMedia } from '@mo-gallery/milkdown/media'
import { resolveAssetUrl } from '@/lib/api/core'
import { findStoryPhotoById } from '@/lib/content/story-rich-content'
import type { PhotoDto } from '@/lib/api/types'
import type { ArticlePageContext } from './context'

/** 一次返回的字符数上限：默认值按内建 Agent 的小上下文窗口定。 */
export const ARTICLE_SNAPSHOT_DEFAULT_LIMIT = 12000

/** 工具显式要求时的上限：再多就是把这一轮上下文一次烧光。 */
export const ARTICLE_SNAPSHOT_MAX_LIMIT = 40000

/** 归一化后的一个媒体项：单图卡与拼图格里的一格共用一个形状。 */
type DigestMedia = {
  src: string
  photoId?: string
  uploadId?: string
  title?: string
  caption?: string
}

export type ArticleSnapshotImage = {
  /** 正文里这一格的说明文字（标题或图注）。 */
  label: string
  /** 正文里原本写的引用。 */
  reference: string
  /** 解析后的地址：站内照片是绝对 URL；本地素材是同源相对路径。 */
  url: string
  /** 字节只在本机：外部 CLI 得按上面的文件夹路径去 assets/ 里读。 */
  local: boolean
}

export type ArticleSnapshot = {
  /** 渲染好的快照文本（已按 offset/limit 截断）。 */
  text: string
  title: string
  folderPath: string
  /** 正文 Markdown 的字符数（不含包装文字）。 */
  markdownLength: number
  /** 本次返回的字符区间与总量，供 AI 决定要不要接着读。 */
  offset: number
  total: number
  truncated: boolean
  nextOffset: number | null
  images: ArticleSnapshotImage[]
  /** 正文里还没上传完的图（占位符）。 */
  pendingImages: number
}

/**
 * 一段正文里出现的所有媒体项，展平 gallery 并按顺序保留。
 *
 * 拼图（gallery）的一格是 `MediaImage`（没有 kind），单图卡是 `MediaCardData`，
 * 这里统一归一化，后面就不必再区分两种形状。
 */
function collectMediaEntries(markdown: string): { entries: DigestMedia[]; pending: number } {
  const entries: DigestMedia[] = []
  let pending = 0
  for (const media of getMilkdownMedia(markdown)) {
    // 占位卡：字节都还没有，带不上，只能计数告诉用户。
    if (media.kind === 'upload') {
      pending += 1
      continue
    }
    const tiles: DigestMedia[] = media.kind === 'gallery' && media.images?.length
      ? media.images.map(image => ({
        src: image.src ?? '',
        photoId: image.photoId,
        uploadId: image.uploadId,
        title: media.title,
        caption: media.caption,
      }))
      : [{
        src: media.src ?? '',
        photoId: media.photoId,
        uploadId: media.uploadId,
        title: media.title,
        caption: media.caption,
      }]
    for (const tile of tiles) {
      // 拼图里还没上传完的那一格：没有 src、只有 uploadId。
      if (!tile.src && tile.uploadId) {
        pending += 1
        continue
      }
      if (!tile.src && !tile.photoId) continue
      entries.push(tile)
    }
  }
  return { entries, pending }
}

/** 正文里的图片 → 绝对地址（能站内解析就站内解析，否则原样保留）。 */
function absoluteSrc(entry: DigestMedia, photos: PhotoDto[], cdnDomain?: string): string {
  const matched = findStoryPhotoById(photos, entry.photoId || undefined)
  if (matched?.url) return resolveAssetUrl(matched.url, cdnDomain)
  const raw = (entry.src ?? '').trim()
  if (!raw) return ''
  // 已经是可直接抓取的地址（含 data:）就别再拼域名。
  if (/^(https?:\/\/|data:|blob:)/i.test(raw)) return raw
  return resolveAssetUrl(raw, cdnDomain)
}

/** 只有 http(s) 是「任何执行者都能自己抓」的地址；同源路径与 data: 都只在本机。 */
function isDirectUrl(raw: string): boolean {
  return /^https?:\/\//i.test(raw.trim())
}

/**
 * 把当前文章渲染成一份可读快照。
 *
 * offset/limit 作用在**整份渲染结果**上（含标题与配图清单），这样「接着读」只是把上一次
 * 通读的尾部接上，模型不需要自己换算正文在包装文字里的位置。
 */
export function buildArticleSnapshot(
  context: ArticlePageContext,
  options?: { offset?: number; limit?: number },
): ArticleSnapshot {
  const { entries, pending } = collectMediaEntries(context.markdown)

  const images: ArticleSnapshotImage[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    const raw = (findStoryPhotoById(context.photos, entry.photoId || undefined)?.url || entry.src || '').trim()
    const url = absoluteSrc(entry, context.photos, context.cdnDomain)
    if (!url || seen.has(url)) continue
    seen.add(url)
    images.push({
      label: entry.title || entry.caption || '未命名',
      reference: raw,
      url,
      local: !isDirectUrl(raw),
    })
  }

  const markdown = context.markdown.trim()
  const lines: string[] = ['## 当前文章', `- 标题：${context.title.trim() || '（未命名）'}`]
  if (context.folderPath) {
    lines.push(`- 文件夹：${context.folderPath}`)
    lines.push('  （正文就是该目录下的 content/milkdown.md，本地素材在 assets/，可以直接读文件）')
  } else {
    lines.push('- 文件夹：（这篇文章还没落盘，磁盘上暂时没有对应文件）')
  }
  lines.push('', '## 正文（Markdown）', '', markdown || '（正文还是空的）')

  lines.push('', '## 正文里的配图（按正文顺序）')
  if (images.length === 0) {
    lines.push('- （正文里没有配图）')
  } else {
    for (const image of images) {
      const suffix = image.local ? '（本地素材，字节在文章文件夹的 assets/ 里）' : ''
      lines.push(`- ${image.label}：${image.url}${suffix}`)
    }
  }

  // 素材面板的待传项虽未落盘，但引用齐全（库项 assetId/磁盘路径、文件项落盘指针）——
  // 直接把清单交给模型，别再让它对着一个读不到的数字干等（2026-10-25「意外结束」反馈）。
  if (context.pendingAssets.length > 0) {
    lines.push('', `## 素材面板（已选入、未落盘，共 ${context.pendingAssets.length} 张）`)
    lines.push('> 这些图可以直接用：带 photo id 的用 photos_context 按 id 查拍摄信息与图片地址；带本地文件路径的可按路径读文件；写进正文时 src 用下面给出的地址。')
    for (const asset of context.pendingAssets) {
      const detail = [
        asset.assetId ? `photo id: ${asset.assetId}` : '',
        asset.cloudPhotoId ? `云端照片 id: ${asset.cloudPhotoId}` : '',
        asset.previewUrl ? `src: ${asset.previewUrl}` : '',
        asset.filePath ? `本地文件: ${asset.filePath}`
          : asset.storedName && context.folderPath ? `文章内文件: ${context.folderPath}/assets/${asset.storedName}` : '',
      ].filter(Boolean).join('；')
      lines.push(detail ? `- ${asset.fileName || '未命名'}：${detail}` : `- ${asset.fileName || '未命名'}`)
    }
  }

  const notices: string[] = []
  if (pending > 0) notices.push(`正文里还有 ${pending} 张图没上传完成，暂时读不到。`)
  if (notices.length > 0) lines.push('', ...notices.map(notice => `> ${notice}`))

  const full = lines.join('\n')
  const offset = Math.min(Math.max(0, Math.trunc(options?.offset ?? 0) || 0), full.length)
  const requestedLimit = Math.trunc(options?.limit ?? ARTICLE_SNAPSHOT_DEFAULT_LIMIT)
  const limit = Math.min(
    Math.max(1, Number.isFinite(requestedLimit) ? requestedLimit : ARTICLE_SNAPSHOT_DEFAULT_LIMIT),
    ARTICLE_SNAPSHOT_MAX_LIMIT,
  )
  const slice = full.slice(offset, offset + limit)
  const nextOffset = offset + slice.length
  const truncated = nextOffset < full.length
  const text = truncated
    ? `${slice}\n\n> 这份快照共 ${full.length} 个字符，上面是第 ${offset}–${nextOffset} 个；接着读请把 offset 传 ${nextOffset}。`
    : slice

  return {
    text,
    title: context.title,
    folderPath: context.folderPath,
    markdownLength: markdown.length,
    offset,
    total: full.length,
    truncated,
    nextOffset: truncated ? nextOffset : null,
    images,
    pendingImages: pending,
  }
}
