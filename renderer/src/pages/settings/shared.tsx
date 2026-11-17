// 系统设置 · 各标签页共享的表单样式与通用组件

import { Label } from '@/components/ui/label'

export const inputStyle = {
  backgroundColor: 'var(--background)',
  borderColor: 'var(--border)',
  color: 'var(--foreground)',
}

// 桌面端统一的表单控件样式（与资源库、信息面板一致）
// 末尾的 `md:text-xs` 是为了压住 Nova Input/Textarea 基类里的 `md:text-sm`：设置页是密集
// 桌面面板，控件字号必须仍是 12px，否则整行高度与对齐会跳。
export const inputClass = 'h-8.5 w-full rounded-md border bg-input px-3 text-xs outline-none transition-all placeholder:text-muted-foreground/60 focus:border-ring focus:ring-1 focus:ring-ring md:text-xs'
export const textareaClass = 'w-full rounded-md border bg-input px-3 py-2 text-xs outline-none transition-all placeholder:text-muted-foreground/60 focus:border-ring focus:ring-1 focus:ring-ring resize-none md:text-xs'
export const btnPrimary = 'desktop-settings-primary inline-flex items-center justify-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium transition-all shadow-sm hover:opacity-90 disabled:opacity-50 disabled:pointer-events-none'
export const btnOutline = 'desktop-settings-outline inline-flex items-center justify-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-all hover:bg-secondary/70 disabled:opacity-50 disabled:pointer-events-none'

// 语义色（与桌面端状态点一致），深色/浅色主题均可读
export const STATUS_COLORS: Record<string, { fg: string; bg: string }> = {
  green: { fg: '#4f9d69', bg: 'color-mix(in srgb, #4f9d69 14%, transparent)' },
  red: { fg: 'var(--destructive)', bg: 'color-mix(in srgb, var(--destructive) 12%, transparent)' },
  amber: { fg: '#b45309', bg: 'color-mix(in srgb, #f59e0b 14%, transparent)' },
}

export function Badge({ children, tone, style: extraStyle }: {
  children: React.ReactNode
  tone?: keyof typeof STATUS_COLORS
  style?: React.CSSProperties
}) {
  const toneStyle = tone ? STATUS_COLORS[tone] : null
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[10px]"
      style={{
        borderColor: toneStyle ? 'color-mix(in srgb, currentColor 30%, transparent)' : 'var(--border)',
        backgroundColor: toneStyle?.bg || 'var(--muted)',
        color: toneStyle?.fg || 'var(--muted-foreground)',
        ...extraStyle,
      }}>
      {children}
    </span>
  )
}

/**
 * 进度条：轨道用 --muted、填充用 --primary（与 Node 运行环境那张卡片同款）。
 * 不知道百分比时传 indeterminate —— 走呼吸动画，不谎报一个数字出来。
 */
export function ProgressBar({ percent, tone = 'default', indeterminate = false, ariaLabel, className }: {
  percent?: number
  tone?: 'default' | 'destructive'
  indeterminate?: boolean
  ariaLabel?: string
  className?: string
}) {
  const clamped = typeof percent === 'number' && Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0
  const fill = tone === 'destructive' ? 'var(--destructive)' : 'var(--primary)'
  return (
    <div
      role="progressbar"
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : Math.round(clamped)}
      className={`w-full overflow-hidden rounded-full ${className ?? ''}`}
      style={{ backgroundColor: 'var(--muted)', height: 6 }}
    >
      <div
        className={`h-full rounded-full ${indeterminate ? 'animate-pulse' : 'transition-[width] duration-300'}`}
        style={indeterminate
          ? { width: '100%', backgroundColor: fill, opacity: 0.45 }
          : { width: `${clamped}%`, backgroundColor: fill }}
      />
    </div>
  )
}

/**
 * 设置页的一组设置：标题与说明在卡片**外面**，卡片里只放设置行。
 *
 * 旧版把标题塞进卡片、再在标题下压一条 border-b 分隔线，卡片就变成「框里套一个
 * 带下划线的表头」——一个标签页四五张卡叠起来会有四道多余的分隔线，密度全被吃掉。
 * 现在标题退成组标签（与左栏分组名同一套字号），卡片只剩一层描边，视觉上
 * 「一组 = 一个标题 + 一个盒子」，与行内控件的距离也更近。
 *
 * 不挂 backdrop-blur：卡片背后就是设置页自己的不透明底，模糊一圈纯色读不出任何
 * 差别，却让每张卡都多一个离屏渲染面。
 */
export function Section({ title, description, action, children }: {
  title: string; description?: string; action?: React.ReactNode; children: React.ReactNode
}) {
  return (
    <section className="min-w-0">
      <div className="mb-2.5 flex items-start justify-between gap-3 px-0.5">
        <div className="min-w-0">
          <h3 className="text-ui font-semibold tracking-[-0.01em] text-foreground">{title}</h3>
          {description && (
            <p className="mt-1 max-w-[52rem] text-label leading-relaxed text-muted-foreground">{description}</p>
          )}
        </div>
        {action && <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div>}
      </div>
      <div className="rounded-lg border bg-card p-4 shadow-xs">
        <div className="space-y-4">{children}</div>
      </div>
    </section>
  )
}

/**
 * 一条设置：左边标题与说明，右边操作控件；横向不够宽时自动上下堆叠。
 *
 * 说明文字从 11px 提到 12px（`text-label`）：一屏里说明比标题多得多，11px 中文
 * 在小尺寸窗口里读起来吃力；行距跟着放到 `leading-relaxed`。
 */
export function SettingRow({
  title,
  description,
  action,
  children,
  className,
}: {
  title: React.ReactNode
  description?: React.ReactNode
  action?: React.ReactNode
  children?: React.ReactNode
  className?: string
}) {
  return (
    <div className={`flex flex-col gap-2.5 py-1.5 sm:flex-row sm:items-center sm:justify-between ${className ?? ''}`}>
      <div className="min-w-0 flex-1 pr-4">
        <div className="text-ui-sm font-medium text-foreground">
          {title}
        </div>
        {description && (
          <p className="mt-1 text-label leading-relaxed text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      {(action || children) && (
        <div className="flex shrink-0 items-center gap-2">
          {children}
          {action}
        </div>
      )}
    </div>
  )
}

export function Field({ label, description, children }: {
  label: string; description?: string; children: React.ReactNode
}) {
  return (
    <div>
      <Label className="mb-1.5 block text-label font-medium leading-normal text-muted-foreground">
        {label}
      </Label>
      {children}
      {description && (
        <p className="mt-1.5 text-label leading-relaxed text-muted-foreground">{description}</p>
      )}
    </div>
  )
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : 'Unknown error'
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
