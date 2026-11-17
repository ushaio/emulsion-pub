import { AlertTriangle, ArchiveRestore, FileQuestion, Trash2 } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import type { AssetAvailability } from '@/features/library/local/types'
import type { LocalLibraryCopy } from '@/features/library/local/copy'

interface Props {
  open: boolean
  availability: AssetAvailability
  selectedCount: number
  uploadedCount: number
  folderBatchCount: number
  busy: boolean
  copy: LocalLibraryCopy
  onClose: () => void
  onConfirm: () => void
}

export function DeleteAssetsDialog({
  open,
  availability,
  selectedCount,
  uploadedCount,
  folderBatchCount,
  busy,
  copy,
  onClose,
  onConfirm,
}: Props) {
  if (!open) return null

  const isTrashed = availability === 'trashed'
  const isMissing = availability === 'missing'
  const title = isTrashed ? copy.batchPermanentDeleteTitle : isMissing ? copy.batchRemoveMissingTitle : copy.batchTrashTitle
  const body = isTrashed ? copy.batchPermanentDeleteBody : isMissing ? copy.batchRemoveMissingBody : copy.batchTrashBody
  const confirmLabel = isTrashed ? copy.confirmPermanent : isMissing ? copy.removeMissingRecord : copy.moveToTrash
  const Icon = isMissing ? FileQuestion : isTrashed ? Trash2 : ArchiveRestore

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !busy) onClose() }}>
      <DialogContent className="z-[80] sm:max-w-lg">
        <DialogHeader>
          <div className="flex gap-4">
            <span className={`flex size-10 shrink-0 items-center justify-center rounded-full bg-secondary ${isMissing ? 'text-foreground' : 'text-destructive'}`}><Icon size={19} /></span>
            <div className="min-w-0 flex-1">
              <DialogTitle className="text-base font-medium">{title}</DialogTitle>
              <DialogDescription className="mt-2 text-xs leading-5">{body.replace('{count}', selectedCount.toLocaleString())}</DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {availability === 'active' && uploadedCount > 0 && (
          <div className="flex gap-2 rounded-lg border border-sky-500/35 bg-sky-500/5 p-3 text-[10px] leading-4 text-muted-foreground">
            <AlertTriangle size={14} className="mt-0.5 shrink-0 text-sky-600" />
            <span>{copy.batchTrashUploadedHint.replace('{count}', uploadedCount.toLocaleString())}</span>
          </div>
        )}
        {isTrashed && folderBatchCount > 0 && (
          <div className="flex gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 p-3 text-[10px] leading-4 text-amber-700 dark:text-amber-300">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <span>{copy.batchFolderTrashHint.replace('{count}', folderBatchCount.toLocaleString())}</span>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" size="sm" disabled={busy} onClick={onClose}>{copy.cancelAction}</Button>
          <Button variant={isMissing ? 'default' : 'destructive'} size="sm" disabled={busy} onClick={onConfirm}>
            {busy ? <span className="size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" /> : <Icon />}
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
