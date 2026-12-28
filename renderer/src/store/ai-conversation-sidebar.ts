import { create } from 'zustand'

import type { EditorAiConversationDto } from '@/lib/api/types'
import type { ConversationRenameTarget } from '@/lib/ai-assistant/chat/types'

/**
 * 全局侧栏里的「对话」区块与 AI 对话页之间的桥。
 *
 * 会话列表的一切状态（列表、当前会话、重命名 / 删除武装 / 生成标题）都由
 * `AiAssistantPage` 持有——那里还牵着消息缓存、草稿、发送中断等一大串状态，
 * 不把状态搬出来。AI 对话页每次可见时把快照写进这里，并登记一组操作命令；
 * 页面被 `<Activity mode="hidden">` 缓存到后台时 effect 会销毁、命令清空，
 * 此时侧栏仍能展示最后一次快照：
 * - 点击会话 / 新建写入 `request` 并跳回 `/ai-assistant`，由页面在再次可见后消费；
 * - 改名 / 删除 / 生成标题由侧栏直接就地完成（调接口并更新这里保存的快照），
 *   完成的变更记进 `pendingOps`，页面重新可见后并入它自己的状态，不跳转页面。
 */

export type AiConversationSidebarRequest =
  | { type: 'new' }
  | { type: 'switch'; id: string }

/** 侧栏在页面不可见时直接完成的会话变更，等页面重新可见后并入其状态。 */
export type AiConversationSidebarOp =
  | { type: 'remove'; id: string }
  | { type: 'update'; conversation: EditorAiConversationDto }

export interface AiConversationSidebarCommands {
  onNew: () => void
  onSwitch: (id: string) => void
  onLoadMore: () => void
  onStartRename: (id: string, surface: ConversationRenameTarget['surface']) => void
  onCommitTitle: (id: string) => void
  onTitleDraftChange: (value: string) => void
  onCancelRename: () => void
  onDeleteClick: (id: string) => void
  onGenerateTitle: (id: string) => void
}

export interface AiConversationSidebarSnapshot {
  /** AI 对话页是否已经完成过一次加载（未加载前侧栏不显示「暂无对话」误导）。 */
  ready: boolean
  conversations: EditorAiConversationDto[]
  hasMoreConversations: boolean
  loadingMoreConversations: boolean
  loading: boolean
  activeConversation: string | null
  deletingConversationId: string | null
  armedDeleteId: string | null
  replyingConversationId: string | null
  renameTarget: ConversationRenameTarget | null
  conversationTitleDraft: string
  generatingTitleId: string | null
}

interface AiConversationSidebarState extends AiConversationSidebarSnapshot {
  /** AI 对话页可见时登记的操作集合；页面被隐藏后为 null。 */
  commands: AiConversationSidebarCommands | null
  /** 页面不可见时侧栏留下的待办：回到 AI 对话页后由页面消费。 */
  request: AiConversationSidebarRequest | null
  /** 页面不可见时侧栏直接完成的变更：回到 AI 对话页后由页面并入自己的会话列表。 */
  pendingOps: AiConversationSidebarOp[]
  setSnapshot: (snapshot: AiConversationSidebarSnapshot) => void
  /** 侧栏在 AI 对话页从未挂载过时自己拉一次首页会话（之后由页面接管）。 */
  hydrateConversations: (conversations: EditorAiConversationDto[], hasMoreConversations: boolean) => void
  setCommands: (commands: AiConversationSidebarCommands | null) => void
  setRequest: (request: AiConversationSidebarRequest | null) => void
  /** 侧栏就地删除成功后：从快照移除并记一条待并入操作。 */
  removeConversation: (id: string) => void
  /** 侧栏就地改名 / 生成标题成功后：更新快照里的会话并记一条待并入操作。 */
  updateConversation: (conversation: EditorAiConversationDto) => void
  /** 取出并清空待并入操作（由 AI 对话页在可见时调用）。 */
  takePendingOps: () => AiConversationSidebarOp[]
}

const EMPTY_SNAPSHOT: AiConversationSidebarSnapshot = {
  ready: false,
  conversations: [],
  hasMoreConversations: false,
  loadingMoreConversations: false,
  loading: false,
  activeConversation: null,
  deletingConversationId: null,
  armedDeleteId: null,
  replyingConversationId: null,
  renameTarget: null,
  conversationTitleDraft: '',
  generatingTitleId: null,
}

export const useAiConversationSidebar = create<AiConversationSidebarState>()((set, get) => ({
  ...EMPTY_SNAPSHOT,
  commands: null,
  request: null,
  pendingOps: [],
  setSnapshot: (snapshot) => set(snapshot),
  hydrateConversations: (conversations, hasMoreConversations) =>
    set({ ready: true, conversations, hasMoreConversations }),
  setCommands: (commands) => set({ commands }),
  setRequest: (request) => set({ request }),
  removeConversation: (id) => set((state) => ({
    conversations: state.conversations.filter(conversation => conversation.id !== id),
    armedDeleteId: state.armedDeleteId === id ? null : state.armedDeleteId,
    pendingOps: [...state.pendingOps, { type: 'remove', id }],
  })),
  updateConversation: (conversation) => set((state) => ({
    conversations: state.conversations.map(item => item.id === conversation.id ? conversation : item),
    pendingOps: [...state.pendingOps, { type: 'update', conversation }],
  })),
  takePendingOps: () => {
    const ops = get().pendingOps
    if (ops.length > 0) set({ pendingOps: [] })
    return ops
  },
}))