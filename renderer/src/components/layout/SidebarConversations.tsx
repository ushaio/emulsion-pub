import { Loader2, MessageSquare, Search, X } from 'lucide-react'
import { useState } from 'react'

import { ScrollArea } from '@/components/ui/scroll-area'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ConversationRow } from '@/components/ai/ConversationRow'
import { useLanguage } from '@/contexts/LanguageContext'
import { useAiConversationBridge } from '@/hooks/useAiConversationBridge'
import { useAiConversationSidebar } from '@/store/ai-conversation-sidebar'
import '@/components/ai/ai-workspace.css'
import './Sidebar.css'

/**
 * 全局侧栏下半部分的「对话」区块。
 *
 * 会话数据与操作来自 `useAiConversationSidebar` 桥（由 AiAssistantPage 同步与登记）；
 * 在别的页面里命令为空，此时仍可浏览最近一次同步的列表，点击会话 / 加载更多走
 * `useAiConversationBridge`——写入 request 并跳回 `/ai-assistant`。
 * 折叠态下同一组件放进浮层（Popover）里复用。
 */
export function SidebarConversations({
  showHeader = true,
  className = '',
  onNavigate,
}: {
  showHeader?: boolean
  className?: string
  onNavigate?: () => void
}) {
  const { t, locale } = useLanguage()
  const zh = locale === 'zh'
  const bridge = useAiConversationBridge()
  const sidebar = useAiConversationSidebar()
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState('')

  const {
    conversations,
    commands,
    hasMoreConversations,
    loadingMoreConversations,
    loading,
    activeConversation,
    deletingConversationId,
    armedDeleteId,
    replyingConversationId,
    renameTarget,
    conversationTitleDraft,
    generatingTitleId,
  } = sidebar

  const search = query.trim().toLocaleLowerCase()
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  const groups = [
    { label: zh ? '今天' : 'Today', items: [] as typeof conversations },
    { label: zh ? '昨天' : 'Yesterday', items: [] as typeof conversations },
    { label: zh ? '更早' : 'Earlier', items: [] as typeof conversations },
  ]
  for (const conversation of conversations) {
    if (search && !(conversation.title || t('admin.ai_new_chat')).toLocaleLowerCase().includes(search)) continue
    const updatedAt = new Date(conversation.updatedAt).getTime()
    groups[updatedAt >= today.getTime() ? 0 : updatedAt >= yesterday.getTime() ? 1 : 2].items.push(conversation)
  }
  const hasResults = groups.some(group => group.items.length > 0)

  return (
    <div className={`desktop-sidebar-convos-panel ${className}`}>
      {showHeader && (
        <div className="desktop-sidebar-section-head">
          <span className="desktop-sidebar-section-label">{zh ? '对话' : 'Conversations'}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="desktop-sidebar-icon-btn"
            aria-label={zh ? '搜索对话' : 'Search conversations'}
            aria-pressed={searching}
            title={zh ? '搜索对话' : 'Search conversations'}
            onClick={() => {
              setSearching(value => !value)
              if (searching) setQuery('')
            }}
          >
            <Search size={14} />
          </Button>
        </div>
      )}

      {searching && (
        <div className="desktop-sidebar-conv-search">
          <Search size={13} aria-hidden="true" />
          <Input
            autoFocus
            type="search"
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder={zh ? '搜索对话…' : 'Search conversations…'}
            aria-label={zh ? '搜索对话' : 'Search conversations'}
            className="h-7 border-0 bg-transparent px-0 text-xs shadow-none focus-visible:ring-0"
          />
          {query && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="desktop-sidebar-icon-btn"
              aria-label={zh ? '清除搜索' : 'Clear search'}
              onClick={() => setQuery('')}
            >
              <X size={12} />
            </Button>
          )}
        </div>
      )}

      <ScrollArea className="min-h-0 flex-1" contentClassName="desktop-sidebar-conv-list">
        {conversations.length === 0 ? (
          <div className="desktop-sidebar-conv-empty">
            <MessageSquare size={18} strokeWidth={1.5} aria-hidden="true" />
            <p>{t('admin.ai_no_conversations')}</p>
          </div>
        ) : (
          <>
            {!hasResults && (
              <p className="desktop-sidebar-conv-note" role="status">
                {zh ? '没有匹配的对话' : 'No matching conversations'}
              </p>
            )}
            {groups.filter(group => group.items.length > 0).map(group => (
              <section key={group.label} className="desktop-sidebar-conv-group" aria-label={group.label}>
                <h3 className="desktop-sidebar-conv-label">{group.label}</h3>
                {group.items.map(convo => {
                  const replying = replyingConversationId === convo.id
                  return (
                    <ConversationRow
                      key={convo.id}
                      conversation={convo}
                      active={bridge.onAiPage && activeConversation === convo.id}
                      busy={loading}
                      replying={replying}
                      deleting={deletingConversationId === convo.id}
                      deleteArmed={armedDeleteId === convo.id}
                      renaming={renameTarget?.id === convo.id && renameTarget.surface === 'sidebar'}
                      titleDraft={conversationTitleDraft}
                      renameDisabled={replying || generatingTitleId === convo.id || deletingConversationId !== null}
                      generatingTitle={generatingTitleId === convo.id}
                      generateTitleDisabled={loading || replying || generatingTitleId !== null || deletingConversationId !== null}
                      deleteDisabled={replying || deletingConversationId !== null}
                      t={t}
                      onSwitch={() => {
                        bridge.switchConversation(convo.id)
                        onNavigate?.()
                      }}
                      onStartRename={() => commands?.onStartRename(convo.id, 'sidebar')}
                      onCommitTitle={() => commands?.onCommitTitle(convo.id)}
                      onTitleDraftChange={value => commands?.onTitleDraftChange(value)}
                      onCancelRename={() => commands?.onCancelRename()}
                      onDeleteClick={() => commands?.onDeleteClick(convo.id)}
                      onGenerateTitle={() => commands?.onGenerateTitle(convo.id)}
                    />
                  )
                })}
              </section>
            ))}

            {hasMoreConversations && commands && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={loading || loadingMoreConversations}
                onClick={() => commands.onLoadMore()}
                className="desktop-sidebar-conv-load-more"
              >
                {loadingMoreConversations && <Loader2 className="animate-spin" aria-hidden="true" />}
                {t('admin.ai_load_more_conversations')}
              </Button>
            )}
          </>
        )}
      </ScrollArea>
    </div>
  )
}