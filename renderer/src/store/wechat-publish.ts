import { create } from 'zustand'
import { Events } from '@wailsio/runtime'

import {
  CancelWeChatPublish,
  GetWeChatPublishState,
  StartWeChatPublish,
} from '@/lib/wechat-publish'
import type { wechatPublishSnapshot } from '@/lib/wechat-publish'
import type { wechatWebPublishInput } from '@/lib/wechat-web'

/**
 * 「公众号发表」的唯一状态源（全应用单实例），结构与 `store/platform-login.ts` 一致。
 *
 * 为什么要有它：发表不是一次接口调用 —— Go 侧建草稿、打开后台、点发表、等扫码，是一个
 * 有 id、可查询、可取消的会话，状态经 `wechat:publish` 事件推送。这里把它包成一个**可 await
 * 的单例流程**：任何入口 `start()` 都弹出同一个二维码弹窗（`WeChatPublishDialog`，挂在
 * DesktopWindowFrame），成功 resolve 终态快照，失败 / 取消 / 超时 reject。
 */

/** 与 Go 侧 `wechatPublishSnapshot.state` 对齐；后四个是终态。 */
export type WeChatPublishState =
  | 'draft_created'
  | 'publishing'
  | 'scanning'
  | 'published'
  | 'failed'
  | 'canceled'
  | 'timeout'

const TERMINAL_STATES: ReadonlySet<string> = new Set([
  'published',
  'failed',
  'canceled',
  'timeout',
])

export function isTerminalPublishState(state: string | undefined | null): boolean {
  return Boolean(state && TERMINAL_STATES.has(state))
}

/** 发表未成功的原因。取消（含手点取消 / 关窗）不该再弹错误 toast。 */
export class WeChatPublishError extends Error {
  readonly state: string

  constructor(state: string, message: string) {
    super(message)
    this.name = 'WeChatPublishError'
    this.state = state
  }
}

export function isSilentPublishFailure(cause: unknown): boolean {
  return cause instanceof WeChatPublishError && cause.state === 'canceled'
}

interface WeChatPublishStore {
  /** 当前发表会话；null = 没有弹窗。终态快照保留一瞬，直到 `dismiss`。 */
  session: wechatPublishSnapshot | null
  /** 弹窗标题里显示的账号名（发起方传入；没有就退回账号 ID）。 */
  accountName: string
  /** 发起一次发表：成功（published）resolve，失败 / 取消 / 超时 reject。 */
  start: (
    accountId: string,
    input: wechatWebPublishInput,
    accountName?: string,
  ) => Promise<wechatPublishSnapshot>
  /** 用户关掉弹窗。 */
  cancel: () => Promise<void>
  /** 兜底：拉一次权威状态。 */
  sync: () => Promise<void>
  /** 清掉会话（弹窗关闭动画之后）。 */
  dismiss: () => void
}

/** platformweb 实例键，与 Go 侧一致：`平台#账号ID`。 */
export function publishWindowKey(accountId: string): string {
  return `wechat_mp#${accountId}`
}

let waiter: {
  resolve: (snapshot: wechatPublishSnapshot) => void
  reject: (cause: Error) => void
} | null = null

let unsubscribe: (() => void) | null = null

function settle(snapshot: wechatPublishSnapshot): void {
  const current = useWeChatPublish.getState().session
  if (!current || current.sessionId !== snapshot.sessionId) return
  useWeChatPublish.setState({ session: snapshot })
  if (!isTerminalPublishState(snapshot.state)) return

  const pending = waiter
  waiter = null
  if (!pending) return
  if (snapshot.state === 'published') {
    pending.resolve(snapshot)
    return
  }
  pending.reject(new WeChatPublishError(snapshot.state, snapshot.message || '发表未完成'))
}

function ensureEventSubscription(): void {
  if (unsubscribe) return
  unsubscribe = Events.On('wechat:publish', (event) => {
    const snapshot = event.data as wechatPublishSnapshot | undefined
    if (!snapshot?.sessionId) return
    settle(snapshot)
  })
}

export const useWeChatPublish = create<WeChatPublishStore>((set, get) => ({
  session: null,
  accountName: '',

  start: async (accountId, input, accountName) => {
    const active = get().session
    if (active && !isTerminalPublishState(active.state)) {
      throw new Error('已有公众号发表在进行中，请先完成或关闭当前弹窗')
    }
    ensureEventSubscription()
    waiter = null
    const snapshot = await StartWeChatPublish(accountId, input)
    set({ session: snapshot, accountName: accountName ?? '' })
    return new Promise<wechatPublishSnapshot>((resolve, reject) => {
      waiter = { resolve, reject }
      if (isTerminalPublishState(snapshot.state)) settle(snapshot)
    })
  },

  cancel: async () => {
    const session = get().session
    if (!session || isTerminalPublishState(session.state)) return
    try {
      await CancelWeChatPublish(session.sessionId)
    } catch {
      settle({ ...session, state: 'canceled', message: '已取消发表' })
    }
  },

  sync: async () => {
    const session = get().session
    if (!session || isTerminalPublishState(session.state)) return
    try {
      settle(await GetWeChatPublishState(session.sessionId))
    } catch {
      settle({ ...session, state: 'canceled', message: '发表会话已失效，请重试' })
    }
  },

  dismiss: () => {
    const session = get().session
    if (session && !isTerminalPublishState(session.state)) return
    waiter = null
    set({ session: null, accountName: '' })
  },
}))
