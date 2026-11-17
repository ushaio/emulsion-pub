/**
 * 「运营工作台」的形状定义。
 *
 * 这里刻意只放**跨页签共享**的类型：雷达页自己的筛选/排序状态属于那个页签的
 * 临时视图，不该被别的页签看见，所以留在组件内部。
 */
import type { OpsItemAnalysis } from '@/lib/ops/analyze'
import type * as services from '@/types/service-models'

/** 页面上的一条素材草稿：采集来的原始字段 + 分析结论 + 是否勾选。 */
export interface DraftItem {
  title: string
  summary: string
  url: string
  platform: string
  publishedAt: string
  score: number
  signals: Record<string, unknown> | undefined
  analysis: OpsItemAnalysis | null
  selected: boolean
}

/** 历史任务列表里的一行（只有摘要，没有条目正文）。 */
export interface RunSummary {
  id: string
  title: string
  itemCount: number
  selected: number
  hasBrief: boolean
  updatedAt: string
}

/**
 * 一次采集的上游交代。
 *
 * 内容情报服务除了条目，还会回「它把你的账号理解成了什么」（profile）和本次
 * 花了多少额度（usage）。原先界面把这两块整个丢掉了——而它们恰好是判断
 * 「这次结果为什么长这样」的唯一依据，所以单独存一份。
 */
export interface SignalInsight {
  requestId: string
  cached: boolean
  degraded: string[]
  profile: services.SignalProfile | null
  usage: services.SignalUsage | null
}

/**
 * 五个步骤。它们的失败方式不同，所以状态也各自独立（见 OpsPage 顶部的说明）。
 * `adding` 是「手动添加链接」：它既不是采集（不走内容情报服务），也不是分析
 * （模型只读一篇正文），失败时用户的动作完全不同，所以不借用前两者的状态。
 */
export type Stage = 'idle' | 'collecting' | 'adding' | 'analyzing' | 'distilling'

/** 工作台的页签。后三个目前只有界面骨架，见各页签里的「规划中」说明。 */
export type OpsTab = 'radar' | 'topics' | 'calendar' | 'analytics' | 'profile'

/** 雷达结果区的两种视图：卡片看结论，表格比数字。 */
export type RadarView = 'cards' | 'table'

/**
 * 雷达排序。
 *  - `source`：服务端原始名次，用来核对采集质量的基准线；
 *  - `worth` / `heat`：分析结论；
 *  - `recent`：发布时间。
 */
export type RadarSort = 'source' | 'worth' | 'heat' | 'recent'

/** 选题在本地工作流里的状态。只存本机，不进官网数据库。 */
export type TopicStatus = 'todo' | 'writing' | 'done'

/**
 * 「按链接加一条素材」的结果。
 *
 * 不用「成功返回 true / 失败抛异常」：这条链路会同时被界面按钮和 AI 工具调用，
 * 而 AI 需要区分「加进去了」「重复了」「抓不到正文」——三者的下一步动作完全不同
 * （报告成功 / 换个链接 / 告诉用户这页要登录）。把它压成一个布尔或一句异常消息，
 * 就只剩「失败」这一个信息了。
 */
export type AddLinkOutcome =
  | { ok: true; index: number; title: string; summary: string; platform: string }
  | { ok: false; reason: string }

/** 账号定位预设：一份可复用的「我是谁、写给谁看」。 */
export interface ProfilePreset {
  id: string
  name: string
  text: string
  savedAt: string
}
