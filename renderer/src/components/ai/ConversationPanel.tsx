import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Loader2, PanelLeft, PanelLeftClose, Pencil, Sparkles } from 'lucide-react'
import { useLanguage } from '@/contexts/LanguageContext'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { ConversationSidebar } from './ConversationSidebar'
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
  const [wideEnough, setWideEnough] = useState(() => window.innerWidth >= 768)
  const [showRail, setShowRail] = useState(true)

  const {
    messages,
    loading,
    loadingConversation,
    loadingEarlierMessages,
    hasMoreMessages,
    loadEarlierMessages,
    conversationMenu,
    setConversationMenu,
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
  // 面板空间够就常驻会话栏，不够才折叠成头部按钮拉出的覆盖层。
  const railMode = wideEnough
  const sidebarOpen = showRail

  useEffect(() => {
    const node = rootRef.current
    if (!node) return
    const measure = () => setWideEnough(node.clientWidth >= RAIL_MIN_WIDTH)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  // 宽度跨界时回到默认展开状态，避免"窄栏收起后再变宽却仍是空的"。
  useEffect(() => {
    setShowRail(wideEnough)
  }, [wideEnough])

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

  useEffect(() => {
    if (!conversationMenu) return
    // 关闭（点外部 / Esc）交给 Popover 自己处理，这里只保留原来的「窗体失焦即收起」。
    const closeMenu = () => setConversationMenu(null)
    window.addEventListener('blur', closeMenu)
    return () => window.removeEventListener('blur', closeMenu)
  }, [conversationMenu, setConversationMenu])

  // 会话菜单挂在右键的光标位置：用一个零尺寸虚拟锚点把 Popover 定位过去，
  // 不用 createPortal + 手写 fixed 坐标。
  const menuAnchorRef = useRef<{ getBoundingClientRect: () => DOMRect }>({ getBoundingClientRect: () => new DOMRect(0, 0, 0, 0) })
  useEffect(() => {
    if (!conversationMenu) return
    const { x, y } = conversationMenu
    menuAnchorRef.current = { getBoundingClientRect: () => new DOMRect(x, y, 0, 0) }
  }, [conversationMenu])

  // 跟随底部：发送中平滑滚，切换会话立即落底，用户上滑浏览时不抢滚动。
  useCachedPageEffect(() => {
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
      activeModelLabel={capability.composer.modelLabel}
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
      onConversationMenu={setConversationMenu}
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

        <div
          ref={runtime.messagesScrollRef}
          onScroll={runtime.handleMessagesScroll}
          className="ai-workspace-messages min-h-0 flex-1 overflow-y-auto overscroll-contain custom-scrollbar"
        >
          {loading || (loadingConversation && activeConversationId) ? (
            <div className="flex h-full items-center justify-center" style={{ color: 'var(--muted-foreground)' }}>
              <Loader2 size={18} className="animate-spin" />
            </div>
          ) : messages.length === 0 && !sending ? (
            <div className="ai-empty-host flex min-h-full flex-col justify-center">{capability.emptyState}</div>
          ) : (
            <div className="mx-auto w-full max-w-[55rem] px-3 sm:px-6 py-5">
              {hasMoreMessages && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={loadingEarlierMessages}
                  onClick={() => void loadEarlierMessages()}
                  className="mb-4 w-full gap-1.5 text-[11px] text-muted-foreground"
                >
                  {loadingEarlierMessages && <Loader2 className="size-3 animate-spin" />}
                  {t('admin.ai_load_earlier_messages')}
                </Button>
              )}

              {messages.map(message => (
                <div key={message.id} data-message-id={message.id}>{capability.renderMessage(message)}</div>
              ))}

              {capability.messageFooter}
              {capability.error && (
                <p role="alert" className="ai-message__error mt-3" style={{ fontSize: 'var(--text-ui-sm)' }}>{capability.error}</p>
              )}
            </div>
          )}
        </div>

        {/* 提问卡的定位基准：只包住通知条与输入框，卡片自己向上长，不参与流动布局 */}
        <div className="relative">
          {capability.composerNotice}

          <AssistantComposer
            {...capability.composer}
            conversationKey={activeConversationId}
            loadingConversation={loadingConversation}
          />
        </div>
      </div>

      {/* ── 会话菜单：生成标题 / 重命名 ── */}
      {conversationMenu && (
        <Popover open onOpenChange={next => { if (!next) setConversationMenu(null) }}>
          <PopoverAnchor virtualRef={menuAnchorRef} />
          <PopoverContent
            align="start"
            side="bottom"
            sideOffset={0}
            className="z-[100] min-w-40 gap-0.5 p-1"
            onOpenAutoFocus={event => event.preventDefault()}
          >
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={Boolean(generatingTitleId)}
              onClick={() => void generateTitle(conversationMenu.id, capability.composer.modelId || undefined)}
              className="w-full justify-start gap-2 px-2.5 py-2 text-xs"
            >
              {generatingTitleId === conversationMenu.id ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
              {t('admin.ai_generate_title')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => { const { id } = conversationMenu; setConversationMenu(null); renameStart(id, 'sidebar') }}
              className="w-full justify-start gap-2 px-2.5 py-2 text-xs"
            >
              <Pencil className="size-3.5" />
              {t('admin.ai_rename_conversation')}
            </Button>
          </PopoverContent>
        </Popover>
      )}

      {/* 删除没有确认弹窗：行上的垃圾桶按钮点两次即删（第一次换确认图标），见 ConversationRow。 */}
    </div>
  )
}
