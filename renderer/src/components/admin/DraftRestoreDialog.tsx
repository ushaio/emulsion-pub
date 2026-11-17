'use client'

import { FileArchive, Clock, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

interface DraftRestoreDialogProps {
  isOpen: boolean
  draftTime: number
  onRestore: () => void
  onDiscard: () => void
  onCancel: () => void
  t: (key: string) => string
}

/**
 * 未提交草稿的恢复提示。
 *
 * 外壳走 Nova 的 Dialog（Radix）：遮罩、居中、焦点陷阱、Escape 与滚动锁定都由
 * 弹窗组件负责，这里只保留草稿时间与三个业务动作。层级仍用 z-[200]，
 * 以便覆盖编辑器里的其他浮层。
 */
export function DraftRestoreDialog({
  isOpen,
  draftTime,
  onRestore,
  onDiscard,
  onCancel,
  t,
}: DraftRestoreDialogProps) {
  function formatTime(timestamp: number): string {
    const date = new Date(timestamp)
    return date.toLocaleString()
  }

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(next) => {
        if (!next) onCancel()
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="z-[200] w-full sm:max-w-md gap-0 overflow-hidden p-0"
      >
        {/* Header */}
        <DialogHeader className="flex-row items-center justify-between gap-3 border-b border-border p-6">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-primary/10 rounded-lg">
              <FileArchive className="w-5 h-5 text-primary" />
            </div>
            <DialogTitle className="font-serif text-xl">
              {t('admin.draft_found')}
            </DialogTitle>
          </div>
          <Button
            onClick={onCancel}
            variant="ghost"
            size="none"
            className="p-2 hover:bg-muted text-muted-foreground"
          >
            <X className="w-4 h-4" />
          </Button>
        </DialogHeader>

        {/* Content */}
        <div className="p-6 space-y-4">
          <DialogDescription>
            {t('admin.draft_found_message')}
          </DialogDescription>
          <div className="flex items-center gap-2 text-xs text-muted-foreground bg-muted/50 p-3 rounded-md">
            <Clock className="w-4 h-4" />
            <span>{t('admin.draft_time')}: {formatTime(draftTime)}</span>
          </div>
        </div>

        {/* Footer */}
        <DialogFooter className="mx-0 mb-0 flex-row items-center justify-end gap-3 border-t border-border bg-muted/20 p-6 sm:justify-end">
          <Button
            onClick={onDiscard}
            variant="link"
            size="none"
            className="px-4 py-2 text-muted-foreground hover:text-foreground text-xs"
          >
            {t('admin.draft_discard')}
          </Button>
          <Button
            onClick={onRestore}
            variant="default"
            size="none"
            className="rounded-md px-4 py-2 text-xs"
          >
            {t('admin.draft_restore')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
