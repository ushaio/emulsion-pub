import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { MessageCircleQuestion, Sparkles, X } from 'lucide-react'
import { toast } from 'sonner'
import {
  createDirectEditToolSet,
  createEditorAgentTaskId,
  EditorAiExecutionError,
  editorAiMessageMetadataSchema,
  readEditorAiTaskMessageMetadata,
  reduceEditorAiTrace,
  runDirectEditAgent,
  type EditorAiTraceBlock,
  type RunDirectEditAgentOptions,
} from '@mo-gallery/ai-agent'

import {
  appendLocalEditorAiMessage,
  buildDesktopAgentExtensionTools,
  finishLocalEditorAiMessage,
  getLocalAgent,
  localAgentsFromConfig,
  getLocalEditorAiConversation,
  getLocalEndpoint,
  getLocalStoryAiModels,
  streamDesktopZineAgentGenerate,
  updateLocalEditorAiTaskState,
  usesDesktopAgentRuntime,
  type LocalAgentSummary,
} from '@/lib/api/editor-ai-local'
import type { EditorAiMessageDto, StoryAiModelOption } from '@/lib/api/types'
import { t as translate } from '@/lib/i18n'
import { useDataRevision } from '@/hooks/useDataRevision'
import { createZineDirectEditHost } from './direct-edit-host'
import { getZineTaskHost, registerZineTaskHost, subscribeZineExternalChangeSets } from './task-registry'
import {
  buildZineConversationHistory,
  createZineAgentPermissionMetadata,
  readZineAgentPermissionMetadata,
  shouldRequestZineAgentPermission,
  type ZineAgentPermissionMetadata,
} from './permission'
import {
  getDesignAssistantCommandSuggestions,
  getDesignAssistantCommandText,
  parseDesignAssistantCommand,
  type DesignAssistantCommand,
} from '@/lib/design-assistant/commands'
import { advanceProcess, cacheProcess, reduceZineProcess, settleProcess, type ProcessStep } from '@/lib/ai-assistant/chat/process'
import type { AiChatCapability } from '@/lib/ai-assistant/chat/capability'
import type { ComposerInputHandle } from '@/lib/ai-assistant/chat/composer-editable'
import { summarizeSessionUsage } from '@/lib/ai-assistant/chat/utils'
import { useConversationRuntime, type ConversationRuntime } from '@/components/ai/useConversationRuntime'
import { DesktopMessageBubble } from '@/components/ai/message/MessageBubble'
import { ProcessTimeline } from '@/components/ai/message/ProcessTimeline'
import { UserQuestionBar } from '@/components/ai/UserQuestionBar'
import { ArticleDraftInline } from '@/components/ai/ArticleDraftInline'
import { Button } from '@/components/ui/button'
import { useZineComposeCommand, type ZineComposeCommand } from '@/components/zine/useZineComposeCommand'
import { ZineAiChangeSetCard } from '@/components/zine/ZineAiChangeSetCard'
import { usePreferences } from '@/store/preferences'
import { useZineStore } from '@/store/zine'
import { useAiConfigStore } from '@/store/ai-config'

/**
 * zine 编辑器的 AI 能力：直改 Agent、Agent 权限确认、`/` 设计命令、`/快速成刊`、改动集撤销/重做。
 *
 * 这些能力以前和自建对话界面绑在一起；现在它们只描述「这个宿主能做什么」，
 * 界面全部交给共享的 `ConversationPanel` —— 编辑器侧栏因此与 AI 对话页是同一套对话组件。
 */
function isChatModel(model: StoryAiModelOption) {
  return model.capabilities?.includes('chat') !== false
}

function supportsDirectEdit(model: StoryAiModelOption) {
  return Boolean(model.tools && model.structuredOutput)
}

function completedContent(result: Awaited<ReturnType<typeof runDirectEditAgent>>) {
  return result.mode === 'suggestion_only' ? result.suggestion : result.metadata.summary.join('\n')
}

function taskOptions(
  model: StoryAiModelOption,
  targetSpreadId: string,
  projectAssetIds: string[],
  directEdit: boolean,
): Pick<RunDirectEditAgentOptions<'zine'>, 'modelCapabilities' | 'authorization' | 'taskType'> {
  return {
    modelCapabilities: {
      vision: model.vision,
      structuredOutput: directEdit && model.structuredOutput,
      toolCalling: directEdit && model.tools,
      maxInputTokens: model.contextWindow,
    },
    authorization: {
      allowDelete: false,
      deleteTargetIds: [],
      targetSpreadId,
      projectAssetIds,
    },
    taskType: 'instruction',
  }
}

function executionErrorMessage(error: unknown): string | null {
  if (!(error instanceof EditorAiExecutionError)) return null
  const issues = error.issues?.filter(issue => issue.severity === 'error') ?? []
  if (issues.length === 0) return error.message
  return `${error.message}: ${issues.map(issue => `${issue.code} - ${issue.message}`).join('; ')}`
}

const QUICK_COMPOSE_COMMAND: DesignAssistantCommand = {
  id: 'quick-compose',
  aliases: ['/快速成刊', '/quick-compose'],
  contexts: ['zine'],
  label: { zh: '快速成刊', en: 'Quick compose' },
  description: { zh: '先审阅照片，在对话中讨论方向，确认后生成内页。', en: 'Review photos, explore directions in chat, then confirm photo pages.' },
}

export type ZineChatCapability = {
  capability: AiChatCapability
  runtime: ConversationRuntime
} | null

export type ZineChatCapabilityOptions = {
  /** 编辑器工具栏预填的命令（如 /快速成刊），只消费一次。 */
  initialCommand?: { id: number; text: string }
  /** 关闭面板（面板头部的关闭按钮）。 */
  onClose?: () => void
}
export function useZineChatCapability(options: ZineChatCapabilityOptions = {}): ZineChatCapability {
  const { language, zineAiMode, setZineAiMode } = usePreferences()
  const project = useZineStore(state => state.project)
  const activeSpreadId = useZineStore(state => state.activeSpreadId)
  const aiTaskId = useZineStore(state => state.aiTaskId)
  const editingSlotId = useZineStore(state => state.editingSlotId)
  const projectId = project?.id ?? ''

  const [models, setModels] = useState<StoryAiModelOption[]>([])
  const [selectedModel, setSelectedModel] = useState('')
  const [agents, setAgents] = useState<LocalAgentSummary[]>([])
  const [selectedAgentId, setSelectedAgentId] = useState('')
  const [instruction, setInstruction] = useState('')
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [slashDismissed, setSlashDismissed] = useState(false)
  const [slashIndex, setSlashIndex] = useState(0)
  const [messageProcesses, setMessageProcesses] = useState<Record<string, ProcessStep[]>>({})
  // 外部 Agent 的实时轨迹（按消息 id）。落库后气泡会直接从消息元数据读，这里只负责
  // 流式期间别让用户干等。
  const [messageTraces, setMessageTraces] = useState<Record<string, EditorAiTraceBlock[]>>({})
  const composerRef = useRef<ComposerInputHandle | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  // 消息 id → 任务 id：只在本次运行内有意义（跨会话重载后靠消息元数据里的 taskId）。
  // 宿主本身按 taskId 存在 zine-task-registry 里，两条来源（内建直改 / 外部 Agent）共用。
  const taskIdByMessageIdRef = useRef(new Map<string, string>())
  const handledInitialCommandRef = useRef<number | null>(null)

  const tr = useCallback((key: string) => translate(key, language), [language])
  // 模型清单与默认模型来自「系统设置 · AI」，设置页保存后广播 settings 失效，这里据此重读。
  const settingsRevision = useDataRevision('settings', 'ai-config')
  // Agent 清单同样订阅共享状态：设置页改完 Agent，纸刊侧栏当场换清单。
  const aiConfigRevision = useAiConfigStore(state => state.revision)

  useEffect(() => {
    let cancelled = false
    void getLocalStoryAiModels().then(response => {
      if (cancelled) return
      const available = response.models
        .filter(isChatModel)
        .toSorted((left, right) => Number(supportsDirectEdit(right)) - Number(supportsDirectEdit(left)))
      setModels(available)
      setSelectedModel(current => {
        if (available.some(model => model.id === current)) return current
        // 与对话页同一份「上次选过的模型」：设置页的默认对话模型已下线，这里接着上次来。
        const lastUsed = usePreferences.getState().lastUsedModelId
        if (lastUsed && available.some(model => model.id === lastUsed)) return lastUsed
        return available.some(model => model.id === response.defaultModel)
          ? response.defaultModel
          : available[0]?.id ?? ''
      })
    }).catch(() => {
      if (!cancelled) toast.error(translate('admin.zine_ai_failed', language))
    })
    return () => { cancelled = true }
  }, [language, settingsRevision])

  // Agent 列表与默认 Agent：与 AI 助手同一份配置。选外部 Agent（本机 CLI）时这一轮交给
  // 桌面 Agent runtime，zine 场景的读写经 MCP 回到编辑器；选内建 Agent 则走本地模型循环。
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const config = await useAiConfigStore.getState().refresh()
      if (cancelled) return
      const { agents: available, defaultAgentId } = localAgentsFromConfig(config)
      setAgents(available)
      // 与 AI 对话页、浮窗共用同一份「上次用过的那位」。
      const lastUsed = usePreferences.getState().lastUsedAgentId
      setSelectedAgentId(current => {
        if (available.some(agent => agent.id === current)) return current
        if (lastUsed && available.some(agent => agent.id === lastUsed)) return lastUsed
        return defaultAgentId
      })
    })().catch(() => {})
    return () => { cancelled = true }
  }, [aiConfigRevision])

  // 会话被激活（含切回缓存命中）时恢复该会话上次使用的模型。
  const modelsRef = useRef<StoryAiModelOption[]>([])
  modelsRef.current = models
  const onActivated = useCallback((event: { lastModel: string }) => {
    if (!event.lastModel) return
    if (!modelsRef.current.some(model => model.id === event.lastModel)) return
    setSelectedModel(event.lastModel)
  }, [])

  const runtime = useConversationRuntime({
    scopeId: `zine:${projectId}`,
    defaultTitle: tr('admin.ai_new_chat'),
    t: tr,
    createWhenEmpty: true,
    activateFirst: true,
    enabled: Boolean(projectId),
    // 直改任务在跑时挡住切会话 / 删会话 / 清空（语义是「被阻止」，不是「被允许」）。
    isTransitionBlocked: () => running,
    onActivated,
    onError: message => toast.error(message),
    onSuccess: message => toast.success(message),
  })

  // 外部 CLI Agent 经 MCP 提交的改动集：它不由面板发起，但用户必须能在这里看到并整批
  // 撤销。同一条会话就地追加；否则切到那条会话（列表里还没有就先插进去）。
  useEffect(() => subscribeZineExternalChangeSets(({ conversationId: targetId, conversation, message }) => {
    if (runtime.activeConversationId === targetId) {
      runtime.updateMessages(targetId, current => current.some(item => item.id === message.id) ? current : [...current, message])
      return
    }
    if (conversation) runtime.prependConversation(conversation)
    runtime.activateConversation(targetId)
  }), [runtime])

  const { messages, activeConversationId } = runtime
  const conversationId = activeConversationId
  /** 状态行的本会话用量（与主窗口同一套口径）。 */
  const sessionUsage = useMemo(() => summarizeSessionUsage(messages), [messages])
  const locked = running || Boolean(aiTaskId) || Boolean(editingSlotId)
  /**
   * 本对话用哪位 Agent：绑定过以绑定为准，没绑定但已有消息（老会话）也算已激活。
   * 与 AI 助手页共用同一份偏好存档，同一对话在两边都锁定。
   */
  const conversationAgents = usePreferences(state => state.conversationAgents)
  const pinConversationAgent = usePreferences(state => state.pinConversationAgent)
  const pinnedAgentId = conversationId ? conversationAgents[conversationId] : undefined
  const agentLocked = Boolean(pinnedAgentId) || messages.length > 0
  useEffect(() => {
    if (pinnedAgentId && pinnedAgentId !== selectedAgentId) setSelectedAgentId(pinnedAgentId)
  }, [pinnedAgentId, selectedAgentId])
  // 选中即记忆：纸刊里换的 Agent 也写回同一份记录，回到对话页接着它来。
  useEffect(() => {
    if (selectedAgentId) usePreferences.getState().rememberUsedAgent(selectedAgentId)
  }, [selectedAgentId])
  // 模型同理：纸刊里选过的模型，回到主对话页新建的那条也接着用它。
  useEffect(() => {
    if (selectedModel) usePreferences.getState().rememberUsedModel(selectedModel)
  }, [selectedModel])

  /** 会话消息写入：同时更新缓存与（当前会话的）界面。 */
  const setMessages = useCallback<Dispatch<SetStateAction<EditorAiMessageDto[]>>>((action) => {
    const id = runtime.activeConversationId
    if (!id) return
    runtime.updateMessages(id, previous => typeof action === 'function'
      ? (action as (value: EditorAiMessageDto[]) => EditorAiMessageDto[])(previous)
      : action)
  }, [runtime])

  const compose: ZineComposeCommand = useZineComposeCommand({
    project,
    conversationId,
    language,
    messages,
    setMessages,
    instruction,
    onInstructionChange: setInstruction,
    disabled: locked || runtime.loading || runtime.loadingConversation,
    onConversationUsed: prompt => runtime.markConversationUsed(prompt),
  })

  const activeModel = models.find(model => model.id === selectedModel)
  const activeAgent = agents.find(agent => agent.id === selectedAgentId) ?? null
  // 选外部 Agent（本机 CLI）时这一轮由桌面 runtime 执行：模型由那个 CLI 决定，桌面模型
  // 目录不参与，Ask/Agent 分段也不再是「直改还是只回答」的开关（改不改由 MCP 工具说了算）。
  const useAgentRuntime = usesDesktopAgentRuntime(activeAgent)
  const effectiveMode = !useAgentRuntime && zineAiMode === 'agent' && activeModel && supportsDirectEdit(activeModel) ? 'agent' : 'ask'
  const agentCapableModel = models.some(supportsDirectEdit)
  const commandSuggestions = slashDismissed ? [] : getDesignAssistantCommandSuggestions(instruction, 'zine')
  const parsedCommand = parseDesignAssistantCommand(instruction, 'zine')
  const busy = locked || compose.busy || runtime.loading || runtime.loadingConversation
  const canSend = Boolean(
    conversationId
    && instruction.trim()
    && !busy
    && (parsedCommand.kind !== 'text' || compose.active
      || (activeSpreadId && (activeModel || useAgentRuntime))),
  )

  // 工具栏里的「快速成刊」入口把命令预填进输入框，只消费一次。
  useEffect(() => {
    const command = options.initialCommand
    if (!command || handledInitialCommandRef.current === command.id || busy) return
    handledInitialCommandRef.current = command.id
    setInstruction(command.text)
    setSlashDismissed(true)
    composerRef.current?.focus({ preventScroll: true })
  }, [busy, options.initialCommand])

  const requestAgentPermission = useCallback(async (prompt: string, model: StoryAiModelOption) => {
    if (!conversationId) return
    setInstruction('')
    setRunning(true)
    try {
      const userMessage = await appendLocalEditorAiMessage(conversationId, {
        role: 'user',
        content: prompt,
        status: 'completed',
        model: model.id,
        action: 'custom',
      })
      const permissionMessage = await appendLocalEditorAiMessage(conversationId, {
        role: 'assistant',
        content: tr('admin.zine_ai_permission_required'),
        status: 'completed',
        model: model.id,
        action: 'custom',
        metadata: createZineAgentPermissionMetadata(prompt),
      })
      setMessages(current => [...current, userMessage, permissionMessage])
      runtime.markConversationUsed(prompt)
    } catch (permissionError: unknown) {
      setError(permissionError instanceof Error ? permissionError.message : tr('admin.zine_ai_failed'))
    } finally {
      setRunning(false)
    }
  }, [conversationId, runtime, setMessages, tr])

  /**
   * 外部 CLI Agent 的一轮（Claude Code / Codex / opencode…）。
   *
   * 与内建直改的区别只在执行者：这一轮由桌面 Agent runtime 跑那个 CLI，它通过 zine
   * 场景的 MCP 工具读快照、提交操作批次 —— 改不改、怎么改由它决定，宿主只负责校验与
   * 落成可撤销的改动集。面板这里只负责把这一轮的过程与结果呈现出来。
   */
  const executeAgentRuntimePrompt = useCallback(async (prompt: string, appendUser: boolean) => {
    if (!conversationId) return
    // 一个对话只用一位 Agent：发出第一条消息即绑定，此后底栏 chip 只读。
    const boundAgentId = conversationAgents[conversationId]
    const sendAgentId = boundAgentId || selectedAgentId || undefined
    if (sendAgentId && sendAgentId !== boundAgentId) pinConversationAgent(conversationId, sendAgentId)
    const controller = new AbortController()
    abortRef.current = controller
    setInstruction('')
    runtime.isNearBottomRef.current = true
    setRunning(true)
    setError('')

    // 这一轮的事件是 AI SDK 的流事件（与 AI 助手同一条链路），因此过程轨迹用同一个
    // reducer 累积后交给消息气泡渲染——不再有第二套「直改进程」表示。
    let trace: EditorAiTraceBlock[] = []
    let assistantId = ''
    let streamed = ''
    const publishTrace = () => {
      const id = assistantId
      if (!id || trace.length === 0) return
      const snapshot = trace
      setMessageTraces(previous => ({ ...previous, [id]: snapshot }))
    }
    // 外部 Agent 的消息由 Go 侧持久化（与 AI 助手同一条链路），这里按 id 把它们取回来，
    // 保证面板显示的是落库后的真相而不是本地拼出来的副本（轨迹也在元数据里）。
    const refreshMessages = async () => {
      const conversation = await getLocalEditorAiConversation(conversationId).catch(() => null)
      if (conversation) runtime.updateMessages(conversationId, () => conversation.messages)
      return conversation
    }

    try {
      await streamDesktopZineAgentGenerate({
        conversationId,
        prompt,
        action: 'custom',
        agentId: sendAgentId,
      }, {
        signal: controller.signal,
        onPersisted: messageIds => {
          assistantId = messageIds.assistantMessageId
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
        onEvent: event => {
          trace = reduceEditorAiTrace(trace, event)
          publishTrace()
        },
      })
      if (appendUser) runtime.markConversationUsed(prompt)
      await refreshMessages()
    } catch (runError: unknown) {
      const stopped = runError instanceof Error && runError.name === 'AbortError'
      if (!stopped) setError(runError instanceof Error ? runError.message : tr('admin.zine_ai_failed'))
      await refreshMessages()
    } finally {
      abortRef.current = null
      setRunning(false)
    }
  }, [conversationAgents, conversationId, pinConversationAgent, runtime, selectedAgentId, setMessages, tr])

  /**
   * 一轮直改 / 问答：`mode === 'agent'` 且模型支持工具与结构化输出时才会真正改文档，
   * 否则只产出建议 —— 与接入共享面板之前的行为一致。
   */
  const executePrompt = useCallback(async (
    prompt: string,
    selectedAgentModel: StoryAiModelOption | undefined,
    mode: 'ask' | 'agent',
    appendUser: boolean,
  ) => {
    if (!conversationId || !activeSpreadId || !projectId) {
      setRunning(false)
      return
    }
    // 外部 Agent 走桌面 runtime（它经 zine MCP 工具改稿），不在这里走内建模型循环。
    if (useAgentRuntime) {
      await executeAgentRuntimePrompt(prompt, appendUser)
      return
    }
    if (!selectedAgentModel) return
    const model = selectedAgentModel
    const directEdit = mode === 'agent' && supportsDirectEdit(model)
    const controller = new AbortController()
    const taskId = createEditorAgentTaskId()
    const host = createZineDirectEditHost(projectId, activeSpreadId)
    registerZineTaskHost(taskId, host)
    abortRef.current = controller
    setInstruction('')
    runtime.isNearBottomRef.current = true
    setRunning(true)
    setError('')

    let assistantMessage: EditorAiMessageDto | null = null
    let executionCompleted = false
    let process = advanceProcess([], 'phase:preparing_context', language === 'zh' ? '准备上下文' : 'Preparing context')
    let streamedContent = ''
    const publishProcess = () => {
      const id = assistantMessage?.id
      if (!id) return
      const snapshot = process
      setMessageProcesses(previous => cacheProcess(previous, id, snapshot))
    }

    try {
      const [endpoint, userMessage, selectedAgentProfile] = await Promise.all([
        getLocalEndpoint(),
        appendUser
          ? appendLocalEditorAiMessage(conversationId, {
              role: 'user',
              content: prompt,
              status: 'completed',
              model: model.id,
              action: 'custom',
            })
          : Promise.resolve(null),
        // 面板里选中的那个 Agent（未选时是默认 Agent）：身份提示/步数/温度沿用它的配置。
        mode === 'agent' ? getLocalAgent(selectedAgentId || undefined) : Promise.resolve(null),
      ])
      // 模型统一来自「模型源」，Agent 不再持有模型：agent 模式下选中谁，就用谁的身份/步数/温度。
      const configuredAgent = selectedAgentProfile
      assistantMessage = await appendLocalEditorAiMessage(conversationId, {
        role: 'assistant',
        content: '',
        status: 'streaming',
        model: model.id,
        action: 'custom',
      })
      const assistantId = assistantMessage.id
      taskIdByMessageIdRef.current.set(assistantId, taskId)
      setMessages(current => [
        ...current,
        ...(userMessage ? [userMessage] : []),
        assistantMessage as EditorAiMessageDto,
      ])
      publishProcess()
      if (appendUser) runtime.markConversationUsed(prompt)

      // 场景能力（Agent Skills + MCP 工具）与内建直改在同一轮里可用：模型既能改稿，
      // 也能按需读取技能、调用你配置的 MCP —— 用哪些由它自己决定。
      const extension = supportsDirectEdit(model)
        ? await buildDesktopAgentExtensionTools({ conversationId, prompt, useMcp: true })
        : null
      const result = await runDirectEditAgent({
        endpoint,
        model: model.id,
        instruction: prompt,
        conversationHistory: buildZineConversationHistory(messages, prompt, appendUser),
        host,
        taskId,
        signal: controller.signal,
        ...taskOptions(model, activeSpreadId, project?.assets.map(asset => asset.id) ?? [], directEdit),
        ...(configuredAgent?.system_prompt?.trim() ? { systemPrompt: configuredAgent.system_prompt } : {}),
        ...(configuredAgent?.max_steps ? { maxSteps: configuredAgent.max_steps } : {}),
        ...(configuredAgent?.temperature !== undefined ? { temperature: configuredAgent.temperature } : {}),
        ...(extension?.systemContext ? { extraSystemContext: extension.systemContext } : {}),
        ...(extension?.tools ? { extraTools: createDirectEditToolSet(extension.tools) } : {}),
        onEvent: event => {
          if (controller.signal.aborted) return
          if (event.type === 'text_delta') {
            streamedContent += event.text
            setMessages(current => current.map(item => item.id === assistantId ? { ...item, content: streamedContent } : item))
          } else {
            process = reduceZineProcess(process, event, language)
            publishProcess()
          }
        },
      })
      process = settleProcess(process, 'completed')
      publishProcess()
      const content = completedContent(result)
      const metadata = result.mode === 'direct_edit'
        ? editorAiMessageMetadataSchema.parse({ type: 'editor_ai_task', task: result.metadata })
        : undefined
      const localCompleted: EditorAiMessageDto = {
        ...assistantMessage,
        status: 'completed',
        content,
        model: model.id,
        ...(metadata === undefined ? {} : { metadata }),
      }
      executionCompleted = true
      setMessages(current => current.map(item => item.id === assistantId ? localCompleted : item))
      const completed = await finishLocalEditorAiMessage(assistantId, {
        status: 'completed',
        content,
        model: model.id,
        ...(metadata === undefined ? {} : { metadata }),
      })
      setMessages(current => current.map(item => item.id === completed.id ? completed : item))
    } catch (runError: unknown) {
      const stopped = runError instanceof Error && runError.name === 'AbortError'
      const message = executionErrorMessage(runError) ?? (runError instanceof Error ? runError.message : tr('admin.zine_ai_failed'))
      if (executionCompleted) {
        setError(message)
        return
      }
      process = settleProcess(process, stopped ? 'stopped' : 'failed')
      publishProcess()
      if (assistantMessage) {
        const assistantId = assistantMessage.id
        const terminalStatus = stopped ? 'stopped' as const : 'failed' as const
        const localTerminal = { ...assistantMessage, status: terminalStatus, content: streamedContent, error: message }
        setMessages(current => current.map(item => item.id === assistantId ? localTerminal : item))
        const terminal = await finishLocalEditorAiMessage(assistantId, {
          status: terminalStatus,
          content: streamedContent,
          model: model.id,
          error: message,
        }).catch(() => null)
        if (terminal) setMessages(current => current.map(item => item.id === terminal.id ? terminal : item))
      }
      if (!stopped) setError(message)
    } finally {
      abortRef.current = null
      setRunning(false)
    }
  }, [activeSpreadId, conversationId, executeAgentRuntimePrompt, language, messages, project, projectId, runtime, setMessages, tr, useAgentRuntime])

  const resolvePermission = useCallback(async (
    message: EditorAiMessageDto,
    permission: ZineAgentPermissionMetadata,
    resolution: 'continued' | 'kept',
    model: StoryAiModelOption,
  ) => {
    const content = resolution === 'continued'
      ? tr('admin.zine_ai_permission_continued')
      : tr('admin.zine_ai_permission_kept')
    const updated = await finishLocalEditorAiMessage(message.id, {
      status: 'completed',
      content,
      model: model.id,
      metadata: createZineAgentPermissionMetadata(permission.instruction, resolution),
    })
    setMessages(current => current.map(item => item.id === updated.id ? updated : item))
  }, [setMessages, tr])

  const continueWithAgent = useCallback(async (message: EditorAiMessageDto, permission: ZineAgentPermissionMetadata) => {
    if (busy) return
    const agentModel = activeModel && supportsDirectEdit(activeModel) ? activeModel : models.find(supportsDirectEdit)
    if (!agentModel) {
      setError(tr('admin.zine_ai_agent_unavailable'))
      return
    }
    setRunning(true)
    setError('')
    try {
      setZineAiMode('agent')
      setSelectedModel(agentModel.id)
      await resolvePermission(message, permission, 'continued', agentModel)
    } catch (permissionError: unknown) {
      setError(permissionError instanceof Error ? permissionError.message : tr('admin.zine_ai_failed'))
      setRunning(false)
      return
    }
    await executePrompt(permission.instruction, agentModel, 'agent', false)
  }, [activeModel, busy, executePrompt, models, resolvePermission, setZineAiMode, tr])

  const keepAskMode = useCallback(async (message: EditorAiMessageDto, permission: ZineAgentPermissionMetadata) => {
    if (busy || !activeModel) return
    setRunning(true)
    setError('')
    try {
      setZineAiMode('ask')
      await resolvePermission(message, permission, 'kept', activeModel)
    } catch (permissionError: unknown) {
      setError(permissionError instanceof Error ? permissionError.message : tr('admin.zine_ai_failed'))
    } finally {
      setRunning(false)
    }
  }, [activeModel, busy, resolvePermission, setZineAiMode, tr])

  const runEdit = useCallback(async () => {
    if (!canSend) return
    const prompt = instruction.trim()
    if (!prompt) return
    setError('')
    setSlashDismissed(true)
    if (parsedCommand.kind === 'exit') {
      compose.end()
      setInstruction('')
      return
    }
    if (parsedCommand.kind === 'unknown') {
      setError(language === 'zh'
        ? `未找到命令 ${parsedCommand.token}，输入 / 查看可用设计命令。`
        : `Unknown command ${parsedCommand.token}. Type / to see design commands.`)
      return
    }
    runtime.isNearBottomRef.current = true
    if (parsedCommand.kind === 'command') {
      if (parsedCommand.command.id === 'quick-compose') await compose.start(parsedCommand.argument)
      return
    }
    if (compose.active) {
      await compose.send(prompt)
      return
    }
    // 外部 Agent 不需要先选桌面模型：模型由那个 CLI 自己决定；改不改由它的 MCP 调用决定，
    // 因此这里没有「Ask/Agent 权限确认」这一步（那是内建直改的授权流程）。
    if (!useAgentRuntime && !activeModel) return
    if (!useAgentRuntime && activeModel && shouldRequestZineAgentPermission(effectiveMode, prompt)) {
      await requestAgentPermission(prompt, activeModel)
      return
    }
    await executePrompt(prompt, activeModel, effectiveMode, true)
  }, [activeModel, canSend, compose, effectiveMode, executePrompt, instruction, language, parsedCommand, requestAgentPermission, runtime, useAgentRuntime])

  const changeTaskState = useCallback(async (message: EditorAiMessageDto, state: 'undone' | 'redone') => {
    // 任务 id 优先取消息元数据里的（落库的事实，跨会话重载后仍在），只在没有时回落
    // 到本次运行内的消息映射。宿主按 id 从登记表查——外部 Agent 提交的改动集也登记在
    // 同一张表里，所以两条来源的撤销/重做是同一套行为。
    const taskId = readEditorAiTaskMessageMetadata(message.metadata)?.task.taskId
      ?? taskIdByMessageIdRef.current.get(message.id)
    const host = getZineTaskHost(taskId)
    if (!taskId || !host) return
    const changed = state === 'undone' ? host.undoTask(taskId) : host.redoTask(taskId)
    if (!changed) return
    try {
      const updated = await updateLocalEditorAiTaskState(message.id, state)
      setMessages(current => current.map(item => item.id === updated.id ? updated : item))
    } catch (stateError: unknown) {
      setError(stateError instanceof Error ? stateError.message : tr('admin.zine_ai_failed'))
    }
  }, [setMessages, tr])

  const stop = useCallback(() => {
    if (compose.busy) compose.cancel()
    else abortRef.current?.abort()
  }, [compose])

  const insertCommand = useCallback((command: DesignAssistantCommand) => {
    setInstruction(`${getDesignAssistantCommandText(command, language)} `)
    setSlashDismissed(true)
    setSlashIndex(0)
    composerRef.current?.focus({ preventScroll: true })
  }, [language])

  const copyMessage = useCallback((content: string, id: string) => {
    void navigator.clipboard.writeText(content).then(() => {
      setCopiedId(id)
      setTimeout(() => setCopiedId(current => current === id ? null : current), 2000)
    }).catch(() => {})
  }, [])

  const renderMessage = useCallback((message: EditorAiMessageDto) => {
    const taskMetadata = readEditorAiTaskMessageMetadata(message.metadata)
    const task = taskMetadata?.task.status === 'completed' ? taskMetadata.task : null
    const permission = readZineAgentPermissionMetadata(message.metadata)
    const steps = messageProcesses[message.id]
    const taskId = taskMetadata?.task.taskId ?? taskIdByMessageIdRef.current.get(message.id)
    const history = taskId ? getZineTaskHost(taskId)?.getTaskHistoryState(taskId) ?? null : null
    const extras = (
      <>
        {message.role === 'assistant' && steps && steps.length > 0 && (
          <ProcessTimeline
            steps={steps}
            language={language}
            status={message.status === 'streaming' ? 'running' : message.status === 'failed' || message.status === 'stopped' ? message.status : 'completed'}
          />
        )}
        {message.role === 'assistant' && permission?.state === 'pending' && (
          <div className="mt-3 flex gap-2">
            <Button
              type="button"
              size="default"
              disabled={busy || !agentCapableModel}
              onClick={() => void continueWithAgent(message, permission)}
              className="h-8 flex-1 px-2 text-[10px] font-medium"
              title={agentCapableModel ? tr('admin.zine_ai_permission_continue') : tr('admin.zine_ai_agent_unavailable')}
            >
              {tr('admin.zine_ai_permission_continue')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="default"
              disabled={busy || !activeModel}
              onClick={() => void keepAskMode(message, permission)}
              className="h-8 px-2 text-[10px] font-medium"
            >
              {tr('admin.zine_ai_permission_keep')}
            </Button>
          </div>
        )}
        {task && (
          <ZineAiChangeSetCard
            task={task}
            history={history}
            language={language}
            onUndo={() => void changeTaskState(message, 'undone')}
            onRedo={() => void changeTaskState(message, 'redone')}
          />
        )}
        {message.role === 'assistant' ? compose.renderMessage(message) : null}
      </>
    )
    return (
      <DesktopMessageBubble
        message={message}
        copiedId={copiedId}
        onCopy={copyMessage}
        {...(messageTraces[message.id] ? { trace: messageTraces[message.id] } : {})}
        extras={extras}
        t={tr}
      />
    )
  }, [activeModel, agentCapableModel, busy, changeTaskState, compose, continueWithAgent, copiedId, copyMessage, keepAskMode, language, messageProcesses, messageTraces, tr])

  const commands = useMemo(() => commandSuggestions.map(command => ({
    id: command.id,
    text: getDesignAssistantCommandText(command, language),
    description: command.description[language],
  })), [commandSuggestions, language])

  const capability = useMemo<AiChatCapability>(() => ({
    id: 'zine',
    header: {
      title: runtime.activeConversation?.title || tr('admin.ai_new_chat'),
      ...(compose.active ? { trailing: language === 'zh' ? '快速成刊讨论中' : 'Quick compose session in progress' } : {}),
    },
    // 与输入区的「创作模式」同一套分段观感：选中档走 secondary，另一档留在 ghost。
    headerActions: (
      <div role="group" aria-label={tr('admin.zine_ai_mode_ask_title')} className="flex shrink-0 items-center gap-0.5 rounded-lg p-0.5">
        {([['ask', tr('admin.zine_ai_mode_ask'), tr('admin.zine_ai_mode_ask_title')], ['agent', tr('admin.zine_ai_mode_agent'), tr('admin.zine_ai_mode_agent_title')]] as const)
          .map(([mode, label, title]) => (
            <Button
              key={mode}
              type="button"
              variant={effectiveMode === mode ? 'secondary' : 'ghost'}
              size="sm"
              onClick={() => setZineAiMode(mode)}
              disabled={busy || (mode === 'agent' && (!activeModel || !supportsDirectEdit(activeModel)))}
              aria-pressed={effectiveMode === mode}
              title={title}
              className="gap-1.5 px-2.5 text-xs"
            >
              {mode === 'agent' ? <Sparkles size={13} /> : <MessageCircleQuestion size={13} />}
              <span>{label}</span>
            </Button>
          ))}
      </div>
    ),
    headerTrailing: options.onClose ? (
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={options.onClose}
        className="shrink-0 text-muted-foreground"
        aria-label={tr('common.close')}
        title={tr('common.close')}
      >
        <X size={15} />
      </Button>
    ) : undefined,
    composerNotice: (
      <>
        <div className="zine-assistant-notices flex flex-col gap-1 px-3 pb-1 sm:px-6">
          {models.length === 0 && !runtime.loading && <p className="zine-assistant-notice is-warning">{tr('admin.zine_ai_unavailable')}</p>}
          {aiTaskId && <p className="zine-assistant-notice is-warning">{tr('admin.zine_ai_locked')}</p>}
          {compose.active && (
            <p className="zine-assistant-notice is-info">
              <span>{language === 'zh' ? '快速成刊讨论 · 继续输入想法' : 'Quick compose · Keep exploring'}</span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => compose.end()}
                className="zine-assistant-notice__action h-6 px-2 text-xs"
              >
                {language === 'zh' ? '退出讨论' : 'Leave discussion'}
              </Button>
            </p>
          )}
        </div>
        {/* 模型提问卡：设计台的 Agent 与 AI 对话页走同一条链路，问用户时也应该贴在这里，
            而不是只认 AI 对话页那一处挂载点。 */}
        <UserQuestionBar conversationId={conversationId} />
      </>
    ),
    messageFooter: (
      <>
        {running && !messages.some(message => message.status === 'streaming') && (
          <p role="status" className="ai-message__loading">{compose.activity || (language === 'zh' ? '处理中…' : 'Working…')}</p>
        )}
        {compose.renderProcess()}
        {compose.error && <p role="alert" className="ai-message__error mt-2">{compose.error}</p>}
        {/* 成文落稿卡跟着消息流走：原稿与改动后的正文左右对照，就地保存或另存为副本。 */}
        <ArticleDraftInline conversationId={conversationId} language={language} />
      </>
    ),
    // 空态复用 AI 对话页的 ai-empty-state 结构，两处第一屏长得一样。
    emptyState: (
      <section className="ai-empty-state" aria-labelledby="zine-assistant-empty-title">
        <div className="ai-empty-state__inner">
          <div className="ai-empty-state__mark" aria-hidden="true">
            <Sparkles size={19} strokeWidth={1.5} />
          </div>
          <h2 id="zine-assistant-empty-title" className="ai-empty-state__title">
            {language === 'zh' ? '一起打磨你的设计' : 'Shape your design together'}
          </h2>
          <p className="ai-empty-state__intro">
            {language === 'zh'
              ? '直接提问，或输入 / 使用设计命令。素材、方案和效果会按需出现在对话中。'
              : 'Ask a question or type / for design commands. Materials, proposals and previews appear when needed.'}
          </p>
          <div className="ai-empty-prompts">
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => insertCommand(QUICK_COMPOSE_COMMAND)}
              className="ai-empty-prompt h-auto whitespace-normal"
            >
              <span className="ai-empty-prompt__text">{getDesignAssistantCommandText(QUICK_COMPOSE_COMMAND, language)}</span>
              <span className="ai-empty-prompt__arrow" aria-hidden="true">/</span>
            </Button>
          </div>
        </div>
      </section>
    ),
    renderMessage,
    error: error || undefined,
    composer: {
      sessionUsage,
      input: instruction,
      inputRef: composerRef,
      onChange: (next: string) => { setInstruction(next); setSlashDismissed(false); setSlashIndex(0) },
      onKeyDown: event => {
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault()
          void runEdit()
        }
      },
      onPaste: event => {
        const files = Array.from(event.clipboardData.items).filter(item => item.kind === 'file')
        if (files.length > 0) event.preventDefault()
      },
      onSelectText: () => {},
      // zine 输入区只做文本：不传 onFiles / onModeChange，附件与生图控件就不出现。
      busy,
      sending: running || compose.busy,
      loadingImages: false,
      attachmentError: undefined,
      canSend,
      onSend: () => void runEdit(),
      onStop: stop,
      quote: undefined,
      onRemoveQuote: () => {},
      images: [],
      onRemoveImage: () => {},
      // 外部 Agent 自带模型选择：这时不展示桌面模型下拉（避免给出一个对当前后端无效的选择）。
      models: useAgentRuntime ? [] : models,
      modelId: selectedModel,
      modelLabel: useAgentRuntime
        ? activeAgent?.name || tr('admin.zine_ai_model')
        : activeModel?.label || tr('admin.zine_ai_model'),
      // Agent 选择器与 AI 助手同一份配置：内建 Agent 走桌面模型循环，外部 Agent 走
      // 桌面 Agent runtime（该 CLI 的模型与工具由它自己决定，zine 场景另给 MCP 工具）。
      modelOverride: false,
      agentName: activeAgent?.name,
      agents: agents.map(agent => ({ id: agent.id, name: agent.name })),
      onResetRoute: () => {},
      agentId: selectedAgentId,
      agentLocked,
      onAgentSelect: setSelectedAgentId,
      onModelSelect: setSelectedModel,
      // zine 的执行参数由它自己的模式（直改 / 设计命令）决定，不接思考强度：
      // 不传 onReasoningChange，控件就不出现。
      mentionOpen: false,
      mentionCandidates: [],
      mentionIndex: 0,
      onMentionSelect: () => {},
      onDismissMention: () => {},
      commands,
      commandsOpen: commands.length > 0 && !busy,
      commandIndex: slashIndex,
      onCommandIndexChange: setSlashIndex,
      onCommandSelect: command => {
        const found = commandSuggestions.find(item => item.id === command.id)
        if (found) insertCommand(found)
      },
      onCommandDismiss: () => setSlashDismissed(true),
      // 已经是完整命令（含参数）时把 Enter 留给发送，而不是拿去做补全。
      onCommandEnterCommit: parsedCommand.kind === 'command',
    },
  }), [
    activeAgent, activeModel, agentLocked, agents, aiTaskId, busy, canSend, commands, compose, conversationId, effectiveMode, error, insertCommand,
    instruction, language, messages, models, parsedCommand.kind, renderMessage, runEdit, running,
    runtime.activeConversation, runtime.loading, selectedAgentId, selectedModel, setZineAiMode, slashIndex, stop,
    tr, useAgentRuntime, options.onClose,
  ])

  if (!project) return null

  return { capability, runtime }
}
