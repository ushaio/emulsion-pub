import { ScrollArea } from '@/components/ui/scroll-area'
import { useState } from 'react'
import { Loader2, MessageSquare, Plus, Search, X } from 'lucide-react'
import type { EditorAiConversationDto } from '@/lib/api/types'
import type { ConversationRenameTarget } from '@/lib/ai-assistant/chat/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useLanguage } from '@/contexts/LanguageContext'
import { ConversationRow } from './ConversationRow'
import './ai-workspace.css'

/**
 * AI 对话页、悬浮球与设计助手共用会话列表，按更新时间分组，行操作在 ConversationRow。
 *
 * 两种「不能用」是分开的：
 * - `busy`：宿主整体锁（换成 zine 的直改任务在跑），整块列表连切换一起停。
 * - `replyingConversationId`：只有那一条会话的操作（生成标题 / 改名 / 删除）停，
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
  onGenerateTitle,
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
  onGenerateTitle: (id: string) => void
}) {
  const { locale } = useLanguage()
  const [query, setQuery] = useState('')
  const search = query.trim().toLocaleLowerCase()
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  const groups = [
    { label: locale === 'zh' ? '今天' : 'Today', items: [] as EditorAiConversationDto[] },
    { label: locale === 'zh' ? '昨天' : 'Yesterday', items: [] as EditorAiConversationDto[] },
    { label: locale === 'zh' ? '更早' : 'Earlier', items: [] as EditorAiConversationDto[] },
  ]
  for (const conversation of conversations) {
    if (search && !(conversation.title || t('admin.ai_new_chat')).toLocaleLowerCase().includes(search)) continue
    const updatedAt = new Date(conversation.updatedAt).getTime()
    groups[updatedAt >= today.getTime() ? 0 : updatedAt >= yesterday.getTime() ? 1 : 2].items.push(conversation)
  }
  const hasResults = groups.some(group => group.items.length > 0)

  return (
    <aside className="ai-conversation-sidebar flex shrink-0 flex-col overflow-hidden border-r">
      <div className="ai-sidebar-header shrink-0">
        <Button type="button" disabled={busy} onClick={onNew} className="ai-sidebar-new">
          <Plus aria-hidden="true" />
          <span>{t('admin.ai_new_chat')}</span>
        </Button>
      </div>

      <div className="ai-conversation-search">
        <Search size={14} aria-hidden="true" />
        <Input type="search" value={query} onChange={event => setQuery(event.target.value)} disabled={busy}
          placeholder={locale === 'zh' ? '搜索会话…' : 'Search conversations…'}
          aria-label={locale === 'zh' ? '搜索已加载的会话' : 'Search loaded conversations'} />
        {query && <Button type="button" variant="ghost" size="icon-xs" aria-label={locale === 'zh' ? '清除搜索' : 'Clear search'} onClick={() => setQuery('')}><X /></Button>}
      </div>

      <ScrollArea className="flex-1">
        {conversations.length === 0 ? (
          <div className="ai-conversation-empty">
            <MessageSquare size={18} strokeWidth={1.5} aria-hidden="true" />
            <p>{t('admin.ai_no_conversations')}</p>
          </div>
        ) : (
          <div className="ai-conversation-list">
            {!hasResults && <p className="ai-conversation-search-empty" role="status">{locale === 'zh' ? '没有匹配的会话' : 'No matching conversations'}</p>}
            {groups.filter(group => group.items.length > 0).map(group => (
              <section key={group.label} className="ai-conversation-group" aria-label={group.label}>
                <h3 className="ai-conversation-group__label">{group.label}</h3>
                {group.items.map(convo => {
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
                      generatingTitle={generatingTitleId === convo.id}
                      generateTitleDisabled={busy || replying || generatingTitleId !== null || deletingConversationId !== null}
                      deleteDisabled={replying || deletingConversationId !== null}
                      t={t}
                      onSwitch={() => onSwitch(convo.id)}
                      onStartRename={() => onStartRename(convo.id, 'sidebar')}
                      onCommitTitle={() => onCommitTitle(convo.id)}
                      onTitleDraftChange={onTitleDraftChange}
                      onCancelRename={onCancelRename}
                      onDeleteClick={() => onDeleteClick(convo.id)}
                      onGenerateTitle={() => onGenerateTitle(convo.id)}
                    />
                  )
                })}
              </section>
            ))}

            {hasMoreConversations && (
              <>
              {search && <p className="ai-conversation-search-note">{locale === 'zh' ? '搜索范围为已加载会话，可继续加载更早记录。' : 'Searching loaded conversations. Load earlier history to search more.'}</p>}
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
              </>
            )}
          </div>
        )}
      </ScrollArea>

    </aside>
  )
}
