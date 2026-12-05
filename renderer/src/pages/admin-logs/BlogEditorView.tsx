'use client'

import { ArticleOpeningState } from '@/pages/admin-logs/shared/ArticleOpeningState'

import { forwardRef, useImperativeHandle, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Check } from 'lucide-react'
import { EditorContentPrompt } from '@mo-gallery/milkdown/editor-content'
import { convertToMilkdown } from '@mo-gallery/milkdown/migration'
import type { ArticleContentDto, PhotoDto } from '@/lib/api/types'
import { usePreferences } from '@/store/preferences'
import type { NarrativeMilkdownEditorHandle } from '@/components/NarrativeMilkdownEditor'
import NarrativeMilkdownEditor from '@/components/NarrativeMilkdownEditor'
import { EditorShell } from '@/pages/admin-logs/shared/EditorShell'
import { BlogPreviewContent } from '@/pages/admin-logs/shared/BlogPreviewContent'
import { ArticlePreviewFloat } from '@/pages/admin-logs/shared/ArticlePreviewFloat'
import { WechatPreviewBody } from '@/components/wechat-preview/WechatPreviewBody'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

export interface BlogFormData extends ArticleContentDto {
  id?: string
  photos?: PhotoDto[]
  photoIds?: string[]
  title: string
  category: string
  tags: string
  isPublished: boolean
  createdAt?: string
  updatedAt?: string
}

export interface BlogEditorHandle {
  insertMarkdown: (markdown: string) => void
  getValue: () => string
}

interface BlogEditorViewProps {
  blog: BlogFormData
  materialPhotos: PhotoDto[]
  onChange: (patch: Partial<BlogFormData>) => void
  editorRevision?: number
  editorSessionId?: string
  saving: boolean
  draftSaved: boolean
  lastSavedAt: number | null
  isAiTaskLocked: boolean
  onAiTaskLockChange: (locked: boolean) => void
  onSave: () => void
  onClose: () => void
  token: string | null
  documentId: string
  t: (key: string) => string
  notify: (message: string, type?: 'success' | 'error' | 'info') => void
  listPaneCollapsed?: boolean
  onToggleListPane?: () => void
  isPhotoPanelCollapsed: boolean
  togglePhotoPanelCollapse: () => void
  sidePanel?: ReactNode
  /** 远端只读浏览（博客页签降级为服务器现状视图）；编辑/发布动作隐藏。 */
  readOnly?: boolean
  /** 发布本地文章（本地优先）；未提供时不渲染发布按钮。 */
  onPublish?: () => void
  publishDisabled?: boolean
  /**
   * 真实的公开状态：编辑本地草稿时由宿主从 `remoteRefs` 求得（`isPublishedOn`），
   * 只读浏览时用远端 DTO 的字段。缺省回退 `blog.isPublished`。
   */
  published?: boolean
}

export const BlogEditorView = forwardRef<BlogEditorHandle, BlogEditorViewProps>(function BlogEditorView({
  blog,
  materialPhotos,
  onChange,
  editorRevision,
  editorSessionId,
  saving,
  draftSaved,
  lastSavedAt,
  isAiTaskLocked,
  onAiTaskLockChange,
  onSave,
  onClose,
  token,
  documentId,
  t,
  notify,
  listPaneCollapsed,
  onToggleListPane,
  isPhotoPanelCollapsed,
  togglePhotoPanelCollapse,
  sidePanel,
  readOnly = false,
  onPublish,
  publishDisabled,
  published,
}, ref) {
  const editorRef = useRef<NarrativeMilkdownEditorHandle>(null)
  const [showPreview, setShowPreview] = useState(false)
  // 预览模式：web = 网页效果；wechat = 公众号排版效果
  const [previewMode, setPreviewMode] = useState<'web' | 'wechat'>('web')
  const language = usePreferences((state) => state.language)
  const hasMilkdownContent = blog.contentEditorTypes.includes('milkdown')
  const canEdit = !readOnly && blog.editorType === 'milkdown' && hasMilkdownContent
  // 只读浏览时仍把已有 milkdown 正文渲染成只读编辑器（而不是转换引导框）。
  const renderEditor = canEdit || (readOnly && blog.editorType === 'milkdown' && hasMilkdownContent)

  useImperativeHandle(ref, () => ({
    getValue: () => editorRef.current?.getValue() ?? blog.milkContent ?? '',
    insertMarkdown: (markdown: string) => {
      if (isAiTaskLocked || !canEdit) return
      if (editorRef.current) {
        editorRef.current.insertMarkdown(markdown)
        const nextValue = editorRef.current.getValue()
        onChange({ milkContent: nextValue })
      } else {
        onChange({ milkContent: (blog.milkContent ?? '') + markdown })
      }
    },
  }), [isAiTaskLocked, canEdit, onChange, blog.milkContent])

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <EditorShell
        title={blog.title}
        onTitleChange={(value) => onChange({ title: value })}
        titlePlaceholder={t('blog.title_placeholder')}
        onClose={onClose}
        disabled={isAiTaskLocked}
        draftSaved={draftSaved}
        lastSavedAt={lastSavedAt}
        saving={saving}
        isPublished={published ?? blog.isPublished}
        publishedLabel={t('admin.published')}
        draftLabel={t('admin.draft')}
        readOnly={readOnly}
        onSave={onSave}
        saveDisabled={readOnly || saving || isAiTaskLocked || !canEdit}
        saveTitle={readOnly ? undefined : t('admin.save_local_hint')}
        saveLabel={readOnly ? t('admin.save') : t('admin.save_local')}
        savingLabel={t('ui.saving')}
        onPublish={onPublish}
        publishDisabled={publishDisabled || saving || isAiTaskLocked}
        publishLabel={t('admin.articleSync.publish')}
        onPreview={() => { setPreviewMode('web'); setShowPreview(true) }}
        onWechatPreview={() => { setPreviewMode('wechat'); setShowPreview(true) }}
        previewLabel={t('admin.preview')}
        immersiveLabel={t('ui.immersive')}
        listPaneCollapsed={listPaneCollapsed}
        onToggleListPane={onToggleListPane}
        metaLeft={
          <div className="flex flex-wrap items-center gap-3">
            <Input
              type="text"
              disabled={isAiTaskLocked}
              value={blog.category || ''}
              onChange={(e) => onChange({ category: e.target.value })}
              placeholder={t('ui.category_filter')}
              className="h-7 w-36 rounded-md bg-card px-2.5 text-xs"
            />
            <Input
              type="text"
              disabled={isAiTaskLocked}
              value={blog.tags || ''}
              onChange={(e) => onChange({ tags: e.target.value })}
              placeholder="Tags"
              className="h-7 w-36 rounded-md bg-card px-2.5 text-xs"
            />
          </div>
        }
        metaRight={null}
        t={t}
      >
        <div className="relative flex min-h-0 flex-1 gap-0 overflow-hidden">
          <div className={cn('article-editor-surface flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border border-border/80 bg-card/50 shadow-[0_16px_40px_-28px_rgba(0,0,0,0.25)]')}>
            <div className="article-editor-boundary relative flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
              {renderEditor ? <NarrativeMilkdownEditor
                contentVersion={`${editorSessionId ?? documentId}-${editorRevision ?? 0}`}
                ref={editorRef}
                target={{ documentId, documentKind: 'blog' }}
                value={blog.milkContent ?? ''}
                readOnly={readOnly}
                onChange={(milkContent) => onChange({ milkContent })}
                className="overflow-hidden bg-background"
                token={token}
                photos={materialPhotos}
                onBusyChange={onAiTaskLockChange}
                onError={(error) => notify(error.message, 'error')}
                toolbarAction={{
                  label: isPhotoPanelCollapsed ? t('common.expand') : t('common.collapse'),
                  onClick: togglePhotoPanelCollapse,
                }}
                statusBar={{
                  trailing: draftSaved ? (
                    <span className="flex items-center gap-1 font-mono text-[10px] text-green-600 dark:text-green-400">
                      <Check className="h-3 w-3" />
                      {t('story.draft_saved')}
                    </span>
                  ) : null,
                }}
              /> : <EditorContentPrompt
                language={language}
                targetEditor="Milkdown"
                sourceEditor="TipTap"
                scenario={hasMilkdownContent ? 'use-existing' : blog.contentEditorTypes.includes('tiptap') ? 'convert' : 'unavailable'}
                onAction={() => onChange({
                  editorType: 'milkdown',
                  contentEditorTypes: [...new Set([...blog.contentEditorTypes, 'milkdown' as const])],
                  milkContent: hasMilkdownContent ? blog.milkContent ?? '' : convertToMilkdown(blog),
                })}
              />}
              <ArticleOpeningState phase="editor" t={t} className="article-editor-opening" />
            </div>
          </div>
          {sidePanel}
          {showPreview && (previewMode === 'wechat' ? (
            <ArticlePreviewFloat title={t('admin.preview_wechat')} variant="wechat" onClose={() => setShowPreview(false)} t={t}>
              <WechatPreviewBody
                title={blog.title}
                editorType={blog.editorType}
                tiptapContent={blog.tiptapContent}
                milkContent={blog.milkContent}
                publishedAt={blog.createdAt ? new Date(blog.createdAt).getTime() : undefined}
              />
            </ArticlePreviewFloat>
          ) : (
            <ArticlePreviewFloat title={t('admin.preview_web')} variant="web" onClose={() => setShowPreview(false)} t={t}>
              <BlogPreviewContent
                blog={{ title: blog.title, editorType: blog.editorType, tiptapContent: blog.tiptapContent, milkContent: blog.milkContent, category: blog.category, tags: blog.tags, isPublished: blog.isPublished }}
                updatedAt={undefined}
                t={t}
              />
            </ArticlePreviewFloat>
          ))}
        </div>
      </EditorShell>
    </div>
  )
})
