'use client'

import { ScrollArea } from '@/components/ui/scroll-area'
import { BookText, Clock, EyeOff, FileText, Tag } from 'lucide-react'
import { getEditorContent } from '@mo-gallery/api-client/editor-content'
import type { EditorType } from '@/lib/api/types'
import { StoryRichContent } from '@/components/StoryRichContent'
import { formatRelativeTimeLabel } from '@/lib/utils'

interface BlogPreviewContentProps {
  blog: {
    title: string
    editorType: EditorType
    tiptapContent: string
    milkContent?: string | null
    category?: string
    tags?: string
    /** 发布状态：false 时在标题下方标「不可见」（与 web、官网站点页的标签一致） */
    isPublished?: boolean
  }
  updatedAt?: string
  t: (key: string) => string
}

/** Web 端预览浮窗里的博客正文：按文章选择的编辑器渲染，不带弹窗外壳。 */
export function BlogPreviewContent({ blog, updatedAt, t }: BlogPreviewContentProps) {
  const relativeTime = updatedAt ? formatRelativeTimeLabel(new Date(updatedAt).getTime(), t, 'datetime') : null

  return <div className="flex h-full min-h-0 flex-col">
    <div className="shrink-0 border-b border-border px-4 py-3">
      <h2 className="truncate text-lg font-normal">{blog.title || t('admin.untitled')}</h2>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <BookText className="h-3 w-3" />
          {t('admin.blog')}
        </span>
        {relativeTime && (
          <span className="flex items-center gap-1.5">
            <Clock className="h-3 w-3" />
            {relativeTime}
          </span>
        )}
        {blog.category && (
          <span className="flex items-center gap-1.5">
            <Tag className="h-3 w-3" />
            {blog.category}
          </span>
        )}
        {blog.isPublished === false && (
          <span className="flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-semibold text-amber-600 dark:text-amber-300">
            <EyeOff className="h-3 w-3" />
            {t('admin.draft')}
          </span>
        )}
        <span className="flex items-center gap-1.5">
          <FileText className="h-3 w-3" />
          {getEditorContent(blog).length} {t('admin.characters')}
        </span>
      </div>
    </div>

    <ScrollArea className="min-h-0 flex-1" contentClassName="p-5">
      {getEditorContent(blog) ? (
        <StoryRichContent editorType={blog.editorType} tiptapContent={blog.tiptapContent} milkContent={blog.milkContent} className="story-rich-content--article" />
      ) : (
        <p className="text-center text-sm text-muted-foreground">
          {t('admin.no_content')}
        </p>
      )}
    </ScrollArea>

    <div className="shrink-0 border-t border-border bg-muted/20 px-4 py-2.5">
      <p className="text-center text-[10px] text-muted-foreground">
        {t('admin.draft_preview_hint')}
      </p>
    </div>
  </div>
}
