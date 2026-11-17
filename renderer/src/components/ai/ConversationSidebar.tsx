import { Loader2, MessageSquare, Plus } from 'lucide-react'
import type { EditorAiConversationDto } from '@/lib/api/types'
import type { ConversationRenameTarget } from '@/lib/ai-assistant/chat/types'
import { Button } from '@/components/ui/button'
import { ConversationRow } from './ConversationRow'
import './ai-workspace.css'

/**
 * 扁平的会话列表：AI 对话页、悬浮球与设计助手共用同一份排法 —— 对话不再按工作区分组，
 * 一条列表按 updatedAt 从新到旧排，加载更多只影响它自己。行本身在 ConversationRow 里。
 *
 * 两种「不能用」是分开的：
 * - `busy`：宿主整体锁（换成 zine 的直改任务在跑），整块列表连切换一起停。
 * - `replyingConversationId`：只有那一条会话的操作（改名 / 删除 / 右键菜单）停，
 *   其余会话、新建、加载更多、以及任何切换都照常。
 */
export function ConversationSidebar({
  conversations,
  hasMoreConversations,
  loadingMoreConversations,
  activeConversation,
  deletingConversationId,
  armedDeleteId,
  replyingConversationId,
  renameTarget,
  conversationTitleDraft,
  generatingTitleId,
  activeModelLabel,
  t,
  busy = false,
  onNew,
  onSwitch,
  onLoadMore,
  onStartRename,
  onCommitTitle,
  onTitleDraftChange,
  onCancelRename,
  onDeleteClick,
  onConversationMenu,
}: {
  conversations: EditorAiConversationDto[]
  hasMoreConversations: boolean
  loadingMoreConversations: boolean
  activeConversation: string | null
  deletingConversationId: string | null
  /** 删除已武装（图标处于确认态）的会话 id。 */
  armedDeleteId?: string | null
  /** 正在等 AI 回复的会话 id：只锁它自己的操作。 */
  replyingConversationId?: string | null
  renameTarget: ConversationRenameTarget | null
  conversationTitleDraft: string
  generatingTitleId: string | null
  activeModelLabel: string
  t: (key: string) => string
  busy?: boolean
  onNew: () => void
  onSwitch: (id: string) => void
  onLoadMore: () => void
  onStartRename: (id: string, surface: ConversationRenameTarget['surface']) => void
  onCommitTitle: (id: string) => void
  onTitleDraftChange: (value: string) => void
  onCancelRename: () => void
  onDeleteClick: (id: string) => void
  onConversationMenu: (menu: { id: string; x: number; y: number }) => void
}) {
  return (
    <aside className="ai-conversation-sidebar flex shrink-0 flex-col overflow-hidden border-r">
      <div className="ai-sidebar-header shrink-0">
        <Button type="button" disabled={busy} onClick={onNew} className="ai-sidebar-new">
          <Plus aria-hidden="true" />
          <span>{t('admin.ai_new_chat')}</span>
        </Button>
      </div>

      <div className="custom-scrollbar flex-1 overflow-y-auto">
        {conversations.length === 0 ? (
          <div className="ai-conversation-empty">
            <MessageSquare size={18} strokeWidth={1.5} aria-hidden="true" />
            <p>{t('admin.ai_no_conversations')}</p>
          </div>
        ) : (
          <div className="ai-conversation-list">
            {conversations.map(convo => {
              // 回复中只锁「这一条」：别处的会话照常可切、可改名、可删。
              const replying = replyingConversationId === convo.id
              return (
                <ConversationRow
                  key={convo.id}
                  conversation={convo}
                  active={activeConversation === convo.id}
                  busy={busy}
                  replying={replying}
                  deleting={deletingConversationId === convo.id}
                  deleteArmed={armedDeleteId === convo.id}
                  renaming={renameTarget?.id === convo.id && renameTarget.surface === 'sidebar'}
                  titleDraft={conversationTitleDraft}
                  renameDisabled={replying || generatingTitleId === convo.id || deletingConversationId !== null}
                  deleteDisabled={replying || deletingConversationId !== null}
                  t={t}
                  onSwitch={() => onSwitch(convo.id)}
                  onStartRename={() => onStartRename(convo.id, 'sidebar')}
                  onCommitTitle={() => onCommitTitle(convo.id)}
                  onTitleDraftChange={onTitleDraftChange}
                  onCancelRename={onCancelRename}
                  onDeleteClick={() => onDeleteClick(convo.id)}
                  onMenu={onConversationMenu}
                />
              )
            })}

            {hasMoreConversations && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy || loadingMoreConversations}
                onClick={() => void onLoadMore()}
                className="ai-conversation-load-more"
              >
                {loadingMoreConversations && <Loader2 className="animate-spin" aria-hidden="true" />}
                {t('admin.ai_load_more_conversations')}
              </Button>
            )}
          </div>
        )}
      </div>

      <div className="ai-sidebar-footer">
        <span className="ai-sidebar-footer__status" aria-hidden="true" />
        <span className="ai-sidebar-footer__model" title={activeModelLabel}>{activeModelLabel}</span>
      </div>
    </aside>
  )
}
