import type { CSSProperties } from 'react'
import type { ArticlePublicLink } from '@/lib/article-sync/public-links'

export interface WritingTimelineDocument {
  key: string
  title: string
  kind: 'story' | 'blog'
  createdAt?: string
  /** 悬浮预览卡：与「文章」视图的行预览同源。 */
  savedAt: number
  photoCount: number
  coverUrl?: string
  coverStyle?: CSSProperties
  status?: string
  /** 右键菜单：与「文章」视图的行菜单同源（发布 / 查看 / 定位 / 删除）。 */
  onPublish?: () => void
  publicLinks: ArticlePublicLink[]
  onDelete: () => void
  onRevealInFolder?: () => void
}

export interface WritingTimelineEntry {
  id: string
  document: WritingTimelineDocument
  createdAt: number | null
  day: string
}

export function writingDayKey(at: number): string {
  const date = new Date(at)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function buildWritingTimeline(documents: WritingTimelineDocument[]): WritingTimelineEntry[] {
  return documents.map(document => {
    const parsed = document.createdAt ? Date.parse(document.createdAt) : NaN
    const createdAt = Number.isFinite(parsed) ? parsed : null
    return { id: document.key, document, createdAt, day: createdAt === null ? 'unknown' : writingDayKey(createdAt) }
  }).sort((a, b) => {
    if (a.createdAt === null && b.createdAt !== null) return 1
    if (b.createdAt === null && a.createdAt !== null) return -1
    if (a.createdAt !== null && b.createdAt !== null && a.createdAt !== b.createdAt) return b.createdAt - a.createdAt
    return a.id.localeCompare(b.id)
  })
}
