import { ScrollArea } from '@/components/ui/scroll-area'
import type { ComponentType, HTMLAttributes, ReactNode } from 'react'
import React, { Children, isValidElement, useEffect, useRef, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import type { LucideIcon } from 'lucide-react'
import { Check, ChevronDown, Loader2, Maximize2, Star } from 'lucide-react'
import { EASE_OUT_EXPO } from '@/lib/ui/motion-presets'
import { Button } from '@/components/ui/button'
import { VerticalResizeHandle } from '@/components/ui/ResizeHandle'
import { cn } from '@/lib/utils'
import { LIBRARY_EMPTY_VALUE } from './format'

/**
 * 资源库右侧信息栏的共享设计语言。
 *
 * 云端资源库（PhotoInfoSidebar）与本地资源库（LocalAssetDetails /
 * LocalAssetBatchDetails）此前各自复制了同一套面板外壳、折叠区块、元数据行、
 * 操作按钮和状态胶囊，改动一边就会让两边视觉漂移。这里是这些结构的唯一实现。
 *
 * 边界：只负责结构与视觉，不含任何 i18n 与领域逻辑；所有文案由调用方传入，
 * 云端专属（分类编辑、重新分析主色）与本地专属（评分、标签、集合）的业务块
 * 仍留在各自组件内。
 */

/* 与资源库左侧栏视觉效果保持一致：固定 320px、bg-card/75 配合 backdrop-blur-md、轻描边、不带浮起阴影 */
const PANEL_BASE_CLASS =
  'hidden h-full w-[320px] shrink-0 flex-col border-l border-border/70 bg-card/75 backdrop-blur-md xl:flex'
/* ─── 面板外壳 ─── */

/**
 * 信息栏外壳：固定 320px、`xl` 以下隐藏。
 * 将内部 children 拆分为可滚动内容主体与固定的底栏 Footer，
 * 从根源上避免 sticky bottom-0 遮挡末尾内容导致截断的问题。
 * spread `...rest` 以保留 `data-local-library-guide` 等引导锚点属性。
 */
export function LibraryDetailsPanel({
  children,
  className,
  style,
  ...rest
}: HTMLAttributes<HTMLElement> & { children: ReactNode }) {
  const childArray = Children.toArray(children)
  const footerIndex = childArray.findIndex(
    (child) =>
      isValidElement(child) &&
      (child.type === LibraryDetailsFooter ||
        (child.type as { displayName?: string })?.displayName === 'LibraryDetailsFooter'),
  )

  let bodyChildren = childArray
  let footerChild: ReactNode = null

  if (footerIndex !== -1) {
    footerChild = childArray[footerIndex]
    bodyChildren = childArray.filter((_, idx) => idx !== footerIndex)
  }

  return (
    <aside
      {...rest}
      className={`${PANEL_BASE_CLASS} ${className ?? ''}`}
      style={{ ...style }}
    >
      <ScrollArea
        className="min-h-0 flex-1" contentClassName="space-y-0.5 pt-0.5 pb-1"

      >
        {bodyChildren}
      </ScrollArea>
      {footerChild}
    </aside>
  )
}

/** 未选中任何资产时的信息栏占位，保持与内容态相同的宽度与边框。 */
export function LibraryDetailsEmpty({
  icon: Icon,
  message,
  className,
  style,
  ...rest
}: HTMLAttributes<HTMLElement> & {
  /** lucide 图标，或任何只吃 `size` / `className` 的组件（如 `WechatIcon`）。 */
  icon: LucideIcon | ComponentType<{ size?: number | string; className?: string }>
  message: string
}) {
  return (
    <aside
      {...rest}
      className={`items-center justify-center px-8 ${PANEL_BASE_CLASS} ${className ?? ''}`}
      style={{ ...style }}
    >
      <span
        className="flex size-11 items-center justify-center rounded-2xl bg-secondary/80 text-muted-foreground/80 shadow-xs"
      >
        <Icon size={20} strokeWidth={1.5} />
      </span>
      <p className="mt-3.5 text-xs text-muted-foreground">
        {message}
      </p>
    </aside>
  )
}

/* ─── 折叠区块 ─── */

interface LibraryDetailsSectionProps {
  label: string
  icon: LucideIcon
  open: boolean
  onToggle: () => void
  /** 区块内条目数（本地标签/集合用），为 0 或 undefined 时不显示。 */
  count?: number
  /** 标题行右侧的额外操作（不参与折叠点击区域）。 */
  action?: ReactNode
  children: ReactNode
}

/**
 * 折叠区块：透明底轻量原生触发器 + 纯净语义图标 + 大写标题 + 数量角标 + 90°平滑旋转箭头。
 * 彻底消除原 Button ghost aria-expanded:bg-muted 产生的灰色气泡长条。
 */
export function LibraryDetailsSection({
  label,
  icon: Icon,
  open,
  onToggle,
  count,
  action,
  children,
}: LibraryDetailsSectionProps) {
  return (
    <section className="px-3.5 py-0.5">
      <div className="flex items-center justify-between gap-1">
        <button
          type="button"
          onClick={onToggle}
          className="group flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1.5 text-left transition-colors hover:bg-muted/50"
        >
          <span
            className={cn(
              "flex size-5 shrink-0 items-center justify-center rounded transition-colors",
              open
                ? "bg-primary/10 text-primary"
                : "text-muted-foreground/80 group-hover:text-foreground",
            )}
          >
            <Icon size={13} strokeWidth={1.9} />
          </span>
          <span className="min-w-0 flex-1 truncate text-xs font-semibold uppercase tracking-wider text-foreground/90">
            {label}
          </span>
          {count !== undefined && count > 0 && (
            <span className="shrink-0 rounded-full bg-secondary/80 px-1.5 py-0.5 text-[10px] font-medium leading-none tabular-nums text-muted-foreground">
              {count}
            </span>
          )}
          <ChevronDown
            size={13}
            className={cn(
              "shrink-0 text-muted-foreground/60 transition-transform duration-200 group-hover:text-foreground",
              open ? "rotate-0" : "-rotate-90",
            )}
          />
        </button>
        {action && (
          <div
            className="flex shrink-0 items-center pl-1"
            onClick={(e) => e.stopPropagation()}
          >
            {action}
          </div>
        )}
      </div>
      {open && <div className="px-1.5 pt-1.5 pb-2">{children}</div>}
    </section>
  )
}

/* ─── 元数据行 ─── */

/**
 * 元数据行：左侧小号大写标签，右侧值（`mono` 用于尺寸等等宽数字）。
 *
 * `card` 为「键在左、值在右」的单行微卡片，供两列网格使用，支持传入 className 控制跨列。
 */
export function LibraryMetaRow({
  label,
  value,
  mono,
  card,
  className,
}: {
  label: string
  value: string
  mono?: boolean
  card?: boolean
  className?: string
}) {
  if (card) {
    return (
      <div
        className={cn(
          "flex min-w-0 items-baseline justify-between gap-2 rounded-md border border-border/40 bg-secondary/35 px-2.5 py-1.5 transition-colors hover:bg-secondary/50",
          className,
        )}
      >
        {/* 键在左、值在右，两者都只占一行：卡片高度固定，两列网格不会因为某个长值被撑成两行。 */}
        <span
          className="max-w-[55%] shrink-0 truncate whitespace-nowrap text-[10px] font-medium uppercase tracking-wider text-muted-foreground/80"
          title={label}
        >
          {label}
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-right text-[11px] font-semibold tracking-tight text-foreground",
            mono && "font-mono tabular-nums",
          )}
          title={value}
        >
          {value}
        </span>
      </div>
    )
  }
  return (
    <div className={cn("flex items-baseline justify-between gap-3 py-1", className)}>
      <span className="shrink-0 text-[10px] font-medium uppercase tracking-wider text-muted-foreground/80">
        {label}
      </span>
      <span
        className={cn(
          "min-w-0 truncate text-right text-[11px] font-medium text-foreground",
          mono && "font-mono tabular-nums",
        )}
        title={value}
      >
        {value}
      </span>
    </div>
  )
}

/* ─── 键值行网格（参考稿 .kv） ─── */

/**
 * 基本信息列表：**一行一对 key-value**，键在左、值在右，单列排布。
 *
 * 本地 / 云端 / 微信三处信息栏的「基本信息」共用这一份，字段数量不同也不影响行高；
 * 两侧都用 `truncate` 只占一行 —— 值太长时省略（悬停看全称），键不超过 52% 宽，
 * 免得某个长键把值挤没。想用两列网格的短参数组仍走 `LibraryMetaRow card`。
 */
export function LibraryMetaList({
  items,
  className,
}: {
  items: {
    key?: string
    label: string
    /** 键右侧的小控件（如数据来源说明 / 帮助入口），不占行尾操作槽。 */
    labelAction?: ReactNode
    value: string
    mono?: boolean
    /** 行尾操作槽（按钮等）；「点击值复制」优先用下面的 `onValueClick`，不必再放图标。 */
    action?: ReactNode
    /** 点击值本身即复制：值变成可点文本，不再单独摆复制图标。 */
    onValueClick?: () => void
    /** 悬停提示（如「点击复制」）。 */
    valueHint?: string
    /** 刚复制过：值短暂高亮，替代图标式反馈。 */
    valueCopied?: boolean
  }[]
  className?: string
}) {
  return (
    <div className={cn('space-y-0.5', className)}>
      {items.map((item, index) => {
        const valueClass = cn(
          'min-w-0 flex-1 truncate text-right text-[11px] font-semibold tracking-tight text-foreground',
          item.mono && 'font-mono tabular-nums',
        )
        return (
          <div
            key={item.key ?? `${item.label}-${index}`}
            className="flex min-w-0 items-center justify-between gap-3 rounded-md px-1 py-1 transition-colors hover:bg-secondary/40"
          >
            <span className="flex min-w-0 max-w-[52%] shrink-0 items-center gap-1">
              <span
                className="truncate whitespace-nowrap text-[10px] font-medium uppercase tracking-wider text-muted-foreground/80"
                title={item.label}
              >
                {item.label}
              </span>
              {item.labelAction}
            </span>
            {item.onValueClick ? (
              <button
                type="button"
                onClick={item.onValueClick}
                title={item.valueHint ?? item.value}
                className={cn(
                  valueClass,
                  'cursor-copy bg-transparent p-0 text-right transition-colors hover:text-primary',
                  item.valueCopied && 'text-primary',
                )}
              >
                {item.value}
              </button>
            ) : (
              <span className={valueClass} title={item.value}>
                {item.value}
              </span>
            )}
            {/* 行尾操作（上传 / 查看云端）：占位固定，值让出宽度时仍保持单行。 */}
            {item.action && <span className="flex shrink-0 items-center">{item.action}</span>}
          </div>
        )
      })}
    </div>
  )
}

/**
 * 参考稿「基本信息」用的键值行网格：固定 76px 标签列 + 值列，值左对齐、
 * 超长省略。与两列卡片网格（`LibraryMetaRow card`）互补——逐行字段用这个，
 * 短参数组用卡片。
 */
export function LibraryKvList({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <dl
      className={`grid grid-cols-[76px_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5 ${className ?? ''}`}
    >
      {children}
    </dl>
  )
}

/**
 * 键值行：`LibraryKvList` 的一个 dt/dd 对。`action`（复制按钮等）挂在值右侧，
 * 由调用方控制显隐（参考稿是 hover 时浮现）。
 */
export function LibraryKvItem({
  label,
  value,
  mono,
  action,
}: {
  label: string
  value: ReactNode
  mono?: boolean
  action?: ReactNode
}) {
  return (
    <>
      <dt className="text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
        {label}
      </dt>
      <dd className="group/kv flex min-w-0 items-center gap-1.5">
        <span
          className={`min-w-0 flex-1 truncate text-[11px] ${mono ? 'font-mono tabular-nums' : ''}`}
          title={typeof value === 'string' ? value : undefined}
          style={{ color: 'var(--foreground)' }}
        >
          {value}
        </span>
        {action && <span className="flex shrink-0 items-center">{action}</span>}
      </dd>
    </>
  )
}

/* ─── 带标签的字段块 ─── */

/**
 * 带标签的字段块：标签行（可带右侧操作，如「重新分析」/「复制」）+ 内容。
 * 主色条、路径、资源地址等成组字段都用它对齐两端的标签样式。
 */
export function LibraryFieldBlock({
  label,
  action,
  children,
  className,
}: {
  label: string
  action?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <div className={cn("mt-2.5 first:mt-1", className)}>
      <div className="mb-1 flex items-center justify-between gap-2 px-0.5">
        <p className="min-w-0 truncate text-[10px] font-medium uppercase tracking-wider text-muted-foreground/80">
          {label}
        </p>
        {action && <div className="flex shrink-0 items-center">{action}</div>}
      </div>
      {children}
    </div>
  )
}

/** 只读等宽文本框：路径、URL 等长值统一使用。 */
export function LibraryMonoValue({ value }: { value: string }) {
  return (
    <p
      className="break-all rounded-md border border-border/40 bg-secondary/35 px-2.5 py-1.5 font-mono text-[11px] leading-relaxed text-foreground/90 select-all transition-colors hover:bg-secondary/50"
    >
      {value || LIBRARY_EMPTY_VALUE}
    </p>
  )
}

/* ─── 主色条 ─── */

/**
 * 按色块自身亮度选对勾颜色：浅色块上用深色对勾，避免白对勾落在白/浅色块上看不见。
 * 只解析 `#RGB` / `#RRGGBB`；其它写法（`rgb()`、颜色名…）保守返回白色，
 * 由调用处的深色投影保证可读性。
 */
function checkIconColor(color: string): string {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())
  if (!match) return '#FFFFFF'
  const hex = match[1].length === 3 ? match[1].replace(/(.)/g, '$1$1') : match[1]
  const [r, g, b] = [0, 2, 4].map((offset) => {
    const channel = parseInt(hex.slice(offset, offset + 2), 16) / 255
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return luminance > 0.45 ? '#111827' : '#FFFFFF'
}

/**
 * 主色条：等宽色块拼接成一条。传入 `onSelect` 时色块可点击（复制色值），
 * 点击后在该色块上弹出对勾并在 `feedbackMs` 后淡出——用色块自身的动效反馈替代
 * 信息栏里的文字提示，不占额外高度。
 */
export function LibraryColorStrip({
  colors,
  onSelect,
  feedbackMs = 1000,
}: {
  colors: string[]
  onSelect?: (color: string) => void
  /** 对勾反馈的停留时长（ms），默认 1s。 */
  feedbackMs?: number
}) {
  const reduceMotion = useReducedMotion()
  const [check, setCheck] = useState<{ index: number; seq: number } | null>(null)
  const seqRef = useRef(0)
  const timerRef = useRef<number | null>(null)

  /* 卸载时清掉计时器，避免在已移除的节点上 setState。 */
  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    },
    [],
  )

  const handleSelect = (color: string, index: number) => {
    onSelect?.(color)
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    /* seq 递增使同一个色块被连点也能重播对勾动效（key 变化 → 重新挂载）。 */
    seqRef.current += 1
    setCheck({ index, seq: seqRef.current })
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      setCheck(null)
    }, feedbackMs)
  }

  return (
    <div
      className="flex h-7 min-w-0 flex-1 overflow-hidden rounded-lg"
      style={{ border: '1px solid color-mix(in srgb, var(--border) 60%, transparent)' }}
    >
      {colors.map((color, index) =>
        onSelect ? (
          <Button
            key={`${color}-${index}`}
            type="button"
            variant="ghost"
            title={color}
            onClick={() => handleSelect(color, index)}
            className="relative h-full min-w-0 flex-1 rounded-none transition-opacity hover:opacity-80"
            style={{ backgroundColor: color }}
          >
            {check?.index === index && (
              <motion.span
                key={check.seq}
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 flex items-center justify-center"
                initial={{ opacity: 0, scale: 0.6 }}
                animate={
                  reduceMotion
                    ? { opacity: 1, scale: 1 }
                    : { opacity: [0, 1, 1, 1, 0], scale: [0.6, 1.12, 1, 1, 1] }
                }
                transition={
                  reduceMotion
                    ? { duration: 0 }
                    : { duration: 1, times: [0, 0.22, 0.38, 0.78, 1], ease: EASE_OUT_EXPO }
                }
              >
                <Check
                  size={13}
                  strokeWidth={3.2}
                  style={{
                    color: checkIconColor(color),
                    filter: 'drop-shadow(0 0 1.5px rgba(0, 0, 0, 0.55)) drop-shadow(0 0 3px rgba(0, 0, 0, 0.28))',
                  }}
                />
              </motion.span>
            )}
          </Button>
        ) : (
          <span
            key={`${color}-${index}`}
            title={color}
            className="min-w-0 flex-1"
            style={{ backgroundColor: color }}
          />
        ),
      )}
    </div>
  )
}

/* ─── 云端同步状态卡片 ─── */

/**
 * 云端同步状态卡片：图标方块 + 粗体标题 + 等宽路径副标题 + 尾部操作。
 *
 * 对应参考稿（desktop-library-ui.html）信息栏里预览卡片下方的 `.sync` 区块：
 * 云端显示「S3 · 已同步 + 路径」，本地显示「已上传到云端 / 未上传 + 上传按钮」。
 * `ok` 表示已同步态（图标方块用主色底），默认态为中性灰底（未上传）。
 * `trailing` 由调用方传入（状态徽标 / 下载按钮 / 上传按钮等），不参与布局对齐以外的样式。
 */
export function LibraryDetailsSyncCard({
  icon: Icon,
  title,
  subtitle,
  ok = false,
  trailing,
}: {
  icon: LibraryStatusIcon
  title: string
  subtitle?: string
  ok?: boolean
  trailing?: ReactNode
}) {
  return (
    <div
      className={cn(
        "mx-3.5 my-2 flex items-center gap-2.5 rounded-lg border px-3 py-2 transition-colors",
        ok
          ? "border-primary/20 bg-primary/5"
          : "border-border/60 bg-secondary/35",
      )}
    >
      <span
        className={cn(
          "flex size-7 shrink-0 items-center justify-center rounded-md transition-colors",
          ok
            ? "bg-primary/15 text-primary"
            : "bg-secondary text-muted-foreground",
        )}
      >
        <Icon size={14} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs font-semibold leading-tight text-foreground">
          {title}
        </span>
        {subtitle && (
          <span
            className="mt-0.5 block truncate font-mono text-[10px] leading-tight text-muted-foreground/80"
            title={subtitle}
          >
            {subtitle}
          </span>
        )}
      </span>
      {trailing && <div className="flex shrink-0 items-center">{trailing}</div>}
    </div>
  )
}

/* ─── 快捷操作行（参考稿 .quick） ─── */

/**
 * 参考稿信息栏标题卡片下方的快捷操作行骨架：
 * `[收藏 ♥] [★×5] [颜色圆点]`，单行排布。
 * 云端与本地可用的标记不同，但按钮规格在这里统一，保证两侧视觉一致；
 * 调用方按骨架顺序拼装即可（云端的可见性开关放在标题行行尾，不占这一行）。
 */

/** 快捷标记按钮：轻量图标按钮，激活时浅色底、图标着色。 */
export function LibraryQuickMark({
  icon: Icon,
  active,
  onClick,
  title,
  filled = true,
  danger = false,
}: {
  icon: ComponentType<{
    size?: number | string
    fill?: string
    strokeWidth?: number | string
  }>
  active: boolean
  onClick: () => void
  title: string
  /** 激活时是否填充图标（♥/★ 填充；眼睛类线性图标传 false）。 */
  filled?: boolean
  /** 激活态用危险色（隐藏），默认前景色（收藏/精选）。 */
  danger?: boolean
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "flex size-7 shrink-0 items-center justify-center rounded-md transition-all duration-150",
        active
          ? danger
            ? "bg-destructive/15 text-destructive"
            : "bg-primary/15 text-primary"
          : "text-muted-foreground/80 hover:bg-muted hover:text-foreground",
      )}
    >
      <Icon
        size={14}
        fill={filled && active ? "currentColor" : "none"}
        {...(filled ? { strokeWidth: active ? 2 : 1.6 } : {})}
      />
    </button>
  )
}

/** 五星评分：点同星清零，悬停预览；激活星用前景色（参考稿 .stars）。 */
export function LibraryQuickStars({
  value,
  onChange,
  label,
}: {
  value: number
  onChange: (value: number) => void
  label: string
}) {
  const [hover, setHover] = useState(0)
  return (
    <div className="flex items-center gap-0.5" role="group" aria-label={label}>
      {[1, 2, 3, 4, 5].map((star) => {
        const active = star <= (hover || value)
        return (
          <Button
            key={star}
            type="button"
            variant="ghost"
            size="icon-xs"
            title={`${label}: ${star}`}
            aria-label={`${label}: ${star}`}
            onMouseEnter={() => setHover(star)}
            onMouseLeave={() => setHover(0)}
            onClick={() => onChange(value === star ? 0 : star)}
            className="rounded p-0.5 transition-transform hover:scale-110"
          >
            <Star
              size={13}
              fill={active ? 'currentColor' : 'none'}
              strokeWidth={active ? 2 : 1.6}
              style={{
                color: active ? 'var(--primary)' : 'color-mix(in srgb, var(--border) 80%, var(--muted-foreground))',
                transition: 'all 0.12s ease',
              }}
            />
          </Button>
        )
      })}
    </div>
  )
}

/** 颜色标记圆点：未选半透明、选中带描边环，点当前色 = 取消（参考稿 .labels）。 */
export function LibraryQuickDots({
  colors,
  value,
  onChange,
  label,
}: {
  colors: Array<{ value: string, bg: string, label: string }>
  value?: string
  onChange: (value: string) => void
  label: string
}) {
  return (
    <div className="flex items-center gap-1" role="group" aria-label={label}>
      {colors.map((swatch) => {
        const selected = value === swatch.value
        return (
          <Button
            key={swatch.value}
            type="button"
            variant="ghost"
            size="icon-xs"
            title={`${label}: ${swatch.label}`}
            aria-label={`${label}: ${swatch.label}`}
            aria-pressed={selected}
            onClick={() => onChange(selected ? '' : swatch.value)}
            className="size-3.5 shrink-0 rounded-full transition-all hover:scale-110"
            style={{
              backgroundColor: swatch.bg,
              opacity: selected ? 1 : 0.35,
              boxShadow: selected
                ? '0 0 0 2px var(--background), 0 0 0 3.5px var(--foreground)'
                : 'none',
            }}
          />
        )
      })}
    </div>
  )
}

/* ─── 状态胶囊 ─── */

export type LibraryStatusTone = 'neutral' | 'success' | 'warning' | 'danger'

const STATUS_TONE_STYLE: Record<LibraryStatusTone, { color: string, backgroundColor: string }> = {
  neutral: { color: 'var(--muted-foreground)', backgroundColor: 'var(--secondary)' },
  success: { color: '#16A34A', backgroundColor: 'color-mix(in srgb, #22C55E 10%, transparent)' },
  warning: { color: '#B45309', backgroundColor: 'color-mix(in srgb, #F59E0B 12%, transparent)' },
  danger: {
    color: 'var(--destructive)',
    backgroundColor: 'color-mix(in srgb, var(--destructive) 10%, transparent)',
  },
}

/**
 * 胶囊图标：除 lucide 图标外，本地信息栏的上传状态用的是项目自有 SVG
 * （`CloudIcon` / `CloudOffIcon`），两者都只需要 `size`，所以这里放宽到「接受
 * size 的组件」，免得本地为了云图标再复制一份胶囊样式。
 */
type LibraryStatusIcon = ComponentType<{ size?: number | string, fill?: string }>

/**
 * 状态胶囊：标记工具栏右侧的「已上传 / 未上传 / 已隐藏 / 精选」等状态。
 * 传入 `onClick` 时渲染为可点击按钮（本地已上传可查看云端信息）。
 */
export function LibraryStatusPill({
  icon: Icon,
  label,
  tone = 'neutral',
  onClick,
  title,
}: {
  icon: LibraryStatusIcon
  label: string
  tone?: LibraryStatusTone
  onClick?: () => void
  title?: string
}) {
  const className = 'ml-auto flex items-center gap-1 rounded-full px-2 py-0.5 text-[9px] font-medium'
  // 只在需要时传 fill：显式传 undefined 会覆盖自有 SVG 自带的 fill="none"。
  const content = (
    <>
      <Icon size={9} {...(tone === 'warning' ? { fill: 'currentColor' } : {})} />
      {label}
    </>
  )
  if (!onClick) {
    return (
      <span className={className} style={STATUS_TONE_STYLE[tone]} title={title}>
        {content}
      </span>
    )
  }
  return (
    <Button
      type="button"
      variant="ghost"
      onClick={onClick}
      title={title ?? label}
      className={`${className} h-auto transition-opacity hover:opacity-80 [&_svg:not([class*='size-'])]:size-[9px]`}
      style={STATUS_TONE_STYLE[tone]}
    >
      {content}
    </Button>
  )
}

/* ─── 操作按钮 ─── */

/**
 * 信息栏底部操作按钮：默认描边、`primary` 实心、`destructive` 危险色。
 * `loading` 只让图标旋转，不改变文案，避免底部操作区高度跳动。
 * `compact` 用于贴底操作区与删除等图标按钮并排的场景：更小的字号与内边距、
 * 文案不换行，保证单行按钮高度一致（参考稿 `.ins-foot .btn.sm`）。
 */
export function LibraryDetailsAction({
  icon: Icon,
  label,
  onClick,
  primary,
  destructive,
  disabled,
  loading,
  compact,
}: {
  icon: LucideIcon
  label: string
  onClick: () => void
  primary?: boolean
  destructive?: boolean
  disabled?: boolean
  loading?: boolean
  compact?: boolean
}) {
  const sizing = compact
    ? 'gap-1.5 px-2 h-7.5 text-[11px] whitespace-nowrap'
    : 'gap-2 px-3 h-8.5 text-xs'
  if (primary) {
    return (
      <Button
        type="button"
        onClick={onClick}
        disabled={disabled}
        title={label}
        className={cn(
          "flex min-w-0 w-full items-center justify-center rounded-lg font-semibold shadow-xs transition-all",
          sizing,
        )}
      >
        <Icon size={13} className={cn("shrink-0", loading && "animate-spin")} />
        <span className="min-w-0 truncate">{label}</span>
      </Button>
    )
  }
  return (
    <Button
      type="button"
      variant="ghost"
      onClick={onClick}
      disabled={disabled}
      title={label}
      className={cn(
        "flex min-w-0 w-full items-center justify-center rounded-lg border font-medium transition-all",
        sizing,
        destructive
          ? "border-destructive/25 text-destructive bg-destructive/5 hover:bg-destructive/10"
          : "border-border/60 bg-background/50 text-foreground hover:bg-secondary/70 hover:border-border/80",
      )}
    >
      <Icon size={13} className={cn("shrink-0", loading && "animate-spin")} />
      <span className="min-w-0 truncate">{label}</span>
    </Button>
  )
}

/* ─── 预览缩略图 ─── */

interface LibraryDetailsPreviewProps {
  /** 点击打开大图预览；不可预览（缺失/回收站/生成中）时传 disabled。 */
  onOpen: () => void
  disabled?: boolean
  title?: string
  /** 打开大图的悬浮提示文案，用于 aria-label。 */
  openLabel?: string
  /**
   * 覆盖预览框的宽高比（默认 4:3）。资源库信息栏用更扁的 3:2，
   * 把省下来的高度让给下面的字段；包着自带比例的缩略图（如微信素材）时保持默认。
   */
  className?: string
  /** 图像或占位内容。 */
  children: ReactNode
}

/**
 * 信息栏顶部预览缩略图：4:3 微圆角框 + 右下角放大按钮，点击进入大图预览。
 */
export function LibraryDetailsPreview({
  onOpen,
  disabled = false,
  title,
  openLabel,
  className,
  children,
}: LibraryDetailsPreviewProps) {
  return (
    <button
      type="button"
      onClick={onOpen}
      disabled={disabled}
      title={title}
      aria-label={openLabel ?? title}
      className={`group relative flex w-full items-center justify-center overflow-hidden rounded-lg border border-border/40 bg-muted/20 transition-all hover:border-border/70 ${className ?? 'aspect-[4/3]'}`}
    >
      {children}

      {!disabled && (
        <span
          className="absolute bottom-2 right-2 flex size-6 items-center justify-center rounded-md border border-border/60 bg-background/90 text-foreground opacity-0 shadow-xs transition-opacity group-hover:opacity-100"
        >
          <Maximize2 size={12} />
        </span>
      )}
    </button>
  )
}

/* ─── 顶部合并卡片 ─── */

interface LibraryDetailsHeaderProps {
  /** 预览图区域，通常是一个 `LibraryDetailsPreview`。 */
  preview?: ReactNode
  /** 标题区域（标题、ID、分类/胶卷等标识信息）。 */
  title?: ReactNode
  /** 标记工具条区域（精选 / 评分 / 颜色等标记按钮与状态胶囊）。 */
  marks?: ReactNode
}

/**
 * 信息栏顶部：预览图 + 标题，标记工具条作为通栏一行接在下方。
 */
export function LibraryDetailsHeader({ preview, title, marks }: LibraryDetailsHeaderProps) {
  return (
    <>
      {(preview || title) && (
        <div className="px-3.5 pt-3 pb-2">
          {preview}
          {preview && title && <div className="mt-2.5">{title}</div>}
          {!preview && title}
        </div>
      )}
      {marks && (
        <div className="flex items-center px-3.5 pb-2">
          <div className="w-full min-w-0">{marks}</div>
        </div>
      )}
    </>
  )
}

/* ─── 贴底操作区（参考稿 .ins-foot） ─── */

/** `LibraryDetailsFooter` 的可拖拽高度配置，由调用方把 `usePanelHeight` 直接透传进来。 */
export interface LibraryDetailsFooterResize {
  /** 当前渲染高度（拖动中为实时值）。 */
  height: number
  min: number
  max: number
  /** 双击手柄恢复的高度。 */
  defaultHeight: number
  /** 手柄的无障碍名称，如「调整描述区高度」。 */
  label: string
  onPreview: (height: number | null) => void
  onCommit: (height: number) => void
}

/**
 * 信息栏底部操作区：由 LibraryDetailsPanel 统一收纳为固定贴底结构，
 * 内容超出时在上方滚动，永远不发生遮挡。
 *
 * 传入 `resize` 时这块区域变成可拖动高度的面板：顶边出现一条横向拖动手柄，
 * 内容按 flex 列排布，调用方可以让其中一块（如描述输入框）占满剩余高度。
 */
export function LibraryDetailsFooter({
  children,
  resize,
}: {
  children: ReactNode
  resize?: LibraryDetailsFooterResize
}) {
  if (!resize) {
    return (
      <div className="shrink-0 border-t border-border/60 bg-card/90 backdrop-blur-md px-3.5 py-2.5">
        {children}
      </div>
    )
  }
  return (
    <div
      className="relative flex shrink-0 flex-col border-t border-border/60 bg-card/90 backdrop-blur-md"
      style={{ height: resize.height }}
    >
      <VerticalResizeHandle
        edge="top"
        height={resize.height}
        min={resize.min}
        max={resize.max}
        defaultHeight={resize.defaultHeight}
        label={resize.label}
        onPreview={resize.onPreview}
        onCommit={resize.onCommit}
        className="absolute inset-x-0 -top-[3px] h-[6px] rounded-none"
      />
      {/* 拖到最矮时（失联 / 回收站这类两行按钮的形态）内容可能超出，兜底内部滚动而不是被裁掉。 */}
      <ScrollArea className="min-h-0 flex-1" contentClassName="flex flex-col px-3.5 py-2.5">
        {children}
      </ScrollArea>
    </div>
  )
}
LibraryDetailsFooter.displayName = 'LibraryDetailsFooter'

/** 自动保存提示：本地信息栏在原位编辑后显示，云端批量操作也可复用。 */
export function LibrarySavingHint({ label }: { label: string }) {
  return (
    <p
      className="mt-1.5 flex items-center gap-1 text-[9px]"
      style={{ color: 'var(--muted-foreground)' }}
    >
      <Loader2 size={9} className="animate-spin" />
      {label}
    </p>
  )
}
