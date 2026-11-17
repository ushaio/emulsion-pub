import { PhotoPreviewFrame } from './PhotoPreviewFrame'
import { photoAssetSrc } from '@/lib/photo/asset-src'
import type { Photo } from '@/types/index'

interface Props {
  photo: Photo
  t: (key: string) => string
  onClose: () => void
  onPrevious?: () => void
  onNext?: () => void
  hasPrevious?: boolean
  hasNext?: boolean
  /** MO云 云端资源库：打开 AI 改图面板；不传时不显示入口（本地库走自己的预览封装）。 */
  onRepaint?: () => void
  /** 有弹层叠在本预览之上时置 false，本层不再消费 Esc 与方向键。 */
  keysEnabled?: boolean
}

export function PhotoPreviewOverlay({ photo, t, onClose, onPrevious, onNext, hasPrevious = false, hasNext = false, onRepaint, keysEnabled = true }: Props) {
  return <PhotoPreviewFrame
    title={photo.title || t('admin.untitled_photo')}
    subtitle={[photo.tags || '', photo.photoType === 'film' ? t('admin.upload_type_film') : t('admin.upload_type_digital'), photo.takenAt ? new Date(photo.takenAt).toLocaleDateString('zh-CN') : ''].filter(Boolean).join(' · ') || photo.id}
    originalSrc={photoAssetSrc({ ...photo, thumbnailUrl: null, thumbPath: undefined })}
    previewSrc={photoAssetSrc(photo)}
    alt={photo.title || ''}
    progressive
    copy={{ zoomOut: t('admin.zine_zoom_out'), resetZoom: t('admin.preview_fit'), zoomIn: t('admin.zine_zoom_in'), close: t('common.cancel'), previous: t('story.detail_previous_photo'), next: t('story.detail_next_photo'), loading: t('common.loading'), repaint: t('admin.repaint') }}
    onClose={onClose}
    onRepaint={onRepaint}
    keysEnabled={keysEnabled}
    onPrevious={onPrevious}
    onNext={onNext}
    hasPrevious={hasPrevious}
    hasNext={hasNext}
  />
}
