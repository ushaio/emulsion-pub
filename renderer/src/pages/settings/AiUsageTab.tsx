// 系统设置 · 用量统计：把本机的 AI 消耗摊开看。
//
// 为什么单独占一栏而不是塞进「模型配置」：模型配置讲的是「接哪个模型站、用哪个模型」，
// 是一份配置；用量讲的是「过去这些调用花了多少」——数据、时间窗和刷新节奏都不一样，
// 挂在配置页里会让人以为它也是要保存的一份设置。放到设置导航里单独一栏，与「日志」
// 「缓存」同层，才对应「查账」这个动作。
//
// 只读：Go 侧 services/editor-ai-usage.go 每次现算，没有用量表可对账，也没有「清零」按钮 ——
// 记录来自消息本身，删掉对话它才消失。口径与对话页状态行（summarizeSessionUsage）一致，
// 两处数字必须能对上，否则用户会怀疑哪一个是错的。

import { useRef, useState } from 'react'
import {
  Activity, CalendarDays, ChartColumn, Cpu, Image as ImageIcon, Info, Layers, LoaderCircle, MessagesSquare,
  RefreshCw, Sparkles,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { GetAiUsageOverview } from '@/../bindings/mo-gallery-desktop/app'
import type { AiUsageOverview, AiUsageTotals } from '@/types/service-models'
import { Skeleton } from '@/components/admin/Skeleton'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
import { useDataRevision } from '@/hooks/useDataRevision'
import { formatCompactTokenCount, formatGenerationDuration, formatTokenCount } from '@/lib/ai-assistant/chat/utils'
import { Badge, Section, getErrorMessage } from './shared'

/** 统计窗口。0 表示全部历史（Go 侧据此不加时间条件）。 */
const RANGES: { value: string; label: string; title: string }[] = [
  { value: '7', label: '7 天', title: '最近 7 天：看最近的节奏' },
  { value: '30', label: '30 天', title: '最近 30 天：默认，一个月的消耗' },
  { value: '90', label: '90 天', title: '最近 90 天：一个季度' },
  { value: '0', label: '全部', title: '全部历史：有记录以来的总量，趋势按月聚合' },
]

/** 场景：key 与 Go 侧 aiUsageScene 的归一化结果一一对应。 */
const SCENES: Record<string, { label: string; hint: string; icon: LucideIcon }> = {
  assistant: { label: 'AI 对话', hint: '对话页里的多轮问答', icon: MessagesSquare },
  floating: { label: '悬浮球', hint: '任意页面随手问的那条', icon: Sparkles },
  zine: { label: '纸刊编辑', hint: '纸刊里的写作与排版助手', icon: Layers },
  repaint: { label: '局部重绘', hint: '照片局部重绘', icon: ImageIcon },
  image: { label: '图片生成', hint: '文生图，按张计', icon: ImageIcon },
  other: { label: '其他', hint: '未归类的调用', icon: Activity },
}

const HAIRLINE = 'color-mix(in srgb, var(--border) 70%, transparent)'

export function AiUsageTab() {
  const [range, setRange] = useState('30')
  const [refreshTick, setRefreshTick] = useState(0)
  const [overview, setOverview] = useState<AiUsageOverview | null>(null)
  const [loading, setLoading] = useState(true)
  // 连点刷新时只认最后一次请求的结果，避免旧响应盖掉新响应。
  const requestIdRef = useRef(0)
  const settingsRevision = useDataRevision('settings', 'ai-config')
  const days = Number(range)

  useCachedPageEffect(() => {
    const requestId = ++requestIdRef.current
    setLoading(true)
    void GetAiUsageOverview(days)
      .then(result => {
        if (requestIdRef.current === requestId) setOverview(result)
      })
      .catch(error => {
        if (requestIdRef.current === requestId) toast.error(getErrorMessage(error))
      })
      .finally(() => {
        if (requestIdRef.current === requestId) setLoading(false)
      })
  }, [days, refreshTick, settingsRevision])

  const totals = overview?.totals
  const usedTokens = (totals?.totalTokens ?? 0) > 0
  const hasUsage = Boolean(totals && (totals.turns > 0 || totals.images > 0))
  const rangeLabel = days > 0 ? `最近 ${days} 天` : '全部历史'
  const trend = overview ? buildTrend(overview, days) : []

  const refreshButton = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => setRefreshTick(tick => tick + 1)}
      disabled={loading}
      className="px-3 text-xs disabled:opacity-50"
    >
      {loading ? <LoaderCircle size={13} className="animate-spin" /> : <RefreshCw size={13} />} 刷新
    </Button>
  )

  return (
    <div className="space-y-5">
      <Section
        title="用量统计"
        description="AI 对话与生图在本机产生的消耗，按时间、模型与功能场景聚合；数据来自本机数据库，不上报。"
        action={
          <div className="flex items-center gap-2">
            <SegmentedTabs size="sm" ariaLabel="统计时间范围" value={range} onChange={setRange} options={RANGES} />
            {refreshButton}
          </div>
        }
      >
        {!overview && loading ? (
          <UsageSkeleton />
        ) : !overview ? null : !hasUsage ? (
          <Empty className="border" style={{ borderColor: HAIRLINE }}>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <ChartColumn />
              </EmptyMedia>
              <EmptyTitle>这段时间还没有可统计的用量</EmptyTitle>
              <EmptyDescription>
                用量只来自「完成并带用量的回答」和「生成的图片」。换一段更长的时间范围看看，
                或者先去对话页聊一轮 —— 统计会在下一次回答完成时出现。
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className={loading ? 'space-y-3 opacity-60 transition-opacity' : 'space-y-3 transition-opacity'}>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Stat
                icon={Activity}
                label="总消耗"
                value={formatCompactTokenCount(totals?.totalTokens ?? 0)}
                hint={formatTokenCount(totals?.totalTokens ?? 0)}
              />
              <Stat
                icon={Cpu}
                label="缓存命中"
                value={percent(hitRate(totals))}
                hint={`读取 ${formatCompactTokenCount(totals?.cacheReadTokens ?? 0)} token`}
              />
              <Stat
                icon={RefreshCw}
                label="生成速度"
                value={perSecond(totals) > 0 ? `${perSecond(totals).toFixed(1)} t/s` : '—'}
                hint="输出 token / 生成耗时"
              />
              <Stat
                icon={ImageIcon}
                label="生成图片"
                value={`${totals?.images ?? 0} 张`}
                hint="生图没有 token，按张计"
              />
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
              <span>{rangeLabel}共 {totals?.turns ?? 0} 轮问答</span>
              <span>输入 {formatTokenCount(totals?.inputTokens ?? 0)}</span>
              <span>输出 {formatTokenCount(totals?.outputTokens ?? 0)}</span>
              <span>其中思考 {formatTokenCount(totals?.reasoningTokens ?? 0)}</span>
              <span>缓存读取 {formatTokenCount(totals?.cacheReadTokens ?? 0)}</span>
              <span>耗时 {formatGenerationDuration(totals?.generationMs ?? 0)}</span>
            </div>
          </div>
        )}
      </Section>

      {overview && hasUsage ? (
        <>
          <Section
            title="趋势"
            description={days > 0 ? `按天切分（本地时区），共 ${trend.length} 天；柱高是该时段的总 token。` : `按月聚合，共 ${trend.length} 个月；柱高是该时段的总 token。`}
            action={<Badge>{rangeLabel}</Badge>}
          >
            <TrendChart buckets={trend} unit={usedTokens ? 'token' : '张'} />
          </Section>

          <Section title="模型分布" description="按总消耗排序；同一个模型跨场景合并，标识取自消息上记的 provider:model。">
            <DistributionList
              rows={(overview.models ?? []).map(item => ({
                key: item.model,
                title: item.model,
                badge: item.provider || undefined,
                totals: item.totals,
                meta: [
                  `${item.totals.turns} 轮`,
                  `命中 ${percent(item.cacheHitRate)}`,
                  item.tokensPerSecond > 0 ? `${item.tokensPerSecond.toFixed(1)} t/s` : null,
                  item.totals.images > 0 ? `${item.totals.images} 张图片` : null,
                ].filter(Boolean).join(' · '),
                ratio: share(item.totals, overview.totals),
              }))}
              total={overview.totals}
            />
          </Section>

          <Section title="用在哪里" description="按功能场景聚合；每个纸刊项目各自的 scopeId 会合并成一项，否则这里会铺出几十行同义项。">
            <DistributionList
              rows={(overview.scenes ?? []).map(item => {
                const scene = SCENES[item.scene] ?? SCENES.other
                return {
                  key: item.scene,
                  title: scene.label,
                  icon: scene.icon,
                  totals: item.totals,
                  meta: [
                    scene.hint,
                    item.totals.images > 0 ? `${item.totals.images} 张` : null,
                  ].filter(Boolean).join(' · '),
                  ratio: share(item.totals, overview.totals),
                }
              })}
              total={overview.totals}
            />
          </Section>

          <Section
            title="消耗最高的对话"
            description={`共 ${overview.conversations} 场对话有用量记录，以下按消耗取前 ${overview.sessions?.length ?? 0} 场。`}
          >
            <div className="space-y-0.5">
              {(overview.sessions ?? []).map(item => {
                const scene = SCENES[item.scene] ?? SCENES.other
                const SceneIcon = scene.icon
                return (
                  <div
                    key={item.id}
                    className="flex items-center gap-2.5 py-1.5"
                    style={{ borderBottom: `1px solid ${HAIRLINE}` }}
                  >
                    <SceneIcon size={13} strokeWidth={2} className="shrink-0" style={{ color: 'var(--muted-foreground)' }} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium" style={{ color: 'var(--foreground)' }}>
                        {item.title}
                      </span>
                      <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
                        <span className="truncate">{scene.label}</span>
                        <span>·</span>
                        <span className="truncate">{item.model || '未标注模型'}</span>
                        {item.workspace ? (
                          <>
                            <span>·</span>
                            <span className="truncate">{item.workspace}</span>
                          </>
                        ) : null}
                      </span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className="block text-xs font-medium tabular-nums" style={{ color: 'var(--foreground)' }}>
                        {formatCompactTokenCount(item.totals.totalTokens)}
                      </span>
                      <span className="mt-0.5 block text-[10px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
                        {item.totals.images > 0 ? `${item.totals.images} 张 · ` : ''}{item.totals.turns} 轮
                      </span>
                    </span>
                  </div>
                )
              })}
            </div>
          </Section>

          <Section title="这些数字从哪来" description="不写额外日志、不上报；全部来自本机数据库里每条回答的元数据。">
            <ul className="space-y-1.5 text-[11px] leading-5" style={{ color: 'var(--muted-foreground)' }}>
              <li>· 来源是本机保存的每条回答的元数据，没有任何跨端上报。</li>
              <li>· 只统计「完成并带用量」的回答：失败的、被中断的不计入 —— 它们大多也没有可用的 token 数。</li>
              <li>· 生图与局部重绘没有 token 概念，按张单独计，不与 token 相加。</li>
              <li>· 缓存命中率高于 100% 时按 100% 显示：不同供应商对「输入」是否含缓存的统计口径并不统一。</li>
              {overview.hasOlder ? (
                <li style={{ color: '#b45309' }}>
                  · 选中的窗口之外还有更早的 AI 记录，没有算进上面的总数；切到「全部」才能看到它们。
                </li>
              ) : null}
            </ul>
          </Section>
        </>
      ) : null}

      <p className="flex items-center gap-1.5 text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
        <Info size={11} strokeWidth={2} className="shrink-0" />
        统计范围是本机的全部 AI 调用，不区分云账号，也不区分是谁在那台机器上登录的。
      </p>
    </div>
  )
}

/* ------------------------------------------------------------------ 小组件 */

function Stat({ icon: Icon, label, value, hint }: { icon: LucideIcon; label: string; value: string; hint: string }) {
  return (
    <div className="rounded-lg border px-2.5 py-2" style={{ borderColor: HAIRLINE, backgroundColor: 'var(--background)' }}>
      <div className="flex items-center gap-1.5">
        <Icon size={12} strokeWidth={2} style={{ color: 'var(--muted-foreground)' }} />
        <span className="truncate text-[10px]" style={{ color: 'var(--muted-foreground)' }}>{label}</span>
      </div>
      <p className="mt-1 truncate text-lg font-semibold tabular-nums leading-6" style={{ color: 'var(--foreground)' }}>{value}</p>
      <p className="mt-0.5 truncate text-[10px]" style={{ color: 'var(--muted-foreground)' }}>{hint}</p>
    </div>
  )
}

type TrendBucket = { key: string; label: string; totals: AiUsageTotals }

function TrendChart({ buckets, unit }: { buckets: TrendBucket[]; unit: string }) {
  const values = buckets.map(bucket => metric(bucket.totals))
  const max = Math.max(1, ...values)
  const peak = Math.max(...values)
  const compact = buckets.length > 40

  return (
    <div>
      <div
        className="flex items-end"
        style={{ height: 112, gap: compact ? 1 : 3 }}
        role="img"
        aria-label={`${unit} 消耗趋势，峰值 ${formatCompactTokenCount(peak)}`}
      >
        {buckets.map(bucket => {
          const value = metric(bucket.totals)
          const height = value === 0 ? 0 : Math.max(2, Math.round((value / max) * 100))
          return (
            <div key={bucket.key} className="flex h-full min-w-0 flex-1 items-end" title={`${bucket.label} · ${formatTokenCount(value)} ${unit}`}>
              <div
                className="w-full rounded-t-[2px] transition-[height] duration-300"
                style={{
                  height: `${height}%`,
                  background: value === 0
                    ? 'transparent'
                    : 'linear-gradient(180deg, color-mix(in srgb, var(--primary) 78%, transparent), color-mix(in srgb, var(--primary) 26%, transparent))',
                }}
              />
            </div>
          )
        })}
      </div>
      <div className="mt-1.5 flex items-center justify-between text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
        <span>{buckets[0]?.label ?? ''}</span>
        <span>峰值 {formatCompactTokenCount(peak)}{unit === '张' ? ' 张' : ' token'}</span>
        <span>{buckets[buckets.length - 1]?.label ?? ''}</span>
      </div>
    </div>
  )
}

function DistributionList({ rows, total }: {
  rows: { key: string; title: string; badge?: string; icon?: LucideIcon; totals: AiUsageTotals; meta: string; ratio: number }[]
  total: AiUsageTotals
}) {
  if (rows.length === 0) {
    return <p className="text-[11px]" style={{ color: 'var(--muted-foreground)' }}>这段时间没有记录。</p>
  }
  return (
    <div className="space-y-2.5">
      {rows.map(row => {
        const Icon = row.icon
        return (
          <div key={row.key} className="space-y-1">
            <div className="flex items-center gap-2">
              {Icon ? <Icon size={13} strokeWidth={2} className="shrink-0" style={{ color: 'var(--muted-foreground)' }} /> : null}
              <span className="min-w-0 flex-1 truncate text-xs font-medium" style={{ color: 'var(--foreground)' }}>{row.title}</span>
              {row.badge ? <Badge>{row.badge}</Badge> : null}
              <span className="shrink-0 text-xs font-medium tabular-nums" style={{ color: 'var(--foreground)' }}>
                {formatCompactTokenCount(row.totals.totalTokens)}
              </span>
              <span className="w-10 shrink-0 text-right text-[10px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
                {percent(row.ratio)}
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full" style={{ backgroundColor: 'var(--muted)' }}>
              <div
                className="h-full rounded-full"
                style={{
                  width: `${Math.max(2, Math.round(row.ratio * 100))}%`,
                  background: 'linear-gradient(90deg, color-mix(in srgb, var(--primary) 80%, transparent), color-mix(in srgb, var(--primary) 40%, transparent))',
                }}
              />
            </div>
            <p className="truncate text-[10px]" style={{ color: 'var(--muted-foreground)' }}>{row.meta}</p>
          </div>
        )
      })}
      {(total.images ?? 0) > 0 ? (
        <p className="pt-1 text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
          以上按 token 计；另有 {total.images} 张图片（生图没有 token，未计入百分比）。
        </p>
      ) : null}
    </div>
  )
}

function UsageSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-16 w-full" />
    </div>
  )
}

/* ------------------------------------------------------------------ 纯函数 */

/** 图表纵轴取什么：有 token 用 token；纯生图的那段时间用张数。 */
function metric(totals: AiUsageTotals): number {
  return totals.totalTokens > 0 ? totals.totalTokens : totals.images
}

function buildTrend(overview: AiUsageOverview, days: number): TrendBucket[] {
  const daily = overview.daily ?? []
  if (days > 0) {
    return daily.map(bucket => ({ key: bucket.date, label: bucket.date.slice(5), totals: bucket.totals }))
  }
  // 全部历史按天画会有上百根细柱，读不出趋势，改成按月。
  const months = new Map<string, AiUsageTotals>()
  for (const bucket of daily) {
    const month = bucket.date.slice(0, 7)
    months.set(month, sumTotals(months.get(month), bucket.totals))
  }
  return [...months.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([month, totals]) => ({ key: month, label: `${month.slice(2, 4)}/${month.slice(5, 7)}`, totals }))
}

function sumTotals(left: AiUsageTotals | undefined, right: AiUsageTotals): AiUsageTotals {
  if (!left) return { ...right }
  return {
    turns: left.turns + right.turns,
    images: left.images + right.images,
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    reasoningTokens: left.reasoningTokens + right.reasoningTokens,
    cacheReadTokens: left.cacheReadTokens + right.cacheReadTokens,
    totalTokens: left.totalTokens + right.totalTokens,
    generationMs: left.generationMs + right.generationMs,
  }
}

function share(totals: AiUsageTotals, all: AiUsageTotals): number {
  if (all.totalTokens > 0) return clamp01(totals.totalTokens / all.totalTokens)
  if (all.images > 0) return clamp01(totals.images / all.images)
  return 0
}

function hitRate(totals: AiUsageTotals | undefined): number {
  if (!totals || totals.inputTokens <= 0) return 0
  return clamp01(totals.cacheReadTokens / totals.inputTokens)
}

function perSecond(totals: AiUsageTotals | undefined): number {
  if (!totals || totals.generationMs <= 0) return 0
  return totals.outputTokens / (totals.generationMs / 1000)
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

function percent(ratio: number): string {
  const value = clamp01(ratio) * 100
  if (value === 0) return '0%'
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)}%`
}
