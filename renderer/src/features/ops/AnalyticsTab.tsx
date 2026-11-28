/**
 * 数据看板。
 *
 * 分两半，界限必须一眼看得出来：
 *  - 上半是**真实数据**：当前任务里每条素材的分析结论，随时可以复核（点指标能回到雷达）；
 *    「值得做分布」这类图不需要任何后端，有 items 就能算。
 *  - 下半是**还没有数据源的**：发布后的阅读/互动/涨粉。桌面端拿不到官网内容平台的数据，
 *    所以这里只画骨架并写明缺什么，绝不用示例数字充数。
 */
import { ScrollArea } from '@/components/ui/scroll-area'
import { useMemo } from 'react'
import { ArrowUpRight, BarChart3, TrendingUp } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { OPS_ANGLE_OPTIONS, OPS_HEAT_LEVELS } from '@/lib/ops/analyze'

import { formatCount } from './format'
import { PlannedBadge, PlannedNote, SectionLabel, StatItem } from './parts'
import type { OpsWorkspace } from './useOpsWorkspace'

const WORTH_BUCKETS = [
  { label: '0–20%', min: 0, max: 0.2 },
  { label: '20–40%', min: 0.2, max: 0.4 },
  { label: '40–60%', min: 0.4, max: 0.6 },
  { label: '60–80%', min: 0.6, max: 0.8 },
  { label: '80–100%', min: 0.8, max: 1.01 },
]

const POST_METRICS = [
  { key: 'read', label: '阅读量', hint: '需要在官网内容接口里按 id 取统计' },
  { key: 'like', label: '互动量', hint: '点赞 / 在看 / 评论的合计' },
  { key: 'fans', label: '涨粉', hint: '发布后 7 天的净增关注' },
  { key: 'conversion', label: '转化', hint: '从阅读到引流 / 留资的转化率' },
]

export function AnalyticsTab({ workspace }: { workspace: OpsWorkspace }) {
  const { items, analyzedCount, recommendedCount, selectedCount, shortlist, history, setTab } = workspace

  const stats = useMemo(() => {
    const worths = items.map((item) => item.analysis?.worth).filter((worth): worth is number => typeof worth === 'number')

    const buckets = WORTH_BUCKETS.map((bucket) => ({
      label: bucket.label,
      count: worths.filter((worth) => worth >= bucket.min && worth < bucket.max).length,
    }))

    const platforms = new Map<string, number>()
    for (const item of items) {
      const key = item.platform || '未标注'
      platforms.set(key, (platforms.get(key) ?? 0) + 1)
    }
    const platformRows = Array.from(platforms.entries())
      .sort((left, right) => right[1] - left[1])
      .slice(0, 8)

    const angles = OPS_ANGLE_OPTIONS.map((option) => ({
      value: option.value,
      label: option.label,
      count: items.filter((item) => item.analysis?.angle === option.value).length,
    }))
    const undecided = items.filter((item) => !item.analysis?.angle).length

    const heats = OPS_HEAT_LEVELS.map((label, index) => ({
      label,
      count: items.filter(
        (item) => typeof item.analysis?.heat === 'number' && Math.round(item.analysis.heat) === index,
      ).length,
    }))

    return {
      worths,
      buckets,
      platformRows,
      maxPlatform: platformRows.reduce((max, row) => Math.max(max, row[1]), 1),
      angles,
      undecided,
      heats,
      unanalyzed: items.length - analyzedCount,
    }
  }, [analyzedCount, items])

  const maxBucket = stats.buckets.reduce((max, bucket) => Math.max(max, bucket.count), 1)
  const briefCount = history.filter((row) => row.hasBrief).length

  return (
    <ScrollArea className="min-h-0 flex-1" orientation="both">
      <div className="mx-auto max-w-5xl space-y-5 p-4">
        {/* 真实数据：当前任务 */}
        <section>
          <SectionLabel
            action={
              <Button variant="ghost" size="xs" className="h-6 text-[10px]" onClick={() => setTab('radar')}>
                回到雷达
                <ArrowUpRight size={11} />
              </Button>
            }
          >
            本次任务
          </SectionLabel>

          <div className="mt-2 grid gap-1.5 sm:grid-cols-3 lg:grid-cols-5">
            <MetricCard label="素材" value={formatCount(items.length)} hint="本次采集到的条目" />
            <MetricCard
              label="已分析"
              value={formatCount(analyzedCount)}
              hint={stats.unanalyzed > 0 ? `${stats.unanalyzed} 条还没拿到结论` : '全部拿到结论'}
              emphasis={analyzedCount === 0 && items.length > 0}
            />
            <MetricCard label="推荐" value={formatCount(recommendedCount)} hint="值得做 ≥ 60%" />
            <MetricCard label="精选" value={formatCount(shortlist.length)} hint="蒸馏时实际喂给模型的条数" />
            <MetricCard label="已选中" value={formatCount(selectedCount)} hint="你手工勾选的条数" />
          </div>

          {items.length === 0 ? (
            <div className="mt-2">
              <PlannedNote title="还没有可统计的素材">
                这一页的数字全部来自当前任务的采集与分析结果，没有任何示例数据。
                去热点雷达采集并分析一次，图表就会长出来。
              </PlannedNote>
            </div>
          ) : null}
        </section>

        {items.length > 0 ? (
          <>
            <div className="grid gap-4 lg:grid-cols-2">
              {/* 值得做分布 */}
              <section
                className="rounded-lg border p-3"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}
              >
                <SectionLabel
                  action={
                    <span className="text-[10px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
                      已分析 {analyzedCount} / {items.length}
                    </span>
                  }
                >
                  值得做分布
                </SectionLabel>
                <div className="mt-3 flex h-24 items-end gap-2">
                  {stats.buckets.map((bucket) => (
                    <div key={bucket.label} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                      <span className="text-[10px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
                        {bucket.count || ''}
                      </span>
                      <div
                        className="w-full rounded-t-[2px]"
                        style={{
                          height: `${Math.max(bucket.count === 0 ? 1 : 4, (bucket.count / maxBucket) * 68)}px`,
                          backgroundColor:
                            bucket.count === 0
                              ? 'color-mix(in srgb, var(--foreground) 10%, transparent)'
                              : 'var(--primary)',
                        }}
                      />
                      <span className="text-[9px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
                        {bucket.label}
                      </span>
                    </div>
                  ))}
                </div>
                <p className="mt-2 text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
                  最后两桶（≥60%）会进入精选；60% 是筛选门槛，不是模型给出的「质量分」。
                </p>
              </section>

              {/* 平台分布 */}
              <section
                className="rounded-lg border p-3"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}
              >
                <SectionLabel>平台分布</SectionLabel>
                <div className="mt-3 space-y-1.5">
                  {stats.platformRows.map(([platform, count]) => (
                    <div key={platform} className="flex items-center gap-2">
                      <span className="w-20 shrink-0 truncate text-[10.5px]" title={platform}>
                        {platform}
                      </span>
                      <span
                        className="h-2 flex-1 overflow-hidden rounded-full"
                        style={{ backgroundColor: 'color-mix(in srgb, var(--foreground) 8%, transparent)' }}
                      >
                        <span
                          className="block h-full rounded-full"
                          style={{ width: `${(count / stats.maxPlatform) * 100}%`, backgroundColor: 'var(--primary)' }}
                        />
                      </span>
                      <span className="w-5 shrink-0 text-right text-[10px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
                        {count}
                      </span>
                    </div>
                  ))}
                  {stats.platformRows.length === 0 ? (
                    <p className="text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                      条目没有平台字段。
                    </p>
                  ) : null}
                </div>
              </section>

              {/* 角度与热度 */}
              <section
                className="rounded-lg border p-3"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}
              >
                <SectionLabel>切入角度</SectionLabel>
                <div className="mt-2 grid grid-cols-2 gap-1.5">
                  {stats.angles.map((angle) => (
                    <div
                      key={angle.value}
                      className="flex items-center justify-between rounded-md border px-2 py-1.5"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      <span className="text-[11px]">{angle.label}</span>
                      <span className="text-[11px] font-semibold tabular-nums">{angle.count}</span>
                    </div>
                  ))}
                  <div
                    className="flex items-center justify-between rounded-md border border-dashed px-2 py-1.5"
                    style={{ borderColor: 'var(--border)' }}
                  >
                    <span className="text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                      未判定
                    </span>
                    <span className="text-[11px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
                      {stats.undecided}
                    </span>
                  </div>
                </div>
              </section>

              <section
                className="rounded-lg border p-3"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}
              >
                <SectionLabel>热度分布</SectionLabel>
                <div className="mt-2 space-y-1.5">
                  {stats.heats.map((heat) => (
                    <div key={heat.label} className="flex items-center gap-2">
                      <span className="w-16 shrink-0 text-[10.5px]">{heat.label}</span>
                      <span
                        className="h-2 flex-1 overflow-hidden rounded-full"
                        style={{ backgroundColor: 'color-mix(in srgb, var(--foreground) 8%, transparent)' }}
                      >
                        <span
                          className="block h-full rounded-full"
                          style={{
                            width: `${items.length > 0 ? (heat.count / items.length) * 100 : 0}%`,
                            backgroundColor: 'var(--primary)',
                          }}
                        />
                      </span>
                      <span className="w-5 shrink-0 text-right text-[10px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
                        {heat.count}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            </div>

            {/* 全局：历史任务 */}
            <section>
              <SectionLabel>本机历史</SectionLabel>
              <div className="mt-2 flex flex-wrap items-center gap-4 rounded-lg border px-3 py-2" style={{ borderColor: 'var(--border)' }}>
                <StatItem label="个任务" value={formatCount(history.length)} />
                <StatItem label="份简报" value={formatCount(briefCount)} />
                <StatItem
                  label="条已存档素材"
                  value={formatCount(history.reduce((sum, row) => sum + row.itemCount, 0))}
                />
              </div>
            </section>
          </>
        ) : null}

        {/* 占位：发布效果 */}
        <section>
          <SectionLabel
            action={
              <span className="inline-flex items-center gap-1">
                <PlannedBadge />
              </span>
            }
          >
            发布效果
          </SectionLabel>

          <div className="mt-2 grid gap-1.5 sm:grid-cols-2 lg:grid-cols-4">
            {POST_METRICS.map((metric) => (
              <div
                key={metric.key}
                className="rounded-lg border border-dashed px-3 py-2.5"
                style={{ borderColor: 'var(--border)', backgroundColor: 'color-mix(in srgb, var(--muted) 35%, transparent)' }}
                title={metric.hint}
              >
                <div className="flex items-center justify-between">
                  <span className="text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
                    {metric.label}
                  </span>
                  <PlannedBadge label="未接入" />
                </div>
                <div className="mt-1 text-lg font-semibold tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
                  —
                </div>
                <p className="mt-0.5 text-[9.5px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
                  {metric.hint}
                </p>
              </div>
            ))}
          </div>

          <div className="mt-2">
            <PlannedNote
              title="发布数据需要官网开放内容统计接口"
              action={
                <Badge variant="outline" className="h-5 rounded-sm px-1.5 text-[9.5px] font-normal">
                  <BarChart3 size={10} />
                </Badge>
              }
            >
              桌面端目前只能拿到「本地草稿」与「已发布内容的地址」，拿不到阅读、互动与涨粉。
              等官网提供按内容 id 取统计的接口后，这里会按选题状态对齐成「选题 → 发布 → 效果」的一条线；
              界面骨架与占位已经就位，接上数据即可用。
            </PlannedNote>
          </div>
        </section>

        <div className="flex items-center gap-1.5 pb-2 text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
          <TrendingUp size={11} />
          本页不做跨任务环比：历史任务的条目正文没有批量接口，硬算会拖慢首屏。
        </div>
      </div>
    </ScrollArea>
  )
}

function MetricCard({
  label,
  value,
  hint,
  emphasis,
}: {
  label: string
  value: string
  hint: string
  emphasis?: boolean
}) {
  return (
    <div
      className="rounded-lg border px-3 py-2"
      style={{
        borderColor: emphasis ? 'color-mix(in srgb, var(--primary) 30%, var(--border))' : 'var(--border)',
        backgroundColor: 'var(--card)',
      }}
      title={hint}
    >
      <div className="text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
        {label}
      </div>
      <div className="mt-0.5 text-xl font-semibold leading-none tabular-nums">{value}</div>
      <div className="mt-1 truncate text-[9.5px]" style={{ color: 'var(--muted-foreground)' }} title={hint}>
        {hint}
      </div>
    </div>
  )
}
