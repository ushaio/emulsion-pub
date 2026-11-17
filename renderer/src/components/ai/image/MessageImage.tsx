import { useState } from 'react'
import { toast } from 'sonner'
import {SaveMessageImageToAlbum} from '@/../bindings/mo-gallery-desktop/app'
import { localLibraryApi } from '@/features/library/local/api'
import type { RecentLibrary } from '@/features/library/local/types'
import { copyMessageImageToClipboard, downloadMessageImageToLocal, formatAiLibraryError } from '@/lib/ai-assistant/chat/images'
import type { MessageImageRef } from '@/lib/ai-assistant/chat/types'
import { ImageContextMenu, useImageContextMenu } from './ImageContextMenu'
import { LocalLibrarySaveDialog } from './LibrarySaveDialog'

export function MessageImage({
  messageId,
  image,
  onOpenImage,
  t,
}: {
  messageId: string
  image: MessageImageRef
  onOpenImage?: () => void
  t: (key: string) => string
}) {
  const [libraryDialogOpen, setLibraryDialogOpen] = useState(false)
  const saveState = useImageContextMenu(
    Boolean(image.photoId),
    async () => {
      try {
        await SaveMessageImageToAlbum(messageId, image.url)
        toast.success(t('admin.ai_saved_to_album'))
      } catch (error) {
        toast.error(error instanceof Error ? error.message : t('admin.ai_save_to_album_failed'))
        throw error
      }
    },
    () => downloadMessageImageToLocal(image.url, t),
    () => copyMessageImageToClipboard(image.url, t),
  )
  const selectLibrary = async (library: RecentLibrary) => {
    try {
      await localLibraryApi.open(library.path)
      setLibraryDialogOpen(true)
    } catch (cause) {
      toast.error(formatAiLibraryError(cause))
    }
  }

  return (
    <div className="relative max-w-[200px] rounded-md overflow-hidden border" style={{ borderColor: 'var(--border)' }}>
      {/* 右键菜单以图片本身为触发元素（Radix 的 Trigger asChild），定位与收起由 ui/ContextMenu 负责。 */}
      <ImageContextMenu
        saving={saveState.saving}
        downloading={saveState.downloading}
        copying={saveState.copying}
        saved={saveState.saved}
        onSave={saveState.handleSave}
        onDownload={saveState.handleDownload}
        onCopy={saveState.handleCopy}
        onSelectLibrary={selectLibrary}
        t={t}
      >
        <img
          src={image.url}
          alt=""
          className={`max-h-[200px] object-contain ${onOpenImage ? 'cursor-zoom-in' : ''}`}
          loading="lazy"
          onClick={onOpenImage}
        />
      </ImageContextMenu>
      {libraryDialogOpen && <LocalLibrarySaveDialog imageUrl={image.url} t={t} onClose={() => setLibraryDialogOpen(false)} onSaved={() => setLibraryDialogOpen(false)} />}
    </div>
  )
}
