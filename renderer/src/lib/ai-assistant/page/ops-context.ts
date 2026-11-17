/**
 * 运营工作台（热点雷达）与 AI 之间的注册表。
 *
 * 与 `page-context.ts` 同一套思路，但对象不同：那边是「一篇正在编辑的文章」，这边是
 * 「一批正在筛选的素材」。悬浮球挂在 `App` 上（路由之外、常驻不卸载），读不到
 * `useOpsWorkspace` 里的 React 状态；而运营页的真身就在那个 hook 里，且随时在变
 * （采集、分析、手动添加都会改写它）。
 *
 * 所以同样由页面注册：一条「按需读当前雷达」的函数，加若干「让 AI 动手」的动作。
 * 读的一定是调用那一刻的状态，不是某个渲染时刻的副本 —— 否则 AI 分析完 N 条素材，
 * 再读到的还是 N 条之前的列表，它就会基于过期数据给建议。
 *
 * 为什么动作也要注册、而不是把 hook 传出去：hook 的 `setItems` 只在该组件的 React
 * 树里有效，注册的闭包天然绑着正确的 `setItems`；把 hook 实例往外传反而要担心它
 * 在别的渲染上下文里过期。
 */
import type { AddLinkOutcome, DraftItem, Stage } from '@/features/ops/types'

/** 雷达此刻的状态快照（给 AI 读的版本，已裁掉渲染用的字段）。 */
export type OpsRadarSnapshot = {
  /** 当前这批素材的标题（用户可编辑，空串表示还没起名）。 */
  title: string
  /** 采集用的关键词。 */
  keywords: string[]
  /** 账号定位。 */
  profile: string
  /** 四步流程走到哪儿了；`idle` 表示没有正在跑的动作。 */
  stage: Stage
  /** 已分析过（有 worth）的条数。 */
  analyzedCount: number
  /** 当前精选条数。 */
  selectedCount: number
  /** 已生成的选题简报（空串表示还没生成）。 */
  brief: string
  /** 素材列表，按界面上的原始顺序。 */
  items: OpsRadarItem[]
}

export type OpsRadarItem = {
  /** 在列表里的位置，从 0 开始；其它工具用它指同一条。 */
  index: number
  title: string
  url: string
  platform: string
  publishedAt: string
  /** 服务端的原始相关度分；手动添加的条目为 0。 */
  score: number
  /** 是否手动添加（用户看到的来源）。 */
  manual: boolean
  summary: string
  /** 分析结论；还没分析时为 null。 */
  worth: number | null
  angle: string
  heat: number | null
  selected: boolean
  /** 封面图地址（可能没有）。 */
  cover: string
}

/**
 * 添加一条素材的结果。
 *
 * 用结构化结果而不是抛异常：AI 需要区分「加进去了」「重复了」「抓不到正文」，
 * 才能决定下一步是说「已添加」还是换个链接。抛异常会把这些差别压成一句话。
 *
 * 类型本身贴着 `features/ops` 的那一份，不另立一套：工具返回的结构与 hook 的动作
 * 返回的结构必须一模一样，否则两个地方各维护一份就成了两份会漂移的契约。
 */
export type OpsAddLinkResult = AddLinkOutcome

let reader: (() => OpsRadarSnapshot | null) | null = null
let adder: ((url: string) => Promise<OpsAddLinkResult>) | null = null

/**
 * 注册雷达读取通道；返回注销函数。
 *
 * 注销时只在「自己还是当前注册者」的情况下清空：页面重挂载时新的注册可能已经发生，
 * 老组件的清理函数不该把新注册顶掉。
 */
export function registerOpsRadarReader(next: () => OpsRadarSnapshot | null): () => void {
  reader = next
  return () => {
    if (reader === next) reader = null
  }
}

/** 现在是否有雷达可读（决定要不要把 `ops_read_radar` 摆到模型面前）。 */
export function hasOpsRadar(): boolean {
  return reader !== null
}

/** 读雷达当前快照；不在运营页时返回 null。 */
export function readOpsRadar(): OpsRadarSnapshot | null {
  return reader ? reader() : null
}

/** 注册「按链接添加素材」的动作；返回注销函数。 */
export function registerOpsLinkAdder(next: (url: string) => Promise<OpsAddLinkResult>): () => void {
  adder = next
  return () => {
    if (adder === next) adder = null
  }
}

/** 现在能不能替用户加素材（页面在、且没有别的动作正在跑）。 */
export function hasOpsLinkAdder(): boolean {
  return adder !== null
}

/** 执行一次添加；没有通道时如实返回原因。 */
export async function addOpsLink(url: string): Promise<OpsAddLinkResult> {
  if (!adder) return { ok: false, reason: '当前不在运营工作台的「热点雷达」页。' }
  return adder(url)
}

/**
 * 把 hook 里的 DraftItem 裁成给 AI 看的形状。
 *
 * `keys` 由调用方传进来，而不是在这里 import `@/lib/ops/extract`：那个模块要
 * `@/lib/api/editor-ai-local`（拿本地模型端点），而后者又 import 本目录的
 * `ops-tools` → 这里，绕成一圈。字符串常量由调用方给，环就断了。
 */
export function toOpsRadarItem(
  item: DraftItem,
  index: number,
  keys: { manual: string; cover: string },
): OpsRadarItem {
  const cover = item.signals?.[keys.cover]
  return {
    index,
    title: item.title,
    url: item.url,
    platform: item.platform,
    publishedAt: item.publishedAt,
    score: item.score,
    manual: item.signals?.[keys.manual] === '手动添加',
    summary: item.summary,
    worth: item.analysis?.worth ?? null,
    angle: item.analysis?.angle ?? '',
    heat: item.analysis?.heat ?? null,
    selected: item.selected,
    cover: typeof cover === 'string' ? cover : '',
  }
}
