const conversations = new Map<symbol, string>()

export function registerZineAgentConversation(conversationId: string): () => void {
  const token = Symbol()
  conversations.set(token, conversationId)
  return () => { conversations.delete(token) }
}

export function zineAgentConversationId(): string {
  const ids = new Set(conversations.values())
  if (ids.size !== 1) {
    throw new Error(ids.size === 0
      ? '当前没有运行中的 AI 会话，无法归属影集改动集。请在 AI 面板发起请求。'
      : '当前有多个 AI 会话正在运行，无法确定影集改动归属。请等待其他会话完成后重试。')
  }
  return ids.values().next().value!
}
