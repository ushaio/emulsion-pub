import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { Maximize2, Minimize2, Minus, PanelRightClose, PanelsTopLeft } from 'lucide-react'
import { toast } from 'sonner'
import { reduceEditorAiTrace, type EditorAiTraceBlock, type EditorAiReasoningEffort } from '@mo-gallery/ai-agent'
import { t as translate } from '@/lib/i18n'
import { usePreferences } from '@/store/preferences'
import { useAiConfigStore } from '@/store/ai-config'
import { useDataRevision } from '@/hooks/useDataRevision'
import { AgentToolApprovalBar } from '@/components/ai/AgentToolApprovalBar'
import { UserQuestionInline } from '@/components/ai/UserQuestionInline'
import { AccountConnectInline } from '@/components/ai/AccountConnectInline'
import { PlatformLoginInline } from '@/components/ai/PlatformLoginInline'
import { ArticleDraftInline } from '@/components/ai/ArticleDraftInline'
import { Button } from '@/components/ui/button'
import { ConversationWelcome, ConversationStarters } from '@/components/ai/ConversationWelcome'
import { DesktopMessageBubble } from '@/components/ai/message/MessageBubble'
import { useConversationIdentity } from '@/components/ai/useConversationIdentity'
import { useConversationRuntime, type ConversationRuntime } from '@/components/ai/useConversationRuntime'
import { useComposerRecovery } from '@/components/ai/useComposerRecovery'
import type { AiChatCapability } from './capability'
import { registerActiveAgentConversation } from './active-surface'
import type { AiSceneId } from '@/lib/ai-assistant/scene'
import {
  localAgentsFromConfig,
  getLocalEditorAiConversation,
  getLocalStoryAiModels,
  streamDesktopArticleAgentGenerate,
  streamDesktopZineAgentGenerate,
  type LocalAgentSummary,
  type LocalStoryAiModelOption,
} from '@/lib/api/editor-ai-local'
import type { EditorAiMessageDto, StoryAiModelOption } from '@/lib/api/types'
import { MAX_ATTACHED_IMAGES, MAX_IMAGE_SIZE } from './constants'
import { fileToDataUrl } from './image-data'
import type { AttachedImage } from './types'
import type { ComposerInputHandle } from './composer-editable'
import { readMessageFollowUps } from './follow-ups'
import { summarizeSessionUsage } from './utils'
import type { FloatingAssistantRequest } from './floating-request'
import { useZineChatFeatures } from '@/lib/zine/ai/chat-features'
import { useZineStore } from '@/store/zine'
import { captureZineAgentTarget, type ZineAgentTarget } from '@/lib/zine/ai/request-target'

/** 只有聊天能力的模型才进候选：纯对话宿主里选一个生图模型没有任何意义。 */
function isChatModel(model: StoryAiModelOption) {
  return model.capabilities?.includes('chat') !== false
}

/** 支持直改的模型排在前面 —— 它们才是内置循环真能干活的那些。 */
function supportsDirectEdit(model: StoryAiModelOption) {
  return Boolean(model.tools && model.structuredOutput)
}

export type FloatingChatCapability = {
  capability: AiChatCapability
  runtime: ConversationRuntime
}

export type FloatingChatCapabilityOptions = {
  docked?: boolean
  onToggleDocked?: () => void
  initialCommand?: FloatingAssistantRequest
  zineProjectId?: string
  /** 会话归属：同一 scopeId 的会话共用一份会话栏。 */
  scopeId: string
  /**
   * 用户此刻站在哪个场景（`lib/ai-assistant/scene.ts` 的路由判定）。
   *
   * 球是唯一声明场景的宿主：当前场景的说明书会无条件展开并排在最前，其他场景降为
   * 备选。取的是**发送那一刻**的路由，所以换页之后下一句就换了主角，不用重开会话。
   */
  scene?: AiSceneId | null
  /** 最小化：顶栏最右那颗按钮把浮窗收回悬浮球。宿主常驻不卸载，正在跑的回答不会被打断。 */
  onClose?: () => void
  /** 面板是否展开。影集场景与嵌入模式重新展开时保留当前对话。 */
  open?: boolean
  /** 是否处于放大态（决定顶栏展开按钮的图标与说明）。 */
  expanded?: boolean
  /** 放大 / 还原面板。 */
  onToggleExpanded?: () => void
}

export function useFloatingChatCapability(options: FloatingChatCapabilityOptions): FloatingChatCapability {
  const loadedZineProjectId = useZineStore(state => state.project?.id)
  const zineReady = options.scene === 'zine' && Boolean(options.zineProjectId) && loadedZineProjectId === options.zineProjectId
  const language = usePreferences(state => state.language)
  const tr = useCallback((key: string) => translate(key, language), [language])
  // 模型清单与默认模型都来自「系统设置 · AI」：设置页保存后会广播一次 settings 失效，
  // 这里据此重读，否则浮窗要等整个宿主重新挂载才看得到新配置。
  const settingsRevision = useDataRevision('settings', 'ai-config')
  // Agent 清单走共享状态：设置页保存后会推一份新配置进来，浮窗当场换清单，
  // 不再像以前那样只在挂载时读一次（deps 为空，改了 Agent 也不更新）。
  const aiConfigRevision = useAiConfigStore(state => state.revision)

  const [models, setModels] = useState<LocalStoryAiModelOption[]>([])
  const [selectedModel, setSelectedModel] = useState('')
  const [reasoningEffort, setReasoningEffort] = useState<EditorAiReasoningEffort | 'default'>('default')
  const [agents, setAgents] = useState<LocalAgentSummary[]>([])
  const [selectedAgentId, setSelectedAgentId] = useState('')
  const [instruction, setInstruction] = useState('')
  const [sending, setSending] = useState(false)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  /** 用户自己拖进来 / 从纸夹选进来的图片附件。 */
  const [attachments, setAttachments] = useState<AttachedImage[]>([])
  /** 正在转码图片：期间输入区显示加载态。 */
  const [attaching, setAttaching] = useState(false)
  const [attachmentError, setAttachmentError] = useState<string | undefined>(undefined)
  /** 正在跑的那条消息的实时过程轨迹（工具调用 / 思考）：外部 CLI 干活时唯一能看见的进度。 */
  const [liveTrace, setLiveTrace] = useState<EditorAiTraceBlock[]>([])
  const [liveTraceMessageId, setLiveTraceMessageId] = useState<string | null>(null)
  const composerRef = useRef<ComposerInputHandle | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const zineBusyRef = useRef(false)
  const handledCommandRef = useRef<string | null>(null)
  const liveTraceRef = useRef<EditorAiTraceBlock[]>([])
  // 发送时要读到最新的附件：回调里不能依赖 state 闭包（它们可能比用户操作旧一拍）。
  const attachmentsRef = useRef<AttachedImage[]>([])
  attachmentsRef.current = attachments

  const reloadModels = useCallback(async () => {
    try {
      const response = await getLocalStoryAiModels()
      const available = response.models
        .filter(isChatModel)
        .toSorted((left, right) => Number(supportsDirectEdit(right)) - Number(supportsDirectEdit(left)))
      setModels(available)
      setSelectedModel(current => {
        if (current && available.some(model => model.id === current)) return current
        // 与对话页同一份「上次选过的模型」：设置页的默认对话模型已下线，浮窗接着上次来。
        const lastUsed = usePreferences.getState().lastUsedModelId
        if (lastUsed && available.some(model => model.id === lastUsed)) return lastUsed
        return available.some(model => model.id === response.defaultModel)
          ? response.defaultModel
          : available[0]?.id ?? ''
      })
    } catch {
      toast.error(tr('admin.ai_ball_failed'))
    }
  }, [tr])

  useEffect(() => {
    void reloadModels()
  }, [reloadModels, settingsRevision])

  /** 顶部模型浮层的刷新按钮：重读 AI 配置与模型清单。 */
  const refreshModels = useCallback(async () => {
    await useAiConfigStore.getState().refresh({ force: true }).catch(() => null)
    await reloadModels()
  }, [reloadModels])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const config = await useAiConfigStore.getState().refresh()
      if (cancelled) return
      const { agents: available, defaultAgentId } = localAgentsFromConfig(config)
      setAgents(available)
      // 与 AI 对话页同一份「上次用过的那位」：浮窗打开时接着它来，而不是配置里的默认值。
      const lastUsed = usePreferences.getState().lastUsedAgentId
      setSelectedAgentId(current => {
        if (available.some(agent => agent.id === current)) return current
        if (lastUsed && available.some(agent => agent.id === lastUsed)) return lastUsed
        return defaultAgentId
      })
    })().catch(() => {})
    return () => {
      cancelled = true
    }
  }, [aiConfigRevision])

  const runtime = useConversationRuntime({
    scopeId: options.scopeId,
    defaultTitle: tr('admin.ai_new_chat'),
    t: tr,
    // 浮窗每次展开都要是「新会话」：加载会话列表时不自动选中最近一条，
    // 交给下面的「展开上升沿」开一段临时新会话（首次发送才落库）。
    createWhenEmpty: false,
    activateFirst: false,
    // 一轮在跑时挡住切会话 / 删会话 / 清空（语义是「被阻止」，不是「被允许」）。
    isTransitionBlocked: () => sending || zineBusyRef.current,
    // 回到某条会话时把它上次用的模型接回来，免得「同一段对话换了模型」。
    onActivated: event => {
      if (event.lastModel && models.some(model => model.id === event.lastModel)) {
        setSelectedModel(event.lastModel)
      }
    },
    onError: message => toast.error(message),
    onSuccess: message => toast.success(message),
  })

  const wasOpenRef = useRef(false)
  useEffect(() => {
    if (!options.open) {
      wasOpenRef.current = false
      return
    }
    if (wasOpenRef.current) return
    wasOpenRef.current = true
    if ((options.docked || options.scene === 'zine') && runtime.activeConversationId) return
    runtime.startNewConversation()
  }, [options.open, options.docked, options.scene, runtime.activeConversationId, runtime.startNewConversation])

  const { messages, activeConversationId } = runtime
  const conversationId = activeConversationId
  // 与主窗口同一张登记表：浮窗开着时，桥上的审批条与提问卡跟着它走。
  useEffect(() => {
    if (!options.open && !sending) return
    return registerActiveAgentConversation(conversationId)
  }, [conversationId, options.open, sending])
  /** 浮窗的状态行与主窗口共用同一套用量口径。 */
  const sessionUsage = useMemo(() => summarizeSessionUsage(messages), [messages])
  /**
   * 快捷胶囊只跟着会话最后一条消息走，而且必须是已完成的助手回复：用户一发出下一句，
   * 上一条的胶囊就自然收起；停止 / 失败的那条也不给。胶囊渲染在输入框正上方
   * （AssistantComposer 顶部），不挂在消息气泡里。
   */
  const followUpSuggestions = useMemo(() => {
    const last = messages[messages.length - 1]
    return last && last.role === 'assistant' && last.status === 'completed'
      ? readMessageFollowUps(last.metadata)
      : []
  }, [messages])
  /**
   * 本对话用哪位 Agent：绑定过以绑定为准，没绑定但已有消息（老会话）也算已激活。
   * 与主窗口共用同一份偏好存档，所以在主窗口钉过的对话到浮窗里同样锁定。
   */
  const conversationAgents = usePreferences(state => state.conversationAgents)
  const pinConversationAgent = usePreferences(state => state.pinConversationAgent)
  const pinnedAgentId = conversationId ? conversationAgents[conversationId] : undefined
  const pinnedAgent = useAiConfigStore(state => state.config?.agents.find(agent => agent.id === pinnedAgentId))
  const { agent: bubbleAgent, userName } = useConversationIdentity(pinnedAgent, runtime.activeConversation?.agentKind)
  const agentLocked = Boolean(pinnedAgentId) || messages.length > 0
  useEffect(() => {
    if (pinnedAgentId && pinnedAgentId !== selectedAgentId) setSelectedAgentId(pinnedAgentId)
  }, [pinnedAgentId, selectedAgentId])
  // 选中即记忆：在主窗口还是浮窗里换的 Agent，都写回同一份「上次用过的那位」。
  useEffect(() => {
    if (selectedAgentId) usePreferences.getState().rememberUsedAgent(selectedAgentId)
  }, [selectedAgentId])
  // 模型同理：浮窗里换过的模型，回到主对话页新建的那条也接着用它。
  useEffect(() => {
    if (selectedModel) usePreferences.getState().rememberUsedModel(selectedModel)
  }, [selectedModel])
  const activeModel = models.find(model => model.id === selectedModel)
  const activeAgent = agents.find(agent => agent.id === selectedAgentId) ?? null
  const zine = useZineChatFeatures({
    enabled: zineReady, runtime, language, instruction, setInstruction, modelId: selectedModel,
    inputRef: composerRef, disabled: sending || runtime.loading || runtime.loadingConversation,
  })
  zineBusyRef.current = zine.busy
  const busy = sending || zine.busy || zine.locked || runtime.loading || runtime.loadingConversation || (options.scene === 'zine' && !zineReady)
  const canSend = Boolean(conversationId && (zine.handlesInput || activeModel || activeAgent?.backend === 'external') && instruction.trim() && !busy && !attaching)

  useEffect(() => {
    const command = options.initialCommand
    if (!command || handledCommandRef.current === command.id || busy || !options.open) return
    handledCommandRef.current = command.id
    if (options.scene !== 'zine' || useZineStore.getState().project?.id !== command.projectId) return
    setInstruction(command.text)
    composerRef.current?.focus({ preventScroll: true })
  }, [options.initialCommand, options.open, options.scene, busy])

  // 发送失败后的文本草稿恢复：快照按会话隔离（附件在成功前本就不清，无需快照）。
  const { fail: failDraft, recovery: draftRecovery } = useComposerRecovery<{ input: string }>({
    conversationKey: conversationId,
    readDraft: () => ({ input: instruction }),
    restoreDraft: draft => setInstruction(draft.input),
    isEmpty: draft => !draft.input.trim(),
    blocked: busy || attaching,
  })

  /** 会话消息写入：同时更新缓存与（当前会话的）界面。 */
  const setMessages = useCallback<Dispatch<SetStateAction<EditorAiMessageDto[]>>>((action) => {
    const id = runtime.activeConversationId
    if (!id) return
    runtime.updateMessages(id, previous => typeof action === 'function'
      ? (action as (value: EditorAiMessageDto[]) => EditorAiMessageDto[])(previous)
      : action)
  }, [runtime])

  const copyMessage = useCallback((content: string, id: string) => {
    void navigator.clipboard.writeText(content).then(() => {
      setCopiedId(id)
      window.setTimeout(() => setCopiedId(current => current === id ? null : current), 1600)
    }).catch(() => {})
  }, [])

  /** 清掉这一段对话的附件与提示。 */
  const clearAttachments = useCallback(() => {
    setAttachments([])
    setAttachmentError(undefined)
  }, [])

  /** 用户自己拖进来 / 从纸夹选进来的图片。 */
  const addFiles = useCallback((files: File[]) => {
    const remaining = MAX_ATTACHED_IMAGES - attachmentsRef.current.length
    const accepted = files
      .filter(file => file.type.startsWith('image/') && file.size <= MAX_IMAGE_SIZE)
      .slice(0, Math.max(0, remaining))
    if (accepted.length === 0) {
      setAttachmentError(language === 'zh'
        ? '只支持 20MB 以内的图片，或附件已达上限'
        : 'Only images under 20MB are supported, or the limit is reached')
      return
    }
    setAttaching(true)
    setAttachmentError(undefined)
    void Promise.all(accepted.map(async (file, index): Promise<AttachedImage | null> => {
      try {
        const url = await fileToDataUrl(file)
        return { id: `upload-${Date.now()}-${index}`, url, status: 'ready' }
      } catch {
        return null
      }
    })).then(results => {
      setAttachments(current => [...current, ...results.filter((item): item is AttachedImage => item !== null)])
    }).finally(() => {
      setAttaching(false)
    })
  }, [language])

  const removeAttachment = useCallback((id: string) => {
    setAttachments(current => current.filter(item => item.id !== id))
  }, [])

  /**
   * 一轮对话：消息由 Go 侧持久化（与 AI 助手同一条链路），这里只负责把落库后的真相取
   * 回来 —— 面板显示的必须是库里的内容，而不是本地拼出来的副本。
   */
  const sendPrompt = useCallback(async (
    prompt: string,
    zineTarget: ZineAgentTarget,
    sendOptions?: {
      /** 保留输入框里的草稿与附件（快捷胶囊点选时用：只把胶囊那句话发出去）。 */
      preserveDraft?: boolean
      /** 覆盖这次要带的附件（传空数组表示只要文字）。 */
      images?: string[]
    },
  ) => {
    if (activeAgent?.backend !== 'external' && !models.some(model => model.id === selectedModel)) {
      toast.error(language === 'zh' ? '请选择可用的对话模型' : 'Select an available chat model')
      return
    }
    const preserveDraft = sendOptions?.preserveDraft === true
    // 展开时先开的是未落库的临时会话：发送这一刻才落库，避免每次点开都留一条空会话。
    const targetId = await runtime.ensureConversationForSend(prompt.trim().slice(0, 40) || tr('admin.ai_new_chat'))
    if (!targetId) return
    // 一个对话只用一位 Agent：发出第一条消息即绑定，此后底栏 chip 只读。
    const boundAgentId = conversationAgents[targetId]
    const sendAgentId = boundAgentId || selectedAgentId || undefined
    if (sendAgentId && sendAgentId !== boundAgentId) pinConversationAgent(targetId, sendAgentId)
    const controller = new AbortController()
    abortRef.current = controller
    // 文本在发送时就清空：失败后靠这份快照恢复（为空自动放回，被改写则挂 toast 动作）。
    const draftSnapshot = { input: prompt }
    if (!preserveDraft) setInstruction('')
    runtime.isNearBottomRef.current = true
    setSending(true)
    liveTraceRef.current = []
    setLiveTrace([])
    setLiveTraceMessageId(null)

    let assistantId = ''
    let streamed = ''
    const refreshMessages = async () => {
      const conversation = await getLocalEditorAiConversation(targetId).catch(() => null)
      if (conversation) runtime.updateMessages(targetId, () => conversation.messages)
      return conversation
    }

    try {
      const generate = options.scene === 'zine' ? streamDesktopZineAgentGenerate : streamDesktopArticleAgentGenerate
      await generate({
        conversationId: targetId,
        zineTarget,
        prompt,
        action: 'custom',
        model: selectedModel,
        agentId: sendAgentId,
        ...(reasoningEffort !== 'default' ? { reasoningEffort } : {}),
        // 场景在发送这一刻取：用户换了一页，下一句就换成那一页的主角（工具不增删）。
        scene: options.scene ?? undefined,
        // 附件在这里一次交付：Go 侧会把 data URL 转存成稳定引用（外部 CLI 则落成本轮可读的图片文件）。
        images: sendOptions?.images ?? attachmentsRef.current.filter(item => item.status === 'ready' && item.url).map(item => item.url),
        useAgentExtensions: true,
        useAgentMcpTools: true,
      }, {
        signal: controller.signal,
        onPersisted: messageIds => {
          assistantId = messageIds.assistantMessageId
          setLiveTraceMessageId(messageIds.assistantMessageId)
          void refreshMessages()
        },
        // 回复落库后异步补上的快捷胶囊：把最新的已持久化消息合并进本地缓存，胶囊当场出现。
        onAssistantMessageUpdated: updated => {
          setMessages(current => current.map(item => item.id === updated.id ? { ...item, ...updated } : item))
        },
        onChunk: chunk => {
          streamed += chunk
          const id = assistantId
          if (!id) return
          setMessages(current => current.map(item => item.id === id ? { ...item, content: streamed } : item))
        },
        onContent: content => {
          streamed = content
          const id = assistantId
          if (!id) return
          setMessages(current => current.map(item => item.id === id ? { ...item, content } : item))
        },
        // 外部 CLI 在跑工具的那几分钟里没有正文：把过程实时画进消息，别只剩一个「思考中」。
        onEvent: event => {
          liveTraceRef.current = reduceEditorAiTrace(liveTraceRef.current, event)
          setLiveTrace(liveTraceRef.current)
        },
      })
      runtime.markConversationUsed(prompt)
      await refreshMessages()
      // 送出去了才清附件：失败要留在输入区，用户改一句话还能重发。
      // 快捷胶囊点选的这一轮保留草稿（输入框里正在写的东西、挂着的附件都不动）。
      if (!preserveDraft) clearAttachments()
    } catch (runError: unknown) {
      // 主动停止（Esc / 停止按钮）不是错误，别在界面上喊；失败交给恢复钩子 toast。
      const stopped = runError instanceof Error && runError.name === 'AbortError'
      if (!stopped && !preserveDraft) failDraft(targetId, draftSnapshot, runError instanceof Error ? runError.message : tr('admin.ai_ball_failed'))
      // 停止或失败后必须把落库的真相读回来：本地缓存里那条还是 streaming 占位，
      // 不刷新就会一直停在「思考中」（Go 侧这时已经把它落成 stopped / failed）。
      liveTraceRef.current = []
      setLiveTrace([])
      await refreshMessages()
    } finally {
      abortRef.current = null
      setSending(false)
    }
  }, [activeAgent, clearAttachments, conversationAgents, failDraft, language, models, options.scene, pinConversationAgent, reasoningEffort, runtime, selectedAgentId, selectedModel, setMessages, tr])

  const handleSend = useCallback(() => {
    const prompt = instruction.trim()
    if (!canSend) return
    const zineTarget = captureZineAgentTarget()
    void (async () => {
      try {
        if (zine.handlesInput && attachmentsRef.current.length > 0) {
          toast.error(language === 'zh' ? '快速成刊使用作品内的照片，请先移除聊天附件。' : 'Quick compose uses project photos. Remove chat attachments first.')
          return
        }
        if (!await zine.handlePrompt(prompt)) await sendPrompt(prompt, zineTarget)
      } finally {
        zineTarget.release()
      }
    })()
  }, [canSend, instruction, language, sendPrompt, zine])

  const handleStop = useCallback(() => {
    if (zine.busy) zine.stop()
    else abortRef.current?.abort()
  }, [zine])

  /**
   * 点选回复后的快捷胶囊：把胶囊文案当成下一轮用户消息直接发出（只发文字，不带未发出的
   * 附件），输入框里正在写的草稿与附件原样保留。发送中 / 锁定 / 快速成刊讨论中一律不接。
   */
  const handlePickFollowUp = useCallback((text: string) => {
    const prompt = text.trim()
    if (!prompt || busy) return
    const zineTarget = captureZineAgentTarget()
    void (async () => {
      try {
        await sendPrompt(prompt, zineTarget, { preserveDraft: true, images: [] })
      } finally {
        zineTarget.release()
      }
    })()
  }, [busy, sendPrompt])

  const renderMessage = useCallback((message: EditorAiMessageDto) => (
    <DesktopMessageBubble
      message={message}
      // 只有正在跑的那条要实时轨迹：其余走消息元数据里落库的轨迹。
      trace={message.id === liveTraceMessageId ? liveTrace : undefined}
      copiedId={copiedId}
      onCopy={copyMessage}
      agent={bubbleAgent}
      userName={userName}
      extras={zine.renderMessage(message)}
      t={tr}
    />
  ), [bubbleAgent, copiedId, copyMessage, liveTrace, liveTraceMessageId, tr, userName, zine])

  const capability = useMemo<AiChatCapability>(() => ({
    id: 'floating-ai',
    header: {
      title: runtime.activeConversation?.title || tr('admin.ai_ball_title'),
    },
    // 顶栏右侧的窗口控件：放大/还原 + 最小化（最右那颗沿用了原先「叉」的位置，
    // 但语义不是关闭而是收回悬浮球 —— 宿主不卸载，正在跑的回答照跑）。
    headerTrailing: options.onClose || options.onToggleExpanded || options.onToggleDocked ? (
      <>
        {options.onToggleDocked && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={options.onToggleDocked}
            className="shrink-0 text-muted-foreground"
            aria-label={tr(options.docked ? 'admin.ai_ball_undock' : 'admin.ai_ball_dock')}
            title={tr(options.docked ? 'admin.ai_ball_undock' : 'admin.ai_ball_dock')}
            aria-pressed={options.docked === true}
          >
            {options.docked ? <PanelsTopLeft /> : <PanelRightClose />}
          </Button>
        )}
        {options.onToggleExpanded && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={options.onToggleExpanded}
            className="shrink-0 text-muted-foreground"
            aria-label={options.expanded ? tr('admin.ai_ball_restore') : tr('admin.ai_ball_expand')}
            title={options.expanded ? tr('admin.ai_ball_restore') : tr('admin.ai_ball_expand')}
          >
            {options.expanded ? <Minimize2 /> : <Maximize2 />}
          </Button>
        )}
        {options.onClose && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={options.onClose}
            className="shrink-0 text-muted-foreground"
            aria-label={tr('admin.ai_ball_minimize')}
            title={tr('admin.ai_ball_minimize')}
          >
            <Minus />
          </Button>
        )}
      </>
    ) : undefined,
    welcome: <ConversationWelcome scene={options.scene} />,
    starters: <ConversationStarters scene={options.scene} inputRef={composerRef} setInput={setInstruction} />,
    renderMessage,
    // 成文落稿卡 / 登录卡 / 提问卡都是对话内容的一部分：跟着消息流走，而不是浮在输入框上方。
    messageFooter: <>{zine.footer}<ArticleDraftInline conversationId={conversationId} language={language} /><PlatformLoginInline conversationId={conversationId} /><UserQuestionInline conversationId={conversationId} /><AccountConnectInline conversationId={conversationId} /></>,
    // 工具审批卡盖在输入框上（宿主 ConversationPanel 那层 relative 是定位基准），
    // 不占一行、也不往消息区顶部飘：工具在后台跑，浮窗打开时就该在要动手的地方看见它。
    // 失败草稿的「恢复」入口也在这里：失败会弹 toast，toast 没接住时这颗按钮是兜底。
    composerNotice: <>
      {zine.notice}
      <AgentToolApprovalBar conversationId={conversationId} />
      {draftRecovery}
    </>,
    composer: {
      sessionUsage,
      // 回复后的快捷胶囊：贴在输入框正上方，发送中 / 锁定 / 快速成刊讨论中不显示。
      followUps: !busy && followUpSuggestions.length > 0 ? followUpSuggestions : undefined,
      onPickFollowUp: handlePickFollowUp,
      input: instruction,
      inputRef: composerRef,
      onChange: (_text: string) => setInstruction(_text),
      onKeyDown: event => {
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault()
          handleSend()
        }
      },
      // 浮窗版只做「对话 + 带图」：不传 onModeChange，生图控件就不出现。
      onPaste: () => {},
      onSelectText: () => {},
      onFiles: addFiles,
      busy,
      sending: sending || zine.busy,
      loadingImages: attaching,
      attachmentError,
      canSend,
      onSend: handleSend,
      onStop: handleStop,
      quote: undefined,
      onRemoveQuote: () => {},
      images: attachments,
      onRemoveImage: removeAttachment,
      models,
      modelId: selectedModel,
      modelLabel: activeModel?.model?.split('/').at(-1) || activeModel?.label || selectedModel || tr('admin.ai_ball_title'),
      modelLabelFull: activeModel?.label,
      agentName: activeAgent?.name,
      agents,
      agentId: selectedAgentId,
      agentLocked,
      onAgentSelect: setSelectedAgentId,
      onModelSelect: setSelectedModel,
      onModelRefresh: refreshModels,
      reasoning: reasoningEffort,
      onReasoningChange: setReasoningEffort,
      mentionOpen: false,
      mentionCandidates: [],
      mentionIndex: 0,
      onMentionSelect: () => {},
      onDismissMention: () => {},
      ...zine.composer,
    },
  }), [
    activeAgent, activeModel, addFiles, agents, attaching, attachmentError,
    attachments, busy, canSend, clearAttachments, conversationId, copiedId,
    copyMessage, draftRecovery, followUpSuggestions, handlePickFollowUp, handleSend, handleStop, instruction, language, messages, models,
    options.expanded, options.docked, options.onToggleDocked, options.onClose, options.onToggleExpanded, options.scene, refreshModels, removeAttachment, renderMessage, runtime.activeConversation, selectedAgentId,
    selectedModel, reasoningEffort, sending, tr, zine,
  ])

  return { capability, runtime }
}
