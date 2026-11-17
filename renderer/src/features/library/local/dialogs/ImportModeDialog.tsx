import { useState } from 'react'
import type { ReactNode } from 'react'
import { Check, Copy, FolderInput, Loader2 } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import type { LocalLibraryCopy } from '@/features/library/local/copy'
import type { LocalLibraryImportMode } from '@/features/library/local/types'

/**
 * 导入方式选择弹窗。由「每次询问」开关控制是否出现：开关开启时每次导入都会弹出。
 * 确认时把本次选择记为默认方式；勾选「不再询问」会同时关闭开关。
 */
export function ImportModeDialog({ copy, initialMode, busy, onClose, onConfirm }: {
  copy: LocalLibraryCopy
  /** 上次确认的方式，作为本次默认选中的选项。 */
  initialMode: LocalLibraryImportMode
  busy: boolean
  onClose: () => void
  onConfirm: (mode: LocalLibraryImportMode, remember: boolean) => void
}) {
  const [mode, setMode] = useState<LocalLibraryImportMode>(initialMode)
  const [remember, setRemember] = useState(false)

  const option = (value: LocalLibraryImportMode, icon: ReactNode, title: string, hint: string) => {
    const selected = mode === value
    return (
      <Button
        type="button"
        role="radio"
        aria-checked={selected}
        variant={selected ? 'secondary' : 'outline'}
        disabled={busy}
        onClick={() => setMode(value)}
        className={`h-auto items-start justify-start gap-3 p-4 text-left whitespace-normal ${selected ? 'border-primary' : ''}`}
      >
        <span className="mt-0.5 shrink-0">{icon}</span>
        <span className="min-w-0">
          <span className="flex items-center gap-2 text-xs font-medium">
            {title}
            {selected && <Check className="text-primary" />}
          </span>
          <span className="mt-1 block text-[10px] leading-4 font-normal text-muted-foreground">{hint}</span>
        </span>
      </Button>
    )
  }

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !busy) onClose() }}>
      <DialogContent className="z-[80] sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-base font-medium">{copy.importModeTitle}</DialogTitle>
          <DialogDescription className="text-xs leading-5">{copy.importModeBody}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup">
          {option('copy', <Copy size={18} />, copy.copyIntoLibrary, copy.copyIntoLibraryHint)}
          {option('move', <FolderInput size={18} />, copy.moveIntoLibrary, copy.moveIntoLibraryHint)}
        </div>
        <Label htmlFor="local-library-import-remember" className="flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2.5 font-normal">
          <Checkbox id="local-library-import-remember" className="mt-0.5" checked={remember} disabled={busy}
            onCheckedChange={(value) => setRemember(value === true)} />
          <span className="min-w-0">
            <span className="block text-xs font-medium">{copy.importModeRemember}</span>
            <span className="mt-0.5 block text-[10px] leading-4 text-muted-foreground">{copy.importModeRememberHint}</span>
          </span>
        </Label>
        <div className="flex items-end justify-between gap-3">
          <p className="min-w-0 text-[10px] leading-4 text-muted-foreground">{copy.importModeSettingsHint}</p>
          <div className="flex shrink-0 gap-2">
            <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>{copy.cancelAction}</Button>
            <Button size="sm" onClick={() => onConfirm(mode, remember)} disabled={busy}>
              {busy && <Loader2 className="animate-spin" />}
              {copy.importModeConfirm}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
