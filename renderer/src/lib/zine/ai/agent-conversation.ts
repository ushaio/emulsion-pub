import type { ZineAgentTarget } from './request-target'

type ZineAgentRequest = { conversationId: string; target: ZineAgentTarget }
const conversations = new Map<string, ZineAgentRequest>()

export function registerZineAgentConversation(conversationId: string, target: ZineAgentTarget): () => void {
  if (conversations.has(target.requestId)) throw new Error('影集请求已经登记，不能重复运行。')
  conversations.set(target.requestId, { conversationId, target })
  return () => { conversations.delete(target.requestId) }
}

export function zineAgentRequest(requestId?: string): ZineAgentRequest {
  const request = requestId ? conversations.get(requestId) : undefined
  if (!request) throw new Error('影集请求身份缺失或已失效，请在 AI 面板重新发送请求。')
  return request
}
