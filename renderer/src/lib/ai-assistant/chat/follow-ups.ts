/**
 * 回复后的快捷胶囊（follow-ups）：每条 AI 回复完成后，单独用对话模型再看一眼「用户 → 助手」
 * 这一轮，预测用户接下来最可能发送的 3～5 条回复；点一下胶囊就把那句话当成下一轮用户消息发出去。
 *
 * 条数不是固定 5 条：提示词按对话形态在 3（收束 / 等一个决定）/ 4（常规推进）/ 5（发散探索）
 * 之间让模型自选，助手以问句收尾时再由 `resolveFollowUpLimit` 确定性地压到最多 3 条。
 *
 * 为什么不让模型在回复正文里顺手写胶囊：回复可能来自外部 CLI（Claude Code / Codex …），
 * 不保证遵守尾注格式，解析失败会把标记原样露在正文里；工具循环里正文也分好几段，流式时还要
 * 边吐边剥。单独一次短调用对所有后端一视同仁，失败就静默不显示，不影响主回复。
 *
 * 本文件只放纯逻辑（提示词、解析、metadata 读写），调用模型与落库在 `editor-ai-local.ts`。
 */
import type { EditorAiChatMessage } from '@mo-gallery/ai-agent'

/** 胶囊数量范围：提示词要求 3～5 条，解析结果超出上限截断。 */
export const FOLLOW_UP_MIN_COUNT = 3
export const FOLLOW_UP_MAX_COUNT = 5
/** 单条胶囊的最大字数：再长就不像用户随手回的一句话，也放不进一枚胶囊。 */
export const FOLLOW_UP_MAX_CHARS = 60

/** 落在消息 metadata 上的字段名（读取方：输入框上方的快捷胶囊；写入方：editor-ai-local）。 */
export const FOLLOW_UP_METADATA_KEY = 'followUps'

/** 送给模型的对话上下文上限：只取「用户上一句 + 助手回复」这最后一轮，长了掐头去尾。 */
const MAX_CONTEXT_CHARS = 3000

export const FOLLOW_UP_SYSTEM_PROMPT = [
  '你是对话助手的「下一步预测器」：读完用户与助手的最后一轮对话，站在用户的角度，预测用户接下来最可能发送的回复。',
  '',
  '【给几条：由这一轮的形态决定，不要默认给满 5 条】',
  '- 3 条 —— 收束 / 等一个决定：助手刚把选择或问题抛回给用户（是或否、A 还是 B、等用户补一个信息），或者回复只是「已完成 / 已保存 / 出错了」这类一句话状态。只给 3 条能直接回的（例如：确认执行、换一个方案、补充说明）。',
  '- 4 条 —— 常规推进：助手完成了一步或交付了一份结果，下一步是一个主方向加少量变体（例如：就这样保存、再改一处、换种风格、写段发布文案）。拿不准时给 4 条。',
  '- 5 条 —— 发散探索：助手同时给出多个方案、多张图或一篇完整长稿，或者对话正处在头脑风暴阶段，有 5 个互不重复的合理方向时才给满 5 条。',
  '- 不要为了凑数写重复、牵强或换汤不换药的回复；只存在 3 个真正有用的下一步就只给 3 条。',
  '',
  '【每条的要求】',
  '- 每条都是一句用户能直接发给助手的话，紧贴上下文，能推动任务往前走：补充信息、确认执行、挑选方案、继续追问或换个方向。',
  '- 至少有一条推进当前任务的下一步，至少有一条是追问或调整方向；不要重复用户已经说过的话。',
  '- 简短自然，像用户自己打的字，每条不超过 20 个字；不要编号，不要引号，不要表情符号。',
  '- 使用与对话相同的语言；如果对话里助手刚反问了问题，优先给出能直接回答它的选项。',
  '- 只输出一个 JSON 字符串数组（长度 3、4 或 5，由上面的规则决定），例如 ["...","...","..."]，不要输出任何解释或多余文字。',
].join('\n')

/**
 * 这一轮最多给几条胶囊。条数先由提示词让模型按对话形态在 3 / 4 / 5 之间自选；这里再用一条
 * 确定性的硬上限兜底：助手以问句收尾（把选择或补充信息的球踢回给用户）时最多 3 条；
 * 其余情况放开到 5 条，由模型按「常规推进 4 条 / 发散探索 5 条」的规则决定实际条数。
 */
export function resolveFollowUpLimit(assistantText: string): number {
  // 去掉句尾空白、Markdown 强调符与成对收尾标点后，再看最后一个字符是不是问号。
  const tail = assistantText.trim().replace(/[\s*_`~"'”’」』）)\]】]+$/u, '')
  return /[?？]$/.test(tail) ? FOLLOW_UP_MIN_COUNT : FOLLOW_UP_MAX_COUNT
}

function clipContext(text: string): string {
  const trimmed = text.trim()
  if (trimmed.length <= MAX_CONTEXT_CHARS) return trimmed
  const head = Math.ceil(MAX_CONTEXT_CHARS * 0.6)
  const tail = MAX_CONTEXT_CHARS - head
  return `${trimmed.slice(0, head)}…${trimmed.slice(-tail)}`
}

/** 构造「预测用户下一步回复」的短对话：system 给规则，user 只放最后一轮。 */
export function buildFollowUpMessages(input: { userText: string; assistantText: string }): EditorAiChatMessage[] {
  const userText = clipContext(input.userText)
  const assistantText = clipContext(input.assistantText)
  return [
    { role: 'system', text: FOLLOW_UP_SYSTEM_PROMPT },
    {
      role: 'user',
      text: [
        `用户：${userText}`,
        '',
        `助手：${assistantText}`,
        '',
        '请按上面的规则决定条数（3、4 或 5 条），给出用户接下来最可能发送的回复（只输出 JSON 字符串数组）。',
      ].join('\n'),
    },
  ]
}

/** 去掉列表前缀与成对包裹的引号，压成单行。 */
function normalizeSuggestion(raw: string): string {
  let value = raw.replace(/\s+/g, ' ').trim()
  if (!value) return ''
  // 模型偶尔不守 JSON 约定，退回 Markdown 列表：「- 」「* 」「• 」「1. 」「1、」「(1)」。
  value = value.replace(/^(?:[-*•·]|\d+[.、)）]|[（(]\d+[)）])\s*/, '').trim()
  const quotePairs: ReadonlyArray<readonly [string, string]> = [
    ['"', '"'], ["'", "'"], ['“', '”'], ['「', '」'], ['『', '』'], ['`', '`'],
  ]
  for (const [open, close] of quotePairs) {
    if (value.length > open.length + close.length && value.startsWith(open) && value.endsWith(close)) {
      value = value.slice(open.length, value.length - close.length).trim()
      break
    }
  }
  return value
}

function readSuggestionList(value: unknown): string[] | null {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string')
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    for (const key of ['followUps', 'suggestions', 'replies', 'questions', 'items']) {
      const list = record[key]
      if (Array.isArray(list)) {
        return list.filter((item): item is string => typeof item === 'string')
      }
    }
  }
  return null
}

/**
 * 解析模型输出的快捷回复：优先当 JSON 数组读（整段或被说明文字包着都行），
 * 读不出来再按行兜底；去重、截断超长句、最多保留 5 条。解析不出有效条目时返回空数组，
 * 调用方据此不写 metadata、界面不出现胶囊。
 */
export function parseFollowUpSuggestions(raw: string): string[] {
  if (typeof raw !== 'string') return []
  const text = raw.trim()
  if (!text) return []

  // 剥掉 ```json ... ``` 围栏（模型很爱给 JSON 套一层）。
  const unfenced = text.replace(/^```[a-zA-Z0-9_-]*\s*/, '').replace(/\s*```$/, '').trim()

  let candidates: string[] | null = null
  try {
    candidates = readSuggestionList(JSON.parse(unfenced))
  } catch { /* 不是整段 JSON，继续尝试 */ }

  if (!candidates) {
    const start = unfenced.indexOf('[')
    const end = unfenced.lastIndexOf(']')
    if (start >= 0 && end > start) {
      try {
        candidates = readSuggestionList(JSON.parse(unfenced.slice(start, end + 1)))
      } catch { /* 中间不是合法数组，落回逐行 */ }
    }
  }

  if (!candidates) {
    // 逐行兜底：跳过明显是说明文字的行（以冒号 / 句号结尾、或带「以下」字样）。
    candidates = unfenced
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => Boolean(line) && !/[：:]$/.test(line) && !/^(?:以下|如下|here|sure|ok)/i.test(line))
  }

  const seen = new Set<string>()
  const result: string[] = []
  for (const candidate of candidates) {
    const normalized = normalizeSuggestion(candidate)
    if (!normalized || normalized.length > FOLLOW_UP_MAX_CHARS) continue
    // JSON 残片（解析失败留下的 [ { 开头行）不当成用户回复（成对引号已在上面剥掉）。
    if (/^[[\]{}]/.test(normalized)) continue
    if (seen.has(normalized)) continue
    seen.add(normalized)
    result.push(normalized)
    if (result.length >= FOLLOW_UP_MAX_COUNT) break
  }
  return result
}

/** 从消息 metadata 里取回快捷胶囊文案；老消息 / 没有时返回空数组。 */
export function readMessageFollowUps(metadata: unknown): string[] {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return []
  const raw = (metadata as Record<string, unknown>)[FOLLOW_UP_METADATA_KEY]
  if (!Array.isArray(raw)) return []
  const values: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const value = item.replace(/\s+/g, ' ').trim()
    if (!value || value.length > FOLLOW_UP_MAX_CHARS || values.includes(value)) continue
    values.push(value)
    if (values.length >= FOLLOW_UP_MAX_COUNT) break
  }
  return values
}

/** 把快捷胶囊合并进 metadata：保留原有字段（trace / usage / modelRoute 等），只覆盖 followUps。 */
export function withMessageFollowUps(metadata: unknown, followUps: readonly string[]): Record<string, unknown> {
  const base = metadata && typeof metadata === 'object' && !Array.isArray(metadata)
    ? metadata as Record<string, unknown>
    : {}
  return { ...base, [FOLLOW_UP_METADATA_KEY]: [...followUps] }
}