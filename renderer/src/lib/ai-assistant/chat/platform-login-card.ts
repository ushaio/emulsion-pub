/**
 * AI 对话里的「登录卡片」桥：工具在渲染进程里等，卡片作为消息流的一部分显示在 AI 对话里
 * （跟着发起它的那条助手消息走；外部 CLI 桥没有消息锚点时挂在消息流末尾），与模型提问卡
 * （user-question.ts）/ 落稿卡（draft/article.ts）同一个套路 —— 模块级 store +
 * useSyncExternalStore，execute 的 Promise 挂在这里。
 *
 * 卡片生命周期（「一直等待用户的下一步操作」）：
 *   - active：用户扫码 / 登录中 / 待确认，卡片一直挂在对话里等，不设本地超时（Go 侧登录
 *     会话自己的期限约 6 分钟；用户点取消 / 这一轮被中止才提前结束）；
 *   - success / failed / canceled / timeout：收尾态。卡片不消失，收成一行结果留在对话里，
 *     用户点关闭（dismiss）才移除 —— 这样切走对话再回来也能看到登录结果。
 *
 * 登录状态机本身仍归 `store/platform-login.ts`（与账号页 / 发布矩阵的全局弹窗共用同一套
 * Go 侧会话、同一套登录态轮询与 `ops:platform-login` 事件）：这里只是以 `owner: 'ai-card'`
 * 发起登录 —— 全局的 PlatformLoginDialog 据此让位不弹窗，由 `PlatformLoginInline` 把原生
 * 登录网页摆进卡片里那块「洞」（用户看到的是对话里的一张卡，不是又一个弹窗）。
 *
 * 超时与中止：
 *   - 调用方没给 timeoutMs（内建循环）：不设本地超时，一直等用户操作或 Go 会话自己的期限；
 *   - 调用方给了 timeoutMs（MCP 桥 100 秒硬上限，一般给 85 秒）：到点**不取消登录**，只把
 *     `{ kind: 'pending' }` 先回给模型；卡片与登录会话继续留在对话里等用户操作，之后照常结算。
 *   - 这一轮被中止（signal）：取消登录并把卡片收成「已取消」，别把登录窗口留在屏幕上。
 */
import { useMemo, useSyncExternalStore } from 'react'

import type { platformLoginSnapshot } from '@/../bindings/mo-gallery-desktop/models'
import {
  PlatformLoginError,
  isTerminalLoginState,
  usePlatformLogin,
} from '@/store/platform-login'

/** active = 还能操作（等扫码 / 待确认）；其余是收尾态，卡片只展示结果。 */
export type PlatformLoginCardPhase = 'active' | 'success' | 'failed' | 'canceled' | 'timeout'

/** 一张登录卡 = 一次登录请求（同一时刻只可能有一张在跑，Go 侧同一账号渠道串行）。 */
export type PlatformLoginCard = {
  id: string
  conversationId: string
  /**
   * 这张卡归属的助手消息 id（内建循环传）。有值时卡片跟着那条消息走；
   * 外部 CLI 桥拿不到消息 id，留空 —— 由宿主把它放在消息流末尾。
   */
  anchorMessageId?: string
  platform: string
  createdAt: number
  phase: PlatformLoginCardPhase
  /** 成功后由 Go 侧确认创建的账号。 */
  accountId?: string
  name?: string
  handle?: string
  avatar?: string
  /** 收尾后的可读说明：成功提示 / 失败原因 / 取消或超时说明。 */
  reason?: string
}

export type PlatformLoginCardSettlement =
  | { kind: 'success'; snapshot: platformLoginSnapshot }
  | { kind: 'failed'; reason: string }
  | { kind: 'cancelled'; reason: string }
  | { kind: 'timeout'; reason: string }
  /** 外部桥到点先回给模型：卡片仍在对话里等用户操作。 */
  | { kind: 'pending'; reason: string }

const cards = new Map<string, PlatformLoginCard>()
const listeners = new Set<() => void>()
let snapshot: PlatformLoginCard[] = []

function emitChange(): void {
  snapshot = [...cards.values()]
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function getSnapshot(): PlatformLoginCard[] {
  return snapshot
}

function updateCard(id: string, patch: Partial<PlatformLoginCard>): void {
  const current = cards.get(id)
  if (!current) return
  cards.set(id, { ...current, ...patch })
  emitChange()
}

/** 登录卡片是否挂载着。没挂载时工具不该发起登录（浮动窗等宿主可能没接这条 UI）。 */
export function hasPlatformLoginSurface(): boolean {
  return listeners.size > 0
}

/** 宿主级挂载点：没有归属消息的卡（外部 CLI 桥发起）。 */
export function usePlatformLoginCardsForConversation(conversationId: string | null): PlatformLoginCard[] {
  const items = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  return useMemo(() => {
    if (!conversationId) return []
    return items.filter(item => !item.anchorMessageId
      && (item.conversationId === conversationId || item.conversationId === ''))
  }, [items, conversationId])
}

/** 消息级挂载点：这条助手消息自己名下的登录卡。 */
export function usePlatformLoginCardsForMessage(messageId: string | undefined): PlatformLoginCard[] {
  const items = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  return useMemo(
    () => (messageId ? items.filter(item => item.anchorMessageId === messageId) : []),
    [items, messageId],
  )
}

/** 当前是否正有一次平台登录在进行（账号页 / 登录卡片 / 发布矩阵共用同一套单例会话）。 */
export function isPlatformLoginActive(): boolean {
  const session = usePlatformLogin.getState().session
  return Boolean(session && !isTerminalLoginState(session.state))
}

/**
 * 发起一次「对话内登录」：在消息流里登记卡片、以 ai-card 身份启动 Go 侧登录会话，等用户扫码
 * 并在卡片里确认创建账号后 resolve。取消 / 超时 / 失败都折成可读的结算，不抛错。
 */
export function requestPlatformLogin(params: {
  id: string
  conversationId: string
  anchorMessageId?: string
  platform: string
  signal?: AbortSignal
  /** 外部 Agent 运行时的单次调用上限：到点只回 pending，卡片与登录会话继续等。 */
  timeoutMs?: number
}): Promise<PlatformLoginCardSettlement> {
  if (params.signal?.aborted) {
    return Promise.resolve({ kind: 'cancelled', reason: '这一轮已中止，登录没有启动。' })
  }
  if (isPlatformLoginActive()) {
    return Promise.resolve({
      kind: 'failed',
      reason: '当前应用里已有一个平台登录在进行中（可能是账号页或发布矩阵刚打开的）。请等用户完成或取消后再试，不要重复发起。',
    })
  }
  if (!hasPlatformLoginSurface()) {
    return Promise.resolve({
      kind: 'failed',
      reason: '当前界面没有挂载 AI 登录卡片（可能不在对话页）。请让用户在 社媒平台 → 账号管理 → 添加账号 → 登录接入 里手动完成登录。',
    })
  }

  cards.set(params.id, {
    id: params.id,
    conversationId: params.conversationId,
    ...(params.anchorMessageId ? { anchorMessageId: params.anchorMessageId } : {}),
    platform: params.platform,
    createdAt: Date.now(),
    phase: 'active',
  })
  emitChange()

  return new Promise<PlatformLoginCardSettlement>((resolve) => {
    let cardDone = false
    let toolDone = false
    let bridgeTimer = 0

    const resolveTool = (settlement: PlatformLoginCardSettlement) => {
      if (toolDone) return
      toolDone = true
      window.clearTimeout(bridgeTimer)
      resolve(settlement)
    }

    /** 卡片进入收尾态（留在对话里当结果记录），同时把结算回给工具。 */
    const settleCard = (
      patch: Partial<PlatformLoginCard> & { phase: Exclude<PlatformLoginCardPhase, 'active'> },
      settlement: PlatformLoginCardSettlement,
    ) => {
      if (cardDone) return
      cardDone = true
      params.signal?.removeEventListener('abort', handleAbort)
      updateCard(params.id, patch)
      resolveTool(settlement)
    }

    const cancelActiveLogin = () => {
      if (isPlatformLoginActive()) void usePlatformLogin.getState().cancel()
    }

    const handleAbort = () => {
      const reason = '这一轮已中止，登录已取消。'
      if (!cardDone) cancelActiveLogin()
      settleCard({ phase: 'canceled', reason }, { kind: 'cancelled', reason })
    }
    params.signal?.addEventListener('abort', handleAbort, { once: true })

    // 外部桥（MCP 调用有时限）：到点不取消登录，只先把「卡片还在等」回给模型；
    // 卡片与登录会话继续留在对话里，之后用户完成 / 取消照样更新卡片。
    if (params.timeoutMs) {
      bridgeTimer = window.setTimeout(() => {
        if (cardDone) return
        resolveTool({
          kind: 'pending',
          reason: '登录卡片已留在对话里等用户操作，用户还没完成。请告诉用户直接在对话里的登录卡片中继续扫码 / 确认创建；不要再次调用 social_login_account，也不要等它返回再回复。',
        })
      }, params.timeoutMs)
    }

    // 立刻启动：store.start 在第一个 await 之前就会把 session 清空并记下 owner，
    // 卡片首帧不会误读到上一轮的终态快照。owner 传 ai-card，全局登录弹窗不会弹出。
    void usePlatformLogin.getState().start(params.platform, { owner: 'ai-card' }).then(
      (result) => {
        settleCard(
          {
            phase: 'success',
            ...(result.accountId ? { accountId: result.accountId } : {}),
            ...(result.name ? { name: result.name } : {}),
            ...(result.handle ? { handle: result.handle } : {}),
            ...(result.avatar ? { avatar: result.avatar } : {}),
            reason: result.message || '登录成功，账号已创建',
          },
          { kind: 'success', snapshot: result },
        )
      },
      (cause: unknown) => {
        if (cause instanceof PlatformLoginError) {
          const reason = cause.message || (
            cause.state === 'canceled' ? '用户取消了登录' : cause.state === 'timeout' ? '登录超时' : '登录失败'
          )
          if (cause.state === 'canceled') {
            settleCard({ phase: 'canceled', reason }, { kind: 'cancelled', reason })
          } else if (cause.state === 'timeout') {
            settleCard({ phase: 'timeout', reason }, { kind: 'timeout', reason })
          } else {
            settleCard({ phase: 'failed', reason }, { kind: 'failed', reason })
          }
          return
        }
        const reason = cause instanceof Error ? cause.message : String(cause)
        settleCard({ phase: 'failed', reason }, { kind: 'failed', reason })
      },
    )
  })
}

/** 确认卡片里识别到的账号（等价于弹窗里的「确认创建」）；失败时抛错给表单就地显示。 */
export async function confirmPlatformLoginCard(
  id: string,
  values: { customName: string; group: string; note: string },
): Promise<void> {
  const card = cards.get(id)
  if (!card || card.phase !== 'active') throw new Error('登录卡片已结束，无法再确认账号')
  await usePlatformLogin.getState().confirm(values.customName, values.group, values.note)
}

/** 用户取消登录（卡片上的 × / 取消按钮）：Go 侧会话取消后卡片会收成「已取消」。 */
export function cancelPlatformLoginCard(id: string): void {
  const card = cards.get(id)
  if (!card || card.phase !== 'active') return
  void usePlatformLogin.getState().cancel()
}

/** 关掉收尾态的卡片（只是移除界面记录，账号已经创建或登录早已结束）。 */
export function dismissPlatformLoginCard(id: string): void {
  const card = cards.get(id)
  if (!card || card.phase === 'active') return
  if (cards.delete(id)) emitChange()
}