'use client'

import { useState, useRef } from 'react'
import { Trash2, AlertTriangle, Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogMedia,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { cn } from '@/lib/utils'

interface SimpleDeleteDialogProps {
  isOpen: boolean
  title?: string
  message?: string
  confirmLabel?: string
  cancelLabel?: string
  pendingLabel?: string
  confirmIcon?: 'trash' | 'refresh'
  confirmVariant?: 'destructive' | 'primary'
  /**
   * 浮层档位（Tailwind z 类）。默认 z-[121]，与弹窗阶梯一致；「退出登录」这类
   * 必须始终可见的确认传 lib/ui/overlay-layers 的 topLayerZClass 抬到顶层。
   */
  zClassName?: string
  onConfirm: () => void | Promise<void>
  onCancel: () => void
  t: (key: string) => string
}

/**
 * 通用二次确认弹窗（删除 / 重置等）。
 *
 * 弹窗外壳由 Nova 的 AlertDialog 提供：焦点陷阱、滚动锁定、退场动画与
 * 「点击遮罩不关闭」的强确认语义，均不再手写。Escape 仍等价于取消
 * （AlertDialog 会把 Escape 转成 onOpenChange(false)，这里映射回 onCancel）。
 */
export function SimpleDeleteDialog({
  isOpen,
  title,
  message,
  confirmLabel,
  cancelLabel,
  pendingLabel,
  confirmIcon = 'trash',
  confirmVariant = 'destructive',
  zClassName,
  onConfirm,
  onCancel,
  t,
}: SimpleDeleteDialogProps) {
  const [isDeleting, setIsDeleting] = useState(false)
  const isDeletingRef = useRef(isDeleting)
  const onConfirmRef = useRef(onConfirm)
  const onCancelRef = useRef(onCancel)

  // Keep refs in sync every render so the handlers never read stale closures
  onConfirmRef.current = onConfirm
  onCancelRef.current = onCancel
  isDeletingRef.current = isDeleting

  const handleConfirm = async () => {
    if (isDeletingRef.current) return
    isDeletingRef.current = true
    setIsDeleting(true)
    try {
      await onConfirmRef.current()
    } finally {
      isDeletingRef.current = false
      setIsDeleting(false)
    }
  }

  const handleCancel = () => {
    if (isDeletingRef.current) return
    onCancelRef.current()
  }

  return (
    <AlertDialog
      open={isOpen}
      onOpenChange={(next) => {
        if (!next) handleCancel()
      }}
    >
      {/* 在系统设置（z-[170]）这类容器浮层里打开时跟着抬一档，否则 z-[121] 会被容器盖住；
          但传了 zClassName 的（退出登录的顶层档）语义就是「压过一切」，退出接力。 */}
      <AlertDialogContent
        layerZ={zClassName ? null : undefined}
        className={cn(
          'z-[121] w-full gap-0 rounded-2xl border border-border/60 bg-popover p-5 shadow-xl ring-1 ring-foreground/5 data-[size=default]:max-w-sm data-[size=default]:sm:max-w-sm',
          zClassName,
        )}
      >
        {/* 左侧柔和图标徽章 + 右侧标题/说明，整体更轻、留白更舒展。 */}
        <div className="flex items-start gap-3.5">
          <AlertDialogMedia
            className={cn(
              'mb-0 size-10 shrink-0 rounded-full',
              confirmVariant === 'primary' ? 'bg-primary/10 text-primary' : 'bg-destructive/10 text-destructive',
            )}
          >
            {confirmVariant === 'primary' ? (
              <RefreshCw className="size-5" />
            ) : (
              <AlertTriangle className="size-5" />
            )}
          </AlertDialogMedia>
          <div className="min-w-0 flex-1">
            <AlertDialogTitle className="text-base font-semibold tracking-tight text-foreground">
              {title || t('common.confirm')}
            </AlertDialogTitle>
            <AlertDialogDescription className="mt-1.5 text-ui-sm leading-relaxed text-muted-foreground">
              {message || t('admin.confirm_delete_single') + '?'}
            </AlertDialogDescription>
          </div>
        </div>

        <AlertDialogFooter className="mx-0 mb-0 mt-5 flex flex-row items-center justify-end gap-2 border-0 bg-transparent p-0 sm:justify-end">
          <Button
            autoFocus
            onClick={handleCancel}
            disabled={isDeleting}
            variant="ghost"
            size="sm"
            className="h-9 px-4"
          >
            {cancelLabel || t('common.cancel')}
          </Button>
          <Button
            onClick={handleConfirm}
            disabled={isDeleting}
            variant={confirmVariant === 'destructive' ? 'destructive' : 'default'}
            size="sm"
            className="flex h-9 min-w-[88px] items-center justify-center gap-2 px-4"
          >
            {isDeleting ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                <span>{pendingLabel || `${confirmLabel || t('common.delete')}...`}</span>
              </>
            ) : (
              <>
                {confirmIcon === 'refresh' ? <RefreshCw className="size-4" /> : <Trash2 className="size-4" />}
                <span>{confirmLabel || t('common.delete')}</span>
              </>
            )}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
