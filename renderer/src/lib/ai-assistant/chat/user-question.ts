/**
 * 模型向用户提问的桥：工具在渲染进程里等，UI 在输入框上方弹出一张卡。
 *
 * 一次调用可以带好几个问题：每题有自己的选项（单选或多选）、自己的自由输入框，
 * 用户全部填完点「回复」才一次性提交 —— 中途点选项只是改变选中状态，不算回答。
 *
 * 和 agent-tool-approval 是同一个套路（模块级 store + useSyncExternalStore）：
 * execute 返回的 Promise 挂在这里，提交后 resolve，模型在同一轮里接着往下干。
 * 不复用审批桥是因为语义不同 —— 审批是「准不准」，这里是「你选哪个」，而且审批条对
 * execute 这类风险只给一次机会，聊天里却要能自由选。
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

/** 一张卡 = 一次调用带上来的一组问题。 */
export type PendingUserQuestionSet = {
  id: string
  conversationId: string
  questions: UserQuestionItem[]
  deadlineAt: number
}

type PendingEntry = PendingUserQuestionSet & {
  settle: (settlement: UserQuestionSettlement) => void
}

/** 十分钟：足够用户离开一会儿再回来，又不至于让一轮对话无限挂着。 */
const QUESTION_TIMEOUT_MS = 10 * 60 * 1000

const pendingById = new Map<string, PendingEntry>()
const listeners = new Set<() => void>()
let snapshot: PendingUserQuestionSet[] = []

function emitChange(): void {
  snapshot = [...pendingById.values()].map((entry) => {
    const pending = { ...entry }
    delete (pending as Partial<PendingEntry>).settle
    return pending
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

export function usePendingUserQuestions(conversationId: string | null): PendingUserQuestionSet[] {
  const questions = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  return useMemo(
    () => conversationId ? questions.filter(item => item.conversationId === conversationId) : [],
    [questions, conversationId],
  )
}

/** 提交整张卡的答案。UI 保证每题都有答案（选项或文字），这里不再校验，直接放行。 */
export function replyUserQuestion(id: string, answers: UserQuestionAnswer[]): boolean {
  const pending = pendingById.get(id)
  if (!pending) return false
  pending.settle({ kind: 'answered', answers })
  return true
}

export function cancelUserQuestion(id: string): boolean {
  const pending = pendingById.get(id)
  if (!pending) return false
  pending.settle({ kind: 'cancelled' })
  return true
}

/** 中止这一轮时把还挂着的提问一起收掉，否则条子会留在界面上、Promise 也永远不 resolve。 */
export function cancelUserQuestions(conversationId: string): void {
  for (const pending of [...pendingById.values()]) {
    if (pending.conversationId === conversationId) pending.settle({ kind: 'cancelled' })
  }
}

export function requestUserQuestion(params: {
  id: string
  conversationId: string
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
      pendingById.delete(params.id)
      clearTimeout(timeoutId)
      params.signal?.removeEventListener('abort', handleAbort)
      emitChange()
      resolve(settlement)
    }
    const handleAbort = () => settle({ kind: 'cancelled' })
    const timeoutId = window.setTimeout(() => settle({ kind: 'timeout' }), timeoutMs)
    pendingById.set(params.id, {
      id: params.id,
      conversationId: params.conversationId,
      questions: params.questions,
      deadlineAt: Date.now() + timeoutMs,
      settle,
    })
    params.signal?.addEventListener('abort', handleAbort, { once: true })
    emitChange()
  })
}
