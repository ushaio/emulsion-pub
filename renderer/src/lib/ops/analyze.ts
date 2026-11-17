/**
 * 「分析」这一步：把采集回来的热点条目交给决策服务，每题一个可校准的概率或等级。
 *
 * 为什么不用对话模型「问一遍」：这里要的是**可比较**的判断（20 条里哪几条值得做、
 * 值得做到什么程度），对话模型的自然语言回答没办法在条目之间排序，也没办法标出
 * 「这条其实证据不足」。决策服务返回的是 0–1 的概率与有序等级，正好能排序与设阈值。
 *
 * 一次 Decide 批量问完（每题带自己的 id），而不是每条材料各发一次请求：
 * 决策服务按输入 token 计费，20 条各发一次会把同一份账号定位与判定标准重复付 20 遍。
 *
 * 失败时**不编数字**：抛出可读错误，由页面原样呈现。凭空补一个 0.5 会让整张表
 * 看起来像分析过了，那比明说「没分析成」危险得多。
 */
import { Decide } from '@/lib/api/editor-ai-bridge'
import type { DecisionQuestion } from '@/types/service-models'

/** 单次 Decide 的条目上限。每题问 3 个问题，官网转发层限制 64 个问题。 */
export const OPS_ANALYZE_BATCH = 20

/** 「值得做」的判定门槛：概率低于它就不进选中集。 */
export const OPS_SELECT_MIN_WORTH = 0.6

/** 内容的切入角度。顺序即 choice 的选项顺序，改动会影响历史记录的解读。 */
export const OPS_ANGLE_OPTIONS = [
  { value: 'practical', label: '实操', hint: '能给读者可照做的步骤' },
  { value: 'analysis', label: '解读', hint: '解释现象背后的原因' },
  { value: 'story', label: '故事', hint: '有具体的人和转折' },
  { value: 'news', label: '资讯', hint: '时效性本身就是价值' },
] as const

export type OpsAngle = (typeof OPS_ANGLE_OPTIONS)[number]['value']

/** 热度等级。顺序即 score 的等级顺序（从低到高）。 */
export const OPS_HEAT_LEVELS = ['小众', '常温', '热点', '全网爆点'] as const

const ANGLE_VALUES = new Set<string>(OPS_ANGLE_OPTIONS.map((option) => option.value))

export interface OpsAnalyzableItem {
  title: string
  summary: string
  platform: string
  score: number
  signals?: Record<string, unknown>
}

export interface OpsItemAnalysis {
  /** 值得做的概率，0–1。null 表示这道题没拿到有效答案。 */
  worth: number | null
  /** 切入角度 id，取 OPS_ANGLE_OPTIONS 的 value；空串表示没拿到答案。 */
  angle: string
  /** 热度等级下标（对应 OPS_HEAT_LEVELS）；null 表示没拿到答案。 */
  heat: number | null
}

export interface OpsAnalyzeOutcome {
  /** 与入参 items 一一对应、顺序一致。 */
  results: OpsItemAnalysis[]
  /** 上游明确表示有部分问题降级填充，结果需人工复核。 */
  degraded: boolean
  /** 给人看的补充说明（降级原因/模型名），空串表示没什么要说的。 */
  note: string
  model: string
}

interface DecisionAnswerLike {
  type?: string
  noul?: number
  choice?: string
  score?: number
}

interface DecisionResultLike {
  model?: string
  answers?: Record<string, DecisionAnswerLike>
  degraded?: boolean
  note?: string
}

function clip(text: string, limit: number): string {
  const value = text.trim()
  return value.length > limit ? `${value.slice(0, limit)}…` : value
}

/** 把一条素材压成 state 里的一项。刻意只放原始事实，不放任何结论或倾向词。 */
function itemState(item: OpsAnalyzableItem, index: number) {
  return {
    id: `it_${index}`,
    title: clip(item.title, 300),
    summary: clip(item.summary, 1200),
    platform: item.platform,
    score: item.score,
    signals: item.signals ?? {},
  }
}

function buildQuestions(items: OpsAnalyzableItem[]): Record<string, DecisionQuestion> {
  const questions: Record<string, DecisionQuestion> = {}
  const angleCriteria: Record<string, string> = {}
  for (const option of OPS_ANGLE_OPTIONS) angleCriteria[option.value] = option.hint

  items.forEach((item, index) => {
    const label = `it_${index}（「${clip(item.title, 120)}」）`
    questions[`worth_it_${index}`] = {
      type: 'noul',
      instructions: `结合 state.operator 说明的账号定位与受众，${label}这条素材是否值得我们投入时间做成一篇内容？判断依据是：与账号定位的相关度、有没有可交付给读者的信息增量、素材本身是否足够完整可信。`,
      criteria: {
        true: '相关且信息增量明确，做完读者能拿到东西',
        false: '不相关、只有情绪没有信息，或素材残缺到无法支撑一篇内容',
      },
    }
    questions[`angle_it_${index}`] = {
      type: 'choice',
      instructions: `${label}如果要做，最贴合素材本身的切入角度是哪一种？只按素材已经具备的条件选，不要按我们希望它是什么样来选。`,
      criteria: angleCriteria,
    }
    questions[`heat_it_${index}`] = {
      type: 'score',
      instructions: `${label}放到当下的公开讨论里，热度处在哪一档？看的是当前被讨论的广度与速度，不是它对我们账号的价值。`,
      criteria: [...OPS_HEAT_LEVELS],
    }
  })
  return questions
}

function toProbability(raw: unknown): number | null {
  const value = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(value)) return null
  return Math.min(1, Math.max(0, value))
}

function readAnswer(answer: DecisionAnswerLike | undefined): OpsItemAnalysis {
  if (!answer) return { worth: null, angle: '', heat: null }

  const worth = toProbability(answer.noul)

  const angleRaw = typeof answer.choice === 'string' ? answer.choice.trim() : ''
  const angle = ANGLE_VALUES.has(angleRaw) ? angleRaw : ''

  let heat: number | null = null
  if (typeof answer.score === 'number' && Number.isFinite(answer.score)) {
    heat = Math.min(OPS_HEAT_LEVELS.length - 1, Math.max(0, answer.score))
  }
  return { worth, angle, heat }
}

async function decideBatch(profile: string, items: OpsAnalyzableItem[]): Promise<OpsAnalyzeOutcome> {
  const result = (await Decide({
    model: '',
    state: {
      operator: clip(profile, 2000),
      items: items.map(itemState),
    },
    questions: buildQuestions(items),
  })) as DecisionResultLike | null

  if (!result) throw new Error('决策服务没有返回结果')

  const answers = result.answers && typeof result.answers === 'object' ? result.answers : {}
  const results = items.map((_item, index) => {
    const worth = readAnswer(answers[`worth_it_${index}`])
    const angle = readAnswer(answers[`angle_it_${index}`])
    const heat = readAnswer(answers[`heat_it_${index}`])
    return {
      worth: worth.worth,
      angle: angle.angle,
      heat: heat.heat,
    }
  })

  const missing = results.filter((row) => row.worth === null).length
  let note = ''
  if (result.degraded) {
    note = result.note || '上游表示部分问题并未真正判定，已按保守默认值填充，采纳前请自己复核。'
  } else if (missing > 0) {
    note = `有 ${missing} 条没拿到「值得做」的概率，这几条的结论不完整。`
  }

  return {
    results,
    degraded: Boolean(result.degraded),
    note,
    model: typeof result.model === 'string' ? result.model : '',
  }
}

/**
 * 批量分析。条目多于 OPS_ANALYZE_BATCH 时按批切开，逐批串行发。
 *
 * 串行而非并发：决策服务有频率限制，且失败请求也计 RPM；一次点「分析」就并发
 * 五六请求，很容易整批撞上 429，反而比串行慢。
 */
export async function analyzeItems(
  profile: string,
  items: OpsAnalyzableItem[],
  onProgress?: (done: number, total: number) => void,
): Promise<OpsAnalyzeOutcome> {
  if (items.length === 0) {
    return { results: [], degraded: false, note: '', model: '' }
  }

  const results: OpsItemAnalysis[] = []
  const notes: string[] = []
  let degraded = false
  let model = ''

  for (let start = 0; start < items.length; start += OPS_ANALYZE_BATCH) {
    const batch = items.slice(start, start + OPS_ANALYZE_BATCH)
    const outcome = await decideBatch(profile, batch)
    results.push(...outcome.results)
    degraded = degraded || outcome.degraded
    if (outcome.note) notes.push(outcome.note)
    if (outcome.model) model = outcome.model
    onProgress?.(results.length, items.length)
  }

  return { results, degraded, note: notes.join(' '), model }
}

/** 是否达到「值得做」的门槛。 */
export function isWorthSelected(worth: number | null): boolean {
  return worth !== null && worth >= OPS_SELECT_MIN_WORTH
}

/** 热度等级的可读标签；越界或缺失时回落到空串，让界面显示成「未分析」。 */
export function heatLabel(heat: number | null): string {
  if (heat === null) return ''
  const index = Math.round(heat)
  return OPS_HEAT_LEVELS[index] ?? ''
}

/** 角度 id 的可读标签。 */
export function angleLabel(angle: string): string {
  return OPS_ANGLE_OPTIONS.find((option) => option.value === angle)?.label ?? ''
}
