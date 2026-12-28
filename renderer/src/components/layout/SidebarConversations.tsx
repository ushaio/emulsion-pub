import { Loader2, MessageSquare, Search, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'

import { ScrollArea } from '@/components/ui/scroll-area'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ConversationRow } from '@/components/ai/ConversationRow'
import { useLanguage } from '@/contexts/LanguageContext'
import { useAiConversationBridge } from '@/hooks/useAiConversationBridge'
import { DeleteEditorAiConversation, UpdateEditorAiConversation } from '@/lib/api/editor-ai-bridge'
import { generateEditorAiConversationTitle } from '@/lib/api/editor-ai-local'
import type { EditorAiConversationDto } from '@/lib/api/types'
import { useAiConversationSidebar } from '@/store/ai-conversation-sidebar'
import '@/components/ai/ai-workspace.css'
import './Sidebar.css'

/** 与 AI 对话页一致的两次点击删除确认窗口。 */
const DELETE_ARM_TIMEOUT_MS = 3000

/**
 * 全局侧栏下半部分的「对话」区块。
 *
 * 会话数据与操作来自 `useAiConversationSidebar` 桥（由 AiAssistantPage 同步与登记）；
 * 在别的页面里命令为空，此时仍可浏览最近一次同步的列表：
 * - 点击会话 / 新建走 `useAiConversationBridge`——写入 request 并跳回 `/ai-assistant`；
 * - 改名 / 删除 / 生成标题就地完成（直接调接口、更新桥里的快照，并把变更记进
 *   `pendingOps` 等 AI 对话页重新可见后并入），不跳转页面。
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

  // ── 页面命令未登记（AI 对话页被隐藏 / 尚未挂载）时的就地操作状态 ──
  const [localDeleteArmedId, setLocalDeleteArmedId] = useState<string | null>(null)
  const localDeleteArmTimerRef = useRef<number | null>(null)
  const [localDeletingId, setLocalDeletingId] = useState<string | null>(null)
  const [localRenameId, setLocalRenameId] = useState<string | null>(null)
  const [localTitleDraft, setLocalTitleDraft] = useState('')
  const [localGeneratingTitleId, setLocalGeneratingTitleId] = useState<string | null>(null)

  const clearLocalDeleteArm = () => {
    if (localDeleteArmTimerRef.current !== null) {
      window.clearTimeout(localDeleteArmTimerRef.current)
      localDeleteArmTimerRef.current = null
    }
    setLocalDeleteArmedId(null)
  }

  useEffect(() => () => {
    if (localDeleteArmTimerRef.current !== null) {
      window.clearTimeout(localDeleteArmTimerRef.current)
      localDeleteArmTimerRef.current = null
    }
  }, [])

  const startLocalRename = (conversation: EditorAiConversationDto) => {
    clearLocalDeleteArm()
    setLocalTitleDraft(conversation.title || t('admin.ai_new_chat'))
    setLocalRenameId(conversation.id)
  }

  const commitLocalTitle = async (id: string) => {
    if (localRenameId !== id) return
    const conversation = useAiConversationSidebar.getState().conversations.find(item => item.id === id)
    const title = localTitleDraft.replace(/\s+/g, ' ').trim()
    setLocalRenameId(null)
    if (!conversation || !title || title === conversation.title) return
    const previous = conversation
    useAiConversationSidebar.getState().updateConversation({ ...conversation, title, updatedAt: new Date().toISOString() })
    try {
      await UpdateEditorAiConversation(id, { title })
    } catch (error) {
      useAiConversationSidebar.getState().updateConversation(previous)
      toast.error(error instanceof Error ? error.message : t('admin.ai_rename_failed'))
    }
  }

  const generateLocalTitle = async (id: string) => {
    if (localGeneratingTitleId) return
    clearLocalDeleteArm()
    setLocalRenameId(null)
    setLocalGeneratingTitleId(id)
    try {
      const updated = await generateEditorAiConversationTitle(id)
      useAiConversationSidebar.getState().updateConversation(updated)
      toast.success(t('admin.ai_generate_title_success'))
    } catch (error) {
      const message = error instanceof Error && error.message === 'AI_CONVERSATION_EMPTY'
        ? t('admin.ai_generate_title_empty')
        : error instanceof Error && error.message !== 'AI_TITLE_EMPTY'
          ? error.message
          : t('admin.ai_generate_title_failed')
      toast.error(message)
    } finally {
      setLocalGeneratingTitleId(current => current === id ? null : current)
    }
  }

  const deleteLocalConversation = async (id: string) => {
    if (localDeletingId) return
    setLocalDeletingId(id)
    try {
      await DeleteEditorAiConversation(id)
      useAiConversationSidebar.getState().removeConversation(id)
      toast.success(t('admin.ai_conversation_deleted'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('common.error'))
    } finally {
      setLocalDeletingId(current => current === id ? null : current)
    }
  }

  const handleLocalDeleteClick = (id: string) => {
    // 两次点击：第一次只是武装（图标换勾），同一条再点一次才真删；3 秒自动撤回。
    if (localDeleteArmedId === id) {
      clearLocalDeleteArm()
      void deleteLocalConversation(id)
      return
    }
    clearLocalDeleteArm()
    setLocalDeleteArmedId(id)
    localDeleteArmTimerRef.current = window.setTimeout(() => {
      localDeleteArmTimerRef.current = null
      setLocalDeleteArmedId(null)
    }, DELETE_ARM_TIMEOUT_MS)
  }

  // 页面命令已登记时沿用页面状态；否则用侧栏自己的就地操作状态。
  const effectiveDeletingId = commands ? deletingConversationId : localDeletingId
  const effectiveGeneratingTitleId = commands ? generatingTitleId : localGeneratingTitleId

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
                  const renaming = commands
                    ? renameTarget?.id === convo.id && renameTarget.surface === 'sidebar'
                    : localRenameId === convo.id
                  return (
                    <ConversationRow
                      key={convo.id}
                      conversation={convo}
                      active={bridge.onAiPage && activeConversation === convo.id}
                      busy={loading}
                      replying={replying}
                      deleting={effectiveDeletingId === convo.id}
                      deleteArmed={commands ? armedDeleteId === convo.id : localDeleteArmedId === convo.id}
                      renaming={renaming}
                      titleDraft={commands ? conversationTitleDraft : localTitleDraft}
                      renameDisabled={replying || effectiveGeneratingTitleId === convo.id || effectiveDeletingId !== null}
                      generatingTitle={effectiveGeneratingTitleId === convo.id}
                      generateTitleDisabled={loading || replying || effectiveGeneratingTitleId !== null || effectiveDeletingId !== null}
                      deleteDisabled={replying || effectiveDeletingId !== null}
                      t={t}
                      onSwitch={() => {
                        bridge.switchConversation(convo.id)
                        onNavigate?.()
                      }}
                      onStartRename={() => (
                        commands ? commands.onStartRename(convo.id, 'sidebar') : startLocalRename(convo)
                      )}
                      onCommitTitle={() => (
                        commands ? commands.onCommitTitle(convo.id) : void commitLocalTitle(convo.id)
                      )}
                      onTitleDraftChange={value => (
                        commands ? commands.onTitleDraftChange(value) : setLocalTitleDraft(value)
                      )}
                      onCancelRename={() => (
                        commands ? commands.onCancelRename() : setLocalRenameId(null)
                      )}
                      onDeleteClick={() => (
                        commands ? commands.onDeleteClick(convo.id) : handleLocalDeleteClick(convo.id)
                      )}
                      onGenerateTitle={() => (
                        commands ? commands.onGenerateTitle(convo.id) : void generateLocalTitle(convo.id)
                      )}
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