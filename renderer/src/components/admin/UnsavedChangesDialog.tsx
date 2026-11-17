'use client'

/**
 * 有未保存修改时的离开确认：保存并离开 / 不保存离开 / 取消。
 * 与 SimpleDeleteDialog 同风格，只是多了一个「先保存」的分支。
 * 外壳改用 Nova Dialog：遮罩、Escape、焦点陷阱与滚动锁都由 Radix 提供，原先的遮罩按钮与手写 role="dialog" 已删除。
 */
import { Loader2, Save, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

interface UnsavedChangesDialogProps {
  isOpen: boolean
  /** 保存中：三个按钮都禁用，避免连点造成重复保存或漏保存。 */
  busy?: boolean
  title?: string
  message?: string
  t: (key: string) => string
  onSaveAndLeave: () => void | Promise<void>
  onDiscardAndLeave: () => void
  onCancel: () => void
}

export function UnsavedChangesDialog({
  isOpen,
  busy = false,
  title,
  message,
  t,
  onSaveAndLeave,
  onDiscardAndLeave,
  onCancel,
}: UnsavedChangesDialogProps) {
  if (!isOpen) return null

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(next) => {
        // Escape / 点击遮罩 = 取消（与原先遮罩按钮的行为一致）
        if (!next) onCancel()
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="z-[130] sm:max-w-sm gap-0 p-5 shadow-2xl"
      >
        <DialogHeader className="flex-row items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary">
            {busy ? <Loader2 size={17} className="animate-spin" /> : <TriangleAlert size={17} />}
          </span>
          <div className="min-w-0 flex-1">
            <DialogTitle className="text-sm font-semibold">{title ?? t('admin.editor_leave_dirty_title')}</DialogTitle>
            <DialogDescription className="mt-2 text-xs leading-5 text-muted-foreground">{message ?? t('admin.editor_leave_dirty_body')}</DialogDescription>
          </div>
        </DialogHeader>
        <DialogFooter showCloseButton={false} className="mt-5 flex-wrap justify-end gap-2">
          <Button onClick={onCancel} disabled={busy} variant="outline" size="none" className="rounded-md px-3 py-1.5 text-xs">
            {t('common.cancel')}
          </Button>
          <Button onClick={onDiscardAndLeave} disabled={busy} variant="outline" size="none" className="rounded-md px-3 py-1.5 text-xs">
            {t('admin.editor_leave_discard')}
          </Button>
          <Button onClick={onSaveAndLeave} disabled={busy} variant="default" size="none" className="flex items-center gap-2 rounded-md px-3 py-1.5 text-xs">
            <Save size={13} />
            {t('admin.editor_leave_save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
