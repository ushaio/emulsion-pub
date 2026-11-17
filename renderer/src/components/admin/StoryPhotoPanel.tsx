'use client'

import React, { useCallback, useMemo, useState } from 'react'
import {
  Plus,
  Image as ImageIcon,
  Loader2,
  Calendar,
  Upload,
  RefreshCw,
  MoreVertical,
  HardDrive,
  Star,
  ImagePlus,
  Trash2,
} from 'lucide-react'
import { resolveAssetUrl } from '@/lib/api/core'
import type { StoryDto, PhotoDto } from '@/lib/api/types'
import { getStoryImageMatchCandidates, getStoryMarkdownImageUrls, getStoryReferencedPhotoIds } from '@/lib/content/story-rich-content'
import { getMilkdownPhotoIds, getMilkdownUploadIds } from '@mo-gallery/milkdown/media'
import { PhotoPreviewFrame } from './PhotoPreviewFrame'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { LibraryCardBadge, LibraryCardFocusRing, libraryTileStyle } from '@/components/ui/library/index'
import { pendingDisplayName, type PendingImage } from '@/lib/editor/pending-import'

// 待传项契约（含本地资源库来源）在 lib/editor/pending-import.ts 统一定义，Blog/Story 共用。
export type { PendingImage }

interface StoryPhotoPanelProps {
  disabled: boolean
  isCollapsed: boolean
  isImmersiveMode: boolean
  currentStory: StoryDto | null
  editorContent: string
  pendingImages: PendingImage[]
  pendingCoverId: string | null
  cdnDomain?: string
  isUploading: boolean
  uploadProgress: { current: number; total: number; currentFile: string }
  isDraggingOver: boolean
  draggedItemId: string | null
  draggedItemType: 'photo' | 'pending' | null
  dragOverItemId: string | null
  openMenuPhotoId: string | null
  openMenuPendingId: string | null
  t: (key: string) => string
  notify: (message: string, type?: 'success' | 'error' | 'info') => void
  onAddPhotos: () => void
  onInsertPhotoMarkdown: (photo: PhotoDto) => void
  onInsertGalleryMarkdown: (photoIds: string[]) => void
  /** 把待传项作为占位卡插入正文（上传成功后原位替换为真实图片） */
  onInsertPendingPlaceholder: (pending: PendingImage) => void
  onRemovePhoto: (photoId: string) => void
  onRemovePendingImage: (id: string) => void
  onSetCover: (photoId: string) => void
  onSetPendingCover: (id: string) => void

  onSetPhotoDate: (takenAt: string) => void
  onRetryFailedUploads: () => void
  onPhotoPanelDragOver: (e: React.DragEvent) => void
  onPhotoPanelDragLeave: (e: React.DragEvent) => void
  onPhotoPanelDrop: (e: React.DragEvent) => void
  onItemDragStart: (e: React.DragEvent, itemId: string, type: 'photo' | 'pending') => void
  onItemDragEnd: (e: React.DragEvent) => void
  onItemDragOver: (e: React.DragEvent, itemId: string) => void
  onItemDragLeave: () => void
  onItemDrop: (e: React.DragEvent, targetId: string, targetType: 'photo' | 'pending') => void
  onOpenMenuPhoto: (photoId: string | null) => void
  onOpenMenuPending: (pendingId: string | null) => void
  onOpenPasteUploadSettings: () => void
  /**
   * 「立即上传」：对待传项弹出上传设置并上传。
   * 注意与 onOpenPasteUploadSettings 是两个不同的弹窗 —— 后者走的是粘贴本地文件的链路
   * （uploadAndInsertFiles），看不到素材库里的待传项，两者不能混用。
   */
  onUploadPending: () => void
}

function StoryPhotoPanelBoundary({
  disabled,
  children,
}: {
  disabled: boolean
  children: React.ReactNode
}) {
  const guardDisabledInteraction = (event: React.SyntheticEvent) => {
    if (disabled) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  return (
    <fieldset
      disabled={disabled}
      aria-disabled={disabled}
      className="contents border-0 p-0"
      onClickCapture={guardDisabledInteraction}
      onDragStartCapture={guardDisabledInteraction}
      onDragEndCapture={guardDisabledInteraction}
      onDragOverCapture={guardDisabledInteraction}
      onDragLeaveCapture={guardDisabledInteraction}
      onDropCapture={guardDisabledInteraction}
    >
      {children}
    </fieldset>
  )
}

/**
 * 素材库面板：props 大多来自父级的 state 与 useCallback，身份稳定 —— 包一层 memo，
 * 父级因与本面板无关的原因（上传进度、菜单开合、预览灯箱）重渲染时不再连累整个瓦片网格。
 */
function StoryPhotoPanelImpl({
  disabled,
  isCollapsed,
  isImmersiveMode,
  currentStory,
  editorContent,
  pendingImages,
  pendingCoverId,
  cdnDomain,
  isUploading,
  uploadProgress,
  isDraggingOver,
  draggedItemId,
  draggedItemType,
  dragOverItemId,
  openMenuPhotoId,
  openMenuPendingId,
  t,
  notify,
  onAddPhotos,
  onInsertPhotoMarkdown,
  onInsertPendingPlaceholder,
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
  onOpenPasteUploadSettings,
  onUploadPending,
}: StoryPhotoPanelProps) {
  /**
   * 正文派生的三个集合都在这里一次算清，并且**只在 editorContent 真正变化时**重算。
   *
   * getMilkdownPhotoIds / getMilkdownUploadIds 各自会把整篇 markdown 走一遍 remark parse，
   * 之前这三个集合直接写在组件体里 —— 面板每渲染一次就重解析两遍全文。面板的父级
   * （StoriesTab）在每次键入与每次插入时都会换掉 currentStory，于是「敲一个字 = 两遍全文解析」。
   * memo 之后只跟随 editorContent 走，与内容无关的重渲染（菜单开合、悬停、待传项进度）不再付出这份代价。
   */
  const { insertedImageUrls, referencedPhotoIds, insertedUploadIds } = useMemo(() => ({
    insertedImageUrls: getStoryMarkdownImageUrls(editorContent),
    referencedPhotoIds: new Set([...getStoryReferencedPhotoIds(editorContent), ...getMilkdownPhotoIds(editorContent)]),
    /*
     * 正文里占位卡的 uploadId 集合。待传项的 `id` 就是插卡时的 uploadId，
     * 所以「待传项已排入正文」＝ ids 里含该项 id（与已上传照片的 isPhotoInserted 同一口径）。
     * 上传成功后占位被替换成图片卡（uploadId 随之消失），但此时该项已从待传列表移除，
     * 不需要跨越这个状态变化。
     */
    insertedUploadIds: getMilkdownUploadIds(editorContent),
  }), [editorContent])

  const isPendingInserted = useCallback((pending: PendingImage) => insertedUploadIds.has(pending.id), [insertedUploadIds])

  const isPhotoInserted = useCallback((photo: PhotoDto) => {
    if (referencedPhotoIds.has(photo.id)) {
      return true
    }

    const candidates = getStoryImageMatchCandidates({
      url: photo.url,
      thumbnailUrl: photo.thumbnailUrl,
      cdnDomain,
    })

    return Array.from(candidates).some((candidate) => insertedImageUrls.has(candidate))
  }, [cdnDomain, insertedImageUrls, referencedPhotoIds])

  // 照片 / 待传项按 id 建索引：原先在多个循环里各调一次 `photos.find(...)`，
  // 瓦片数量一多就是 O(n²) 次全数组扫描，且每次 render 都重来一遍。
  const photosById = useMemo(
    () => new Map((currentStory?.photos ?? []).map((photo) => [photo.id, photo])),
    [currentStory?.photos],
  )
  const pendingById = useMemo(
    () => new Map(pendingImages.map((image) => [image.id, image])),
    [pendingImages],
  )

  const combinedItems = useMemo(() => {
    const photoItems = (currentStory?.photos ?? []).map((photo) => ({ id: photo.id, type: 'photo' as const }))
    const pendingItems = pendingImages.map((image) => ({ id: image.id, type: 'pending' as const }))
    return [...photoItems, ...pendingItems]
  }, [currentStory?.photos, pendingImages])

  const [filterTab, setFilterTab] = useState<'all' | 'used' | 'unused'>('all')

  const filteredItems = useMemo(() => {
    if (filterTab === 'all') return combinedItems
    return combinedItems.filter((item) => {
      // 待传项与已上传照片同口径：正文里已有占位/图片即「已使用」。
      // 原先写死 `pending => unused`，会让已排进正文的待传图出现在「未使用」里。
      if (item.type === 'pending') {
        const pending = pendingById.get(item.id)
        if (!pending) return false
        const inserted = isPendingInserted(pending)
        return filterTab === 'used' ? inserted : !inserted
      }
      const photo = photosById.get(item.id)
      if (!photo) return false
      const inserted = isPhotoInserted(photo)
      return filterTab === 'used' ? inserted : !inserted
    })
  }, [combinedItems, filterTab, isPendingInserted, isPhotoInserted, pendingById, photosById])

  const filterTabs = [
    { key: 'all' as const, label: t('story.material_all') },
    { key: 'used' as const, label: t('story.material_used') },
    { key: 'unused' as const, label: t('story.material_unused') },
  ]

  // 大图预览：单击素材瓦片打开，翻页范围＝当前筛选出的已上传素材（待传项不参与）。
  const [previewPhotoId, setPreviewPhotoId] = useState<string | null>(null)
  const visiblePhotos = useMemo(() => filteredItems.flatMap((item) => {
    if (item.type !== 'photo') return []
    const photo = photosById.get(item.id)
    return photo ? [photo] : []
  }), [filteredItems, photosById])
  const previewIndex = previewPhotoId ? visiblePhotos.findIndex((photo) => photo.id === previewPhotoId) : -1
  const previewPhoto = previewIndex >= 0 ? visiblePhotos[previewIndex] : null

  const goPreview = (delta: number) => {
    const next = previewIndex < 0 ? undefined : visiblePhotos[previewIndex + delta]
    if (next) setPreviewPhotoId(next.id)
  }

  const deletePreviewPhoto = () => {
    if (!previewPhoto) return
    // 与瓦片上的删除同一口径：正文里还在引用时只提示，不直接移除。
    if (isPhotoInserted(previewPhoto)) {
      notify(t('story.material_in_use'), 'info')
      return
    }
    const nextPhoto = visiblePhotos[previewIndex + 1] ?? visiblePhotos[previewIndex - 1] ?? null
    setPreviewPhotoId(nextPhoto ? nextPhoto.id : null)
    onRemovePhoto(previewPhoto.id)
  }

  if (isCollapsed) {
    return null
  }

  return (
    <>
      <StoryPhotoPanelBoundary disabled={disabled}>
      <div
      className={cn(
        'flex h-full min-w-[320px] flex-col overflow-hidden border border-border bg-card',
        isDraggingOver ? 'border-primary bg-primary/5' : 'border-border',
      )}
      onDragOver={onPhotoPanelDragOver}
      onDragLeave={onPhotoPanelDragLeave}
      onDrop={onPhotoPanelDrop}
    >
      <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-border/70 bg-card px-3 py-1">
        <div className="flex items-center gap-2">
          <ImageIcon className="h-4 w-4 text-primary" />
          <span className="text-xs font-bold uppercase tracking-[0.24em] text-foreground">
            {t('story.material_library')}
          </span>
          {pendingImages.length > 0 ? (
            /* 主题色 chip：待传数量随主题 accent 走，不再写死琥珀色。
               可点击 —— 直接把待传项交给上传队列，不必先点保存。 */
            <Button
              type="button"
              variant="outline"
              onClick={onUploadPending}
              title={t('admin.upload_pending_now')}
              className="h-auto rounded-none border-primary/30 bg-primary/10 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-[0.2em] text-primary hover:bg-primary/20 hover:text-primary"
            >
              {pendingImages.length} {t('admin.pending_uploads')}
            </Button>
          ) : null}
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            onClick={onOpenPasteUploadSettings}
            variant="outline"
            size="none"
            className="h-7 border-border/70 bg-background/70 px-2 py-1 text-xs text-muted-foreground"
          >
            {t('admin.upload_settings')}
          </Button>
          <Button
            onClick={onAddPhotos}
            variant="ghost"
            size="none"
            className="flex h-7 items-center gap-1 px-2 py-1 text-primary hover:bg-primary/10 text-xs"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t('admin.add_photos')}</span>
          </Button>
        </div>
      </div>

      {isUploading ? (
        <div className="border-b border-border bg-primary/5 px-4 py-2">
          <div className="mb-1 flex items-center justify-between text-xs">
            <span className="max-w-[200px] truncate text-muted-foreground">
              {uploadProgress.currentFile}
            </span>
            <span className="font-medium text-primary">
              {uploadProgress.current}/{uploadProgress.total}
            </span>
          </div>
          <div className="h-1.5 overflow-hidden bg-muted">
            <div
              className="h-full bg-primary transition-all"
              style={{ width: `${(uploadProgress.current / uploadProgress.total) * 100}%` }}
            />
          </div>
        </div>
      ) : null}

      {!isUploading && pendingImages.some((image) => image.status === 'failed') ? (
        <div className="flex items-center justify-between border-b border-destructive/20 bg-destructive/10 px-4 py-2">
          <span className="text-xs text-destructive">
            {pendingImages.filter((image) => image.status === 'failed').length} {t('admin.upload_failed_count')}
          </span>
          <Button
            onClick={onRetryFailedUploads}
            variant="link"
            size="none"
            className="flex items-center gap-1 text-xs text-destructive"
          >
            <RefreshCw className="h-3 w-3" />
            {t('admin.retry')}
          </Button>
        </div>
      ) : null}

      {/* 素材筛选标签：全部 / 已使用 / 未使用 */}
      <div className="flex shrink-0 gap-0.5 border-b border-border/50 bg-card px-4 py-1.5">
        {filterTabs.map(({ key, label }) => (
          <Button
            key={key}
            type="button"
            variant="ghost"
            onClick={() => setFilterTab(key)}
            className={cn(
              'h-6 rounded-md px-2.5 text-[10px] font-medium uppercase tracking-wider',
              filterTab === key
                ? 'bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {label}
          </Button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto p-4 custom-scrollbar">
        {filteredItems.length > 0 ? (
          /* 一行 3 张：面板 340px（宽屏 390px）时瓦片约 97–114px。
             间距取 gap-2 而非资源库全宽网格的 gap-1 —— 相邻瓦片的右下序号与左下状态角标
             之间只剩 4px 的话，两枚深色胶囊会连成一片读不出来。 */
          <div className="grid grid-cols-3 gap-2">
            {filteredItems.map((item, idx) => {
              if (item.type === 'photo') {
                const photo = photosById.get(item.id)
                if (!photo) return null

                return (
                  <div key={photo.id} className="relative">
                    <div
                      draggable
                      onDragStart={(event) => onItemDragStart(event, photo.id, 'photo')}
                      onDragEnd={onItemDragEnd}
                      onDragOver={(event) => onItemDragOver(event, photo.id)}
                      onDragLeave={onItemDragLeave}
                      onDrop={(event) => onItemDrop(event, photo.id, 'photo')}
                      /* 点缩略图看大图；悬停图标簇与左上更多按钮各自 stopPropagation，不会误触。 */
                      onClick={() => setPreviewPhotoId(photo.id)}
                      title={t('admin.preview')}
                      className={`group relative aspect-[4/5] cursor-grab overflow-hidden rounded-md transition-opacity active:cursor-grabbing ${
                        draggedItemId === photo.id && draggedItemType === 'photo' ? 'opacity-50' : ''
                      }`}
                      style={libraryTileStyle()}
                    >
                      {/* 更多操作（左上）：EXIF 时间等次要动作；与右上角悬停操作簇分角摆放，互不遮挡 */}
                      <Button
                        onClick={(event) => {
                          event.stopPropagation()
                          onOpenMenuPhoto(openMenuPhotoId === photo.id ? null : photo.id)
                        }}
                        variant="unstyled"
                        size="none"
                        className="absolute left-1.5 top-1.5 z-20 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 rounded bg-black/60 p-1 text-white hover:text-amber-400"
                      >
                        <MoreVertical className="h-3 w-3" />
                      </Button>

                      <img
                        src={resolveAssetUrl(photo.thumbnailUrl || photo.url, cdnDomain)}
                        alt={photo.title}
                        className="h-full w-full object-cover pointer-events-none"
                      />

                      {isPhotoInserted(photo) ? (
                        <div aria-hidden className="pointer-events-none absolute inset-0 z-10" style={{ backgroundColor: 'rgba(9,9,11,0.42)' }} />
                      ) : null}

                      {/* 状态角标（左下）：与资源库瓦片、文章列表卡片同一枚胶囊 */}
                      {currentStory?.coverPhotoId === photo.id && !pendingCoverId ? (
                        <span className="absolute bottom-2 left-2 z-20">
                          <LibraryCardBadge background="var(--primary)" color="var(--primary-foreground)">
                            {t('admin.cover')}
                          </LibraryCardBadge>
                        </span>
                      ) : null}

                      {/* 顺序角标（右下）：与文章列表卡片的「照片数」同位同形 */}
                      <span className="absolute bottom-2 right-2 z-20">
                        <LibraryCardBadge>
                          <span className="font-mono">{idx + 1}</span>
                        </LibraryCardBadge>
                      </span>

                      {/* 悬停操作（右上）：与文章列表卡片一致 —— 图标簇 + 原生提示，不铺满遮罩、不挡图 */}
                      <div className="absolute right-1.5 top-1.5 z-20 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                        <Button
                          onClick={(event) => {
                            event.stopPropagation()
                            onSetCover(photo.id)
                          }}
                          variant="unstyled"
                          size="none"
                          className="rounded bg-black/60 p-1 text-white hover:text-amber-400"
                          title={t('admin.cover')}
                        >
                          <Star className="h-3 w-3" />
                        </Button>
                        <Button
                          onClick={(event) => {
                            event.stopPropagation()
                            onInsertPhotoMarkdown(photo)
                          }}
                          variant="unstyled"
                          size="none"
                          className="rounded bg-black/60 p-1 text-white hover:text-amber-400"
                          title={t('admin.insert_photo')}
                        >
                          <ImagePlus className="h-3 w-3" />
                        </Button>
                        <Button
                          onClick={(event) => {
                            event.stopPropagation()
                            if (isPhotoInserted(photo)) {
                              notify(t('story.material_in_use'), 'info')
                              return
                            }
                            onRemovePhoto(photo.id)
                          }}
                          variant="unstyled"
                          size="none"
                          className={cn(
                            'rounded bg-black/60 p-1 text-white hover:text-destructive',
                            isPhotoInserted(photo) && 'cursor-not-allowed opacity-50'
                          )}
                          title={isPhotoInserted(photo) ? t('story.material_in_use') : t('common.delete')}
                        >
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </div>

                      {/* 投放高亮：画在缩略图之上、瓦片边界之内的内圈描边。
                          不用 box-shadow —— 套在图片下会被完全压住，向外扩又会与相邻瓦片互相覆盖。 */}
                      <LibraryCardFocusRing active={dragOverItemId === photo.id} />
                    </div>

                    {openMenuPhotoId === photo.id ? (
                      <>
                        <div
                          className="fixed inset-0 z-40"
                          onClick={(event) => {
                            event.stopPropagation()
                            onOpenMenuPhoto(null)
                          }}
                        />
                        <div className="absolute right-0 top-8 z-50 min-w-[160px] border border-border bg-background py-1 shadow-lg">
                          {photo.takenAt ? (
                            <Button
                              onClick={(event) => {
                                event.stopPropagation()
                                onSetPhotoDate(photo.takenAt!)
                                onOpenMenuPhoto(null)
                                notify(t('admin.set_publish_time_success'), 'success')
                              }}
                              variant="ghost"
                              size="none"
                              className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-muted"
                            >
                              <Calendar className="h-3.5 w-3.5" />
                              {t('admin.set_as_publish_time')}
                            </Button>
                          ) : (
                            <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
                              <Calendar className="h-3.5 w-3.5" />
                              {t('admin.no_exif_time')}
                            </div>
                          )}
                        </div>
                      </>
                    ) : null}
                  </div>
                )
              }

              const pending = pendingById.get(item.id)
              if (!pending) return null

              const isPendingCover = pendingCoverId === pending.id

              return (
                <div key={pending.id} className="relative">
                  <div
                    draggable={pending.status !== 'uploading'}
                    onDragStart={(event) => onItemDragStart(event, pending.id, 'pending')}
                    onDragEnd={onItemDragEnd}
                    onDragOver={(event) => onItemDragOver(event, pending.id)}
                    onDragLeave={onItemDragLeave}
                    onDrop={(event) => onItemDrop(event, pending.id, 'pending')}
                    className={`group relative aspect-[4/5] overflow-hidden rounded-md transition-opacity ${
                      draggedItemId === pending.id && draggedItemType === 'pending' ? 'opacity-50' : ''
                    } ${pending.status !== 'uploading' ? 'cursor-grab active:cursor-grabbing' : ''}`}
                    style={libraryTileStyle()}
                    >
                    {/* 更多操作（左上）：与照片瓦片同角同位 */}
                    {pending.status !== 'uploading' ? (
                      <Button
                        onClick={(event) => {
                          event.stopPropagation()
                          onOpenMenuPending(openMenuPendingId === pending.id ? null : pending.id)
                        }}
                        variant="unstyled"
                        size="none"
                        className="absolute left-1.5 top-1.5 z-20 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 rounded bg-black/60 p-1 text-white hover:text-amber-400"
                      >
                        <MoreVertical className="h-3 w-3" />
                      </Button>
                    ) : null}

                    {pending.previewUrl ? (
                      <img src={pending.previewUrl} alt="" className="h-full w-full object-cover pointer-events-none" />
                    ) : (
                      /* 草稿恢复的本地资源库项：缩略图按 assetId 现取，取到前先占位 */
                      <div
                        className="flex h-full w-full flex-col items-center justify-center gap-1 px-2 text-center"
                        style={{ backgroundColor: 'var(--muted)' }}
                      >
                        <HardDrive className="h-5 w-5 opacity-40" />
                        <span className="line-clamp-2 text-[9px] leading-tight text-muted-foreground">
                          {pendingDisplayName(pending)}
                        </span>
                      </div>
                    )}

                    {/* 状态角标（左下）：待传 / 失败 / 封面 —— 状态用胶囊表达，不再借虚线边框 */}
                    <span className="absolute bottom-2 left-2 z-20 flex flex-wrap items-center gap-1">
                      {isPendingCover ? (
                        <LibraryCardBadge background="var(--primary)" color="var(--primary-foreground)">
                          {t('admin.cover')}
                        </LibraryCardBadge>
                      ) : null}
                      {pending.status === 'pending' ? (
                        /* 主题色胶囊：与「封面」同一套 var(--primary) 口径；
                           待传项被设为封面时左下角会出现两枚同色胶囊，靠文案区分 */
                        <LibraryCardBadge background="var(--primary)" color="var(--primary-foreground)">
                          {t('admin.pending_uploads')}
                        </LibraryCardBadge>
                      ) : null}
                      {pending.status === 'failed' ? (
                        <LibraryCardBadge background="#f87171">
                          {t('admin.failed')}
                        </LibraryCardBadge>
                      ) : null}
                    </span>

                    {/* 顺序角标（右下）：与文章列表卡片的「照片数」同位同形 */}
                    <span className="absolute bottom-2 right-2 z-20">
                      <LibraryCardBadge>
                        <span className="font-mono">{idx + 1}</span>
                      </LibraryCardBadge>
                    </span>

                    {/* 上传中：只有进度值得铺满遮罩，其余状态交给左下角胶囊 */}
                    {pending.status === 'uploading' ? (
                      <div
                        className="absolute inset-0 z-10 flex items-center justify-center"
                        style={{ backgroundColor: 'rgba(9,9,11,0.55)' }}
                      >
                        <div className="flex flex-col items-center">
                          <Loader2 className="h-5 w-5 animate-spin text-white" />
                          <span className="mt-1 text-[10px] text-white">{pending.progress}%</span>
                        </div>
                      </div>
                    ) : null}

                    {/* 悬停操作（右上）：与照片瓦片、文章列表卡片一致 */}
                    {pending.status !== 'uploading' ? (
                      <div className="absolute right-1.5 top-1.5 z-20 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                        {!isPendingCover ? (
                          <Button
                            onClick={(event) => {
                              event.stopPropagation()
                              onSetPendingCover(pending.id)
                            }}
                            variant="unstyled"
                            size="none"
                            className="rounded bg-black/60 p-1 text-white hover:text-amber-400"
                            title={t('admin.cover')}
                          >
                            <Star className="h-3 w-3" />
                          </Button>
                        ) : null}
                        {/* 插入正文占位：待传项也能排进文章，上传成功后原位变成真图。
                            与已上传照片的「插入照片」同位同形，学习成本为零。 */}
                        <Button
                          onClick={(event) => {
                            event.stopPropagation()
                            onInsertPendingPlaceholder(pending)
                          }}
                          variant="unstyled"
                          size="none"
                          className="rounded bg-black/60 p-1 text-white hover:text-amber-400"
                          title={t('admin.insert_photo')}
                        >
                          <ImagePlus className="h-3 w-3" />
                        </Button>
                        <Button
                          onClick={(event) => {
                            event.stopPropagation()
                            onRemovePendingImage(pending.id)
                          }}
                          variant="unstyled"
                          size="none"
                          className="rounded bg-black/60 p-1 text-white hover:text-destructive"
                          title={t('common.delete')}
                        >
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </div>
                    ) : null}

                    <LibraryCardFocusRing active={dragOverItemId === pending.id} />
                  </div>

                  {openMenuPendingId === pending.id ? (
                    <>
                      <div
                        className="fixed inset-0 z-40"
                        onClick={(event) => {
                          event.stopPropagation()
                          onOpenMenuPending(null)
                        }}
                      />
                      <div className="absolute right-0 top-8 z-50 min-w-[160px] border border-border bg-background py-1 shadow-lg">
                        {pending.takenAt ? (
                          <Button
                            onClick={(event) => {
                              event.stopPropagation()
                              onSetPhotoDate(pending.takenAt!)
                              onOpenMenuPending(null)
                              notify(t('admin.set_publish_time_success'), 'success')
                            }}
                            variant="ghost"
                            size="none"
                            className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-muted"
                          >
                            <Calendar className="h-3.5 w-3.5" />
                            {t('admin.set_as_publish_time')}
                          </Button>
                        ) : (
                          <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
                            <Calendar className="h-3.5 w-3.5" />
                            {t('admin.no_exif_time')}
                          </div>
                        )}
                      </div>
                    </>
                  ) : null}
                </div>
              )
            })}
          </div>
        ) : (
          <div className="flex h-full flex-col items-center justify-center text-muted-foreground">
            {filterTab === 'used' ? (
              <p className="mb-1 text-center text-xs">{t('story.material_no_used')}</p>
            ) : filterTab === 'unused' ? (
              <p className="mb-1 text-center text-xs">{t('story.material_no_unused')}</p>
            ) : (
              <>
                <Upload className="mb-3 h-12 w-12 opacity-20" />
                <p className="mb-1 text-center text-xs">{t('admin.drag_images_here')}</p>
                <p className="mb-3 text-center text-[10px] opacity-60">{t('admin.drag_images_insert_hint')}</p>
                <Button onClick={onAddPhotos} variant="link" size="none" className="text-xs text-primary">
                  {t('admin.select_from_library')}
                </Button>
              </>
            )}
          </div>
        )}
        </div>
      </div>
      </StoryPhotoPanelBoundary>
      {/* 浮层必须渲染在 StoryPhotoPanelBoundary（contents fieldset）之外：
          fieldset[disabled] 会连浮层按钮一起禁用，它自己的捕获式守卫也会吞掉点击。 */}
      {previewPhoto ? (
        <PhotoPreviewFrame
          title={previewPhoto.title || t('admin.untitled_photo')}
          subtitle={[previewPhoto.tags || '', previewPhoto.photoType === 'film' ? t('admin.upload_type_film') : t('admin.upload_type_digital'), previewPhoto.takenAt ? new Date(previewPhoto.takenAt).toLocaleDateString('zh-CN') : ''].filter(Boolean).join(' · ') || previewPhoto.id}
          originalSrc={previewPhoto.url ? resolveAssetUrl(previewPhoto.url, cdnDomain) : undefined}
          previewSrc={resolveAssetUrl(previewPhoto.thumbnailUrl || previewPhoto.url, cdnDomain)}
          alt={previewPhoto.title || ''}
          progressive
          copy={{ zoomOut: t('admin.zine_zoom_out'), resetZoom: t('admin.preview_fit'), zoomIn: t('admin.zine_zoom_in'), close: t('common.cancel'), previous: t('story.detail_previous_photo'), next: t('story.detail_next_photo'), loading: t('common.loading'), delete: isPhotoInserted(previewPhoto) ? t('story.material_in_use') : t('common.delete') }}
          onClose={() => setPreviewPhotoId(null)}
          onPrevious={() => goPreview(-1)}
          onNext={() => goPreview(1)}
          hasPrevious={previewIndex > 0}
          hasNext={previewIndex >= 0 && previewIndex < visiblePhotos.length - 1}
          onDelete={deletePreviewPhoto}
          deleteDisabled={disabled || isPhotoInserted(previewPhoto)}
        />
      ) : null}
    </>
  )
}

export const StoryPhotoPanel = React.memo(StoryPhotoPanelImpl)
