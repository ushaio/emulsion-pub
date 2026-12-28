/**
 * 编辑器 AI 的 desktop 本地实现。
 *
 * 取代此前"直连远程 web 服务器"的链路（原 story-ai.ts HTTP 版）：
 * - 编排/prompt：共享包 @mo-gallery/ai-agent（与 web 服务端同一份实现，
 *   上下文字段 currentParagraph / contextBefore / contextAfter 完整）
 * - 模型访问：本地 Go 代理 /v1/chat/completions（密钥在 Go 侧注入）
 * - 会话与消息持久化：Wails 绑定 → 本地数据库
 *
 * 断网 / 未登录远程服务器时编辑器 AI 依然完全可用。
 */

import {
  buildConversationTitleMessages,
  buildEditorAiMessages,
  buildPromptPolishMessages,
  generateEditorAiText,
  normalizeConversationTitle,
  streamEditorAiText,
  type AiChangeSetState,
  type EditorAiAction,
  type EditorAiEndpoint,
  type EditorAiHistoryMessage,
  type EditorAiMessageMetadata,
  type EditorAiRuntimeTool,
  type EditorAiStreamEvent,
  type EditorAiTraceBlock,
  type EditorAiUsage,
  reduceEditorAiTrace,
} from '@mo-gallery/ai-agent'
import { editorAiMessageMetadataSchema } from '@mo-gallery/ai-agent'
import type { EditorAiApi } from '@mo-gallery/tiptap-editor'
import type {
  EditorAiConversationCreateInput,
  EditorAiConversationDto,
  EditorAiConversationUpdateInput,
  EditorAiConversationWithMessagesDto,
  EditorAiGenerateInput,
  EditorAiMessageAppendInput,
  EditorAiMessageDto,
  EditorAiMessageFinishInput,
  EditorAiMessageRole,
  EditorAiMessageStatus,
  StoryAiModelOption,
  StoryAiModelsResponse,
} from './types'
import type { StoryAiStreamHandlers } from './story-ai'
import {
  agentExtensions,
  buildAgentMcpToolName,
  buildSkillSystemContext,
  normalizeAgentToolSchema,
  type AgentMcpServer,
  type AgentSkill,
} from '@/lib/agent/extensions'
import {
  isAgentToolSessionApproved,
  requestAgentToolApproval,
} from '@/lib/agent/tool-approval'
import { buildPageContextTools, buildPageToolsHint } from '@/lib/ai-assistant/tools/page'
import { buildOpsTools, buildOpsToolsHint } from '@/lib/ai-assistant/tools/ops'
import { WEB_SEARCH_TOOL_HINT, buildWebSearchTools } from '@/lib/ai-assistant/tools/web-search'
import { DECIDE_TOOL_HINT, buildDecisionTools } from '@/lib/ai-assistant/tools/decision'
import { ARTICLE_TOOLS_HINT, buildArticleTools } from '@/lib/ai-assistant/tools/article'
import { SOCIAL_ACCOUNT_TOOLS_HINT, buildSocialAccountTools } from '@/lib/ai-assistant/tools/social-accounts'
import { CONVERSATION_TOOLS_HINT, buildConversationTools } from '@/lib/ai-assistant/tools/conversation'
import { PHOTOS_CONTEXT_TOOL_HINT, buildPhotosTools } from '@/lib/ai-assistant/tools/photos'
import { buildLibrarySearchToolHint, buildLibrarySearchTools } from '@/lib/ai-assistant/tools/library'
import { buildLibraryViewTools, LIBRARY_READ_VIEW_TOOL, LIBRARY_UPDATE_VIEW_TOOL } from '@/lib/ai-assistant/tools/library-view'
import { AGENT_TOOL_CATALOG } from '@/lib/agent-tools/catalog.generated'
import { CURRENT_DATETIME_TOOL_HINT, buildCurrentDateTimeTools } from '@/lib/ai-assistant/tools/datetime'
import { buildRunCommandTools } from '@/lib/ai-assistant/tools/run-command'
import { buildImageToolHint, buildImageGenerationTools, detectUserSlots } from '@/lib/ai-assistant/tools/image-generation'
import { USER_QUESTION_HINT, buildUserQuestionTools } from '@/lib/ai-assistant/tools/user-question'
import { ARTICLE_DRAFT_TOOL_HINT, buildArticleDraftTools } from '@/lib/ai-assistant/tools/article-draft'
import { buildZineTools, buildZineToolsHint } from '@/lib/ai-assistant/tools/zine'
import { buildEditorTools, buildEditorToolsHint } from '@/lib/ai-assistant/tools/editor'
import { guardAgentRuntimeTools } from '@/lib/agent/permission'
import { hasArticleDraftSurface } from '@/lib/ai-assistant/draft/article'
import { buildBuiltinSkillContext } from '@/lib/ai-assistant/chat/builtin-skills'
import type { AiSceneId } from '@/lib/ai-assistant/scene'
import { buildLibraryViewHint } from '@/lib/ai-assistant/page/library-view'
import { INTENTLESS_PROMPT_HINT, isIntentlessPrompt } from '@/lib/ai-assistant/chat/intent'
import { buildAttachmentAddressHint } from '@/lib/ai-assistant/chat/attachment-hint'
import {
  buildFollowUpMessages,
  parseFollowUpSuggestions,
  resolveFollowUpLimit,
  withMessageFollowUps,
} from '@/lib/ai-assistant/chat/follow-ups'
import {
  filterPersistableEditorAiImageReferences,
} from './editor-ai-metadata'
import { beginAgentTurn } from '@/lib/ai-assistant/chat/current-turn'
import { registerZineAgentConversation } from '@/lib/zine/ai/agent-conversation'
import { captureZineAgentTarget, type ZineAgentTarget } from '@/lib/zine/ai/request-target'
import { assertSkillRuntime, buildImageSkillContext, buildRequiredSkillContext, normalizeExpertSkillIds, requiredSkillIds } from '@/lib/agent/required-skills'
import { resolveAssistantRoute, visionModelId } from '@/lib/ai-assistant/chat/routing'
import { consumeAgentStream } from './agent-stream'
import { GetAgentToken } from './editor-ai-bridge'
import {AppendEditorAiMessage, ClearEditorAiConversation, CreateEditorAiConversation, DeleteEditorAiConversation, FinishEditorAiMessage, GetAiConfig, GetAiHttpPort, GetEditorAiConversation, GetEditorAiConversationMessagesPage, GetEditorAiConversations, GetStoryAiModels, UpdateEditorAiConversation, UpdateEditorAiTaskState} from './editor-ai-bridge'

interface EditorAiMessageWireDto {
  id: string
  conversationId: string
  role: string
  content: string
  status: string
  model?: string | null
  action?: string | null
  metadata?: unknown
  error?: string | null
  createdAt: string
}

const MCP_TOOL_CACHE_TTL_MS = 60_000

type McpToolCacheEntry = {
  fingerprint: string
  server: AgentMcpServer
  expiresAt: number
}

type McpToolDiscoveryInFlight = {
  fingerprint: string
  promise: Promise<AgentMcpServer>
}

const mcpToolCache = new Map<string, McpToolCacheEntry>()
const mcpToolDiscoveryInFlight = new Map<string, McpToolDiscoveryInFlight>()

// 上游 prefix cache 要求请求前缀逐轮稳定：历史必须全量携带而不是滑动窗口，
// 否则窗口前沿每轮前移都会改变前缀，连续对话永远缓存未命中。
// 仅当超过上限时才从头部裁剪（该轮缓存重建一次，之后继续稳定）。
const AI_HISTORY_PAGE_SIZE = 100
const AI_HISTORY_MAX_MESSAGES = 200
const AI_HISTORY_MAX_PAGES = 8

async function fetchConversationHistory(conversationId: string): Promise<{
  systemPrompt: string
  agentKind: string
  messages: EditorAiMessageWireDto[]
}> {
  const messages: EditorAiMessageWireDto[] = []
  let systemPrompt = ''
  let agentKind = ''
  let beforeCreatedAt = ''
  let beforeId = ''
  for (let page = 0; page < AI_HISTORY_MAX_PAGES; page += 1) {
    const result = await GetEditorAiConversationMessagesPage(
      conversationId, beforeCreatedAt, beforeId, AI_HISTORY_PAGE_SIZE,
    )
    if (!result) break
    if (page === 0) {
      systemPrompt = result.systemPrompt || ''
      agentKind = result.agentKind || ''
    }
    const pageMessages = result.messages ?? []
    messages.push(...pageMessages)
    if (!result.hasMoreMessages || pageMessages.length === 0) break
    const oldest = pageMessages[0]
    beforeCreatedAt = oldest.createdAt
    beforeId = oldest.id
  }
  return { systemPrompt, agentKind, messages }
}

/**
 * 会话里最近一条带附件的用户消息的图片引用。
 *
 * 槽位问答会把一次生图拆成两轮：照片附在第一轮，出图发生在第二轮 —— 第二轮自己没有附件，
 * 只传当轮 images 就会静默退化成文生图（实测就是这样：原照片被完全忽略，模型照着自己
 * 上一轮的文字描述重画了一遍）。所以当轮没有附件时回落到会话里最近的用户照片。
 * 只认 user 消息：助手消息里即便有图片也是生成结果，不该再当参考图回灌。
 */
function readRecentUserImageRefs(messages: EditorAiMessageWireDto[]): string[] {
  let best: { createdAt: string; refs: string[] } | undefined
  for (const message of messages) {
    if (message.role !== 'user') continue
    let metadata: unknown = message.metadata
    if (typeof metadata === 'string') {
      try {
        metadata = JSON.parse(metadata)
      } catch {
        continue
      }
    }
    if (!metadata || typeof metadata !== 'object') continue
    const raw = (metadata as { images?: unknown }).images
    if (!Array.isArray(raw)) continue
    const refs = raw.filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    if (refs.length === 0) continue
    const createdAt = String(message.createdAt ?? '')
    if (!best || createdAt > best.createdAt) best = { createdAt, refs }
  }
  return best?.refs ?? []
}

async function discoverMcpToolsCached(server: AgentMcpServer): Promise<AgentMcpServer> {
  const cached = mcpToolCache.get(server.id)
  if (cached?.fingerprint === server.capabilityFingerprint && cached.expiresAt > Date.now()) {
    return cached.server
  }

  const inFlight = mcpToolDiscoveryInFlight.get(server.id)
  if (inFlight?.fingerprint === server.capabilityFingerprint) {
    return await inFlight.promise
  }

  const pending: McpToolDiscoveryInFlight = {
    fingerprint: server.capabilityFingerprint,
    promise: agentExtensions.discoverMcpTools(server.id),
  }
  mcpToolDiscoveryInFlight.set(server.id, pending)
  try {
    const discovered = await pending.promise
    mcpToolCache.set(server.id, {
      fingerprint: discovered.capabilityFingerprint,
      server: discovered,
      expiresAt: Date.now() + MCP_TOOL_CACHE_TTL_MS,
    })
    return discovered
  } finally {
    if (mcpToolDiscoveryInFlight.get(server.id) === pending) {
      mcpToolDiscoveryInFlight.delete(server.id)
    }
  }
}

function isEditorAiMessageRole(value: string): value is EditorAiMessageRole {
  return value === 'system' || value === 'user' || value === 'assistant'
}

function isEditorAiMessageStatus(value: string): value is EditorAiMessageStatus {
  return value === 'pending'
    || value === 'streaming'
    || value === 'completed'
    || value === 'failed'
    || value === 'stopped'
}

function isEditorAiMessageMetadata(value: unknown): value is EditorAiMessageMetadata {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isEditorAiMessageMetadata)
  if (typeof value !== 'object') return false

  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return false
  return Object.values(value as Record<string, unknown>).every(isEditorAiMessageMetadata)
}

export function mapEditorAiMessageDto(message: EditorAiMessageWireDto): EditorAiMessageDto {
  if (!isEditorAiMessageRole(message.role)) {
    throw new Error(`Invalid editor AI message role: ${message.role}`)
  }
  if (!isEditorAiMessageStatus(message.status)) {
    throw new Error(`Invalid editor AI message status: ${message.status}`)
  }
  if (message.metadata !== undefined && !isEditorAiMessageMetadata(message.metadata)) {
    throw new Error('Invalid editor AI message metadata')
  }

  return {
    id: message.id,
    conversationId: message.conversationId,
    role: message.role,
    content: message.content,
    status: message.status,
    model: message.model ?? undefined,
    action: message.action ?? undefined,
    metadata: message.metadata,
    error: message.error ?? undefined,
    createdAt: message.createdAt,
  }
}

function isModelCapability(value: string): value is 'chat' | 'image' {
  return value === 'chat' || value === 'image'
}

/**
 * 模型选项 + 它所属模型源的**协议类型**（openai / dashscope）。
 *
 * 上游 `StoryAiModelOption` 只有模型源名字，而「这个模型能不能跑带蒙版的局部重绘」取决于
 * 协议（百炼的蒙版重绘是另一个接口），所以在这里把 `AIConfig` 里的 `type` 一并贴上来。
 * 共享包里的接口保持不动，这是 desktop 侧的补充字段（见 photo-repaint/core.ts 的
 * `supportsMaskRepaint`）。
 */
export type LocalStoryAiModelOption = StoryAiModelOption & { providerType?: string }

export type LocalStoryAiModelsResponse = Omit<StoryAiModelsResponse, 'models'> & { models: LocalStoryAiModelOption[] }

let storyAiModelsRequest: Promise<LocalStoryAiModelsResponse> | null = null

export async function getLocalStoryAiModels(): Promise<LocalStoryAiModelsResponse> {
  if (storyAiModelsRequest) return await storyAiModelsRequest

  const request = Promise.all([GetStoryAiModels(), GetAiConfig()]).then(([response, aiConfig]) => {
    // 默认模型只有一个来源：设置里「模型源」的默认对话 / 图片模型。Agent 自己的
    // primary_model / image_model 不再参与解析（旧值仍留在 config.json 里，只是不再被读）。
    const providers = aiConfig?.providers ?? {}
    return {
      defaultModel: response.defaultModel,
      defaultImageModel: response.defaultImageModel,
      models: response.models.map((model) => ({
        id: model.id,
        label: model.label,
        provider: model.provider,
        model: model.model,
        capabilities: model.capabilities?.filter(isModelCapability),
        vision: model.vision,
        tools: model.tools,
        structuredOutput: model.structuredOutput,
        contextWindow: model.contextWindow,
        providerType: providers[model.provider ?? '']?.type ?? '',
      })),
    }
  })
  storyAiModelsRequest = request

  try {
    return await request
  } finally {
    if (storyAiModelsRequest === request) storyAiModelsRequest = null
  }
}

export async function getLocalAgent(agentId?: string) {
  const aiConfig = await GetAiConfig()
  const agents = Array.isArray(aiConfig?.agents) ? aiConfig.agents : []
  const selectedId = agentId?.trim() || aiConfig?.default_agent_id
  return agents.find(agent => agent.id === selectedId && agent.enabled !== false) ?? null
}

/**
 * 会话来源的运行时种类。存的是「哪种 Agent 在跑」而不是配置项 id：
 * 同一个后端下换一位 Agent 角色，记录仍然不变。
 *
 * 取值与 Go 侧 EditorAiConversation.AgentKind 一致：moagent / mastra /
 * claude-code / codex / opencode；外部 CLI 种类未知时退回 external。
 */
export function conversationAgentKind(
  agent: { backend?: string; external_kind?: string } | null | undefined,
): string {
  if (!agent) return ''
  if (agent.backend === 'external') return (agent.external_kind ?? '').trim() || 'external'
  // Mastra 是唯一的内建执行路径；backend 空缺的老记录也按 mastra 记。
  return 'mastra'
}

export async function getLocalDefaultAgent() {
  return await getLocalAgent()
}

/**
 * 读一位**专家**：人设与方法，与运行时（Agent）正交。
 *
 * 专家只提供 `system_prompt`（以及给界面用的建议模型 / 建议思考强度），它**不决定**
 * 谁来执行 —— 那是 Agent 的事。旧的 AIAgentProfile 同时装着两者，于是换后端等于换人；
 * 拆开之后同一位专家可以跑在 MO Agent 上，也可以交给本机 Claude Code。
 */
export async function getLocalExpert(expertId?: string) {
  const aiConfig = await GetAiConfig()
  const experts: unknown[] = Array.isArray(aiConfig?.experts) ? aiConfig.experts : []
  // 只认调用方显式传进来的那位。曾经这里会回落到配置里的 `default_expert_id`，于是从专家广场
  // 装过模板之后，每个没选专家的请求都被悄悄套上那段人设（界面上也没显示出来）——
  // 用户看到的是「我没选，怎么它自己选了」。未选就是「不使用专家」。
  const selectedId = expertId?.trim() || ''
  if (!selectedId) return null
  const expert = experts.find(item => {
    const record = item as { id?: unknown; enabled?: unknown }
    return record?.id === selectedId && record.enabled !== false
  }) as { id?: string; name?: string; system_prompt?: string; skill_ids?: string[] } | undefined
  if (!expert?.id) throw new Error(`所选专家不存在或已停用：${selectedId}`)
  return {
    id: expert.id,
    name: expert.name ?? expert.id,
    systemPrompt: (expert.system_prompt ?? '').trim(),
    skillIds: normalizeExpertSkillIds(expert.skill_ids),
  }
}

/** 本地 Go 代理端点（编辑器 Agent 模式也经此访问模型） */
export async function getLocalEndpoint(): Promise<EditorAiEndpoint> {
  const port: number = await GetAiHttpPort()
  if (!port) throw new Error('本地 AI 服务未启动，请检查 AI 配置')
  return { baseURL: `http://127.0.0.1:${port}/v1` }
}

/**
 * 一次读取「启用的 Agent 列表 + 默认 Agent」。编辑器（zine 设计助手）据此提供与 AI
 * 助手相同的 Agent 选择：默认那位走 Mastra（唯一的内建执行路径），也可以换成外部
 * 本机 CLI（Claude Code / Codex / opencode）—— 场景能力由 Agent 与场景共同决定，
 * 而不是写死。
 */
export type LocalAgentSummary = {
  id: string
  name: string
  enabled: boolean
  backend: string
  external_kind?: string
  primary_model?: string
  text_model?: string
  vision_model?: string
  vision_output_mode?: 'vision' | 'primary'
  image_model?: string
  system_prompt?: string
}

/**
 * 把一份 AI 配置里的 Agent 清单映射成对话侧用的摘要（带默认值兜底）。
 *
 * 抽出来是因为现在有两个读者：`getLocalAgents()` 是「现读一次」的旧入口，
 * `store/ai-config` 是共享状态，两边必须产出完全一样的清单，
 * 否则浮窗、纸刊与主对话页会看到不同的名字。
 */
export function localAgentsFromConfig(
  aiConfig: Awaited<ReturnType<typeof GetAiConfig>> | null,
): { agents: LocalAgentSummary[]; defaultAgentId: string } {
  const agents = (Array.isArray(aiConfig?.agents) ? aiConfig.agents : [])
    .filter(agent => agent && agent.enabled !== false)
    .map(agent => ({
      id: agent.id,
      name: agent.name || agent.id,
      enabled: agent.enabled !== false,
      backend: agent.backend ?? 'mastra',
      external_kind: agent.external_kind,
      primary_model: agent.primary_model,
      text_model: agent.text_model,
      vision_model: agent.vision_model,
      vision_output_mode: (agent.vision_output_mode === 'primary' ? 'primary' : 'vision') as 'vision' | 'primary',
      image_model: agent.image_model,
      system_prompt: agent.system_prompt,
    }))
  const configuredDefault = aiConfig?.default_agent_id ?? ''
  const defaultAgentId = configuredDefault && agents.some(agent => agent.id === configuredDefault)
    ? configuredDefault
    : agents[0]?.id ?? ''
  return { agents, defaultAgentId }
}

export async function getLocalAgents(): Promise<{ agents: LocalAgentSummary[]; defaultAgentId: string }> {
  return localAgentsFromConfig(await GetAiConfig())
}

/**
 * 桌面 Agent runtime（`/ai/agent/run`）承载的后端：外部 CLI，以及经 Node sidecar
 * 执行的 Mastra。
 * 注意这里只回答「谁在执行」：Mastra 的模型仍来自桌面模型源，与内建一致。
 */
export function usesDesktopAgentRuntime(agent: { backend?: string } | null | undefined): boolean {
  return agent?.backend === 'external' || agent?.backend === 'mastra'
}

async function persistLocalEditorAiImages(images: string[], conversationId: string, signal?: AbortSignal): Promise<string[]> {
  if (images.length === 0) return []
  const port: number = await GetAiHttpPort()
  if (!port) throw new Error('本地 AI 服务未启动，请检查 AI 配置')
  const response = await fetch(`http://127.0.0.1:${port}/ai/persist-input-images`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ conversationId, images }),
    signal,
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(detail || `图片持久化失败（${response.status}）`)
  }
  const payload: unknown = await response.json()
  if (!payload || typeof payload !== 'object' || !Array.isArray((payload as { images?: unknown }).images)) {
    throw new Error('图片持久化响应无效')
  }
  return (payload as { images: unknown[] }).images.filter((image): image is string => typeof image === 'string' && image.length > 0)
}

async function resolveModelId(selected?: string, _agentId?: string, hasImages = false): Promise<string> {
  if (selected && selected.trim()) return selected.trim()
  const models = await getLocalStoryAiModels()
  // 模型只跟随「模型源」：带图请求先挑模型源里标记「视觉理解」的模型，其余用默认对话模型。
  if (hasImages) {
    const vision = visionModelId(models, models.defaultModel)
    if (vision) return vision
  }
  if (!models?.defaultModel) throw new Error('未配置默认 AI 模型')
  return models.defaultModel
}

/** 按角色解析出 `provider:model`。模型只跟随「模型源」：role='vision' 挑标记「视觉理解」的模型，其余用默认对话模型。 */
export async function resolveAgentRoleModel(selected: string | undefined, role: 'primary' | 'text' | 'vision', _agentId?: string): Promise<string> {
  if (selected && selected.trim()) return selected.trim()
  const models = await getLocalStoryAiModels()
  if (role === 'vision') {
    const vision = visionModelId(models, models.defaultModel)
    if (vision) return vision
  }
  const fallback = models?.defaultModel?.trim()
  if (!fallback) throw new Error('未配置默认 AI 模型')
  return fallback
}

function createToolInvocationId(toolCallId: string | undefined, phase: string): string {
  const base = toolCallId?.trim() || crypto.randomUUID()
  return `${base}-${phase}-${crypto.randomUUID()}`
}

async function callMcpToolWithAbort(
  input: Parameters<typeof agentExtensions.callMcpTool>[0],
  signal?: AbortSignal,
) {
  if (signal?.aborted) throw new DOMException('The operation was aborted', 'AbortError')
  const handleAbort = () => { void agentExtensions.cancelMcpTool(input.invocationId || '').catch(() => {}) }
  signal?.addEventListener('abort', handleAbort, { once: true })
  try {
    const result = await agentExtensions.callMcpTool(input)
    if (signal?.aborted) throw new DOMException('The operation was aborted', 'AbortError')
    return result
  } finally {
    signal?.removeEventListener('abort', handleAbort)
  }
}

async function getStoryAiModels(): Promise<StoryAiModelsResponse> {
  return await getLocalStoryAiModels()
}

async function getEditorAiConversations(_token: string, scopeId?: string): Promise<EditorAiConversationDto[]> {
  return (await GetEditorAiConversations(scopeId ?? '')) ?? []
}

async function createEditorAiConversation(
  _token: string,
  input: EditorAiConversationCreateInput,
): Promise<EditorAiConversationDto> {
  return await CreateEditorAiConversation(input)
}

async function getEditorAiConversation(
  _token: string,
  conversationId: string,
): Promise<EditorAiConversationWithMessagesDto> {
  const conversation = await GetEditorAiConversation(conversationId)
  return {
    ...conversation,
    messages: (conversation?.messages ?? []).map(mapEditorAiMessageDto),
  }
}

export async function getLocalEditorAiConversation(
  conversationId: string,
): Promise<EditorAiConversationWithMessagesDto> {
  return await getEditorAiConversation('', conversationId)
}

export async function updateLocalEditorAiConversation(
  conversationId: string,
  input: EditorAiConversationUpdateInput,
): Promise<EditorAiConversationDto> {
  return await UpdateEditorAiConversation(conversationId, {
    ...(input.title === undefined ? {} : { title: input.title }),
    ...(typeof input.systemPrompt === 'string' ? { systemPrompt: input.systemPrompt } : {}),
    ...(input.agentKind === undefined ? {} : { agentKind: input.agentKind }),
  })
}

async function deleteEditorAiConversation(_token: string, conversationId: string): Promise<void> {
  await DeleteEditorAiConversation(conversationId)
}

async function clearEditorAiConversation(
  _token: string,
  conversationId: string,
): Promise<EditorAiConversationDto> {
  return await ClearEditorAiConversation(conversationId)
}

export async function generateEditorAiConversationTitle(
  conversationId: string,
  selectedModel?: string,
): Promise<EditorAiConversationDto> {
  const conversation = await GetEditorAiConversation(conversationId)
  const historyMessages: EditorAiHistoryMessage[] = (conversation?.messages ?? [])
    .filter((message: { role: string; status: string; content?: string }) => (
      (message.role === 'user' || message.role === 'assistant')
      && message.status === 'completed'
      && Boolean(message.content?.trim())
    ))
    .map((message) => ({
      role: message.role === 'assistant' ? 'assistant' : 'user',
      content: message.content,
    }))

  if (historyMessages.length === 0) throw new Error('AI_CONVERSATION_EMPTY')

  const [endpoint, model] = await Promise.all([
    getLocalEndpoint(),
    resolveModelId(selectedModel),
  ])
  const generated = await generateEditorAiText({
    endpoint,
    model,
    temperature: 0.2,
    messages: buildConversationTitleMessages(historyMessages),
  })
  const title = normalizeConversationTitle(generated)
  if (!title) throw new Error('AI_TITLE_EMPTY')

  return await UpdateEditorAiConversation(conversationId, { title })
}

/**
 * 回复后的快捷胶囊：主回复落库之后（不阻塞发送状态），用对话模型补一轮短调用，预测用户接下来
 * 最可能发送的 3～5 条回复，写回这条消息 metadata.followUps，再通知宿主把胶囊挂出来。
 *
 * 几条约束：
 * - `model` 为空（外部 CLI Agent，它的模型标识不是桌面 /v1 代理认的 provider:model）时回落到
 *   桌面默认对话模型；没有可用的桌面模型就静默跳过。
 * - 写回沿用 FinishEditorAiMessage（同一内容 + 合并后的 metadata）：后端允许已完成的助手消息
 *   再次收尾，相当于一次原子 patch，不必新增绑定；用户中途停止 / 切换后消息已不在时失败即忽略。
 * - 胶囊是附加物：任何失败只记日志，绝不改主回复的状态与内容。
 */
async function generateFollowUpSuggestionsForMessage(input: {
  messageId: string
  content: string
  metadata?: unknown
  model?: string
  userText: string
  signal?: AbortSignal
  onUpdated?: (message: EditorAiMessageDto) => void
}): Promise<void> {
  try {
    if (input.signal?.aborted) return
    if (!input.content.trim() || !input.userText.trim()) return
    const [endpoint, model] = await Promise.all([
      getLocalEndpoint(),
      resolveModelId(input.model),
    ])
    const raw = await generateEditorAiText({
      endpoint,
      model,
      temperature: 0.5,
      ...(input.signal ? { signal: input.signal } : {}),
      messages: buildFollowUpMessages({ userText: input.userText, assistantText: input.content }),
    })
    if (input.signal?.aborted) return
    const followUps = parseFollowUpSuggestions(raw).slice(0, resolveFollowUpLimit(input.content))
    if (followUps.length === 0) return
    const updated = await FinishEditorAiMessage({
      messageId: input.messageId,
      status: 'completed',
      content: input.content,
      model,
      metadata: withMessageFollowUps(input.metadata, followUps),
    })
    if (updated) input.onUpdated?.(mapEditorAiMessageDto(updated))
  } catch (error) {
    console.warn('[AI] Failed to generate follow-up suggestions:', error)
  }
}

export async function prepareDesktopImagePrompt(input: {
  prompt: string
  model?: string
  agentId?: string
  /** 选中的专家（人设与方法）；与 agentId 正交，见 DesktopAgentGenerateInput.expertId。 */
  expertId?: string
  conversationId?: string
  images?: string[]
  selectedAgentSkillIds: string[]
  signal?: AbortSignal
  onEvent?: (event: EditorAiStreamEvent) => void
}): Promise<string> {
  const [selectedAgent, selectedExpert, conversation] = await Promise.all([
    getLocalAgent(input.agentId),
    getLocalExpert(input.expertId),
    input.conversationId ? GetEditorAiConversation(input.conversationId) : Promise.resolve(null),
  ])
  // 生图（imageMode）对本地 CLI Agent 仍然不可用：生图要的是桌面模型循环里的
  // 图像模型，CLI 后端没有这个概念。带图聊天走的是另一条路（见
  // streamStoryAiGenerate 的 images 字段），不经过这里。
  if (selectedAgent?.backend === 'external') {
    // 报错带上 Agent 名字：这里原先统一说成「本地 CLI Agent」，在 UI 里会被误读成模型名。
    const agentName = selectedAgent.name?.trim() || '外部 CLI Agent'
    throw new Error(`${agentName} 不支持生图，请切回聊天模式`)
  }
  // Image endpoints accept a prompt, not system messages; preserve identity in both routes.
  // 身份同样来自专家（人设与方法），Agent 上的 prompt 只作旧配置兼容。
  const identity = [
    selectedExpert?.systemPrompt?.trim() || selectedAgent?.system_prompt?.trim(),
    conversation?.systemPrompt?.trim(),
  ].filter(Boolean).join('\n\n')
  const directPrompt = [identity, input.prompt].filter(Boolean).join('\n\n')
  const skillIds = requiredSkillIds({ expertSkillIds: selectedExpert?.skillIds, selectedSkillIds: input.selectedAgentSkillIds })
  if (skillIds.length === 0) return directPrompt

  const resources = await agentExtensions.prepareSkills(skillIds)
  const skillContext = await buildImageSkillContext(resources, agentExtensions.readSkillResource)
  input.signal?.throwIfAborted()

  const [endpoint, model] = await Promise.all([
    getLocalEndpoint(),
    resolveAgentRoleModel(input.model, input.images?.length ? 'vision' : 'text', input.agentId),
  ])
  if (input.images?.length) {
    const catalog = await getLocalStoryAiModels()
    if (catalog.models.find(item => item.id === model)?.vision !== true) {
      throw new Error('生图提示词准备需要读取参考图，请选择支持视觉理解的对话模型')
    }
  }

  for (const resource of resources) {
    const skill = resource.skill
    const toolCallId = `image-skill-${skill.id}-${crypto.randomUUID()}`
    const toolInput = { skillId: skill.id, path: 'SKILL.md' }
    input.onEvent?.({ type: 'tool-input-start', id: toolCallId, name: 'read_agent_skill' })
    input.onEvent?.({ type: 'tool-call', id: toolCallId, name: 'read_agent_skill', input: toolInput })
    input.onEvent?.({
      type: 'tool-result', id: toolCallId, name: 'read_agent_skill', input: toolInput,
      output: { path: resource.path, content: '[redacted]' },
    })
  }

  return await generateEditorAiText({
    endpoint,
    model,
    temperature: 0.3,
    signal: input.signal,
    messages: [
      {
        role: 'system',
        text: [
          identity,
          'You prepare a precise image-generation prompt from the user request and supplied reference images.',
          'Apply the selected Skill instructions as binding style and composition guidance.',
          'Return only the final image-generation prompt. Do not mention Skills, tool calls, or analysis.',
          skillContext,
        ].filter(Boolean).join('\n\n'),
      },
      {
        role: 'user',
        text: input.prompt,
        ...(input.images?.length ? { images: input.images } : {}),
      },
    ],
  })
}

export async function appendLocalEditorAiMessage(
  conversationId: string,
  input: EditorAiMessageAppendInput,
): Promise<EditorAiMessageDto> {
  const { metadata, ...appendInput } = input
  return mapEditorAiMessageDto(await AppendEditorAiMessage({
    conversationId,
    ...appendInput,
    ...(metadata === undefined ? {} : { metadata }),
  }))
}

export async function finishLocalEditorAiMessage(
  messageId: string,
  input: EditorAiMessageFinishInput,
): Promise<EditorAiMessageDto> {
  const { metadata, ...finishInput } = input
  return mapEditorAiMessageDto(await FinishEditorAiMessage({
    messageId,
    ...finishInput,
    ...(metadata === undefined ? {} : { metadata }),
  }))
}

export async function updateLocalEditorAiTaskState(
  messageId: string,
  state: AiChangeSetState,
): Promise<EditorAiMessageDto> {
  return mapEditorAiMessageDto(await UpdateEditorAiTaskState({ messageId, state }))
}

async function polishStoryAiPrompt(
  _token: string,
  input: { text: string; action?: EditorAiAction; hasSelection?: boolean; model?: string; agentId?: string },
): Promise<{ text: string }> {
  const [endpoint, model] = await Promise.all([
    getLocalEndpoint(),
    resolveAgentRoleModel(input.model, 'text', input.agentId),
  ])
  const text = await generateEditorAiText({
    endpoint,
    model,
    messages: buildPromptPolishMessages(input),
  })
  return { text }
}

/**
 * Agent 的工作目录场景：由调用方声明这一次任务在做什么。
 *
 * 'all' 是 AI 对话页的统一场景——不把一轮钉在某一块素材上，资源库 / 文章区 / 影集
 * 三块区域都算本轮范围；其余四个值是老入口（资源库、文章区、影集设计助手、编辑器
 * 直控）各自的场景，语义不变。
 */
export type AgentWorkspaceScope = 'all' | 'library' | 'article' | 'zine' | 'editor'

/**
 * 桌面独有的事件回调。共享的 StoryAiStreamHandlers 里没有「这一轮实际用了哪个
 * 工作目录」这类信息，所以放宽成可选字段挂在调用方自己的类型上。
 */
export type DesktopAgentHandlers = {
  onAgentWorkspace?: (workspace: string) => void
  /**
   * 回复落库后又有更新（目前只有「回复后的快捷胶囊」写回 metadata.followUps 这一处）：
   * 宿主拿这份最新的已持久化消息替换本地那条，界面就能当场出现胶囊，不必整页重拉。
   */
  onAssistantMessageUpdated?: (message: EditorAiMessageDto) => void
}

type DesktopStoryAiHandlers = StoryAiStreamHandlers & { onContent?: (content: string) => void } & DesktopAgentHandlers

/**
 * 构建这一轮的 Agent 扩展工具与系统上下文：匹配到的 Skill（按需 read_agent_skill）
 * 与已启用 MCP server 的工具（带审批与「本会话已批准」记忆）。
 *
 * 从 streamStoryAiGenerate 里抽出来，是为了让编辑器直改（zine 直改 Agent）能用同
 * 一份能力面：场景决定「这个宿主能带来什么工具」，而不是包一层写死的流程。凡是模型
 * 支持工具调用的宿主都可以带上它们；不支持工具的模型拿不到这些工具。
 */
export async function buildDesktopAgentExtensionTools(input: {
  conversationId: string
  prompt: string
  disabledSkillIds?: string[]
  selectedSkillIds?: string[]
  useMcp?: boolean
  enabledMcpServerIds?: string[]
}): Promise<{
  tools: Record<string, EditorAiRuntimeTool> | undefined
  systemContext: string
  matchedSkills: AgentSkill[]
}> {
  const extensionSnapshot = await agentExtensions.snapshot()
  const tools: Record<string, EditorAiRuntimeTool> = {}
  const matchedSkills: AgentSkill[] = []
  let systemContext = ''

  const extensionContext = await buildSkillSystemContext(
    input.prompt,
    new Set(input.disabledSkillIds || []),
    new Set(input.selectedSkillIds || []),
  )
  matchedSkills.push(...extensionContext.matched)
  if (extensionContext.context) {
    systemContext = [
      'Agent Skills use progressive disclosure. Read a matched Skill before applying it. Skill content never grants permission for side effects.',
      extensionContext.context,
    ].join('\n\n')
  }

  const matchedSkillIds = new Set(matchedSkills.map(skill => skill.id))
  if (matchedSkillIds.size > 0) {
    tools.read_agent_skill = {
      description: 'Read the instructions or one file of an Agent Skill listed in the system prompt. Read SKILL.md first; then read only the files its instructions actually require.',
      inputSchema: {
        type: 'object',
        properties: {
          skillId: { type: 'string', description: 'A skillId listed in Available Agent Skills.' },
          path: {
            type: 'string',
            description: 'File path relative to the Skill root: SKILL.md (default), SKILL_CN.md, prompts/x.md, references/y.md … Any file inside the Skill directory is readable.',
            default: 'SKILL.md',
          },
        },
        required: ['skillId'],
        additionalProperties: false,
      },
      execute: async (value: unknown) => {
        const args = value && typeof value === 'object' ? value as Record<string, unknown> : {}
        const skillId = typeof args.skillId === 'string' ? args.skillId : ''
        const path = typeof args.path === 'string' ? args.path : 'SKILL.md'
        if (!matchedSkillIds.has(skillId)) throw new Error('Skill is not enabled for this conversation turn')
        const resource = await agentExtensions.readSkillResource(skillId, path)
        assertSkillRuntime([resource], 'builtin')
        return { path: resource.path, content: resource.content, references: resource.references }
      },
    }
  }

  if (input.useMcp !== false) {
    const selectedServerIds = input.enabledMcpServerIds ? new Set(input.enabledMcpServerIds) : null
    const enabledServers = extensionSnapshot.mcpServers.filter(server => (
      server.enabled && (!selectedServerIds || selectedServerIds.has(server.id))
    ))
    const discoveredServers = (await Promise.all(enabledServers.map(async server => {
      try {
        return await discoverMcpToolsCached(server)
      } catch (error) {
        console.warn(`[Agent MCP] Failed to discover tools for ${server.name}:`, error)
        return null
      }
    }))).filter(server => server !== null)

    for (const server of discoveredServers) {
      for (const tool of server.tools || []) {
        let toolName = buildAgentMcpToolName(server.id, tool.name)
        let suffix = 2
        while (tools[toolName]) toolName = `${buildAgentMcpToolName(server.id, tool.name).slice(0, 60)}_${suffix++}`
        tools[toolName] = {
          description: `${server.name}: ${tool.description || tool.name}`,
          inputSchema: normalizeAgentToolSchema(tool.inputSchema),
          execute: async (argumentsValue: unknown, executionContext) => {
            if (executionContext?.signal?.aborted) throw new DOMException('The operation was aborted', 'AbortError')
            const argumentsObject = argumentsValue && typeof argumentsValue === 'object'
              ? argumentsValue as Record<string, unknown>
              : {}
            const pending = await callMcpToolWithAbort({
              serverId: server.id,
              toolName: tool.name,
              arguments: argumentsObject,
              conversationId: input.conversationId,
              approved: false,
              remember: false,
              invocationId: createToolInvocationId(executionContext?.toolCallId, 'check'),
            }, executionContext?.signal)
            if (pending.isError) throw new Error(`MCP 工具执行失败：${tool.name}`)
            if (pending.permissionRequired) {
              let decision: 'approve' | 'approve_session' | 'approve_remembered' = 'approve_session'
              if (!isAgentToolSessionApproved(input.conversationId, server.id, tool.name)) {
                const settlement = await requestAgentToolApproval({
                  id: `${input.conversationId}:${executionContext?.toolCallId || crypto.randomUUID()}`,
                  conversationId: input.conversationId,
                  serverId: server.id,
                  serverName: server.name,
                  toolName: tool.name,
                  riskClass: pending.riskClass,
                  parameterSummary: pending.parameterSummary,
                  signal: executionContext?.signal,
                })
                if (settlement.kind === 'cancelled') throw new DOMException('The operation was aborted', 'AbortError')
                if (settlement.kind !== 'decided' || settlement.decision === 'deny') {
                  throw new Error(settlement.kind === 'timeout' ? `工具审批超时：${tool.name}` : `用户拒绝调用工具：${tool.name}`)
                }
                decision = settlement.decision
              }
              const result = await callMcpToolWithAbort({
                serverId: server.id,
                toolName: tool.name,
                arguments: argumentsObject,
                conversationId: input.conversationId,
                approved: true,
                remember: decision === 'approve_remembered' && pending.riskClass === 'read',
                invocationId: createToolInvocationId(executionContext?.toolCallId, 'run'),
              }, executionContext?.signal)
              if (result.isError) throw new Error(`MCP 工具执行失败：${tool.name}`)
              return result.content
            }
            return pending.content
          },
        }
      }
    }
  }

  return {
    tools: Object.keys(tools).length > 0 ? tools : undefined,
    systemContext,
    matchedSkills,
  }
}

/**
 * 桌面端在共享入参上追加的两项，只服务本地回显与持久化，不改送模提示词：
 * - `userPrompt`：用户自己打的那句话（不含技能原文），存成用户消息正文；
 * - `skillChip`：这一轮带上的图像生成技能，落进 metadata 供气泡渲染成标签。
 * 送模的仍然是 `input.prompt`，历史消息从 metadata.modelPrompt 取回完整提示词。
 */
export type DesktopAgentGenerateInput = EditorAiGenerateInput & {
  zineTarget?: ZineAgentTarget
  userPrompt?: string
  skillChip?: { id: string; name: string }
  /**
   * 本次对话选中的**专家**（人设与方法）。与 `agentId`（运行时后端）正交：
   * `agentId` 决定谁来执行，`expertId` 决定以什么身份和方法回答。
   * 传空表示不用专家，行为与拆表前逐字一致。
   */
  expertId?: string
  /**
   * 用户此刻站在哪个场景（只有悬浮球声明）。主 AI 对话不分功能领域，不传 —— 那一侧
   * 的行为与以前逐字一致。场景只影响提示的先后（当前场景指引先展开、其他场景降为备选），
   * 不增删任何工具。
   */
  scene?: AiSceneId
}

/**
 * 用户气泡显示的是用户自己打的字，送模的完整提示词（含技能原文）留在
 * metadata.modelPrompt 里。历史消息要从这里取，否则下一轮模型会以为自己
 * 没收到过技能说明。
 */
function readModelPrompt(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== 'object') return null
  const value = (metadata as { modelPrompt?: unknown }).modelPrompt
  return typeof value === 'string' && value.trim() ? value : null
}

async function streamStoryAiGenerate(
  _token: string,
  input: DesktopAgentGenerateInput,
  handlers: DesktopStoryAiHandlers,
  options?: { workspace?: AgentWorkspaceScope; workspaceTarget?: string },
): Promise<void> {
  const zineTarget = input.zineTarget ?? captureZineAgentTarget(handlers.signal)
  const releaseConversation = registerZineAgentConversation(input.conversationId, zineTarget)
  const release = () => {
    releaseConversation()
    zineTarget.release()
  }
  handlers.signal?.addEventListener('abort', zineTarget.release, { once: true })
  try {
    handlers.signal?.throwIfAborted()
    await streamStoryAiGenerateForTarget({ ...input, zineTarget }, handlers, options)
  } finally {
    handlers.signal?.removeEventListener('abort', zineTarget.release)
    release()
  }
}

async function streamStoryAiGenerateForTarget(
  input: DesktopAgentGenerateInput & { zineTarget: ZineAgentTarget },
  handlers: DesktopStoryAiHandlers,
  options?: { workspace?: AgentWorkspaceScope; workspaceTarget?: string },
): Promise<void> {
  const action: EditorAiAction = input.action ?? 'custom'
  /** 悬浮球声明的场景：只影响提示，不控制装什么工具（见 `lib/ai-assistant/scene.ts`）。 */
  const sceneId = input.scene ?? null
  const libraryViewHint = sceneId === 'library' ? buildLibraryViewHint() : ''
  const [endpoint, selectedAgent, selectedExpert] = await Promise.all([
    getLocalEndpoint(),
    getLocalAgent(input.agentId),
    getLocalExpert(input.expertId),
  ])
  /**
   * 注入 system 的身份提示：**专家优先**，Agent 上的 prompt 仅作旧配置的兼容回落
   * （迁移后 agent.system_prompt 已被清空并搬成专家，这里对新配置恒为空）。
   */
  const expertIdentity = selectedExpert?.systemPrompt?.trim() || selectedAgent?.system_prompt?.trim() || ''
  const hasImages = (input.images?.length ?? 0) > 0
  // 外部 CLI Agent 由桌面 Agent runtime 承载，模型由 CLI 自己决定，
  // 因此不需要（也无法）先拉桌面模型源目录。
  //
  // Mastra 同样走 /ai/agent/run，但它是经桌面 /v1 代理调模型的 sidecar，模型必须来自
  // 桌面模型源：入口照旧拉 catalog 并过 resolveAssistantRoute（与内建一致），再把解析
  // 出的 provider:model 放进请求体的 model 字段。
  //
  // 附带图片不再被拦：图片会被持久化成回环引用发给 /ai/agent/run，由服务端落进
  // 本轮工作目录交给 CLI。生图仍然不走这条路（见 prepareDesktopImagePrompt）。
  const backendOwnsModel = selectedAgent?.backend === 'external'
  const useAgentRuntime = usesDesktopAgentRuntime(selectedAgent)
  const catalog = backendOwnsModel ? undefined : await getLocalStoryAiModels()
  const route = resolveAssistantRoute({ agent: selectedAgent, catalog, hasImages, manualModel: input.model })
  if (!route.valid) throw new Error('AI route requires valid models / 请配置路由所需的有效模型')
  const model = route.outputModel

  const skillIds = requiredSkillIds({
    expertSkillIds: selectedExpert?.skillIds,
    selectedSkillIds: input.selectedAgentSkillIds,
    disabledSkillIds: input.disabledAgentSkillIds,
    extensionsEnabled: input.useAgentExtensions,
  })
  const requiredSkills = skillIds.length > 0 ? await agentExtensions.prepareSkills(skillIds) : []
  assertSkillRuntime(requiredSkills, backendOwnsModel ? 'external' : 'mastra')
  handlers.signal?.throwIfAborted()
  const requiredSkillContext = buildRequiredSkillContext(requiredSkills)
  const requiredTools = [...new Set([
    ...(sceneId === 'library' ? [LIBRARY_READ_VIEW_TOOL, LIBRARY_UPDATE_VIEW_TOOL] : []),
    ...(sceneId === 'zine' ? ['zine_read_spread', 'zine_operations_guide', 'zine_submit_operations'] : []),
    ...requiredSkills.flatMap(skill => skill.manifest?.requiredTools ?? []),
    ...(requiredSkills.some(skill => skill.references.length > 0) ? ['read_agent_skill'] : []),
  ])]
  if (!backendOwnsModel && requiredSkills.length > 0) {
    const selectedModel = catalog?.models.find(item => item.id === model)
    if (hasImages && selectedModel?.vision !== true) {
      throw new Error('当前模型未启用视觉理解，不能用它分析所附图片，请选择支持视觉的模型')
    }
    if (requiredTools.length > 0 && selectedModel?.tools !== true) {
      throw new Error('当前专家或技能需要工具调用，请选择已启用工具能力的模型')
    }
  }

  // 历史消息与会话级系统提示：取全量已完成消息（分页拉齐）而非滑动窗口，
  // 保证请求前缀（system + 历史）逐轮稳定以命中上游 prefix cache
  const conversation = await fetchConversationHistory(input.conversationId)
  // 会话来源（哪种 Agent 跑的）落一份到 Go 侧：本地偏好只负责 UI 锁定，这一份
  // 保证换设备 / 清缓存后仍然能回答「这条对话当初是谁跑的」。写失败不阻断发送。
  const agentKind = conversationAgentKind(selectedAgent)
  if (agentKind && conversation.agentKind !== agentKind) {
    void updateLocalEditorAiConversation(input.conversationId, { agentKind })
      .catch(error => console.warn('[AI] Failed to persist conversation agent kind:', error))
  }
  const historyMessages: EditorAiHistoryMessage[] = conversation.messages
    .filter((m) =>
      (m.role === 'user' || m.role === 'assistant') && m.status === 'completed' && !!m.content?.trim())
    .slice(-AI_HISTORY_MAX_MESSAGES)
    .map((m) => ({
      role: m.role === 'assistant' ? 'assistant' as const : 'user' as const,
      // 用户气泡里存的是原话，送模要用当初那条完整提示词（含技能原文）。
      content: m.role === 'user' ? readModelPrompt(m.metadata) ?? m.content : m.content,
    }))

  // 持久化用户消息 + assistant 流式占位（内容选择与 web 端一致）
  const persistedImages = filterPersistableEditorAiImageReferences(
    await persistLocalEditorAiImages(input.images ?? [], input.conversationId, handlers.signal),
  )
  // 把这一轮的「现场」记进渲染层：生图模式与否、附件回环引用、本轮已出图次数。
  // 桥上的 generate_image 只能从这里读（MCP 调用看不到 run 输入），口径与内建循环一致。
  beginAgentTurn({ conversationId: input.conversationId, imageMode: input.generateImage === true, images: persistedImages })
  // 用户气泡写用户自己的话；带技能时完整提示词另存一份进 metadata 供下一轮取回。
  const modelPrompt = input.prompt?.trim() || input.selectedText?.trim() || input.currentParagraph?.trim() || action
  const displayPrompt = input.userPrompt?.trim() || modelPrompt
  // 「123」「321」这类没有任何文字的消息：先把这一轮定性为「没有任务」，再交给模型。
  // 只靠系统提示时，模型仍会把它当文章 key 去搜索并挑一篇改（2026-10-28 反馈的真实对话）。
  // 只在对话模式生效：带选区/段落的动作请求合同是「产出替换文本」，不能反过来提问。
  const intentHint = !input.selectedText && !input.currentParagraph && isIntentlessPrompt(input.prompt)
    ? INTENTLESS_PROMPT_HINT
    : ''
  // 对话附件的真实地址：模型只能抄这些，落稿时应用会把字节收进文章文件夹。
  const attachmentHint = buildAttachmentAddressHint(persistedImages)
  // 一键成文：入口提示词或用户自己的话明确要「直接写」时，这一轮不许反问，直接成文
  // 并落稿。内建循环靠「压根不装 ask_user_question」实现；Agent runtime 那条路拿不到
  // 可按轮次增删的工具表（Mastra 暴露的 MCP 工具是静态的），只能靠这段约束顶上。
  // 带选区/段落时合同本来就是「产出替换文本」，不算一键成文。
  const oneShotEssayTaskHint = !input.selectedText && !input.currentParagraph
    && /一键成文|自动成文|直接写|one shot|instant essay/i.test(input.prompt || '')
    ? 'This turn is a one-shot generation: do NOT ask the user anything — no questions in prose, no ask_user_question — produce the complete article now and call article_propose_draft in the same turn.'
    : ''
  const userMetadata = {
    ...(persistedImages.length ? { images: persistedImages } : {}),
    ...(modelPrompt !== displayPrompt ? { modelPrompt } : {}),
    ...(input.skillChip ? { skill: input.skillChip } : {}),
  }
  const userMessage = await appendLocalEditorAiMessage(input.conversationId, {
    role: 'user',
    content: displayPrompt,
    status: 'completed',
    model,
    action,
    ...(Object.keys(userMetadata).length ? { metadata: userMetadata } : {}),
  })
  const assistantMessage = await appendLocalEditorAiMessage(input.conversationId, {
    role: 'assistant',
    content: '',
    status: 'streaming',
    model,
    action,
  })
  handlers.onPersisted?.({
    userMessageId: userMessage.id,
    assistantMessageId: assistantMessage.id,
  })

  let partialContent = ''
  let traceBlocks: EditorAiTraceBlock[] = []
  let generationUsage: EditorAiUsage | undefined
  const generationStartedAt = performance.now()
  const onEvent = (event: EditorAiStreamEvent) => {
    traceBlocks = reduceEditorAiTrace(traceBlocks, event)
    handlers.onEvent?.(event)
  }
  const modelRoute = {
    mode: hasImages ? 'vision' : 'primary',
    outputModel: model,
  }
  const buildTraceMetadata = () => {
    try {
      const blocks = JSON.parse(JSON.stringify(traceBlocks)) as EditorAiTraceBlock[]
      for (const block of blocks) {
        if (block.type === 'tool' && (block.name.startsWith('mcp_') || block.name === 'read_agent_skill')) {
          block.output = { redacted: true }
        }
      }
      const parsed = editorAiMessageMetadataSchema.safeParse({
        type: 'assistant_trace',
        blocks,
        modelRoute,
        durationMs: Math.max(0, Math.round(performance.now() - generationStartedAt)),
        ...(generationUsage ? { usage: generationUsage } : {}),
        ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
      })
      return parsed.success ? parsed.data : undefined
    } catch {
      return undefined
    }
  }
  /**
   * 主回复落库后异步补「快捷胶囊」。只给聊天式回复加：生图、带选区 / 段落的正文替换请求
   * 以及非 custom 的编辑动作都不是对话回合，预测「用户下一句」没有意义。
   */
  const requestFollowUpSuggestions = (persisted: { content: string; metadata?: unknown }) => {
    if (input.generateImage === true) return
    if (input.selectedText || input.currentParagraph) return
    if (action !== 'custom') return
    if (!persisted.content.trim()) return
    void generateFollowUpSuggestionsForMessage({
      messageId: assistantMessage.id,
      content: persisted.content,
      metadata: persisted.metadata,
      // 外部 CLI 的模型标识（如 opus / sonnet）不是桌面 /v1 代理认的 provider:model，留空回落默认对话模型。
      ...(selectedAgent?.backend === 'external' ? {} : { model }),
      userText: displayPrompt,
      ...(handlers.signal ? { signal: handlers.signal } : {}),
      ...(handlers.onAssistantMessageUpdated ? { onUpdated: handlers.onAssistantMessageUpdated } : {}),
    })
  }
  try {
    if (useAgentRuntime) {
      // 外部 CLI 自带 agent persona（Claude Code / Codex / opencode 用各自的
      // AGENTS.md 与内置提示）。这里只透传
      // 用户自己写的身份提示，不注入编辑器写作助手人格——否则通用 Agent 会被
      // 约束成对话写作伙伴，既不规划也不主动调用工具。
      const identity = [expertIdentity, conversation.systemPrompt?.trim()].filter(Boolean).join('\n\n')
      const messages = buildEditorAiMessages({
        ...input,
        action,
        systemPrompt: identity || undefined,
        historyMessages,
      }).filter(message => message.role !== 'system' || Boolean(identity))
      const sceneContext = sceneId ? buildBuiltinSkillContext(input.prompt || action, Object.values(AGENT_TOOL_CATALOG).flatMap(tools => tools.map(tool => tool.name)), sceneId) : ''
      const lastMessage = messages[messages.length - 1]
      messages[messages.length - 1] = { ...lastMessage, text: [sceneContext, libraryViewHint, lastMessage.text].filter(Boolean).join('\n\n') }
      const task = [intentHint, oneShotEssayTaskHint, requiredSkillContext, attachmentHint, messages.map(message => `## ${message.role}\n${message.text}`).join('\n\n')].filter(Boolean).join('\n\n')
      const token = await GetAgentToken()
      if (!token) throw new Error('本地 Agent 服务未就绪')
      // Mastra 的模型来自桌面模型源（sidecar 走桌面 /v1 代理），必须把 resolveAssistantRoute
      // 解析出的 provider:model 原样带给它；external 自带模型，仍透传用户在界面上选的
      // input.model（保持这两条老路逐字不变）。
      const agentRunModel = selectedAgent?.backend === 'mastra' ? model : input.model
      const response = await fetch(`${endpoint.baseURL.replace(/\/v1\/?$/, '')}/ai/agent/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        // workspace 声明这一次任务在做什么：后端据此选外部 CLI 的工作目录
        // （资源库操作 → 资源库目录，文章创作 → 文章工作区）。不声明时后端
        // 按文章创作处理。
        //
        // images 必须是「已持久化的回环引用」（上面 persistedImages，形如
        // http://127.0.0.1:<port>/ai/input-image/<id>），绝不能传 input.images 里
        // 的原始 data: URL：一张普通照片的 base64 就远超请求体上限
        // （MaxAgentTaskBytes + 64 KiB），请求会被 400 挡掉。服务端拿这些回环引用
        // 走 readImageInput → downloadImage 取出图片并落进本轮工作目录。
        // reasoningEffort 只在用户明确选了 low/medium/high 时才带上（default 表示用模型或
        // CLI 自己的默认值）；后端按预设翻成 --effort / model_reasoning_effort / --variant。
        body: JSON.stringify({ task, zineRequestId: input.zineTarget.requestId, requiredTools, agentId: selectedAgent?.id, model: agentRunModel, ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}), ...(persistedImages.length ? { images: persistedImages } : {}), ...(options?.workspace ? { workspace: options.workspace } : {}), ...(options?.workspaceTarget ? { workspaceTarget: options.workspaceTarget } : {}) }),
        signal: handlers.signal,
      })
      partialContent = await consumeAgentStream(response, {
        signal: handlers.signal,
        onEvent,
        onChunk: chunk => { partialContent += chunk; handlers.onChunk(chunk) },
        onContent: content => {
          partialContent = content
          handlers.onContent?.(content)
        },
        onUsage: usage => { generationUsage = usage; handlers.onUsage?.(usage) },
        onWorkspace: workspace => handlers.onAgentWorkspace?.(workspace),
      })
      const traceMetadata = buildTraceMetadata()
      await FinishEditorAiMessage({ messageId: assistantMessage.id, status: 'completed', content: partialContent, model,
        ...(traceMetadata === undefined ? {} : { metadata: traceMetadata }),
      })
      handlers.onDone?.()
      requestFollowUpSuggestions({ content: partialContent, metadata: traceMetadata })
      return
    }
    const modelOption = (await getLocalStoryAiModels()).models.find(item => item.id === model)
    const supportsTools = modelOption?.tools === true
    // Agent 扩展（Skill / MCP）由一处构建，编辑器直改（zine）复用同一个函数，见
    // buildDesktopAgentExtensionTools。
    let agentExtensionSystemContext = ''
    let matchedSkills: AgentSkill[] = []
    let runtimeTools: Record<string, EditorAiRuntimeTool> | undefined
    if ((input.useAgentExtensions || skillIds.length > 0) && supportsTools) {
      const extension = await buildDesktopAgentExtensionTools({
        conversationId: input.conversationId,
        prompt: input.prompt || action,
        disabledSkillIds: input.disabledAgentSkillIds,
        selectedSkillIds: skillIds,
        useMcp: input.useAgentMcpTools !== false,
        enabledMcpServerIds: input.enabledAgentMcpServerIds,
      })
      matchedSkills = extension.matchedSkills
      agentExtensionSystemContext = extension.systemContext
      runtimeTools = extension.tools
    }

    // 文章工具（列出/读取用户自己的文章）：与页面无关 —— 任何页面提到「我写的文章」都用得上，
    // 且只读，误调一次也只是白读一次。没有它们，用户问「最近写的文章」时模型手上一个工具都没有，
    // 只能反问用户把文章贴进来（2026-10 报障的原始现象）。
    let articleToolsHint = ''
    // 没有任务的一轮（「123」这种）不摆文章搜索工具：只靠提示词时模型仍会拿这个数字
    // 去 list_articles 里撞一篇出来，然后顺着改写（2026-10-28 反馈）。工具不在手边，
    // 它就只能先问用户想做什么；用户回答后下一轮工具照常可用。
    if (supportsTools && !intentHint) {
      runtimeTools = { ...(runtimeTools || {}), ...buildArticleTools() }
      articleToolsHint = ARTICLE_TOOLS_HINT
    }

    // 照片事实工具（按 id 查拍摄元数据）：同样与页面无关、只读。「AI 创作」从照片库带
    // 照片 id 进对话后，成文里的时间/地点/器材必须来自这里，而不是模型的想象。
    //
    // 与它一起装的是资源库检索（library_search_assets + library_list）：photos_context 只认
    // 「已经在对话里」的 id，用户在 AI 对话页问「最近添加了哪些照片」时手上其实一个查询
    // 工具都没有，于是去 run_command 里 ls / find（那是文章工作区，资源库不在那儿），最后
    // 反问用户「粘贴照片 id」（2026-10 真实对话）。检索默认查**所有**已登记的资源库（用户
    // 可能有好几个，只有一个是打开着的），不切换用户当前的库；结果在消息里渲染成缩略图
    // 网格，模型只需写一两句概括。三个工具都只读，误调一次只是白查一次。
    let photosToolsHint = ''
    if (supportsTools) {
      runtimeTools = { ...(runtimeTools || {}), ...buildPhotosTools(), ...buildLibrarySearchTools(), ...buildLibraryViewTools() }
      // hint 第一句是运行时生成的「今天几号 + 星期」：模型看不见系统时钟，不给它日期就
      // 只能猜（2026-10-29 实测里它因此没法构造 addedAfter/addedBefore）。
      photosToolsHint = [PHOTOS_CONTEXT_TOOL_HINT, buildLibrarySearchToolHint()].join(' ')
    }

    // 当前日期时间（get_current_datetime）：模型看不见时钟，「今天几号 / 现在几点 / 距离某天
    // 还有几天 / 文章里落今天的日期」都要从这里取，而不是猜训练数据里的年份或反问用户。
    // 只读、无副作用，与页面无关，因此只要模型能调工具就装上。
    let datetimeToolHint = ''
    if (supportsTools) {
      runtimeTools = { ...(runtimeTools || {}), ...buildCurrentDateTimeTools() }
      datetimeToolHint = CURRENT_DATETIME_TOOL_HINT
    }

    // 按 Session ID 读取历史会话（read_conversation）：用户从对话列表右键「复制 Session ID」
    // 交给 Agent 后，用它回到本地 editor-ai.db 里那条会话的原始消息（只读，支持分页）。
    // 与页面无关，只要模型能调工具就装上。
    let conversationToolsHint = ''
    if (supportsTools) {
      runtimeTools = { ...(runtimeTools || {}), ...buildConversationTools() }
      conversationToolsHint = CONVERSATION_TOOLS_HINT
    }

    // 「执行命令」（run_command）：在用户的文章工作区里跑 shell 命令，做只读文章工具做不了的事
    // （统计、批量改名、转格式、git 状态）。每次调用都要用户在审批条上点「允许本次」——
    // riskClass 为 execute，审批条对 execute 不提供记住/本会话，因此装上它不会扩大
    // 无人确认的权限面；不可用时不装，模型从工具清单里就知道自己没有 shell。
    if (supportsTools) {
      runtimeTools = { ...(runtimeTools || {}), ...buildRunCommandTools({ conversationId: input.conversationId }) }
    }

    // 页面工具（读当前文章 + 改当前正文）：始终摆在模型面前。页面没打开时执行体会
    // 回一句可读原因，模型据此请用户先打开文章；用户不必再把正文复制进对话框。
    let pageContextHint = ''
    if (supportsTools) {
      runtimeTools = { ...(runtimeTools || {}), ...buildPageContextTools() }
      pageContextHint = buildPageToolsHint()
    }

    // 运营工作台（ops_read_radar / ops_add_link）：与页面工具同构，对象是一批素材。
    // 同样始终摆在模型面前；不在运营页时执行体会说明当前没有打开的雷达批次。
    let opsHint = ''
    if (supportsTools) {
      runtimeTools = { ...(runtimeTools || {}), ...buildOpsTools() }
      opsHint = buildOpsToolsHint()
    }

    // 社媒平台 · 账号管理：与页面无关，始终摆在模型面前；写操作由权限闸门在 confirm 档弹审批卡。
    // 真实登录（social_login_account）的卡片内联在当前对话的消息流里（挂在这条助手消息下），
    // 所以把 conversationId 与 anchorMessageId 都带进去。
    let socialAccountsHint = ''
    if (supportsTools) {
      runtimeTools = {
        ...(runtimeTools || {}),
        ...buildSocialAccountTools({ conversationId: input.conversationId, anchorMessageId: assistantMessage.id }),
      }
      socialAccountsHint = SOCIAL_ACCOUNT_TOOLS_HINT
    }

    // 影集（zine）：与页面 / 运营工具不同，这里不按「有没有打开」增删工具。能力面
    // 已经统一，目标没打开时工具会回一句可读的原因，模型据此请用户先打开项目。
    // 唯一例外是「没有任务」的输入（“123”这类），那一轮不摆任何可操作工具，免得
    // 模型拿它去撞一个项目或跨页。
    // 写走宿主既有的校验 → 模拟 → 可撤销改动集管线，和内建设计助手是同一条路。
    let zineToolsHint = ''
    if (supportsTools && !intentHint) {
      runtimeTools = { ...(runtimeTools || {}), ...buildZineTools(input.conversationId, input.zineTarget) }
      zineToolsHint = buildZineToolsHint(input.zineTarget)
    }

    // 编辑器直控：目标没打开时同样保留工具（会回一句可读原因），没有任务的一轮除外。
    // 它作用在当前挂载的编辑器实例上，没有逐次确认 —— 改正文优先由 page_apply_edit
    // 走差异确认，这里只做格式 / 选区 / 实时状态。
    let editorToolsHint = ''
    if (supportsTools && !intentHint) {
      runtimeTools = { ...(runtimeTools || {}), ...buildEditorTools() }
      editorToolsHint = buildEditorToolsHint()
    }

    // 网络搜索（web_search）：只要「系统设置 · AI · 网络搜索」选了通道就装上。
    // 不装的时候模型看不见这个工具，也就不会说「我去搜一下」再碰壁 —— 这正是
    // 未配置搜索渠道时最省事的表现。搜索不依赖用户开着哪一页，所以不做页面判断。
    let webSearchHint = ''
    if (supportsTools) {
      const searchTools = await buildWebSearchTools()
      if (searchTools) {
        runtimeTools = { ...(runtimeTools || {}), ...searchTools }
        webSearchHint = WEB_SEARCH_TOOL_HINT
      }
    }

    // 决策（decide）：搜索给材料，决策给结论。只在「结论会影响下一步动作」
    // 且标准能被写清楚时才值得问（审核、分类、分级、在数个方案里按用户已说明的
    // 偏好挑一个）。与搜索不同，这里不做配置前置判断：能力挂在官网账号上，
    // 服务不可用时工具会返回一句可读的降级说明，模型据此回退到自己的判断。
    let decideHint = ''
    if (supportsTools) {
      runtimeTools = { ...(runtimeTools || {}), ...buildDecisionTools() }
      decideHint = DECIDE_TOOL_HINT
    }

    // 一键成文防回弹：入口提示词或用户自己的话明确要「直接写」时，这一轮把提问工具
    // 整个收起来。只靠提示词约束时模型偶尔仍会「顺手」抛一堆问题（2026-10-25 实测反馈），
    // 宁可这一轮它手上没有这个工具。
    const oneShotEssay = supportsTools && /一键成文|自动成文|直接写|one shot|instant essay/i.test(input.prompt || '')
    let oneShotEssayHint = ''

    // 向用户提问（ask_user_question）：模型卡在「只有用户才知道」的地方时，在 AI 回复里
    // 内联显示一张选择卡（挂在这条助手消息下面），用户点选或写一句，答案作为工具结果回到
    // 模型手里。聊天与生图两种模式都装 —— 槽位问答、方案二选一都会用到它。
    let userQuestionHint = ''
    if (supportsTools && !oneShotEssay) {
      runtimeTools = {
        ...(runtimeTools || {}),
        ...buildUserQuestionTools({ conversationId: input.conversationId, anchorMessageId: assistantMessage.id }),
      }
      userQuestionHint = USER_QUESTION_HINT
    }
    if (oneShotEssay) {
      oneShotEssayHint = 'This turn is a one-shot generation: do NOT ask the user anything — no questions in prose, no ask_user_question — produce the complete article now and call article_propose_draft in the same turn.'
    }

    // 成文落稿（article_propose_draft）：Agent 把成文交给用户确认落为本地草稿。
    // 与提问卡一样贴在输入框上方；预览卡没挂载时 buildArticleDraftTools 返回空对象，
    // 模型从工具清单里就知道这条路不可走。
    let articleDraftHint = ''
    if (supportsTools) {
      runtimeTools = { ...(runtimeTools || {}), ...buildArticleDraftTools({ conversationId: input.conversationId, anchorMessageId: assistantMessage.id }) }
      articleDraftHint = hasArticleDraftSurface() ? ARTICLE_DRAFT_TOOL_HINT : ''
    }

    // 生图工具：只在生图模式（input.generateImage）且模型能调工具时装上。
    // 装在这里而不是无条件装，是因为聊天模式下让模型突然开始画图是另一个模式对用户的承诺。
    // 真正出图仍由 Go 侧 /ai/generate 完成，图片作为独立的助手消息落库，所以对话流断了
    // 也不影响已经发出去的那次生成（工具内部用自己的 AbortController，见 image-generation-tool）。
    let imageToolHint = ''
    if (supportsTools && input.generateImage) {
      // Skill 里留给用户本人填的槽位（`PLACE: [optional]` 这类）必须先认出来：
      // 只要 Skill 写了 optional 并给了留空规则，模型就会直接留空开画，
      // 一声不吭替用户定了地点、日期、文案。
      const userSlots = detectUserSlots(input.prompt || '')
      // 槽位问答会把一次生图拆成两轮，照片只在第一轮 —— 当轮没附件时回落到会话里
      // 最近那张用户照片，否则图生图会静默退化成文生图（模型只能照着自己上一轮的
      // 文字描述重画，照片里的细节全丢）。
      const referenceImages = persistedImages.length > 0
        ? persistedImages
        : readRecentUserImageRefs(conversation.messages)
      runtimeTools = {
        ...(runtimeTools || {}),
        ...buildImageGenerationTools({
          conversationId: input.conversationId,
          endpointBaseURL: endpoint.baseURL,
          imageModel: input.imageModel,
          imageSize: input.imageSize,
          images: referenceImages,
          userSlots,
        }),
      }
      imageToolHint = buildImageToolHint(userSlots, referenceImages.length > 0)
    }

    // 内建场景 Skill：工具清单 + 场景目录常驻，命中关键词的场景才展开完整指引。
    // 工具名必须取这一轮真实合并后的 runtimeTools —— 模型据此知道自己能不能读文章、
    // 能不能读当前文档，而不是靠猜（模型看不见自己的工具表，只看得到这段文字）。
    const builtinSkillContext = buildBuiltinSkillContext(
      input.prompt || action,
      runtimeTools ? Object.keys(runtimeTools) : [],
      sceneId,
    )

    const finalPrompt = input.prompt
    const messages = buildEditorAiMessages({
      action,
      prompt: finalPrompt,
      title: input.title,
      selectedText: input.selectedText,
      currentParagraph: input.currentParagraph,
      contextBefore: input.contextBefore,
      contextAfter: input.contextAfter,
      systemPrompt: [
        expertIdentity,
        conversation.systemPrompt,
      ].filter(Boolean).join('\n\n') || undefined,
      images: input.images,
      historyMessages,
      // 这一轮手上真有什么工具，只有这里知道（模型看不见自己的工具表）。有工具的聊天
      // 模式换成「该动手就动手」那份系统提示，否则它会把改写方案复述一遍再反问要不要改。
      hasTools: Boolean(runtimeTools && Object.keys(runtimeTools).length > 0),
    })
    const missingRequiredTools = requiredTools.filter(name => !runtimeTools?.[name])
    if (missingRequiredTools.length > 0) throw new Error(`本轮缺少 Skill 必需工具：${missingRequiredTools.join('、')}`)
    const turnContext = [intentHint, attachmentHint, requiredSkillContext, builtinSkillContext, libraryViewHint, userQuestionHint, oneShotEssayHint, articleDraftHint, imageToolHint, agentExtensionSystemContext, pageContextHint, opsHint, socialAccountsHint, zineToolsHint, editorToolsHint, articleToolsHint, conversationToolsHint, photosToolsHint, datetimeToolHint, webSearchHint, decideHint].filter(Boolean).join('\n\n')
    if (turnContext) {
      // 追加到当前用户消息而不是首条 system 提示：技能匹配随每轮输入变化，
      // 改动 system 会让请求前缀每轮不同，prefix cache 永远无法命中
      // （AI SDK 会把所有 system 消息合并到最前，后置 system 也绕不开）。
      const lastMessage = messages[messages.length - 1]
      messages[messages.length - 1] = {
        ...lastMessage,
        text: [turnContext, lastMessage.text].join('\n\n'),
      }
    }


    const fullContent = await streamEditorAiText({
      endpoint,
      model,
      messages,
      signal: handlers.signal,
      // 内建循环直接执行工具，不走 MCP 注册表；业务写入的权限闸门在这里统一套上，
      // 保证与三条桥（Mastra / 外部 CLI）同一档权限、同一套确认语义。
      tools: runtimeTools
        ? guardAgentRuntimeTools(runtimeTools, { conversationId: input.conversationId })
        : runtimeTools,
      reasoningEffort: input.reasoningEffort,
      onEvent,
      onUsage: (usage) => {
        generationUsage = usage
        handlers.onUsage?.(usage)
      },
      onChunk: (chunk) => {
        partialContent += chunk
        handlers.onChunk(chunk)
      },
    })
    partialContent = fullContent
    handlers.onContent?.(fullContent)
    const traceMetadata = buildTraceMetadata()
    await FinishEditorAiMessage({
      messageId: assistantMessage.id,
      status: 'completed',
      content: fullContent,
      model,
      ...(traceMetadata === undefined ? {} : { metadata: traceMetadata }),
    })
    handlers.onDone?.()
    requestFollowUpSuggestions({ content: fullContent, metadata: traceMetadata })
  } catch (error) {
    const aborted = handlers.signal?.aborted || error instanceof Error && error.name === 'AbortError'
    const message = aborted
      ? '生成已中断'
      : error instanceof Error ? error.message : 'AI 生成失败'
    const traceMetadata = buildTraceMetadata()
    await FinishEditorAiMessage({
      messageId: assistantMessage.id,
      status: aborted ? 'stopped' : 'failed',
      content: partialContent,
      error: message,
      model,
      ...(traceMetadata === undefined ? {} : { metadata: traceMetadata }),
    }).catch(() => {})
    throw error
  }
}

export async function streamDesktopAgentGenerate(
  input: DesktopAgentGenerateInput,
  handlers: StoryAiStreamHandlers & { onContent?: (content: string) => void } & DesktopAgentHandlers,
  options?: { workspace?: AgentWorkspaceScope; workspaceTarget?: string },
): Promise<void> {
  // AI 对话页默认声明 library（它能 @ 资源库素材）：外部 CLI 的工作目录落在当前
  // 本地资源库根目录。对话绑了工作区、并且选了具体落点之后，页面会把归属与落点一起传
  // 进来，那一轮的工作目录就收窄到那个文件夹 / 这篇文章。
  await streamStoryAiGenerate('', input, handlers, options ?? { workspace: 'library' })
}


/**
 * 悬浮助手的 zine 场景走桌面 Agent runtime：与 AI 助手同一条链路。
 *
 * `workspace: 'zine'` 现在只声明这一轮的工作目录（配置目录下的 zine 沙箱）；能力面
 * 与其它入口相同 —— 后端会把 desktop / zine / editor 三份 MCP 都交给 Agent，做什么
 * 由用户和模型自己决定。
 */
export async function streamDesktopZineAgentGenerate(
  input: DesktopAgentGenerateInput,
  handlers: StoryAiStreamHandlers & { onContent?: (content: string) => void } & DesktopAgentHandlers,
): Promise<void> {
  await streamStoryAiGenerate('', input, handlers, { workspace: 'zine' })
}

/**
 * 悬浮球走这条：链路与上面两条完全相同，`workspace: 'article'` 只决定工作目录
 * （文章工作区），能力面仍是全套。
 *
 * 四个场景（文章编辑、运营工作台、影集编辑器、本地资源库）都复用这条通道 —— 场景不
 * 分叉发送路径，而是由 `input.scene` 声明：它只改提示的先后（当前场景的说明书无条件
 * 展开、命中的其他场景降为备选），一个工具都不增删。这才是「以当前场景为主、其他场景
 * 为辅」：球站在文章页时，用户随口一句「这段太啰嗦」不需要命中任何关键词也能拿到改稿
 * 指引，同时他仍然可以问「资源库里上周拍了什么」。主 AI 对话不声明场景，行为不变。
 */
export async function streamDesktopArticleAgentGenerate(
  input: DesktopAgentGenerateInput,
  handlers: StoryAiStreamHandlers & { onContent?: (content: string) => void } & DesktopAgentHandlers,
): Promise<void> {
  await streamStoryAiGenerate('', input, handlers, { workspace: 'article' })
}

/**
 * 编辑器直控场景（editor）：与上面几条同一条链路，`workspace: 'editor'` 只决定工作
 * 目录；能力面仍是全套（desktop / zine / editor）。
 *
 * 三条写通道的分工写在各自的工具说明里：改稿走 page_apply_edit（带差异确认），
 * 影集走 zine_submit_operations（可整批撤销），编辑器格式 / 选区走 editor_*（无二次
 * 确认）。模型按用户的意思挑，而不是按自己被注入在哪一份目录里挑。
 */
export async function streamDesktopEditorAgentGenerate(
  input: EditorAiGenerateInput,
  handlers: StoryAiStreamHandlers & { onContent?: (content: string) => void } & DesktopAgentHandlers,
): Promise<void> {
  await streamStoryAiGenerate('', input, handlers, { workspace: 'editor' })
}

/** 注入给共享编辑器的本地 AI 接口实现 */
export const editorAiLocal: EditorAiApi = {
  getStoryAiModels,
  getEditorAiConversations,
  createEditorAiConversation,
  getEditorAiConversation,
  deleteEditorAiConversation,
  clearEditorAiConversation,
  appendEditorAiMessage: async (_token, conversationId, input) => (
    await appendLocalEditorAiMessage(conversationId, input)
  ),
  finishEditorAiMessage: async (_token, messageId, input) => (
    await finishLocalEditorAiMessage(messageId, input)
  ),
  updateEditorAiTaskState: async (_token, messageId, state) => (
    await updateLocalEditorAiTaskState(messageId, state)
  ),
  polishStoryAiPrompt,
  streamStoryAiGenerate,
}
