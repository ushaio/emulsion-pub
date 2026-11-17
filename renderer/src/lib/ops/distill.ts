/**
 * 「提炼」与「蒸馏」两步。
 *
 * 提炼（buildShortlist）是本地纯计算：分析已经把每条素材折算成概率与等级，
 * 排序取前几条不需要再花一次模型调用。这一步的价值是**把 20 条压成 5 条**，
 * 让随后真正花 token 的蒸馏只读写得完的输入。
 *
 * 蒸馏（distillBrief）走本机模型源（`/v1/chat/completions`，与编辑器 AI 同一条
 * 通道），把素材重写成一份能直接照着拍/照着写的选题简报。它不管排序，只管
 * 合并同类项、补角度、指出还缺什么——排序已经由分析给过了。
 */
import { generateEditorAiText } from '@mo-gallery/ai-agent'
import { getLocalEndpoint, resolveAgentRoleModel } from '@/lib/api/editor-ai-local'
import { OPS_HEAT_LEVELS, angleLabel, heatLabel, isWorthSelected, type OpsItemAnalysis } from './analyze'

/** 简报里最多容纳几条精选素材。再多模型就开始略过末尾的条目。 */
export const OPS_SHORTLIST_LIMIT = 8

export interface OpsShortlistEntry {
  title: string
  summary: string
  url: string
  platform: string
  worth: number | null
  angle: string
  heat: number | null
}

/**
 * 提炼：按「值得做 × 热度」排出前几条。
 *
 * 两项都没有的条目直接丢弃——它没被分析过，放进简报等于把未经判断的东西
 * 混进一份看起来已经判断过的清单。worth 为主序，heat 只用来打断并列。
 */
export function buildShortlist<T extends { analysis?: OpsItemAnalysis | null }>(
  items: T[],
  limit = OPS_SHORTLIST_LIMIT,
): T[] {
  const scored = items.filter((item) => item.analysis && item.analysis.worth !== null)
  scored.sort((left, right) => {
    const leftWorth = left.analysis?.worth ?? 0
    const rightWorth = right.analysis?.worth ?? 0
    if (rightWorth !== leftWorth) return rightWorth - leftWorth
    return (right.analysis?.heat ?? 0) - (left.analysis?.heat ?? 0)
  })
  const shortlisted = scored.filter((item) => isWorthSelected(item.analysis?.worth ?? null))
  // 一条都没过门槛时退回前几名：门槛是「别把明显不值得的算进来」，
  // 不是「宁可给出空结果」。此时界面会提示这些都是弱相关。
  const pool = shortlisted.length > 0 ? shortlisted : scored
  return pool.slice(0, Math.max(1, limit))
}

function formatEntry(entry: OpsShortlistEntry, index: number): string {
  const bits = [
    `${index + 1}. 《${entry.title}》`,
    entry.platform ? `平台：${entry.platform}` : '',
    entry.worth !== null ? `值得做：${Math.round(entry.worth * 100)}%` : '',
    entry.angle ? `角度：${angleLabel(entry.angle)}` : '',
    entry.heat !== null ? `热度：${heatLabel(entry.heat)}/${OPS_HEAT_LEVELS[OPS_HEAT_LEVELS.length - 1]}` : '',
    entry.url ? `链接：${entry.url}` : '',
    entry.summary ? `素材要点：${entry.summary}` : '',
  ].filter(Boolean)
  return bits.join('\n')
}

const BRIEF_SYSTEM_PROMPT = [
  '你是一名内容运营，负责把零散的热点素材整理成一份可以直接开工的选题简报。',
  '读者是你自己或同事，他们看完要能立刻决定先做哪一篇、怎么做。',
  '',
  '写作要求：',
  '1. 先用一句话说清当前这批素材的整体机会在哪，不要客套开场。',
  '2. 然后合并同类项：把几条约的是同一件事的素材合成一个选题，不要按素材条数产出选题数。',
  '3. 每个选题写清四件事：选题名、核心观点（一句话）、内容结构（3–5 步或 3–5 段的大意）、还缺什么素材。',
  '4. 排在前面的是优先级更高的选题。判断优先级用给到的「值得做」与「热度」，不要另立标准。',
  '5. 素材里没有的信息不要补。缺什么就写「缺」。不要编造数据、出处、时间。',
  '6. 用 Markdown，标题层级只用二级与三级。全文控制在 800 字以内。',
].join('\n')

export interface OpsDistillInput {
  /** 账号定位描述，分析时的同一份 profile。 */
  profile: string
  /** 本次采集用的关键词。 */
  keywords: string[]
  entries: OpsShortlistEntry[]
  /** 分析阶段的上游说明（降级/缺口），写进简报的「注意」一节。 */
  analysisNote?: string
}

/** 蒸馏产物：正文与真正执行的模型名。 */
export interface OpsDistillResult {
  markdown: string
  /** 实际使用的模型。原先由页面拿「分析用的模型名」充当，两者根本不是同一个模型。 */
  model: string
}

/**
 * 蒸馏：让本机模型把精选素材写成选题简报。
 *
 * 模型与通道跟随「设置 · AI · 模型源」的默认对话模型；没配模型时抛可读错误，
 * 由页面提示去配，而不是悄悄退回一个模板化的空简报。
 */
export async function distillBrief(
  input: OpsDistillInput,
  signal?: AbortSignal,
): Promise<OpsDistillResult> {
  if (input.entries.length === 0) {
    throw new Error('没有可蒸馏的素材：先做一次分析，或者放宽关键词重新采集')
  }

  const [endpoint, model] = await Promise.all([
    getLocalEndpoint(),
    resolveAgentRoleModel(undefined, 'text'),
  ])

  const userParts = [
    input.profile ? `账号定位：${input.profile}` : '账号定位：未填写',
    input.keywords.length > 0 ? `采集关键词：${input.keywords.join('、')}` : '',
    '',
    '以下是已按「值得做 × 热度」排好序的素材：',
    '',
    input.entries.map(formatEntry).join('\n\n'),
  ].filter(Boolean)

  if (input.analysisNote) {
    userParts.push('', `分析阶段的说明（写进简报的注意事项）：${input.analysisNote}`)
  }

  const text = await generateEditorAiText({
    endpoint,
    model,
    temperature: 0.4,
    signal,
    messages: [
      { role: 'system', text: BRIEF_SYSTEM_PROMPT },
      { role: 'user', text: userParts.join('\n') },
    ],
  })
  return { markdown: text.trim(), model }
}

/** 简报存档形状。放成对象而不是裸字符串，方便以后加字段而不动列。 */
export interface OpsBriefRecord {
  markdown: string
  model?: string
  generatedAt: string
}
