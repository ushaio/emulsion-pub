import type { HTMLAttributes, ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'

interface LibraryCountBarProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  icon: LucideIcon
  title: ReactNode
  count: ReactNode
  /** 计数右侧的附加控件（本地资源库的「不显示子文件夹」开关放在这里）。 */
  action?: ReactNode
}

/**
 * 资源库通用粘性计数栏（云端/本地共用的位置+计数条）。
 * title 内容由调用方传入并自带样式（云端是集合标题，本地是路径面包屑），
 * 组件只统一外壳；自带底部 mb-1 间距，避免下方卡片首行的 focus 轮廓被遮住。
 * 横向内边距由调用方按各自滚动容器的对齐方式传入 className（如本地传 px-4）。
 */
export function LibraryCountBar({
  icon: Icon,
  title,
  count,
  action,
  className,
  style,
  ...rest
}: LibraryCountBarProps) {
  return (
    <div
      {...rest}
      className={`sticky top-0 z-10 mb-1 flex h-8 shrink-0 items-center justify-between gap-3 bg-background/95 text-[10px] ${className ?? ''}`}
      style={{ color: 'var(--muted-foreground)', ...style }}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <span
          className="flex size-5 shrink-0 items-center justify-center rounded-full bg-secondary"
          style={{ color: 'var(--foreground)' }}
        >
          <Icon size={11} />
        </span>
        <div className="min-w-0 flex-1 truncate whitespace-nowrap">{title}</div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <span className="rounded-full bg-secondary px-2.5 py-0.5 tabular-nums">
          {count}
        </span>
        {action}
      </div>
    </div>
  )
}
