import { useEffect, useMemo, useRef, useState } from 'react'
import { FolderInput, Loader2 } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { FolderTreeSelect } from '@/features/library/local/workbench/FolderTreeSelect'
import type { LocalLibraryCopy } from '@/features/library/local/copy'
import type { FolderFileOperationPlan, FolderItem } from '@/features/library/local/types'

interface Props {
  mode: 'rename' | 'move'
  relativePath: string
  currentName: string
  folders: FolderItem[]
  copy: LocalLibraryCopy
  busy: boolean
  plan?: FolderFileOperationPlan
  /** 拖拽移动场景下预设的目标文件夹（相对路径，空字符串表示资源库根目录）。
   *  提供时目标位置只读展示，不再显示目录选择器。 */
  initialDestinationParent?: string
  onClose: () => void
  onConfirm: (destinationParent: string, topLevelName: string) => void
  onExecute: () => void
}

export function MoveFolderDialog({ mode, relativePath, currentName, folders, copy, busy, plan, initialDestinationParent, onClose, onConfirm, onExecute }: Props) {
  const currentParent = relativePath.includes('/') ? relativePath.slice(0, relativePath.lastIndexOf('/')) : ''
  const [name, setName] = useState(currentName)
  const [destinationParent, setDestinationParent] = useState(initialDestinationParent ?? currentParent)
  const inputRef = useRef<HTMLInputElement>(null)
  const destinations = useMemo(() => folders.filter((folder) => (
    folder.relativePath !== relativePath && !folder.relativePath.startsWith(`${relativePath}/`)
  )), [folders, relativePath])

  // Dialog 打开后焦点默认落在关闭按钮上，这里保留原先「聚焦并全选文件名」的行为。
  useEffect(() => { inputRef.current?.focus(); inputRef.current?.select() }, [])

  const submit = () => {
    const normalized = name.trim()
    if (plan) onExecute()
    else if (normalized && !busy) onConfirm(destinationParent, normalized)
  }

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !busy) onClose() }}>
      <DialogContent className="z-[130] sm:max-w-md">
        <DialogHeader>
          <div className="flex items-start gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary"><FolderInput size={17} /></span>
            <div className="min-w-0 flex-1">
              <DialogTitle className="text-sm font-semibold">{mode === 'rename' ? copy.renameFolderTitle : copy.moveFolderTitle}</DialogTitle>
              <DialogDescription className="mt-1 truncate text-[11px]">{relativePath}</DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); submit() }}>
          {mode === 'rename' ? (
            <div className="space-y-2">
              <Label htmlFor="local-library-move-folder-name" className="text-[11px] font-medium">{copy.folderName}</Label>
              <Input ref={inputRef} id="local-library-move-folder-name" value={name} onChange={(event) => setName(event.target.value)} disabled={busy} className="text-xs" />
            </div>
          ) : (
            <div className="space-y-2">
              <Label className="text-[11px] font-medium">{copy.destinationFolder}</Label>
              {initialDestinationParent !== undefined ? (
                // 目标由拖拽场景预设，只读展示；用与 Input 等高的静态框保持版式一致。
                <div className="flex h-8 items-center rounded-lg border border-input px-2.5 text-xs text-foreground">
                  {folders.find((folder) => folder.relativePath === initialDestinationParent)?.name || initialDestinationParent || copy.root}
                </div>
              ) : (
                <FolderTreeSelect
                  value={destinationParent}
                  folders={destinations}
                  placeholder={copy.root}
                  searchPlaceholder={copy.folderSearchPlaceholder}
                  searchEmpty={copy.folderSearchEmpty}
                  disabled={busy}
                  ariaLabel={copy.destinationFolder}
                  onChange={(value) => setDestinationParent(value)}
                />
              )}
            </div>
          )}
          <p className="text-[10px] leading-4 text-muted-foreground">{copy.moveFolderHint}</p>
          {plan && <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-[11px] leading-5"><p className="font-medium">{copy.folderMovePlanReady}</p><p className="text-muted-foreground">{plan.managedAssetCount} {copy.managedAssets}, {plan.otherFileCount} {copy.otherFiles}, {plan.conflictCount} {copy.conflictsCount}.</p></div>}
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>{copy.cancelAction}</Button>
            <Button type="submit" size="sm" className="min-w-20" disabled={busy || (!plan && !name.trim())}>
              {busy && <Loader2 className="animate-spin" />}{plan ? copy.confirmPlan : copy.moveAction}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
