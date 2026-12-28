/**
 * 模型向用户提问的桥：工具在渲染进程里等，卡片作为消息流的一部分内联显示在 AI 回复里
 * （与登录卡片 platform-login-card.ts / 落稿卡 draft/article.ts 同一个套路：模块级 store +
 * useSyncExternalStore，execute 的 Promise 挂在这里）。
 *
 * 一次调用可以带好几个问题：每题有自己的选项（单选或多选）、自己的自由输入框，
 * 用户全部填完点「回复」才一次性提交 —— 中途点选项只是改变选中状态，不算回答。
 *
 * 卡片生命周期：
 *   - active：还在等用户点选 / 填写；内建循环把 anchorMessageId 带进来，卡片跟着发起它的
 *     那条助手消息走，外部 CLI 桥没有锚点，由宿主挂在消息流末尾；
 *   - answered / cancelled / timeout：收尾态。卡片不消失，收成一行结果记录留在对话里，
 *     用户点关闭（dismissUserQuestionCard）才移除 —— 这样切走对话再回来也能看到问过什么、
 *     答了什么。
 */
import { useMemo, useSyncExternalStore } from 'react'

/** 一个问题：题干 + 可选项 + 两个开关。 */
export type UserQuestionItem = {
  id: string
  question: string
  /** 可点选的答案；空数组表示只能自己写。 */
  options: string[]
  /** 多选：选项是开关，答案是一个数组；单选则点新的替换旧的。 */
  multiSelect: boolean
  /** 允不允许自己写：关掉之后只能从选项里挑。 */
  allowFreeText: boolean
}

/** 一个问题的回答：选中项与自由输入可以并存（用户可能既挑了标签又补了一句）。 */
export type UserQuestionAnswer = {
  id: string
  question: string
  selected: string[]
  text: string
}

export type UserQuestionSettlement =
  | { kind: 'answered'; answers: UserQuestionAnswer[] }
  | { kind: 'cancelled' }
  | { kind: 'timeout' }

/** 提问卡阶段：active = 还在等用户操作；其余是收尾态（卡片收成一行结果，留着当记录）。 */
export type UserQuestionPhase = 'active' | 'answered' | 'cancelled' | 'timeout'

/** 一张卡 = 一次调用带上来的一组问题。 */
export type PendingUserQuestionSet = {
  id: string
  conversationId: string
  /**
   * 这张卡归属的助手消息 id（内建循环传）。有值时卡片跟着那条消息走；
   * 外部 CLI 桥拿不到消息 id，留空 —— 由宿主把它放在消息流末尾。
   */
  anchorMessageId?: string
  questions: UserQuestionItem[]
  deadlineAt: number
  phase: UserQuestionPhase
  /** 已回复时留下的回答（收尾结果行展示用）。 */
  answers?: UserQuestionAnswer[]
}

type PendingEntry = PendingUserQuestionSet & {
  settle: (settlement: UserQuestionSettlement) => void
}

/** 十分钟：足够用户离开一会儿再回来，又不至于让一轮对话无限挂着。 */
const QUESTION_TIMEOUT_MS = 10 * 60 * 1000

const cardsById = new Map<string, PendingEntry>()
const listeners = new Set<() => void>()
let snapshot: PendingUserQuestionSet[] = []

function emitChange(): void {
  snapshot = [...cardsById.values()].map((entry) => {
    const card = { ...entry }
    delete (card as Partial<PendingEntry>).settle
    return card
  })
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function getSnapshot(): PendingUserQuestionSet[] {
  return snapshot
}

/** 提问面板是否挂载着。没挂载时工具不该弹（浮动窗等宿主可能没接这条 UI）。 */
export function hasUserQuestionSurface(): boolean {
  return listeners.size > 0
}

/** 宿主级挂载点：没有归属消息的卡（外部 CLI 桥发起）。 */
export function usePendingUserQuestionsForConversation(conversationId: string | null): PendingUserQuestionSet[] {
  const questions = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  return useMemo(() => {
    if (!conversationId) return []
    return questions.filter(item => !item.anchorMessageId && item.conversationId === conversationId)
  }, [questions, conversationId])
}

/** 消息级挂载点：这条助手消息自己名下的提问卡（内建循环发起）。 */
export function usePendingUserQuestionsForMessage(messageId: string | undefined): PendingUserQuestionSet[] {
  const questions = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  return useMemo(
    () => (messageId ? questions.filter(item => item.anchorMessageId === messageId) : []),
    [questions, messageId],
  )
}

/** 提交整张卡的答案。UI 保证每题都有答案（选项或文字），这里不再校验，直接放行。 */
export function replyUserQuestion(id: string, answers: UserQuestionAnswer[]): boolean {
  const pending = cardsById.get(id)
  if (!pending || pending.phase !== 'active') return false
  pending.settle({ kind: 'answered', answers })
  return true
}

export function cancelUserQuestion(id: string): boolean {
  const pending = cardsById.get(id)
  if (!pending || pending.phase !== 'active') return false
  pending.settle({ kind: 'cancelled' })
  return true
}

/** 关掉收尾态的卡片（只是移除界面记录；答案早已交给模型）。 */
export function dismissUserQuestionCard(id: string): void {
  const card = cardsById.get(id)
  if (!card || card.phase === 'active') return
  if (cardsById.delete(id)) emitChange()
}

/** 中止这一轮时把还挂着的提问一起收掉，否则卡片会留在界面上、Promise 也永远不 resolve。 */
export function cancelUserQuestions(conversationId: string): void {
  for (const pending of [...cardsById.values()]) {
    if (pending.conversationId === conversationId && pending.phase === 'active') pending.settle({ kind: 'cancelled' })
  }
}

export function requestUserQuestion(params: {
  id: string
  conversationId: string
  anchorMessageId?: string
  questions: UserQuestionItem[]
  signal?: AbortSignal
  timeoutMs?: number
}): Promise<UserQuestionSettlement> {
  if (params.signal?.aborted) return Promise.resolve({ kind: 'cancelled' })
  const timeoutMs = params.timeoutMs ?? QUESTION_TIMEOUT_MS

  return new Promise((resolve) => {
    let settled = false
    const settle = (settlement: UserQuestionSettlement) => {
      if (settled) return
      settled = true
      const current = cardsById.get(params.id)
      if (current) {
        const phase: UserQuestionPhase = settlement.kind === 'answered'
          ? 'answered'
          : settlement.kind === 'timeout' ? 'timeout' : 'cancelled'
        cardsById.set(params.id, {
          ...current,
          phase,
          ...(settlement.kind === 'answered' ? { answers: settlement.answers } : {}),
        })
      }
      clearTimeout(timeoutId)
      params.signal?.removeEventListener('abort', handleAbort)
      emitChange()
      resolve(settlement)
    }
    const handleAbort = () => settle({ kind: 'cancelled' })
    const timeoutId = window.setTimeout(() => settle({ kind: 'timeout' }), timeoutMs)
    cardsById.set(params.id, {
      id: params.id,
      conversationId: params.conversationId,
      ...(params.anchorMessageId ? { anchorMessageId: params.anchorMessageId } : {}),
      questions: params.questions,
      deadlineAt: Date.now() + timeoutMs,
      phase: 'active',
      settle,
    })
    params.signal?.addEventListener('abort', handleAbort, { once: true })
    emitChange()
  })
}