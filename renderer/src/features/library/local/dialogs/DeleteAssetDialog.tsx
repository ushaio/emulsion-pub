import { useState } from 'react'
import type { ReactNode } from 'react'
import { AlertTriangle, ArchiveRestore, Trash2 } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import type { LocalAsset } from '@/features/library/local/types'
import type { LocalLibraryCopy } from '@/features/library/local/copy'

export function DeleteAssetDialog({ asset, copy, busy, onClose, onTrash, onRestore, onPermanent, onDeleteCloud, onDeleteCloudAndLocal }: {
  asset: LocalAsset
  copy: LocalLibraryCopy
  busy: boolean
  onClose: () => void
  onTrash: () => void
  onRestore: () => void
  onPermanent: () => void
  onDeleteCloud: () => void
  onDeleteCloudAndLocal: () => void
}) {
  const [confirmingPermanent, setConfirmingPermanent] = useState(false)
  const [confirmingCloudAndLocal, setConfirmingCloudAndLocal] = useState(false)
  const isTrashed = asset.availability === 'trashed'
  const title = isTrashed ? copy.trashedAssetTitle : copy.deleteTitle
  const body = isTrashed ? copy.trashedAssetBody : asset.isUploaded ? copy.uploadedDeleteBody : copy.deleteBody

  // 每个选项都是一张整块可点的卡片：用 Button 承载，靠 variant + 尺寸覆写表达主次。
  const option = (options: { icon: ReactNode, title: string, hint: string, tone?: 'danger' | 'cloud', onClick: () => void }) => (
    <Button type="button" variant="outline" disabled={busy} onClick={options.onClick}
      className={`h-auto items-start justify-start gap-3 p-4 text-left whitespace-normal ${options.tone === 'danger' ? 'text-destructive' : ''} ${options.tone === 'cloud' ? 'border-sky-500/40' : ''}`}>
      <span className={options.tone === 'danger' ? 'mt-0.5 shrink-0' : options.tone === 'cloud' ? 'mt-0.5 shrink-0 text-sky-600' : 'mt-0.5 shrink-0'}>{options.icon}</span>
      <span>
        <span className="block text-xs font-medium">{options.title}</span>
        <span className="mt-1 block text-[10px] font-normal opacity-80">{options.hint}</span>
      </span>
    </Button>
  )

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !busy) onClose() }}>
      <DialogContent className="z-[80] sm:max-w-lg">
        <DialogHeader>
          <div className="flex gap-4">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-secondary text-destructive"><AlertTriangle size={19} /></span>
            <div className="min-w-0 flex-1">
              <DialogTitle className="text-base font-medium">{title}</DialogTitle>
              <DialogDescription className="mt-2 text-xs leading-5">{body}</DialogDescription>
              <p className="mt-2 truncate text-[10px] text-muted-foreground">{asset.fileName}</p>
            </div>
          </div>
        </DialogHeader>

        {confirmingPermanent ? (
          <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-4">
            <p className="text-xs font-medium text-destructive">{asset.trashEntryKind === 'folder' ? copy.deleteFolderBatchConfirmTitle : copy.confirmPermanent}</p>
            <p className="mt-1 text-[10px] leading-4 text-muted-foreground">{asset.trashEntryKind === 'folder' ? copy.deleteFolderBatchConfirmBody : copy.permanentOption}</p>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirmingPermanent(false)}>{copy.cancelAction}</Button>
              <Button variant="destructive" size="sm" disabled={busy} onClick={onPermanent}>{copy.confirmPermanent}</Button>
            </div>
          </div>
        ) : confirmingCloudAndLocal ? (
          <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-4">
            <p className="text-xs font-medium text-destructive">{copy.deleteCloudAndLocal}</p>
            <p className="mt-1 text-[10px] leading-4 text-muted-foreground">{copy.deleteCloudAndLocalHint}</p>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirmingCloudAndLocal(false)}>{copy.cancelAction}</Button>
              <Button variant="destructive" size="sm" disabled={busy} onClick={onDeleteCloudAndLocal}>{copy.deleteCloudAndLocal}</Button>
            </div>
          </div>
        ) : isTrashed ? (
          <div className="grid gap-2 sm:grid-cols-2">
            {option({ icon: <ArchiveRestore size={18} />, title: copy.restoreTrashedAsset, hint: copy.restore, onClick: onRestore })}
            {option({ icon: <Trash2 size={18} />, title: copy.permanentOption, hint: copy.confirmPermanent, tone: 'danger', onClick: () => setConfirmingPermanent(true) })}
          </div>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {option({ icon: <ArchiveRestore size={18} />, title: asset.isUploaded ? copy.deleteLocalOnly : copy.trashOption, hint: asset.isUploaded ? copy.deleteLocalOnlyHint : copy.deleteBody, onClick: onTrash })}
            {option({ icon: <Trash2 size={18} />, title: copy.permanentOption, hint: copy.confirmPermanent, tone: 'danger', onClick: () => setConfirmingPermanent(true) })}
            {asset.isUploaded && option({ icon: <Trash2 size={18} />, title: copy.deleteCloudOnly, hint: copy.deleteCloudOnlyHint, tone: 'cloud', onClick: onDeleteCloud })}
            {asset.isUploaded && option({ icon: <Trash2 size={18} />, title: copy.deleteCloudAndLocal, hint: copy.deleteCloudAndLocalHint, tone: 'danger', onClick: () => setConfirmingCloudAndLocal(true) })}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
