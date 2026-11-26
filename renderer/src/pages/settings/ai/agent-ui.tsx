/**
 * Agent 设置页专用视觉原子（AgentProfiles.tsx 独占使用）。
 *
 * 为什么不放进 `pages/settings/shared.tsx`：那边的 `Section` / `Field` 还被模型源、
 * 存储等标签页消费，改它会波及其它页面（见 tasks/10-06-desktop-agent-settings-ui/design.md 的 Boundary）。
 *
 * 两条硬约束：
 * 1. 一律不挂 `.desktop-settings-section` —— 这里的卡片自带卡面，再套一层会重复描边。
 * 2. 一律不用 `backdrop-filter` —— 面板背后就是设置页的不透明底，模糊纯色读不出
 *    差别，却要为此多建一层离屏渲染面，正是打开设置那一下闪帧的来源。
 *
 * 所有颜色由 token 与 color-mix 派生，保证 7 套浅色配色（silver/kodak/fuji/agfa/
 * ilford/polaroid/sakura）与深色金色都可读。
 */
import { useId, useState } from 'react'
import type { CSSProperties, ComponentType, ReactNode } from 'react'
import type { AgentBackendGlyph } from '@/components/ai/agent-backend'
import { Check, ChevronDown, ChevronRight } from 'lucide-react'
import { InfoTip } from '@/components/ui/HoverTip'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Button } from '@/components/ui/button'

export type Tone = 'neutral' | 'primary' | 'success' | 'warning' | 'danger'

/** 语义色：文字/图标用。绿色与琥珀色沿用 shared.tsx 的 STATUS_COLORS，保持整页一致。 */
const TONE_FG: Record<Tone, string> = {
  neutral: 'var(--muted-foreground)',
  primary: 'var(--primary)',
  success: '#4f9d69',
  warning: '#b45309',
  danger: 'var(--destructive)',
}

/** 语义色：底纹用。永远带透明度，避免在深浅两套主题下压死背景。 */
const TONE_TINT: Record<Tone, string> = {
  neutral: 'var(--muted)',
  primary: 'color-mix(in srgb, var(--primary) 12%, transparent)',
  success: 'color-mix(in srgb, #4f9d69 14%, transparent)',
  warning: 'color-mix(in srgb, #f59e0b 16%, transparent)',
  danger: 'color-mix(in srgb, var(--destructive) 12%, transparent)',
}

const HAIRLINE = 'color-mix(in srgb, var(--border) 70%, transparent)'
const HAIRLINE_STRONG = 'color-mix(in srgb, var(--border) 90%, transparent)'

/**
 * Row 之间的发丝分隔线。必须写成 Tailwind 类而不是 inline style：
 * `last:border-b-0` 要靠 `:last-child` 提升特异性才能盖掉 `border-b`，
 * 而 inline style 会无条件胜出、把最后一行的分隔线也画出来。
 */
const ROW_DIVIDER =
  'border-b border-b-[color:color-mix(in_srgb,var(--border)_70%,transparent)] last:border-b-0'

/* ------------------------------------------------------------------ 原子 */

export function IconTile({
  icon: Icon,
  size = 'md',
  tone = 'neutral',
  active = false,
}: {
  // lucide 图标与品牌图标（components/icons/*）都能放进来：品牌图标用 currentColor
  // 单色绘制，只吃 size，多出来的 strokeWidth 对它是无害的 SVG 属性。
  icon: ComponentType<{ size?: number | string; strokeWidth?: number | string; className?: string }>
  size?: 'sm' | 'md' | 'lg'
  tone?: Tone
  active?: boolean
}) {
  const box = size === 'sm' ? 26 : size === 'lg' ? 42 : 32
  const glyph = size === 'sm' ? 14 : size === 'lg' ? 20 : 16
  const radius = size === 'lg' ? 12 : size === 'sm' ? 8 : 10
  return (
    <span
      className="flex shrink-0 items-center justify-center"
      style={{
        width: box,
        height: box,
        borderRadius: radius,
        backgroundColor: active ? TONE_TINT.primary : TONE_TINT[tone],
        backgroundImage: active
          ? 'linear-gradient(160deg, color-mix(in srgb, var(--primary) 26%, transparent), color-mix(in srgb, var(--primary) 6%, transparent))'
          : undefined,
        color: active ? 'var(--primary)' : TONE_FG[tone],
        border: '1px solid color-mix(in srgb, currentColor 20%, transparent)',
        boxShadow: 'inset 0 1px 0 rgb(255 255 255 / 0.06)',
      }}
    >
      <Icon size={glyph} strokeWidth={1.9} />
    </span>
  )
}

export function Chip({
  children,
  tone = 'neutral',
  icon: Icon,
}: {
  children: ReactNode
  tone?: Tone
  icon?: AgentBackendGlyph
}) {
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium leading-4"
      style={{
        backgroundColor: TONE_TINT[tone],
        color: TONE_FG[tone],
        border: '1px solid color-mix(in srgb, currentColor 24%, transparent)',
      }}
    >
      {Icon ? <Icon size={10} strokeWidth={2.2} /> : null}
      {children}
    </span>
  )
}

/**
 * 内联的 ⓘ：hover / 键盘聚焦时用浮窗显示说明，不占版面。
 * 实现已抽到公共原子 `@/components/ui/HoverTip` —— 同一效果原先在首页活动图、
 * 向量详情宫格、左栏管理角标等处各写了一份，现在统一走那里。
 */
export function Hint({ text, className }: { text: string; className?: string }) {
  return <InfoTip text={text} className={className} />
}

export function Toggle({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean
  onChange: (next: boolean) => void
  label: string
  disabled?: boolean
}) {
  const id = useId()
  return (
    <div
      className="inline-flex select-none items-center gap-2"
      style={{ opacity: disabled ? 0.5 : 1, cursor: disabled ? 'not-allowed' : 'pointer' }}
    >
      <Switch
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={next => onChange(next)}
        aria-label={label}
      />
      <Label
        htmlFor={id}
        className="text-[11px] font-normal leading-none"
        style={{ color: 'var(--muted-foreground)', cursor: disabled ? 'not-allowed' : 'pointer' }}
      >
        {label}
      </Label>
    </div>
  )
}

/** 卡片：图标块 + 标题（可挂 ⓘ）+ 副标题 + 右侧动作 + 内容行。 */
export function Panel({
  icon,
  title,
  subtitle,
  hint,
  action,
  children,
  className,
}: {
  icon: AgentBackendGlyph
  title: string
  subtitle?: string
  hint?: string
  action?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section
      className={`overflow-hidden rounded-xl border ${className ?? ''}`}
      style={{
        borderColor: HAIRLINE_STRONG,
        backgroundColor: 'var(--card)',
        backgroundImage:
          'linear-gradient(180deg, color-mix(in srgb, var(--primary) 4%, transparent), transparent 88px)',
      }}
    >
      <header className="flex items-start gap-3 px-4 pb-3 pt-3.5">
        <IconTile icon={icon} tone="primary" />
        <div className="min-w-0 flex-1 pt-1">
          <div className="flex items-center gap-1.5">
            <h3 className="truncate text-[13px] font-semibold" style={{ color: 'var(--foreground)' }}>
              {title}
            </h3>
            {hint ? <InfoTip text={hint} /> : null}
          </div>
          {subtitle ? (
            <p className="mt-0.5 text-[11px] leading-4" style={{ color: 'var(--muted-foreground)' }}>
              {subtitle}
            </p>
          ) : null}
        </div>
        {action ? <div className="flex shrink-0 items-center gap-2 pt-0.5">{action}</div> : null}
      </header>
      <div className="px-4 pb-4">{children}</div>
    </section>
  )
}

/** 一行字段：标签（可挂 ⓘ）+ 右侧 meta + 控件 + 展开后的说明。 */
export function Row({
  label,
  hint,
  meta,
  children,
  className,
  align = 'stack',
  flush = false,
}: {
  label: string
  hint?: string
  meta?: ReactNode
  children: ReactNode
  className?: string
  align?: 'stack' | 'inline'
  /** 放进 `RowGrid` 时置 true：栅格自己负责留白，行内再画分隔线会和相邻列对不齐。 */
  flush?: boolean
}) {
  return (
    <div className={`py-3 first:pt-1 last:pb-0 ${flush ? '' : ROW_DIVIDER} ${className ?? ''}`}>
      <div className="mb-1.5 flex items-center gap-1.5">
        <span className="text-[12px] font-medium" style={{ color: 'var(--foreground)' }}>
          {label}
        </span>
        {hint ? <InfoTip text={hint} /> : null}
        {meta ? (
          <span className="ml-auto shrink-0 text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
            {meta}
          </span>
        ) : null}
      </div>
      {align === 'inline' ? (
        <div className="flex items-center gap-2">{children}</div>
      ) : (
        children
      )}
    </div>
  )
}

/**
 * 字段栅格：把两个短标量字段并排（对标模型源页「连接」区块的两列栅格）。
 * 栅格内的 `Row` 传 `flush` 去掉行间分隔线，留白由 `gap-x` 承担；
 * 只有一个字段时仍占半栏，避免同一个面板里出现 1450px 宽的数字输入框。
 */
export function RowGrid({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={`grid gap-x-5 sm:grid-cols-2 ${className ?? ''}`}>{children}</div>
}

export interface ChoiceOption<T extends string = string> {
  value: T
  label: string
  description?: string
  icon?: AgentBackendGlyph
}

/**
 * 分段卡片选择器。刻意不用原生 `<select>`：后端与权限是这页最重的两个决定，
 * 选项要连着说明一起常显，而不是收进一个 8px 高的下拉里。
 */
export function Choice<T extends string>({
  value,
  options,
  onChange,
  columns,
  ariaLabel,
}: {
  value: T
  options: ChoiceOption<T>[]
  onChange: (next: T) => void
  columns?: number
  ariaLabel: string
}) {
  // 4 个选项按 3 列铺会剩一个孤格，所以 4 个时改成 2×2；
  // 列数交给 Tailwind 断点而不是 inline gridTemplateColumns —— 窄窗口一律单列。
  const cols = columns ?? (options.length === 4 ? 2 : Math.min(options.length, 3))
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={`grid grid-cols-1 gap-2 ${cols >= 3 ? 'sm:grid-cols-2 xl:grid-cols-3' : 'sm:grid-cols-2'}`}
    >
      {options.map(option => {
        const selected = option.value === value
        const Icon = option.icon
        return (
          <Button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(option.value)}
            variant="outline"
            className="flex h-auto min-w-0 flex-col items-start justify-start gap-1 rounded-lg px-2.5 py-2 text-left font-normal"
            style={{
              borderColor: selected
                ? 'color-mix(in srgb, var(--primary) 60%, transparent)'
                : HAIRLINE_STRONG,
              backgroundColor: selected
                ? 'color-mix(in srgb, var(--primary) 10%, transparent)'
                : 'var(--background)',
              boxShadow: selected
                ? '0 0 0 1px color-mix(in srgb, var(--primary) 28%, transparent)'
                : 'none',
            }}
          >
            <span className="flex w-full min-w-0 items-center gap-1.5">
              {Icon ? (
                <Icon
                  size={13}
                  strokeWidth={2}
                  style={{ color: selected ? 'var(--primary)' : 'var(--muted-foreground)' }}
                />
              ) : null}
              <span
                className="truncate text-[12px] font-medium"
                style={{ color: selected ? 'var(--primary)' : 'var(--foreground)' }}
              >
                {option.label}
              </span>
              {selected ? (
                <Check size={12} strokeWidth={2.5} className="ml-auto shrink-0" style={{ color: 'var(--primary)' }} />
              ) : null}
            </span>
            {option.description ? (
              <span className="text-[10px] leading-4" style={{ color: 'var(--muted-foreground)' }}>
                {option.description}
              </span>
            ) : null}
          </Button>
        )
      })}
    </div>
  )
}

export function Callout({
  tone = 'neutral',
  icon: Icon,
  title,
  description,
  action,
}: {
  tone?: Tone
  icon?: AgentBackendGlyph
  title: string
  description?: string
  action?: ReactNode
}) {
  const fg = TONE_FG[tone]
  return (
    <div
      className="flex items-start gap-2.5 rounded-lg border px-3 py-2.5"
      style={{
        borderColor: tone === 'neutral' ? HAIRLINE_STRONG : `color-mix(in srgb, ${fg} 30%, transparent)`,
        backgroundColor: TONE_TINT[tone],
      }}
    >
      {Icon ? <Icon size={14} strokeWidth={2} className="mt-0.5 shrink-0" style={{ color: fg }} /> : null}
      <div className="min-w-0 flex-1">
        <p className="text-[11.5px] font-medium leading-4" style={{ color: tone === 'neutral' ? 'var(--foreground)' : fg }}>
          {title}
        </p>
        {description ? (
          <p className="mt-0.5 break-all text-[11px] leading-4" style={{ color: 'var(--muted-foreground)' }}>
            {description}
          </p>
        ) : null}
      </div>
      {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
    </div>
  )
}

/** 折叠区：低频设置（可执行文件路径、启动参数）收进去，主流程只留一条主线。 */
export function Disclosure({
  label,
  children,
  defaultOpen = false,
}: {
  label: string
  children: ReactNode
  defaultOpen?: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  const id = useId()
  return (
    <div className="pt-2.5">
      <Button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(v => !v)}
        variant="ghost"
        size="xs"
        className="h-auto gap-1 px-0 text-[11px] font-normal"
        style={{ color: 'var(--muted-foreground)' }}
      >
        {open ? <ChevronDown size={12} strokeWidth={2.2} /> : <ChevronRight size={12} strokeWidth={2.2} />}
        {label}
      </Button>
      {open ? (
        <div id={id} className="mt-2.5">
          {children}
        </div>
      ) : null}
    </div>
  )
}

/** 供调用方直接组合样式（例如把按钮放进 Callout 的 action）。 */
export const agentUiStyles: { inputRow: CSSProperties } = {
  inputRow: { display: 'flex', alignItems: 'center', gap: 8 },
}
