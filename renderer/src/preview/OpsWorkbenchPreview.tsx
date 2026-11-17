/**
 * 临时预览：「运营工作台」五个页签的版式核对。
 *
 * 套的是真实的 `OpsShell`（页签栏 + 历史栏 + 各页签组件），只把 workspace 的数据
 * 来源换成手写数据——因为真实 hook 会调 Wails 绑定，浏览器里没有宿主。
 * 数据只为看版式，数值之间尽量自洽（精选来自分析结果）。
 *
 * URL 参数：
 *   ?tab=radar|topics|calendar|analytics|profile
 *   &theme=dark|light
 *
 * 核对完成后本文件与 ops-workbench-preview.html 一起删除。
 */
import React, { useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'

import { ThemeAppearance } from '@/contexts/ThemeContext'
import { usePreferences } from '@/store/preferences'
import { OpsShell } from '@/pages/OpsPage'
import { buildShortlist } from '@/lib/ops/distill'
import { isWorthSelected, type OpsItemAnalysis } from '@/lib/ops/analyze'
import type { DraftItem, OpsTab, ProfilePreset, RunSummary, SignalInsight } from '@/features/ops/types'
import type { OpsPlanStore } from '@/features/ops/plan-store'
import type { OpsWorkspace } from '@/features/ops/useOpsWorkspace'
import type { OpsPlanDTO } from '@/types/service-models'
import '../index.css'

usePreferences.persist.setOptions({ name: 'mo-gallery-ops-preview' })

const params = new URLSearchParams(window.location.search)
usePreferences.setState({ theme: params.get('theme') === 'dark' ? 'dark' : 'light' })

const INITIAL_TAB = (params.get('tab') as OpsTab) || 'radar'

function analysis(worth: number | null, angle: string, heat: number | null): OpsItemAnalysis {
  return { worth, angle, heat }
}

const ITEMS: DraftItem[] = [
  {
    title: '老城区改造三年后：第一批搬回来的店主在做什么',
    summary:
      '三位店主分别把自家店从新区搬回老街，做的是咖啡、修理和旧书。文章记录了租金变化与客流结构，提到「回头客占七成」但没给具体数字。',
    url: 'https://example.com/a1',
    platform: '公众号',
    publishedAt: '2026-10-20T09:10:00+08:00',
    score: 0.91,
    signals: { source: 'wechat', rank: 1, readCount: 12400, matched: ['老街区改造', '店主'] },
    analysis: analysis(0.87, 'story', 2),
    selected: true,
  },
  {
    title: '一杯 18 元的咖啡，在县城怎么活下来',
    summary:
      '县城独立咖啡馆的成本结构与客流画像。作者用两家店的流水做了对比，指出「下午三点到五点」是唯一的稳定时段。',
    url: 'https://example.com/a2',
    platform: '小红书',
    publishedAt: '2026-10-19T18:40:00+08:00',
    score: 0.84,
    signals: { source: 'xhs', rank: 2, likes: 3200, matched: ['独立咖啡'] },
    analysis: analysis(0.79, 'analysis', 3),
    selected: true,
  },
  {
    title: '城市漫步路线为什么越来越像：同一批「必去」清单',
    summary: '五个城市的热门路线重合度很高，作者认为原因是平台推荐机制而不是城市本身。',
    url: 'https://example.com/a3',
    platform: '知乎',
    publishedAt: '2026-10-18T12:00:00+08:00',
    score: 0.77,
    signals: { source: 'zhihu', rank: 3, upvotes: 980 },
    analysis: analysis(0.68, 'analysis', 2),
    selected: true,
  },
  {
    title: '社区商业更新：一条街的业态组合怎么定',
    summary:
      '一份偏规划的讲稿，讲业态配比与步行尺度。信息密度高但偏专业，普通读者需要翻译。',
    url: 'https://example.com/a4',
    platform: '公众号',
    publishedAt: '2026-10-17T08:30:00+08:00',
    score: 0.7,
    signals: { source: 'wechat', rank: 4, matched: ['老街区改造', '业态'] },
    analysis: analysis(0.52, 'analysis', 1),
    selected: false,
  },
  {
    title: '周末快闪市集招募：老街区十月场',
    summary: '一条招募信息，附带摊位费用和往期照片。时效性强，但对内容创作几乎没有信息增量。',
    url: 'https://example.com/a5',
    platform: '微博',
    publishedAt: '2026-10-21T10:00:00+08:00',
    score: 0.63,
    signals: { source: 'weibo', rank: 5, reposts: 210 },
    analysis: analysis(0.24, 'news', 2),
    selected: false,
  },
  {
    title: '探店视频：三个人气门店的一天',
    summary: '视频形式，画面好但文案信息量低，没有可引用的数据或观点。',
    url: 'https://example.com/a6',
    platform: 'B站',
    publishedAt: '2026-10-16T20:15:00+08:00',
    score: 0.58,
    signals: { source: 'bilibili', rank: 6, views: 56000, duration: '12:40' },
    analysis: analysis(0.31, 'story', 3),
    selected: false,
  },
  {
    title: '独立书店的「非书业务」能做到多大',
    summary: '两家书店的营收结构拆解：饮品、活动、寄售。数据来自店主自述，可信度中等。',
    url: 'https://example.com/a7',
    platform: '小红书',
    publishedAt: '2026-10-15T14:20:00+08:00',
    score: 0.55,
    signals: { source: 'xhs', rank: 7, likes: 860 },
    analysis: analysis(0.61, 'practical', 1),
    selected: false,
  },
  {
    title: '旧改街区摄影集：三十张照片里的店面更替',
    summary: '纯视觉内容，没有文字说明，适合当配图素材而不是选题来源。',
    url: 'https://example.com/a8',
    platform: '微博',
    publishedAt: '2026-10-14T11:05:00+08:00',
    score: 0.48,
    signals: { source: 'weibo', rank: 8 },
    analysis: analysis(null, '', null),
    selected: false,
  },
]

const BRIEF = `## 这批素材的机会在哪

三条素材指向同一件事：读者对「城市漫步」的兴趣已经从路线清单，转向**具体的人如何在一条街上活下来**。前两条都有店主视角，但没有一条把三家的账算在一起。

### 选题一：三个人撑起的一条街

- **核心观点**：老街的活力不是业态规划出来的，是三个愿意承担高租金的人撑住的。
- **内容结构**：
  1. 用三条素材的店主开场，交代他们为什么搬回来；
  2. 拆三家的成本结构（房租、客流、复购）；
  3. 写清「回头客占七成」这个说法缺什么证据；
  4. 落到读者能用的判断：什么样的店适合老街。
- **还缺什么**：三家的月流水区间，以及街区改造前后的租金对比。

### 选题二：18 元的咖啡在县城，靠什么时段活着

- **核心观点**：县城的咖啡消费不是「消费升级」，是「下午三点的社交刚需」。
- **内容结构**：
  1. 两家店的时段流水曲线；
  2. 为什么是 15:00–17:00；
  3. 对照城市门店的时段差异；
  4. 给开店者的三个可验证假设。
- **还缺什么**：第三家店的数据，最好在另一个县城。

### 选题三：为什么每个城市的漫步路线都长一样

- **核心观点**：路线同质化不是创作者懒，是平台推荐把「必去」变成了单一解。
- **内容结构**：现象 → 机制 → 反例（一条没人拍的路线）→ 怎么自己找路线。
- **还缺什么**：一份平台侧推荐逻辑的公开材料，目前只有推测。`

const HISTORY: RunSummary[] = [
  {
    id: 'ops-demo',
    title: '城市漫步 · 独立咖啡 · 老街区改造',
    itemCount: 8,
    selected: 3,
    hasBrief: true,
    updatedAt: '2026-10-21T18:30:00+08:00',
  },
  {
    id: 'ops-2',
    title: '小户型改造 · 租房',
    itemCount: 12,
    selected: 4,
    hasBrief: true,
    updatedAt: '2026-10-19T21:05:00+08:00',
  },
  {
    id: 'ops-3',
    title: 'AI 摄影 · 后期流程',
    itemCount: 9,
    selected: 2,
    hasBrief: false,
    updatedAt: '2026-10-17T10:20:00+08:00',
  },
  {
    id: 'ops-4',
    title: '独立开发者 · 定价',
    itemCount: 6,
    selected: 1,
    hasBrief: false,
    updatedAt: '2026-10-11T09:00:00+08:00',
  },
]

const PRESETS: ProfilePreset[] = [
  {
    id: 'p1',
    name: '装修号',
    text: '面向 25–35 岁准备装修的首套房人群，讲预算内的改造方案。提供实测材料价格与避坑清单。不接硬广。',
    savedAt: '2026-10-12T10:00:00+08:00',
  },
  {
    id: 'p2',
    name: '城市观察',
    text: '记录老街区里的店与人。提供店主视角的账本与判断。不做纯打卡路线。',
    savedAt: '2026-10-18T15:30:00+08:00',
  },
]

const PROFILE_TEXT = PRESETS[1].text

const INSIGHT: SignalInsight = {
  requestId: 'req_9f2c71ab44d0',
  cached: false,
  degraded: ['zhihu'],
  profile: {
    identity: '城市商业观察者',
    topics: ['老街区改造', '独立咖啡', '社区商业'],
    audience: '关注城市空间与小店经营的读者，25–40 岁',
    queries: ['老城区 店主 回迁 租金', '县城 咖啡馆 成本', '城市漫步 路线 同质化', '社区商业 业态 组合'],
  },
  usage: { tokensIn: 8420, tokensOut: 3160, quotaRemaining: 128 },
}

/** 预览用的排期：日期相对「今天」生成，打开就能在当月看到卡片。 */
function demoPlans(): OpsPlanDTO[] {
  const today = new Date()
  const key = (offset: number) => {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset)
    return `${date.getFullYear()}-${`${date.getMonth() + 1}`.padStart(2, '0')}-${`${date.getDate()}`.padStart(2, '0')}`
  }
  const now = new Date().toISOString()
  const plan = (offset: number, title: string, platform: string, done: boolean): OpsPlanDTO => ({
    id: `demo-plan-${offset}`,
    runId: 'ops-demo',
    title,
    platform,
    planDate: key(offset),
    done,
    note: done ? '已发布，回头补一条复盘' : '配三张店面照',
    createdAt: now,
    updatedAt: now,
  })
  return [
    plan(0, '老城区改造三年后：第一批搬回来的店主在做什么', '公众号', true),
    plan(2, '一杯 18 元的咖啡，在县城怎么活下来', '小红书', false),
    plan(4, '城市漫步路线为什么越来越像：同一批「必去」清单', '知乎', false),
  ]
}

/** 内存版排期仓储：让预览里的新建 / 改期 / 删除真的能点（刷新页面即复原）。 */
function createPlanStore(): OpsPlanStore {
  const rows = demoPlans()
  return {
    list: async () => rows.map((row) => ({ ...row })),
    save: async (input) => {
      const existing = rows.find((row) => row.id === input.id)
      const now = new Date().toISOString()
      if (existing) {
        Object.assign(existing, input, { updatedAt: now })
        return { ...existing }
      }
      const created: OpsPlanDTO = {
        id: `demo-${Date.now()}`,
        runId: input.runId,
        title: input.title,
        url: input.url,
        platform: input.platform,
        planDate: input.planDate,
        note: input.note,
        done: input.done,
        createdAt: now,
        updatedAt: now,
      }
      rows.push(created)
      return { ...created }
    },
    remove: async (id) => {
      const index = rows.findIndex((row) => row.id === id)
      if (index >= 0) rows.splice(index, 1)
    },
  }
}

function createWorkspace(tab: OpsTab, setTab: (next: OpsTab) => void): OpsWorkspace {
  const shortlist = buildShortlist(ITEMS, 8)
  const workspace = {
    tab,
    setTab,
    keywordInput: '城市漫步, 独立咖啡, 老街区改造',
    setKeywordInput: () => {},
    profile: PROFILE_TEXT,
    setProfile: () => {},
    limit: 12,
    setLimit: () => {},
    keywords: ['城市漫步', '独立咖啡', '老街区改造'],
    stage: 'idle',
    busy: false,
    progress: null,
    items: ITEMS,
    notes: ['有检索源没取到结果：zhihu。这次的条目可能不全。'],
    insight: INSIGHT,
    runId: 'ops-demo',
    runTitle: '城市漫步 · 独立咖啡 · 老街区改造',
    shortlist,
    brief: BRIEF,
    briefModel: 'qwen3-max',
    analysisModel: 'mo-decision-v2',
    selectedCount: ITEMS.filter((item) => item.selected).length,
    analyzedCount: ITEMS.filter((item) => item.analysis?.worth != null).length,
    recommendedCount: ITEMS.filter((item) => isWorthSelected(item.analysis?.worth ?? null)).length,
    history: HISTORY,
    historyError: '',
    refreshHistory: async () => {},
    topicStatus: { 'https://example.com/a2': 'writing' as const },
    setStatus: () => {},
    presets: PRESETS,
    savePreset: () => {},
    removePreset: () => {},
    applyPreset: () => {},
    resetDraft: () => {},
    collect: async () => {},
    analyze: async () => {},
    distill: async () => {},
    openRun: async () => {},
    deleteRun: async () => {},
    toggleSelected: () => {},
    setSelection: () => {},
  }
  return workspace as unknown as OpsWorkspace
}

function Preview() {
  const [tab, setTab] = useState<OpsTab>(INITIAL_TAB)
  const workspace = useMemo(() => createWorkspace(tab, setTab), [tab])
  // 仓储只建一次：页签切换会重建 workspace，但排期改动应当在预览里留下来。
  const planStore = useMemo(createPlanStore, [])

  return (
    <div className="h-screen" style={{ backgroundColor: 'var(--background)' }}>
      <OpsShell workspace={workspace} planStore={planStore} />
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ThemeAppearance />
    <Preview />
  </React.StrictMode>,
)
