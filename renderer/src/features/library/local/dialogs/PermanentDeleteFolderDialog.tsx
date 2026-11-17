import { AlertTriangle, Loader2, Trash2 } from 'lucide-react'
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogMedia, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import type { FolderTrashEntry } from '@/features/library/local/types'
import type { LocalLibraryCopy } from '@/features/library/local/copy'

export function PermanentDeleteFolderDialog({ entry, copy, busy, onClose, onConfirm }: {
  entry: FolderTrashEntry
  copy: LocalLibraryCopy
  busy: boolean
  onClose: () => void
  onConfirm: () => void
}) {
  return (
    <AlertDialog open onOpenChange={(next) => { if (!next && !busy) onClose() }}>
      <AlertDialogContent className="z-[140]">
        <AlertDialogHeader>
          <AlertDialogMedia className="bg-destructive/10 text-destructive"><AlertTriangle /></AlertDialogMedia>
          <AlertDialogTitle className="text-sm font-semibold">{copy.deleteFolderBatchConfirmTitle}</AlertDialogTitle>
          <AlertDialogDescription className="text-xs leading-5">
            {copy.deleteFolderBatchConfirmBody}
            <span className="mt-2 block break-all text-[10px] text-foreground">{entry.originalPath}</span>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>{copy.cancelAction}</Button>
          <Button variant="destructive" size="sm" className="min-w-24" onClick={onConfirm} disabled={busy}>
            {busy ? <Loader2 className="animate-spin" /> : <Trash2 />}
            {copy.confirmPermanent}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
