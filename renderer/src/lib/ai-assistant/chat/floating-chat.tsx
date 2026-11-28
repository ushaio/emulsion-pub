/**
 * 悬浮球的对话能力 —— 那颗球出现在两处（照片日志的文章编辑页、运营工作台）
 * 共用的宿主实现。
 *
 * 已经挂到两处时它做「对话」，也能落笔：改正文不自己决定 —— 走 `page_apply_edit`，应用弹出前后对照，
 * 用户点确认才写进编辑器（一次事务，可撤销）。链路与 AI 助手、zine 设计助手完全同一条
 * （`streamDesktopArticleAgentGenerate` → `/ai/agent/run`），只是把场景声明成 article，
 * 于是选外部 CLI 时它的工作目录落在文章工作区，选内建 Agent 时走桌面模型循环。
 *
 * 这里不替用户把正文抄进对话框：读当前文章是 AI 自己的事 —— 内建模型走 `page_read_context`
 * 工具，外部 CLI 走同名的 MCP 工具（见 `page-tools.ts` / `page-mcp-bridge.ts`）。
 * 运营页同理，走的是 `ops_read_radar` / `ops_add_link`（见 `ops-tools.ts` / `ops-context.ts`）：
 * 场景不同，但「上下文由页面注册、球按需现取」这套结构是同一份。
 * 界面上不再说明这件事：能读到文章本来就是默认行为，不值得占掉对话框的一行。
 *
 * 这里复用 `ConversationPanel` 而不是 AI 助手页：面板自带会话栏、消息流、滚动跟随与
 * 「更早的消息」翻页，并且在窄容器里会自动退化成「消息列 + 头部按钮拉出会话列表」，
 * 正是浮窗要的形态；AI 助手页是整页布局、还要吃路由上下文，塞进浮窗会很难看。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { Maximize2, Minimize2, Minus } from 'lucide-react'
import { toast } from 'sonner'
import { reduceEditorAiTrace, type EditorAiTraceBlock, type EditorAiReasoningEffort } from '@mo-gallery/ai-agent'
import { t as translate } from '@/lib/i18n'
import { usePreferences } from '@/store/preferences'
import { useAiConfigStore } from '@/store/ai-config'
import { useDataRevision } from '@/hooks/useDataRevision'
import { AgentToolApprovalBar } from '@/components/ai/AgentToolApprovalBar'
import { UserQuestionBar } from '@/components/ai/UserQuestionBar'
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
  type LocalAgentSummary,
} from '@/lib/api/editor-ai-local'
import type { EditorAiMessageDto, StoryAiModelOption } from '@/lib/api/types'
import { MAX_ATTACHED_IMAGES, MAX_IMAGE_SIZE } from './constants'
import { fileToDataUrl } from './image-data'
import type { AttachedImage } from './types'
import type { ComposerInputHandle } from './composer-editable'
import { summarizeSessionUsage } from './utils'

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
  /**
   * 面板是否展开（从球点开为 true、最小化为 false）。
   *
   * 宿主常驻不卸载，所以会话运行时只挂载一次；这里用「每次从球展开」这个上升沿
   * 主动开一段新会话——点开浮窗默认就是全新对话，而不是接着上次那段。
   */
  open?: boolean
  /** 是否处于放大态（决定顶栏展开按钮的图标与说明）。 */
  expanded?: boolean
  /** 放大 / 还原面板。 */
  onToggleExpanded?: () => void
}

export function useFloatingChatCapability(options: FloatingChatCapabilityOptions): FloatingChatCapability {
  const language = usePreferences(state => state.language)
  const tr = useCallback((key: string) => translate(key, language), [language])
  // 模型清单与默认模型都来自「系统设置 · AI」：设置页保存后会广播一次 settings 失效，
  // 这里据此重读，否则浮窗要等整个宿主重新挂载才看得到新配置。
  const settingsRevision = useDataRevision('settings', 'ai-config')
  // Agent 清单走共享状态：设置页保存后会推一份新配置进来，浮窗当场换清单，
  // 不再像以前那样只在挂载时读一次（deps 为空，改了 Agent 也不更新）。
  const aiConfigRevision = useAiConfigStore(state => state.revision)

  const [models, setModels] = useState<StoryAiModelOption[]>([])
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
  const liveTraceRef = useRef<EditorAiTraceBlock[]>([])
  // 发送时要读到最新的附件：回调里不能依赖 state 闭包（它们可能比用户操作旧一拍）。
  const attachmentsRef = useRef<AttachedImage[]>([])
  attachmentsRef.current = attachments

  useEffect(() => {
    let cancelled = false
    void getLocalStoryAiModels().then(response => {
      if (cancelled) return
      const available = response.models
        .filter(isChatModel)
        .toSorted((left, right) => Number(supportsDirectEdit(right)) - Number(supportsDirectEdit(left)))
      setModels(available)
      setSelectedModel(current => {
        if (current) return current
        // 与对话页同一份「上次选过的模型」：设置页的默认对话模型已下线，浮窗接着上次来。
        const lastUsed = usePreferences.getState().lastUsedModelId
        if (lastUsed && available.some(model => model.id === lastUsed)) return lastUsed
        return available.some(model => model.id === response.defaultModel)
          ? response.defaultModel
          : available[0]?.id ?? ''
      })
    }).catch(() => {
      if (!cancelled) toast.error(tr('admin.ai_ball_failed'))
    })
    return () => {
      cancelled = true
    }
  }, [tr, settingsRevision])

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
    isTransitionBlocked: () => sending,
    // 回到某条会话时把它上次用的模型接回来，免得「同一段对话换了模型」。
    onActivated: event => {
      if (event.lastModel && models.some(model => model.id === event.lastModel)) {
        setSelectedModel(event.lastModel)
      }
    },
    onError: message => toast.error(message),
    onSuccess: message => toast.success(message),
  })

  // 每次从球展开浮窗＝开一段新会话。宿主常驻不卸载（收起来只是 display:none），
  // 没法靠重新挂载来重置，所以盯住 open 的上升沿；正在跑一轮时 startNewConversation
  // 会被 isTransitionBlocked 挡住，不会打断还没出完的回答。
  const wasOpenRef = useRef(false)
  useEffect(() => {
    if (!options.open) {
      wasOpenRef.current = false
      return
    }
    if (wasOpenRef.current) return
    wasOpenRef.current = true
    runtime.startNewConversation()
  }, [options.open, runtime.startNewConversation])

  const { messages, activeConversationId } = runtime
  const conversationId = activeConversationId
  // 与主窗口同一张登记表：浮窗开着时，桥上的审批条与提问卡跟着它走。
  useEffect(() => registerActiveAgentConversation(conversationId), [conversationId])
  /** 浮窗的状态行与主窗口共用同一套用量口径。 */
  const sessionUsage = useMemo(() => summarizeSessionUsage(messages), [messages])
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
  const busy = sending || runtime.loading || runtime.loadingConversation
  const canSend = Boolean(conversationId && activeModel && instruction.trim() && !busy && !attaching)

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
  const sendPrompt = useCallback(async (prompt: string) => {
    if (!models.some(model => model.id === selectedModel)) {
      toast.error(language === 'zh' ? '请选择可用的对话模型' : 'Select an available chat model')
      return
    }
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
    setInstruction('')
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
      await streamDesktopArticleAgentGenerate({
        conversationId: targetId,
        prompt,
        action: 'custom',
        model: selectedModel,
        agentId: sendAgentId,
        ...(reasoningEffort !== 'default' ? { reasoningEffort } : {}),
        // 场景在发送这一刻取：用户换了一页，下一句就换成那一页的主角（工具不增删）。
        scene: options.scene ?? undefined,
        // 附件在这里一次交付：Go 侧会把 data URL 转存成稳定引用（外部 CLI 则落成本轮可读的图片文件）。
        images: attachmentsRef.current.filter(item => item.status === 'ready' && item.url).map(item => item.url),
        useAgentExtensions: true,
        useAgentMcpTools: true,
      }, {
        signal: controller.signal,
        onPersisted: messageIds => {
          assistantId = messageIds.assistantMessageId
          setLiveTraceMessageId(messageIds.assistantMessageId)
          void refreshMessages()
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
      clearAttachments()
    } catch (runError: unknown) {
      // 主动停止（Esc / 停止按钮）不是错误，别在界面上喊；失败交给恢复钩子 toast。
      const stopped = runError instanceof Error && runError.name === 'AbortError'
      if (!stopped) failDraft(targetId, draftSnapshot, runError instanceof Error ? runError.message : tr('admin.ai_ball_failed'))
      // 停止或失败后必须把落库的真相读回来：本地缓存里那条还是 streaming 占位，
      // 不刷新就会一直停在「思考中」（Go 侧这时已经把它落成 stopped / failed）。
      liveTraceRef.current = []
      setLiveTrace([])
      await refreshMessages()
    } finally {
      abortRef.current = null
      setSending(false)
    }
  }, [clearAttachments, conversationAgents, failDraft, language, models, options.scene, pinConversationAgent, reasoningEffort, runtime, selectedAgentId, selectedModel, setMessages, tr])

  const handleSend = useCallback(() => {
    const prompt = instruction.trim()
    if (!prompt || sending || !runtime.activeConversationId) return
    void sendPrompt(prompt)
  }, [instruction, runtime.activeConversationId, sendPrompt, sending])

  const handleStop = useCallback(() => {
    abortRef.current?.abort()
  }, [])

  const renderMessage = useCallback((message: EditorAiMessageDto) => (
    <DesktopMessageBubble
      message={message}
      // 只有正在跑的那条要实时轨迹：其余走消息元数据里落库的轨迹。
      trace={message.id === liveTraceMessageId ? liveTrace : undefined}
      copiedId={copiedId}
      onCopy={copyMessage}
      agent={bubbleAgent}
      userName={userName}
      t={tr}
    />
  ), [bubbleAgent, copiedId, copyMessage, liveTrace, liveTraceMessageId, tr, userName])

  const capability = useMemo<AiChatCapability>(() => ({
    id: 'floating-ai',
    header: {
      title: runtime.activeConversation?.title || tr('admin.ai_ball_title'),
    },
    // 顶栏右侧的窗口控件：放大/还原 + 最小化（最右那颗沿用了原先「叉」的位置，
    // 但语义不是关闭而是收回悬浮球 —— 宿主不卸载，正在跑的回答照跑）。
    headerTrailing: options.onClose || options.onToggleExpanded ? (
      <>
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
    // 成文落稿卡是对话内容的一部分：跟着消息流走，而不是浮在输入框上方。
    messageFooter: <ArticleDraftInline conversationId={conversationId} language={language} />,
    // 工具审批卡与提问卡都盖在输入框上（宿主 ConversationPanel 那层 relative 是共同定位基准），
    // 不占一行、也不往消息区顶部飘：工具在后台跑，浮窗打开时就该在要动手的地方看见它。
    // 失败草稿的「恢复」入口也在这里：失败会弹 toast，toast 没接住时这颗按钮是兜底。
    composerNotice: <>
      <AgentToolApprovalBar conversationId={conversationId} />
      <UserQuestionBar conversationId={conversationId} />
      {draftRecovery}
    </>,
    composer: {
      sessionUsage,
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
      sending,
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
      reasoning: reasoningEffort,
      onReasoningChange: setReasoningEffort,
      mentionOpen: false,
      mentionCandidates: [],
      mentionIndex: 0,
      onMentionSelect: () => {},
      onDismissMention: () => {},
    },
  }), [
    activeAgent, activeModel, addFiles, agents, attaching, attachmentError,
    attachments, busy, canSend, clearAttachments, conversationId, copiedId,
    copyMessage, draftRecovery, handleSend, handleStop, instruction, language, messages, models,
    options.expanded, options.onClose, options.onToggleExpanded, options.scene, removeAttachment, renderMessage, runtime.activeConversation, selectedAgentId,
    selectedModel, reasoningEffort, sending, tr,
  ])

  return { capability, runtime }
}
