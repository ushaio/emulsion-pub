'use client'

import { ArticleOpeningState } from '@/pages/admin-logs/shared/ArticleOpeningState'

import type { ReactNode } from 'react'
import { useCallback, useMemo, useRef, useState } from 'react'
import { hasEditorContent } from '@mo-gallery/api-client'
import { repairTextStyleDirectives } from '@mo-gallery/mo-editor'
import { EditorContentPrompt } from '@mo-gallery/milkdown/editor-content'
import {
  Calendar,
  Check,
} from 'lucide-react'
import type { Dispatch, SetStateAction } from 'react'
import type { PendingImage } from '@/components/admin/StoryPhotoPanel'
import type { NarrativeMilkdownEditorHandle } from '@/components/NarrativeMilkdownEditor'
import type { PhotoDto, StoryDto } from '@/lib/api/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { usePreferences } from '@/store/preferences'
import { NarrativeMilkdownEditor } from './constants'
import NarrativeMoEditor from '@/components/NarrativeMoEditor'
import NarrativeTipTapStoryEditor from '@/components/NarrativeTipTapStoryEditor'
import {
  editorRecordMarkdown,
  moContentToMarkdown,
  withEditorMarkdown,
  withSwitchedEditor,
} from '@/lib/editor/mo-content'
import { STORY_EDITOR_KINDS } from '@/lib/editor/editor-kind'
import type { StoryEditorKind } from '@/lib/editor/editor-kind'
import type { UploadProgressState } from './types'
import { EditorShell } from '@/pages/admin-logs/shared/EditorShell'
import { isStoryEditorReady } from './utils'

interface StoryEditorViewProps {
  sidePanel?: ReactNode
  /** 预览浮窗：压在素材库（sidePanel）上方；由宿主控制开合。 */
  previewOverlay?: ReactNode
  token: string | null
  currentStory: StoryDto
  editorSessionId: string
  editorRevision?: number
  pendingImages: PendingImage[]
  pendingCoverId: string | null
  /** 待传项 id → 本地预览图（会话级，仅供占位卡渲染回显，不进文档） */
  pendingPreviews?: Map<string, string>
  saving: boolean
  draftSaved: boolean
  lastSavedAt: number | null
  editorRef: React.RefObject<NarrativeMilkdownEditorHandle | null>
  listPaneCollapsed?: boolean
  onToggleListPane?: () => void
  useCustomDate: boolean
  setUseCustomDate: Dispatch<SetStateAction<boolean>>
  isPhotoPanelCollapsed: boolean
  togglePhotoPanelCollapse: () => void
  settingsCdnDomain?: string
  isUploading: boolean
  uploadProgress: UploadProgressState
  isDraggingOver: boolean
  draggedItemId: string | null
  draggedItemType: 'photo' | 'pending' | null
  dragOverItemId: string | null
  openMenuPhotoId: string | null
  openMenuPendingId: string | null
  isAiTaskLocked: boolean
  onAiTaskLockChange: (locked: boolean) => void

  showPreview: () => void
  /** 微信公众号效果预览 */
  showWechatPreview: () => void

  onClose: () => void
  onSave: () => void
  /** 未连接站点时禁用云端保存并给出提示（内容仍自动存本地草稿） */
  saveTitle?: string
  /** 远端只读浏览：隐藏发布开关与保存/发布动作，编辑器只读。 */
  readOnly?: boolean
  /** 发布本地文章到显式目标（本地优先）；未提供时不渲染发布按钮。 */
  onPublish?: () => void
  publishDisabled?: boolean
  /**
   * 真实的公开状态：编辑本地草稿时由宿主从 `remoteRefs` 求得（`isPublishedOn`），
   * 只读浏览时用远端 DTO 的字段。缺省回退 `currentStory.isPublished`。
   */
  published?: boolean
  onConvertToMilkdown: () => void
  /** 切换编辑器已完成格式转换、但尚未手动保存：此时禁止自动保存。 */
  conversionPendingSave?: boolean
  onConversionPendingSave?: () => void
  onPasteFiles: (files: File[]) => void
  onOpenMaterialLibrary: () => void
  onInsertPhotoMarkdown: (photo: PhotoDto) => void
  /** 待传项拖进正文：插入占位卡，上传成功后原位替换为真实图片 */
  onInsertPendingPlaceholder: (pending: PendingImage) => void
  onInsertGalleryMarkdown: (photoIds: string[]) => void
  onOpenPasteUploadSettings: () => void
  onRemovePhoto: (photoId: string) => void
  onRemovePendingImage: (id: string) => void
  onSetCover: (photoId: string) => void
  onSetPendingCover: (id: string) => void
  onSetPhotoDate: (takenAt: string) => void
  onRetryFailedUploads: () => void
  onPhotoPanelDragOver: (event: React.DragEvent) => void
  onPhotoPanelDragLeave: (event: React.DragEvent) => void
  onPhotoPanelDrop: (event: React.DragEvent) => void
  onItemDragStart: (event: React.DragEvent, itemId: string, type: 'photo' | 'pending') => void
  onItemDragEnd: (event: React.DragEvent) => void
  onItemDragOver: (event: React.DragEvent, itemId: string) => void
  onItemDragLeave: () => void
  onItemDrop: (event: React.DragEvent, targetId: string, targetType: 'photo' | 'pending') => void
  onOpenMenuPhoto: (photoId: string | null) => void
  onOpenMenuPending: (pendingId: string | null) => void
  t: (key: string) => string
  notify: (message: string, type?: 'success' | 'error' | 'info') => void
  setCurrentStory: Dispatch<SetStateAction<StoryDto | null>>
}

export function StoryEditorView({
  sidePanel,
  previewOverlay,
  token,
  currentStory,
  editorSessionId,
  editorRevision,
  pendingImages,
  pendingCoverId,
  pendingPreviews,
  saving,
  draftSaved,
  lastSavedAt,
  editorRef,
  listPaneCollapsed,
  onToggleListPane,
  useCustomDate,
  setUseCustomDate,
  isPhotoPanelCollapsed,
  togglePhotoPanelCollapse,
  settingsCdnDomain,
  isUploading,
  uploadProgress,
  isDraggingOver,
  draggedItemId,
  draggedItemType,
  dragOverItemId,
  openMenuPhotoId,
  openMenuPendingId,
  isAiTaskLocked,
  onAiTaskLockChange,
  showPreview,
  showWechatPreview,
  onClose,
  onSave,
  saveTitle,
  readOnly = false,
  onPublish,
  publishDisabled,
  published,
  onConvertToMilkdown,
  conversionPendingSave = false,
  onConversionPendingSave,
  onPasteFiles,
  onOpenMaterialLibrary,
  onInsertPhotoMarkdown,
  onInsertPendingPlaceholder,
  onInsertGalleryMarkdown,
  onOpenPasteUploadSettings,
  onRemovePhoto,
  onRemovePendingImage,
  onSetCover,
  onSetPendingCover,
  onSetPhotoDate,
  onRetryFailedUploads,
  onPhotoPanelDragOver,
  onPhotoPanelDragLeave,
  onPhotoPanelDrop,
  onItemDragStart,
  onItemDragEnd,
  onItemDragOver,
  onItemDragLeave,
  onItemDrop,
  onOpenMenuPhoto,
  onOpenMenuPending,
  t,
  notify,
  setCurrentStory,
}: StoryEditorViewProps) {
  const materialCount = currentStory.photos?.length || 0
  const language = usePreferences((state) => state.language)
  const editorReady = isStoryEditorReady(currentStory)
  /** 当前生效的编辑器由文章自己的 editorType 决定（TipTap / Milkdown / mo-editor 三向切换）。 */
  const editorKind: StoryEditorKind = STORY_EDITOR_KINDS.some((item) => item.kind === currentStory.editorType)
    ? (currentStory.editorType as StoryEditorKind)
    : 'milkdown'
  /** 切换编辑器 / 整篇替换时递增：让 MoEditor 按新的 moContent 记录重新取初始正文（编辑期间 value 保持稳定）。 */
  const [editorSwitchToken, setEditorSwitchToken] = useState(0)

  /** Milkdown 的正文来自自己的 milkContent 记录（加载时顺带修复旧版写坏的文本样式指令）。 */
  const milkdownValue = useMemo(
    () => repairTextStyleDirectives(currentStory.milkContent ?? ''),
    [currentStory.milkContent],
  )
  /** mo-editor 的正文从自己的 moContent 记录转换而来。 */
  const moEditorInitialValue = useMemo(
    () => moContentToMarkdown(currentStory.moContent),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [currentStory.id, editorSessionId, editorRevision, editorSwitchToken],
  )
  /** TipTap 的正文是 HTML 记录（编辑期间保持挂载时的初始值，内容变化只经 onChange 回写）。 */
  const tiptapValue = useMemo(
    () => currentStory.tiptapContent ?? '',
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [currentStory.id, editorSessionId, editorRevision, editorSwitchToken],
  )

  /**
   * 切换编辑器：先按「最近更新的记录」确定唯一真源（当前编辑器打开时，其实时正文
   * 就是最新版本），转换成目标编辑器的格式写进目标记录，并更新 `editorType` 与
   * `contentUpdatedAt`。另一个编辑器的记录保留不动。
   *
   * 转换结果不会自动落盘：通过 `onConversionPendingSave` 通知宿主禁止自动保存，
   * 必须由用户手动保存确认。
   */
  const handleEditorKindChange = useCallback(
    (next: StoryEditorKind) => {
      if (next === editorKind || isAiTaskLocked) return
      const liveValue = editorRef.current?.getValue()
        ?? (editorKind === 'tiptap' ? currentStory.tiptapContent ?? '' : editorRecordMarkdown(currentStory))
      setCurrentStory((prev) => {
        if (!prev || prev.id !== currentStory.id) return prev
        return withSwitchedEditor(prev, next, liveValue)
      })
      setEditorSwitchToken((token) => token + 1)
      onConversionPendingSave?.()
    },
    [currentStory, editorKind, editorRef, isAiTaskLocked, onConversionPendingSave, setCurrentStory],
  )

  const editorKindSwitcher = (
    <div
      className="inline-flex items-center rounded border border-border/70 bg-muted/40 p-0.5"
      role="group"
      aria-label={language === 'zh' ? '切换编辑器' : 'Switch editor'}
    >
      {STORY_EDITOR_KINDS.map((item) => {
        const active = editorKind === item.kind
        return (
          <button
            key={item.kind}
            type="button"
            disabled={isAiTaskLocked}
            title={item.title}
            aria-pressed={active}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => handleEditorKindChange(item.kind)}
            className={cn(
              'h-5 rounded px-1.5 font-mono text-[10px] leading-none transition-colors',
              active ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
              isAiTaskLocked && 'cursor-not-allowed opacity-50',
            )}
          >
            {item.label}
          </button>
        )
      })}
    </div>
  )

  const editorStatusTrailing = (
    <span className="flex items-center gap-2">
      {conversionPendingSave ? (
        <span className="font-mono text-[10px] text-amber-600 dark:text-amber-400">
          {language === 'zh' ? '转换未保存 · 请手动保存' : 'Converted · save manually'}
        </span>
      ) : null}
      {editorKindSwitcher}
      {draftSaved ? (
        <span className="flex items-center gap-1 font-mono text-[10px] text-green-600 dark:text-green-400">
          <Check className="h-3 w-3" />
          {t('story.draft_saved')}
        </span>
      ) : null}
    </span>
  )

  /**
   * 素材面板拖进正文：面板瓦片 dragstart 写 `text/plain = "<photo|pending>:<id>"`，
   * 这里在捕获阶段接住并交给父级的插入能力 —— 拖进来直接是一张图卡，而不是一串
   * `photo:<id>` 文本。不加描边、不加提示，保持原生拖放的手感。
   * 外部文件拖入与编辑器内部拖拽都不会让 `draggedItemType` 有值，因此直接放行。
   */
  const isMaterialDrag = draggedItemType !== null

  const handleMaterialDragOver = (event: React.DragEvent) => {
    if (!isMaterialDrag) return
    // 必须 preventDefault，否则浏览器不接受这次 drop。
    event.preventDefault()
    if (readOnly || !editorReady) {
      // 这里没有真能落地的编辑器：拦下来并明确禁用，别让 ProseMirror 画出会落空的横条。
      event.stopPropagation()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none'
      return
    }
    // 编辑态**不** stopPropagation：让这次 dragover 继续传到 ProseMirror，
    // 它才会画出落点横条（drop 仍在捕获阶段截走，正文不会变成文本）。
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
  }

  const handleMaterialDrop = (event: React.DragEvent) => {
    if (!isMaterialDrag) return
    const raw = event.dataTransfer?.getData('text/plain') ?? ''
    const sep = raw.indexOf(':')
    const type = raw.slice(0, sep)
    const id = raw.slice(sep + 1)
    // 不是素材载荷：什么都不做，交给浏览器 / ProseMirror 的原链路。
    if (sep < 0 || (type !== 'photo' && type !== 'pending') || !id) return
    const point = { left: event.clientX, top: event.clientY }
    // drop 阶段 dataTransfer 是只读（protected）模式，clearData 不生效 —— ProseMirror
    // 照样读得到 text/plain，会把 `photo:<id>` 当文本插进正文（还会和插入的卡片拼在一起）。
    // 所以这次 drop 必须截断，不能放行。
    event.preventDefault()
    event.stopPropagation()
    // 但编辑器收不到 drop，落点横条就不会自己收回（它是 view.dom 的 drop / dragleave 监听
    // 驱动的）。这里补一次 dragleave，让横条收起，不至于一直挂在页面上。
    const editorDom = (event.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>('.ProseMirror')
    editorDom?.dispatchEvent(new DragEvent('dragleave', { bubbles: true }))
    if (readOnly || !editorReady) return
    // 插入排到本次事件之后：ProseMirror 的拖拽收尾先跑完，再按同一坐标定位插入，
    // 这样图片才落在横条画出的位置上，而不是上一次光标处。
    window.setTimeout(() => {
      editorRef.current?.setSelectionAtPoint(point, { snap: 'block' })
      if (type === 'photo') {
        const photo = currentStory.photos?.find((item) => item.id === id)
        if (photo) onInsertPhotoMarkdown(photo)
        return
      }
      const pending = pendingImages.find((image) => image.id === id)
      if (pending) onInsertPendingPlaceholder(pending)
    }, 0)
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <EditorShell
        title={currentStory.title || ''}
        onTitleChange={(value) => setCurrentStory((prev) => (prev ? { ...prev, title: value } : prev))}
        titlePlaceholder={t('story.title_placeholder')}
        onClose={onClose}
        disabled={isAiTaskLocked}
        draftSaved={draftSaved}
        lastSavedAt={lastSavedAt}
        saving={saving}
        isPublished={published ?? currentStory.isPublished}
        publishedLabel={t('admin.published')}
        draftLabel={t('admin.draft')}
        readOnly={readOnly}
        onSave={onSave}
        saveDisabled={readOnly || saving || isUploading || !editorReady}
        saveTitle={readOnly ? undefined : t('admin.save_local_hint')}
        saveLabel={readOnly ? t('admin.save') : saving ? t('ui.saving') : isUploading ? t('admin.uploading') : t('admin.save_local')}
        savingLabel={t('ui.saving')}
        onPublish={onPublish}
        publishDisabled={publishDisabled || saving || isUploading}
        onPreview={showPreview}
        onWechatPreview={showWechatPreview}
        previewLabel={t('admin.preview')}
        immersiveLabel={t('ui.immersive')}
        listPaneCollapsed={listPaneCollapsed}
        onToggleListPane={onToggleListPane}
        metaLeft={
          <div className="flex items-center gap-2">
            <Calendar className="h-3.5 w-3.5 text-muted-foreground" />
            {useCustomDate ? (
              <div className="flex items-center gap-1">
                <Input
                  type="datetime-local"
                  value={new Date(currentStory.storyDate).toISOString().slice(0, 16)}
                  onChange={(event) => {
                    const value = event.target.value
                    setCurrentStory((prev) =>
                      prev
                        ? { ...prev, storyDate: value ? new Date(value).toISOString() : new Date().toISOString() }
                        : prev,
                    )
                  }}
                  className="h-6 w-auto rounded border-border bg-background px-2 py-0 font-mono text-[10px] uppercase tracking-wide md:text-[10px]"
                />
                <Button
                  variant="ghost"
                  size="icon-xs"
                  onClick={() => setUseCustomDate(false)}
                  className="text-primary hover:bg-primary/10 hover:text-primary"
                  title={t('common.confirm')}
                  aria-label={t('common.confirm')}
                >
                  <Check className="h-3.5 w-3.5" />
                </Button>
              </div>
            ) : (
              <Button
                variant="link"
                size="xs"
                disabled={isAiTaskLocked}
                onClick={() => setUseCustomDate(true)}
                className="h-auto px-0 font-mono text-[10px] uppercase tracking-wide text-muted-foreground hover:text-foreground"
                title={t('admin.custom_date')}
              >
                {new Date(currentStory.storyDate).toLocaleString()}
              </Button>
            )}
          </div>
        }
        metaRight={null}
        t={t}
      >
<div className="relative flex min-h-0 flex-1 gap-0 overflow-hidden">
          <div
            className={cn(
              'article-editor-surface relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border border-border/80 bg-card/50 shadow-[0_16px_40px_-28px_rgba(0,0,0,0.25)]',
            )}
            onDragOverCapture={handleMaterialDragOver}
            onDropCapture={handleMaterialDrop}
          >
            <div className="article-editor-boundary relative flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
              {editorReady ? (editorKind === 'mo-editor' ? (
                <NarrativeMoEditor
                  contentVersion={`${editorSessionId}-${editorRevision ?? 0}`}
                  ref={editorRef}
                  target={{ documentId: currentStory.id, documentKind: 'story' }}
                  value={moEditorInitialValue}
                  readOnly={readOnly}
                  onChange={(markdown) => setCurrentStory((prev) => (prev?.id === currentStory.id ? withEditorMarkdown(prev, markdown) : prev))}
                  onPasteFiles={onPasteFiles}
                  token={token}
                  photos={currentStory.photos}
                  cdnDomain={settingsCdnDomain}
                  pendingPreviews={pendingPreviews}
                  toolbarAfterRedoAction={{
                    title: isPhotoPanelCollapsed ? t('common.expand') : t('common.collapse'),
                    onClick: togglePhotoPanelCollapse,
                  }}
                  className="overflow-hidden bg-background"
                  onError={(error) => notify(error.message, 'error')}
                  statusBar={{
                    materialCount,
                    trailing: editorStatusTrailing,
                  }}
                  language={language}
                />
              ) : editorKind === 'tiptap' ? (
                <NarrativeTipTapStoryEditor
                  contentVersion={`${editorSessionId}-${editorRevision ?? 0}-${editorSwitchToken}`}
                  ref={editorRef}
                  target={{ documentId: currentStory.id, documentKind: 'story' }}
                  value={tiptapValue}
                  onChange={(html) => setCurrentStory((prev) => (prev?.id === currentStory.id ? withEditorMarkdown(prev, html) : prev))}
                  onPasteFiles={onPasteFiles}
                  toolbarAfterRedoAction={{
                    title: isPhotoPanelCollapsed ? t('common.expand') : t('common.collapse'),
                    onClick: togglePhotoPanelCollapse,
                  }}
                  className="overflow-hidden bg-background"
                  onAiTaskLockChange={onAiTaskLockChange}
                  statusBar={{
                    materialCount,
                    trailing: editorStatusTrailing,
                  }}
                />
              ) : <NarrativeMilkdownEditor
                contentVersion={`${editorSessionId}-${editorRevision ?? 0}`}
                ref={editorRef}
                target={{ documentId: currentStory.id, documentKind: 'story' }}
                value={milkdownValue}
                readOnly={readOnly}
                onChange={(markdown) => setCurrentStory((prev) => (prev?.id === currentStory.id ? withEditorMarkdown(prev, markdown) : prev))}
                token={token}
                photos={currentStory.photos}
                cdnDomain={settingsCdnDomain}
                pendingPreviews={pendingPreviews}
                onPhotoUploaded={(photo) => setCurrentStory((prev) => prev?.id === currentStory.id && !prev.photos.some((entry) => entry.id === photo.id) ? { ...prev, photos: [...prev.photos, photo] } : prev)}
                onPasteFiles={onPasteFiles}
                toolbarAction={{
                  label: isPhotoPanelCollapsed ? t('common.expand') : t('common.collapse'),
                  onClick: togglePhotoPanelCollapse,
                }}
                className="overflow-hidden bg-background"
                onBusyChange={onAiTaskLockChange}
                onError={(error) => notify(error.message, 'error')}
                statusBar={{
                  materialCount,
                  trailing: editorStatusTrailing,
                }}
              />) : <EditorContentPrompt
                language={language}
                targetEditor="Milkdown"
                sourceEditor="TipTap"
                scenario={hasEditorContent(currentStory, 'milkdown') ? 'use-existing' : hasEditorContent(currentStory, 'tiptap') ? 'convert' : 'unavailable'}
                onAction={onConvertToMilkdown}
              />}
              <ArticleOpeningState phase="editor" t={t} className="article-editor-opening" />
            </div>
          </div>
          {sidePanel}
          {previewOverlay}
        </div>
      </EditorShell>
    </div>
  )
}
