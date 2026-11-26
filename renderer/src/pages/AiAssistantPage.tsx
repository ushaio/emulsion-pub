import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useLanguage } from '@/contexts/LanguageContext'
import { useAuth } from '@/contexts/AuthContext'
import { useOfficialAuth } from '@/contexts/OfficialAuthContext'
import { useLocation, useSearchParams } from 'react-router-dom'
import { fetchOfficialAiCatalog, type OfficialAiSkill } from '@/lib/official/ai'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
import { useDataRevision } from '@/hooks/useDataRevision'
import { EASE_OUT_EXPO } from '@/lib/ui/motion-presets'
import type {
  EditorAiConversationDto,
  EditorAiMessageAppendInput,
  EditorAiMessageDto,
  EditorAiMessageStatus,
  StoryAiModelsResponse,
} from '@/lib/api/types'
import {
  editorAiMessageMetadataSchema,
  readEditorAiAssistantTrace,
  reduceEditorAiTrace,
  type EditorAiReasoningEffort,
  type EditorAiStreamEvent,
  type EditorAiTraceBlock,
  type EditorAiUsage,
} from '@mo-gallery/ai-agent'
// Text chat shares the editor AI pipeline (agent package, local proxy, and conversation database).
// Image generation continues to use the local /ai/generate endpoint.
import {
  appendLocalEditorAiMessage,
  generateEditorAiConversationTitle,
  getLocalStoryAiModels,
  mapEditorAiMessageDto,
  prepareDesktopImagePrompt,
  streamDesktopAgentGenerate,
  type AgentWorkspaceScope,
} from '@/lib/api/editor-ai-local'
import { Skeleton } from '@/components/admin/Skeleton'
import { AssistantComposer } from '@/components/ai/AssistantComposer'
import { useComposerRecovery } from '@/components/ai/useComposerRecovery'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { AgentToolApprovalBar } from '@/components/ai/AgentToolApprovalBar'
import { UserQuestionBar } from '@/components/ai/UserQuestionBar'
import { ArticleDraftInline } from '@/components/ai/ArticleDraftInline'
import { ConversationSidebar } from '@/components/ai/ConversationSidebar'
import { DesktopEmptyState } from '@/components/ai/EmptyState'
import { ConversationWelcome, ConversationStarters } from '@/components/ai/ConversationWelcome'
import { DesktopMessageBubble } from '@/components/ai/message/MessageBubble'
import { AssistantTrace } from '@/components/ai/message/AssistantTrace'
import { ConversationForkMap } from '@/components/ai/ConversationForkMap'
import { MessageSelectionToolbar } from '@/components/ai/MessageSelectionToolbar'
import { AiLibraryRail } from '@/components/ai/AiLibraryRail'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Popover, PopoverContent, PopoverHeader, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import {ClearEditorAiConversation, CreateEditorAiConversation, DeleteEditorAiConversation, GetEditorAiConversationForkSource, GetEditorAiConversationForks, GetEditorAiConversationMessagesPage, GetEditorAiConversationPage, ListExternalModels, UpdateEditorAiConversation} from '@/lib/api/editor-ai-bridge'
import type { EditorAiConversationForksDTO, EditorAiConversationForkSourceDTO, AiLibraryItemDTO } from '@/types/service-models'
import { AI_EXTERNAL_MODEL_SOURCE_LABELS, normalizeAgentBackend, normalizeAiConfig, normalizeExternalKind, type AiAgentBackend, type AiExpertProfile, type AiExternalModel } from '@/pages/settings/ai/config'
import { CornerUpLeft, Eraser, GitBranch, LayoutGrid, Loader2, PanelLeft, PanelLeftClose, PanelRight, PanelRightClose, Settings2, Waypoints, X, ArrowDown, Brain } from 'lucide-react'
import {
  buildAgentMentionCandidates,
  filterAgentMentionCandidates,
  findAgentMentionContext,
  resolveAgentMentionSelection,
  resolveMentionQuery,
  type AgentMentionCandidate,
  type AgentMentionContext,
} from '@/lib/agent/composer-mentions'
import {
  ARTICLE_MENTION_LIMIT,
  buildArticleMentionCandidates,
  buildArticleMentionContext,
  type ArticleMentionRef,
} from '@/lib/ai-assistant/chat/article-mentions'
import { agentExtensions, type AgentExtensionSnapshot } from '@/lib/agent/extensions'
import { usePreferences } from '@/store/preferences'
import { useAiConfigStore } from '@/store/ai-config'
import {
  CONVERSATION_PAGE_SIZE,
  IMAGE_EDIT_MIME_TYPES,
  MAX_ATTACHED_IMAGES,
  MAX_IMAGE_SIZE,
  MESSAGE_PAGE_SIZE,
  SCOPE_ID,
} from '@/lib/ai-assistant/chat/constants'
import type {
  AiQuotedMessage,
  AttachedImage,
  ConversationRenameTarget,
  PendingComposerDraft,
  ConversationRuntimeCache,
  SendOverrides,
} from '@/lib/ai-assistant/chat/types'
import {
  createLocalMessageId,
  deriveConversationTitle,
  ensureAiPort,
  selectAvailableModel,
  supportsChat,
  supportsImageGeneration,
  summarizeSessionUsage,
  withGenerationDuration,
} from '@/lib/ai-assistant/chat/utils'
import { getMessageImages, readImageAsDataUrl } from '@/lib/ai-assistant/chat/images'
import { HANDOFF_PARAMS, readHandoffImages } from '@/lib/ai-assistant/chat/handoff'
import { fetchImageAsDataUrl } from '@/lib/ai-assistant/chat/image-data'
import type { LibrarySearchItem } from '@/lib/ai-assistant/tools/library-result'
import type { ComposerInputHandle } from '@/lib/ai-assistant/chat/composer-editable'
import { resolveAssistantRoute } from '@/lib/ai-assistant/chat/routing'
import { registerActiveAgentConversation } from '@/lib/ai-assistant/chat/active-surface'
import { AddEditorAiLibraryItem, DeleteEditorAiMessagesFrom, GetEditorAiConversations, GetEditorAiLibraryItems, ListArticles } from '@/../bindings/mo-gallery-desktop/app'
import type { AiArticleSummaryDTO } from '@/../bindings/mo-gallery-desktop/models'

/**
 * 开发阶段反馈开关：在本地 CLI Agent 的回答上方显示这一轮实际使用的工作目录。
 * 目录由后端按使用场景解析（设置里已经没有这项配置），排查「Agent 到底在哪个
 * 目录里读写」时把它置 true 即可。
 */
const SHOW_AGENT_WORKSPACE = true

/**
 * 删除武装（第一次点垃圾桶、图标换成勾）的存活时间：超过就自动撤回。
 * 与 `useConversationRuntime` 里同名常量保持同一个值，两个宿主的删除手感一致。
 */
const DELETE_ARM_TIMEOUT_MS = 3000

/**
 * 两侧栏展开 / 收起的抽屉宽度（px）。两栏的定宽写在 CSS 里
 * （.ai-conversation-sidebar、.ai-library-rail 都是 248px），而宽度动画要的是像素值：
 * 这里同步抄一份，改宽度时两处一起改。
 */
const CONVERSATION_PANE_WIDTH = 248
const LIBRARY_PANE_WIDTH = 248

type AiAgentOption = {
  backend?: string
  id: string
  name: string
  enabled: boolean
  system_prompt?: string
  /**
   * 外部 CLI Agent（backend = 'external'）的预设与启动方式：模型清单统一取桌面模型源，只有
   * 桌面一个聊天模型都没配时才用这几个字段去读该 CLI 自己的清单兜底；`external_model` 另外
   * 用于模型按钮的文案回落（没有手动覆盖时显示它），所以都要带过来。
   */
  external_kind?: string
  external_model?: string
  external_executable?: string
  external_executable_args?: string[]
}

/**
 * 模型按钮只显示模型名：模型目录里的 label 形如「thinkwatch / deepseek/deepseek-v4.1-flash」，
 * 前两段是供应商与厂商的命名空间，而按钮宽度上限只有 17rem —— 整串塞进去必然被 truncate 截到
 * 看不出所以然。这里只取最后一段；供应商等上下文在模型浮层里仍然完整可见（那边按供应商分组）。
 */
function shortModelName(label: string): string {
  const trimmed = label.trim()
  const slash = trimmed.lastIndexOf('/')
  if (slash < 0 || slash === trimmed.length - 1) return trimmed
  return trimmed.slice(slash + 1).trim() || trimmed
}

/** 这条用户消息带的技能 id（气泡正文里只有原话，技能靠 metadata.skill 找回来）。 */
function readMessageSkillId(metadata: unknown): string | undefined {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return undefined
  const skill = (metadata as { skill?: unknown }).skill
  if (!skill || typeof skill !== 'object' || Array.isArray(skill)) return undefined
  const id = (skill as { id?: unknown }).id
  return typeof id === 'string' && id ? id : undefined
}

export function AiAssistantPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const location = useLocation()
  const { t, locale } = useLanguage()
  /** 系统「减少动态效果」开关：打开时抽屉与图标的动效直接跳过。 */
  const reduceMotion = useReducedMotion()

  // 一条扁平的会话列表：老的「工作区」分组已经取消，任何 workspace 取值的历史对话都
  // 排在同一列表里（服务端按 updatedAt DESC 排序），分页游标也只有这一个。
  const [conversations, setConversations] = useState<EditorAiConversationDto[]>([])
  const [hasMoreConversations, setHasMoreConversations] = useState(false)
  const [loadingMoreConversations, setLoadingMoreConversations] = useState(false)
  const [activeConversation, setActiveConversation] = useState<string | null>(null)
  // 桥上的交互式工具（run_command / ask_user_question）拿不到会话身份，靠这张登记表把
  // 审批条与提问卡投到用户正看着的这个对话；切走或关页即注销，卡片也就不会乱投。
  useEffect(() => registerActiveAgentConversation(activeConversation), [activeConversation])
  const [messages, setMessages] = useState<EditorAiMessageDto[]>([])
  /** 当前对话的出处（从哪条对话的哪条消息分出来的）；原创对话为 null。 */
  const [forkSource, setForkSource] = useState<EditorAiConversationForkSourceDTO | null>(null)
  /** 当前对话里被分岔过的消息：messageId → 那一处的各条分支。 */
  const [forkGroups, setForkGroups] = useState<EditorAiConversationForksDTO[]>([])
  /** 切到源对话后要定位到的那条消息 id（面包屑跳转用，滚到位即清空）。 */
  const pendingForkScrollRef = useRef<string | null>(null)
  /**
   * 右栏素材「定位到出处」要跳的那条消息（存的是**落库** id，外加被剪的那段原文）。
   * 切对话后消息是异步来的，先记在这里，等 messages 到位再换算成 DOM 锚点并滚过去。
   */
  const pendingLocateRef = useRef<{ messageId: string; excerpt: string } | null>(null)
  /** 会话 → Agent 绑定：一个对话只用一位 Agent，随偏好设置一起存档。 */
  const conversationAgents = usePreferences(state => state.conversationAgents)
  // 用户身份行的名字：优先 MO云（侧栏「我的账号」显示的就是它），没登官方号时退回
  // 连接站点用的账号名；两个都没有才写「你」。
  const { user: officialUser } = useOfficialAuth()
  const { user: siteUser } = useAuth()
  const accountName = (officialUser?.username || siteUser?.username || '').trim()
  const pinConversationAgent = usePreferences(state => state.pinConversationAgent)
  const forgetConversationAgent = usePreferences(state => state.forgetConversationAgent)
  /**
   * 上一次用过的 Agent：新开一轮从这里起手。设置页不再有「默认 Agent」这项配置，
   * 谁在用就记谁——这条记录与浮窗、纸刊共用同一份存档（store/preferences）。
   * 读取用 `getState()`（初始化时取一次即可），只订阅写入那一端，别让它的变化重跑初始化。
   */
  const rememberUsedAgent = usePreferences(state => state.rememberUsedAgent)
  /**
   * 上一次用过的模型：与 Agent 同样的规则——设置页的「默认对话模型」已下线，
   * 新开一轮沿用上次在输入区选的那个模型，选不到（被删 / 模型源停用）才回落到第一位。
   */
  const rememberUsedModel = usePreferences(state => state.rememberUsedModel)
  /** 成文落稿确认卡的双语文案用。 */
  const language = usePreferences(state => state.language)
  /** 输入框状态行用的本会话用量：累计 token / 缓存命中率 / 平均输出速度。 */
  const sessionUsage = useMemo(() => summarizeSessionUsage(messages), [messages])
  /** 血缘图节点标题查表：列表里已有的会话直接取，省得逐条再拉一次。 */
  const conversationTitles = useMemo(() => {
    const map: Record<string, string> = {}
    for (const item of conversations) {
      if (item?.id) map[item.id] = item.title || ''
    }
    return map
  }, [conversations])
  /**
   * 本对话用的是哪位 Agent。绑定过就以绑定为准；没绑定但已经有消息（老会话、或绑
   * 定存档丢失）也按「已激活」处理——那时候换人等于给别人的回答续写。
   */
  const pinnedAgentId = activeConversation ? conversationAgents[activeConversation] : undefined
  const agentLocked = Boolean(pinnedAgentId) || messages.length > 0
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadingConversation, setLoadingConversation] = useState(false)
  const [clearingConversation, setClearingConversation] = useState(false)
  const [hasMoreMessages, setHasMoreMessages] = useState(false)
  const [loadingEarlierMessages, setLoadingEarlierMessages] = useState(false)
  const [sending, setSending] = useState(false)
  const [models, setModels] = useState<StoryAiModelsResponse | null>(null)
  const [agents, setAgents] = useState<AiAgentOption[]>([])
  // 外部 CLI Agent 自己的模型清单：按需拉（codex 的 `debug models` 一次六百多 KB），
  // 同一份「预设 + 可执行文件 + 参数」只拉一次，key 相同就直接复用。
  const [externalModels, setExternalModels] = useState<AiExternalModel[]>([])
  const externalModelsKeyRef = useRef('')
  const [officialSkills, setOfficialSkills] = useState<OfficialAiSkill[]>([])
  const [selectedOfficialSkillId, setSelectedOfficialSkillId] = useState('')
  const [selectedAgentId, setSelectedAgentId] = useState('')
  /** 专家（人设与方法）：与 selectedAgentId（运行时后端）正交，随时可切。 */
  const [experts, setExperts] = useState<AiExpertProfile[]>([])
  const [selectedExpertId, setSelectedExpertId] = useState('')
  const [modelOverride, setModelOverride] = useState(false)
  const [imageModelOverride, setImageModelOverride] = useState(false)
  const [selectedModel, setSelectedModel] = useState<string>('')
  const [reasoningEffort, setReasoningEffort] = useState<EditorAiReasoningEffort | 'default'>('default')
  const [imageMode, setImageMode] = useState(() => searchParams.get('mode') === 'image')
  const [selectedImageModel, setSelectedImageModel] = useState<string>('')
  const [selectedImageSize, setSelectedImageSize] = useState('auto')
  const [showSidebar, setShowSidebar] = useState(() => window.matchMedia('(min-width: 768px)').matches)
  // 右栏（AI 资源库）默认只在宽屏铺开：窄窗口里它会把对话区挤成一条。
  const [showLibrary, setShowLibrary] = useState(() => window.matchMedia('(min-width: 1280px)').matches)
  /**
   * 左栏此刻是「真列」还是「浮层」。两种形态的展开动画不一样：真列占布局宽度，
   * 用宽度抽屉（对话区跟着让位）；浮层盖在对话区上、旁边还挂着栏外的关闭按钮，
   * 就用整块平移滑入，别去裁它。
   */
  const [sidebarIsColumn, setSidebarIsColumn] = useState(() => window.matchMedia('(min-width: 768px)').matches)
  const [libraryVersion, setLibraryVersion] = useState(0)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  /** 删除武装：行上的垃圾桶被点了一次、正等第二次点击确认（图标同时换成勾）。 */
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null)
  /** 正在等 AI 回复的那条会话：只锁它自己的操作，列表其余部分照常可用。 */
  const [replyingConversationId, setReplyingConversationId] = useState<string | null>(null)
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false)
  const [deletingConversationId, setDeletingConversationId] = useState<string | null>(null)
  const [renameTarget, setRenameTarget] = useState<ConversationRenameTarget | null>(null)
  const [conversationTitleDraft, setConversationTitleDraft] = useState('')
  const [generatingTitleId, setGeneratingTitleId] = useState<string | null>(null)
  const [branchingMessageId, setBranchingMessageId] = useState<string | null>(null)
  const [quotedMessage, setQuotedMessage] = useState<AiQuotedMessage | null>(null)
  const [showSystemPrompt, setShowSystemPrompt] = useState(false)
  /** 血缘图视图：把消息列表换成「对话 → 分叉」的结构视图，输入框照常留在底部。 */
  const [showForkMap, setShowForkMap] = useState(false)
  /** 血缘图右上角的「思考过程」弹窗开关（显示当前对话最后一条回复的推理 / 工具轨迹）。 */
  const [showThinking, setShowThinking] = useState(false)
  /** 「整理画布」信号：递增即让 ConversationForkMap 清空手动偏移、回到自动布局并适配视图。 */
  const [tidyNonce, setTidyNonce] = useState(0)
  const [systemPromptDraft, setSystemPromptDraft] = useState('')
  const [savingPrompt, setSavingPrompt] = useState(false)
  const [attachedImages, setAttachedImages] = useState<AttachedImage[]>([])
  const [persistedMessageIds, setPersistedMessageIds] = useState<Record<string, string>>({})
  const [liveTrace, setLiveTrace] = useState<EditorAiTraceBlock[]>([])
  const [liveTraceMessageId, setLiveTraceMessageId] = useState<string | null>(null)
  const [agentExtensionSnapshot, setAgentExtensionSnapshot] = useState<AgentExtensionSnapshot | null>(null)
  /**
   * 血缘图右上角「思考过程」弹窗的数据：当前对话最后一条助手回复的推理 / 工具轨迹。
   * 消息列表视图里每颗气泡自己会渲染这段（MessageBubble → AssistantTrace）；切到血缘图后
   * 消息列表不渲染，思考过程就看不见了，所以这里在图的右上角补一个可展开 / 收起的弹窗。
   */
  const activeThinking = useMemo(() => {
    const lastAssistant = [...messages].reverse().find(message => message.role === 'assistant')
    if (!lastAssistant) return null
    const blocks = lastAssistant.id === liveTraceMessageId ? liveTrace : readEditorAiAssistantTrace(lastAssistant.metadata)
    if (blocks.filter(block => block.type !== 'text').length === 0) return null
    return { blocks, streaming: Boolean(sending && lastAssistant.id === liveTraceMessageId) }
  }, [messages, liveTrace, liveTraceMessageId, sending])
  const [agentWorkspaces, setAgentWorkspaces] = useState<Record<string, string>>({})
  const [agentMentionContext, setAgentMentionContext] = useState<AgentMentionContext | null>(null)
  const [agentMentionActiveIndex, setAgentMentionActiveIndex] = useState(0)
  /**
   * `@` 菜单里的文章候选：由 Go 侧按关键词检索（标题 / 分类 / 标签 / 正文都算命中），
   * 停手才发请求 —— 每敲一个字都去扫一遍文章库没有必要。
   */
  const [articleMentionOptions, setArticleMentionOptions] = useState<AiArticleSummaryDTO[]>([])
  /** 用户翻离底部读历史时出现「回到最新」；贴底跟随时隐藏。 */
  const [jumpToLatestVisible, setJumpToLatestVisible] = useState(false)

  const pendingConversationIdsRef = useRef(new Set<string>())
  const messagesScrollRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<ComposerInputHandle | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const isSwitchingRef = useRef(false)
  const isNearBottomRef = useRef(true)
  const skipConversationLoadRef = useRef<string | null>(null)
  const conversationLoadIdRef = useRef(0)
  const activeConversationRef = useRef<string | null>(null)
  const conversationCacheRef = useRef(new Map<string, ConversationRuntimeCache>())
  const liveTraceRef = useRef<EditorAiTraceBlock[]>([])
  const agentExtensionSnapshotRequestRef = useRef<Promise<AgentExtensionSnapshot> | null>(null)
  const sendInFlightRef = useRef(false)
  const defaultAgentIdRef = useRef('')
  const pendingImageIdsRef = useRef(new Set<string>())
  const composerTransitionRef = useRef(false)
  const sidebarToggleRef = useRef<HTMLButtonElement>(null)
  const sidebarHostRef = useRef<HTMLDivElement>(null)
  /** 删除武装的自动撤回定时器（与行组件里的两次点击语义配套）。 */
  const deleteArmTimerRef = useRef<number | null>(null)
  /** 文章搜索的请求序号：慢的那次回来时序号已经变了，就直接丢掉，避免结果倒退。 */
  const articleMentionRequestRef = useRef(0)
  const articleMentionTimerRef = useRef<number | null>(null)
  /**
   * 输入框里的 `@文章:标题` → 这篇文章到底是谁。标题会重名、还带空格，所以选中那一刻
   * 就把「哪枚 token 指向哪个 key」记下来，发送时按 token 原样匹配，不做文本解析。
   */
  const articleMentionRefsRef = useRef(new Map<string, ArticleMentionRef>())
  /**
   * 这一轮选中过的提及原文（`/skill`、`@mcp:id`、`@文章:标题`）。输入框重建 DOM
   * （切会话、恢复草稿、装卸技能标签）时据此把它们重新画成标签，而不是退回普通文字。
   */
  const composerMentionTokensRef = useRef<string[]>([])

  useEffect(() => () => {
    pendingImageIdsRef.current.clear()
    if (articleMentionTimerRef.current !== null) window.clearTimeout(articleMentionTimerRef.current)
  }, [])

  useEffect(() => {
    const media = window.matchMedia('(min-width: 768px)')
    const onBreakpoint = () => {
      setSidebarIsColumn(media.matches)
      setShowSidebar(media.matches)
    }
    media.addEventListener('change', onBreakpoint)
    return () => media.removeEventListener('change', onBreakpoint)
  }, [])

  useEffect(() => {
    if (!showSidebar || window.matchMedia('(min-width: 768px)').matches) return
    const frame = requestAnimationFrame(() => sidebarHostRef.current?.querySelector<HTMLButtonElement>('button')?.focus())
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return
      if (event.key === 'Escape') {
        setShowSidebar(false)
        sidebarToggleRef.current?.focus()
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
  }, [showSidebar, loading])

  const loadingImages = attachedImages.some(image => image.status === 'loading')
  const readyImages = attachedImages.filter(image => image.status === 'ready' && image.url)
  const hasUnsupportedImageReference = (url: string) => {
    const mime = /^data:([^;,]+)/i.exec(url)?.[1]?.toLowerCase()
    return Boolean(mime && !IMAGE_EDIT_MIME_TYPES.has(mime))
  }
  const selectedAgent = agents.find(agent => agent.id === selectedAgentId)
  // 助手气泡的身份图标 = 这条对话绑定的 Agent：绑定 id 只存在本地偏好里，换台设备打开
  // 老对话查不到，这时按落库的 agentKind 反推后端（一个对话只用一位 Agent，看会话级就够）。
  const bubbleAgent: { backend: AiAgentBackend; external_kind?: string | null; name?: string | null } | undefined = (() => {
    const pinned = pinnedAgentId ? agents.find(item => item.id === pinnedAgentId) : undefined
    if (pinned) return { backend: normalizeAgentBackend(pinned.backend ?? ''), external_kind: pinned.external_kind ?? null, name: pinned.name }
    const kind = (activeConversation ? conversations.find(item => item.id === activeConversation)?.agentKind : '') || ''
    if (!kind) return undefined
    // 老对话只知道「哪种 Agent 跑的」，没有具体配置项：名字用后端的默认叫法。
    if (kind === 'claude-code') return { backend: 'external' as AiAgentBackend, external_kind: kind, name: 'Claude Code' }
    if (kind === 'codex') return { backend: 'external' as AiAgentBackend, external_kind: kind, name: 'Codex' }
    if (kind === 'opencode') return { backend: 'external' as AiAgentBackend, external_kind: kind, name: 'opencode' }
    return { backend: 'mastra' as AiAgentBackend, external_kind: null, name: 'Mastra' }
  })()
  // 选中即记忆：手动切换、恢复草稿都会走到这里，写回统一状态，下一条新对话据此起手。
  useEffect(() => {
    if (selectedModel) rememberUsedModel(selectedModel)
  }, [selectedModel, rememberUsedModel])
  // 进入已绑定的会话时把 Agent 切回它的那位：草稿里可能存着别的人选，绑定优先。
  useEffect(() => {
    if (pinnedAgentId && pinnedAgentId !== selectedAgentId) setSelectedAgentId(pinnedAgentId)
  }, [pinnedAgentId, selectedAgentId])
  // 选中即记忆：手动切换、恢复草稿、进已绑定的老会话都会走到这里，写回统一状态。
  useEffect(() => {
    if (selectedAgentId) rememberUsedAgent(selectedAgentId)
  }, [selectedAgentId, rememberUsedAgent])
  const selectedAgentIsCli = selectedAgent?.backend === 'external'
  // 附带图片不再是错误：外部 CLI Agent 这一轮会陆续把图片落进工作目录交给 CLI。
  // 拦住的只有生图——那是桌面模型循环的能力，CLI 后端没有。
  const attachmentError = selectedAgentIsCli && imageMode
    ? (locale === 'zh'
      ? `${selectedAgent?.name?.trim() || '外部 CLI Agent'} 不支持生图，请切回聊天模式`
      : `${selectedAgent?.name?.trim() || 'The external CLI agent'} cannot generate images; switch back to chat`)
    : imageMode && readyImages.some(image => hasUnsupportedImageReference(image.url))
      ? t('admin.ai_image_reference_format') : undefined
  const getChatRoute = (hasImages: boolean) => resolveAssistantRoute({
    agent: selectedAgent, catalog: models, hasImages,
    manualModel: modelOverride ? selectedModel : undefined,
  })
  const chatRoute = getChatRoute(readyImages.length > 0)
  const imageRoute = resolveAssistantRoute({
    agent: selectedAgent, catalog: models, imageMode: true,
    manualModel: imageModelOverride ? selectedImageModel : undefined,
  })
  const effectiveChatModel = chatRoute.valid ? chatRoute.outputModel : ''
  const effectiveImageModel = imageRoute.valid ? imageRoute.outputModel : ''
  const effectiveRoute = imageMode ? imageRoute : chatRoute
  const effectiveModelId = effectiveRoute.valid ? effectiveRoute.outputModel : ''
  // 模型清单只有一个来源：系统设置里配置的模型源（桌面模型目录），内部 Agent 与外部 CLI
  // Agent 共用它 —— 所以查表也走同一套。CLI 的 id 是路由占位符（external），查不到
  // 时回落到它当前实际在用的模型：手动覆盖 → Agent 配置里的默认值 → CLI 自己的默认值。
  const modelLabel = (id: string) => {
    if (id === 'external') {
      const configured = (modelOverride ? selectedModel : '').trim() || (selectedAgent?.external_model ?? '').trim()
      if (!configured) return locale === 'zh' ? 'CLI 默认' : 'CLI default'
      return models?.models.find(model => model.id === configured)?.label || configured
    }
    return models?.models.find(model => model.id === id)?.label || id || (locale === 'zh' ? '未配置' : 'Not configured')
  }
  // 模型按钮宽度上限只有 17rem，完整名称必然被截成读不出模型名的样子，所以按钮只留模型名；
  // 完整名称交给模型浮层（那里横向空间足够，且约定不裁剪）。
  const effectiveModelLabel = shortModelName(modelLabel(effectiveRoute.outputModel))
  const effectiveModelLabelFull = modelLabel(effectiveRoute.outputModel)
  const composerBusy = loading || loadingConversation || sending || clearingConversation || Boolean(branchingMessageId) || Boolean(deletingConversationId)
  const canSend = !composerBusy && !loadingImages && !attachmentError && Boolean(effectiveModelId)
    && (input.trim().length > 0 || readyImages.length > 0)

  // 发送失败后的草稿恢复：快照只活在内存里（按会话隔离、最多 4 份），
  // 恢复前先看当前草稿是否已被用户改过 —— 改过就走 AlertDialog 确认，不静默覆盖。
  const { fail: failComposerDraft, recovery: composerRecovery } = useComposerRecovery<{
    input: string
    quotedMessage: AiQuotedMessage | null
    attachedImages: AttachedImage[]
    skillId: string
  }>({
    conversationKey: activeConversation,
    readDraft: () => ({
      input,
      quotedMessage,
      attachedImages,
      skillId: selectedOfficialSkillId,
    }),
    restoreDraft: draft => {
      setInput(draft.input)
      setQuotedMessage(draft.quotedMessage)
      setAttachedImages(draft.attachedImages)
      setSelectedOfficialSkillId(draft.skillId)
    },
    isEmpty: draft => !draft.input.trim() && !draft.quotedMessage && draft.attachedImages.length === 0,
    blocked: composerBusy || loadingImages,
  })

  // `@` 的候选是「文章 + MCP 服务」同一个列表（文章在前）：两者都是「这轮要带上的东西」，
  // 没必要让用户记两套前缀；想只看一类就打 `@文章:` 或 `@mcp:`。
  const articleMentionCandidates = useMemo(
    () => buildArticleMentionCandidates(articleMentionOptions, locale),
    [articleMentionOptions, locale],
  )
  const agentMentionCandidates = useMemo(
    () => [
      ...articleMentionCandidates,
      ...(agentExtensionSnapshot ? buildAgentMentionCandidates(agentExtensionSnapshot) : []),
    ],
    [articleMentionCandidates, agentExtensionSnapshot],
  )
  const filteredAgentMentionCandidates = useMemo(
    () => filterAgentMentionCandidates(agentMentionCandidates, agentMentionContext),
    [agentMentionCandidates, agentMentionContext],
  )

  const loadArticleMentionOptions = useCallback(async (keyword: string) => {
    const requestId = articleMentionRequestRef.current + 1
    articleMentionRequestRef.current = requestId
    try {
      const list = await ListArticles(ARTICLE_MENTION_LIMIT, keyword)
      if (articleMentionRequestRef.current !== requestId) return
      setArticleMentionOptions(list ?? [])
    } catch (error) {
      // 文章库读不出来不该拦住对话：候选留空，用户照样能打字提问。
      console.warn('[Agent mentions] Failed to list articles:', error)
    }
  }, [])

  /** 空关键词（刚敲下 `@`）立刻拉一份最近的；边打字边搜则等 160ms 再发。 */
  const scheduleArticleMentionOptions = useCallback((keyword: string) => {
    if (articleMentionTimerRef.current !== null) {
      window.clearTimeout(articleMentionTimerRef.current)
      articleMentionTimerRef.current = null
    }
    if (!keyword) {
      void loadArticleMentionOptions('')
      return
    }
    articleMentionTimerRef.current = window.setTimeout(() => {
      articleMentionTimerRef.current = null
      void loadArticleMentionOptions(keyword)
    }, 160)
  }, [loadArticleMentionOptions])

  /**
   * 把输入框里点名的文章取成提示词前缀。只认「确实插过、且现在还在文本里」的 token ——
   * 用户把 `@文章:xxx` 删掉就等于取消引用，不必再管。
   */
  const resolveArticleMentionContext = useCallback(async (text: string): Promise<string> => {
    if (articleMentionRefsRef.current.size === 0) return ''
    const refs = Array.from(articleMentionRefsRef.current.entries())
      .filter(([token]) => text.includes(token))
      .map(([, ref]) => ref)
    return await buildArticleMentionContext(refs)
  }, [])

  const loadAgentExtensionSnapshot = useCallback(async (): Promise<AgentExtensionSnapshot> => {
    if (agentExtensionSnapshot) return agentExtensionSnapshot
    if (!agentExtensionSnapshotRequestRef.current) {
      agentExtensionSnapshotRequestRef.current = agentExtensions.snapshot()
        .then(snapshot => {
          setAgentExtensionSnapshot(snapshot)
          return snapshot
        })
        .finally(() => { agentExtensionSnapshotRequestRef.current = null })
    }
    return await agentExtensionSnapshotRequestRef.current
  }, [agentExtensionSnapshot])

  useEffect(() => { activeConversationRef.current = activeConversation }, [activeConversation])

  const cacheActiveConversation = useCallback(() => {
    const id = activeConversationRef.current
    if (!id || loadingConversation) return
    conversationCacheRef.current.set(id, {
      messages,
      hasMoreMessages,
      systemPrompt: systemPromptDraft,
    })
  }, [hasMoreMessages, loadingConversation, messages, systemPromptDraft])

  useEffect(() => {
    cacheActiveConversation()
  }, [cacheActiveConversation])

  const scrollToBottom = useCallback((instant?: boolean) => {
    // 只滚消息视口本身：scrollIntoView 会连带滚动 overflow-hidden 的祖先
    //（窗口框 / 主区 / AI 工作区），发送后整个界面被顶出视口（页面上移、底部露出桌面）。
    const viewport = messagesScrollRef.current
    if (!viewport) return
    if (instant) viewport.scrollTop = viewport.scrollHeight
    else viewport.scrollTo({ top: viewport.scrollHeight, behavior: 'smooth' })
  }, [])

  const handleMessagesScroll = useCallback(() => {
    const element = messagesScrollRef.current
    if (!element) return
    const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 96
    isNearBottomRef.current = nearBottom
    // 「回到最新」按钮的显隐跟着滚动位置走：读历史时出现，贴底后消失。
    setJumpToLatestVisible(!nearBottom && element.scrollHeight > element.clientHeight + 96)
  }, [])

  useCachedPageEffect(() => {
    if (isSwitchingRef.current) {
      scrollToBottom(true)
      isSwitchingRef.current = false
      isNearBottomRef.current = true
    } else if (isNearBottomRef.current) {
      scrollToBottom(sending)
    }
  }, [messages, sending, scrollToBottom])

  /**
   * 会话列表只有一页：不分工作区、不分组，服务端按 updatedAt DESC 排好序，老的
   * workspace 取值不再参与查询，所以任何历史对话都出现在同一条列表里。
   */
  const loadConversationPage = (offset: number) => GetEditorAiConversationPage(SCOPE_ID, offset, CONVERSATION_PAGE_SIZE)

  // 配置版本：从「智能体广场」弹窗（输入区 Agent 浮层的「更多」）添加角色后，
  // 广场保存 Agent 会广播 'ai-config'，这里据此重新拉一次 AiConfig ——
  // 否则新装的 Agent 要等整页重挂载才出现在下拉里。
  const settingsRevision = useDataRevision('settings', 'ai-config')
  // AI 配置的共享状态：设置页保存后这里立刻有一次 revision 变化，
  // 不依赖各自重读 IPC（Agent 清单、专家清单都跟着它）。
  const aiConfigRevision = useAiConfigStore(state => state.revision)

  // Load conversations and models
  useCachedPageEffect(() => {
    const init = async () => {
      setLoading(true)
      try {
        const [conversationPage, modelsData, aiConfig, officialCatalog] = await Promise.all([
          loadConversationPage(0),
          getLocalStoryAiModels().catch(() => null),
          useAiConfigStore.getState().refresh().catch(() => null),
          fetchOfficialAiCatalog().catch(() => ({ skills: [] })),
        ])
        setConversations(conversationPage.items)
        setHasMoreConversations(conversationPage.hasMore)
        if (modelsData) {
          const chatModels = modelsData.models.filter(supportsChat)
          const imageModels = modelsData.models.filter(supportsImageGeneration)
          setModels(modelsData)
          // 上一次手选的那枚模型若还在清单里，就当成本次的起手模型 —— 新开一轮不该悄悄
          // 退回 Agent 自己的默认模型；找不到（被删 / 模型源停用）才按默认回落。
          const rememberedModel = usePreferences.getState().lastUsedModelId
          const rememberedUsable = Boolean(rememberedModel)
            && chatModels.some(model => model.id === rememberedModel)
          setSelectedModel(selectAvailableModel(chatModels, rememberedUsable ? rememberedModel : modelsData.defaultModel))
          if (rememberedUsable) setModelOverride(true)
          setSelectedImageModel(selectAvailableModel(imageModels, modelsData.defaultImageModel))
        }
        setOfficialSkills(officialCatalog.skills)
        const configuredAgents = Array.isArray(aiConfig?.agents)
          ? aiConfig.agents
            .filter(agent => agent && agent.enabled !== false)
            .map(agent => ({
              id: agent.id,
              name: agent.name || agent.id,
              enabled: agent.enabled !== false,
              backend: agent.backend ?? 'mastra',
              system_prompt: agent.system_prompt,
              external_kind: agent.external_kind,
              external_model: agent.external_model,
              external_executable: agent.external_executable,
              external_executable_args: agent.external_executable_args,
            }))
          : []
        setAgents(configuredAgents)
        // 新开一轮用谁：先看上次用过的那位（统一状态里那份记录），再看配置里的
        // `default_agent_id`——它只是老配置的兜底，设置页已经不再写它——最后落到第一位。
        const preferredAgentId = [usePreferences.getState().lastUsedAgentId, aiConfig?.default_agent_id]
          .find(id => Boolean(id) && configuredAgents.some(agent => agent.id === id))
        const defaultAgentId = preferredAgentId || configuredAgents[0]?.id || ''
        // 已经在用的那位仍然存在就别换：设置页保存别的 Agent 不该把当前对话的 Agent 顶回默认值。
        setSelectedAgentId(current => (
          current && configuredAgents.some(agent => agent.id === current) ? current : defaultAgentId
        ))
        defaultAgentIdRef.current = defaultAgentId
        // 专家：与 Agent 正交的另一份清单。走 normalizeAiConfig 的同一套归一化，
        // 不在这里手抄一遍字段映射（Wails 绑定里这些字段都是可选的）。
        // 空表示该用户还没建过专家，入口照样显示（进去只有「不使用专家」与「更多专家」），
        // 让用户能发现这个功能。
        const configuredExperts = normalizeAiConfig(aiConfig)
          .experts.filter(expert => expert.enabled !== false)
        setExperts(configuredExperts)
        setSelectedExpertId(current => {
          // 已经在用的专家保持不动（刷新不该重置用户的选择）；否则回到「不使用专家」。
          // 这里曾经会回落到配置里的 `default_expert_id`，而那个值只由专家广场「装模板时顺手设为默认」
          // 写过 —— 于是启动/新开对话就自动挂上了「暗房评论家」这类用户没挑过的人设。
          // 专家是「这一轮以什么身份回答」，必须由用户在输入区的专家浮层里显式指定。
          if (current && configuredExperts.some(expert => expert.id === current)) return current
          return ''
        })
      } catch (error) {
        console.error('[AI] Failed to load data:', error)
      } finally { setLoading(false) }
    }
    void init()
  }, [settingsRevision, aiConfigRevision])

  // CLI 自己的模型清单只作兜底：正常情况下列表就是系统设置里的模型源，根本不用问 CLI。
  // 只有桌面一个聊天模型都没配时才需要它，而且只在用户真正要挑模型时才拉 —— codex 的
  // `debug models` 一次输出六百多 KB，选中 Agent 就拉会卡住交互。
  const loadExternalModels = useCallback(async () => {
    if (selectedAgent?.backend !== 'external') return
    if ((models?.models ?? []).some(supportsChat)) return
    const executable = (selectedAgent.external_executable ?? '').trim()
    if (!executable) return
    const kind = normalizeExternalKind(selectedAgent.external_kind ?? '')
    const args = selectedAgent.external_executable_args ?? []
    const key = [kind, executable, ...args].join('\u0000')
    if (externalModelsKeyRef.current === key) return
    try {
      const list = await ListExternalModels(kind, executable, args)
      externalModelsKeyRef.current = key
      setExternalModels((list?.models ?? []).map(model => ({
        id: model.id,
        label: model.label ?? undefined,
        source: model.source ?? undefined,
      })))
    } catch (error) {
      // 拉不到清单不是致命错误：CLI 可能还没配置好，这里退回空清单，模型按钮仍显示配置里的模型。
      console.warn('[AI] Failed to load external agent models:', error)
      setExternalModels([])
    }
  }, [models, selectedAgent])

  // 兜底清单同样渲染成「模型源 + 模型」：provider 是浮层的分组标题（CLI / 网关 / 当前配置…）。
  const externalModelOptions = useMemo(() => externalModels.map(model => ({
    id: model.id,
    model: model.id,
    label: model.label || model.id,
    provider: AI_EXTERNAL_MODEL_SOURCE_LABELS[model.source ?? ''] ?? model.source ?? '',
  })), [externalModels])

  const handoffSignature = searchParams.get('handoffId') || searchParams.toString()
  const consumedHandoffRef = useRef('')
  const [preparedHandoff, setPreparedHandoff] = useState<string | null>(null)
  // 交接里本地图片「读完转 data URL」的落定信号；自动发送等它，避免被 loading 门禁吞掉。
  const handoffImagesReadyRef = useRef<Promise<void> | null>(null)
  // Composer state is kept per conversation, so switching never carries input across.
  const composerDraftsRef = useRef(new Map<string, PendingComposerDraft>())

  const captureComposerDraft = () => ({
    input, images: attachedImages, quote: quotedMessage, imageMode, agentId: selectedAgentId,
    expertId: selectedExpertId,
    modelOverride, imageModelOverride,
    // 只有「手动指定」时才把模型写进草稿：默认态（模型源自动路由）不该把自己的模型也存下来，
    // 否则下次恢复草稿又变成「手动覆盖」，切换会话时会悄悄钉死一个用户没选过的模型。
    model: modelOverride ? selectedModel : '',
    imageModel: selectedImageModel,
    systemPrompt: systemPromptDraft, showSystemPrompt,
  })

  const applyComposerDraft = (draft: PendingComposerDraft | undefined) => {
    // 新会话（没有草稿）从「上一次手选的模型」起手 —— 这是用户调完模型再开一轮时唯一合理的预期。
    // 只认清单里仍然存在的模型：模型被删、模型源被停用就退回「模型源默认」。
    const rememberedModel = usePreferences.getState().lastUsedModelId
    const rememberedUsable = Boolean(rememberedModel)
      && (models?.models ?? []).some(model => model.id === rememberedModel && supportsChat(model))
    setInput(draft?.input ?? '')
    setAttachedImages(draft?.images ?? [])
    setQuotedMessage(draft?.quote ?? null)
    setImageMode(draft?.imageMode ?? false)
    setSelectedAgentId(draft?.agentId ?? defaultAgentIdRef.current)
    // 专家不锁定，草稿里的选择恢复回来即可；没有草稿时回到「不使用专家」。
    setSelectedExpertId(draft?.expertId ?? '')
    setModelOverride(draft?.modelOverride ?? rememberedUsable)
    setImageModelOverride(draft?.imageModelOverride ?? false)
    setSelectedModel(draft?.model ?? (rememberedUsable ? rememberedModel : ''))
    setSelectedImageModel(draft?.imageModel ?? '')
    setSystemPromptDraft(draft?.systemPrompt ?? '')
    setShowSystemPrompt(draft?.showSystemPrompt ?? false)
  }

  // 加载更多：列表只有一条，偏移量就是已加载条数。
  const loadMoreConversations = async () => {
    if (loadingMoreConversations || !hasMoreConversations) return
    setLoadingMoreConversations(true)
    try {
      const page = await loadConversationPage(conversations.length)
      setConversations(current => {
        // updatedAt 既是排序键也是会变的字段，翻页时可能和已加载的那几页重叠，按 id 去重。
        const known = new Set(current.map(conversation => conversation.id))
        return [...current, ...(page.items || []).filter(item => !known.has(item.id))]
      })
      setHasMoreConversations(page.hasMore)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('common.error'))
    } finally {
      setLoadingMoreConversations(false)
    }
  }

  // Switch the visible conversation immediately, then reconcile its messages asynchronously.
  // Locally-created conversations skip the first empty fetch so it cannot overwrite an optimistic message.
  useCachedPageEffect(() => {
    const loadId = ++conversationLoadIdRef.current
    if (!activeConversation) {
      setMessages([])
      setHasMoreMessages(false)
      setShowSystemPrompt(false)
      setLoadingConversation(false)
      return
    }
    if (skipConversationLoadRef.current === activeConversation) {
      skipConversationLoadRef.current = null
      setSystemPromptDraft('')
      setHasMoreMessages(false)
      setLoadingConversation(false)
      return
    }

    const cached = conversationCacheRef.current.get(activeConversation)
    if (cached) {
      isSwitchingRef.current = true
      setMessages(cached.messages)
      setHasMoreMessages(cached.hasMoreMessages)
      // A parked draft holds the user's own in-progress prompt, which outranks the stored one.
      setSystemPromptDraft(composerDraftsRef.current.get(activeConversation)?.systemPrompt ?? cached.systemPrompt)
      setLoadingConversation(false)
      return
    }

    setLoadingConversation(true)
    const loadMessages = async () => {
      try {
        const convo = await GetEditorAiConversationMessagesPage(activeConversation, '', '', MESSAGE_PAGE_SIZE)
        if (conversationLoadIdRef.current !== loadId || activeConversationRef.current !== activeConversation) return
        isSwitchingRef.current = true
        const loadedMessages = (convo.messages || []).map(mapEditorAiMessageDto)
        setMessages(loadedMessages)
        setHasMoreMessages(convo.hasMoreMessages)
        setSystemPromptDraft(composerDraftsRef.current.get(activeConversation)?.systemPrompt ?? (convo.systemPrompt || ''))
        conversationCacheRef.current.set(activeConversation, {
          messages: loadedMessages,
          hasMoreMessages: convo.hasMoreMessages,
          systemPrompt: convo.systemPrompt || '',
        })
      } catch (error) {
        if (conversationLoadIdRef.current !== loadId || activeConversationRef.current !== activeConversation) return
        console.error('[AI] Failed to load messages:', error)
      } finally {
        if (conversationLoadIdRef.current === loadId && activeConversationRef.current === activeConversation) {
          setLoadingConversation(false)
        }
      }
    }
    void loadMessages()
  }, [activeConversation])

  // Fork 血缘是纯导航信息，跟着会话一起换：切会话时重取一次「这条从哪来」和
  // 「这条里哪些消息被分岔过」。都是本地库只读查询，失败就当没有血缘。
  useEffect(() => {
    const conversationId = activeConversation
    if (!conversationId) {
      setForkSource(null)
      setForkGroups([])
      return
    }
    let cancelled = false
    void GetEditorAiConversationForkSource(conversationId)
      .then(source => { if (!cancelled) setForkSource(source) })
      .catch(() => { if (!cancelled) setForkSource(null) })
    void GetEditorAiConversationForks(conversationId)
      .then(groups => { if (!cancelled) setForkGroups(groups ?? []) })
      .catch(() => { if (!cancelled) setForkGroups([]) })
    return () => { cancelled = true }
  }, [activeConversation])

  /**
   * 把「落库 id」换算成气泡上的锚点 id。刚发出去那一轮的内存消息还挂着临时 id，
   * 真正的库 id 记在 persistedMessageIds 里；重新载入过的对话两者相同。
   */
  const messageAnchorFor = useCallback((databaseMessageId: string) => {
    if (!databaseMessageId) return ''
    return messages.find(message => (
      message.id === databaseMessageId || persistedMessageIds[message.id] === databaseMessageId
    ))?.id ?? ''
  }, [messages, persistedMessageIds])

  /**
   * 在消息正文里找回剪藏的那段文字。
   *
   * 逐字符建一份「折叠空白后的下标 → (文本节点, 偏移)」的映射：Markdown 渲染后换行
   * 常被折成一个空格、行内标记又会把一段话拆进好几个节点，直接 indexOf 对不上；
   * 折叠后再比，映射能回指真实位置，跨节点的选中也能用一个 Range 圈出来。
   */
  const findSelectionRange = (root: Element, raw: string): Range | null => {
    const target = raw.replace(/\s+/g, ' ').trim()
    if (!target) return null
    const positions: { node: Text; offset: number }[] = []
    let normalized = ''
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let textNode = walker.nextNode() as Text | null
    while (textNode) {
      const value = textNode.nodeValue ?? ''
      for (let index = 0; index < value.length; index += 1) {
        const char = value[index]!
        if (/\s/.test(char)) {
          // 连续空白折成一个空格，并且不留在开头
          if (normalized.length > 0 && !normalized.endsWith(' ')) {
            normalized += ' '
            positions.push({ node: textNode, offset: index })
          }
          continue
        }
        normalized += char
        positions.push({ node: textNode, offset: index })
      }
      textNode = walker.nextNode() as Text | null
    }
    const startIndex = normalized.indexOf(target)
    if (startIndex < 0) return null
    const start = positions[startIndex]
    const end = positions[startIndex + target.length - 1]
    if (!start || !end) return null
    const range = document.createRange()
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset + 1)
    return range
  }

  /**
   * 给这段 Range 打一层「闪一下」的高亮。
   *
   * 用 CSS Custom Highlight API 而不是往正文里插 `<span>`：正文是 React 渲染的，
   * 手插节点会在下一次重渲染时被抹掉、还可能让 React 认不出自己的子树；
   * Highlighter 只挂在渲染层之上，随手撤掉不留痕迹。
   * 两段式（强 → 弱 → 撤）模拟一次闪烁；环境不支持时返回 false，由整条消息描边兜底。
   */
  const flashRange = (range: Range): boolean => {
    const registry = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights
    const HighlightCtor = (window as unknown as { Highlight?: new () => { add: (range: Range) => void } }).Highlight
    if (!registry || typeof HighlightCtor !== 'function') return false
    const highlight = new HighlightCtor()
    highlight.add(range)
    registry.set('ai-locate-text-strong', highlight)
    window.setTimeout(() => {
      registry.delete('ai-locate-text-strong')
      registry.set('ai-locate-text-soft', highlight)
    }, 520)
    window.setTimeout(() => registry.delete('ai-locate-text-soft'), 1600)
    return true
  }

  /**
   * 滚到某条消息：整条气泡描一圈，若给了剪藏原文，正文里那一段再单独闪一下
   * （只描气泡的话，长回复里还是找不到是哪句）。返回是否真找到了。
   */
  const revealMessage = useCallback((anchorId: string, excerpt?: string) => {
    if (!anchorId) return false
    const element = document.querySelector(`[data-ai-message-id="${anchorId}"]`)
    if (!element) return false
    element.scrollIntoView({ behavior: 'smooth', block: 'center' })
    element.classList.add('ai-message--locate-target')
    window.setTimeout(() => element.classList.remove('ai-message--locate-target'), 1600)
    if (excerpt) {
      const content = element.querySelector('.ai-message__assistant-content')
      if (content) {
        const range = findSelectionRange(content, excerpt)
        if (range) flashRange(range)
      }
    }
    return true
  }, [])

  // 右栏素材跳到别的对话后，消息是异步加载的：等 messages 到位再把落库 id 换算成锚点滚过去。
  useEffect(() => {
    const target = pendingLocateRef.current
    if (!target || !messages.length) return
    const anchorId = messageAnchorFor(target.messageId)
    if (!anchorId) {
      // 这一轮已经加载完了还没找到：那条消息在被折叠的更早的历史里，别再挂着等，
      // 否则下一次消息刷新会莫名其妙地滚走。
      if (!loadingConversation) pendingLocateRef.current = null
      return
    }
    pendingLocateRef.current = null
    revealMessage(anchorId, target.excerpt)
  }, [messages, loadingConversation, messageAnchorFor, revealMessage])

  // 面包屑跳到源对话后，消息是异步加载的：等这一轮的 messages 到位再滚到分叉点那条。
  useEffect(() => {
    const targetMessageId = pendingForkScrollRef.current
    if (!targetMessageId || !messages.length) return
    const element = document.querySelector(`[data-ai-message-id="${targetMessageId}"]`)
    if (!element) return
    pendingForkScrollRef.current = null
    element.scrollIntoView({ behavior: 'smooth', block: 'center' })
    element.classList.add('ai-message--fork-target')
    window.setTimeout(() => element.classList.remove('ai-message--fork-target'), 1600)
  }, [messages])

  const loadEarlierMessages = async () => {
    const firstMessage = messages[0]
    const conversationID = activeConversationRef.current
    if (!conversationID || !firstMessage || loadingEarlierMessages || !hasMoreMessages) return

    const scrollElement = messagesScrollRef.current
    const previousScrollHeight = scrollElement?.scrollHeight ?? 0
    setLoadingEarlierMessages(true)
    isNearBottomRef.current = false
    try {
      const page = await GetEditorAiConversationMessagesPage(
        conversationID,
        firstMessage.createdAt,
        firstMessage.id,
        MESSAGE_PAGE_SIZE,
      )
      if (activeConversationRef.current !== conversationID) return
      const earlierMessages = (page.messages || []).map(mapEditorAiMessageDto)
      setMessages(current => {
        const existingIDs = new Set(current.map(message => message.id))
        return [...earlierMessages.filter(message => !existingIDs.has(message.id)), ...current]
      })
      setHasMoreMessages(page.hasMoreMessages)
      requestAnimationFrame(() => {
        if (scrollElement) scrollElement.scrollTop += scrollElement.scrollHeight - previousScrollHeight
      })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('common.error'))
    } finally {
      setLoadingEarlierMessages(false)
    }
  }

  /**
   * 会话列表的「硬锁」：只有真会互相打断的动作才挡住列表操作。
   * `sending`（AI 正在回复）不在里面 —— 回复期间照样能切会话、新建、删别的会话；
   * 被锁住的只有那条正在生成回答的会话自己的操作（见 `replyingConversationId`）。
   */
  const conversationListLocked = (): boolean =>
    loading
    || clearingConversation
    || Boolean(branchingMessageId)
    || Boolean(deletingConversationId)
    || pendingImageIdsRef.current.size > 0
    || composerTransitionRef.current

  const handleNewConversation = async () => {
    if (conversationListLocked()) return
    composerTransitionRef.current = true
    setLoadingConversation(true)
    clearDeleteArm()
    setRenameTarget(null)
    if (activeConversationRef.current) composerDraftsRef.current.set(activeConversationRef.current, captureComposerDraft())
    // Reuse an unpersisted temporary conversation so its parked input comes back.
    // 只有一条列表，未落库的草稿也只可能有一条，直接复用即可。
    const parked = [...pendingConversationIdsRef.current][0]
    if (parked) {
      activeConversationRef.current = parked
      setActiveConversation(parked)
      conversationCacheRef.current.set(parked, { messages: [], hasMoreMessages: false, systemPrompt: '' })
      applyComposerDraft(composerDraftsRef.current.get(parked))
      setLoadingConversation(false)
      if (!window.matchMedia('(min-width: 768px)').matches) setShowSidebar(false)
      composerRef.current?.focus({ preventScroll: true })
      composerTransitionRef.current = false
      return
    }
    const tempId = `temp-${Date.now()}`
    pendingConversationIdsRef.current.add(tempId)
    activeConversationRef.current = tempId
    setActiveConversation(tempId)
    conversationCacheRef.current.set(tempId, { messages: [], hasMoreMessages: false, systemPrompt: '' })
    setMessages([])
    setHasMoreMessages(false)
    setLoadingConversation(false)
    applyComposerDraft(undefined)
    if (!window.matchMedia('(min-width: 768px)').matches) setShowSidebar(false)
    composerRef.current?.focus({ preventScroll: true })
    composerTransitionRef.current = false
  }

  /**
   * 删除没有弹窗：第一次点把这一行的图标换成确认态（3 秒后自动撤回），
   * 再点同一条才真正落库删除 —— 与悬浮球 / 设计助手共用同一套两次点击语义。
   */
  const clearDeleteArm = () => {
    if (deleteArmTimerRef.current !== null) {
      window.clearTimeout(deleteArmTimerRef.current)
      deleteArmTimerRef.current = null
    }
    setDeleteConfirmId(null)
  }

  const armDeleteConversation = (id: string) => {
    clearDeleteArm()
    setDeleteConfirmId(id)
    deleteArmTimerRef.current = window.setTimeout(() => {
      deleteArmTimerRef.current = null
      setDeleteConfirmId(null)
    }, DELETE_ARM_TIMEOUT_MS)
  }

  const switchConversation = (id: string) => {
    if (conversationListLocked()) return
    if (!window.matchMedia('(min-width: 768px)').matches) setShowSidebar(false)
    clearDeleteArm()
    // 手动切会话一律清掉待定位目标：只有面包屑会在调用本函数之后重新把它设上。
    pendingForkScrollRef.current = null
    setRenameTarget(null)
    if (id === activeConversationRef.current) return

    cacheActiveConversation()

    // Park the outgoing conversation's composer state and restore the target's own.
    const currentId = activeConversationRef.current
    if (currentId) composerDraftsRef.current.set(currentId, captureComposerDraft())

    activeConversationRef.current = id
    isSwitchingRef.current = true
    setActiveConversation(id)
    const cached = conversationCacheRef.current.get(id)
    setMessages(cached?.messages ?? [])
    setHasMoreMessages(cached?.hasMoreMessages ?? false)
    const draft = composerDraftsRef.current.get(id)
    applyComposerDraft(draft)
    // Only fall back to the conversation's stored prompt when this conversation has no parked draft.
    if (!draft) setSystemPromptDraft(cached?.systemPrompt ?? '')
    setLoadingConversation(!cached)
  }

  /**
   * 右栏素材的「定位到出处」：切回它被剪 / 被收进来的那条对话，滚到对应那一轮，
   * 并把这一轮里被剪的那段字闪一下。messageId 为空时（老素材、或只是手挑的照片）
   * 就只切对话，不硬编一个落点。
   *
   * 返回 false ＝ 定位失败，右栏据此把这颗按钮收掉。会失败只有一种原因：
   * 那条对话已经删了（素材是独立行的，删对话不会连带删它）。
   */
  const locateLibraryItem = async (item: AiLibraryItemDTO): Promise<boolean> => {
    const conversationId = item.conversationId || ''
    if (!conversationId) return false
    // 会话列表是分页的，素材指向的对话可能只是没被翻到；本地找不到再问一次后端。
    let exists = conversations.some(conversation => conversation.id === conversationId)
    if (!exists) {
      try {
        exists = (await GetEditorAiConversations(SCOPE_ID)).some(conversation => conversation.id === conversationId)
      } catch {
        exists = false
      }
    }
    if (!exists) {
      toast.error(locale === 'zh' ? '这条对话已经删除了，没法定位回去' : 'That conversation was deleted, so there is nothing to jump back to')
      return false
    }
    // 血缘图是另一种视图，定位要落到消息气泡上，先切回来。
    setShowForkMap(false)
    const messageId = item.messageId || ''
    if (conversationId !== activeConversationRef.current) {
      // 切过去之后消息是异步来的，先记下要跳的那条，等 messages 到位由上面的 effect 接手。
      pendingLocateRef.current = messageId ? { messageId, excerpt: item.text || '' } : null
      switchConversation(conversationId)
      return true
    }
    const anchorId = messageAnchorFor(messageId)
    if (anchorId) revealMessage(anchorId, item.text || '')
    return true
  }

  const handleDeleteConversation = async (id: string) => {
    // 正在生成回答的那条不能删（后端还在往里写消息），别的会话不受这轮回复影响。
    if (id === replyingConversationId || conversationListLocked()) return
    composerTransitionRef.current = true
    setDeletingConversationId(id)
    try {
      await DeleteEditorAiConversation(id)
      conversationCacheRef.current.delete(id)
      composerDraftsRef.current.delete(id)
      forgetConversationAgent(id)
      setConversations(prev => prev.filter(c => c.id !== id))
      if (activeConversation === id) {
        activeConversationRef.current = null
        setActiveConversation(null)
        setMessages([])
        setHasMoreMessages(false)
        setLoadingConversation(false)
        setQuotedMessage(null)
      }
      if (renameTarget?.id === id) setRenameTarget(null)
      clearDeleteArm()
      toast.success(t('admin.ai_conversation_deleted'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('common.error'))
    } finally {
      composerTransitionRef.current = false
      setDeletingConversationId(current => current === id ? null : current)
    }
  }

  const handleDeleteClick = (id: string) => {
    if (id === replyingConversationId || conversationListLocked()) return
    // 两次点击：第一次只是武装（图标换勾），同一条再点一次才真删。
    if (deleteConfirmId === id) {
      clearDeleteArm()
      void handleDeleteConversation(id)
      return
    }
    armDeleteConversation(id)
  }

  const startRenamingConversation = (id: string, surface: ConversationRenameTarget['surface']) => {
    const conversation = conversations.find(item => item.id === id)
    if (!conversation) return
    clearDeleteArm()
    setConversationTitleDraft(conversation.title || t('admin.ai_new_chat'))
    setRenameTarget({ id, surface })
  }

  const commitConversationTitle = async (id: string) => {
    if (renameTarget?.id !== id) return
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
      toast.error(error instanceof Error ? error.message : t('admin.ai_rename_failed'))
    }
  }

  const handleGenerateConversationTitle = async (id: string) => {
    if (generatingTitleId) return
    clearDeleteArm()
    setRenameTarget(null)
    setGeneratingTitleId(id)
    try {
      const updated = await generateEditorAiConversationTitle(id, modelOverride ? selectedModel || undefined : undefined)
      setConversations(previous => previous.map(item => item.id === id ? updated : item))
      toast.success(t('admin.ai_generate_title_success'))
    } catch (error) {
      const message = error instanceof Error && error.message === 'AI_CONVERSATION_EMPTY'
        ? t('admin.ai_generate_title_empty')
        : error instanceof Error && error.message !== 'AI_TITLE_EMPTY'
          ? error.message
          : t('admin.ai_generate_title_failed')
      toast.error(message)
    } finally {
      setGeneratingTitleId(current => current === id ? null : current)
    }
  }

  const handleClearConversation = async () => {
    if (!activeConversation || composerBusy || sendInFlightRef.current || composerTransitionRef.current || pendingImageIdsRef.current.size > 0) return
    composerTransitionRef.current = true
    setClearingConversation(true)
    try {
      await ClearEditorAiConversation(activeConversation)
      conversationCacheRef.current.set(activeConversation, {
        messages: [],
        hasMoreMessages: false,
        systemPrompt: systemPromptDraft,
      })
      setMessages([])
      setHasMoreMessages(false)
      setQuotedMessage(null)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('common.error'))
    } finally {
      composerTransitionRef.current = false
      setClearingConversation(false)
    }
  }

  const handleSaveSystemPrompt = async () => {
    if (!activeConversation || savingPrompt) return
    setSavingPrompt(true)
    try {
      const trimmed = systemPromptDraft.trim()
      const updated = await UpdateEditorAiConversation(activeConversation, { systemPrompt: trimmed })
      setConversations(prev => prev.map(c => c.id === activeConversation ? { ...c, systemPrompt: updated.systemPrompt } : c))
      setSystemPromptDraft(updated.systemPrompt || ''); setShowSystemPrompt(false)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('common.error'))
    } finally { setSavingPrompt(false) }
  }

  const removeAttachedImage = useCallback((id: string) => {
    pendingImageIdsRef.current.delete(id)
    setAttachedImages(prev => prev.filter(image => image.id !== id))
  }, [])

  const addImageFiles = useCallback(async (files: File[]) => {
    if (composerBusy || loadingImages || sendInFlightRef.current || composerTransitionRef.current || pendingImageIdsRef.current.size > 0 || activeConversationRef.current !== activeConversation || files.length === 0) return
    const remainingSlots = Math.max(0, MAX_ATTACHED_IMAGES - attachedImages.length)
    const accepted = files
      .filter(file => (
        (IMAGE_EDIT_MIME_TYPES.has(file.type) || (!imageMode && ['image/gif', 'image/avif'].includes(file.type)))
        && file.size > 0 && file.size <= MAX_IMAGE_SIZE
        && (!imageMode || IMAGE_EDIT_MIME_TYPES.has(file.type))
      ))
      .slice(0, remainingSlots)

    if (accepted.length === 0) {
      toast.error(t(imageMode ? 'admin.ai_image_reference_format' : 'admin.ai_upload_failed'))
      return
    }
    if (accepted.length < files.length) {
      toast.info(locale === 'zh'
        ? `部分附件未添加：最多 ${MAX_ATTACHED_IMAGES} 张，每张不超过 ${MAX_IMAGE_SIZE / 1024 / 1024} MB，请检查图片格式。`
        : `Some files were skipped: up to ${MAX_ATTACHED_IMAGES} images, ${MAX_IMAGE_SIZE / 1024 / 1024} MB each. Check the image format.`)
    }

    const pending = accepted.map(file => ({
      id: `attachment-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      file,
    }))
    pending.forEach(({ id }) => pendingImageIdsRef.current.add(id))
    setAttachedImages(prev => [
      ...prev,
      ...pending.map(({ id }) => ({ id, url: '', status: 'loading' as const })),
    ])

    await Promise.all(pending.map(async ({ id, file }) => {
      try {
        const dataUrl = await readImageAsDataUrl(file)
        if (!pendingImageIdsRef.current.has(id)) return
        const preview = new Image()
        preview.src = dataUrl
        await preview.decode()
        if (!pendingImageIdsRef.current.has(id)) return
        pendingImageIdsRef.current.delete(id)
        setAttachedImages(prev => prev.map(image =>
          image.id === id
            ? { ...image, url: dataUrl, status: 'ready' as const }
            : image,
        ))
      } catch (error) {
        if (!pendingImageIdsRef.current.has(id)) return
        removeAttachedImage(id)
        toast.error(error instanceof Error ? error.message : t('admin.ai_upload_failed'))
      }
    }))
  }, [activeConversation, attachedImages.length, composerBusy, imageMode, loadingImages, locale, removeAttachedImage, t])

  /**
   * 把一张本地照片读成 data URL 挂进附件区 —— 「用这张继续」的唯一落点。
   * 资源库网格的瓦片与右栏暂存区的瓦片都走这里，只是去重 key 的来源不同
   * （前者用 libraryId + 照片 id，后者只有落库时存下的地址）。
   */
  const attachLibraryPhoto = useCallback(async (url: string, key: string) => {
    if (composerBusy || loadingImages || sendInFlightRef.current || composerTransitionRef.current || activeConversationRef.current !== activeConversation) return
    if (attachedImages.some(image => image.id === key)) {
      toast.info(locale === 'zh' ? '这张已经在附件里了' : 'That photo is already attached')
      return
    }
    if (attachedImages.length >= MAX_ATTACHED_IMAGES) {
      toast.info(locale === 'zh' ? `附件最多 ${MAX_ATTACHED_IMAGES} 张，先移掉一张再加` : `Up to ${MAX_ATTACHED_IMAGES} attachments — remove one first`)
      return
    }
    if (!url) {
      toast.error(locale === 'zh' ? '这张照片没有可读取的地址' : 'This photo has no readable address')
      return
    }
    pendingImageIdsRef.current.add(key)
    setAttachedImages(prev => [...prev, { id: key, url: '', status: 'loading' as const }])
    try {
      const dataUrl = await fetchImageAsDataUrl(url)
      if (!pendingImageIdsRef.current.has(key)) return
      pendingImageIdsRef.current.delete(key)
      setAttachedImages(prev => prev.map(image => (
        image.id === key ? { ...image, url: dataUrl, status: 'ready' as const } : image
      )))
      toast.success(locale === 'zh' ? '已加进附件，接着说下一步要做什么' : 'Attached — tell me what to do with it')
    } catch (error) {
      pendingImageIdsRef.current.delete(key)
      setAttachedImages(prev => prev.filter(image => image.id !== key))
      toast.error(error instanceof Error ? error.message : t('admin.ai_upload_failed'))
    }
  }, [activeConversation, attachedImages, composerBusy, loadingImages, locale, t])

  /**
   * 资源库网格里的「用这张继续」：把用户挑中的那张读成 data URL 挂进附件区，
   * 接下来他说「做成黑白」「当文章头图」「照这个风格再拍一组」都直接续着发。
   *
   * 走附件而不是直接发一轮：照片一旦进附件，用户既能看到它、也能改主意删掉；而直接发
   * 出去会替他决定「这张图要干什么」。读取仍按 `image-data.ts` 的既定规矩（本地素材
   * 只在渲染层的资源链上，AI 端口读不到）。
   */
  const handleUseLibraryItem = useCallback(async (item: LibrarySearchItem) => {
    await attachLibraryPhoto(item.preview || item.thumb, `library-${item.libraryId}-${item.id}`)
  }, [attachLibraryPhoto])

  /**
   * 右栏暂存区的「用这张继续」：那里的一条素材已经落库，手头只有落库时存下的地址，
   * 去重 key 就用这个地址本身。
   */
  const handleUseStagedImage = useCallback(async (url: string) => {
    await attachLibraryPhoto(url, `staged-${url}`)
  }, [attachLibraryPhoto])

  /**
   * 「加入暂存区」：把网格里勾出来的那几张收进右栏（暂存区面板里的「图片」段）。
   *
   * 落库而不是放内存：暂存区是「手头要用的那一撮」，关掉应用再打开还得在，否则用户
   * 挑过的照片等于白挑。写的是 `AiLibraryItem`（kind=image、source=manual、workspace=library）——
   * 与对话自动收的生成图同一张表，右栏的「来源」靠 source 区分，不再需要另一份清单；
   * 分区写「资源库」：照片是从资源库里挑出来的，右栏切到「资源库」也该看得见。
   *
   * 存的是库给的地址（`/__local-library/preview/<id>?library=<库>&v=<内容版本>`）：
   * 相对路径、带内容版本，重启后仍然有效；不能存带端口的绝对地址（端口每次都不一样）。
   * 去重靠 `(messageId, url)` 上的部分唯一索引，所以同一张重复加入只当「已存在」。
   */
  const handleStageLibraryItems = useCallback(async (items: LibrarySearchItem[]) => {
    if (items.length === 0) return
    let existing: Set<string>
    try {
      const rows = await GetEditorAiLibraryItems(SCOPE_ID, '', 'image', 0, 200)
      existing = new Set(rows.filter(row => row.source === 'manual' && row.url).map(row => row.url as string))
    } catch {
      existing = new Set()
    }
    let added = 0
    let duplicated = 0
    for (const item of items) {
      const url = item.preview || item.thumb
      if (!url || existing.has(url)) {
        duplicated += 1
        continue
      }
      try {
        await AddEditorAiLibraryItem(SCOPE_ID, {
          workspace: 'library',
          conversationId: activeConversation ?? '',
          kind: 'image',
          title: item.title || item.fileName,
          url,
        })
        existing.add(url)
        added += 1
      } catch (error) {
        // 只取到最近 200 条时有漏判：同一张图写的行已经存在，插入会被
        // (messageId, url) 的部分唯一索引挡回来 —— 这仍然算「已经在暂存区里」。
        const message = error instanceof Error ? error.message : ''
        if (/unique|constraint/i.test(message)) {
          duplicated += 1
          continue
        }
        toast.error(message || t('common.error'))
      }
    }
    if (added > 0) {
      setLibraryVersion(previous => previous + 1)
      toast.success(locale === 'zh' ? `已加入暂存区：${added} 张` : `Added ${added} to staging`)
    } else if (duplicated > 0) {
      toast.info(locale === 'zh' ? '这些已经在暂存区里了' : 'Already in staging')
    }
  }, [activeConversation, locale, t])

  const handlePaste = (event: React.ClipboardEvent<HTMLElement>) => {
    const files = Array.from(event.clipboardData.items)
      .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
      .map(item => item.getAsFile())
      .filter((file): file is File => Boolean(file))
    if (files.length === 0) return
    event.preventDefault()
    void addImageFiles(files)
  }

  const activeConvoData = conversations.find(c => c.id === activeConversation)
  const hasCustomPrompt = Boolean(activeConvoData?.systemPrompt)
  const chatModels = models?.models.filter(supportsChat) ?? []
  const imageModels = models?.models.filter(supportsImageGeneration) ?? []
  // 浮层里的模型清单统一取系统设置里的模型源：内部 Agent 与外部 CLI Agent 共用一份，同一个
  // 模型不会再以两套标注各出现一次。兜底：桌面一个聊天模型都没配时才退回该 CLI 自己的清单，
  // 免得下拉框整片空白。
  const composerModels = imageMode
    ? imageModels
    : chatModels.length > 0 ? chatModels : (selectedAgentIsCli ? externalModelOptions : chatModels)
  // 侧栏底部显示的模型名与模型按钮同源，不再露出内部的占位符 "external"。

  const handleSend = async (overrides?: SendOverrides & { preserveDraft?: boolean }) => {
    const sendableImages = overrides?.images
      ? overrides.images.map(url => ({ id: url, url, status: 'ready' as const }))
      : attachedImages.filter(image => image.status === 'ready' && image.url)
    // Retries may contain different attachments from the current composer draft.
    const sendChatRoute = getChatRoute(sendableImages.length > 0)
    const rawUserInput = (overrides?.input ?? input).trim()
    if (sendInFlightRef.current || composerBusy || composerTransitionRef.current || pendingImageIdsRef.current.size > 0 || activeConversationRef.current !== activeConversation || loadingImages || (
      !rawUserInput
      && sendableImages.length === 0
    )) return

    if (selectedAgentIsCli && imageMode) {
      const agentName = selectedAgent?.name?.trim() || (locale === 'zh' ? '外部 CLI Agent' : 'The external CLI agent')
      toast.error(locale === 'zh' ? `${agentName} 不支持生图，请切回聊天模式` : `${agentName} cannot generate images; switch back to chat`)
      return
    }
    if (imageMode && !effectiveImageModel) {
      toast.error(t('admin.ai_image_model_required'))
      return
    }
    if (!imageMode && !sendChatRoute.valid) {
      toast.error(locale === 'zh' ? '请配置路由所需的聊天 / 视觉模型' : 'Configure the chat / vision models required by this route')
      return
    }
    if (imageMode && sendableImages.some(image => hasUnsupportedImageReference(image.url))) {
      toast.error(t('admin.ai_image_reference_format'))
      return
    }

    const abortController = new AbortController()
    abortRef.current = abortController
    const finishPreflight = () => {
      abortRef.current = null
      sendInFlightRef.current = false
      setSending(false)
      setReplyingConversationId(null)
    }
    sendInFlightRef.current = true
    setSending(true)

    let conversationId = activeConversation
    const userInput = rawUserInput
    let mentionSnapshot = agentExtensionSnapshot
    if (!mentionSnapshot && /(^|\s)(\/[A-Za-z0-9_:-]+|@mcp:[^\s]+)/u.test(rawUserInput)) {
      try {
        mentionSnapshot = await loadAgentExtensionSnapshot()
      } catch (error) {
        toast.error(error instanceof Error ? error.message : '无法读取 Agent 扩展')
        finishPreflight()
        return
      }
    }
    if (abortController.signal.aborted) { finishPreflight(); return }
    const mentionSelection = mentionSnapshot
      ? resolveAgentMentionSelection(rawUserInput, mentionSnapshot, [])
      : { selectedSkillIds: [], selectedMcpServerIds: [], hasExplicitMcpMention: false }
    const selectedMentionPrefix = ''
    // 输入区里点名的文章 = 这一轮的「指定素材」：正文拼进提示词，气泡里仍只有用户自己写的
    // 那句话（完整提示词随 metadata.modelPrompt 存档，下一轮模型照样看得到正文）。生图不要正文。
    const articleContext = imageMode ? '' : await resolveArticleMentionContext(rawUserInput)
    if (abortController.signal.aborted) { finishPreflight(); return }

    if (conversationId && pendingConversationIdsRef.current.has(conversationId)) {
      try {
        // 对话不再归属任何工作区：只落一条干净的记录，老的 workspace 字段留空。
        const convo = await CreateEditorAiConversation({ scopeId: SCOPE_ID, title: userInput.slice(0, 50) })
        // The temporary conversation was never in the list; persist it now by prepending.
        setConversations(prev => [convo, ...prev])
        composerDraftsRef.current.delete(conversationId)
        pendingConversationIdsRef.current.delete(conversationId)
        skipConversationLoadRef.current = convo.id
        activeConversationRef.current = convo.id
        setActiveConversation(convo.id)
        conversationId = convo.id
      } catch (error) {
        toast.error(error instanceof Error ? error.message : t('common.error'))
        finishPreflight()
        return
      }
    }
    if (!conversationId) {
      try {
        const convo = await CreateEditorAiConversation({ scopeId: SCOPE_ID, title: userInput.slice(0, 50) })
        setConversations(prev => [convo, ...prev])
        skipConversationLoadRef.current = convo.id
        activeConversationRef.current = convo.id
        setActiveConversation(convo.id)
        setLoadingConversation(false)
        conversationId = convo.id
      } catch (error) {
        toast.error(error instanceof Error ? error.message : t('common.error'))
        finishPreflight()
        return
      }
    }
    // Stopping during conversation creation keeps the draft instead of sending it later.
    if (abortController.signal.aborted) { finishPreflight(); return }

    // 一个对话只用一位 Agent：第一条消息发出即绑定，此后底栏 chip 只读展示。
    // 已有绑定就以绑定为准（chip 已锁定，这里只是兜底），没绑定则把当前选择钉住。
    // 注意 Go 侧的 agentKind 只记录「哪种 Agent 跑的」，不能反推具体配置项 id，
    // 所以这里的锁定仍以本地偏好为准。
    const boundAgentId = conversationAgents[conversationId]
    const sendAgentId = boundAgentId || selectedAgentId || undefined
    if (sendAgentId && sendAgentId !== boundAgentId) pinConversationAgent(conversationId, sendAgentId)
    // 专家不锁定、也不 pin：每轮都用「此刻选中的那位」，换专家立刻对下一条生效。
    const sendExpertId = selectedExpertId || undefined

    const currentConversation = conversations.find(conversation => conversation.id === conversationId)
    const conversationTitle = currentConversation && (
      !currentConversation.title || currentConversation.title === t('admin.ai_new_chat')
    ) ? deriveConversationTitle(rawUserInput || userInput) : undefined
    if (conversationTitle) {
      setConversations(previous => previous.map(conversation =>
        conversation.id === conversationId
          ? { ...conversation, title: conversationTitle, updatedAt: new Date().toISOString() }
          : conversation,
      ))
      void UpdateEditorAiConversation(conversationId, { title: conversationTitle }).catch(error => {
        console.warn('[AI] Failed to update conversation title:', error)
      })
    }

    // 带下去给 Agent 那一轮的统一场景：Agent 不再被钉在某一块素材上，资源库 / 文章区 /
    // 影集三块区域都算本轮范围（后端把可用目录写进任务提示，见 services/agent）。
    const conversationWorkspaceOptions: { workspace: AgentWorkspaceScope } = { workspace: 'all' }

    const quoted = overrides?.preserveDraft ? null : quotedMessage
    const images = sendableImages.map(image => image.url)
    // 官方技能的提示词只活在请求里：界面上它是一枚标签，发出去时才拼到最前面，
    // 输入框里留的始终是用户自己的话。重发历史消息时技能不在正文里，靠 overrides.skillId 找回来。
    const skillId = overrides?.input ? overrides.skillId : selectedOfficialSkillId
    const activeSkill = !imageMode || !skillId
      ? undefined
      : officialSkills.find(skill => skill.id === skillId)
    const skillInstructions = activeSkill?.instructions.trim() ?? ''
    const promptWithMentions = selectedMentionPrefix ? `${selectedMentionPrefix} ${userInput}` : userInput
    const promptBody = skillInstructions ? `${skillInstructions}\n\n${promptWithMentions}` : promptWithMentions
    const quotedBlock = quoted ? `> ${quoted.content.split('\n').join('\n> ')}\n\n` : ''
    const prompt = `${quotedBlock}${articleContext}${promptBody}`
    // 气泡里只写用户自己打的字（加引用），技能原文留在请求里，不进消息正文。
    const displayPrompt = `${quotedBlock}${promptWithMentions}`
    const skillChip = activeSkill ? { id: activeSkill.id, name: activeSkill.name } : undefined
    const now = new Date().toISOString()
    const userMessageId = createLocalMessageId('user')
    const assistantMessageId = createLocalMessageId('assistant')
    const optimisticChatModel = sendChatRoute.outputModel
    const optimisticModelRoute: Record<string, string> = imageMode
      ? { mode: 'image', outputModel: effectiveImageModel }
      : { mode: sendChatRoute.mode, outputModel: optimisticChatModel }
    const optimisticUserMessage: EditorAiMessageDto = {
      id: userMessageId,
      conversationId,
      role: 'user',
      content: displayPrompt,
      status: 'completed',
      createdAt: now,
      metadata: {
        ...(images.length > 0 ? { images } : {}),
        ...(skillChip ? { skill: skillChip } : {}),
      },
    }
    const optimisticAssistantMessage: EditorAiMessageDto = {
      id: assistantMessageId,
      conversationId,
      role: 'assistant',
      content: '',
      status: 'streaming',
      model: imageMode ? effectiveImageModel : optimisticChatModel || undefined,
      createdAt: now,
      metadata: {
        type: 'assistant_trace',
        blocks: [],
        modelRoute: optimisticModelRoute,
      },
    }

    // 发送失败时用于恢复的整份草稿快照。「再次发送」（preserveDraft）不清草稿，失败时
    // 草稿仍在输入区里，不需要第二份可恢复副本。
    const failedDraftSnapshot = overrides?.preserveDraft ? null : {
      input: userInput,
      quotedMessage,
      attachedImages,
      skillId: selectedOfficialSkillId,
    }
    if (!overrides?.preserveDraft) {
      setInput('')
      setQuotedMessage(null)
      setAttachedImages([])
      // 技能是这一条消息的修饰，跟着草稿一起清掉，免得下一条在不知不觉里复用。
      setSelectedOfficialSkillId('')
    }
    setSending(true)
    // 从这一刻起这一条会话「正在回复」：列表里只锁它自己的操作，别的照常。
    setReplyingConversationId(conversationId)
    isNearBottomRef.current = true
    setMessages(previous => {
      const next = [...previous, optimisticUserMessage, optimisticAssistantMessage]
      conversationCacheRef.current.set(conversationId, {
        messages: next,
        hasMoreMessages,
        systemPrompt: systemPromptDraft,
      })
      return next
    })
    setLiveTrace([])
    liveTraceRef.current = []
    setLiveTraceMessageId(assistantMessageId)
    const generationStartedAt = performance.now()

    let accumulated = ''
    let generationUsage: EditorAiUsage | undefined

    const updateAssistantMessage = (
      updater: (message: EditorAiMessageDto) => EditorAiMessageDto,
    ) => {
      const updateMessages = (items: EditorAiMessageDto[]) => items.map(message =>
        message.id === assistantMessageId ? updater(message) : message,
      )
      const cached = conversationCacheRef.current.get(conversationId)
      if (cached) {
        conversationCacheRef.current.set(conversationId, {
          ...cached,
          messages: updateMessages(cached.messages),
        })
      }
      if (activeConversationRef.current === conversationId) {
        setMessages(updateMessages)
      }
    }

    const updateAssistant = (content: string, status: EditorAiMessageStatus, error?: string) => {
      updateAssistantMessage(message =>
        message.id === assistantMessageId
          ? { ...message, content, status, error }
          : message,
      )
    }

    const commitTraceToAssistant = (blocks: EditorAiTraceBlock[]) => {
      const traceMetadata = editorAiMessageMetadataSchema.safeParse({
        type: 'assistant_trace',
        blocks,
        modelRoute: optimisticModelRoute,
        durationMs: Math.max(0, Math.round(performance.now() - generationStartedAt)),
        ...(generationUsage ? { usage: generationUsage } : {}),
        ...(reasoningEffort !== 'default' ? { reasoningEffort } : {}),
      })
      if (!traceMetadata.success) return
      updateAssistantMessage(message => ({ ...message, metadata: traceMetadata.data }))
    }

    try {
      if (imageMode) {
        // 生图模式先让 MO Agent 过一遍：提示词或所选 Skill 里有没有只有用户才知道的信息
        // （要印在画面上的文字、品牌名、比例用途），缺就一句话问清，齐了再调 generate_image。
        // 真正的生成仍由 Go 侧的 /ai/generate 完成，图片落成一条独立的助手消息 —— 所以
        // 生成过程和对话流是解耦的：用户点停止、或者流断了，图照样会出来。
        const existingIds = new Set(messages.map(message => message.id))
        // Agent 这一轮是否已经把用户消息落库。兜底直连时据此决定还要不要自己写一条，
        // 否则对话里会出现两条一模一样的提问。
        let agentPersistedUserMessage = false

        // 老路：直连生图。留着当兜底 —— 模型不支持工具调用时这轮不会有图，
        // 与其静默降级成一段「我做不到」的文字，不如照旧把图生出来。
        const runLegacyImageGeneration = async () => {
          const port = await ensureAiPort()
          if (!port) throw new Error('AI 服务未启动')

          const imagePrompt = await prepareDesktopImagePrompt({
            prompt,
            // Image prompt preparation follows Agent role defaults, not the chat override.
            conversationId,
            agentId: sendAgentId,
            expertId: sendExpertId,
            images,
            selectedAgentSkillIds: mentionSelection.selectedSkillIds,
            signal: abortController.signal,
            onEvent: (event) => {
              liveTraceRef.current = reduceEditorAiTrace(liveTraceRef.current, event)
              setLiveTrace(liveTraceRef.current)
            },
          })

          const response = await fetch(`http://127.0.0.1:${port}/ai/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              conversationId,
              action: 'custom',
              prompt: imagePrompt,
              userPrompt: prompt,
              generateImage: true,
              // Agent 那轮已经写过用户消息了，这里再写一条就会出现两条一样的提问。
              skipUserMessage: agentPersistedUserMessage,
              imageModel: effectiveImageModel,
              agentId: sendAgentId,
              expertId: sendExpertId,
              imageSize: selectedImageSize,
              title: conversationTitle,
              images: images.length > 0 ? images : undefined,
            }),
            signal: abortController.signal,
          })
          if (!response.ok) throw new Error(await response.text().catch(() => 'Unknown error'))
          if (!response.body) throw new Error('AI response stream is unavailable')

          const reader = response.body.getReader()
          const decoder = new TextDecoder()
          let sseBuffer = ''
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            sseBuffer += decoder.decode(value, { stream: true })
            const parts = sseBuffer.split('\n\n')
            sseBuffer = parts.pop() || ''
            for (const part of parts) {
              let eventName = 'message'
              let data = ''
              for (const line of part.split('\n')) {
                if (line.startsWith('event:')) eventName = line.slice(6).trim()
                else if (line.startsWith('data:')) data = line.slice(5).trim()
              }
              if (eventName === 'chunk' && data) {
                try { accumulated += JSON.parse(data) } catch { accumulated += data }
                updateAssistant(accumulated, 'streaming')
              } else if (eventName === 'status' && data) {
                try { accumulated = JSON.parse(data) } catch { accumulated = data }
                updateAssistant(accumulated, 'streaming')
              } else if (eventName === 'error' && data) {
                let message = data
                try { message = JSON.parse(data) } catch { /* ignore */ }
                throw new Error(message)
              }
            }
          }
          commitTraceToAssistant(liveTraceRef.current)

          const convo = await GetEditorAiConversationMessagesPage(conversationId, '', '', MESSAGE_PAGE_SIZE)
          if (activeConversationRef.current === conversationId) {
            const persistedMessages = (convo.messages || []).map(mapEditorAiMessageDto)
            setHasMoreMessages(convo.hasMoreMessages)
            const persistedUserMessage = persistedMessages.at(-2)
            const persistedAssistantMessage = persistedMessages.at(-1)
            const persistedAssistantWithDuration = persistedAssistantMessage?.role === 'assistant'
              ? { ...persistedAssistantMessage, metadata: withGenerationDuration(persistedAssistantMessage.metadata, Math.max(0, Math.round(performance.now() - generationStartedAt))) }
              : persistedAssistantMessage
            setPersistedMessageIds(previous => ({
              ...previous,
              ...(persistedUserMessage?.role === 'user' ? { [userMessageId]: persistedUserMessage.id } : {}),
              ...(persistedAssistantWithDuration?.role === 'assistant' ? { [assistantMessageId]: persistedAssistantWithDuration.id } : {}),
            }))
            setMessages(previous => previous.map(message => {
              if (message.id === userMessageId && persistedUserMessage?.role === 'user') {
                return { ...message, ...persistedUserMessage, id: userMessageId }
              }
              if (message.id === assistantMessageId && persistedAssistantWithDuration?.role === 'assistant') {
                return { ...message, ...persistedAssistantWithDuration, id: assistantMessageId }
              }
              return message
            }))
          }
          setConversations(prev => prev.map(c => c.id === conversationId
            ? { ...c, title: convo.title, updatedAt: convo.updatedAt }
            : c))
        }

        await streamDesktopAgentGenerate({
          conversationId,
          action: 'custom',
          prompt,
          // 气泡里显示用户自己打的字，技能原文只随请求送模（见 editor-ai-local 的 modelPrompt）。
          ...(displayPrompt !== prompt ? { userPrompt: displayPrompt } : {}),
          ...(skillChip ? { skillChip } : {}),
          // 生图模式不传 model：输入框上方选的是图像模型，聊天模型由路由自己挑。
          agentId: sendAgentId,
          expertId: sendExpertId,
          reasoningEffort: reasoningEffort === 'default' ? undefined : reasoningEffort,
          title: conversationTitle,
          images: images.length > 0 ? images : undefined,
          generateImage: true,
          imageModel: effectiveImageModel,
          imageSize: selectedImageSize,
          useAgentExtensions: true,
          useAgentMcpTools: true,
          ...(mentionSelection.selectedSkillIds.length > 0
            ? { selectedAgentSkillIds: mentionSelection.selectedSkillIds }
            : {}),
          ...(mentionSelection.hasExplicitMcpMention
            ? { enabledAgentMcpServerIds: mentionSelection.selectedMcpServerIds }
            : {}),
        }, {
          onContent: content => {
            accumulated = content
            updateAssistant(accumulated, 'streaming')
          },
          onChunk: (chunk) => {
            accumulated += chunk
            updateAssistant(accumulated, 'streaming')
          },
          onEvent: (event: EditorAiStreamEvent) => {
            liveTraceRef.current = reduceEditorAiTrace(liveTraceRef.current, event)
            setLiveTrace(liveTraceRef.current)
          },
          onUsage: (usage) => {
            generationUsage = usage
          },
          onPersisted: (messageIds) => {
            if (messageIds.userMessageId) agentPersistedUserMessage = true
            setPersistedMessageIds(previous => ({
              ...previous,
              [userMessageId]: messageIds.userMessageId,
              [assistantMessageId]: messageIds.assistantMessageId,
            }))
          },
          signal: abortController.signal,
        }, conversationWorkspaceOptions)
        updateAssistant(accumulated, 'completed')
        commitTraceToAssistant(liveTraceRef.current)

        // 重拉一次：generate_image 生成的那张图是独立的一条消息，得从服务端拿回来
        // 才会出现在对话里；同时也用它判断这轮到底有没有出图。
        const convo = await GetEditorAiConversationMessagesPage(conversationId, '', '', MESSAGE_PAGE_SIZE)
        const persistedMessages = (convo.messages || []).map(mapEditorAiMessageDto)
        const generatedImage = persistedMessages.some(message =>
          !existingIds.has(message.id)
          && message.role === 'assistant'
          && (message.metadata as { type?: string } | undefined)?.type === 'image')

        if (!generatedImage && !accumulated.trim()) {
          // 只有「这轮一句话都没说、也没出图」才算模型调不动工具，退回直连生图。
          // 模型反问你一个槽位（PLACE / DATE / CAPTION）时不能走这条路 ——
          // 那正是它该干的事，硬补一张图等于把提问作废，还会拿原始 skill 全文当提示词。
          await runLegacyImageGeneration()
        } else if (activeConversationRef.current === conversationId) {
          setHasMoreMessages(convo.hasMoreMessages)
          // 不整页替换：这一页只是最近 N 条，换掉会把更早的消息从列表里抹掉。
          // 只做两件事 —— 把这两条乐观消息换成服务端真值，再把工具新落的图片消息补到尾部。
          const persistedUserMessage = [...persistedMessages].reverse().find(message => message.role === 'user')
          const persistedAssistantMessage = [...persistedMessages].reverse().find(message =>
            message.role === 'assistant'
            && (message.metadata as { type?: string } | undefined)?.type !== 'image')
          const persistedAssistantWithDuration = persistedAssistantMessage
            ? { ...persistedAssistantMessage, metadata: withGenerationDuration(persistedAssistantMessage.metadata, Math.max(0, Math.round(performance.now() - generationStartedAt))) }
            : undefined
          setPersistedMessageIds(previous => ({
            ...previous,
            ...(persistedUserMessage ? { [userMessageId]: persistedUserMessage.id } : {}),
            ...(persistedAssistantWithDuration ? { [assistantMessageId]: persistedAssistantWithDuration.id } : {}),
          }))
          const newImages = persistedMessages.filter(message =>
            !existingIds.has(message.id)
            && (message.metadata as { type?: string } | undefined)?.type === 'image')
          setMessages(previous => {
            const knownIds = new Set(previous.map(message => message.id))
            const updated = previous.map(message => {
              if (message.id === userMessageId && persistedUserMessage) {
                return { ...message, ...persistedUserMessage, id: userMessageId }
              }
              if (message.id === assistantMessageId && persistedAssistantWithDuration) {
                return { ...message, ...persistedAssistantWithDuration, id: assistantMessageId }
              }
              return message
            })
            const additions = newImages.filter(image => !knownIds.has(image.id))
            return additions.length > 0 ? [...updated, ...additions] : updated
          })
          setConversations(prev => prev.map(c => c.id === conversationId
            ? { ...c, title: convo.title, updatedAt: convo.updatedAt }
            : c))
        }
      } else {
        await streamDesktopAgentGenerate({
          conversationId,
          action: 'custom',
          prompt,
          model: modelOverride ? selectedModel : undefined,
          agentId: sendAgentId,
          expertId: sendExpertId,
          reasoningEffort: reasoningEffort === 'default' ? undefined : reasoningEffort,
          title: conversationTitle,
          images: images.length > 0 ? images : undefined,
          useAgentExtensions: true,
          useAgentMcpTools: true,
          ...(mentionSelection.selectedSkillIds.length > 0
            ? { selectedAgentSkillIds: mentionSelection.selectedSkillIds }
            : {}),
          ...(mentionSelection.hasExplicitMcpMention
            ? { enabledAgentMcpServerIds: mentionSelection.selectedMcpServerIds }
            : {}),
        }, {
          onContent: content => {
            accumulated = content
            liveTraceRef.current = liveTraceRef.current.filter(block => block.type !== 'text' || block.id === 'agent-final')
            setLiveTrace(liveTraceRef.current)
            updateAssistant(accumulated, 'streaming')
          },
          onChunk: (chunk) => {
            accumulated += chunk
            updateAssistant(accumulated, 'streaming')
          },
          onEvent: (event: EditorAiStreamEvent) => {
            liveTraceRef.current = reduceEditorAiTrace(liveTraceRef.current, event)
            setLiveTrace(liveTraceRef.current)
          },
          onUsage: (usage) => {
            generationUsage = usage
          },
          onAgentWorkspace: (workspace) => {
            setAgentWorkspaces(previous => ({ ...previous, [assistantMessageId]: workspace }))
          },
          onPersisted: (messageIds) => {
            setPersistedMessageIds(previous => ({
              ...previous,
              [userMessageId]: messageIds.userMessageId,
              [assistantMessageId]: messageIds.assistantMessageId,
            }))
          },
          signal: abortController.signal,
        }, conversationWorkspaceOptions)
        updateAssistant(accumulated, 'completed')
        commitTraceToAssistant(liveTraceRef.current)
        setConversations(prev => prev.map(c => c.id === conversationId
          ? { ...c, updatedAt: new Date().toISOString() }
          : c))
      }
    } catch (error) {
      const aborted = abortController.signal.aborted || error instanceof Error && error.name === 'AbortError'
      const errorMessage = aborted ? t('admin.ai_generation_stopped') : error instanceof Error ? error.message : t('common.error')
      updateAssistant(accumulated, aborted ? 'stopped' : 'failed', errorMessage)
      commitTraceToAssistant(liveTraceRef.current)
      // 失败的草稿交给恢复钩子：当前草稿为空就自动放回去，已被用户改写则挂到
      // toast 的「恢复草稿」动作上（覆盖前有 AlertDialog 确认）。主动停止不算失败。
      if (!aborted) {
        if (failedDraftSnapshot) failComposerDraft(conversationId, failedDraftSnapshot, errorMessage)
        else toast.error(errorMessage)
      }
    } finally {
      abortRef.current = null
      sendInFlightRef.current = false
      setSending(false)
      setReplyingConversationId(null)
      setLibraryVersion(version => version + 1)
    }
  }

  // Two commits: first receive a recoverable draft atomically, then send with fresh state.
  // Cleanup is synchronous on this route, never in an async send continuation.
  useEffect(() => {
    if (location.pathname !== '/ai-assistant' || loading || loadingConversation || sending || sendInFlightRef.current || loadingImages) return
    const hasHandoff = HANDOFF_PARAMS.some(key => searchParams.has(key))
    if (!hasHandoff) {
      consumedHandoffRef.current = ''
      return
    }
    if (consumedHandoffRef.current === handoffSignature) return
    if (preparedHandoff !== handoffSignature) {
      cacheActiveConversation()
      ++conversationLoadIdRef.current
      if (searchParams.get('newConversation') === '1' || searchParams.get('send') === '1') {
        activeConversationRef.current = null
        setActiveConversation(null)
        setMessages([])
        setHasMoreMessages(false)
        setSystemPromptDraft('')
        setShowSystemPrompt(false)
        setLoadingConversation(false)
      }
      setQuotedMessage(null)
      setInput(searchParams.get('q') ?? '')
      // 交接图片分流：公网地址模型侧自己取得到，原样挂 ready；回环/同源地址（本地资源库、
      // 文章资产）只有本应用能访问，远端模型 fetch 不到——2026-10-25 反馈「这 9 张图我
      // 这边读不到」即此因。这类必须在渲染层先读成 data URL（image-data.ts 的既定规矩），
      // 读取期间保持 loading，send 的 canSend 门禁会等它们就绪。
      const handoffUrls = readHandoffImages(searchParams)
      const loopbackAssetPattern = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\//i
      const isLocalOnlyAsset = (url: string) => loopbackAssetPattern.test(url) || url.startsWith(`${window.location.origin}/`)
      const localOnly = handoffUrls.filter(isLocalOnlyAsset)
      setAttachedImages([
        ...handoffUrls.filter(url => !isLocalOnlyAsset(url)).map(url => ({ id: url, url, status: 'ready' as const })),
        ...localOnly.map(url => ({ id: url, url, status: 'loading' as const })),
      ])
      if (localOnly.length > 0) {
        // 存下「本地图片就绪」的 Promise：handoff 的自动发送要等它落定再发，否则
        // handleSend 的 loadingImages 门禁会把这次发送静默吞掉。
        handoffImagesReadyRef.current = (async () => {
          const loaded = await Promise.all(localOnly.map(async url => {
            try {
              return { id: url, url: await fetchImageAsDataUrl(url), status: 'ready' as const }
            } catch {
              return null
            }
          }))
          const ready = loaded.filter((image): image is { id: string; url: string; status: 'ready' } => image !== null)
          setAttachedImages(prev => [
            ...prev.filter(image => !(image.status === 'loading' && localOnly.includes(image.url))),
            ...ready,
          ])
          const failed = localOnly.length - ready.length
          if (failed > 0) {
            toast.warning(locale === 'zh'
              ? `${failed} 张本地图片读取失败，未能附加给 AI`
              : `${failed} local image${failed > 1 ? 's' : ''} could not be read and were not attached`)
          }
        })()
      } else {
        handoffImagesReadyRef.current = null
      }
      setImageMode(searchParams.get('mode') === 'image')
      const requestedAgent = searchParams.get('agent')
      setSelectedAgentId(requestedAgent
        ? (agents.some(agent => agent.id === requestedAgent) ? requestedAgent : defaultAgentIdRef.current)
        : defaultAgentIdRef.current)
      setPreparedHandoff(handoffSignature)
      return
    }
    // Accepted as a draft, even when a send precondition fails. Never auto-retry.
    consumedHandoffRef.current = handoffSignature
    setPreparedHandoff(null)
    const remaining = new URLSearchParams(searchParams)
    HANDOFF_PARAMS.forEach(key => remaining.delete(key))
    setSearchParams(remaining, { replace: true })
    const requestedAgent = searchParams.get('agent')
    if (requestedAgent && !agents.some(agent => agent.id === requestedAgent)) {
      toast.error('Agent 不可用，任务已保留为草稿 / Agent unavailable; task kept as draft')
      return
    }
    if (searchParams.get('send') === '1') {
      // 本地交接图片还在读时先等它（20s 兜底，读图卡死也不让发送永远挂着）；
      // 全部失败也不拦发送——提示已给，模型仍有 photos_context 的事实可用。
      const imagesReady = handoffImagesReadyRef.current
      if (!imagesReady) {
        void handleSend()
      } else {
        void Promise.race([imagesReady, new Promise(resolve => window.setTimeout(resolve, 20_000))])
          .catch(() => {})
          .then(() => {
            handoffImagesReadyRef.current = null
            void handleSend()
          })
      }
    }
  })

  const handleStop = () => { abortRef.current?.abort() }

  const handleRetry = (message: EditorAiMessageDto) => {
    if (composerBusy || loadingImages || sendInFlightRef.current || pendingImageIdsRef.current.size > 0 || message.status === 'streaming') return
    const messageIndex = messages.findIndex(item => item.id === message.id)
    const sourceUser = messageIndex < 0 ? null : [...messages.slice(0, messageIndex)].reverse().find(item => item.role === 'user')
    if (!sourceUser) return
    const images = getMessageImages(sourceUser.metadata).map(image => image.url)
    // 气泡正文只有用户自己的话，技能原文得靠这条消息带的 chip 找回来。
    const sourceSkillId = readMessageSkillId(sourceUser.metadata)
    void handleSend({
      input: sourceUser.content,
      images,
      preserveDraft: true,
      ...(sourceSkillId ? { skillId: sourceSkillId } : {}),
    })
  }

  /**
   * 「编辑并重发」：改掉用户这条消息，把这条之后的尾巴（含它自己那条回答）从库里删掉，
   * 再把改后的句子当成新的一轮发出去。
   *
   * 为什么连它自己一起删、而不是原地改库：发送链路（handleSend）总是「追加一条 user +
   * 一条 assistant」，旧的那条留在原地就会在对话里出现两条几乎一样的提问。截断后从这句
   * 重发，等价于「从这句话重来」，但留在同一条对话里 —— 想留副本请用「从此处分叉」。
   */
  const handleEditUserMessage = async (message: EditorAiMessageDto, content: string) => {
    if (!activeConversation || composerBusy || loadingImages || sendInFlightRef.current || pendingImageIdsRef.current.size > 0) return
    const index = messages.findIndex(item => item.id === message.id)
    if (index < 0) return
    const persistedId = persistedMessageIds[message.id] ?? message.id
    try {
      await DeleteEditorAiMessagesFrom(activeConversation, persistedId)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('common.error'))
      return
    }
    // 先把本地镜像截断：handleSend 的乐观追加接在这之后；缓存一份也作废，
    // 免得切回这条对话时又看到已经删掉的尾巴。
    setMessages(previous => previous.slice(0, index))
    conversationCacheRef.current.delete(activeConversation)
    const sourceSkillId = readMessageSkillId(message.metadata)
    await handleSend({
      input: content,
      images: getMessageImages(message.metadata).map(image => image.url),
      preserveDraft: true,
      ...(sourceSkillId ? { skillId: sourceSkillId } : {}),
    })
  }

  const handleBranch = async (message: EditorAiMessageDto) => {
    if (composerBusy || loadingImages || sendInFlightRef.current || pendingImageIdsRef.current.size > 0 || !activeConversation) return
    setBranchingMessageId(message.id)
    try {
      const sourceConversation = conversations.find(item => item.id === activeConversation)
      const title = `${sourceConversation?.title || t('admin.ai_new_chat')} - ${t('admin.ai_branch')}`.slice(0, 200)
      let branchSourceMessages = messages
      let branchHasMoreMessages = hasMoreMessages
      while (branchHasMoreMessages && branchSourceMessages.length > 0) {
        const firstMessage = branchSourceMessages[0]!
        const page = await GetEditorAiConversationMessagesPage(activeConversation, firstMessage.createdAt, firstMessage.id, MESSAGE_PAGE_SIZE)
        const existingIds = new Set(branchSourceMessages.map(item => item.id))
        const earlierMessages = (page.messages || []).map(mapEditorAiMessageDto).filter(item => !existingIds.has(item.id))
        if (earlierMessages.length === 0) break
        branchSourceMessages = [...earlierMessages, ...branchSourceMessages]
        branchHasMoreMessages = page.hasMoreMessages
      }
      const messageIndex = branchSourceMessages.findIndex(item => item.id === message.id)
      if (messageIndex < 0) return
      // 分支沿用源对话的 Agent：它接着同一串上下文继续，换人就没有意义了。
      const branchAgentId = activeConversation ? conversationAgents[activeConversation] : undefined
      const branch = await CreateEditorAiConversation({
        scopeId: SCOPE_ID,
        title,
        ...(sourceConversation?.systemPrompt ? { systemPrompt: sourceConversation.systemPrompt } : {}),
        // 来源种类是纯记录，直接跟着源对话走，与本地偏好是否还在无关。
        ...(sourceConversation?.agentKind ? { agentKind: sourceConversation.agentKind } : {}),
        // Fork 血缘：记下「从哪条对话的哪条消息分出来」，以及分叉当下的标题快照
        // （源对话日后被删/改名，面包屑仍念得出来）。分支里已复制了完整历史，
        // 这条血缘只用于导航，不参与上下文拼接。
        ...(activeConversation ? { forkedFromConversationId: activeConversation } : {}),
        forkedFromMessageId: persistedMessageIds[message.id] ?? message.id,
        ...(sourceConversation?.title ? { forkedFromTitle: sourceConversation.title } : {}),
      })
      const copiedMessages: EditorAiMessageDto[] = []
      for (const source of branchSourceMessages.slice(0, messageIndex + 1)) {
        if (source.role !== 'user' && source.role !== 'assistant') continue
        const appendInput: EditorAiMessageAppendInput = {
          role: source.role,
          content: source.content,
          status: source.status === 'streaming' ? 'completed' : source.status,
          ...(source.model ? { model: source.model } : {}),
          ...(source.action ? { action: source.action } : {}),
          ...(source.metadata === undefined ? {} : { metadata: source.metadata }),
          ...(source.error ? { error: source.error } : {}),
        }
        copiedMessages.push(await appendLocalEditorAiMessage(branch.id, appendInput))
      }
      setConversations(previous => [branch, ...previous])
      if (branchAgentId) pinConversationAgent(branch.id, branchAgentId)
      conversationCacheRef.current.set(branch.id, { messages: copiedMessages, hasMoreMessages: false, systemPrompt: sourceConversation?.systemPrompt || '' })
      clearDeleteArm()
      setRenameTarget(null)
      activeConversationRef.current = branch.id
      setActiveConversation(branch.id)
      setMessages(copiedMessages)
      setHasMoreMessages(false)
      setLoadingConversation(false)
      toast.success(t('admin.ai_branch_created'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('common.error'))
    } finally {
      setBranchingMessageId(null)
    }
  }

  const handleCopy = async (content: string, id: string) => {
    try { await navigator.clipboard.writeText(content); setCopiedId(id); setTimeout(() => setCopiedId(null), 2000) } catch { /* ignore */ }
  }

  const handleQuote = (msg: EditorAiMessageDto) => { setQuotedMessage({ id: msg.id, role: msg.role, content: msg.content }); composerRef.current?.focus({ preventScroll: true }) }

  const selectAgentMention = useCallback((candidate: AgentMentionCandidate) => {
    if (!agentMentionContext) return
    // 插进输入框的是 candidate.insert（文章是 `@文章:标题`），没有 insert 时就是 token
    // （`/ui-ux-pro-max`、`@mcp:server`）。
    const inserted = candidate.insert ?? candidate.token
    const range = { start: agentMentionContext.start, end: agentMentionContext.end }

    if (candidate.kind === 'article') {
      // 记下这枚 token 指向哪篇文章：标题可能带空格/重名，发送时只按 token 原样匹配。
      if (articleMentionRefsRef.current.size > 40) articleMentionRefsRef.current.clear()
      articleMentionRefsRef.current.set(inserted, { key: candidate.id, title: candidate.label })
    }
    // 输入框重建 DOM 时要靠这份清单把标记重新画出来，所以先记账再插。
    if (!composerMentionTokensRef.current.includes(inserted)) {
      composerMentionTokensRef.current = [...composerMentionTokensRef.current, inserted].slice(-40)
    }

    setAgentMentionContext(null)
    setAgentMentionActiveIndex(0)
    const editable = composerRef.current
    if (!editable) return
    requestAnimationFrame(() => {
      // 把光标前那个 `@`/`/` 直到光标的一段换成标签；字符串仍由输入框自己读出来回传宿主。
      editable.insertMention(inserted, range)
      editable.focus({ preventScroll: true })
    })
  }, [agentMentionContext])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || e.keyCode === 229) return
    if (agentMentionContext) {
      if (e.key === 'Escape') {
        e.preventDefault()
        setAgentMentionContext(null)
        return
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        if (filteredAgentMentionCandidates.length > 0) {
          const direction = e.key === 'ArrowDown' ? 1 : -1
          setAgentMentionActiveIndex(current => (
            (current + direction + filteredAgentMentionCandidates.length) % filteredAgentMentionCandidates.length
          ))
        }
        return
      }
      if (((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') && filteredAgentMentionCandidates.length > 0) {
        e.preventDefault()
        selectAgentMention(filteredAgentMentionCandidates[Math.min(agentMentionActiveIndex, filteredAgentMentionCandidates.length - 1)]!)
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (canSend) void handleSend() }
  }

  const handleInputChange = (next: string, caret: number) => {
    setInput(next)
    const context = findAgentMentionContext(next, caret)
    setAgentMentionContext(context)
    setAgentMentionActiveIndex(0)
    if (!context) return
    const mention = resolveMentionQuery(context)
    if (mention.kinds.includes('article')) scheduleArticleMentionOptions(mention.query)
    // `/` 只挑技能：技能与 MCP 目录要等扩展快照，`@` 不必等（文章候选自己走 ListArticles）。
    if (context.scope === 'skill' || mention.kinds.includes('mcp')) {
      void loadAgentExtensionSnapshot().catch(error => console.warn('[Agent mentions] Failed to load extensions:', error))
    }
  }

  const refreshAgentMentionContext = (next: string, caret: number) => {
    if (composerBusy || loadingImages) return
    const context = findAgentMentionContext(next, caret)
    setAgentMentionContext(context)
    setAgentMentionActiveIndex(0)
    if (!context) return
    const mention = resolveMentionQuery(context)
    if (mention.kinds.includes('article')) scheduleArticleMentionOptions(mention.query)
  }

  // 选中官方技能只在输入区挂一枚标签（技能名），不把整段提示词灌进输入框；
  // 提示词在发送时拼到请求前面，用户自己写的话保持干净。
  const selectOfficialSkill = (id: string) => {
    setSelectedOfficialSkillId(id)
    setAgentMentionContext(null)
  }

  // ── 选中正文后的浮出工具栏 ───────────────────────────────────────────────────
  /** 「提问」：把选中那段挂成输入框上方的引用，光标直接落进输入框，由用户自己写问题。 */
  const askAboutSelection = (text: string) => {
    setQuotedMessage({ id: 'selection', role: 'assistant', content: text })
    composerRef.current?.focus({ preventScroll: true })
  }

  /** 「加入暂存区」：存成一条文本素材，右栏若开着立刻能看到它。 */
  const clipSelectionToLibrary = async (text: string, messageAnchorId: string) => {
    try {
      // 文本素材归「文章」区：它被剪下来就是为了写进文章里（当引文、当论点、当开头），
      // 右栏切到「文章」就该看得见；留在未分组里只能靠「全部」才找得到。
      // messageId 记的是**落库后的**消息 id：刚发出去那一轮还是临时 id，靠 map 换一次，
      // 否则右栏那条「定位到出处」会指向一条查不到的消息。
      await AddEditorAiLibraryItem(SCOPE_ID, {
        workspace: 'article',
        conversationId: activeConversation ?? '',
        messageId: persistedMessageIds[messageAnchorId] ?? messageAnchorId,
        kind: 'text',
        text,
      })
      setLibraryVersion(previous => previous + 1)
      toast.success(t('admin.ai_selection_clipped'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('common.error'))
    }
  }

  /**
   * 两侧栏的展开 / 收起动效。真列走宽度（0 ↔ 248px，对话区跟着让位，内层保持定宽被裁切
   * 而不是一路被挤变形），浮层走整块平移。`initial={false}` 配合 AnimatePresence，
   * 首帧（含页面加载、断点切换）不做入场动画，只有用户点开关时才动。
   */
  const paneTransition = reduceMotion ? { duration: 0 } : { duration: 0.24, ease: EASE_OUT_EXPO }
  const sidebarEnter = reduceMotion
    ? false
    : sidebarIsColumn ? { width: 0, opacity: 0 } : { x: '-100%' }
  const sidebarRest = sidebarIsColumn ? { width: CONVERSATION_PANE_WIDTH, opacity: 1 } : { x: '0%', opacity: 1 }
  const sidebarLeave = sidebarIsColumn ? { width: 0, opacity: 0 } : { x: '-100%' }
  /** 顶栏开关的图标切换（PanelLeft ⇄ PanelLeftClose、PanelRight ⇄ PanelRightClose）时的一下轻旋。 */
  const toggleIconMotion = {
    initial: reduceMotion ? false : { opacity: 0, scale: 0.72, rotate: -35 },
    animate: { opacity: 1, scale: 1, rotate: 0 },
    transition: reduceMotion ? { duration: 0 } : { duration: 0.24, ease: EASE_OUT_EXPO },
  }

  const showWelcome = !loadingConversation && messages.length === 0 && !sending && !imageMode && !showForkMap

  if (loading) return (
    <div className="ai-workspace flex-1 min-h-0 flex overflow-hidden">
      <div className="hidden md:block w-64 border-r p-3 space-y-2 shrink-0" style={{ borderColor: 'var(--border)' }}>
        {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-9 w-full" />)}
      </div>
      <div className="flex-1 p-6 space-y-4">
        {Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-16 w-3/4" />)}
      </div>
    </div>
  )

  return (
    <div className="ai-workspace relative flex-1 min-h-0 flex overflow-hidden">

      {/* ── Conversation Sidebar：宽屏是真列（宽度抽屉），窄屏是浮层（整块滑入） ── */}
      <AnimatePresence initial={false}>
        {showSidebar && !sidebarIsColumn && (
          // 全屏遮罩只是一块点击区域（无文案、无焦点样式），保留原生 button
          <motion.button
            key="conversation-sidebar-scrim"
            type="button"
            className="absolute inset-0 z-30 md:hidden"
            style={{ backgroundColor: 'color-mix(in srgb, var(--foreground) 25%, transparent)' }}
            initial={reduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduceMotion ? 0 : 0.18 }}
            aria-label={locale === 'zh' ? '收起会话列表' : 'Hide conversations'}
            onClick={() => { setShowSidebar(false); sidebarToggleRef.current?.focus() }}
          />
        )}
      </AnimatePresence>

      <AnimatePresence initial={false}>
        {showSidebar && (
          <motion.div
            key="conversation-sidebar"
            ref={sidebarHostRef}
            initial={sidebarEnter}
            animate={sidebarRest}
            exit={sidebarLeave}
            transition={paneTransition}
            className={`ai-workspace-sidebar-host absolute inset-y-0 left-0 z-40 flex max-w-[85%] md:static md:z-auto md:max-w-none shrink-0 [&>aside]:max-md:max-w-full ${sidebarIsColumn ? 'overflow-hidden' : ''}`}
            style={{ backgroundColor: 'var(--background)' }}
          >
            <Button type="button" variant="ghost" size="icon" className="absolute left-full ml-2 top-3 z-10 md:hidden" style={{ backgroundColor: 'var(--background)' }}
              aria-label={locale === 'zh' ? '收起会话列表' : 'Hide conversations'} onClick={() => { setShowSidebar(false); sidebarToggleRef.current?.focus() }}><X size={16} /></Button>
            <ConversationSidebar
              conversations={conversations}
              hasMoreConversations={hasMoreConversations}
              loadingMoreConversations={loadingMoreConversations}
              activeConversation={activeConversation}
              deletingConversationId={deletingConversationId}
              renameTarget={renameTarget}
              conversationTitleDraft={conversationTitleDraft}
              generatingTitleId={generatingTitleId}
              t={t}
              busy={loading}
              replyingConversationId={replyingConversationId}
              armedDeleteId={deleteConfirmId}
              onNew={() => void handleNewConversation()}
              onSwitch={switchConversation}
              onLoadMore={() => void loadMoreConversations()}
              onStartRename={startRenamingConversation}
              onCommitTitle={commitConversationTitle}
              onTitleDraftChange={setConversationTitleDraft}
              onCancelRename={() => setRenameTarget(null)}
              onDeleteClick={handleDeleteClick}
              onGenerateTitle={id => void handleGenerateConversationTitle(id)}
            />
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── Main Chat Area ── */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0" style={{ backgroundColor: 'var(--background)' }}>
        {/* Chat header: compact toolbar */}
        <div className="ai-workspace-header flex items-center gap-2 px-3 sm:px-6 h-14 border-b shrink-0" style={{ borderColor: 'var(--border)' }}>
          <Button
            variant="ghost"
            size="icon"
            ref={sidebarToggleRef}
            aria-expanded={showSidebar}
            onClick={() => setShowSidebar(!showSidebar)}
            className="h-8 w-8 rounded-lg text-muted-foreground hover:bg-accent"
            style={{ color: 'var(--muted-foreground)' }}
            aria-label={showSidebar ? (locale === 'zh' ? '收起会话列表' : 'Hide conversations') : (locale === 'zh' ? '展开会话列表' : 'Show conversations')}
          >
            {/* 图标切换（展开 / 收起）时原地轻旋一下，点下去能立刻看见「它变了」。 */}
            <motion.span
              key={showSidebar ? 'open' : 'closed'}
              {...toggleIconMotion}
              className="inline-flex items-center justify-center"
            >
              {showSidebar ? <PanelLeftClose size={15} className="size-[15px]" /> : <PanelLeft size={15} className="size-[15px]" />}
            </motion.span>
          </Button>

          <div className="flex items-center gap-2 flex-1 min-w-0">
            {activeConversation && renameTarget?.id === activeConversation && renameTarget.surface === 'header' ? (
              <Input
                autoFocus
                value={conversationTitleDraft}
                onChange={event => setConversationTitleDraft(event.target.value)}
                onFocus={event => event.currentTarget.select()}
                onBlur={() => void commitConversationTitle(activeConversation)}
                onKeyDown={event => {
                  if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() }
                  else if (event.key === 'Escape') { event.preventDefault(); setRenameTarget(null) }
                }}
                maxLength={200}
                className="h-7 min-w-0 flex-1 rounded px-2 text-xs font-medium md:text-xs"
                style={{ borderColor: 'var(--border)', color: 'var(--foreground)' }}
                aria-label={t('admin.ai_rename_conversation')}
              />
            ) : (
              <span
                className="min-w-0 truncate text-xs font-medium"
                style={{ color: 'var(--foreground)' }}
                onDoubleClick={() => { if (activeConversation) startRenamingConversation(activeConversation, 'header') }}
                title={activeConversation ? t('admin.ai_rename_conversation') : undefined}
              >
                {activeConvoData?.title || t('admin.ai_assistant')}
              </span>
            )}
            {hasCustomPrompt && <span className="w-1.5 h-1.5 rounded-full bg-primary shrink-0" />}
            {activeConversation && forkSource?.sourceConversationId && (
              forkSource.exists ? (
                <button
                  type="button"
                  onClick={() => {
                    const sourceConversationId = forkSource.sourceConversationId
                    if (!sourceConversationId) return
                    switchConversation(sourceConversationId)
                    // 切完再设定位目标：switchConversation 会先清空它，顺序反了就丢。
                    if (forkSource.messageId && forkSource.messageExists) {
                      pendingForkScrollRef.current = forkSource.messageId
                    }
                  }}
                  className="ml-1 flex min-w-0 shrink items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] transition-colors hover:bg-accent"
                  style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}
                  title={locale === 'zh'
                    ? `回到源对话「${forkSource.title || '未命名对话'}」${forkSource.messageExists ? '并定位到分叉处' : ''}`
                    : `Back to source conversation "${forkSource.title || 'Untitled'}"${forkSource.messageExists ? ' at the fork point' : ''}`}
                >
                  <CornerUpLeft size={11} className="size-[11px] shrink-0" aria-hidden="true" />
                  <span className="max-w-[12rem] truncate">
                    {locale === 'zh' ? `从「${forkSource.title || '未命名对话'}」分支` : `from "${forkSource.title || 'Untitled'}"`}
                  </span>
                </button>
              ) : (
                <span
                  className="ml-1 flex min-w-0 shrink items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] opacity-70"
                  style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}
                  title={locale === 'zh' ? '源对话已删除，血缘仅作记录' : 'Source conversation was deleted; lineage kept for reference'}
                >
                  <CornerUpLeft size={11} className="size-[11px] shrink-0" aria-hidden="true" />
                  <span className="max-w-[12rem] truncate">
                    {locale === 'zh' ? `源自「${forkSource.title || '未命名对话'}」（已删除）` : `from "${forkSource.title || 'Untitled'}" (deleted)`}
                  </span>
                </span>
              )
            )}
          </div>


          <div className="flex items-center gap-1">
            {activeConversation && (
              <Button
                variant="ghost"
                size="icon"
                aria-expanded={showForkMap}
                onClick={() => setShowForkMap(value => !value)}
                className="h-8 w-8 rounded-lg text-muted-foreground hover:bg-accent"
                style={{ color: showForkMap ? 'var(--primary)' : 'var(--muted-foreground)' }}
                title={locale === 'zh' ? '血缘图' : 'Fork map'}
                aria-label={locale === 'zh' ? '血缘图' : 'Fork map'}
              >
                <Waypoints size={13} className="size-[13px]" />
              </Button>
            )}
            {activeConversation && (
              <Button
                variant="ghost"
                size="icon"
                onClick={() => { setShowSystemPrompt(!showSystemPrompt); if (!showSystemPrompt) setSystemPromptDraft(activeConvoData?.systemPrompt || '') }}
                className="h-8 w-8 rounded-lg text-muted-foreground hover:bg-accent"
                style={{ color: showSystemPrompt || hasCustomPrompt ? 'var(--primary)' : 'var(--muted-foreground)' }}
                title={t('admin.ai_system_prompt')}
                aria-label={t('admin.ai_system_prompt')}
                aria-expanded={showSystemPrompt}
              >
                <Settings2 size={13} className="size-[13px]" />
              </Button>
            )}
            {activeConversation && messages.length > 0 && (
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setClearConfirmOpen(true)}
                disabled={composerBusy || loadingImages}
                className="h-8 w-8 rounded-lg text-muted-foreground hover:bg-accent"
                style={{ color: 'var(--muted-foreground)' }}
                title={t('admin.ai_clear')}
                aria-label={t('admin.ai_clear')}
              >
                <Eraser size={13} className="size-[13px]" />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              aria-expanded={showLibrary}
              onClick={() => setShowLibrary(!showLibrary)}
              className="h-8 w-8 rounded-lg text-muted-foreground hover:bg-accent"
              style={{ color: showLibrary ? 'var(--primary)' : 'var(--muted-foreground)' }}
              aria-label={t('admin.ai_library')}
              title={t('admin.ai_library')}
            >
              <motion.span
                key={showLibrary ? 'open' : 'closed'}
                {...toggleIconMotion}
                className="inline-flex items-center justify-center"
              >
                {showLibrary ? <PanelRightClose size={15} className="size-[15px]" /> : <PanelRight size={15} className="size-[15px]" />}
              </motion.span>
            </Button>
          </div>
        </div>

        {/* System prompt editor */}
        {showSystemPrompt && (
          <div className="border-b px-3 py-3 sm:px-6" style={{ borderColor: 'var(--border)', backgroundColor: 'color-mix(in srgb, var(--muted) 35%, var(--background))' }}>
            <div className="mx-auto w-full max-w-[55rem]">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--muted-foreground)' }}>{t('admin.ai_system_prompt_title')}</span>
                <div className="flex items-center gap-2">
                  <Button variant="ghost" size="xs" onClick={() => setSystemPromptDraft('')} className="h-auto px-2 py-1 text-[10px] hover:bg-accent" style={{ color: 'var(--muted-foreground)' }}>{t('admin.ai_system_prompt_reset')}</Button>
                  <Button onClick={handleSaveSystemPrompt} disabled={savingPrompt} size="xs"
                    className="h-auto px-3 py-1 text-[10px] font-semibold disabled:opacity-30"
                    style={{ backgroundColor: 'var(--primary)', color: 'var(--primary-foreground)' }}>
                    {savingPrompt ? t('admin.ai_system_prompt_saving') : t('admin.ai_system_prompt_save')}
                  </Button>
                </div>
              </div>
              {selectedAgent?.system_prompt?.trim() && (
                <p className="mb-2 text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
                  {t('admin.ai_agent_prompt_inherited')}
                </p>
              )}
              <Textarea value={systemPromptDraft} onChange={e => setSystemPromptDraft(e.target.value)} placeholder={t('admin.ai_system_prompt_placeholder')} rows={2}
                className="min-h-[3rem] w-full resize-none rounded px-3 py-2 text-xs leading-relaxed md:text-xs"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--background)', color: 'var(--foreground)' }} />
            </div>
          </div>
        )}

        {/* Messages area: clean, flat, minimal scrollbar */}
        <div className="ai-chat-body" data-welcome={showWelcome}>
        {showForkMap && activeConversation ? (
          <div className="relative min-h-0 flex-1">
            <div className="pointer-events-none absolute right-3 top-3 z-20 flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setTidyNonce(value => value + 1)}
                className="pointer-events-auto h-8 gap-1.5 rounded-full px-3 text-xs shadow-sm"
                title={locale === 'zh' ? '整理画布' : 'Tidy canvas'}
                aria-label={locale === 'zh' ? '整理画布' : 'Tidy canvas'}
              >
                <LayoutGrid className="size-3.5" aria-hidden="true" />
                <span>{locale === 'zh' ? '整理画布' : 'Tidy'}</span>
              </Button>
              <Popover open={showThinking} onOpenChange={setShowThinking}>
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    className="pointer-events-auto h-8 gap-1.5 rounded-full px-3 text-xs shadow-sm"
                    title={locale === 'zh' ? '思考过程' : 'Reasoning'}
                    aria-label={locale === 'zh' ? '思考过程' : 'Reasoning'}
                    aria-expanded={showThinking}
                  >
                    <Brain className="size-3.5" aria-hidden="true" />
                    <span>{locale === 'zh' ? '思考过程' : 'Reasoning'}</span>
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="max-h-[60vh] w-80 overflow-y-auto">
                  <PopoverHeader>
                    <PopoverTitle>{locale === 'zh' ? '思考过程' : 'Reasoning'}</PopoverTitle>
                  </PopoverHeader>
                  {activeThinking ? (
                    <AssistantTrace
                      blocks={activeThinking.blocks}
                      streaming={activeThinking.streaming}
                      status={activeThinking.streaming ? 'running' : 'completed'}
                      skills={agentExtensionSnapshot?.skills ?? []}
                      t={t}
                    />
                  ) : (
                    <p className="text-xs leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
                      {locale === 'zh' ? '这条回复没有可展开的思考过程。' : 'This reply has no reasoning process to show.'}
                    </p>
                  )}
                </PopoverContent>
              </Popover>
            </div>
            <ConversationForkMap
              activeConversation={activeConversation}
              activeTitle={activeConvoData?.title}
              titles={conversationTitles}
              locale={locale}
              messages={messages}
              forkGroups={forkGroups}
              tidyNonce={tidyNonce}
              composerText={input}
              onSelect={switchConversation}
              onOpenMessage={(messageId) => {
                // 点击画布里的消息节点：回到对话视图并滚到那条消息。
                setShowForkMap(false)
                window.setTimeout(() => {
                  const element = document.querySelector(`[data-ai-message-id="${messageId}"]`)
                  if (!element) return
                  element.scrollIntoView({ behavior: 'smooth', block: 'center' })
                  element.classList.add('ai-message--fork-target')
                  window.setTimeout(() => element.classList.remove('ai-message--fork-target'), 1600)
                }, 80)
              }}
            />
          </div>
        ) : (
        <>
        <div className="ai-chat-timeline relative min-h-0 flex-1">
        <div ref={messagesScrollRef} onScroll={handleMessagesScroll} className="ai-workspace-messages h-full overflow-y-auto overscroll-contain custom-scrollbar">
          {loadingConversation && activeConversation ? (
            <div className="flex h-full items-center justify-center" style={{ color: 'var(--muted-foreground)' }}>
              <Loader2 size={18} className="animate-spin" />
            </div>
          ) : showWelcome ? (
            <ConversationWelcome />
          ) : messages.length === 0 && !sending ? (
            <div className="flex min-h-full flex-col justify-center"><DesktopEmptyState
              t={t}
              inputRef={composerRef}
              setInput={setInput}
              imageMode={imageMode}
              skills={officialSkills}
              onPickSkill={(skill) => {
                selectOfficialSkill(skill.id)
                requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }))
              }}
            /></div>
          ) : (
            <div className="mx-auto w-full max-w-[55rem] px-3 sm:px-6 py-5">
              {hasMoreMessages && (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={loadingEarlierMessages}
                  onClick={() => void loadEarlierMessages()}
                  className="mb-4 h-7 w-full gap-1.5 text-[11px] hover:bg-accent disabled:opacity-50"
                  style={{ color: 'var(--muted-foreground)' }}
                >
                  {loadingEarlierMessages && <Loader2 size={12} className="size-3 animate-spin" />}
                  {t('admin.ai_load_earlier_messages')}
                </Button>
              )}

              {/* Messages rendered as a flat timeline, no bubbles */}
              {messages.map((msg) => {
                const forks = forkGroups.find(group => group.messageId === msg.id)?.forks ?? []
                return (
                  <DesktopMessageBubble
                    key={msg.id}
                    message={msg}
                    messageAnchorId={msg.id}
                    persistedMessageId={persistedMessageIds[msg.id]}
                    trace={msg.id === liveTraceMessageId ? liveTrace : undefined}
                    copiedId={copiedId}
                    onCopy={handleCopy}
                    onQuote={handleQuote}
                    onRetry={handleRetry}
                    onBranch={handleBranch}
                    onEdit={handleEditUserMessage}
                    onUseLibraryItem={handleUseLibraryItem}
                    onStageLibraryItems={handleStageLibraryItems}
                    agent={bubbleAgent}
                    userName={accountName}
                    branching={branchingMessageId === msg.id}
                    skills={agentExtensionSnapshot?.skills ?? []}
                    agentWorkspace={SHOW_AGENT_WORKSPACE ? agentWorkspaces[msg.id] : undefined}
                    footer={forks.length > 0 ? (
                      <div className="-mt-1 mb-2 flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
                          <GitBranch size={11} className="size-[11px]" aria-hidden="true" />
                          {locale === 'zh' ? `${forks.length} 个分支` : `${forks.length} branch${forks.length > 1 ? 'es' : ''}`}
                        </span>
                        {forks.map(fork => (
                          <button
                            key={fork.id}
                            type="button"
                            onClick={() => switchConversation(fork.id)}
                            className="max-w-[14rem] truncate rounded-full border px-1.5 py-0.5 text-[10px] transition-colors hover:bg-accent"
                            style={{ borderColor: 'var(--border)', color: 'var(--foreground)' }}
                            title={fork.title || (locale === 'zh' ? '未命名分支' : 'Untitled branch')}
                          >
                            {fork.title || (locale === 'zh' ? '未命名分支' : 'Untitled branch')}
                          </button>
                        ))}
                      </div>
                    ) : undefined}
                    t={t}
                  />
                )
              })}

              {/* 成文落稿卡：作为对话的一部分出现在消息流末尾（原稿 vs 改动后的左右对照）。 */}
              <ArticleDraftInline conversationId={activeConversation} language={language} />

            </div>
          )}
        </div>

        {/* 读历史时贴在消息区右下角的「回到最新」：流式输出只在贴底时才自动跟随，这颗按钮负责回去。 */}
        {jumpToLatestVisible && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => { scrollToBottom(); setJumpToLatestVisible(false) }}
            className="absolute bottom-3 right-4 z-10 gap-1.5 rounded-full shadow-lg"
            aria-label={locale === 'zh' ? '回到最新消息' : 'Back to latest messages'}
          >
            <ArrowDown aria-hidden="true" className="size-3.5" />
            {locale === 'zh' ? '回到最新' : 'Latest'}
          </Button>
        )}
        </div>

        {/* 选中正文后浮出的小工具栏（提问 / 加入 AI 资源库）：只挂在这页，浮球与设计助手不受影响 */}
        <MessageSelectionToolbar
          hostRef={messagesScrollRef}
          t={t}
          onAsk={askAboutSelection}
          onClip={(text, messageAnchorId) => void clipSelectionToLibrary(text, messageAnchorId)}
        />
        </>
        )}

        {/* 这层 relative 是工具审批卡与模型提问卡的共同定位基准：两张卡都盖住输入框、自己
            向上长，卡片多高都只压住消息区，不会把整块对话顶上去再缩回来。放在消息区顶部
            也不行——展开的执行过程越长，正在滚动的对话越容易把卡推到视野之外。 */}
        <div className="ai-chat-composer-host relative shrink-0">
          <AgentToolApprovalBar conversationId={activeConversation} />
          <UserQuestionBar conversationId={activeConversation} />
          {composerRecovery}

          <AssistantComposer
          input={input} inputRef={composerRef} onChange={handleInputChange} onKeyDown={handleKeyDown}
          onPaste={handlePaste} onSelectText={refreshAgentMentionContext} onFiles={files => void addImageFiles(files)}
          busy={composerBusy} sending={sending} loadingConversation={loadingConversation} loadingImages={loadingImages}
          canSend={canSend} onSend={() => void handleSend()} onStop={handleStop} conversationKey={activeConversation}
          quote={quotedMessage?.content} onRemoveQuote={() => setQuotedMessage(null)}
          images={attachedImages} onRemoveImage={removeAttachedImage}
          attachmentError={attachmentError}
          imageMode={imageMode} onModeChange={setImageMode} models={composerModels}
          modelId={effectiveModelId} modelLabel={effectiveModelLabel} modelLabelFull={effectiveModelLabelFull} modelOverride={imageMode ? imageModelOverride : modelOverride} agentName={selectedAgent?.name}
          agents={agents} agentId={selectedAgentId}
          onAgentSelect={id => { setSelectedAgentId(id); setAgentMentionContext(null) }}
          experts={experts} expertId={selectedExpertId}
          onExpertSelect={id => { setSelectedExpertId(id); setAgentMentionContext(null) }}
          onModelSelect={modelId => {
            if (imageMode) { setSelectedImageModel(modelId); setImageModelOverride(true) }
            else { setSelectedModel(modelId); setModelOverride(true) }
          }}
          onResetRoute={() => {
            if (imageMode) { setImageModelOverride(false); return }
            // 回到「模型源默认」时把「上一次手选的模型」一并清掉：否则下一条新会话
            // 又按那份记录把手动指定装回来，用户在「恢复默认」之后还会被拉回旧选择。
            setModelOverride(false)
            rememberUsedModel('')
          }}
          onModelPanelOpen={() => void loadExternalModels()}
          reasoning={reasoningEffort} onReasoningChange={setReasoningEffort}
          imageSize={selectedImageSize} onImageSizeChange={setSelectedImageSize}
          skills={officialSkills} skillId={selectedOfficialSkillId} onSkillChange={selectOfficialSkill}
          mentionOpen={agentMentionContext !== null && (agentMentionContext.scope === 'mention' || agentExtensionSnapshot !== null)} mentionCandidates={filteredAgentMentionCandidates}
          mentionTokens={composerMentionTokensRef.current}
          mentionIndex={agentMentionActiveIndex} onMentionSelect={selectAgentMention} onDismissMention={() => setAgentMentionContext(null)}
          sessionUsage={sessionUsage}
          agentLocked={agentLocked}
          />
        </div>
        {showWelcome && <ConversationStarters inputRef={composerRef} setInput={setInput} />}
        </div>
      </div>

      {/* ── AI 资源库（右栏）：与左栏对称，窄窗口下改成浮层 ──
           展开 / 收起同样走宽度抽屉；内容右对齐（justify-end）+ 外层裁切，面板看起来
           是从右边缘滑出来，而不是被一路挤扁。 */}
      <AnimatePresence initial={false}>
        {showLibrary && (
          <motion.div
            key="ai-library"
            initial={reduceMotion ? false : { width: 0, opacity: 0 }}
            animate={{ width: LIBRARY_PANE_WIDTH, opacity: 1 }}
            exit={{ width: 0, opacity: 0 }}
            transition={paneTransition}
            className="ai-library-host absolute inset-y-0 right-0 z-40 flex shrink-0 justify-end overflow-hidden xl:static xl:z-auto"
            style={{ backgroundColor: 'var(--background)' }}
          >
            {/* 对话不再归属工作区：右栏默认落在「全部」，三块分区仍可手动切。 */}
            <AiLibraryRail
              scopeId={SCOPE_ID}
              workspace=""
              refreshKey={libraryVersion}
              onUseStaged={handleUseStagedImage}
              onLocate={locateLibraryItem}
              t={t}
              onClose={() => setShowLibrary(false)}
            />
          </motion.div>
        )}
      </AnimatePresence>

      {/* 清空整条会话走 AlertDialog（一次清掉全部消息，不可撤销）；删除是行上的两次点击，不弹窗。 */}
      <AlertDialog open={clearConfirmOpen} onOpenChange={setClearConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader icon={Eraser} tone="destructive">
            <AlertDialogTitle>{locale === 'zh' ? '清空当前会话？' : 'Clear this conversation?'}</AlertDialogTitle>
            <AlertDialogDescription>
              {locale === 'zh'
                ? '将删除这条会话里的全部消息，清空后无法恢复。'
                : 'All messages in this conversation will be removed. This cannot be undone.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              disabled={clearingConversation}
              onClick={() => { void handleClearConversation() }}
            >
              {clearingConversation
                ? (locale === 'zh' ? '正在清空…' : 'Clearing…')
                : t('admin.ai_clear')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>


    </div>
  )
}
