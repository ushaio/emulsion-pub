import { useMemo, useState } from 'react'
import { ArchiveRestore, Loader2 } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { FolderTreeSelect } from '@/features/library/local/workbench/FolderTreeSelect'
import type { FolderItem, FolderTrashEntry } from '@/features/library/local/types'
import type { LocalLibraryCopy } from '@/features/library/local/copy'

interface Props {
  entry: FolderTrashEntry
  folders: FolderItem[]
  copy: LocalLibraryCopy
  busy: boolean
  onClose: () => void
  onConfirm: (destinationParent: string, topLevelName: string) => void
}

export function RestoreFolderDialog({ entry, folders, copy, busy, onClose, onConfirm }: Props) {
  const originalParent = useMemo(() => {
    const index = entry.originalPath.lastIndexOf('/')
    return index < 0 ? '' : entry.originalPath.slice(0, index)
  }, [entry.originalPath])
  const originalParentExists = originalParent === '' || folders.some((folder) => folder.relativePath === originalParent)
  const [destinationParent, setDestinationParent] = useState(originalParentExists ? originalParent : '')
  const [topLevelName, setTopLevelName] = useState(entry.name)
  const valid = topLevelName.trim().length > 0

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !busy) onClose() }}>
      <DialogContent className="z-[140] sm:max-w-md">
        <DialogHeader>
          <div className="flex items-start gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary"><ArchiveRestore size={17} /></span>
            <div className="min-w-0 flex-1">
              <DialogTitle className="text-sm font-semibold">{copy.restoreFolderBatch}</DialogTitle>
              <DialogDescription className="mt-1 break-all text-[10px]">{entry.originalPath}</DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label className="text-xs font-normal text-muted-foreground">{copy.restoreDestination}</Label>
            <FolderTreeSelect
              value={destinationParent}
              folders={folders}
              placeholder={copy.root}
              searchPlaceholder={copy.folderSearchPlaceholder}
              searchEmpty={copy.folderSearchEmpty}
              disabled={busy}
              ariaLabel={copy.restoreDestination}
              onChange={(value) => setDestinationParent(value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="local-library-restore-folder-name" className="text-xs font-normal text-muted-foreground">{copy.folderName}</Label>
            <Input id="local-library-restore-folder-name" value={topLevelName} onChange={(event) => setTopLevelName(event.target.value)} className="text-xs" />
          </div>
          {!originalParentExists && <p className="rounded-md border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[10px] leading-4 text-amber-700 dark:text-amber-300">{copy.originalParentMissing}</p>}
          <p className="text-[10px] text-muted-foreground">{copy.restoreConflictHint}</p>
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" disabled={busy} onClick={onClose}>{copy.cancelAction}</Button>
          <Button size="sm" className="min-w-24" disabled={busy || !valid} onClick={() => onConfirm(destinationParent, topLevelName.trim())}>
            {busy && <Loader2 className="animate-spin" />}{copy.restoreFolderBatch}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
