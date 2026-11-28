'use client'

import { ScrollArea } from '@/components/ui/scroll-area'
import { useMemo, useState } from 'react'
import { Image as ImageIcon, ImagePlus, Plus, Trash2, Upload } from 'lucide-react'
import type { PhotoDto } from '@/lib/api/types'
import { resolveAssetUrl } from '@/lib/api/core'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { getStoryImageMatchCandidates, getStoryMarkdownImageUrls, getStoryReferencedPhotoIds } from '@/lib/content/story-rich-content'
import { getMilkdownPhotoIds } from '@mo-gallery/milkdown/media'
import { PhotoPreviewFrame } from '@/components/admin/PhotoPreviewFrame'

/**
 * 博客照片素材面板：素材只关联到当前博客草稿，不会删除图库原图；正文引用状态由
 * Milkdown/HTML 正文实时推导，避免博客面板和叙事面板对「已使用」采用不同口径。
 */
export const BLOG_PHOTO_PANEL_COLLAPSED_KEY = 'mo-gallery:journal:blog-photo-panel-collapsed'

interface BlogPhotoPanelProps {
  photos: PhotoDto[]
  editorContent: string
  cdnDomain?: string
  onAddPhotos: () => void
  onInsertPhoto: (photo: PhotoDto) => void
  onRemovePhoto: (photoId: string) => void
  disabled?: boolean
  notify: (message: string, type?: 'success' | 'error' | 'info') => void
  t: (key: string) => string
}

export function BlogPhotoPanel({
  photos,
  editorContent,
  cdnDomain,
  onAddPhotos,
  onInsertPhoto,
  onRemovePhoto,
  disabled,
  notify,
  t,
}: BlogPhotoPanelProps) {
  const [filterTab, setFilterTab] = useState<'all' | 'used' | 'unused'>('all')
  const [previewPhotoId, setPreviewPhotoId] = useState<string | null>(null)
  const { photoIds, imageUrls } = useMemo(() => ({
    photoIds: new Set([...getMilkdownPhotoIds(editorContent), ...getStoryReferencedPhotoIds(editorContent)]),
    imageUrls: getStoryMarkdownImageUrls(editorContent),
  }), [editorContent])
  const photosById = useMemo(() => new Map(photos.map((photo) => [photo.id, photo])), [photos])
  const isPhotoUsed = (photo: PhotoDto) => {
    if (photoIds.has(photo.id)) return true
    const candidates = getStoryImageMatchCandidates({ url: photo.url, thumbnailUrl: photo.thumbnailUrl, cdnDomain })
    return [...candidates].some((candidate) => imageUrls.has(candidate))
  }
  const filteredPhotos = photos.filter((photo) => {
    if (filterTab === 'all') return true
    return isPhotoUsed(photo) === (filterTab === 'used')
  })
  const previewIndex = previewPhotoId ? filteredPhotos.findIndex((photo) => photo.id === previewPhotoId) : -1
  const previewPhoto = previewIndex >= 0 ? filteredPhotos[previewIndex] : null
  const removePreviewPhoto = () => {
    if (!previewPhoto) return
    if (isPhotoUsed(previewPhoto)) {
      notify(t('story.material_in_use'), 'info')
      return
    }
    const nextPhoto = filteredPhotos[previewIndex + 1] ?? filteredPhotos[previewIndex - 1] ?? null
    setPreviewPhotoId(nextPhoto?.id ?? null)
    onRemovePhoto(previewPhoto.id)
  }

  return (
    <>
      <fieldset disabled={disabled} className="flex h-full min-h-0 w-full flex-col overflow-hidden border border-border bg-card">
        <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-card px-3 py-1">
          <div className="flex min-w-0 items-center gap-2">
            <ImageIcon className="h-4 w-4 shrink-0 text-primary" />
            <span className="truncate text-xs font-bold uppercase tracking-[0.24em] text-foreground">
              {t('story.material_library')}
            </span>
          </div>
          <Button type="button" variant="ghost" size="none" onClick={onAddPhotos} className="flex h-7 shrink-0 items-center gap-1 px-2 text-xs text-primary hover:bg-primary/10">
            <Plus className="h-3.5 w-3.5" />
            <span>{t('admin.add_photos')}</span>
          </Button>
        </div>
        <div className="flex shrink-0 gap-0.5 border-b border-border/50 bg-card px-4 py-1.5">
          {([
            ['all', t('story.material_all')],
            ['used', t('story.material_used')],
            ['unused', t('story.material_unused')],
          ] as const).map(([key, label]) => (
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
        <ScrollArea className="flex-1" contentClassName="p-4">
          {filteredPhotos.length > 0 ? (
            <div className="grid grid-cols-3 gap-2">
              {filteredPhotos.map((photo, index) => {
                const used = isPhotoUsed(photo)
                return (
                  <div key={photo.id} className="relative">
                    <button
                      type="button"
                      onClick={() => setPreviewPhotoId(photo.id)}
                      className="group relative aspect-[4/5] w-full cursor-pointer overflow-hidden rounded-md bg-muted text-left"
                      title={t('admin.preview')}
                    >
                      <img src={resolveAssetUrl(photo.thumbnailUrl || photo.url, cdnDomain)} alt={photo.title || ''} loading="lazy" className="h-full w-full object-cover" />
                      {used ? <span aria-hidden className="pointer-events-none absolute inset-0 bg-black/40" /> : null}
                      <span className="absolute bottom-1.5 right-1.5 rounded bg-black/60 px-1.5 py-0.5 font-mono text-nano text-white">{index + 1}</span>
                      <span className="absolute inset-0 flex items-center justify-center bg-primary/20 opacity-0 transition-opacity group-hover:opacity-100">
                        <ImagePlus className="h-5 w-5 text-white" />
                      </span>
                    </button>
                    <div className="absolute right-1 top-1 flex gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                      <Button type="button" variant="unstyled" size="none" onClick={() => onInsertPhoto(photo)} title={t('admin.insert_photo')} className="rounded bg-black/60 p-1 text-white hover:text-primary">
                        <ImagePlus className="h-3 w-3" />
                      </Button>
                      <Button type="button" variant="unstyled" size="none" disabled={used} onClick={() => used ? notify(t('story.material_in_use'), 'info') : onRemovePhoto(photo.id)} title={used ? t('story.material_in_use') : t('common.delete')} className="rounded bg-black/60 p-1 text-white hover:text-destructive disabled:cursor-not-allowed disabled:opacity-50">
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </div>
                    {used ? <span className="pointer-events-none absolute bottom-1.5 left-1.5 rounded bg-black/60 px-1.5 py-0.5 text-nano text-white">{t('story.material_used')}</span> : null}
                  </div>
                )
              })}
            </div>
          ) : photos.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center text-muted-foreground">
              <Upload className="mb-3 h-12 w-12 opacity-20" />
              <p className="mb-3 text-center text-xs">{t('admin.drag_images_here')}</p>
              <Button type="button" variant="link" size="none" onClick={onAddPhotos} className="text-xs text-primary">{t('admin.select_from_library')}</Button>
            </div>
          ) : (
            <div className="flex h-full items-center justify-center text-center text-xs text-muted-foreground">
              {filterTab === 'used' ? t('story.material_no_used') : t('story.material_no_unused')}
            </div>
          )}
        </ScrollArea>
      </fieldset>
      {previewPhoto ? (
        <PhotoPreviewFrame
          title={previewPhoto.title || t('admin.untitled_photo')}
          subtitle={[previewPhoto.tags || '', previewPhoto.photoType === 'film' ? t('admin.upload_type_film') : t('admin.upload_type_digital'), previewPhoto.takenAt ? new Date(previewPhoto.takenAt).toLocaleDateString('zh-CN') : ''].filter(Boolean).join(' · ') || previewPhoto.id}
          originalSrc={previewPhoto.url ? resolveAssetUrl(previewPhoto.url, cdnDomain) : undefined}
          previewSrc={resolveAssetUrl(previewPhoto.thumbnailUrl || previewPhoto.url, cdnDomain)}
          alt={previewPhoto.title || ''}
          progressive
          copy={{ zoomOut: t('admin.zine_zoom_out'), resetZoom: t('admin.preview_fit'), zoomIn: t('admin.zine_zoom_in'), close: t('common.cancel'), previous: t('story.detail_previous_photo'), next: t('story.detail_next_photo'), loading: t('common.loading'), delete: isPhotoUsed(previewPhoto) ? t('story.material_in_use') : t('common.delete') }}
          onClose={() => setPreviewPhotoId(null)}
          onPrevious={() => setPreviewPhotoId(filteredPhotos[previewIndex - 1]?.id ?? null)}
          onNext={() => setPreviewPhotoId(filteredPhotos[previewIndex + 1]?.id ?? null)}
          hasPrevious={previewIndex > 0}
          hasNext={previewIndex >= 0 && previewIndex < filteredPhotos.length - 1}
          onDelete={removePreviewPhoto}
          deleteDisabled={disabled || isPhotoUsed(previewPhoto)}
        />
      ) : null}
    </>
  )
}
