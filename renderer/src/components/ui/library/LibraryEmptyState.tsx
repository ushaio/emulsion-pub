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
 * 只负责这一组内容，不带外边距——整块占位（上下留白、水平居中）用同文件的
 * `LibraryEmptyStateBlock`，本地资源库网格与云端照片库共用同一份。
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

/**
 * 空状态在滚动内容里的整块占位：吃满网格内容的高度并在其中居中。
 * 本地资源库网格与云端照片库都走这一个，两边的空态位置不会再各写一套。
 * 依赖 `.library-grid-content` 是列向 flex（见 library-scroll-area.css）。
 */
export function LibraryEmptyStateBlock(props: LibraryEmptyStateProps) {
  return (
    <div className="flex flex-1 items-center justify-center px-8 py-16">
      <LibraryEmptyState {...props} />
    </div>
  )
}
