'use client'

/**
 * 叙事预览弹窗：只读复刻发布页（web src/app/story/[id]/page.tsx）的浏览效果。
 * 深色头图（标签胶囊 + 标题 + 摘要 + 元信息）+ 正文 + 画廊，点击照片进入预览灯箱。
 * 地图与评论区为发布页的站点级能力，预览中不渲染。
 *
 * 外壳是 Nova 的 Dialog（Radix）：整页预览由 DialogContent 撑满视口承担，
 * portal / Escape 关闭 / 焦点陷阱 / 滚动锁定交给 Radix，原先手写的
 * `fixed inset-0` 全屏层已删除。内部保留的 motion 动画只是发布页同款的入场动效
 * 与照片灯箱的淡入，不再是弹窗脚手架。照片灯箱是本组件内部的全屏看图层
 * （由调用方的 previewPhotoIndex 控制），不属于弹窗外壳，故保持原样。
 */
import { useCallback, useMemo, useState } from 'react'
import { getEditorContent, hasEditorContent } from '@mo-gallery/api-client'
import { motion } from 'motion/react'
import {
  X,
  Calendar,
  Clock,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  EyeOff,
  Image as ImageIcon,
} from 'lucide-react'
import { resolveAssetUrl } from '@/lib/api/core'
import type { StoryDto, PhotoDto } from '@/lib/api/types'
import { pendingDisplayName, type PendingImage } from '@/lib/editor/pending-import'
import { StoryRichContent } from '@/components/StoryRichContent'
import { getMilkdownText } from '@mo-gallery/milkdown/media'
import { getStoryCoverImageStyle, getStoryCoverPhoto } from '@/lib/content/story-cover'
import { prepareStoryContentForPreview, stripStoryContentToPlainText } from '@/lib/content/story-rich-content'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'

interface StoryPreviewModalProps {
  story: StoryDto
  cdnDomain?: string
  /**
   * 待上传素材（带本地预览图的）。与素材库面板同一顺序，追加在已上传照片之后——
   * 保存后它们就是 `story.photos` 的尾部，所以预览里按同一顺序展示才与发布结果一致。
   */
  pendingPhotos?: PendingImage[]
  /** 待上传项被设为封面时的待传项 id（封面还没上传，预览头图改用它现取本地预览图） */
  pendingCoverId?: string | null
  previewPhotoIndex: number | null
  onClose: () => void
  onPhotoClick: (index: number) => void
  onPhotoClose: () => void
  onPrevPhoto: () => void
  onNextPhoto: () => void
  t: (key: string) => string
}

/** 预览画廊的一项：已上传照片与待上传素材统一成同一形状，索引口径因此只有一份 */
interface PreviewGalleryItem {
  id: string
  title: string
  thumbnailUrl: string
  fullUrl: string
}

/** 稳定空数组：避免调用方不传 pendingPhotos 时每次渲染都新建引用，打散下游 memo */
const EMPTY_PENDING_PHOTOS: PendingImage[] = []

export function StoryPreviewModal({
  story,
  cdnDomain,
  pendingPhotos,
  pendingCoverId,
  previewPhotoIndex,
  onClose,
  onPhotoClick,
  onPhotoClose,
  onPrevPhoto,
  onNextPhoto,
  t,
}: StoryPreviewModalProps) {
  const [activePhotoIndex, setActivePhotoIndex] = useState(0)
  // 故事切换时在渲染期重置当前照片（React 官方推荐的派生状态重置模式）
  const [prevStoryId, setPrevStoryId] = useState<string | undefined>(story.id)
  if (prevStoryId !== story.id) {
    setPrevStoryId(story.id)
    setActivePhotoIndex(0)
  }

  const getPhotoUrl = (photo: PhotoDto, thumbnail = false): string => {
    const url = thumbnail ? (photo.thumbnailUrl || photo.url) : photo.url
    return resolveAssetUrl(url, cdnDomain)
  }

  // 待传项 id → 本地预览图：正文占位卡按 uploadId 现取（与编辑器同一张表）
  const pendingItems = pendingPhotos ?? EMPTY_PENDING_PHOTOS
  const uploadPreviewMap = useMemo(() => {
    const previews = new Map<string, string>()
    for (const pending of pendingItems) {
      if (pending.previewUrl) previews.set(pending.id, pending.previewUrl)
    }
    return previews
  }, [pendingItems])
  const resolveUploadPreview = useCallback(
    (uploadId: string) => uploadPreviewMap.get(uploadId),
    [uploadPreviewMap],
  )

  const photos = story.photos || []
  /** 预览画廊：已上传照片 + 待上传素材（面板同序），两者索引口径统一成一份 */
  const galleryItems: PreviewGalleryItem[] = [
    ...photos.map((photo) => ({
      id: photo.id,
      title: photo.title,
      thumbnailUrl: getPhotoUrl(photo, true),
      fullUrl: getPhotoUrl(photo),
    })),
    ...pendingItems.map((pending) => ({
      id: pending.id,
      title: pendingDisplayName(pending),
      thumbnailUrl: pending.previewUrl,
      fullUrl: pending.previewUrl,
    })),
  ]

  const coverPhoto = getStoryCoverPhoto(story)
  // 待传项被设为封面时头图改用它：此时还没有可裁切的云端图，故不套 coverCrop
  const pendingCoverUrl = pendingCoverId ? uploadPreviewMap.get(pendingCoverId) : undefined
  const coverUrl = pendingCoverUrl ?? (coverPhoto ? getPhotoUrl(coverPhoto) : null)
  const hasMultiplePhotos = galleryItems.length > 1
  const activePhoto = galleryItems[activePhotoIndex] ?? galleryItems[0] ?? null
  const activePhotoThumbnailUrl = activePhoto?.thumbnailUrl ?? null
  const activePhotoFullUrl = activePhoto?.fullUrl ?? null
  const lightboxPhoto = previewPhotoIndex !== null ? galleryItems[previewPhotoIndex] ?? null : null
  const selectedContent = hasEditorContent(story, story.editorType) ? getEditorContent(story) : ''
  const plainText = story.editorType === 'milkdown'
    ? getMilkdownText(selectedContent)
    : stripStoryContentToPlainText(selectedContent)
  const previewText = plainText.slice(0, 200)
  const readingMinutes = Math.max(1, Math.ceil(plainText.length / 500))
  // 预览正文：回填已上传图片（data-photo-id → 照片记录），本地/未解析图片给灰色占位
  const previewContent = useMemo(
    () => story.editorType === 'tiptap'
      ? prepareStoryContentForPreview(selectedContent, story.photos || [], cdnDomain)
      : '',
    [story.editorType, selectedContent, story.photos, cdnDomain],
  )
  const storyDateLabel = new Date(story.createdAt).toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })

  const goToPreviousPhoto = () => {
    if (galleryItems.length <= 1) return
    setActivePhotoIndex((prev) => (prev > 0 ? prev - 1 : galleryItems.length - 1))
  }
  const goToNextPhoto = () => {
    if (galleryItems.length <= 1) return
    setActivePhotoIndex((prev) => (prev < galleryItems.length - 1 ? prev + 1 : 0))
  }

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
        aria-label={story.title || t('story.untitled')}
        className="z-[100] block h-screen w-screen sm:max-w-none overflow-y-auto rounded-none bg-background p-0 ring-0 border-0 shadow-none"
      >
      {/* Close Button */}
      <Button
        onClick={onClose}
        variant="ghost"
        size="none"
        className="fixed top-6 right-6 z-[110] p-3 bg-background/80 backdrop-blur-sm border border-border rounded-full text-muted-foreground hover:text-foreground"
      >
        <X className="w-5 h-5" />
      </Button>

      {/* Hero — 对齐发布页：深色头图 + 底部左对齐内容 */}
      <header className="relative isolate overflow-hidden bg-zinc-950 text-white">
        <div className="absolute inset-0">
          {coverUrl ? (
            <img
              src={coverUrl}
              alt={story.title}
              className="absolute inset-0 h-full w-full object-cover opacity-40"
              style={pendingCoverUrl ? undefined : getStoryCoverImageStyle(story)}
            />
          ) : (
            <div className="h-full w-full bg-gradient-to-br from-zinc-900 via-zinc-800 to-zinc-900" />
          )}
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_0%,rgba(0,0,0,0.7)_100%)]" />
          <div className="absolute inset-0 bg-gradient-to-t from-zinc-950 via-transparent to-transparent" />
        </div>

        <div className="relative z-20 mx-auto flex min-h-[80svh] max-w-7xl flex-col justify-end px-6 pb-16 sm:px-8 lg:px-12">
          <motion.div
            initial={{ opacity: 0, y: 40 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8, ease: 'easeOut' }}
            className="max-w-4xl"
          >
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, delay: 0.1 }}
              className="mb-6 flex flex-wrap items-center gap-3"
            >
              <span className="inline-flex items-center gap-2.5 rounded-full bg-white/10 px-5 py-2.5 text-[10px] font-semibold uppercase tracking-[0.3em] text-white/80 backdrop-blur-sm">
                <span className="size-1.5 rounded-full bg-rose-500" />
                {t('story.detail_tag')}
              </span>
              {/* 不可见叙事：与 web 发布页、官网站点页同款琥珀色标签，作者一眼能看出访客看不到它 */}
              {story.isPublished === false ? (
                <span className="inline-flex items-center gap-2 rounded-full border border-amber-300/40 bg-amber-300/15 px-5 py-2.5 text-[10px] font-semibold uppercase tracking-[0.3em] text-amber-100 backdrop-blur-sm">
                  <EyeOff className="size-3.5" />
                  {t('admin.draft')}
                </span>
              ) : null}
            </motion.div>

            <DialogTitle className="max-w-5xl font-serif text-4xl font-medium leading-[1.1] tracking-[-0.02em] text-white sm:text-5xl md:text-6xl lg:text-7xl">
              {story.title || t('story.untitled')}
            </DialogTitle>

            {previewText ? (
              <motion.p
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.6, delay: 0.3 }}
                className="mt-6 max-w-2xl text-lg leading-relaxed text-white/60 font-light line-clamp-3"
              >
                {previewText}
              </motion.p>
            ) : null}

            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, delay: 0.4 }}
              className="mt-10 flex flex-wrap items-center gap-8 text-[11px] font-medium uppercase tracking-[0.2em] text-white/50"
            >
              <div className="flex items-center gap-2">
                <Calendar className="size-3.5" />
                <time dateTime={story.createdAt}>{storyDateLabel}</time>
              </div>
              <div className="h-3 w-px bg-white/20" aria-hidden="true" />
              <div className="flex items-center gap-2">
                <Clock className="size-3.5" />
                <span>{readingMinutes} {t('story.detail_read_minutes')}</span>
              </div>
              <div className="h-3 w-px bg-white/20" aria-hidden="true" />
              <div className="flex items-center gap-2">
                <ImageIcon className="size-3.5" />
                <span>{galleryItems.length} {t('story.detail_photographs')}</span>
              </div>
            </motion.div>
          </motion.div>
        </div>

        {/* Scroll Indicator */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 1, duration: 0.5 }}
          className="absolute bottom-8 left-1/2 z-20 -translate-x-1/2"
        >
          <motion.div
            animate={{ y: [0, 8, 0] }}
            transition={{ duration: 2, repeat: Infinity, ease: 'easeInOut' }}
            className="flex flex-col items-center gap-2"
          >
            <span className="text-[9px] uppercase tracking-[0.3em] text-white/40">{t('story.detail_scroll')}</span>
            <div className="h-8 w-px bg-gradient-to-b from-white/40 to-transparent" />
          </motion.div>
        </motion.div>
      </header>

      {/* Body — 对齐发布页：正文 + 返回 + 画廊 */}
      <div className="mx-auto max-w-7xl px-6 py-16 sm:px-8 lg:px-12 lg:py-24">
        <main>
          <article className="mb-16">
            {/* 预览按「发布后的样子」渲染：待上传素材只借 uploadId 现取本地预览图顶位，
                不显示任何上传状态文案（showUploadStatus={false}） */}
            <StoryRichContent editorType={story.editorType} tiptapContent={previewContent} milkContent={story.editorType === 'milkdown' ? selectedContent : null} photos={story.photos} cdnDomain={cdnDomain} resolveUploadPreview={resolveUploadPreview} showUploadStatus={false} className="story-rich-content--article" />
          </article>

          {/* 返回入口：预览中点击关闭预览 */}
          <div className="mb-16 flex flex-col items-center gap-4">
            <Button
              type="button"
              variant="ghost"
              onClick={onClose}
              className="group h-auto cursor-pointer gap-3 rounded-none px-0 text-[11px] font-medium uppercase tracking-[0.15em] text-zinc-400 transition-colors hover:bg-transparent hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-300"
            >
              <ArrowLeft className="size-3 transition-transform group-hover:-translate-x-1" />
              {t('story.detail_back_to_all')}
              <span className="h-px w-8 bg-zinc-300 transition-all group-hover:w-12 dark:bg-zinc-600" />
            </Button>
          </div>

          {galleryItems.length > 0 ? (
            <section className="border-t border-zinc-200 pt-12 dark:border-zinc-800">
              <div className="mb-10 flex items-end justify-between">
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-[0.4em] text-zinc-400 dark:text-zinc-500">
                    {t('story.detail_visual_archive')}
                  </span>
                  <h2 className="mt-3 font-serif text-3xl font-medium tracking-tight text-zinc-900 dark:text-zinc-100 md:text-4xl">
                    {t('story.detail_gallery')}
                  </h2>
                  <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">
                    {galleryItems.length} {t('story.detail_collection_suffix')}
                  </p>
                </div>
                {hasMultiplePhotos ? (
                  <div className="hidden items-center gap-2 sm:flex">
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      onClick={goToPreviousPhoto}
                      className="size-10 cursor-pointer rounded-full border-zinc-200 bg-transparent text-zinc-400 transition-all hover:border-zinc-300 hover:bg-transparent hover:text-zinc-600 dark:border-zinc-700 dark:bg-transparent dark:text-zinc-500 dark:hover:border-zinc-600 dark:hover:bg-transparent dark:hover:text-zinc-400"
                      aria-label={t('story.detail_previous_photo')}
                    >
                      <ChevronLeft className="size-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      onClick={goToNextPhoto}
                      className="size-10 cursor-pointer rounded-full border-zinc-200 bg-transparent text-zinc-400 transition-all hover:border-zinc-300 hover:bg-transparent hover:text-zinc-600 dark:border-zinc-700 dark:bg-transparent dark:text-zinc-500 dark:hover:border-zinc-600 dark:hover:bg-transparent dark:hover:text-zinc-400"
                      aria-label={t('story.detail_next_photo')}
                    >
                      <ChevronRight className="size-4" />
                    </Button>
                  </div>
                ) : null}
              </div>

              {activePhoto ? (
                <div className="relative mb-8 aspect-[16/10] w-full overflow-hidden rounded-2xl bg-zinc-100 dark:bg-zinc-900">
                  <div
                    className="absolute inset-0 bg-cover bg-center opacity-30 blur-2xl scale-110"
                    style={activePhotoThumbnailUrl ? { backgroundImage: `url(${activePhotoThumbnailUrl})` } : undefined}
                  />

                  <div className="absolute inset-0 flex items-center justify-center p-6 sm:p-10">
                    <img
                      src={activePhotoFullUrl || ''}
                      alt={activePhoto.title}
                      className="relative z-10 max-h-full w-auto max-w-full cursor-zoom-in object-contain shadow-2xl"
                      onClick={() => onPhotoClick(activePhotoIndex)}
                    />

                    {hasMultiplePhotos ? (
                      <>
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={goToPreviousPhoto}
                          className="absolute left-4 top-1/2 z-20 size-12 -translate-y-1/2 cursor-pointer rounded-full bg-white/80 p-0 text-zinc-700 shadow-lg backdrop-blur-sm transition-all hover:bg-white hover:text-zinc-700 hover:shadow-xl dark:hover:bg-white sm:hidden"
                          aria-label={t('story.detail_previous_photo')}
                        >
                          <ChevronLeft className="size-5" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={goToNextPhoto}
                          className="absolute right-4 top-1/2 z-20 size-12 -translate-y-1/2 cursor-pointer rounded-full bg-white/80 p-0 text-zinc-700 shadow-lg backdrop-blur-sm transition-all hover:bg-white hover:text-zinc-700 hover:shadow-xl dark:hover:bg-white sm:hidden"
                          aria-label={t('story.detail_next_photo')}
                        >
                          <ChevronRight className="size-5" />
                        </Button>
                      </>
                    ) : null}
                  </div>

                  <div className="absolute inset-x-0 bottom-0 z-20 p-6 sm:p-8">
                    <div className="flex items-end justify-end gap-4">
                      <span className="shrink-0 rounded-full bg-white/10 px-3 py-1.5 text-xs font-medium text-white/80 backdrop-blur-sm">
                        {activePhotoIndex + 1} / {galleryItems.length}
                      </span>
                    </div>
                  </div>
                </div>
              ) : null}

              <div className="grid grid-cols-4 gap-3 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-7">
                {galleryItems.map((item, index) => {
                  const isActive = index === activePhotoIndex
                  return (
                    <Button
                      key={item.id}
                      type="button"
                      variant="ghost"
                      onClick={() => setActivePhotoIndex(index)}
                      onDoubleClick={() => onPhotoClick(index)}
                      className={`group relative aspect-square h-auto w-full cursor-pointer overflow-hidden rounded-xl border-2 p-0 transition-all duration-300 hover:bg-transparent ${
                        isActive
                          ? 'border-zinc-900 ring-4 ring-zinc-900/20 dark:border-zinc-100 dark:ring-zinc-100/20'
                          : 'border-transparent opacity-60 hover:opacity-100'
                      }`}
                      aria-label={`${t('story.detail_view_photo_prefix')} ${item.title}`}
                    >
                      <img
                        src={item.thumbnailUrl}
                        alt={item.title}
                        className="h-full w-full object-cover transition duration-500 group-hover:scale-110"
                      />
                      {isActive ? (
                        <div className="absolute inset-0 bg-zinc-900/10 dark:bg-zinc-100/10" />
                      ) : null}
                    </Button>
                  )
                })}
              </div>
            </section>
          ) : null}
        </main>
      </div>

      {/* Photo Lightbox — 预览专用灯箱。底用实色黑而不是 bg-black/98：淡入结束后的
          稳定态不该继续让整窗和 Acrylic 桌面合成（同 PhotoPreviewFrame 的注释），
          淡入过程本身由下面的 opacity 动画负责。 */}
      {lightboxPhoto && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-[120] bg-black flex items-center justify-center"
          onClick={onPhotoClose}
        >
          <Button
            onClick={onPhotoClose}
            variant="ghost"
            size="none"
            className="absolute top-12 right-12 p-2 text-white/30 hover:text-white z-10"
          >
            <X className="w-8 h-8" />
          </Button>

          {galleryItems.length > 1 && (
            <>
              <Button
                onClick={(e) => { e.stopPropagation(); onPrevPhoto() }}
                variant="ghost"
                size="none"
                className="absolute left-8 top-1/2 -translate-y-1/2 p-4 text-white/20 hover:text-white z-10"
              >
                <ChevronLeft className="w-12 h-12" />
              </Button>
              <Button
                onClick={(e) => { e.stopPropagation(); onNextPhoto() }}
                variant="ghost"
                size="none"
                className="absolute right-8 top-1/2 -translate-y-1/2 p-4 text-white/20 hover:text-white z-10"
              >
                <ChevronRight className="w-12 h-12" />
              </Button>
            </>
          )}

          <div className="w-full h-full flex items-center justify-center p-6 md:p-24" onClick={(e) => e.stopPropagation()}>
            <motion.img
              key={previewPhotoIndex}
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              src={lightboxPhoto.fullUrl}
              alt={lightboxPhoto.title}
              className="max-w-full max-h-full object-contain"
            />
          </div>

          <div className="absolute bottom-12 left-12 flex flex-col gap-2">
            <div className="text-white font-serif text-2xl tracking-tight">
              {lightboxPhoto.title || t('admin.untitled_record')}
            </div>
            <div className="flex items-center gap-3 text-white/40 font-mono text-[10px] uppercase tracking-widest">
              <span>{(previewPhotoIndex ?? 0) + 1} / {galleryItems.length}</span>
            </div>
          </div>
        </motion.div>
      )}
      </DialogContent>
    </Dialog>
  )
}
