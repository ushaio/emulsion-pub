'use client'

import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Loader2, Trash2 } from 'lucide-react'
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
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import type { ArticleDeleteScope } from '@/lib/article-sync/index'

export interface ArticleDeleteOption {
  scope: ArticleDeleteScope
  label: string
  hint: string
  /** 该范围当前不可用（例如没有云端副本）。 */
  disabled?: boolean
}

interface ArticleDeleteDialogProps {
  isOpen: boolean
  title: string
  articleTitle?: string
  message?: string
  /** 选项由调用方按目标可用性拼好（顺序即展示顺序）。 */
  options: ArticleDeleteOption[]
  defaultScope: ArticleDeleteScope
  confirmLabel: string
  cancelLabel: string
  pendingLabel: string
  onConfirm: (scope: ArticleDeleteScope) => void | Promise<void>
  onCancel: () => void
  t: (key: string) => string
}

/**
 * 文章删除对话框：本地 / 云端 / 两边三选一。
 *
 * 为什么不是简单的「确认删除」：本地文章与站点 / MO 云是两份独立存储，删一边
 * 不会影响另一边，而两种遗留都会让用户误解（只删本地 → 云端仍公开；只删云端
 * → 列表还显示已发布）。所以把范围显式摆出来让用户选，并写清各自后果。
 *
 * 外壳由 Nova 的 AlertDialog 承载（焦点陷阱、滚动锁定、强确认语义），
 * 手写的 portal / Escape / Tab 循环已删除；Escape 仍映射回 onCancel。
 */
export function ArticleDeleteDialog({
  isOpen,
  title,
  articleTitle,
  message,
  options,
  defaultScope,
  confirmLabel,
  cancelLabel,
  pendingLabel,
  onConfirm,
  onCancel,
  t,
}: ArticleDeleteDialogProps) {
  const [scope, setScope] = useState<ArticleDeleteScope>(defaultScope)
  const [isDeleting, setIsDeleting] = useState(false)
  const isDeletingRef = useRef(isDeleting)
  const onConfirmRef = useRef(onConfirm)
  const onCancelRef = useRef(onCancel)
  const scopeRef = useRef(scope)

  isDeletingRef.current = isDeleting
  onConfirmRef.current = onConfirm
  onCancelRef.current = onCancel
  scopeRef.current = scope

  // 每次打开都回到调用方给的建议范围（上一次的选择不该跨文章沿用）
  useEffect(() => {
    if (!isOpen) return
    setScope(defaultScope)
    setIsDeleting(false)
  }, [isOpen, defaultScope])

  const handleConfirm = async () => {
    if (isDeletingRef.current) return
    isDeletingRef.current = true
    setIsDeleting(true)
    try {
      await onConfirmRef.current(scopeRef.current)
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
      <AlertDialogContent className="z-[121] w-full sm:max-w-lg data-[size=default]:max-w-lg data-[size=default]:sm:max-w-lg">
        <AlertDialogHeader className="mb-4 flex items-center gap-4 text-left">
          <AlertDialogMedia className="w-12 h-12 shrink-0 rounded-lg bg-destructive/10">
            <AlertTriangle className="w-6 h-6 text-destructive" />
          </AlertDialogMedia>
          <div className="min-w-0">
            <AlertDialogTitle className="font-serif text-xl font-light uppercase tracking-tight">
              {title}
            </AlertDialogTitle>
            {articleTitle ? (
              <p className="mt-1 truncate text-xs text-muted-foreground" title={articleTitle}>
                {articleTitle}
              </p>
            ) : null}
          </div>
        </AlertDialogHeader>

        {message ? (
          <AlertDialogDescription className="mb-4 text-sm text-foreground leading-relaxed">
            {message}
          </AlertDialogDescription>
        ) : null}

        <RadioGroup
          value={scope}
          onValueChange={(value) => setScope(value as ArticleDeleteScope)}
          disabled={isDeleting}
          className="mb-5 space-y-2"
        >
          {options.map((option) => {
            const checked = scope === option.scope
            const itemId = `article-delete-scope-${option.scope}`
            return (
              <div
                key={option.scope}
                /* 整块选项可点：radix 的 RadioGroupItem 是 button，label 包不住，故由容器承担点击 */
                onClick={() => {
                  if (isDeleting || option.disabled) return
                  setScope(option.scope)
                }}
                className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 transition-colors ${
                  checked ? 'border-destructive/60 bg-destructive/5' : 'border-border hover:bg-muted/40'
                } ${option.disabled ? 'pointer-events-none opacity-50' : ''}`}
              >
                <RadioGroupItem
                  id={itemId}
                  value={option.scope}
                  disabled={option.disabled}
                  className="mt-1 data-checked:border-destructive data-checked:bg-destructive"
                />
                <label htmlFor={itemId} className="min-w-0 cursor-pointer">
                  <span className="block text-sm font-medium">{option.label}</span>
                  <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{option.hint}</span>
                </label>
              </div>
            )
          })}
        </RadioGroup>

        <AlertDialogFooter className="mx-0 mb-0 flex flex-row gap-3 border-0 bg-transparent p-0 sm:justify-start">
          <Button
            autoFocus
            onClick={handleCancel}
            disabled={isDeleting}
            variant="outline"
            size="none"
            className="flex-1 rounded-md px-6 py-3 text-xs"
          >
            {cancelLabel}
          </Button>
          <Button
            onClick={handleConfirm}
            disabled={isDeleting}
            variant="destructive"
            size="none"
            className="flex-1 rounded-md flex items-center justify-center gap-2 px-6 py-3 text-xs"
          >
            {isDeleting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>{pendingLabel}</span>
              </>
            ) : (
              <>
                <Trash2 className="w-4 h-4" />
                <span>{confirmLabel}</span>
              </>
            )}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
