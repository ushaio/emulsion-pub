'use client'

import { useState, useRef } from 'react'
import { Trash2, AlertTriangle, Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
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
        className={cn('z-[121] w-full sm:max-w-md data-[size=default]:max-w-md data-[size=default]:sm:max-w-md', zClassName)}
      >
        <AlertDialogHeader className="mb-6 flex items-center gap-4 text-left">
          <AlertDialogMedia
            className={cn(
              'size-12 rounded-lg',
              confirmVariant === 'primary' ? 'bg-primary/10' : 'bg-destructive/10'
            )}
          >
            {confirmVariant === 'primary' ? (
              <RefreshCw className="size-6 text-primary" />
            ) : (
              <AlertTriangle className="size-6 text-destructive" />
            )}
          </AlertDialogMedia>
          <AlertDialogTitle className="font-serif text-xl font-light uppercase tracking-tight">
            {title || t('common.confirm')}
          </AlertDialogTitle>
        </AlertDialogHeader>

        <AlertDialogDescription className="mb-6 text-sm leading-relaxed text-foreground">
          {message || t('admin.confirm_delete_single') + '?'}
        </AlertDialogDescription>

        <AlertDialogFooter className="mx-0 mb-0 flex flex-row gap-3 border-0 bg-transparent p-0 sm:justify-start">
          <Button
            autoFocus
            onClick={handleCancel}
            disabled={isDeleting}
            variant="outline"
            size="none"
            className="flex-1 rounded-md px-6 py-3 text-xs"
          >
            {cancelLabel || t('common.cancel')}
          </Button>
          <Button
            onClick={handleConfirm}
            disabled={isDeleting}
            variant={confirmVariant === 'destructive' ? 'destructive' : 'default'}
            size="none"
            className="flex-1 rounded-md flex items-center justify-center gap-2 px-6 py-3 text-xs"
          >
            {isDeleting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>{pendingLabel || `${confirmLabel || t('common.delete')}...`}</span>
              </>
            ) : (
              <>
                {confirmIcon === 'refresh' ? <RefreshCw className="w-4 h-4" /> : <Trash2 className="w-4 h-4" />}
                <span>{confirmLabel || t('common.delete')}</span>
              </>
            )}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
