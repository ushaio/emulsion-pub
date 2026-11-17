import { useState } from 'react'
import type { ReactNode } from 'react'
import { Check, Copy, Loader2, Replace } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import type { LocalLibraryCopy } from '@/features/library/local/copy'
import type { LocalImageEditMode } from '@/features/library/local/types'

/**
 * 编辑结果的保存方式。覆盖是破坏性操作，所以默认选中更安全的副本，并把两者的
 * 后果分别写在选项里，让用户在按下确认前就知道会发生什么。
 */
export function ImageSaveModeDialog({ copy, outputSize, targetFolder, saving, onClose, onConfirm }: {
  copy: LocalLibraryCopy
  outputSize: { width: number, height: number }
  /** 副本落地的文件夹，相对资源库根；空串表示根目录。 */
  targetFolder: string
  saving: boolean
  onClose: () => void
  onConfirm: (mode: LocalImageEditMode) => void
}) {
  const [mode, setMode] = useState<LocalImageEditMode>('copy')

  // 选项是整块可点的卡片（不是原生 radio），用 Button + outlined/secondary 表达选中，
  // 保留 role="radio" 的语义：读屏仍念成一选一。
  const option = (value: LocalImageEditMode, icon: ReactNode, title: string, hint: string) => {
    const selected = mode === value
    return (
      <Button
        type="button"
        role="radio"
        aria-checked={selected}
        variant={selected ? 'secondary' : 'outline'}
        disabled={saving}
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
    <Dialog open onOpenChange={(next) => { if (!next && !saving) onClose() }}>
      {/* 原先是 fixed inset-x-0 bottom-0 top-9 的自绘遮罩，用于避开顶部 36px 的自定义标题栏；
          Nova 的 Dialog 覆盖层从视口顶部铺开，这里沿用 z-[80] 保证层级不变。 */}
      <DialogContent className="z-[80] sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-base font-medium">{copy.editSaveTitle}</DialogTitle>
          <DialogDescription className="text-xs leading-5">{copy.editSaveBody}</DialogDescription>
          <p className="text-[10px] leading-4 text-muted-foreground">
            {copy.editOutputSize.replace('{width}', String(outputSize.width)).replace('{height}', String(outputSize.height))}
          </p>
        </DialogHeader>
        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup">
          {option('copy', <Copy size={18} />, copy.editSaveCopy, copy.editSaveCopyHint)}
          {option('overwrite', <Replace size={18} />, copy.editOverwrite, copy.editOverwriteHint)}
        </div>
        <p className="text-[10px] leading-4 text-muted-foreground">
          {copy.editSaveTo.replace('{path}', targetFolder || copy.root)}
        </p>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose} disabled={saving}>{copy.cancelAction}</Button>
          <Button size="sm" onClick={() => onConfirm(mode)} disabled={saving}>
            {saving && <Loader2 className="animate-spin" />}
            {saving ? copy.editApplying : copy.save}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
