import type { ComponentType } from 'react'
import type { LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'

interface LibraryEmptyStateProps {
  /** lucide 图标，或任何只吃 `size` / `className` 的组件（如 `WechatIcon`）。 */
  icon: LucideIcon | ComponentType<{ size?: number | string; className?: string }>
  title: string
  description?: string
  actionLabel?: string
  onAction?: () => void
  className?: string
}

/**
 * 资源库通用空状态：图标块 + 标题 + 可选说明 + 可选主操作。
 * `h-full` 不进组件——云端需要撑满（由调用方传 className），本地网格不能撑满。
 * i18n 无关：所有文案由调用方传入。
 */
export function LibraryEmptyState({
  icon: Icon,
  title,
  description,
  actionLabel,
  onAction,
  className,
}: LibraryEmptyStateProps) {
  return (
    <div className={`flex flex-col items-center justify-center gap-3 ${className ?? ''}`}>
      <div
        className="flex h-14 w-14 items-center justify-center rounded-2xl bg-secondary/80 shadow-[inset_0_1px_0_rgba(255,255,255,0.4)]"
        style={{ color: 'var(--muted-foreground)' }}
      >
        <Icon size={22} />
      </div>
      <p className="text-sm font-medium" style={{ color: 'var(--muted-foreground)' }}>
        {title}
      </p>
      {description && (
        <p className="max-w-72 text-center text-xs" style={{ color: 'var(--muted-foreground)' }}>
          {description}
        </p>
      )}
      {actionLabel && onAction && (
        <Button
          type="button"
          onClick={onAction}
          className="mt-1 rounded-lg px-4 py-2 text-xs font-medium shadow-sm transition hover:opacity-90"
        >
          {actionLabel}
        </Button>
      )}
    </div>
  )
}
