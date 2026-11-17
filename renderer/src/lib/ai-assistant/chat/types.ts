import type { EditorAiMessageDto } from '@/lib/api/types'

export type SendOverrides = {
  input?: string
  images?: string[]
  /**
   * 重发某条历史消息时，用它把当时带的技能找回来 —— 气泡正文里只存用户自己的话，
   * 技能原文靠这个 id 重新拼进请求，否则重发会悄悄丢掉技能。
   */
  skillId?: string
}

export type AttachedImage = {
  id: string
  url: string
  status: 'loading' | 'ready'
}

export type ConversationRenameTarget = {
  id: string
  surface: 'sidebar' | 'header'
}

export type ConversationRuntimeCache = {
  messages: EditorAiMessageDto[]
  hasMoreMessages: boolean
  systemPrompt: string
  /** 会话上次使用的模型（宿主用它恢复模型选择）。 */
  lastModel?: string
}

export type MessageImageRef = {
  url: string
  photoId?: string
}

/**
 * 输入框上方那枚引用：只需要「谁说的」和内容。选中正文引出的引用没有整条消息可指，
 * 所以引用态只保留这三个字段，而不是拿一条假消息去凑 `EditorAiMessageDto`。
 */
export type AiQuotedMessage = Pick<EditorAiMessageDto, 'id' | 'role' | 'content'>

/** Composer state parked for an unpersisted temporary conversation, restored on 新对话. */
export type PendingComposerDraft = {
  input: string
  images: AttachedImage[]
  quote: AiQuotedMessage | null
  imageMode: boolean
  agentId: string
  /** 选中的专家 id；空串表示不使用专家。与 agentId（运行时）正交。 */
  expertId?: string
  modelOverride: boolean
  imageModelOverride: boolean
  model: string
  imageModel: string
  systemPrompt: string
  showSystemPrompt: boolean
}
