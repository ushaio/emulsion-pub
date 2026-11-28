import { ScrollArea } from '@/components/ui/scroll-area'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Loader2, PanelLeft, PanelLeftClose } from 'lucide-react'
import { useLanguage } from '@/contexts/LanguageContext'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ConversationSidebar } from './ConversationSidebar'
import { ConversationMessageList } from './ConversationMessageList'
import { AssistantComposer } from './AssistantComposer'
import type { AiChatCapability } from '@/lib/ai-assistant/chat/capability'
import type { ConversationRuntime } from './useConversationRuntime'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
import './ai-workspace.css'

export type ConversationPanelProps = {
  runtime: ConversationRuntime
  capability: AiChatCapability
  /**
   * 浮窗宿主：顶栏即窗口标题栏，按下即可拖动整个面板。
   * 其它宿主（AI 对话页、zine 设计助手）是页面布局的一部分，不传这一项，顶栏保持普通光标。
   */
  onHeaderPointerDown?: (event: ReactPointerEvent<HTMLDivElement>) => void
  /** 浮窗宿主：正在拖动（顶栏换成抓取光标并禁掉拖动中的文本选择）。 */
  headerDragging?: boolean
}

/** 会话栏需要的最小宽度：窄于它就没有位置同时放下列表与消息列。 */
const RAIL_MIN_WIDTH = 560

/**
 * 共享对话面板 —— 所有 AI 对话入口（AI 对话页、zine 设计助手、后续宿主）都渲染这一个组件，
 * 宿主只提供能力对象（`AiChatCapability`），不改变外观。
 *
 * 会话列表、消息流、滚动跟随、更早消息翻页、重命名、两次点击删除、会话菜单、输入区挂载
 * 都只在这里实现一次；同一份样式在两种容器里表现一致，唯一随空间变化的是
 * 「历史列表以常驻侧栏还是头部按钮拉出的覆盖层出现」—— 按面板自己的宽度决定，
 * 而不是按宿主身份分叉。
 */
export function ConversationPanel({ runtime, capability, onHeaderPointerDown, headerDragging }: ConversationPanelProps) {
  const { t, locale } = useLanguage()
  const rootRef = useRef<HTMLDivElement>(null)
  const sidebarHostRef = useRef<HTMLDivElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const [{ wideEnough, showRail }, setSidebarState] = useState({ wideEnough: false, showRail: false })
  const setShowRail = useCallback((next: boolean | ((previous: boolean) => boolean)) => {
    setSidebarState(previous => ({
      ...previous,
      showRail: typeof next === 'function' ? next(previous.showRail) : next,
    }))
  }, [])

  const {
    messages,
    loading,
    loadingConversation,
    loadingEarlierMessages,
    hasMoreMessages,
    loadEarlierMessages,
    renameTarget,
    conversationTitleDraft,
    setConversationTitleDraft,
    renameStart,
    renameCommit,
    renameCancel,
    generatingTitleId,
    generateTitle,
    activeConversationId,
    pendingDeleteId,
    deletingConversationId,
    requestDelete,
    loadingMoreConversations,
    hasMoreConversations,
    loadMoreConversations,
    activateConversation,
    createConversation,
    conversations,
  } = runtime

  const sending = capability.composer.sending
  const busy = capability.composer.busy || loadingConversation
  const showWelcome = Boolean(capability.welcome) && !loading && !loadingConversation && messages.length === 0 && !sending
  // 面板空间够就常驻会话栏，不够才折叠成头部按钮拉出的覆盖层。
  const railMode = wideEnough
  const sidebarOpen = showRail

  useLayoutEffect(() => {
    const node = rootRef.current
    if (!node) return
    const measure = () => {
      if (node.clientWidth === 0) return
      const wideEnough = node.clientWidth >= RAIL_MIN_WIDTH
      setSidebarState(previous => previous.wideEnough === wideEnough
        ? previous
        : { wideEnough, showRail: wideEnough })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  // 会话列表以覆盖层出现时把焦点送进去，并支持 Esc / Tab 循环。
  useEffect(() => {
    if (railMode || !showRail) return
    const frame = requestAnimationFrame(() => sidebarHostRef.current?.querySelector<HTMLButtonElement>('button')?.focus())
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return
      if (event.key === 'Escape') {
        setShowRail(false)
        toggleRef.current?.focus()
      } else if (event.key === 'Tab') {
        const targets = Array.from(sidebarHostRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"]') || [])
        const first = targets[0]
        const last = targets[targets.length - 1]
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
      }
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => { cancelAnimationFrame(frame); window.removeEventListener('keydown', closeOnEscape) }
  }, [railMode, showRail, loading])

  // 跟随底部：发送中平滑滚，切换会话立即落底，用户上滑浏览时不抢滚动。
  useCachedPageEffect(() => {
    if (messages.length === 0 && !sending) {
      runtime.messagesScrollRef.current?.scrollTo({ top: 0 })
      return
    }
    if (runtime.isSwitchingRef.current) {
      runtime.scrollToBottom(true)
      runtime.isSwitchingRef.current = false
      runtime.isNearBottomRef.current = true
    } else if (runtime.isNearBottomRef.current) {
      runtime.scrollToBottom(sending)
    }
  }, [messages, sending, runtime.scrollToBottom])

  const selectConversation = (id: string) => {
    activateConversation(id)
    if (!railMode) setShowRail(false)
  }

  const handleNewConversation = () => {
    if (busy) return
    void createConversation({ activate: true })
    if (!railMode) setShowRail(false)
  }

  const headerRenaming = Boolean(renameTarget && renameTarget.id === activeConversationId && renameTarget.surface === 'header')

  const sidebar = (
    <ConversationSidebar
      conversations={conversations}
      hasMoreConversations={hasMoreConversations}
      loadingMoreConversations={loadingMoreConversations}
      activeConversation={activeConversationId}
      deletingConversationId={deletingConversationId}
      renameTarget={renameTarget}
      conversationTitleDraft={conversationTitleDraft}
      generatingTitleId={generatingTitleId}
      t={t}
      busy={busy}
      onNew={handleNewConversation}
      onSwitch={selectConversation}
      onLoadMore={() => void loadMoreConversations()}
      onStartRename={(id, surface) => renameStart(id, surface)}
      onCommitTitle={id => void renameCommit(id)}
      onTitleDraftChange={setConversationTitleDraft}
      onCancelRename={() => renameCancel()}
      onDeleteClick={id => requestDelete(id)}
      onGenerateTitle={id => void generateTitle(id, capability.composer.modelId || undefined)}
      armedDeleteId={pendingDeleteId}
    />
  )

  return (
    <div ref={rootRef} className="ai-workspace relative flex-1 min-h-0 flex overflow-hidden" data-ai-capability={capability.id}>
      {/* ── 会话列表：空间足够是常驻侧栏，不够则由头部按钮拉出覆盖层 ── */}
      {sidebarOpen && (
        <>
          {!railMode && (
            <Button type="button" variant="ghost" className="absolute inset-0 z-30 h-full w-full rounded-none bg-foreground/25 hover:bg-foreground/25"
              aria-label={locale === 'zh' ? '收起会话列表' : 'Hide conversations'} onClick={() => { setShowRail(false); toggleRef.current?.focus() }} />
          )}
          <div
            ref={sidebarHostRef}
            className={railMode
              ? 'ai-workspace-sidebar-host flex shrink-0'
              : 'ai-workspace-sidebar-host absolute inset-y-0 left-0 z-40 flex max-w-[85%] shadow-xl'}
            style={{ backgroundColor: 'var(--background)' }}
          >
            {sidebar}
          </div>
        </>
      )}

      {/* ── 主对话区 ── */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0" style={{ backgroundColor: 'var(--background)' }}>
        <div
          className="ai-workspace-header flex items-center gap-2 px-3 sm:px-5 h-14 border-b shrink-0"
          style={{
            borderColor: 'var(--border)',
            // 浮窗宿主把顶栏当标题栏用：空白处按下就拖动整窗，里面的按钮/输入框不受影响（宿主按命中目标过滤）。
            cursor: onHeaderPointerDown ? (headerDragging ? 'grabbing' : 'grab') : undefined,
            touchAction: onHeaderPointerDown ? 'none' : undefined,
            userSelect: headerDragging ? 'none' : undefined,
          }}
          onPointerDown={onHeaderPointerDown}
        >
          <Button
            ref={toggleRef}
            type="button"
            variant="ghost"
            size="icon"
            aria-expanded={showRail}
            onClick={() => setShowRail(value => !value)}
            className="text-muted-foreground"
            aria-label={showRail ? (locale === 'zh' ? '收起会话列表' : 'Hide conversations') : (locale === 'zh' ? '展开会话列表' : 'Show conversations')}
          >
            {showRail ? <PanelLeftClose /> : <PanelLeft />}
          </Button>

          <div className="flex items-center gap-2 flex-1 min-w-0">
            {headerRenaming ? (
              <Input
                autoFocus
                value={conversationTitleDraft}
                onChange={event => setConversationTitleDraft(event.target.value)}
                onFocus={event => event.currentTarget.select()}
                onBlur={() => void renameCommit(activeConversationId!)}
                onKeyDown={event => {
                  if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() }
                  else if (event.key === 'Escape') { event.preventDefault(); renameCancel() }
                }}
                maxLength={200}
                className="h-7 min-w-0 flex-1 px-2 text-xs font-medium text-foreground"
                aria-label={t('admin.ai_rename_conversation')}
              />
            ) : (
              <span
                className="min-w-0 truncate text-xs font-medium text-foreground"
                onDoubleClick={() => { if (activeConversationId) renameStart(activeConversationId, 'header') }}
                title={activeConversationId ? t('admin.ai_rename_conversation') : undefined}
              >
                {capability.header.title}
              </span>
            )}
            {capability.header.trailing && <span className="w-1.5 h-1.5 rounded-full bg-primary shrink-0" title={capability.header.trailing} />}
          </div>

          <div className="flex items-center gap-1">
            {capability.headerActions}
            {/* 新会话入口在会话列表顶部（侧栏与覆盖层都有），头部只放宿主控件。 */}
            {capability.headerTrailing}
          </div>
        </div>

        {capability.banner}

        <ScrollArea
          className="conversation-panel-body flex min-h-0 flex-1 flex-col"
          rootProps={{ 'data-welcome': showWelcome }}
          contentClassName={`flex min-h-full flex-col ${showWelcome ? '' : 'h-full'}`}
        >
          <ScrollArea
            scrollable={!showWelcome}
            viewportRef={runtime.messagesScrollRef}
            onScroll={runtime.handleMessagesScroll}
            className={`ai-workspace-messages min-h-0 ${showWelcome ? 'shrink-0' : 'flex-1'}`} viewportClassName="overscroll-contain"
          >
            {loading || (loadingConversation && activeConversationId) ? (
              <div className="flex h-full items-center justify-center" style={{ color: 'var(--muted-foreground)' }}>
                <Loader2 size={18} className="animate-spin" />
              </div>
            ) : showWelcome ? capability.welcome : messages.length === 0 && !sending ? (
              <div className="ai-empty-host flex min-h-full flex-col justify-center">{capability.emptyState}</div>
            ) : (
              <ConversationMessageList
                messages={messages}
                renderMessage={capability.renderMessage}
                hasMoreMessages={hasMoreMessages}
                loadingEarlierMessages={loadingEarlierMessages}
                onLoadEarlier={() => void loadEarlierMessages()}
                loadEarlierLabel={t('admin.ai_load_earlier_messages')}
                footer={capability.messageFooter}
                error={capability.error}
              />
            )}
          </ScrollArea>

          {/* 提问卡的定位基准：只包住通知条与输入框，卡片自己向上长，不参与流动布局 */}
          <div className="relative shrink-0">
            {capability.composerNotice}

            <AssistantComposer
              {...capability.composer}
              conversationKey={activeConversationId}
              loadingConversation={loadingConversation}
            />
          </div>
          {showWelcome && capability.starters}
        </ScrollArea>
      </div>

    </div>
  )
}
