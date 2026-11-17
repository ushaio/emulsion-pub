import { FolderHeart, Loader2 } from 'lucide-react'
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogMedia, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import type { LocalLibraryCopy } from '@/features/library/local/copy'

interface Props {
  assetCount: number
  collectionName: string
  copy: LocalLibraryCopy
  busy: boolean
  onConfirm: () => void
  onClose: () => void
}

export function AddToCollectionConfirmDialog({ assetCount, collectionName, copy, busy, onConfirm, onClose }: Props) {
  const body = copy.addToCollectionBody
    .replace('{count}', String(assetCount))
    .replace('{name}', collectionName)
  return (
    <AlertDialog open onOpenChange={(next) => { if (!next && !busy) onClose() }}>
      <AlertDialogContent className="z-[130]">
        <AlertDialogHeader>
          <AlertDialogMedia className="bg-secondary"><FolderHeart /></AlertDialogMedia>
          <AlertDialogTitle className="text-sm font-semibold">{copy.addToCollectionTitle}</AlertDialogTitle>
          <AlertDialogDescription className="text-xs leading-5">{body}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="flex-wrap justify-end">
          <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>{copy.cancelAction}</Button>
          <Button size="sm" className="min-w-16" onClick={onConfirm} disabled={busy}>
            {busy && <Loader2 className="animate-spin" />}
            {copy.confirmAdd}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
