import type { ButtonHTMLAttributes, ComponentType, ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

interface LibraryNavItemProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  icon: LucideIcon | ComponentType<{ size?: number | string; className?: string }>
  label: string
  active?: boolean
  count?: number
  trailing?: ReactNode
}

/**
 * 资源库通用侧栏导航项。渲染 Nova `Button`（底层仍是单个原生 <button>）并 spread 其余属性，
 * 以便 ContextMenu/radix `asChild` 注入 onContextMenu 等。
 * i18n 无关：label 由调用方传入。
 */
export function LibraryNavItem({
  icon: Icon,
  label,
  active = false,
  count,
  trailing,
  type = 'button',
  className,
  style,
  ...rest
}: LibraryNavItemProps) {
  return (
    // 同一区域内不留行距：区域之间已有各自的分隔（LibrarySidebarSection 的小标题
    // mt-4、文件夹区的 border-t pt-2），行与行之间再留 2px 只会显得碎。
    <Button
      {...rest}
      type={type}
      variant="ghost"
      className={cn(
        'group relative flex min-h-[32px] h-auto w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs transition-all duration-150',
        active
          ? 'bg-primary/10 text-primary font-medium hover:bg-primary/10 hover:text-primary dark:bg-primary/15 dark:hover:bg-primary/15'
          : 'text-foreground/80 font-normal hover:bg-secondary/70 hover:text-foreground',
        className,
      )}
      style={style}
    >
      <Icon
        size={16}
        className={`shrink-0 transition-colors ${
          active
            ? 'text-primary'
            : 'text-muted-foreground/80 group-hover:text-foreground'
        }`}
      />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {trailing}
      {count != null && (
        <span
          className={`shrink-0 h-4 min-w-4 px-1.5 inline-flex items-center justify-center rounded-full text-[10px] font-mono tabular-nums leading-none tracking-tight transition-colors ${
            active
              ? 'bg-primary/15 text-primary font-semibold dark:bg-primary/25'
              : 'bg-muted/70 text-muted-foreground group-hover:bg-muted group-hover:text-foreground'
          }`}
        >
          {count}
        </span>
      )}
    </Button>
  )
}
