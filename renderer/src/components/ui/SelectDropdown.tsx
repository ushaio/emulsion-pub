'use client'

import { useState } from 'react'
import type { ReactNode } from 'react'
import { CheckCircle, ChevronDown, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from './button'
import { Popover, PopoverContent, PopoverTrigger } from './popover'

export interface SelectDropdownOption {
  value: string
  label: string
  /** 右侧小标签（例如存储源所属的插件名）：弱化显示、靠右，不抢主名称的位置 */
  meta?: string
  /**
   * 选项前的图标 / 品牌标记，原样渲染在前。
   *
   * 传 `ReactNode` 而不是 `LucideIcon`：调用方给的可能是内联 SVG（平台 logo）、
   * 头像块或彩色方片，组件不该规定它长什么样。
   */
  icon?: ReactNode
}

interface SelectDropdownProps {
  value: string | string[]
  options: SelectDropdownOption[]
  onChange: (value: string | string[]) => void
  placeholder?: string
  /** 多选模式：勾选可累积，不自动关闭 */
  multiple?: boolean
  /** sm = 紧凑（相册/存储源），md = 常规（故事/胶卷） */
  size?: 'sm' | 'md'
  /** 触发器右侧图标（沿用上传设置里的风格） */
  icon?: LucideIcon
  /** 单选模式下的“清除选择”选项文案，例如“不关联” */
  clearLabel?: string
  /** 选项为空时的提示文案 */
  emptyText?: string
  disabled?: boolean
  ariaLabel?: string
  className?: string
  /**
   * 触发器按钮的额外类名。给调用方留一个不改本组件默认外观的开口：
   * 例如本地资源库工具栏要把它调成与相邻输入框同高同底色（`h-8` + `bg-input/40`），
   * 而其余三十多处调用保持原样。
   */
  triggerClassName?: string
  /**
   * 列表浮层的额外类名。默认与触发器同宽（Radix 的 trigger-width 变量）；
   * 选项文字比触发器长（例如「CSV & TSV / Text & Markdown」这类插件名 + 版本徽标 + 勾）
   * 时传一个更宽的固定/最小宽度，避免文字被挤成逐字换行。
   */
  menuClassName?: string
  /** 下拉列表展开方向；侧栏底部控件使用 top 避免被容器裁切 */
  placement?: 'top' | 'bottom'
}

/**
 * 桌面端下拉选择器：圆角边框触发器 + 勾选列表。
 * 风格源自图片上传页的相册下拉框，支持单选/多选。
 *
 * 菜单浮层改用 Nova 的 `Popover`（Radix）：浮层投到 body 上、宽度对齐触发器，
 * 点外部关闭 / `Escape` 关闭 / 边界翻转都由 Radix 负责，不再自己算绝对定位。
 *
 * 触发器与选项行用 Nova `Button`（`ghost` + `xs`）渲染：它落地的仍是原生 button 元素，
 * 所以 `PopoverTrigger asChild`、`role="option"` 与 `aria-selected` 的语义都不变。
 * 类名一律过 `cn()`，用 `h-auto` / `border-0` / `whitespace-normal` / `font-normal`
 * 把 Button 基础样式里会改变本组件外观的部分压回去（高度、1px 透明边框、换行、字重）。
 */
export function SelectDropdown({
  value,
  options,
  onChange,
  placeholder = '',
  multiple = false,
  size = 'sm',
  icon: Icon,
  clearLabel,
  emptyText,
  disabled = false,
  ariaLabel,
  className = '',
  triggerClassName = '',
  menuClassName = '',
  placement = 'bottom',
}: SelectDropdownProps) {
  const [open, setOpen] = useState(false)

  const selectedValues: string[] = multiple
    ? (Array.isArray(value) ? value : [])
    : [Array.isArray(value) ? (value[0] ?? '') : value]

  const selectedOptions = options.filter((option) => selectedValues.includes(option.value))
  const selectedLabels = selectedOptions.map((option) => option.label)

  const isSelected = (optionValue: string) =>
    selectedValues.includes(optionValue)

  const handleOptionClick = (optionValue: string) => {
    if (multiple) {
      const next = selectedValues.includes(optionValue)
        ? selectedValues.filter((v) => v !== optionValue)
        : [...selectedValues, optionValue]
      onChange(next)
    } else {
      onChange(optionValue)
      setOpen(false)
    }
  }

  // 触发器保持原有高度（sm 靠内边距撑 ~28px，md ~36px），只把左右内边距放宽一点，
  // 文字不再贴着 1px 边框；选项行比触发器再高 2px，点起来更松弛，也不至于让弹层变笨重。
  const triggerClass = size === 'md' ? 'px-3.5 py-2 text-sm' : 'px-3 py-1.5 text-xs'
  const optionClass = size === 'md' ? 'px-3 py-2.5 text-sm' : 'px-3 py-2 text-xs'

  return (
    <div className={className}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={disabled}
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-label={ariaLabel}
            onClick={(event) => {
              // 触发器常被放在整行可点的容器里，别让点击冒到宿主身上再关一次浮层。
              event.stopPropagation()
            }}
            className={cn(
              // h-auto / font-normal / hover:bg-background / aria-expanded:bg-background：
              // 高度仍由 triggerClass 的内边距决定，悬停与展开也不加底色（Button 的 ghost 变体默认会加）。
              'desktop-select-trigger flex h-auto w-full items-center justify-between gap-2 rounded-lg border border-border bg-background text-left font-normal hover:bg-background aria-expanded:bg-background focus-visible:border-primary',
              triggerClass,
              selectedLabels.length > 0 ? 'text-foreground' : 'text-muted-foreground',
              triggerClassName,
            )}
          >
            <span className="flex min-w-0 items-center gap-2">
              {/* 单选时把选中项的图标带到触发器上：多选时图标会挤掉文字，不值得。 */}
              {!multiple && selectedOptions.length === 1 && selectedOptions[0].icon ? (
                <span className="flex shrink-0 items-center">{selectedOptions[0].icon}</span>
              ) : null}
              <span className="truncate" title={selectedLabels.join(', ') || placeholder}>
                {selectedLabels.join(', ') || placeholder}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
              {Icon ? <Icon size={12} className="shrink-0" /> : null}
              <ChevronDown
                size={12}
                className={cn('shrink-0 transition-transform duration-200', open && 'rotate-180')}
              />
            </span>
          </Button>
        </PopoverTrigger>

        <PopoverContent scrollable
          role="listbox"
          align="start"
          side={placement === 'top' ? 'top' : 'bottom'}
          sideOffset={4}
          className={cn('desktop-menu-surface z-50 max-h-56 w-[var(--radix-popover-trigger-width)] min-w-[var(--radix-popover-trigger-width)] p-1.5', menuClassName)} scrollContentClassName="gap-0"
        >
          {!multiple && clearLabel && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              role="option"
              aria-selected={selectedValues[0] === ''}
              onClick={() => {
                onChange('')
                setOpen(false)
              }}
              className={cn(
                // 选项行按内容撑高（h-auto）且允许折行，不受 Button 的 h-6 / nowrap 影响。
                'flex h-auto w-full items-center justify-between rounded-md border-0 text-left font-normal whitespace-normal text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground',
                optionClass,
              )}
            >
              <span>{clearLabel}</span>
            </Button>
          )}
          {options.map((option) => (
            <Button
              key={option.value}
              type="button"
              variant="ghost"
              size="xs"
              role="option"
              aria-selected={isSelected(option.value)}
              onClick={() => handleOptionClick(option.value)}
              className={cn(
                'flex h-auto w-full items-center justify-between gap-2 rounded-md border-0 text-left font-normal whitespace-normal hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground',
                optionClass,
                isSelected(option.value) ? 'text-primary' : 'text-foreground',
              )}
            >
              <span className="flex min-w-0 items-center gap-2">
                {option.icon ? <span className="flex shrink-0 items-center">{option.icon}</span> : null}
                <span className="min-w-0 break-words">{option.label}</span>
              </span>
              <span className="ml-auto flex shrink-0 items-center gap-2">
                {option.meta ? (
                  <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] leading-none text-muted-foreground">
                    {option.meta}
                  </span>
                ) : null}
                {isSelected(option.value) && <CheckCircle size={12} className="shrink-0" />}
              </span>
            </Button>
          ))}
          {options.length === 0 && emptyText && (
            <div className={cn('text-muted-foreground', optionClass)}>{emptyText}</div>
          )}
        </PopoverContent>
      </Popover>
    </div>
  )
}
