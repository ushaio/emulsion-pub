import { useState } from 'react'
import type { ReactNode } from 'react'
import { AlertTriangle, ArchiveRestore, Loader2, Trash2 } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import type { FolderDeletionPreview } from '@/features/library/local/types'
import type { LocalLibraryCopy } from '@/features/library/local/copy'

function formatBytes(value: number) {
  if (value < 1024) return `${value} B`
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KB`
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MB`
  return `${(value / 1024 ** 3).toFixed(1)} GB`
}

interface Props {
  name: string
  copy: LocalLibraryCopy
  preview?: FolderDeletionPreview
  loading: boolean
  error?: string
  busy: boolean
  onClose: () => void
  onTrash: () => void
  onPermanent: () => void
}

export function DeleteFolderDialog({ name, copy, preview, loading, error, busy, onClose, onTrash, onPermanent }: Props) {
  const [confirmingPermanent, setConfirmingPermanent] = useState(false)
  const disabled = busy || loading || !preview

  // 两种删除方式各是一张整块可点的卡片，统一用 Button 承载（高亮/禁用/焦点环都交给 Nova）。
  const option = (icon: ReactNode, title: string, hint: string, danger: boolean, onClick: () => void) => (
    <Button type="button" variant="outline" disabled={disabled} onClick={onClick}
      className={`h-auto items-start justify-start gap-3 p-4 text-left whitespace-normal ${danger ? 'text-destructive' : ''}`}>
      <span className="mt-0.5 shrink-0">{icon}</span>
      <span>
        <span className="block text-xs font-medium">{title}</span>
        <span className="mt-1 block text-[10px] font-normal opacity-80">{hint}</span>
      </span>
    </Button>
  )

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !busy) onClose() }}>
      <DialogContent className="z-[130] sm:max-w-lg">
        <DialogHeader>
          <div className="flex items-start gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-destructive/10 text-destructive"><Trash2 size={17} /></span>
            <div className="min-w-0 flex-1">
              <DialogTitle className="text-sm font-semibold">{copy.deleteFolderTitle}</DialogTitle>
              <DialogDescription className="mt-2 text-xs leading-5">{copy.deleteFolderBody.replace('{name}', name)}</DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="rounded-lg border bg-card p-3">
          {loading ? (
            <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground"><Loader2 size={14} className="animate-spin" />{copy.folderDeleteCalculating}</div>
          ) : error ? (
            <p className="py-3 text-xs text-destructive">{error}</p>
          ) : preview ? (
            <dl className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
              <div><dt className="text-muted-foreground">{copy.managedAssets}</dt><dd className="mt-1 font-medium">{preview.managedAssetCount.toLocaleString()}</dd></div>
              <div><dt className="text-muted-foreground">{copy.otherFiles}</dt><dd className="mt-1 font-medium">{preview.otherFileCount.toLocaleString()}</dd></div>
              <div><dt className="text-muted-foreground">{copy.directoryCount}</dt><dd className="mt-1 font-medium">{preview.directoryCount.toLocaleString()}</dd></div>
              <div><dt className="text-muted-foreground">{copy.totalSize}</dt><dd className="mt-1 font-medium">{formatBytes(preview.totalBytes)}</dd></div>
            </dl>
          ) : null}
        </div>

        {confirmingPermanent ? (
          <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-4">
            <div className="flex gap-3"><AlertTriangle size={18} className="mt-0.5 shrink-0 text-destructive" /><div><p className="text-xs font-medium">{copy.folderPermanentConfirmTitle}</p><p className="mt-1 text-[11px] leading-5 text-muted-foreground">{copy.folderPermanentConfirmBody}</p></div></div>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirmingPermanent(false)}>{copy.back}</Button>
              <Button variant="destructive" size="sm" className="min-w-24" disabled={busy} onClick={onPermanent}>{busy && <Loader2 className="animate-spin" />}{copy.confirmPermanent}</Button>
            </div>
          </div>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {option(<ArchiveRestore size={18} />, copy.moveFolderToTrash, copy.moveFolderToTrashHint, false, onTrash)}
            {option(<Trash2 size={18} />, copy.permanentlyDeleteFolder, copy.permanentFolderHint, true, () => setConfirmingPermanent(true))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
