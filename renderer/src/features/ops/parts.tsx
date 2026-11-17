/**
 * 运营页的共用零件。
 *
 * 都在这一处是因为它们的视觉规则必须一致：热度四格、值得做进度条、角度徽标
 * 在雷达、选题库、日历里反复出现，各自实现一遍迟早会长成三种样子。
 *
 * 主题只有一套中性色（没有彩色 accent），所以强弱全靠三样东西表达：
 * 填充/描边、`--primary` 与 `--muted-foreground` 的对比、以及色块数量。
 */
import type { ReactNode } from 'react'
import { Check, Loader2 } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { OPS_HEAT_LEVELS, angleLabel } from '@/lib/ops/analyze'

import { heatBlocks } from './format'

/** 「规划中」小徽标：描边不填充，与「测试」徽标同一套规格。 */
export function PlannedBadge({ label = '规划中' }: { label?: string }) {
  return (
    <span
      className="shrink-0 rounded-sm border px-1 py-px text-[9px] font-medium leading-none"
      style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}
    >
      {label}
    </span>
  )
}

/**
 * 占位说明条。
 *
 * 用虚线框而不是满宽色块：它要显眼到「别把这里当能用」，又不能像报错那样
 * 抢走注意力。文案必须写清**缺的是什么**（接口 / 存储 / 权限），否则用户只会
 * 反复点同一个按钮。
 */
export function PlannedNote({
  title,
  children,
  action,
}: {
  title: string
  children?: ReactNode
  action?: ReactNode
}) {
  return (
    <div
      className="rounded-lg border border-dashed px-3.5 py-3"
      style={{ borderColor: 'var(--border)', backgroundColor: 'color-mix(in srgb, var(--muted) 45%, transparent)' }}
    >
      <div className="flex items-start gap-2">
        <PlannedBadge />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium">{title}</p>
          {children ? (
            <p className="mt-1 text-[11px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
              {children}
            </p>
          ) : null}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
    </div>
  )
}

/** 顶部统计的一项。数字用等宽字重压住，避免切任务时标签左右跳。 */
export function StatItem({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="flex items-baseline gap-1.5" title={hint}>
      <span className="text-sm font-semibold tabular-nums leading-none">{value}</span>
      <span className="text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
        {label}
      </span>
    </div>
  )
}

/**
 * 「值得做」的进度条。
 *
 * 过门槛（60%）用实心 `--primary`，没过用 40% 的灰：一眼扫过去能分出
 * 「值得开工」和「只是相关」，不必逐条读百分比。
 */
export function WorthMeter({ worth, showLabel = true }: { worth: number | null; showLabel?: boolean }) {
  if (worth === null) {
    return (
      <span className="text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
        未分析
      </span>
    )
  }
  const percent = Math.round(worth * 100)
  const strong = percent >= 60
  return (
    <span className="inline-flex items-center gap-1.5" title={`值得做 ${percent}%（门槛 60%）`}>
      <span
        className="relative h-1 w-14 overflow-hidden rounded-full"
        style={{ backgroundColor: 'color-mix(in srgb, var(--foreground) 10%, transparent)' }}
      >
        <span
          className="absolute inset-y-0 left-0 rounded-full"
          style={{
            width: `${percent}%`,
            backgroundColor: strong ? 'var(--primary)' : 'color-mix(in srgb, var(--primary) 35%, transparent)',
          }}
        />
      </span>
      {showLabel ? (
        <span
          className="text-[10px] tabular-nums"
          style={{ color: strong ? 'var(--foreground)' : 'var(--muted-foreground)' }}
        >
          {percent}%
        </span>
      ) : null}
    </span>
  )
}

/** 热度四格：填充格数 = 档位。文字只在 tooltip 里出现，省横向空间。 */
export function HeatBlocks({ heat }: { heat: number | null }) {
  if (heat === null) {
    return (
      <span className="text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
        未分析
      </span>
    )
  }
  const level = Math.round(Math.min(OPS_HEAT_LEVELS.length - 1, Math.max(0, heat)))
  return (
    <span className="inline-flex items-center gap-1" title={`热度：${heatBlocks(heat)}（${OPS_HEAT_LEVELS[level]}）`}>
      {OPS_HEAT_LEVELS.map((name, index) => (
        <span
          key={name}
          className="h-1.5 w-2.5 rounded-[1px]"
          style={{
            backgroundColor:
              index <= level ? 'var(--foreground)' : 'color-mix(in srgb, var(--foreground) 12%, transparent)',
          }}
        />
      ))}
      <span className="ml-0.5 text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
        {OPS_HEAT_LEVELS[level]}
      </span>
    </span>
  )
}

/** 切入角度。空串（没拿到答案）显示成「—」，不猜一个默认值。 */
export function AngleChip({ angle }: { angle: string }) {
  const label = angleLabel(angle)
  if (!label) {
    return (
      <span className="text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
        —
      </span>
    )
  }
  return (
    <Badge variant="outline" className="h-4 rounded-sm px-1.5 text-[10px] font-normal">
      {label}
    </Badge>
  )
}

export interface StepState {
  key: string
  label: string
  state: 'done' | 'active' | 'idle' | 'error'
  hint?: string
}

/**
 * 四步指示条。
 *
 * 采集 → 分析 → 提炼 → 蒸馏 是串行依赖，但失败点各不相同，所以每一步都单独
 * 画出「完成 / 进行中 / 未开始」。用户卡住时，这一条比任何 toast 都更快定位问题。
 */
export function StepRail({ steps }: { steps: StepState[] }) {
  return (
    <ol className="flex items-center gap-2" aria-label="运营流程">
      {steps.map((step, index) => {
        const done = step.state === 'done'
        const active = step.state === 'active'
        return (
          <li key={step.key} className="flex items-center gap-2">
            {index > 0 ? (
              <span
                className="h-px w-4"
                style={{ backgroundColor: done || active ? 'var(--foreground)' : 'var(--border)' }}
              />
            ) : null}
            <span className="inline-flex items-center gap-1.5" title={step.hint}>
              <span
                className={cn(
                  'flex size-4 items-center justify-center rounded-full border text-[9px] tabular-nums',
                )}
                style={{
                  borderColor: done || active ? 'transparent' : 'var(--border)',
                  backgroundColor: done
                    ? 'var(--primary)'
                    : active
                      ? 'color-mix(in srgb, var(--primary) 12%, transparent)'
                      : 'transparent',
                  color: done ? 'var(--primary-foreground)' : 'var(--muted-foreground)',
                }}
              >
                {done ? (
                  <Check size={10} />
                ) : active ? (
                  <Loader2 size={10} className="animate-spin" />
                ) : (
                  index + 1
                )}
              </span>
              <span
                className="text-[11px]"
                style={{ color: done || active ? 'var(--foreground)' : 'var(--muted-foreground)' }}
              >
                {step.label}
              </span>
            </span>
          </li>
        )
      })}
    </ol>
  )
}

/** 页面里的小标题：字距拉开，与首页各小节同规格。 */
export function SectionLabel({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <h3
        className="text-[10px] font-semibold uppercase tracking-[0.18em]"
        style={{ color: 'var(--muted-foreground)' }}
      >
        {children}
      </h3>
      {action}
    </div>
  )
}
