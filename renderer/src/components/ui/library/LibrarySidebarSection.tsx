import { useRef, type ReactElement, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { ChevronRight, Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { isPinnedAtScrollTop, repinToScrollTop } from './pin-to-scroll-top'

interface LibrarySidebarSectionProps {
  open: boolean
  onToggle: () => void
  label: string
  icon?: LucideIcon
  count?: number
  badge?: ReactNode
  action?: ReactNode
  titleWrapper?: (trigger: ReactElement) => ReactNode
  onRefresh?: () => void
  refreshing?: boolean
  refreshLabel?: string
  expandLabel?: string
  collapseLabel?: string
  className?: string
  children?: ReactNode
}

/**
 * 资源库通用侧栏分组小标题（可折叠 + 可选刷新/图标/徽标/自定义操作）。
 * 视觉对齐与风格统一：采用透明无边框底色、左对齐标题与右对齐快捷动作。
 */
export function LibrarySidebarSection({
  open,
  onToggle,
  label,
  icon: Icon,
  count,
  badge,
  action,
  titleWrapper,
  onRefresh,
  refreshing = false,
  refreshLabel,
  expandLabel,
  collapseLabel,
  className = '',
  children,
}: LibrarySidebarSectionProps) {
  const headerRef = useRef<HTMLDivElement | null>(null)
  const triggerButton = (
    <button
      type="button"
      onClick={() => {
        // 标题正贴在滚动区顶部时折叠 / 展开：分区高度变化会把标题顶走，操作后把它重新贴回顶部。
        const pinned = isPinnedAtScrollTop(headerRef.current)
        onToggle()
        if (pinned) requestAnimationFrame(() => repinToScrollTop(headerRef.current))
      }}
      aria-expanded={open}
      aria-label={open ? collapseLabel : expandLabel}
      title={open ? collapseLabel : expandLabel}
      className="group/trigger flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs font-semibold tracking-wider text-muted-foreground/80 transition-colors hover:text-foreground select-none cursor-pointer"
    >
      <ChevronRight
        size={13}
        className={cn(
          "shrink-0 text-muted-foreground/50 transition-transform duration-200 group-hover/trigger:text-foreground/70",
          open && "rotate-90 text-foreground/80"
        )}
      />
      {Icon && <Icon size={14} className="shrink-0 text-muted-foreground/70 group-hover/trigger:text-foreground/90" />}
      <span className="truncate">{label}</span>
      {count != null && (
        <span className="ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-mono text-[10px] tabular-nums leading-none text-muted-foreground/60">
          {count}
        </span>
      )}
      {badge}
    </button>
  )

  return (
    <div className={cn("group/section mb-1 mt-3.5", className)}>
      {/* 分组标题条粘在滚动区顶部：列表很长时（如集合很多）标题停在上方，
          滚到下一个分区时被下一个分区标题顶走。半透明卡片底 + 毛玻璃与侧栏同质感，
          避免下面的条目从标题后面透出来。 */}
      <div ref={headerRef} className="sticky top-0 z-10 flex h-7 items-center justify-between rounded-md bg-card/90 px-1 backdrop-blur-md">
        <div className="flex min-w-0 flex-1 items-center">
          {titleWrapper ? titleWrapper(triggerButton) : triggerButton}
        </div>
        <div className="flex shrink-0 items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
          {action}
          {onRefresh && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={(e) => {
                e.stopPropagation()
                onRefresh()
              }}
              disabled={refreshing}
              title={refreshLabel}
              aria-label={refreshLabel}
              className="size-5 shrink-0 rounded text-muted-foreground/60 hover:bg-secondary hover:text-foreground"
            >
              {refreshing ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <RefreshCw className="size-3" />
              )}
            </Button>
          )}
        </div>
      </div>
      {open && children && (
        <div className="mt-0.5 space-y-0.5">
          {children}
        </div>
      )}
    </div>
  )
}
