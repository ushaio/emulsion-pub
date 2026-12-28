import { create } from 'zustand'
import { Events } from '@wailsio/runtime'

import {
  CancelPlatformLogin,
  ConfirmPlatformLogin,
  GetPlatformLoginState,
  StartPlatformLogin,
} from '@/../bindings/mo-gallery-desktop/app'
import type { platformLoginSnapshot } from '@/../bindings/mo-gallery-desktop/models'

/**
 * 「绑定新账号」登录流程的唯一状态源（全应用单实例）。
 *
 * 为什么需要它：登录以前只有「打开一个原生窗口，然后各入口自己猜结果」——
 * 社媒平台页听 `ops:accounts-changed`，文章创作的发布矩阵每 2.5s 拉一次账号列表。
 * 谁都拿不到失败 / 取消 / 超时，也没法把「成功后是哪个账号」回传给发起方。
 *
 * 现在 Go 侧把一次登录做成了会话（`StartPlatformLogin` / `GetPlatformLoginState` /
 * `CancelPlatformLogin` + `ops:platform-login` 事件），这里把它包成一个**可 await 的
 * 单例流程**：任何页面调 `start(platform)` 就弹出同一个登录弹窗，成功 resolve 出账号。
 * 弹窗本体只渲染一次（`DesktopWindowFrame`），所以多个入口共用，不会各开一个。
 *
 * 两种承载体（`owner`）：
 *   - `dialog`（默认）：全应用唯一的登录弹窗（`PlatformLoginDialog`），账号页 / 发布矩阵用；
 *   - `ai-card`：AI 对话里的登录卡片（`PlatformLoginInline`）驱动，弹窗据此让位、不抢着弹。
 * 同一时刻只允许一个登录会话，谁是发起方就由谁把登录页摆进自己的「洞」里。
 */

/** 与 Go 侧 `platformLoginSnapshot.state` 对齐；后四个是终态。 */
export type PlatformLoginState =
  | 'pending'
  | 'scanning'
  | 'confirming'
  | 'success'
  | 'failed'
  | 'canceled'
  | 'timeout'

const TERMINAL_STATES: ReadonlySet<string> = new Set(['success', 'failed', 'canceled', 'timeout'])

export function isTerminalLoginState(state: string | undefined | null): boolean {
  return Boolean(state && TERMINAL_STATES.has(state))
}

/**
 * 登录未成功的原因。调用方靠 `state` 区分「用户自己取消」与真失败——
 * 取消（含手动关掉登录窗口）不该再弹一条错误 toast。
 */
export class PlatformLoginError extends Error {
  readonly state: string

  constructor(state: string, message: string) {
    super(message)
    this.name = 'PlatformLoginError'
    this.state = state
  }
}

/** 用户主动取消 / 关窗导致的结束：调用方应静默处理。 */
export function isSilentLoginFailure(cause: unknown): boolean {
  return cause instanceof PlatformLoginError && cause.state === 'canceled'
}

/** 谁在承载这次登录：账号页 / 发布矩阵的全局弹窗，还是 AI 对话里的登录卡片。 */
export type PlatformLoginOwner = 'dialog' | 'ai-card'

interface PlatformLoginStore {
  /** 当前登录会话；null = 没有弹窗。终态快照会保留一瞬，直到 `dismiss` 收尾。 */
  session: platformLoginSnapshot | null
  /** 承载这次登录的界面；全局弹窗只在 owner 为 dialog 时打开。 */
  owner: PlatformLoginOwner
  /** 发起一次登录：成功 resolve 新账号，失败 / 取消 / 超时 reject。 */
  start: (platform: string, options?: { owner?: PlatformLoginOwner }) => Promise<platformLoginSnapshot>
  /** 用户关掉弹窗（× / 取消 / Esc）。 */
  cancel: () => Promise<void>
  /** 登录识别的昵称 / 账号 ID / 头像经用户确认后创建账号；表单只补充软件侧的自定义名称、分组与备注。 */
  confirm: (customName: string, group: string, note: string) => Promise<void>
  /** 兜底：拉一次权威状态（事件漏收或刚打开时用）。 */
  sync: () => Promise<void>
  /** 清掉会话（弹窗关闭动画之后）。 */
  dismiss: () => void
}

/** 正在等 `start()` 结果的调用方。同一时刻只允许一个登录，所以只存一份。 */
let waiter: {
  resolve: (snapshot: platformLoginSnapshot) => void
  reject: (cause: Error) => void
} | null = null

let unsubscribe: (() => void) | null = null

/** 把新快照写回 store，并在终态时结算等待方。 */
function settle(snapshot: platformLoginSnapshot): void {
  const current = usePlatformLogin.getState().session
  // 只认当前会话：上一轮迟到的终态事件不能把新一轮登录标成结束。
  if (!current || current.sessionId !== snapshot.sessionId) return
  usePlatformLogin.setState({ session: snapshot })
  if (!isTerminalLoginState(snapshot.state)) return

  const pending = waiter
  waiter = null
  if (!pending) return
  if (snapshot.state === 'success') {
    pending.resolve(snapshot)
    return
  }
  pending.reject(new PlatformLoginError(snapshot.state, snapshot.message || '登录未完成'))
}

function ensureEventSubscription(): void {
  if (unsubscribe) return
  unsubscribe = Events.On('ops:platform-login', (event) => {
    const snapshot = event.data as platformLoginSnapshot | undefined
    if (!snapshot?.sessionId) return
    settle(snapshot)
  })
}

export const usePlatformLogin = create<PlatformLoginStore>((set, get) => ({
  session: null,
  owner: 'dialog',

  start: async (platform, options) => {
    const owner = options?.owner ?? 'dialog'
    const active = get().session
    if (active && !isTerminalLoginState(active.state)) {
      throw new Error('已有平台登录在进行中，请先完成或取消当前登录')
    }
    ensureEventSubscription()
    // 上一轮的等待方在开新一轮时已无意义（它自己的会话早已结束）。
    waiter = null
    // 上一轮的终态快照立刻让位：新一轮的 pending 别把旧登录的「成功 / 失败」亮出来。
    set({ session: null, owner })
    const snapshot = await StartPlatformLogin(platform)
    set({ session: snapshot, owner })
    return new Promise<platformLoginSnapshot>((resolve, reject) => {
      waiter = { resolve, reject }
      // 极短路径：Go 侧可能已经写成终态（例如窗口没开起来）。
      if (isTerminalLoginState(snapshot.state)) settle(snapshot)
    })
  },

  cancel: async () => {
    const session = get().session
    if (!session || isTerminalLoginState(session.state)) return
    try {
      await CancelPlatformLogin(session.sessionId)
    } catch {
      // 会话已过期 / 已被回收：本地直接收尾，别让用户卡在弹窗里。
      settle({ ...session, state: 'canceled', message: '已取消登录' })
    }
  },

  confirm: async (customName, group, note) => {
    const session = get().session
    if (!session || session.state !== 'confirming') return
    settle(await ConfirmPlatformLogin(session.sessionId, customName, group, note))
  },

  sync: async () => {
    const session = get().session
    if (!session || isTerminalLoginState(session.state)) return
    try {
      settle(await GetPlatformLoginState(session.sessionId))
    } catch {
      // 会话被回收（进程重启 / 超出注册表上限）：按取消收尾。
      settle({ ...session, state: 'canceled', message: '登录会话已失效，请重试' })
    }
  },

  dismiss: () => {
    const session = get().session
    if (session && !isTerminalLoginState(session.state)) return
    waiter = null
    set({ session: null })
  },
}))
