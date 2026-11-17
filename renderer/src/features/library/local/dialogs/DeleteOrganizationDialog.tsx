import { Loader2, Trash2 } from 'lucide-react'
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogMedia, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import type { LocalLibraryCopy } from '@/features/library/local/copy'

interface Props {
  title: string
  body: string
  copy: LocalLibraryCopy
  busy: boolean
  dangerousLabel: string
  secondaryLabel?: string
  onClose: () => void
  onConfirm: (deleteContents: boolean) => void
}

export function DeleteOrganizationDialog({ title, body, copy, busy, dangerousLabel, secondaryLabel, onClose, onConfirm }: Props) {
  return (
    // 常驻挂载、由父级控制显隐：这里用受控 open 适配，关闭请求一律回到 onClose（busy 时忽略，保持原「执行中不可关」的语义）。
    <AlertDialog open onOpenChange={(next) => { if (!next && !busy) onClose() }}>
      <AlertDialogContent className="z-[130]">
        <AlertDialogHeader>
          <AlertDialogMedia className="bg-destructive/10 text-destructive"><Trash2 /></AlertDialogMedia>
          <AlertDialogTitle className="text-sm font-semibold">{title}</AlertDialogTitle>
          <AlertDialogDescription className="text-xs leading-5">{body}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="flex-wrap justify-end">
          <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>{copy.cancelAction}</Button>
          {secondaryLabel && <Button variant="outline" size="sm" onClick={() => onConfirm(false)} disabled={busy}>{secondaryLabel}</Button>}
          {/* 破坏性确认在主按钮位：AlertDialog 不自动关闭，由父级在操作成功后再卸载。 */}
          <Button variant="destructive" size="sm" onClick={() => onConfirm(true)} disabled={busy}>
            {busy && <Loader2 className="animate-spin" />}
            {dangerousLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
