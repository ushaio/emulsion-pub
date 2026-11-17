import { useEffect, useRef, useState } from 'react'
import { FilePenLine, FolderInput, Loader2 } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { FolderTreeSelect } from '@/features/library/local/workbench/FolderTreeSelect'
import type { LocalLibraryCopy } from '@/features/library/local/copy'
import type { FolderItem, LocalAsset } from '@/features/library/local/types'

interface Props {
  mode: 'rename' | 'move'
  asset?: LocalAsset
  selectedCount: number
  folders: FolderItem[]
  copy: LocalLibraryCopy
  busy: boolean
  onClose: () => void
  onRename: (fileName: string) => void
  onMove: (destinationFolder: string) => void
}

export function AssetFileOperationDialog({ mode, asset, selectedCount, folders, copy, busy, onClose, onRename, onMove }: Props) {
  const [fileName, setFileName] = useState(asset?.fileName ?? '')
  const [destinationFolder, setDestinationFolder] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  // Dialog 的初始焦点默认在关闭按钮上；重命名场景仍应直接停在文件名输入框并全选原名。
  useEffect(() => {
    if (mode === 'rename') {
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }, [mode])

  const submit = () => {
    if (busy) return
    if (mode === 'rename') {
      const normalized = fileName.trim()
      if (normalized) onRename(normalized)
    } else {
      onMove(destinationFolder)
    }
  }

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !busy) onClose() }}>
      <DialogContent className="z-[130]">
        <DialogHeader>
          <div className="flex items-start gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary">{mode === 'rename' ? <FilePenLine size={17} /> : <FolderInput size={17} />}</span>
            <div className="min-w-0 flex-1">
              <DialogTitle className="text-sm font-semibold">{mode === 'rename' ? copy.renameAssetTitle : copy.moveAssetsTitle}</DialogTitle>
              <DialogDescription className="mt-1 truncate text-[11px]">{mode === 'rename' ? asset?.relativePath : `${selectedCount} ${copy.selectedItems}`}</DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); submit() }}>
          {mode === 'rename' ? (
            <div className="space-y-2">
              <Label className="text-[11px] font-medium" htmlFor="local-library-asset-file-name">{copy.assetFileName}</Label>
              <Input ref={inputRef} id="local-library-asset-file-name" value={fileName} onChange={(event) => setFileName(event.target.value)} disabled={busy} className="text-xs" />
            </div>
          ) : (
            <div className="space-y-2">
              <Label className="text-[11px] font-medium">{copy.destinationFolder}</Label>
              <FolderTreeSelect
                value={destinationFolder}
                folders={folders}
                placeholder={copy.root}
                searchPlaceholder={copy.folderSearchPlaceholder}
                searchEmpty={copy.folderSearchEmpty}
                disabled={busy}
                ariaLabel={copy.destinationFolder}
                onChange={(value) => setDestinationFolder(value)}
              />
            </div>
          )}
          <p className="text-[10px] leading-4 text-muted-foreground">{copy.assetMoveHint}</p>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>{copy.cancelAction}</Button>
            <Button type="submit" size="sm" className="min-w-20" disabled={busy || (mode === 'rename' && !fileName.trim())}>
              {busy && <Loader2 className="animate-spin" />}{copy.moveAction}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
