/**
 * 决策工具（decide）：让编辑器里的 AI 在「需要下一个判断」时去问一次决策服务。
 *
 * 它和 web_search 的定位恰好互补：搜索给的是**材料**，决策给的是**结论与概率**。
 * 所以提示词里写得很明确——不要用它替代思考，要在**结论会影响下一步动作**
 * 的时候用（这段文字是不是垃圾评论、这张图有没有违规、这条素材该归到哪个分类、
 * 严重程度算第几档），因为只有这种场合，0–1 的概率与可复现的 criteria
 * 才有意义。纯闲聊、纯创作、纯问答不该调它。
 *
 * 为什么落在 Go 侧执行：桌面端不持有任何供应商凭据，请求走
 * `Decide` 绑定 → 官网 `/api/decision` → mo-service 的决策服务，
 * 凭据只在官网服务端。前端这里只声明入参与措辞。
 *
 * 服务端**必须**成功才返回答案；不可用时本工具返回一句可读的降级说明，
 * 让 AI 用自己的模型判断并在回答里注明「未经决策服务校验」——这正是主模型兜底
 * 的正确层次：AI 自己的模型是主判官，决策服务是第二意见。
 */
import type { EditorAiRuntimeTool } from '@mo-gallery/ai-agent'
import { Decide } from '@/lib/api/editor-ai-bridge'

export const DECIDE_TOOL = 'decide'

/**
 * 工具说明落在 system 之后的那段轮次提示里。要点：什么时候值得问、
 * 怎么把 criteria 写具体、服务不可用时怎么兜底。
 */
export const DECIDE_TOOL_HINT = [
  '你手上有 decide：当**结论会决定下一步动作**且标准可以被写清楚时（内容是否违规、评论是否为垃圾、素材归到哪一类、受损程度算第几档、两个方案选哪个更符合用户已说明的偏好），调它拿一个可校准的结论，而不是自己拍一个。',
  'decide 是普通的一步，不需要征求同意；但闲聊、创作、纯知识问答不要调它——那里没有客观标准，问了也只是把你的判断绕一圈再拿回来。',
  'questions 里的 instructions 要写成一句能被第三方照着判的话，并把关键标准写进 criteria（choice 至少两个选项，score 至少两个等级，noul 不需要 criteria）。state 放**原始材料**本身，不要在 state 里写你的结论或者诱导性措辞。',
  '拿到答案后：noul 直接当概率用（>0.9 可当成立，0.3–0.9 说明证据不足，<0.3 当不成立）；choice 用 choice 字段，probability 低时要在回答里说明这个判断不太确定；score 的 score 是从 0 开始的等级下标，可以带小数。',
  '如果 decide 返回了 error，说明服务暂时不可用：**用你自己的判断继续把事做完**，但必须在回答里明确写一句「这条结论由我直接判断，未经决策服务校验」，绝不许把自行判断包装成经校验的结论。',
].join('\n')

const DECIDE_DESCRIPTION = [
  'Ask a decision service for a calibrated judgement about a piece of material (text, JSON object or array) against questions you define.',
  'Each question has a type: "noul" (probability that a statement holds, 0-1), "choice" (pick one option from your criteria), or "score" (place the material on an ordered ladder of levels).',
  'Use it when the verdict changes what you do next AND the standard can be written down explicitly (moderation, spam, classification, severity, picking between options against stated preferences). Do NOT use it for chit-chat, creative writing, or general knowledge — there is no objective standard to measure there.',
  'Pass the raw material in "state" and keep your own conclusion out of it. Write "instructions" as a question a stranger could answer, and spell the options or levels out in "criteria".',
  'If the call fails, fall back to your own judgement and say so explicitly in your reply: never present an unverified guess as a verified result.',
].join(' ')

const DECIDE_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    state: {
      type: ['string', 'object', 'array'],
      description:
        'The material to judge: the raw text, or a JSON object/array describing it. Put the material itself here, not your conclusion about it.',
    },
    questions: {
      type: 'object',
      description:
        'Map of question id to question. Pick short stable ids (e.g. "damaged", "category", "severity"); answers come back keyed by them.',
      additionalProperties: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['noul', 'choice', 'score'] },
          instructions: {
            type: ['string', 'object', 'array'],
            description: 'The question to answer, phrased so a stranger could answer it without extra context.',
          },
          criteria: {
            type: ['object', 'array'],
            description:
              'For "choice": an object mapping option id to its description (at least two). For "score": an ordered array of level names, lowest first (at least two). Omit for "noul".',
          },
        },
        required: ['type', 'instructions'],
        additionalProperties: false,
      },
    },
    model: {
      type: 'string',
      description: 'Optional model id. Omit to use whatever the decision service routes by default.',
    },
  },
  required: ['state', 'questions'],
  additionalProperties: false,
} as const

interface DecisionAnswerLike {
  type?: string
  noul?: number
  choice?: string
  probability?: number
  confidence?: number
  probabilities?: Record<string, number> | number[]
  score?: number
  levels?: string[]
}

interface DecisionResultLike {
  id?: string
  model?: string
  answers?: Record<string, DecisionAnswerLike>
  usage?: { input_tokens?: number; output_tokens?: number }
  degraded?: boolean
  note?: string
  cached?: boolean
  provider_error?: string
}

interface DecisionQuestionInput {
  type: 'noul' | 'choice' | 'score'
  instructions: unknown
  criteria?: unknown
}

const QUESTION_TYPES = new Set(['noul', 'choice', 'score'])

function asQuestion(raw: unknown): DecisionQuestionInput | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const type = typeof record.type === 'string' ? record.type.trim().toLowerCase() : ''
  if (!QUESTION_TYPES.has(type)) return null
  const instructions = record.instructions
  if (instructions === undefined || instructions === null) return null
  if (typeof instructions === 'string' && !instructions.trim()) return null
  const question: DecisionQuestionInput = { type: type as DecisionQuestionInput['type'], instructions }
  if (record.criteria !== undefined && record.criteria !== null) question.criteria = record.criteria
  return question
}

/**
 * 执行一次决策。
 *
 * 和其它工具一样失败不抛异常（抛错会中断整轮对话），而是返回一句可读的话，
 * 让模型知道该回退到自己判断、并且要把这个回退说出来。
 */
export async function executeDecide(value: unknown): Promise<Record<string, unknown>> {
  const input = (value && typeof value === 'object' ? value : {}) as {
    state?: unknown
    questions?: unknown
    model?: unknown
  }
  const state = input.state
  if (state === undefined || state === null) {
    return { error: 'state 是空的：必须放入要判断的材料本身（原文、JSON 对象或数组）。' }
  }
  if (typeof state === 'string' && !state.trim()) {
    return { error: 'state 是空的：必须放入要判断的材料本身（原文、JSON 对象或数组）。' }
  }
  if (Array.isArray(state) && state.length === 0) {
    return { error: 'state 不能是空数组：请放入要判断的材料。' }
  }
  if (typeof state === 'object' && !Array.isArray(state) && Object.keys(state).length === 0) {
    return { error: 'state 不能是空对象：请放入要判断的材料。' }
  }

  const rawQuestions = input.questions
  if (!rawQuestions || typeof rawQuestions !== 'object' || Array.isArray(rawQuestions)) {
    return { error: 'questions 必须是「问题 id → 问题」的对象，例如 {"spam": {"type": "noul", ...}}。' }
  }
  const questions: Record<string, DecisionQuestionInput> = {}
  for (const [id, raw] of Object.entries(rawQuestions as Record<string, unknown>)) {
    const question = asQuestion(raw)
    if (!question) {
      return {
        error: `问题 ${id || '(空 id)'} 不合法：type 只能是 noul / choice / score，instructions 不能为空。`,
      }
    }
    questions[id] = question
  }
  if (Object.keys(questions).length === 0) {
    return { error: 'questions 至少要有一个问题。' }
  }

  const model = typeof input.model === 'string' ? input.model.trim() : ''

  try {
    const result = (await Decide({
      model,
      state,
      questions,
    })) as DecisionResultLike | null
    if (!result) {
      return {
        error: '决策服务没有返回结果。',
        note: '用你自己的判断继续，并在回答里注明这条结论未经决策服务校验。',
      }
    }
    const answers = result.answers && typeof result.answers === 'object' ? result.answers : {}
    if (Object.keys(answers).length === 0) {
      return {
        error: '决策服务没有给出任何答案。',
        note: '用你自己的判断继续，并在回答里注明这条结论未经决策服务校验。',
      }
    }
    const payload: Record<string, unknown> = {
      model: result.model ?? '',
      answers,
      usage: {
        input_tokens: result.usage?.input_tokens ?? 0,
        output_tokens: result.usage?.output_tokens ?? 0,
      },
    }
    if (result.degraded) {
      payload.degraded = true
      payload.note = result.note || '部分问题未获得有效答案，已按保守默认值填充。采纳前先用你自己的判断复核。'
    }
    if (result.cached) payload.cached = true
    return payload
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause)
    return {
      error: `决策服务不可用：${message}`,
      note: '用你自己的判断继续把这件事做完，但在回答里必须明确说明这条结论由你直接判断、未经决策服务校验。',
    }
  }
}

/**
 * 给内建模型装决策工具。
 *
 * 与搜索不同，这里不做「是否已配置」的前置判断：决策能力挂在官网账号上，
 * 没登录或服务未接入时工具会返回一句可读的错误，模型据此自然回退。
 * 少一次配置读取，也少一个「配置了但服务没起」时的静默消失。
 */
export function buildDecisionTools(): Record<string, EditorAiRuntimeTool> {
  return {
    [DECIDE_TOOL]: {
      description: DECIDE_DESCRIPTION,
      inputSchema: DECIDE_INPUT_SCHEMA as unknown as Record<string, unknown>,
      execute: async (value: unknown) => executeDecide(value),
    },
  }
}
