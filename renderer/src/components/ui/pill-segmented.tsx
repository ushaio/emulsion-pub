'use client'

import type { ComponentType } from 'react'
import { ToggleGroup as ToggleGroupPrimitive } from 'radix-ui'
import { cn } from '@/lib/utils'

/**
 * 胶囊分段控件（浮层语言）。
 *
 * 与 `SegmentedTabs`（设置页表单语言：相邻项共用描边）并列，不替换它：
 * 这里把未选项放进一条浅凹轨道里，选中项是一枚微微抬起的实色片，
 * 适合偏好浮窗这种窄容器——只有一个外轮廓，不会出现「框套框」的杂乱感。
 *
 * 交互与 `SegmentedTabs` 对齐：单选、radiogroup 语义、方向键由 Radix 的
 * roving focus 接管；`itemAttributes` 供宿主透传自动化定位属性。
 */

export interface PillSegmentedOption<T extends string = string> {
  value: T
  label: string
  icon?: ComponentType<{ className?: string }>
}

interface PillSegmentedProps<T extends string = string> {
  value: T
  options: PillSegmentedOption<T>[]
  onChange: (value: T) => void
  ariaLabel?: string
  className?: string
  itemAttributes?: (value: T) => Record<string, string>
}

export function PillSegmented<T extends string = string>({
  value,
  options,
  onChange,
  ariaLabel,
  className,
  itemAttributes,
}: PillSegmentedProps<T>) {
  return (
    <ToggleGroupPrimitive.Root
      type="single"
      value={value}
      // Radix 在取消选中时给空串：分段控件必须始终有一项选中，直接忽略。
      onValueChange={(next) => {
        if (next) onChange(next as T)
      }}
      role="radiogroup"
      aria-label={ariaLabel}
      orientation="horizontal"
      className={cn(
        'flex w-full items-center gap-0.5 rounded-[11px] p-[3px]',
        'bg-black/[0.045] dark:bg-white/[0.06]',
        className,
      )}
    >
      {options.map(({ value: optionValue, label, icon: Icon }) => {
        const active = optionValue === value
        return (
          <ToggleGroupPrimitive.Item
            key={optionValue}
            value={optionValue}
            {...itemAttributes?.(optionValue)}
            className={cn(
              'group inline-flex h-8 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-[8px] px-1.5',
              'text-[13px] font-medium leading-none whitespace-nowrap text-muted-foreground outline-none',
              'transition-[color,background-color,box-shadow] duration-150',
              'hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40',
              'data-[state=on]:bg-white data-[state=on]:text-foreground',
              'data-[state=on]:shadow-[0_1px_2px_rgba(0,0,0,0.08),0_0_0_1px_rgba(0,0,0,0.04)]',
              'dark:data-[state=on]:bg-white/[0.11] dark:data-[state=on]:shadow-none',
              'dark:data-[state=on]:ring-1 dark:data-[state=on]:ring-white/[0.06]',
            )}
          >
            {Icon ? (
              <Icon
                className={cn(
                  'size-3.5 shrink-0 transition-colors',
                  active ? 'text-primary' : 'text-muted-foreground/75',
                )}
              />
            ) : null}
            <span className="truncate">{label}</span>
          </ToggleGroupPrimitive.Item>
        )
      })}
    </ToggleGroupPrimitive.Root>
  )
}