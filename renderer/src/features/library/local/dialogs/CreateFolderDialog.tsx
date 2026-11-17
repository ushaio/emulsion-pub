import { useEffect, useRef, useState } from 'react'
import { FolderPlus, Loader2 } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { LocalLibraryCopy } from '@/features/library/local/copy'

interface Props {
  parentName: string
  copy: LocalLibraryCopy
  busy: boolean
  onClose: () => void
  onCreate: (name: string) => void
}

export function CreateFolderDialog({ parentName, copy, busy, onClose, onCreate }: Props) {
  const [name, setName] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  // Dialog 默认把初始焦点给关闭按钮；这里保留原先「打开即聚焦输入框」的行为。
  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const submit = () => {
    const normalized = name.trim()
    if (normalized && !busy) onCreate(normalized)
  }

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !busy) onClose() }}>
      <DialogContent className="z-[130]">
        <DialogHeader>
          <div className="flex items-start gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary"><FolderPlus size={17} /></span>
            <div className="min-w-0 flex-1">
              <DialogTitle className="text-sm font-semibold">{copy.createFolderTitle}</DialogTitle>
              <DialogDescription className="mt-1 truncate text-[11px]">{parentName}</DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); submit() }}>
          <div className="space-y-2">
            <Label htmlFor="local-library-folder-name" className="text-[11px] font-medium">{copy.folderName}</Label>
            <Input
              ref={inputRef}
              id="local-library-folder-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={copy.createFolderPlaceholder}
              disabled={busy}
              className="text-xs"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>{copy.cancelAction}</Button>
            <Button type="submit" size="sm" className="min-w-20" disabled={busy || !name.trim()}>
              {busy && <Loader2 className="animate-spin" />}{copy.createAction}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
