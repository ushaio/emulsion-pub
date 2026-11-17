'use client'

import type { ComponentType, KeyboardEvent, ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { ToggleGroup, ToggleGroupItem } from './toggle-group'

/**
 * 分段式多页签控件（系统设置「主题」同款视觉）：
 * - 外壳是 Nova 的 `ToggleGroup`（`type="single"` + `variant="outline"` + `spacing={0}`，
 *   相邻项共用一条描边），选中项以 accent 填充；
 * - semantic="tabs" 渲染 tablist/tab 语义；semantic="radio" 渲染 radiogroup/radio 语义
 *   （Radix 单选分组默认给的就是 radio / aria-checked，tabs 语义由这里覆盖 role）；
 * - size="md" 用于设置表单行，size="sm" 用于工具栏 / 面板头等紧凑场景；
 * - itemAttributes / onItemKeyDown 供宿主透传自动化定位属性与键盘导航。
 *
 * Radix 的 roving focus 本来就是「整组一个 tab 停靠点 + 方向键移动焦点」，这里只在
 * `onItemKeyDown` 没被宿主消费时补上「方向键同步切值」的老行为（调用 preventDefault
 * 后 Radix 不再接管焦点，由我们自己把焦点带到新选项上）。
 */

export interface SegmentedTabOption<T extends string = string> {
  value: T
  label: string
  icon?: ComponentType<{ size?: number; className?: string }>
  /** 标签右侧附加节点；传入函数时以选中态作为参数（如随选中变色的徽标） */
  trailing?: ReactNode | ((active: boolean) => ReactNode)
  title?: string
  /**
   * 该项当前不可选。用于「该分组下没有任何可用内容」这类情形：置灰比允许点击
   * 却毫无反应更诚实，且配合 title 能说明原因。键盘导航会跳过它。
   */
  disabled?: boolean
}

interface SegmentedTabsProps<T extends string = string> {
  value: T
  options: SegmentedTabOption<T>[]
  onChange: (value: T) => void
  size?: 'sm' | 'md'
  semantic?: 'tabs' | 'radio'
  /** 按钮是否平分容器宽度（默认 true；工具栏内联场景传 false） */
  fill?: boolean
  ariaLabel?: string
  className?: string
  itemAttributes?: (value: T) => Record<string, string>
  onItemKeyDown?: (event: KeyboardEvent<HTMLButtonElement>, value: T) => void
}

export function SegmentedTabs<T extends string = string>({
  value,
  options,
  onChange,
  size = 'md',
  semantic = 'tabs',
  fill = true,
  ariaLabel,
  className,
  itemAttributes,
  onItemKeyDown,
}: SegmentedTabsProps<T>) {
  const isLarge = size === 'md'

  const handleItemKeyDown = (event: KeyboardEvent<HTMLButtonElement>, optionValue: T) => {
    onItemKeyDown?.(event, optionValue)
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
    const index = options.findIndex(option => option.value === optionValue)
    if (index < 0) return
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
      : ['ArrowRight', 'ArrowDown'].includes(event.key) ? (index + 1) % options.length
        : ['ArrowLeft', 'ArrowUp'].includes(event.key) ? (index - 1 + options.length) % options.length : -1
    if (next < 0) return
    // 落在禁用项上就停住，不绕回去：跳到别的分组会让方向键的行为难以预测。
    if (options[next]?.disabled) return
    event.preventDefault()
    onChange(options[next].value)
    // preventDefault 之后 Radix 的 roving focus 不再移动焦点，这里自己带过去。
    const buttons = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(':scope > button')
    buttons?.[next]?.focus()
  }

  return (
    <ToggleGroup
      type="single"
      variant="outline"
      spacing={0}
      value={value}
      // Radix 在「取消选中」时给空串：分段控件必须始终有一项选中，直接忽略。
      onValueChange={(next) => {
        if (!next) return
        onChange(next as T)
      }}
      role={semantic === 'radio' ? 'radiogroup' : 'tablist'}
      aria-label={ariaLabel}
      orientation="horizontal"
      className={cn(
        // 容器不写宽度就会铺满整行：fill=false 时按钮本来就按内容宽排，容器再撑开
        // 只会在右侧留一截空白描边。所以两种模式都把宽度交给 fill 决定。
        'desktop-segmented-tabs flex items-center',
        fill ? 'w-full' : 'w-fit',
        isLarge ? 'h-10' : 'h-8',
        className,
      )}
    >
      {options.map(({ value: optionValue, label, icon: Icon, trailing, title, disabled }) => {
        const active = optionValue === value
        return (
          <ToggleGroupItem
            key={optionValue}
            value={optionValue}
            disabled={disabled}
            title={title}
            size={isLarge ? 'default' : 'sm'}
            {...(semantic === 'radio'
              ? {}
              : { role: 'tab' as const, 'aria-selected': active, 'aria-checked': undefined })}
            {...itemAttributes?.(optionValue)}
            onKeyDown={(event) => handleItemKeyDown(event, optionValue)}
            className={cn(
              'desktop-segmented-item justify-center font-medium transition-colors',
              isLarge ? 'gap-2 px-3 text-xs' : 'gap-1.5 px-3 text-[11px]',
              fill ? 'min-w-0 flex-1' : 'shrink-0',
              'text-muted-foreground hover:bg-secondary hover:text-foreground',
              'data-[state=on]:bg-accent data-[state=on]:text-accent-foreground',
            )}
          >
            {Icon ? <Icon size={isLarge ? 14 : 12} className={isLarge ? 'size-3.5' : 'size-3'} /> : null}
            <span className={cn('whitespace-nowrap', fill ? 'truncate' : '')}>{label}</span>
            {typeof trailing === 'function' ? trailing(active) : trailing}
          </ToggleGroupItem>
        )
      })}
    </ToggleGroup>
  )
}
