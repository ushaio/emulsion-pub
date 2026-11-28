import { ScrollArea } from '@/components/ui/scroll-area'
import { DialogMedia } from '@/components/ui/dialog'
import { useState } from 'react'
import { AlertTriangle, FileWarning, Loader2 } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import type { AssetFileOperationPlan } from '@/features/library/local/types'
import type { LocalLibraryCopy } from '@/features/library/local/copy'

interface Props {
  plan: AssetFileOperationPlan
  copy: LocalLibraryCopy
  busy: boolean
  onClose: () => void
  onConfirm: (policy: 'skip' | 'rename') => void
}

/**
 * 移动照片时遇到同名冲突，在执行前让用户选择处理方式：
 * 跳过同名文件 / 自动重命名冲突文件，取消则撤销整个移动操作。
 */
export function AssetMoveConflictDialog({ plan, copy, busy, onClose, onConfirm }: Props) {
  const [policy, setPolicy] = useState<'skip' | 'rename'>('skip')
  const conflicts = plan.items.filter((item) => item.conflict)

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !busy) onClose() }}>
      <DialogContent className="z-[140] sm:max-w-md">
        <DialogHeader>
          <div className="flex items-start gap-3">
            <DialogMedia className="bg-amber-500/10 text-amber-700 dark:text-amber-300"><AlertTriangle size={17} /></DialogMedia>
            <div className="min-w-0 flex-1">
              <DialogTitle>{copy.moveAssetsTitle}</DialogTitle>
              <DialogDescription className="mt-1">{copy.assetMoveConflictBody.replace('{count}', String(plan.conflictCount))}</DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {conflicts.length > 0 && (
          <ScrollArea className="max-h-40 rounded-md border" contentClassName="space-y-0.5 p-2">
            {conflicts.map((item) => {
              const name = item.source.split('/').pop() || item.source
              const dir = item.source.includes('/') ? item.source.slice(0, item.source.lastIndexOf('/')) : ''
              return (
                <div key={item.assetId} className="flex items-center gap-2 px-1 py-1 text-[11px]">
                  <FileWarning size={12} className="shrink-0 text-muted-foreground" />
                  <span className="min-w-0 max-w-[45%] truncate font-medium text-foreground">{name}</span>
                  {dir && <span className="truncate text-[10px] text-muted-foreground">{dir}</span>}
                </div>
              )
            })}
          </ScrollArea>
        )}

        {/* 冲突处理方式用 Nova 的 RadioGroup：禁用态由 root 的 disabled 统一接管（等价于原来的 fieldset disabled）。 */}
        <div className="space-y-2">
          <p className="text-[11px] font-medium">{copy.conflictHandling}</p>
          <RadioGroup aria-label={copy.conflictHandling} value={policy} disabled={busy} className="gap-2"
            onValueChange={(value) => setPolicy(value as 'skip' | 'rename')}>
            <div className="flex items-center gap-2">
              <RadioGroupItem value="skip" id="asset-move-conflict-skip" />
              <Label htmlFor="asset-move-conflict-skip" className="text-[11px] font-normal text-muted-foreground">{copy.skipConflictingFiles}</Label>
            </div>
            <div className="flex items-center gap-2">
              <RadioGroupItem value="rename" id="asset-move-conflict-rename" />
              <Label htmlFor="asset-move-conflict-rename" className="text-[11px] font-normal text-muted-foreground">{copy.autoRenameConflicts}</Label>
            </div>
          </RadioGroup>
        </div>

        <p className="text-[10px] leading-4 text-muted-foreground">{copy.assetMoveHint}</p>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>{copy.cancelAction}</Button>
          <Button size="sm" className="min-w-20" onClick={() => onConfirm(policy)} disabled={busy}>
            {busy && <Loader2 className="animate-spin" />}{copy.confirmPlan}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
