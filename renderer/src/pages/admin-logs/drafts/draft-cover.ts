import type { PhotoDto } from '@/lib/api'
import { resolveAssetUrl } from '@/lib/api/core'
import { getStoryCoverImageStyle } from '@/lib/content/story-cover'
import type { StoryEditorDraftData } from '@/lib/db/client-db'

export function getDraftStoryCover(draft: StoryEditorDraftData, localCovers: Record<string, string>, photos: PhotoDto[], cdnDomain?: string) {
  const coverPhoto = photos.find(photo => photo.id === draft.coverPhotoId)
  const firstPhoto = photos.find(photo => photo.id === draft.photoIds[0])
  const coverUrl = draft.pendingCoverId
    ? localCovers[draft.id]
    : draft.coverPhotoId
      ? coverPhoto && resolveAssetUrl(coverPhoto.thumbnailUrl || coverPhoto.url, cdnDomain)
      : localCovers[draft.id] || (firstPhoto && resolveAssetUrl(firstPhoto.thumbnailUrl || firstPhoto.url, cdnDomain))
  return { coverUrl, coverStyle: getStoryCoverImageStyle({ coverCrop: draft.coverCrop ?? null }) }
}
