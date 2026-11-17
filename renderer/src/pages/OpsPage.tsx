/**
 * 「运营」工作台的外壳。
 *
 * 页面拆成五个页签之后，这个文件只负责三件事：页签切换、历史栏、以及把状态
 * 分发给各页签。业务逻辑在 `features/ops/useOpsWorkspace.ts`，呈现各在自己
 * 的页签文件里 —— 原来全塞在一个 600 行的组件里，加一处 UI 就要通读整页。
 *
 * 页签的成熟度**必须写在界面上**：日历与看板目前只有骨架，给它们挂「规划中」
 * 徽标，比让人点进去发现按钮全是灰的更有诚意。
 */
import { BarChart3, CalendarDays, ListChecks, Radar, UserRound } from 'lucide-react'
import { useEffect, useRef } from 'react'

import { PageHeader } from '@/components/layout/PageHeader'
import { SegmentedTabs, type SegmentedTabOption } from '@/components/ui/SegmentedTabs'
import { registerOpsLinkAdder, registerOpsRadarReader, toOpsRadarItem } from '@/lib/ai-assistant/page/ops-context'
import { t } from '@/lib/i18n'
import { usePreferences } from '@/store/preferences'

import { AnalyticsTab } from '@/features/ops/AnalyticsTab'
import { CalendarTab } from '@/features/ops/CalendarTab'
import { HistorySidebar } from '@/features/ops/HistorySidebar'
import { PlannedBadge, StatItem } from '@/features/ops/parts'
import type { OpsPlanStore } from '@/features/ops/plan-store'
import { ProfileTab } from '@/features/ops/ProfileTab'
import { RadarTab } from '@/features/ops/RadarTab'
import { TopicsTab } from '@/features/ops/TopicsTab'
import type { OpsTab } from '@/features/ops/types'
import { useOpsWorkspace, type OpsWorkspace } from '@/features/ops/useOpsWorkspace'
import { OPS_COVER_KEY, OPS_MANUAL_SOURCE_KEY } from '@/lib/ops/extract'

const PLANNED_TABS = new Set<OpsTab>(['analytics'])

export function OpsPage() {
  const workspace = useOpsWorkspace()
  useOpsAiBridge(workspace)
  return <OpsShell workspace={workspace} />
}

/**
 * 把这一页的读与写交给 AI（悬浮球里聊天的内建模型，以及外部 CLI 的 MCP 工具）。
 *
 * 为什么用 ref 而不是把 workspace 塞进 effect 依赖：hook 每次渲染都返回一个新对象，
 * 依赖它会让注册每帧重跑一遍；而注册表只需要「一个永远读得到最新值的通道」。所以
 * 注册一次，取的是 ref 里的最新 workspace —— 与 `page-context.ts` 的取舍一致：
 * 读的是调用那一刻的状态，不是某个渲染时刻的副本。
 */
function useOpsAiBridge(workspace: OpsWorkspace) {
  const latest = useRef(workspace)
  latest.current = workspace

  // 全量重渲染不该让「有没有动作在跑」失真：添加期间界面按钮全禁用，AI 也不该插队。
  const canAdd = workspace.stage === 'idle'

  useEffect(() => {
    const unsubscribeReader = registerOpsRadarReader(() => {
      const current = latest.current
      return {
        title: current.runTitle,
        keywords: current.keywords,
        profile: current.profile,
        stage: current.stage,
        analyzedCount: current.analyzedCount,
        selectedCount: current.selectedCount,
        brief: current.brief,
        items: current.items.map((item, index) =>
          toOpsRadarItem(item, index, { manual: OPS_MANUAL_SOURCE_KEY, cover: OPS_COVER_KEY }),
        ),
      }
    })
    return unsubscribeReader
  }, [])

  useEffect(() => {
    if (!canAdd) return
    return registerOpsLinkAdder((url) => latest.current.addLink(url))
  }, [canAdd])
}

/**
 * 壳层单独导出，是为了离线预览（`src/preview/OpsWorkbenchPreview.tsx`）能套同一份
 * 页签栏与历史栏。预览只替换 workspace 的数据来源，版式与真实页面完全同构。
 */
export function OpsShell({
  workspace,
  planStore,
}: {
  workspace: OpsWorkspace
  /** 只有离线预览会传：默认走本地 editor-ai.db 的排期绑定。 */
  planStore?: OpsPlanStore
}) {
  const { language } = usePreferences()
  const { tab, setTab, items, analyzedCount, shortlist, brief, runTitle, history } = workspace

  const badge = (value: number) =>
    value > 0 ? (
      <span
        className="ml-0.5 shrink-0 rounded-sm px-1 text-[9px] tabular-nums leading-4"
        style={{ backgroundColor: 'color-mix(in srgb, var(--foreground) 8%, transparent)' }}
      >
        {value}
      </span>
    ) : null

  const tabs: SegmentedTabOption<OpsTab>[] = [
    {
      value: 'radar',
      label: '热点雷达',
      icon: Radar,
      trailing: badge(items.length),
      title: '采集、分析、精选、蒸馏',
    },
    {
      value: 'topics',
      label: '选题库',
      icon: ListChecks,
      trailing: badge(shortlist.length),
      title: '精选选题与选题简报',
    },
    {
      value: 'calendar',
      label: '内容日历',
      icon: CalendarDays,
      title: '把精选选题排到具体日期，可拖动改期',
    },
    {
      value: 'analytics',
      label: '数据看板',
      icon: BarChart3,
      trailing: <PlannedBadge />,
      title: '本次任务全实数据；发布效果待接入',
    },
    {
      value: 'profile',
      label: '账号画像',
      icon: UserRound,
      title: '账号定位预设与上游归纳的画像',
    },
  ]

  const description = items.length > 0
    ? `${runTitle || '未命名任务'} · ${items.length} 条素材 · 已分析 ${analyzedCount} · 精选 ${shortlist.length}${brief ? ' · 有简报' : ''}`
    : '采集热点 → 分析取舍 → 精选 → 蒸馏成选题简报。素材与草稿只存本机。'

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title={t('admin.ops', language)}
        description={description}
        actions={
          <div className="flex items-center gap-4">
            <StatItem label="个历史任务" value={history.length} />
            <StatItem label="份简报" value={history.filter((row) => row.hasBrief).length} />
          </div>
        }
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <HistorySidebar workspace={workspace} />

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div
            className="flex shrink-0 items-center gap-3 border-b px-3 py-1.5"
            style={{ borderColor: 'var(--border)' }}
          >
            <SegmentedTabs
              value={tab}
              options={tabs}
              onChange={setTab}
              size="sm"
              semantic="tabs"
              fill={false}
              ariaLabel="运营工作台分区"
            />
            {PLANNED_TABS.has(tab) ? (
              <span className="truncate text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
                这一页的版式与交互已经可用，但数据源还没接上。
              </span>
            ) : null}
          </div>

          {tab === 'radar' ? <RadarTab workspace={workspace} /> : null}
          {tab === 'topics' ? <TopicsTab workspace={workspace} /> : null}
          {tab === 'calendar' ? <CalendarTab workspace={workspace} store={planStore} /> : null}
          {tab === 'analytics' ? <AnalyticsTab workspace={workspace} /> : null}
          {tab === 'profile' ? <ProfileTab workspace={workspace} /> : null}
        </div>
      </div>
    </div>
  )
}

export default OpsPage
