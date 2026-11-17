import { AlertTriangle, Trash2 } from 'lucide-react'
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogMedia, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import type { LocalAsset } from '@/features/library/local/types'
import type { LocalLibraryCopy } from '@/features/library/local/copy'

export function RemoveMissingAssetDialog({ asset, copy, busy, onClose, onConfirm }: {
  asset: LocalAsset
  copy: LocalLibraryCopy
  busy: boolean
  onClose: () => void
  onConfirm: () => void
}) {
  return (
    <AlertDialog open onOpenChange={(next) => { if (!next && !busy) onClose() }}>
      <AlertDialogContent className="z-[80]">
        <AlertDialogHeader>
          <AlertDialogMedia className="bg-secondary text-destructive"><AlertTriangle /></AlertDialogMedia>
          <AlertDialogTitle className="text-base font-medium">{copy.removeMissingTitle}</AlertDialogTitle>
          <AlertDialogDescription className="text-xs leading-5">
            {copy.removeMissingBody}
            <span className="mt-2 block truncate text-foreground">{asset.fileName}</span>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>{copy.cancelAction}</Button>
          <Button variant="destructive" size="sm" onClick={onConfirm} disabled={busy}>
            <Trash2 />
            {copy.removeMissingRecord}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
