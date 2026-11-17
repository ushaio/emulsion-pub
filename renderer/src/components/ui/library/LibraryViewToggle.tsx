import type { LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export interface ViewOption {
  value: string
  icon: LucideIcon
  title: string
}

interface LibraryViewToggleProps {
  value: string
  onChange: (value: string) => void
  options: ViewOption[]
}

/**
 * 资源库通用视图切换器（裁切/适应/瀑布流等）。选项数量由调用方决定
 * （照片三选一、胶卷两选一），不限制固定选项。
 * i18n 无关：每个选项的 title 由调用方传入；照片那三种模式的取值、图标与文案
 * 统一定义在 ./photo-view-options.ts（取值本体在 lib/library/view-modes.ts），
 * 云端与本地都从那里取。
 */
export function LibraryViewToggle({ value, onChange, options }: LibraryViewToggleProps) {
  return (
    <div className="flex h-8 shrink-0 items-center rounded-lg border border-input bg-input/40 p-0.5 dark:bg-input/30">
      {options.map((option) => {
        const Icon = option.icon
        const active = value === option.value
        return (
          <Button
            key={option.value}
            type="button"
            variant="ghost"
            size="none"
            onClick={() => onChange(option.value)}
            title={option.title}
            aria-label={option.title}
            aria-pressed={active}
            className={cn(
              'flex size-7 items-center justify-center rounded-md transition-all',
              active
                ? 'bg-background font-medium text-foreground shadow-2xs'
                : 'text-muted-foreground hover:bg-muted/80 hover:text-foreground'
            )}
          >
            <Icon className="size-3.5" />
          </Button>
        )
      })}
    </div>
  )
}
