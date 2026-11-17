import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { FolderTreeSelect } from '@/features/library/local/workbench/FolderTreeSelect'
import { localLibraryApi } from '@/features/library/local/api'
import type { FolderItem } from '@/features/library/local/types'
import { getErrorMessage } from '@/lib/session/auth-errors'
import { subscribePlatformCapture, usePlatformCapture } from '@/store/platform-capture'
import { usePreferences } from '@/store/preferences'

/** Mounted once outside cached routes so hidden pages cannot lose selections. */
export function PlatformCaptureController() {
  const language = usePreferences((state) => state.language)
  const en = language === 'en'
  const pending = usePlatformCapture((state) => state.pending)
  const start = usePlatformCapture((state) => state.start)
  const dismiss = usePlatformCapture((state) => state.dismiss)
  const selection = pending[0]
  const [folders, setFolders] = useState<FolderItem[]>([])
  const [folder, setFolder] = useState('')
  const [loading, setLoading] = useState(false)

  useEffect(subscribePlatformCapture, [])
  useEffect(() => {
    if (!selection || selection.destination === 'library-folder') return
    void start(selection.targetId)
  }, [selection?.targetId, selection?.destination, start])
  useEffect(() => {
    if (selection?.destination !== 'library-folder') return
    let active = true
    setFolder('')
    setLoading(true)
    void localLibraryApi.listFolders().then((items) => { if (active) setFolders(items) })
      .catch((error) => { toast.error(getErrorMessage(error)); void dismiss(selection.targetId) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [selection?.targetId, selection?.destination, dismiss])

  const open = selection?.destination === 'library-folder'
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && selection) void dismiss(selection.targetId) }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{en ? 'Save to library folder' : '保存到资源库目录'}</DialogTitle>
          <DialogDescription>{selection?.libraryName} · {selection?.title || (en ? 'Web media' : '网页素材')}</DialogDescription>
        </DialogHeader>
        <FolderTreeSelect value={folder} onChange={setFolder} folders={folders} disabled={loading}
          placeholder={en ? 'Library root' : '资源库根目录'} searchPlaceholder={en ? 'Search folders' : '搜索文件夹'} searchEmpty={en ? 'No matching folders' : '没有匹配的文件夹'} emptyText={en ? 'No subfolders' : '资源库中没有子文件夹'} ariaLabel={en ? 'Capture destination' : '采集保存目录'} />
        <DialogFooter>
          <Button variant="outline" onClick={() => selection && void dismiss(selection.targetId)}>{en ? 'Cancel' : '取消'}</Button>
          <Button disabled={loading || !selection} onClick={() => selection && void start(selection.targetId, folder)}>{en ? 'Save media' : '保存素材'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
