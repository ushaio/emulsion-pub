import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ClearEditorAiConversation,
  CreateEditorAiConversation,
  DeleteEditorAiConversation,
  GetEditorAiConversationMessagesPage,
  GetEditorAiConversationPage,
  UpdateEditorAiConversation,
} from '@/lib/api/editor-ai-bridge'
import { generateEditorAiConversationTitle, mapEditorAiMessageDto } from '@/lib/api/editor-ai-local'
import type { EditorAiConversationDto, EditorAiMessageDto } from '@/lib/api/types'
import { CONVERSATION_PAGE_SIZE, MESSAGE_PAGE_SIZE } from '@/lib/ai-assistant/chat/constants'
import type { ConversationRenameTarget, ConversationRuntimeCache } from '@/lib/ai-assistant/chat/types'
import { deriveConversationTitle } from '@/lib/ai-assistant/chat/utils'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
/**
 * Shared conversation engine for every AI chat surface (AI 对话页、zine 设计助手、后续宿主)。
 *
 * 面板（`ConversationPanel`）只负责渲染，能力的差异（发什么、以什么作用域取会话、消息下方追加什么）
 * 由宿主通过 `AiChatCapability` 注入；会话与消息的持久化、分页、重命名、删除、生成标题都只在这里实现一次。
 */

export type ConversationActivationEvent = {
  conversationId: string
  /** 命中内存缓存：消息已同步就位，无需等待请求。 */
  fromCache: boolean
  storedSystemPrompt: string
  lastModel: string
}

export type UseConversationRuntimeOptions = {
  /** 会话作用域：zine 为 `zine:<projectId>`，AI 对话页为 `SCOPE_ID`。 */
  scopeId: string
  /** 新建会话的标题（调用方用 i18n 生成）。 */
  defaultTitle: string
  /** 宿主自己的 i18n 查表（会话生命周期的提示文案）。 */
  t: (key: string) => string
  /** 作用域内没有会话时立即落库一个（打开面板即有会话）。 */
  createWhenEmpty?: boolean
  /** 加载完成后自动激活最近的会话（AI 对话页保持空态，不自动进入）。 */
  activateFirst?: boolean
  /** 暂停加载（宿主上下文还没就绪，例如还没打开刊物）。 */
  enabled?: boolean
  /** 宿主侧「现在不能切会话」的判定（发送中 / 有在途附件 / 面板正在切换）。 */
  /**
   * 宿主侧「此刻正在进行不能打断的事」的判定（例如 zine 正在跑直改任务）。
   * 返回 true 表示**阻止**切会话 / 删会话 / 清空；不传即从不禁用。
   * 注意语义是「是否被阻止」——写成 `() => isBusy`，不要写成「是否允许」。
   */
  isTransitionBlocked?: () => boolean
  onError?: (message: string) => void
  onSuccess?: (message: string) => void
  /** 会话被激活（消息已就位）后通知宿主恢复自己的输入草稿与模型选择。 */
  onActivated?: (event: ConversationActivationEvent) => void
}

const PENDING_TEMP_PREFIX = 'temp-'

/** 删除武装的存活时间：超过就自动撤回，不留一个「半按下的删除」。 */
const DELETE_ARM_TIMEOUT_MS = 3000

export function useConversationRuntime(options: UseConversationRuntimeOptions) {
  const {
    scopeId,
    defaultTitle,
    t,
    createWhenEmpty = false,
    activateFirst = false,
    enabled = true,
    isTransitionBlocked,
    onError,
    onSuccess,
    onActivated,
  } = options

  const [conversations, setConversations] = useState<EditorAiConversationDto[]>([])
  const [hasMoreConversations, setHasMoreConversations] = useState(false)
  const [loadingMoreConversations, setLoadingMoreConversations] = useState(false)
  const [activeConversation, setActiveConversation] = useState<string | null>(null)
  const [messages, setMessages] = useState<EditorAiMessageDto[]>([])
  const [hasMoreMessages, setHasMoreMessages] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadingConversation, setLoadingConversation] = useState(false)
  const [loadingEarlierMessages, setLoadingEarlierMessages] = useState(false)
  const [clearingConversation, setClearingConversation] = useState(false)
  const [deletingConversationId, setDeletingConversationId] = useState<string | null>(null)
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null)
  const [renameTarget, setRenameTarget] = useState<ConversationRenameTarget | null>(null)
  const [conversationTitleDraft, setConversationTitleDraft] = useState('')
  const [generatingTitleId, setGeneratingTitleId] = useState<string | null>(null)
  const [conversationMenu, setConversationMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const [storedSystemPrompt, setStoredSystemPromptState] = useState('')

  const activeConversationRef = useRef<string | null>(null)
  const messagesRef = useRef<EditorAiMessageDto[]>([])
  const hasMoreMessagesRef = useRef(false)
  const systemPromptRef = useRef('')
  const conversationCacheRef = useRef(new Map<string, ConversationRuntimeCache>())
  const draftsRef = useRef(new Map<string, unknown>())
  const pendingConversationIdsRef = useRef(new Set<string>())
  const skipConversationLoadRef = useRef<string | null>(null)
  const conversationLoadIdRef = useRef(0)
  const transitionRef = useRef(false)
  const conversationsLoadIdRef = useRef(0)
  const isSwitchingRef = useRef(false)
  const isNearBottomRef = useRef(true)
  const messagesScrollRef = useRef<HTMLDivElement>(null)
  const tRef = useRef(t)
  const isTransitionBlockedRef = useRef(isTransitionBlocked)
  const onErrorRef = useRef(onError)
  const onSuccessRef = useRef(onSuccess)
  const onActivatedRef = useRef(onActivated)

  const deleteConversationRef = useRef<((id: string) => Promise<void>) | null>(null)
  /** 已武装（等待二次点击确认）的删除目标，供事件回调读到最新值。 */
  const pendingDeleteRef = useRef<string | null>(null)
  const deleteArmTimerRef = useRef<number | null>(null)
  const renameTargetRef = useRef<ConversationRenameTarget | null>(null)
  tRef.current = t
  isTransitionBlockedRef.current = isTransitionBlocked
  onErrorRef.current = onError
  onSuccessRef.current = onSuccess
  onActivatedRef.current = onActivated
  activeConversationRef.current = activeConversation

  const reportError = useCallback((error: unknown) => {
    onErrorRef.current?.(error instanceof Error ? error.message : tRef.current('common.error'))
  }, [])

  const clearDeleteArm = useCallback(() => {
    if (deleteArmTimerRef.current !== null) {
      window.clearTimeout(deleteArmTimerRef.current)
      deleteArmTimerRef.current = null
    }
    pendingDeleteRef.current = null
    setPendingDeleteId(null)
  }, [])

  /** 第一次点删除：把这一行武装成「确认删除」态（图标换成勾），这一步不落库。 */
  const armDelete = useCallback((id: string) => {
    clearDeleteArm()
    pendingDeleteRef.current = id
    setPendingDeleteId(id)
    deleteArmTimerRef.current = window.setTimeout(() => {
      deleteArmTimerRef.current = null
      pendingDeleteRef.current = null
      setPendingDeleteId(null)
    }, DELETE_ARM_TIMEOUT_MS)
  }, [clearDeleteArm])

  const setStoredSystemPrompt = useCallback((value: string) => {
    systemPromptRef.current = value
    setStoredSystemPromptState(value)
    const id = activeConversationRef.current
    if (!id) return
    const cached = conversationCacheRef.current.get(id)
    conversationCacheRef.current.set(id, {
      messages: cached?.messages ?? messagesRef.current,
      hasMoreMessages: cached?.hasMoreMessages ?? hasMoreMessagesRef.current,
      systemPrompt: value,
      lastModel: cached?.lastModel,
    })
  }, [])

  const applyMessages = useCallback((next: EditorAiMessageDto[], more: boolean) => {
    messagesRef.current = next
    hasMoreMessagesRef.current = more
    setMessages(next)
    setHasMoreMessages(more)
  }, [])

  /** 会话缓存快照（切换会话时用来立即出内容，避免闪白）。 */
  const cacheConversation = useCallback((id: string, patch: Partial<ConversationRuntimeCache>) => {
    const cached = conversationCacheRef.current.get(id)
    conversationCacheRef.current.set(id, {
      messages: patch.messages ?? cached?.messages ?? [],
      hasMoreMessages: patch.hasMoreMessages ?? cached?.hasMoreMessages ?? false,
      systemPrompt: patch.systemPrompt ?? cached?.systemPrompt ?? '',
      lastModel: patch.lastModel ?? cached?.lastModel,
    })
  }, [])

  /** 把当前会话的内存状态写回缓存（切走前调用，保证切回来不丢在途消息）。 */
  const cacheActiveConversation = useCallback((overrides?: { systemPrompt?: string }) => {
    const id = activeConversationRef.current
    if (!id || loadingConversation) return
    cacheConversation(id, {
      messages: messagesRef.current,
      hasMoreMessages: hasMoreMessagesRef.current,
      systemPrompt: overrides?.systemPrompt ?? systemPromptRef.current,
    })
  }, [cacheConversation, loadingConversation])

  const isTempConversation = useCallback((id: string | null) => Boolean(id?.startsWith(PENDING_TEMP_PREFIX)), [])

  const parkDraft = useCallback((id: string, draft: unknown) => { draftsRef.current.set(id, draft) }, [])
  const dropDraft = useCallback((id: string) => { draftsRef.current.delete(id) }, [])

  const scrollToBottom = useCallback((instant?: boolean) => {
    // 只滚消息视口本身：scrollIntoView 会连带滚动 overflow-hidden 的祖先
    //（窗口框 / 主区 / AI 工作区），发送后整个界面上移、底部露出桌面。
    const viewport = messagesScrollRef.current
    if (!viewport) return
    if (instant) viewport.scrollTop = viewport.scrollHeight
    else viewport.scrollTo({ top: viewport.scrollHeight, behavior: 'smooth' })
  }, [])

  const handleMessagesScroll = useCallback(() => {
    const element = messagesScrollRef.current
    if (!element) return
    isNearBottomRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 96
  }, [])

  const activateConversation = useCallback((
    id: string | null,
    settled?: { messages: EditorAiMessageDto[]; systemPrompt?: string },
  ) => {
    // 重复激活同一个会话：保持屏上内容不动。
    // 若这里继续往下走，`setActiveConversation(id)` 因值未变不会触发切换 effect，
    // 而下面已经设了 loadingConversation=true，于是面板会永远转圈。
    if (id !== null && id === activeConversationRef.current) {
      clearDeleteArm()
      setConversationMenu(null)
      setRenameTarget(null)
      return
    }
    ++conversationLoadIdRef.current
    activeConversationRef.current = id
    isSwitchingRef.current = true
    setActiveConversation(id)
    clearDeleteArm()
    setConversationMenu(null)
    setRenameTarget(null)
    if (!id) {
      applyMessages([], false)
      systemPromptRef.current = ''
      setStoredSystemPromptState('')
      setLoadingConversation(false)
      return
    }
    if (settled) {
      cacheConversation(id, { messages: settled.messages, hasMoreMessages: false, systemPrompt: settled.systemPrompt ?? '' })
      applyMessages(settled.messages, false)
      systemPromptRef.current = settled.systemPrompt ?? ''
      setStoredSystemPromptState(settled.systemPrompt ?? '')
      setLoadingConversation(false)
      return
    }
    const cached = conversationCacheRef.current.get(id)
    if (cached) {
      applyMessages(cached.messages, cached.hasMoreMessages)
      systemPromptRef.current = cached.systemPrompt
      setStoredSystemPromptState(cached.systemPrompt)
      setLoadingConversation(false)
      return
    }
    applyMessages([], false)
    systemPromptRef.current = ''
    setStoredSystemPromptState('')
    setLoadingConversation(true)
  }, [applyMessages, cacheConversation, clearDeleteArm])

  /** 新建会话（落库）；`activate: false` 时只插入列表。 */
  const createConversation = useCallback(async (input?: { title?: string; systemPrompt?: string; activate?: boolean }) => {
    const created = await CreateEditorAiConversation({
      scopeId,
      title: input?.title ?? defaultTitle,
      ...(input?.systemPrompt ? { systemPrompt: input.systemPrompt } : {}),
    })
    setConversations(previous => [created, ...previous])
    if (input?.activate !== false) {
      cacheConversation(created.id, { messages: [], hasMoreMessages: false, systemPrompt: input?.systemPrompt ?? '' })
      skipConversationLoadRef.current = created.id
      activeConversationRef.current = created.id
      setActiveConversation(created.id)
      applyMessages([], false)
      systemPromptRef.current = input?.systemPrompt ?? ''
      setStoredSystemPromptState(input?.systemPrompt ?? '')
      setLoadingConversation(false)
    }
    return created
  }, [applyMessages, cacheConversation, defaultTitle, scopeId])

  /**
   * AI 对话页的「新对话」：先开一个未落库的临时会话（输入草稿按会话停放），
   * 首次发送时才落库。宿主用它恢复自己的输入区状态。
   */
  const startNewConversation = useCallback((handlers?: {
    park?: (id: string) => void
    restore?: (id: string | null) => void
  }) => {
    if (transitionRef.current || isTransitionBlockedRef.current?.()) return
    transitionRef.current = true
    setLoadingConversation(true)
    clearDeleteArm()
    setConversationMenu(null)
    setRenameTarget(null)
    const current = activeConversationRef.current
    if (current) handlers?.park?.(current)
    const parked = [...pendingConversationIdsRef.current].at(-1)
    const nextId = parked ?? `${PENDING_TEMP_PREFIX}${Date.now()}`
    if (!parked) pendingConversationIdsRef.current.add(nextId)
    activeConversationRef.current = nextId
    setActiveConversation(nextId)
    cacheConversation(nextId, { messages: [], hasMoreMessages: false, systemPrompt: '' })
    applyMessages([], false)
    systemPromptRef.current = ''
    setStoredSystemPromptState('')
    setLoadingConversation(false)
    handlers?.restore?.(parked ?? null)
    transitionRef.current = false
  }, [applyMessages, cacheConversation, clearDeleteArm])

  /**
   * 发送前确保持久化会话：把临时会话落库，或（列表为空时）新建一个。
   * 返回可发送的会话 id；失败返回 null（宿主终止本轮发送）。
   */
  const ensureConversationForSend = useCallback(async (title: string): Promise<string | null> => {
    const current = activeConversationRef.current
    if (current && pendingConversationIdsRef.current.has(current)) {
      const created = await CreateEditorAiConversation({ scopeId, title })
      setConversations(previous => [created, ...previous])
      dropDraft(current)
      conversationCacheRef.current.delete(current)
      pendingConversationIdsRef.current.delete(current)
      skipConversationLoadRef.current = created.id
      activeConversationRef.current = created.id
      setActiveConversation(created.id)
      return created.id
    }
    if (current) return current
    const created = await CreateEditorAiConversation({ scopeId, title })
    setConversations(previous => [created, ...previous])
    skipConversationLoadRef.current = created.id
    activeConversationRef.current = created.id
    setActiveConversation(created.id)
    setLoadingConversation(false)
    return created.id
  }, [dropDraft, scopeId])

  const prependConversation = useCallback((conversation: EditorAiConversationDto) => {
    setConversations(previous => [conversation, ...previous])
  }, [])

  const patchConversation = useCallback((id: string, patch: Partial<EditorAiConversationDto>) => {
    setConversations(previous => previous.map(item => item.id === id ? { ...item, ...patch } : item))
  }, [])

  /** 会话消息的权威写入点：同时更新缓存与（若为当前会话）界面。 */
  const updateMessages = useCallback((
    conversationId: string,
    updater: (messages: EditorAiMessageDto[]) => EditorAiMessageDto[],
  ) => {
    const cached = conversationCacheRef.current.get(conversationId)
    const isActive = activeConversationRef.current === conversationId
    const base = isActive ? messagesRef.current : cached?.messages ?? []
    const next = updater(base)
    conversationCacheRef.current.set(conversationId, {
      messages: next,
      hasMoreMessages: cached?.hasMoreMessages ?? (isActive ? hasMoreMessagesRef.current : false),
      systemPrompt: cached?.systemPrompt ?? (isActive ? systemPromptRef.current : ''),
      lastModel: cached?.lastModel,
    })
    if (isActive) applyMessages(next, cached?.hasMoreMessages ?? hasMoreMessagesRef.current)
  }, [applyMessages])

  const loadMoreConversations = useCallback(async () => {
    if (loadingMoreConversations || !hasMoreConversations) return
    setLoadingMoreConversations(true)
    try {
      const page = await GetEditorAiConversationPage(scopeId, conversations.length, CONVERSATION_PAGE_SIZE)
      setConversations(current => [...current, ...(page?.items ?? [])])
      setHasMoreConversations(page?.hasMore ?? false)
    } catch (error) {
      reportError(error)
    } finally {
      setLoadingMoreConversations(false)
    }
  }, [conversations.length, hasMoreConversations, loadingMoreConversations, reportError, scopeId])

  const loadEarlierMessages = useCallback(async () => {
    const firstMessage = messagesRef.current[0]
    const conversationId = activeConversationRef.current
    if (!conversationId || !firstMessage || loadingEarlierMessages || !hasMoreMessagesRef.current) return

    const scrollElement = messagesScrollRef.current
    const previousScrollHeight = scrollElement?.scrollHeight ?? 0
    setLoadingEarlierMessages(true)
    isNearBottomRef.current = false
    try {
      const page = await GetEditorAiConversationMessagesPage(
        conversationId,
        firstMessage.createdAt,
        firstMessage.id,
        MESSAGE_PAGE_SIZE,
      )
      if (activeConversationRef.current !== conversationId) return
      const earlierMessages = (page?.messages ?? []).map(mapEditorAiMessageDto)
      const existingIds = new Set(messagesRef.current.map(message => message.id))
      const merged = [...earlierMessages.filter(message => !existingIds.has(message.id)), ...messagesRef.current]
      applyMessages(merged, page?.hasMoreMessages ?? false)
      cacheConversation(conversationId, { messages: merged, hasMoreMessages: page?.hasMoreMessages ?? false })
      requestAnimationFrame(() => {
        if (scrollElement) scrollElement.scrollTop += scrollElement.scrollHeight - previousScrollHeight
      })
    } catch (error) {
      reportError(error)
    } finally {
      setLoadingEarlierMessages(false)
    }
  }, [applyMessages, cacheConversation, loadingEarlierMessages, reportError])

  /**
   * 删除入口（行上的垃圾桶按钮）：两次点击，不开弹窗。
   * 第一次只武装（图标换成确认态，3 秒后自动撤回）；再点同一条才真正落库删除。
   */
  const requestDelete = useCallback((id: string) => {
    if (transitionRef.current || isTransitionBlockedRef.current?.()) return
    if (pendingDeleteRef.current === id) {
      void deleteConversationRef.current?.(id)
      return
    }
    armDelete(id)
  }, [armDelete])

  const cancelDelete = useCallback(() => { clearDeleteArm() }, [clearDeleteArm])

  const deleteConversation = useCallback(async (id: string) => {
    if (transitionRef.current || isTransitionBlockedRef.current?.()) return
    transitionRef.current = true
    setDeletingConversationId(id)
    try {
      await DeleteEditorAiConversation(id)
      conversationCacheRef.current.delete(id)
      draftsRef.current.delete(id)
      const remaining = conversations.filter(conversation => conversation.id !== id)
      setConversations(remaining)
      if (activeConversationRef.current === id) {
        if (remaining[0]) {
          activateConversation(remaining[0].id)
        } else if (createWhenEmpty) {
          const replacement = await createConversation({ activate: true })
          setConversations([replacement])
        } else {
          activateConversation(null)
        }
      }
      if (renameTargetRef.current?.id === id) setRenameTarget(null)
      clearDeleteArm()
      onSuccessRef.current?.(tRef.current('admin.ai_conversation_deleted'))
    } catch (error) {
      // 失败也撤回武装态：重新点两次再来，别停在一个「看起来已经确认」的按钮上。
      clearDeleteArm()
      reportError(error)
    } finally {
      transitionRef.current = false
      setDeletingConversationId(current => current === id ? null : current)
    }
  }, [activateConversation, clearDeleteArm, conversations, createConversation, createWhenEmpty, reportError])

  // 二次确认删除要调用上面定义的实现；重命名守卫读最新的 renameTarget。
  deleteConversationRef.current = deleteConversation
  renameTargetRef.current = renameTarget
  const startRename = useCallback((id: string, surface: ConversationRenameTarget['surface']) => {
    const conversation = conversations.find(item => item.id === id)
    if (!conversation) return
    clearDeleteArm()
    setConversationMenu(null)
    setConversationTitleDraft(conversation.title || defaultTitle)
    setRenameTarget({ id, surface })
  }, [clearDeleteArm, conversations, defaultTitle])

  const commitRename = useCallback(async (id: string) => {
    if (renameTargetRef.current?.id !== id) return
    const conversation = conversations.find(item => item.id === id)
    const title = conversationTitleDraft.replace(/\s+/g, ' ').trim()
    setRenameTarget(null)
    if (!conversation || !title || title === conversation.title) return
    setConversations(previous => previous.map(item =>
      item.id === id ? { ...item, title, updatedAt: new Date().toISOString() } : item,
    ))
    try {
      await UpdateEditorAiConversation(id, { title })
    } catch (error) {
      setConversations(previous => previous.map(item =>
        item.id === id ? { ...item, title: conversation.title } : item,
      ))
      onErrorRef.current?.(error instanceof Error ? error.message : tRef.current('admin.ai_rename_failed'))
    }
  }, [conversationTitleDraft, conversations])

  const generateTitle = useCallback(async (id: string, model?: string) => {
    if (generatingTitleId) return
    clearDeleteArm()
    setConversationMenu(null)
    setRenameTarget(null)
    setGeneratingTitleId(id)
    try {
      const updated = await generateEditorAiConversationTitle(id, model || undefined)
      setConversations(previous => previous.map(item => item.id === id ? updated : item))
      onSuccessRef.current?.(tRef.current('admin.ai_generate_title_success'))
    } catch (error) {
      const message = error instanceof Error && error.message === 'AI_CONVERSATION_EMPTY'
        ? tRef.current('admin.ai_generate_title_empty')
        : error instanceof Error && error.message !== 'AI_TITLE_EMPTY'
          ? error.message
          : tRef.current('admin.ai_generate_title_failed')
      onErrorRef.current?.(message)
    } finally {
      setGeneratingTitleId(current => current === id ? null : current)
    }
  }, [clearDeleteArm, generatingTitleId])

  const clearConversation = useCallback(async () => {
    const id = activeConversationRef.current
    if (!id || transitionRef.current || isTransitionBlockedRef.current?.()) return
    transitionRef.current = true
    setClearingConversation(true)
    try {
      await ClearEditorAiConversation(id)
      cacheConversation(id, { messages: [], hasMoreMessages: false, systemPrompt: systemPromptRef.current })
      applyMessages([], false)
    } catch (error) {
      reportError(error)
    } finally {
      transitionRef.current = false
      setClearingConversation(false)
    }
  }, [applyMessages, cacheConversation, reportError])

  const readDraft = useCallback((id: string) => draftsRef.current.get(id), [])

  /**
   * 一轮对话真正发出后的会话记账：首轮用提问兜出标题，并把会话提到列表最前。
   * 两个宿主共用，因此「第一条消息生成标题」的行为在编辑器里和 AI 对话页里一致。
   */
  const markConversationUsed = useCallback((prompt: string) => {
    const id = activeConversationRef.current
    if (!id) return
    const conversation = conversations.find(item => item.id === id)
    if (!conversation) return
    const generatedTitle = !conversation.title || conversation.title === defaultTitle
      ? deriveConversationTitle(prompt) || undefined
      : undefined
    setConversations(current => {
      const updated = current.find(item => item.id === id)
      if (!updated) return current
      return [
        {
          ...updated,
          ...(generatedTitle ? { title: generatedTitle } : {}),
          updatedAt: new Date().toISOString(),
        },
        ...current.filter(item => item.id !== id),
      ]
    })
    if (generatedTitle) {
      void UpdateEditorAiConversation(id, { title: generatedTitle }).catch(() => {})
    }
  }, [conversations, defaultTitle])


  const saveSystemPrompt = useCallback(async (value: string) => {
    const id = activeConversationRef.current
    if (!id) return false
    const updated = await UpdateEditorAiConversation(id, { systemPrompt: value.trim() })
    setConversations(previous => previous.map(item =>
      item.id === id ? { ...item, systemPrompt: updated.systemPrompt } : item,
    ))
    setStoredSystemPrompt(updated.systemPrompt || '')
    return true
  }, [setStoredSystemPrompt])

  // 首屏加载：会话列表（必要时补一个空会话 / 自动进入最近会话）。
  //
  // 这里用请求序号而不是 cleanup 取消：`useCachedPageEffect` 在 StrictMode 双挂载 / 缓存页
  // 重新显示时只会执行一次，第一次挂载的 cleanup 会作废在途请求、而 setup 不会再跑，
  // 于是 loading 永远停在 true（面板一直转圈）。序号只在依赖真正变化时才会增长。
  useCachedPageEffect(() => {
    if (!enabled) {
      setLoading(false)
      return
    }
    const loadId = ++conversationsLoadIdRef.current
    setLoading(true)
    void (async () => {
      try {
        const page = await GetEditorAiConversationPage(scopeId, 0, CONVERSATION_PAGE_SIZE)
        if (conversationsLoadIdRef.current !== loadId) return
        let items = page?.items ?? []
        let hasMore = page?.hasMore ?? false
        if (items.length === 0 && createWhenEmpty) {
          const created = await CreateEditorAiConversation({ scopeId, title: defaultTitle })
          if (conversationsLoadIdRef.current !== loadId) return
          items = [created]
          hasMore = false
        }
        setConversations(items)
        setHasMoreConversations(hasMore)
        if (activateFirst && activeConversationRef.current === null) {
          activateConversation(items[0]?.id ?? null)
        }
      } catch (error) {
        if (conversationsLoadIdRef.current === loadId) reportError(error)
      } finally {
        if (conversationsLoadIdRef.current === loadId) setLoading(false)
      }
    })()
  }, [enabled, scopeId])

  // 切换 / 激活会话：立即用缓存出内容，再异步校准消息。
  // 刚落库的临时会话跳过首次拉取，避免空响应覆盖在途消息。
  useCachedPageEffect(() => {
    const loadId = ++conversationLoadIdRef.current
    const id = activeConversation
    if (!id) {
      applyMessages([], false)
      systemPromptRef.current = ''
      setStoredSystemPromptState('')
      setLoadingConversation(false)
      return
    }
    if (skipConversationLoadRef.current === id) {
      skipConversationLoadRef.current = null
      systemPromptRef.current = ''
      setStoredSystemPromptState('')
      applyMessages(messagesRef.current, false)
      setLoadingConversation(false)
      return
    }
    const cached = conversationCacheRef.current.get(id)
    if (cached) {
      isSwitchingRef.current = true
      applyMessages(cached.messages, cached.hasMoreMessages)
      systemPromptRef.current = cached.systemPrompt
      setStoredSystemPromptState(cached.systemPrompt)
      setLoadingConversation(false)
      onActivatedRef.current?.({
        conversationId: id,
        fromCache: true,
        storedSystemPrompt: cached.systemPrompt,
        lastModel: cached.lastModel ?? '',
      })
      return
    }

    setLoadingConversation(true)
    void (async () => {
      try {
        const convo = await GetEditorAiConversationMessagesPage(id, '', '', MESSAGE_PAGE_SIZE)
        if (conversationLoadIdRef.current !== loadId || activeConversationRef.current !== id) return
        isSwitchingRef.current = true
        const loadedMessages = (convo?.messages ?? []).map(mapEditorAiMessageDto)
        const systemPrompt = convo?.systemPrompt ?? ''
        applyMessages(loadedMessages, convo?.hasMoreMessages ?? false)
        systemPromptRef.current = systemPrompt
        setStoredSystemPromptState(systemPrompt)
        cacheConversation(id, {
          messages: loadedMessages,
          hasMoreMessages: convo?.hasMoreMessages ?? false,
          systemPrompt,
          lastModel: convo?.lastModel ?? '',
        })
        onActivatedRef.current?.({
          conversationId: id,
          fromCache: false,
          storedSystemPrompt: systemPrompt,
          lastModel: convo?.lastModel ?? '',
        })
      } catch (error) {
        if (conversationLoadIdRef.current !== loadId || activeConversationRef.current !== id) return
        console.error('[AI] Failed to load messages:', error)
      } finally {
        if (conversationLoadIdRef.current === loadId && activeConversationRef.current === id) {
          setLoadingConversation(false)
        }
      }
    })()
  }, [activeConversation])

  const activeConversationData = conversations.find(item => item.id === activeConversation)

  return {
    // 列表与状态
    loading,
    conversations,
    activeConversationId: activeConversation,
    activeConversation: activeConversationData,
    hasMoreConversations,
    loadingMoreConversations,
    loadMoreConversations,
    // 消息
    messages,
    messagesRef,
    hasMoreMessages,
    loadingConversation,
    loadingEarlierMessages,
    loadEarlierMessages,
    updateMessages,
    applyMessages,
    cacheConversation,
    cacheActiveConversation,
    // 生命周期
    activateConversation,
    createConversation,
    startNewConversation,
    ensureConversationForSend,
    prependConversation,
    patchConversation,
    isTempConversation,
    // 系统提示
    storedSystemPrompt,
    setStoredSystemPrompt,
    saveSystemPrompt,
    // 重命名
    renameTarget,
    renameStart: startRename,
    renameCommit: commitRename,
    renameCancel: () => setRenameTarget(null),
    conversationTitleDraft,
    setConversationTitleDraft,
    generatingTitleId,
    generateTitle,
    // 删除
    pendingDeleteId,
    deletingConversationId,
    requestDelete,
    cancelDelete,
    deleteConversation,
    // 清空
    clearingConversation,
    clearConversation,
    // 会话菜单
    conversationMenu,
    setConversationMenu,
    // 草稿停放
    parkDraft,
    readDraft,
    dropDraft,
    markConversationUsed,
    // 滚动
    messagesScrollRef,
    isNearBottomRef,
    isSwitchingRef,
    scrollToBottom,
    handleMessagesScroll,
  }
}

export type ConversationRuntime = ReturnType<typeof useConversationRuntime>
