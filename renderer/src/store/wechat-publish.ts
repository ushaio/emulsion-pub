import { create } from 'zustand'
import { Events } from '@wailsio/runtime'

import {
  CancelWeChatPublish,
  GetWeChatPublishState,
  StartWeChatPublish,
} from '@/lib/wechat-publish'
import type { wechatPublishSnapshot } from '@/lib/wechat-publish'
import type { wechatWebPublishInput } from '@/lib/wechat-web'

/** 与 Go 侧 `wechatPublishSnapshot.state` 对齐；后四个是终态。 */
export type WeChatPublishState =
  | 'draft_created'
  | 'draft_saved'
  | 'publishing'
  | 'scanning'
  | 'published'
  | 'failed'
  | 'canceled'
  | 'timeout'

const TERMINAL_STATES: ReadonlySet<string> = new Set([
  'draft_saved',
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
  readonly appMsgId?: string

  constructor(state: string, message: string, appMsgId?: string) {
    super(message)
    this.name = 'WeChatPublishError'
    this.state = state
    this.appMsgId = appMsgId
  }
}

export function isSilentPublishFailure(cause: unknown): boolean {
  return cause instanceof WeChatPublishError && cause.state === 'canceled'
}

interface WeChatPublishStore {
  session: wechatPublishSnapshot | null
  draftOnly: boolean
  accountName: string
  articleTitle: string
  stopping: boolean
  connectionError: string
  editFields?: () => void
  /** 预览弹窗里的「发布」入口（由发布助手提供，负责打开群发通知确认）。 */
  continuePublish?: () => void
  /** 发起一次发表：成功（published）resolve，失败 / 取消 / 超时 reject。 */
  start: (
    accountId: string,
    articleTitle: string,
    accountName: string,
    prepare: () => Promise<wechatWebPublishInput | { publishedDraftId: string } | null>,
    editFields?: () => void,
    continuePublish?: () => void,
  ) => Promise<wechatPublishSnapshot>
  saveDraft: (
    accountId: string,
    articleTitle: string,
    accountName: string,
    save: () => Promise<Pick<wechatWebPublishInput, 'appMsgId' | 'title'> | null>,
    editFields: () => void,
  ) => Promise<boolean>
  /** 用户关掉弹窗。 */
  cancel: () => Promise<void>
  /** 兜底：拉一次权威状态。 */
  sync: () => Promise<void>
  /** 清掉会话（弹窗关闭动画之后）。 */
  dismiss: () => void
}

let waiter: {
  resolve: (snapshot: wechatPublishSnapshot) => void
  reject: (cause: Error) => void
} | null = null

let unsubscribe: (() => void) | null = null

function settle(snapshot: wechatPublishSnapshot): void {
  const current = useWeChatPublish.getState().session
  if (!current || current.sessionId !== snapshot.sessionId || isTerminalPublishState(current.state)) return
  if (snapshot.updatedAt < current.updatedAt) return
  useWeChatPublish.setState({
    session: snapshot,
    connectionError: '',
  })
  if (!isTerminalPublishState(snapshot.state)) {
    // 预览会话在二维码就绪后就算完成，弹窗继续留在原地等用户关闭。
    if (snapshot.preview && snapshot.state === 'scanning' && waiter) {
      const pending = waiter
      waiter = null
      pending.resolve(snapshot)
    }
    return
  }

  const pending = waiter
  waiter = null
  if (!pending) return
  if (snapshot.state === 'published') {
    pending.resolve(snapshot)
    return
  }
  pending.reject(new WeChatPublishError(snapshot.state, snapshot.message || '发布未完成', snapshot.appMsgId))
}

function ensureEventSubscription(): void {
  if (unsubscribe) return
  Events.On('wechat:draft-progress', (event) => {
    const update = event.data as { accountId: string; stage: number; message: string }
    const { session, draftOnly } = useWeChatPublish.getState()
    if (session?.state === 'preparing' && session.accountId === update.accountId) {
      useWeChatPublish.setState({ session: { ...session, stage: draftOnly ? update.stage : Math.min(update.stage, 1), message: update.message } })
    }
  })
  unsubscribe = Events.On('wechat:publish', (event) => {
    const snapshot = event.data as wechatPublishSnapshot | undefined
    if (!snapshot?.sessionId) return
    if (snapshot.state === 'scanning') {
      const store = useWeChatPublish.getState()
      if (store.session?.sessionId === snapshot.sessionId) void store.sync()
    } else settle(snapshot)
  })
}

export const useWeChatPublish = create<WeChatPublishStore>((set, get) => ({
  session: null,
  draftOnly: false,
  accountName: '',
  articleTitle: '',
  stopping: false,
  connectionError: '',

  start: async (accountId, articleTitle, accountName, prepare, editFields, continuePublish) => {
    const active = get().session
    if (active && !isTerminalPublishState(active.state)) {
      throw new Error('已有公众号文章正在发布，请等待本次发布结束')
    }
    const initial = { sessionId: '', accountId, appMsgId: '', state: 'preparing', stage: 0, message: '正在核对文章的发布资料', preview: false, updatedAt: 0 }
    set({ session: initial, draftOnly: false, articleTitle, accountName, editFields, continuePublish, stopping: false, connectionError: '' })
    let first: wechatPublishSnapshot
    try {
      ensureEventSubscription()
      const input = await prepare()
      if (get().stopping || !input) throw new WeChatPublishError('canceled', '已取消发布')
      if ('publishedDraftId' in input) {
        const confirmed = { ...initial, appMsgId: input.publishedDraftId, stage: 3, state: 'published',
          message: '已在该公众号的发表记录中确认本篇文章', updatedAt: Date.now() }
        set({ session: confirmed, stopping: false })
        return confirmed
      }
      set({ articleTitle: input.title })
      first = await StartWeChatPublish(accountId, input)
    } catch (cause) {
      const error = cause instanceof WeChatPublishError ? cause : new WeChatPublishError('failed', cause instanceof Error ? cause.message : String(cause))
      set({ session: { ...(get().session ?? initial), state: error.state, message: error.message }, stopping: false })
      throw error
    }
    return new Promise<wechatPublishSnapshot>((resolve, reject) => {
      waiter = { resolve, reject }
      set({ session: { ...initial, sessionId: first.sessionId } })
      settle(first)
      if (isTerminalPublishState(first.state)) return
      if (get().stopping) void get().cancel()
      else void get().sync()
    })
  },

  saveDraft: async (accountId, articleTitle, accountName, save, editFields) => {
    const active = get().session
    if (active && !isTerminalPublishState(active.state)) {
      throw new Error('已有公众号文章正在处理，请等待完成')
    }
    const initial = { sessionId: '', accountId, appMsgId: '', state: 'preparing', stage: 0, message: '正在核对文章的发布资料', preview: false, updatedAt: 0 }
    set({ session: initial, draftOnly: true, articleTitle, accountName, editFields, continuePublish: undefined, stopping: false, connectionError: '' })
    try {
      ensureEventSubscription()
      const saved = await save()
      if (!saved) {
        set({ session: null })
        return false
      }
      if (!saved.appMsgId) throw new Error('微信未返回草稿编号，请到公众号草稿箱核对')
      set({
        articleTitle: saved.title,
        session: { ...initial, appMsgId: saved.appMsgId, state: 'draft_saved', stage: 2, message: '文章已保存到微信草稿箱' },
      })
      return true
    } catch (cause) {
      const error = new WeChatPublishError('failed', cause instanceof Error ? cause.message : String(cause))
      set({ session: { ...(get().session ?? initial), state: error.state, message: error.message } })
      throw error
    }
  },

  cancel: async () => {
    const session = get().session
    if (!session || get().draftOnly || isTerminalPublishState(session.state)) return
    set({ stopping: true })
    if (!session.sessionId) return
    try {
      await CancelWeChatPublish(session.sessionId)
      // 等会话真正进入终态：预览弹窗点「发布」时需要先释放单例会话槽位。
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const current = get().session
        if (!current || current.sessionId !== session.sessionId || isTerminalPublishState(current.state)) break
        await new Promise(resolve => setTimeout(resolve, 100))
        await get().sync()
      }
    } catch (cause) {
      if (get().session?.sessionId === session.sessionId) set({ stopping: false, connectionError: String(cause) })
    }
  },

  sync: async () => {
    const session = get().session
    if (!session?.sessionId || isTerminalPublishState(session.state)) return
    try {
      settle(await GetWeChatPublishState(session.sessionId))
    } catch (cause) {
      const current = get().session
      if (current?.sessionId === session.sessionId && !isTerminalPublishState(current.state)) {
        set({ connectionError: '暂时无法获取发布进度。' + (cause instanceof Error ? cause.message : String(cause)) })
      }
    }
  },

  dismiss: () => {
    const session = get().session
    if (session && !isTerminalPublishState(session.state)) return
    waiter = null
    set({ session: null, draftOnly: false, accountName: '', articleTitle: '', stopping: false, connectionError: '', editFields: undefined, continuePublish: undefined })
  },
}))
