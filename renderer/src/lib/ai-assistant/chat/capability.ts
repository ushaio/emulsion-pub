import type { ReactNode } from 'react'
import type { EditorAiMessageDto } from '@/lib/api/types'
import type { AssistantComposerProps } from '@/components/ai/AssistantComposer'

/**
 * 宿主能力位点：共享对话面板（`ConversationPanel`）负责会话生命周期、消息流、滚动与输入框挂载；
 * 「这个宿主到底能做什么」由能力对象注入 —— zine 的直改 Agent / 设计命令 / 成刊、
 * AI 对话页的聊天与生图、后续宿主的其它能力都挂在同一组位点上。
 *
 * 能力只决定「有哪些功能」，不决定外观：面板在哪个宿主里都是同一套样式，
 * 输入区缺哪项能力（生图、附件、扩展 mention）就不渲染对应控件。
 */
export type AiChatCapability = {
  /** 用于调试与测试的稳定标识（`ai-assistant` / `zine`）。 */
  id: string
  /** 面板头部：标题，以及标题右侧的可选状态点（悬停说明，例如「已设置系统提示」）。 */
  header: {
    title: string
    /** 有值时在标题右侧显示一个状态点。 */
    trailing?: string
  }
  /** 标题与面板级动作之间的宿主控件（模式切换等）。 */
  headerActions?: ReactNode
  /** 面板最右侧的宿主控件（关闭面板等）。 */
  headerTrailing?: ReactNode
  /** 消息区上方的固定块（系统提示编辑器 / 工具审批条）。 */
  banner?: ReactNode
  /** 输入区上方的宿主提示（模型不可用 / 成刊讨论条）。 */
  composerNotice?: ReactNode
  /** 消息区下方的宿主内容（成刊进程 / 直改运行状态）。 */
  messageFooter?: ReactNode
  /** 空会话时显示的引导内容。 */
  emptyState?: ReactNode
  welcome?: ReactNode
  starters?: ReactNode
  /** 单条消息的渲染。 */
  renderMessage: (message: EditorAiMessageDto) => ReactNode
  /** 输入区；`conversationKey` 与 `loadingConversation` 由面板注入。 */
  composer: Omit<AssistantComposerProps, 'conversationKey' | 'loadingConversation'>
  /** 完整面板级的错误条（会话加载、发送失败等）。 */
  error?: string
}
