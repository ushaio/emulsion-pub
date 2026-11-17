/**
 * 悬停 / 键盘聚焦即显的气泡提示，实现落在 Nova 的 `tooltip.tsx`（Radix Tooltip）上：
 * 浮层 portal 到 `document.body`、fixed 定位、视口收边、贴近顶边时自动翻到触发器下方，
 * 这些现在都由 Radix 的碰撞检测负责（`side="auto"` 就是不给 `side`，交给它自己翻）。
 *
 * 为什么收成一个组件：这套效果在仓库里此前散着写了好几份，行为各不相同 ——
 * 设置页 AI 的 ⓘ（点开是在页面里撑开一段文字，会把下面的控件整行推走）、
 * 首页活动图的格子按钮（自带一份 position 计算）、向量详情的宫格（另一份）、
 * 左栏管理的说明角标（自绘 CSS group 气泡，在滚动容器里会被 `overflow` 裁掉）。
 * 统一到这里之后，各处只给「内容 + 触发器」。
 *
 * 用法：
 * ```tsx
 * <HoverTip content="说明文字"><Button type="button">…</Button></HoverTip>
 * <HoverTip content={node}>{(open) => <Button type="button" className={open ? 'active' : ''}>…</Button>}</HoverTip>
 * <InfoTip text="说明文字" />
 * ```
 *
 * 触发器走 `TooltipTrigger asChild`，**不额外包一层 DOM** —— 宫格那样一次渲染几千个
 * 格子的地方也不会多出节点。因此 `children` 必须是单个元素（或返回单个元素的函数）。
 *
 * 行为：悬停 / 聚焦即显；默认允许**点击固定**（方便选中文字），再点一次、`Esc`、点别处
 * 都会收起（Radix 的 tooltip 没有「固定」概念，这里用受控 open + 自己的 pinned 状态模拟）。
 * 滚动/缩放不再需要手动收起：Radix 会跟随触发器重新定位。
 */
import { isValidElement, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Info } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from './button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './tooltip'

export type TipSide = 'auto' | 'top' | 'bottom'
export type TipAlign = 'center' | 'start' | 'end'

export interface HoverTipProps {
  /** 气泡内容（可传受控节点）。 */
  content: ReactNode
  /** 单个触发器元素；传函数时按 `open` 渲染，可据此做选中态。 */
  children: ReactNode | ((state: { open: boolean }) => ReactNode)
  /** 追加到气泡外层的类名（例如 `text-center`）。 */
  tipClassName?: string
  maxWidth?: number
  /** 强制挂在上方 / 下方；默认按触发器上方空间自动选。 */
  side?: TipSide
  /** 气泡相对触发器的对齐方式，默认居中。 */
  align?: TipAlign
  /** 置为 true 时完全不接管（用于「该处暂时不需要说明」）。 */
  disabled?: boolean
  /** 是否允许点击固定，默认允许。 */
  pinnable?: boolean
}

export function HoverTip({
  content,
  children,
  tipClassName,
  maxWidth = 280,
  side = 'auto',
  align = 'center',
  disabled = false,
  pinnable = true,
}: HoverTipProps) {
  const [hovered, setHovered] = useState(false)
  const [pinned, setPinned] = useState(false)
  const triggerRef = useRef<HTMLElement | null>(null)
  const open = hovered || pinned

  const close = () => {
    setPinned(false)
    setHovered(false)
  }

  // Radix 的 tooltip 没有「点外部收起 / Esc 收起」的固定态，固定时自己挂监听。
  useEffect(() => {
    if (!pinned) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPinned(false)
        setHovered(false)
      }
    }
    const onPointerDown = (event: PointerEvent) => {
      const node = triggerRef.current
      if (node && (event.target === node || node.contains(event.target as Node))) return
      setPinned(false)
      setHovered(false)
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [pinned])

  const trigger = typeof children === 'function' ? children({ open }) : children

  if (disabled || !isValidElement(trigger)) return <>{trigger}</>

  return (
    <TooltipProvider delayDuration={0}>
      <Tooltip
        open={open}
        onOpenChange={(next) => {
          if (next) {
            setHovered(true)
            return
          }
          // 固定态下鼠标移开不该收起，等用户再点一次 / 点别处 / Esc。
          if (!pinned) setHovered(false)
        }}
      >
        <TooltipTrigger
          asChild
          ref={(node: HTMLElement | null) => {
            triggerRef.current = node
          }}
          {...(pinnable
            ? {
                onClick: () => {
                  if (pinned) {
                    close()
                    return
                  }
                  setPinned(true)
                },
              }
            : {})}
        >
          {trigger}
        </TooltipTrigger>
        <TooltipContent
          side={side === 'auto' ? undefined : side}
          align={align}
          sideOffset={8}
          className={cn(
            'pointer-events-none max-w-none text-left text-[11px] leading-relaxed',
            tipClassName,
          )}
          style={{ maxWidth }}
        >
          {content}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

export interface InfoTipProps {
  /** 说明文字。 */
  text: string
  /** 追加到 ⓘ 按钮的类名。 */
  className?: string
  /** 无障碍标签，默认「查看说明」。 */
  label?: string
  size?: number
}

/** ⓘ 说明角标：名称 / 标题后一枚小圆标，悬停或聚焦浮出说明。 */
export function InfoTip({ text, className, label = '查看说明', size = 12 }: InfoTipProps) {
  return (
    <HoverTip content={text}>
      {({ open }) => (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          // size-4 + rounded-full + border-0 把 Button 的 size-6 / rounded-lg / 1px 透明边框压回原来的
          // 16px 圆点（bg-clip-padding 下那圈边框会让底色缩进 1px）；悬停色留给 open 决定，
          // 否则 ghost 的 hover:text-foreground 会盖掉「展开中」的 primary。
          className={cn(
            'inline-flex size-4 shrink-0 items-center justify-center rounded-full border-0 transition-colors hover:bg-transparent hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring',
            open
              ? 'bg-primary/10 text-primary hover:text-primary'
              : 'bg-transparent text-muted-foreground hover:text-muted-foreground',
            className,
          )}
        >
          <Info size={size} strokeWidth={2} />
        </Button>
      )}
    </HoverTip>
  )
}
