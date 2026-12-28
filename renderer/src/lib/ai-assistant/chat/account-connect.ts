/**
 * AI 对话里的「添加社媒账号」卡片：把「社媒平台」页面的 添加账号 / 登录接入 交互原样搬进
 * AI 对话的消息流（与登录卡片 platform-login-card.ts、落稿卡 draft/article.ts 同一套挂载：
 * 模块级 store + useSyncExternalStore；内建循环传 anchorMessageId 挂在助手消息下，外部桥
 * 没有锚点由宿主挂在消息流末尾）。
 *
 * 与 `user-question.ts`（模型的一次提问，等用户回答，超时收起）不同，这里不是提问——
 * 工具打开卡片后立即返回（模型这一轮就此结束），卡片一直留在对话里等用户操作，**没有超时**：
 *
 *   - step 'platform'：选平台（平台瓦片，与社媒平台页同一套平台标记 / 禁用原因）；
 *   - step 'method'：选录入方式（登录接入 / 手动登记，与页面「添加账号」一致）；
 *   - 登录接入：交给登录卡片（PlatformLoginInline + requestPlatformLogin，同一套 Go 登录会话：
 *     扫码 / 验证码 → 确认账号表单 → 确认创建）；
 *   - 手动登记：卡片内联表单（与页面「添加账号」同一套字段）→ 保存到账号清单；
 *   - step 'done'：完成后的结果行，点关闭才移除。
 */
import { useMemo, useSyncExternalStore } from 'react'

export type AccountConnectStep = 'platform' | 'method' | 'manual' | 'done'

export type AccountConnectOutcome = {
  kind: 'created'
  name: string
  handle?: string
  platform?: string
  accountId?: string
}

export type AccountConnectCard = {
  id: string
  conversationId: string
  /** 卡片归属的助手消息 id（内建循环传）；外部桥留空，由宿主挂在消息流末尾。 */
  anchorMessageId?: string
  createdAt: number
  step: AccountConnectStep
  /** 用户选中的平台 slug。 */
  platform?: string
  outcome?: AccountConnectOutcome
}

const cards = new Map<string, AccountConnectCard>()
const listeners = new Set<() => void>()
let snapshot: AccountConnectCard[] = []

function emitChange(): void {
  snapshot = [...cards.values()]
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function getSnapshot(): AccountConnectCard[] {
  return snapshot
}

function update(id: string, patch: Partial<AccountConnectCard>): void {
  const current = cards.get(id)
  if (!current) return
  cards.set(id, { ...current, ...patch })
  emitChange()
}

/** 卡片宿主是否挂载着（没挂载时工具直接说明，而不是打开一张没人显示的卡）。 */
export function hasAccountConnectSurface(): boolean {
  return listeners.size > 0
}

/** 宿主级挂载点：没有归属消息的卡（外部 CLI 桥发起）。 */
export function useAccountConnectCardsForConversation(conversationId: string | null): AccountConnectCard[] {
  const items = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  return useMemo(() => {
    if (!conversationId) return []
    return items.filter(item => !item.anchorMessageId && item.conversationId === conversationId)
  }, [items, conversationId])
}

/** 消息级挂载点：这条助手消息自己名下的卡（内建循环发起）。 */
export function useAccountConnectCardsForMessage(messageId: string | undefined): AccountConnectCard[] {
  const items = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  return useMemo(
    () => (messageId ? items.filter(item => item.anchorMessageId === messageId) : []),
    [items, messageId],
  )
}

/**
 * 打开一张「添加社媒账号」卡片。
 * 给了 platform 就从「录入方式」开始（平台已知）；否则从「选平台」开始。
 */
export function openAccountConnectCard(params: {
  id: string
  conversationId: string
  anchorMessageId?: string
  platform?: string
}): AccountConnectCard {
  const card: AccountConnectCard = {
    id: params.id,
    conversationId: params.conversationId,
    ...(params.anchorMessageId ? { anchorMessageId: params.anchorMessageId } : {}),
    createdAt: Date.now(),
    step: params.platform ? 'method' : 'platform',
    ...(params.platform ? { platform: params.platform } : {}),
  }
  cards.set(card.id, card)
  emitChange()
  return card
}

/** 选平台之后进入「录入方式」。 */
export function chooseAccountConnectPlatform(id: string, platform: string): void {
  const card = cards.get(id)
  if (!card || card.step !== 'platform') return
  update(id, { platform, step: 'method' })
}

/** 「录入方式」里选了手动登记。 */
export function chooseAccountConnectManual(id: string): void {
  const card = cards.get(id)
  if (!card || !card.platform || card.step !== 'method') return
  update(id, { step: 'manual' })
}

/** 从「录入方式 / 手动登记」退回选平台。 */
export function backToAccountConnectPlatforms(id: string): void {
  const card = cards.get(id)
  if (!card || card.step === 'done') return
  update(id, { step: 'platform', platform: undefined })
}

/** 手动登记保存成功（或其它直接完成的情况）：卡片收成一行结果。 */
export function completeAccountConnectCard(id: string, outcome: AccountConnectOutcome): void {
  const card = cards.get(id)
  if (!card) return
  update(id, { step: 'done', outcome })
}

/** 关闭 / 取消卡片（未完成的直接移除；结果行点了关闭也移除）。 */
export function dismissAccountConnectCard(id: string): void {
  if (cards.delete(id)) emitChange()
}