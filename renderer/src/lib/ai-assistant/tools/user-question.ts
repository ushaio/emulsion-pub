/**
 * 「问用户」工具（ask_user_question）：模型卡在「只有用户才知道」的地方时，在 AI 回复里
 * 内联显示一张选择卡片（消息流的一部分，不弹窗也不盖输入框），而不是在正文里写一大段
 * 问题等用户自己回。
 *
 * 为什么比正文提问好：正文里的问题经常被当成"汇报"滑过去，用户还得组织语言再打一遍。
 * 点选项是一下手的事，也能自由输入；答案会作为工具结果回到模型手里，它接着往下干，
 * 不用再让用户复述一遍。
 *
 * 一次调用可以带多个问题（最多 MAX_QUESTIONS 个），每题独立单选/多选/自由输入，
 * 用户全部填完点「回复」一次性提交 —— 这也是它和审批条的区别：审批问「准不准」，
 * 这里问「你选哪个」，而且答题期间点选项不产生任何副作用。
 */
import type { EditorAiRuntimeTool } from '@mo-gallery/ai-agent'
import {
  hasUserQuestionSurface,
  requestUserQuestion,
  type UserQuestionItem,
} from '@/lib/ai-assistant/chat/user-question'

export const USER_QUESTION_TOOL = 'ask_user_question'

/** 一次最多问几个问题：再多就不像"点两下的事"，而像填一张表。 */
const MAX_QUESTIONS = 5

/** 单个问题最多几个选项：同理，多了用户只会挑最眼熟的那个。 */
const MAX_OPTIONS = 6

const USER_QUESTION_DESCRIPTION = [
  'Ask the user one or more questions and wait for the answers. A card appears inline in your reply in the chat listing every question you send; each one shows clickable options plus a box for typing a custom answer, and nothing is submitted until the user presses 回复.',
  'Use it when you genuinely need the user to decide something before you can continue: which of several directions to take, a value only they know, a detail they must supply. Do NOT use it to confirm your own plan ("这样行吗") or to report progress.',
  'Put every related question in ONE call (up to 5). Do not fire several cards in a row — the user answers them all at once and submits once.',
  'Per question: give 2-4 short concrete options in the user\'s language when the choice is narrow; set multiSelect true only when picking several at the same time is genuinely allowed; keep allowFreeText on unless your options already exhaust the possible answers.',
  'The answers come back as the tool result, one entry per question (selected list plus any typed text). Continue the task with them — do not repeat the questions or restate the answers back to the user.',
].join(' ')

const USER_QUESTION_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    questions: {
      type: 'array',
      description: `要问的问题，1-${MAX_QUESTIONS} 个。相关的一次问完，用户填完点「回复」一次性提交。`,
      items: {
        type: 'object',
        properties: {
          question: {
            type: 'string',
            description: '问题本身，一句话，尽量短。',
          },
          options: {
            type: 'array',
            items: { type: 'string' },
            description: `可点选的答案，2-${MAX_OPTIONS} 个短句。留空表示只能自由输入。`,
          },
          multiSelect: {
            type: 'boolean',
            description: '是否允许多选，默认单选。',
          },
          allowFreeText: {
            type: 'boolean',
            description: '是否允许用户自己输入答案，默认允许。只有选项已穷尽时才置 false。',
          },
        },
        required: ['question'],
        additionalProperties: false,
      },
    },
  },
  required: ['questions'],
  additionalProperties: false,
}

/** 追加到本轮用户消息前的说明：模型看不见自己的工具表，只看得到这段文字。 */
export const USER_QUESTION_HINT = [
  '【向用户提问】需要用户本人拍板或补信息时，用 ask_user_question 在 AI 回复里显示一张选择卡片让他点选或自己填，不要在正文里写一长串问题让人再打一遍。',
  `一次调用可以把要问的几项一起交上来（最多 ${MAX_QUESTIONS} 个）：卡片上每题一行，用户填完点「回复」一次性提交。所以相关的几项请放进同一次调用，别连着弹好几张卡。`,
  '每题可以给 2-4 个选项；只有确实允许多个答案同时成立时才把 multiSelect 打开；留出 allowFreeText 让用户可以自己写 —— 他想到的答案经常比你列的更贴。',
  '不要拿它做确认（「这样可以吗」），也不要把已经问过、用户已经答过的东西再问一遍。',
  '拿到答案后直接继续做事，别复述问题。',
].join('\n')

function readOptions(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const options: string[] = []
  for (const item of value) {
    const text = typeof item === 'string' ? item.trim() : ''
    if (!text || seen.has(text)) continue
    seen.add(text)
    options.push(text)
    if (options.length >= MAX_OPTIONS) break
  }
  return options
}

/** 把模型交上来的 questions 数组读成内部结构；顺便兼容旧写法（顶层单个 question）。 */
function readQuestions(value: unknown): UserQuestionItem[] {
  const rawList = Array.isArray(value) ? value : []
  const questions: UserQuestionItem[] = []
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const text = typeof item.question === 'string' ? item.question.trim() : ''
    if (!text) continue
    const options = readOptions(item.options)
    // 没给选项却关掉自由输入等于问了个没法回答的问题，直接放开输入。
    const allowFreeText = item.allowFreeText !== false || options.length === 0
    questions.push({
      id: `q${questions.length + 1}`,
      question: text,
      options,
      multiSelect: item.multiSelect === true,
      allowFreeText,
    })
    if (questions.length >= MAX_QUESTIONS) break
  }
  return questions
}

export async function executeUserQuestion(
  args: unknown,
  context: { signal?: AbortSignal; toolCallId?: string; anchorMessageId?: string } | undefined,
  conversationId: string,
  options?: { timeoutMs?: number },
): Promise<unknown> {
  const value = args && typeof args === 'object' ? args as Record<string, unknown> : {}
  // 兼容旧写法：模型惯性可能还交 `question` + `options`。包成单元素数组，别让整轮失败。
  const source = Array.isArray(value.questions)
    ? value.questions
    : typeof value.question === 'string' ? [value] : []
  const questions = readQuestions(source)
  if (questions.length === 0) {
    return { error: '缺少 questions：把要问用户的问题放进 questions 数组，每项至少要有 question 字段。' }
  }

  if (!hasUserQuestionSurface()) {
    return {
      error: '当前界面没有可用的提问卡片。请直接用一句话在正文里问用户，别调用这个工具。',
    }
  }

  const settlement = await requestUserQuestion({
    id: context?.toolCallId || `ask-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    conversationId,
    ...(context?.anchorMessageId ? { anchorMessageId: context.anchorMessageId } : {}),
    questions,
    signal: context?.signal,
    // 桥上的调用有 100 秒硬上限：等不到默认的十分钟，由调用方给一个更短的时限，
    // 超时文案也按实际时限说，别告诉模型「十分钟而其实一分半」。
    ...(options?.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  })

  if (settlement.kind === 'answered') {
    return {
      answers: settlement.answers.map((answer) => ({
        question: answer.question,
        selected: answer.selected,
        ...(answer.text ? { text: answer.text } : {}),
      })),
    }
  }
  if (settlement.kind === 'timeout') {
    const waited = options?.timeoutMs ? `约 ${Math.round(options.timeoutMs / 1000)} 秒` : '十分钟'
    return {
      timeout: true,
      message: `用户${waited}没有回答，这张提问卡已超时收起（对话里只留一行超时记录）。直接在正文里用一句话问他，不要再弹同一张卡。`,
    }
  }
  return {
    cancelled: true,
    message: '用户关掉了这张卡（或者中止了这一轮）。不要重复弹同一个问题：能按最合理的默认往下走就走，并在回复里说明你选了什么。',
  }
}

/**
 * 给内建模型装「问用户」工具。和审批一样按会话分组，保证卡片只出现在当前对话里；
 * anchorMessageId 让卡片挂在发起它的那条助手消息下面（内联在 AI 回复里）。
 */
export function buildUserQuestionTools(input: {
  conversationId: string
  anchorMessageId?: string
}): Record<string, EditorAiRuntimeTool> {
  return {
    [USER_QUESTION_TOOL]: {
      description: USER_QUESTION_DESCRIPTION,
      inputSchema: USER_QUESTION_INPUT_SCHEMA as unknown as Record<string, unknown>,
      execute: async (value: unknown, context) => executeUserQuestion(
        value,
        context ? { ...context, anchorMessageId: input.anchorMessageId } : { anchorMessageId: input.anchorMessageId },
        input.conversationId,
      ),
    },
  }
}
