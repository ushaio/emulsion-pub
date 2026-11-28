'use client'

import { ScrollArea } from '@/components/ui/scroll-area'
import { BookText, Clock, EyeOff, FileText, Tag, X } from 'lucide-react'
import { getEditorContent } from '@mo-gallery/api-client/editor-content'
import type { EditorType } from '@/lib/api/types'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { StoryRichContent } from '@/components/StoryRichContent'
import { formatRelativeTimeLabel } from '@/lib/utils'

interface BlogPreviewModalProps {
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
  onClose: () => void
}

/**
 * 博客预览弹窗按文章选择的编辑器渲染正文。
 *
 * 外壳改用 Nova Dialog（Radix）：原先手写的 `fixed inset-0` 遮罩 + 卡片 onClick stopPropagation
 * 已删除 —— 遮罩、点击空白关闭、Escape、焦点陷阱与滚动锁定都由 Dialog 提供，
 * z-index 仍按原值 z-[100] 放在 cn() 最末位以覆盖 DialogContent 的默认层叠。
 */
export function BlogPreviewModal({ blog, updatedAt, t, onClose }: BlogPreviewModalProps) {
  const relativeTime = updatedAt ? formatRelativeTimeLabel(new Date(updatedAt).getTime(), t, 'datetime') : null

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="z-[100] flex max-h-[85vh] w-full sm:max-w-4xl flex-col gap-0 overflow-hidden p-0"
      >
        {/* 头部 */}
        <div className="flex items-center justify-between border-b border-border p-6">
          <div className="min-w-0">
            <DialogTitle className="truncate text-2xl font-normal">
              {blog.title || t('admin.untitled')}
            </DialogTitle>
            <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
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
          <Button
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label={t('common.close')}
            className="text-muted-foreground hover:text-foreground"
          >
            <X className="h-5 w-5" />
          </Button>
        </div>

        {/* 正文 */}
        <ScrollArea className="flex-1" contentClassName="p-6">
          {getEditorContent(blog) ? (
            <StoryRichContent editorType={blog.editorType} tiptapContent={blog.tiptapContent} milkContent={blog.milkContent} className="story-rich-content--article" />
          ) : (
            <p className="text-center text-sm text-muted-foreground">
              {t('admin.no_content')}
            </p>
          )}
        </ScrollArea>

        {/* 底部提示 */}
        <div className="border-t border-border bg-muted/20 p-4">
          <p className="text-center text-[10px] text-muted-foreground">
            {t('admin.draft_preview_hint')}
          </p>
        </div>
      </DialogContent>
    </Dialog>
  )
}
