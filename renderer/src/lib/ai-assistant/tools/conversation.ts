/**
 * `read_conversation`：按 Session ID 读取本地数据库里某条历史会话的原始内容（只读）。
 *
 * Session ID 就是 `AiConversation.id`——用户在对话列表右键「复制 Session ID」拿到的
 * 那串 id（本地 `editor-ai.db` 主键，形如 24 位十六进制）。Agent 拿到它以后可以回到
 * 该会话的原始消息（`AiMessage`，按 conversationId 关联）继续分析、引用或总结，
 * 而不必让用户把整段对话复制粘贴过来。
 *
 * 与 `read_article` 同构：
 *  - 长会话按消息分页（offset / limit），返回 `messageCount` / `hasMore` / `nextOffset`；
 *  - 单条消息正文超过上限会截断，并标 `contentTruncated` / `contentChars` /
 *    `contentTotalChars`；`metadata` 不返回（体积大且不是正文）。
 *  - 只读，不修改任何数据；找不到就明确报「没找到」，不要让模型编造。
 */
import type { EditorAiRuntimeTool } from '@mo-gallery/ai-agent'
import { GetEditorAiConversation } from '@/lib/api/editor-ai-bridge'

export const READ_CONVERSATION_TOOL = 'read_conversation'

/** 单次最多返回多少条消息：默认 30，上限 100。 */
export const CONVERSATION_MESSAGE_DEFAULT_LIMIT = 30
export const CONVERSATION_MESSAGE_MAX_LIMIT = 100
/** 单条消息正文单次最多返回多少字符：整段超长正文塞进上下文会挤掉别的信息。 */
export const CONVERSATION_MESSAGE_CONTENT_MAX_CHARS = 12000

const READ_CONVERSATION_DESCRIPTION = [
  'Read one saved AI conversation from the local conversation database (editor-ai.db) by its Session ID, in chronological order.',
  'The Session ID is the conversation\'s id shown by the conversation list\'s right-click menu item "复制 Session ID" (usually a 24-character lowercase hex id). Use the exact id the user provides; never guess one or reuse an example.',
  'Returns the conversation metadata plus its messages (index, role, content, status, model, createdAt).',
  'Long conversations are paginated by message: the result carries messageCount, returned, hasMore and nextOffset — call again with offset = nextOffset to continue reading.',
  'A very long message body is capped at 12000 characters and flagged contentTruncated with contentChars / contentTotalChars.',
  'Read-only. If you have not read a message with this tool, do not claim what the earlier conversation said.',
].join(' ')

const READ_CONVERSATION_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    sessionId: {
      type: 'string',
      description: 'The exact Session ID the user copied from the conversation list (the conversation id in the local editor-ai.db). Never guess or reuse an example id.',
    },
    offset: {
      type: 'integer',
      description: 'Message index to start from (0-based); omit to start at the first message.',
    },
    limit: {
      type: 'integer',
      description: `Maximum number of messages to return. Default ${CONVERSATION_MESSAGE_DEFAULT_LIMIT}, maximum ${CONVERSATION_MESSAGE_MAX_LIMIT}.`,
    },
  },
  required: ['sessionId'],
  additionalProperties: false,
}

/** 注入本轮上下文的一句话：告诉模型什么时候、怎么用这个工具。 */
export const CONVERSATION_TOOLS_HINT = [
  'The user\'s past AI chat sessions are stored locally and the tool read_conversation reads one by its Session ID.',
  'When the user gives a Session ID (they copy it from the conversation list\'s right-click menu → 复制 Session ID) and asks you to inspect, summarize or continue that conversation, call read_conversation with that id instead of asking them to paste the transcript.',
  'Use the exact id provided; never invent one. If the result has hasMore, page with offset = nextOffset before concluding.',
].join(' ')

export async function executeReadConversation(args: unknown): Promise<unknown> {
  const value = args && typeof args === 'object' ? (args as Record<string, unknown>) : {}
  const sessionId = typeof value.sessionId === 'string' ? value.sessionId.trim() : ''
  if (!sessionId) {
    return { error: '缺少 sessionId：请使用用户从会话列表右键「复制 Session ID」拿到的那个 id。' }
  }
  const offset = typeof value.offset === 'number' && value.offset > 0 ? Math.floor(value.offset) : 0
  const requested = typeof value.limit === 'number' && value.limit > 0
    ? Math.floor(value.limit)
    : CONVERSATION_MESSAGE_DEFAULT_LIMIT
  const limit = Math.min(requested, CONVERSATION_MESSAGE_MAX_LIMIT)

  let conversation
  try {
    conversation = await GetEditorAiConversation(sessionId)
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause ?? '')
    return {
      error: `没有找到或无法读取这条会话（${sessionId}）：${message || '未知错误'}。请确认 Session ID 是否完整正确（可从对话列表右键「复制 Session ID」获取）。`,
    }
  }
  if (!conversation || conversation.id !== sessionId) {
    return { error: `没有找到这条会话：${sessionId}` }
  }

  const messages = conversation.messages ?? []
  const slice = messages.slice(offset, offset + limit)
  const nextOffset = offset + slice.length
  const hasMore = nextOffset < messages.length
  let anyTruncated = false
  const outputMessages = slice.map((message, index) => {
    const content = message.content ?? ''
    const truncated = content.length > CONVERSATION_MESSAGE_CONTENT_MAX_CHARS
    if (truncated) anyTruncated = true
    return {
      index: offset + index,
      id: message.id,
      role: message.role,
      content: truncated ? content.slice(0, CONVERSATION_MESSAGE_CONTENT_MAX_CHARS) : content,
      contentChars: truncated ? CONVERSATION_MESSAGE_CONTENT_MAX_CHARS : content.length,
      contentTotalChars: content.length,
      ...(truncated ? { contentTruncated: true } : {}),
      status: message.status,
      ...(message.model ? { model: message.model } : {}),
      ...(message.action ? { action: message.action } : {}),
      createdAt: message.createdAt,
    }
  })

  const notes: string[] = []
  if (hasMore) notes.push(`还有 ${messages.length - nextOffset} 条消息未读，继续读就把 offset 设为 ${nextOffset}。`)
  if (anyTruncated) notes.push(`有消息正文超过 ${CONVERSATION_MESSAGE_CONTENT_MAX_CHARS} 字符，已截断并标 contentTruncated。`)

  return {
    sessionId,
    conversation: {
      id: conversation.id,
      title: conversation.title ?? '',
      ...(conversation.summary ? { summary: conversation.summary } : {}),
      scopeId: conversation.scopeId,
      ...(conversation.workspace ? { workspace: conversation.workspace } : {}),
      ...(conversation.agentKind ? { agentKind: conversation.agentKind } : {}),
      ...(conversation.lastModel ? { lastModel: conversation.lastModel } : {}),
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
    },
    messageCount: messages.length,
    offset,
    returned: outputMessages.length,
    hasMore,
    ...(hasMore ? { nextOffset } : {}),
    messages: outputMessages,
    ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
  }
}

/** 给内建模型装「按 Session ID 读会话」工具：只读、与页面无关，模型支持工具调用就装上。 */
export function buildConversationTools(): Record<string, EditorAiRuntimeTool> {
  return {
    [READ_CONVERSATION_TOOL]: {
      description: READ_CONVERSATION_DESCRIPTION,
      inputSchema: READ_CONVERSATION_INPUT_SCHEMA as unknown as Record<string, unknown>,
      execute: async (value: unknown) => executeReadConversation(value),
    },
  }
}