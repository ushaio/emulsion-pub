// 系统设置 · 模型配置的类型与纯函数（规范化、保存载荷、上下文窗口推断）

import { isRecord } from '@/pages/settings/shared'
import { findAiPrompt } from '@/lib/ai/prompts'
import { normalizeExpertSkillIds } from '@/lib/agent/required-skills'
import { normalizeAgentPermissionMode, type AgentPermissionMode } from '@/lib/agent/permission-mode'

/** 模型配置页左栏的视图切换：模型源 / Agent / 网络搜索 */
export type AiSettingsView = 'providers' | 'agents' | 'search'

/**
 * 供应商类型：既记录协议族，也记录下拉框里选中的是哪家预置供应商。
 *
 * 对话接口各家都是 OpenAI 兼容，因此真正需要区分的只有**图像协议**：`dashscope`
 * 走百炼自己的异步图像编辑接口，其余类型都走兼容 OpenAI 的 /images/generations
 * 与 /images/edits（Go 侧遇到未知类型同样回落到兼容 OpenAI）。空值与未知值一律按
 * openai 处理，老配置无需回填。
 */
export type AiProviderType =
  | 'openai'
  | 'openai-official'
  | 'dashscope'
  | 'deepseek'
  | 'zhipu'
  | 'moonshot'
  | 'siliconflow'
  | 'volcengine'
  | 'openrouter'
  | 'ollama'

/** 供应商图标的键；具体官方品牌图形见 components/icons/ProviderIcons.tsx 与 ProviderTypeIcon.tsx */
export type AiProviderIconKey =
  | 'generic'
  | 'openai'
  | 'dashscope'
  | 'deepseek'
  | 'zhipu'
  | 'moonshot'
  | 'siliconflow'
  | 'volcengine'
  | 'openrouter'
  | 'ollama'

export interface AiProviderTypeOption {
  value: AiProviderType
  label: string
  hint: string
  /** 默认接入点；选中时填进「API 地址」，之后用户仍可改 */
  baseUrl?: string
  icon: AiProviderIconKey
}

/**
 * 供应商类型下拉项与说明；顺序即下拉顺序，第一项是默认值。
 *
 * `baseUrl` 是该类型的**默认接入点**：选中它时顺手填进「API 地址」，之后用户仍可改成自己的
 * 域名 / 地域（百炼就有按 WorkspaceId 与地域分的专属域名）。「兼容 OpenAI API」不给默认值 ——
 * 这条路既可能是官方 OpenAI，也可能是自部署端点，没有能猜对的那个地址，留空反而更清楚。
 *
 * 除百炼外，各家预置都共用兼容 OpenAI 的图像协议；它们的差异在默认接入点与模型清单，
 * 因此只是「选类型 = 填地址」的便利，不会改变生图 / 改图的请求形状。
 */
export const AI_PROVIDER_TYPES: AiProviderTypeOption[] = [
  {
    value: 'openai',
    label: '兼容 OpenAI API',
    hint: '通用：文生图走 /images/generations、改图走 /images/edits，绝大多数第三方服务与自部署端点都适用。',
    icon: 'generic',
  },
  {
    value: 'openai-official',
    label: 'OpenAI 官方',
    hint: 'OpenAI 官方端点，对话与图像都走标准 OpenAI 协议。',
    baseUrl: 'https://api.openai.com/v1',
    icon: 'openai',
  },
  {
    value: 'dashscope',
    label: '阿里百炼',
    hint: '按百炼自己的协议发图：图生图在 /images/generations 上带 image 字段，局部重绘走万相图像编辑的异步接口（需选用支持蒙版的模型，如 wanx2.1-imageedit）。',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    icon: 'dashscope',
  },
  {
    value: 'deepseek',
    label: 'DeepSeek 深度求索',
    hint: '对话走 OpenAI 兼容接口；DeepSeek 目前不提供图像生成，图片模型请另选模型源。',
    baseUrl: 'https://api.deepseek.com/v1',
    icon: 'deepseek',
  },
  {
    value: 'zhipu',
    label: '智谱 GLM',
    hint: '智谱开放平台的 v4 接口，对话与 CogView 生图都沿用 OpenAI 形状；具体尺寸以官方文档为准。',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    icon: 'zhipu',
  },
  {
    value: 'moonshot',
    label: '月之暗面 Kimi',
    hint: '月之暗面的 OpenAI 兼容接口；目前只提供对话能力，生图请另选模型源。',
    baseUrl: 'https://api.moonshot.cn/v1',
    icon: 'moonshot',
  },
  {
    value: 'siliconflow',
    label: '硅基流动 SiliconFlow',
    hint: '硅基流动的 OpenAI 兼容网关，聚合多家对话与图像模型；图像模型名按平台清单填写。',
    baseUrl: 'https://api.siliconflow.cn/v1',
    icon: 'siliconflow',
  },
  {
    value: 'volcengine',
    label: '火山引擎方舟',
    hint: '火山方舟（豆包）的 v3 接口，OpenAI 兼容；图片模型如 doubao-seedream 按控制台里的端点填写。',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    icon: 'volcengine',
  },
  {
    value: 'openrouter',
    label: 'OpenRouter',
    hint: 'OpenRouter 的聚合网关，对话模型齐全；不提供 OpenAI 形状的生图接口，生图请另选模型源。',
    baseUrl: 'https://openrouter.ai/api/v1',
    icon: 'openrouter',
  },
  {
    value: 'ollama',
    label: 'Ollama 本地',
    hint: '本机 Ollama 的 OpenAI 兼容端点（默认 11434）；API Key 可留空，仅在本机使用。',
    baseUrl: 'http://127.0.0.1:11434/v1',
    icon: 'ollama',
  },
]

/** 把任意值归一成已知的供应商类型 */
export function normalizeAiProviderType(value: string): AiProviderType {
  return AI_PROVIDER_TYPES.some(item => item.value === value) ? (value as AiProviderType) : 'openai'
}

/** 供应商类型 → 品牌图标键。旧配置没写 type 时按「兼容 OpenAI API」的通用标志显示 */
export function aiProviderIconKey(type: string): AiProviderIconKey {
  const normalized = normalizeAiProviderType(type)
  return AI_PROVIDER_TYPES.find(item => item.value === normalized)?.icon ?? 'generic'
}

export interface AiProviderConfig {
  base_url: string
  api_key: string
  models: string[]
  image_models: string[]
  vision_models: string[]
  tool_models: string[]
  structured_output_models: string[]
  context_windows: Record<string, number>
  /** 每个模型单次回复的 token 上限；缺省 = 不干预（交给上游默认值）。
   * Go 侧本地 /v1/chat/completions 代理在调用方没带 max_tokens 时补上这个值。 */
  max_output_tokens: Record<string, number>
  /** 该模型源对应的 models.dev 模型源标识，用于提高官方规格匹配准确度 */
  catalog_provider: string
  /** 供应商类型：预置供应商（openai / openai-official / dashscope / deepseek…），
   * 除 dashscope 外都走兼容 OpenAI 的图像协议 */
  type: AiProviderType
  /** 停用：配置留着、不进可选清单、不参与模型解析（Go 侧 `resolveModel` 会直接报错）。
   * 存的是「停用」而不是「启用」，历史配置缺这个字段时按启用处理。 */
  disabled: boolean
}

export interface AiConfig {
  default_model: string
  default_image_model: string
  default_agent_id: string
  providers: Record<string, AiProviderConfig>
  agents: AiAgentProfile[]
  /** 专家：人设与方法，与 agents（运行时）正交。见 AiExpertProfile。 */
  experts: AiExpertProfile[]
  /** 新建对话默认选中的专家；空表示不指定 */
  default_expert_id: string
  /** 场景配置中被用户改过的提示词（键=提示词 id）；默认文案由前端目录提供 */
  prompts: Record<string, string>
  scene_models: Record<string, string>
  /** 网络搜索通道：AI 需要查事实时走哪一家；provider 为空即「关闭」（见 Go 侧 config.AISearchConfig） */
  search: AiSearchConfig
  /** Agent 业务操作权限：read-only / confirm / full-access，见 AiAgentPermissionMode */
  agent_permission_mode: AgentPermissionMode
}

/**
 * 网络搜索通道标识。取值会写进配置文件，改名等于让老用户的选择失效
 * （与 Go 侧 config.AISearchProviderBocha 等常量一一对应）。
 */
export type AiSearchProvider = 'bocha' | 'exa' | 'jina' | 'searxng' | 'tavily'

export interface AiSearchProviderOption {
  value: AiSearchProvider
  label: string
  /** 是否必须有 API Key 才能用 */
  requiresKey: boolean
  /** 是否必须有自己的实例地址（SearXNG 这种自建服务） */
  requiresBaseUrl?: boolean
}

/** 通道清单顺序即左栏顺序：国内可用、免密钥的排在前面，用户不必先翻墙才试得通 */
export const AI_SEARCH_PROVIDERS: AiSearchProviderOption[] = [
  {
    value: 'bocha',
    label: '博查 Bocha',
    requiresKey: true,
  },
  {
    value: 'jina',
    label: 'Jina Reader',
    requiresKey: false,
  },
  {
    value: 'searxng',
    label: 'SearXNG（自建）',
    requiresKey: false,
    requiresBaseUrl: true,
  },
  {
    value: 'tavily',
    label: 'Tavily',
    requiresKey: true,
  },
  {
    value: 'exa',
    label: 'Exa',
    requiresKey: true,
  },
]

/** 与 Go 侧 AISearchDefaultMaxResults / AISearchMaxResultsLimit 保持一致 */
export const AI_SEARCH_DEFAULT_MAX_RESULTS = 5
export const AI_SEARCH_MAX_RESULTS_LIMIT = 10

export interface AiSearchConfig {
  /** 空字符串 = 关闭网络搜索（工具不会出现在模型面前） */
  provider: string
  api_key: string
  base_url: string
  max_results: number
}

export function emptyAiSearchConfig(): AiSearchConfig {
  return { provider: '', api_key: '', base_url: '', max_results: AI_SEARCH_DEFAULT_MAX_RESULTS }
}

export function findAiSearchProvider(value: string): AiSearchProviderOption | undefined {
  return AI_SEARCH_PROVIDERS.find(item => item.value === value)
}

/**
 * 该通道还差什么才算能用。返回 null 表示配好了。
 * 用在详情页与左栏的状态标记上——只说「未配置」而不说差什么是没用的。
 */
export function aiSearchProblem(search: AiSearchConfig): string | null {
  const option = findAiSearchProvider(search.provider)
  if (!option) return '还没有选择搜索通道，AI 不会联网检索。'
  if (option.requiresKey && !search.api_key.trim()) return `${option.label} 需要 API Key。`
  if (option.requiresBaseUrl && !search.base_url.trim()) return `${option.label} 需要填写实例地址。`
  return null
}

export interface AiAgentProfile {
  id: string
  name: string
  enabled: boolean
  backend: AiAgentBackend
  primary_model: string
  text_model: string
  image_model: string
  vision_model: string
  vision_output_mode: AiVisionOutputMode
  system_prompt: string
  max_steps: number
  temperature: number
  /** 外部 Agent（本机已安装的 CLI）预设：claude-code / codex / opencode */
  external_kind: AiExternalKind
  /** 实际启动的真实可执行文件（含 codex 那种「node.exe + JS 入口」组合） */
  external_executable: string
  external_executable_args: string[]
  /** 传给该 CLI 的模型名；留空表示用 CLI 自己的默认模型 */
  external_model: string
  external_permission_mode: AiExternalPermissionMode
}

/**
 * 专家：**谁来思考**（人设 + 方法），不绑定运行时。
 *
 * 与 `AiAgentProfile` 正交 —— Agent 决定「用什么执行」（MO Agent / Mastra / Claude Code…），
 * 专家决定「以什么身份和方法回答」。拆开之后换专家不涉及上下文作者身份，对话中随时可切；
 * 只有运行时（Agent）在发出第一条消息后锁定。
 *
 * 与 Go 侧 `config.AIExpertProfile` 一一对应。不持有凭据，也不持有可执行文件路径。
 */
export interface AiExpertProfile {
  id: string
  name: string
  enabled: boolean
  system_prompt: string
  skill_ids: string[]
  /** 建议模型（provider:model）；空表示跟随所选 Agent / 模型源 */
  suggested_model: string
  /** 建议思考强度；'default' 表示不指定 */
  suggested_reasoning_effort: AiExpertReasoningEffort
  /** 一句话说明擅长什么，用于选择浮层的副标题 */
  tagline: string
}

export type AiExpertReasoningEffort = 'default' | 'low' | 'medium' | 'high'

export type AiAgentBackend = 'external' | 'mastra'

export type AiExternalKind = 'claude-code' | 'codex' | 'opencode'

export type AiExternalPermissionMode = 'read-only' | 'workspace-write' | 'danger-full-access'

/**
 * Agent 业务操作权限：应用自己执行的写入闸门，管所有 Agent（内建 / Mastra / 外部 CLI）
 * 在应用内的业务写入。与外部 CLI 自己的沙箱档位分开：后者只管 CLI 对文件系统的访问。
 */
export type { AgentPermissionMode as AiAgentPermissionMode } from '@/lib/agent/permission-mode'
export { normalizeAgentPermissionMode } from '@/lib/agent/permission-mode'

/** 外部 Agent 预设清单：必须在界面上按行列出，未知预设一律回退到 claude-code */
export const AI_EXTERNAL_KINDS: { kind: AiExternalKind; label: string }[] = [
  { kind: 'claude-code', label: 'Claude Code' },
  { kind: 'codex', label: 'Codex CLI' },
  { kind: 'opencode', label: 'opencode' },
]

export const AI_EXTERNAL_PERMISSION_LABELS: Record<AiExternalPermissionMode, string> = {
  'read-only': '只读（只分析，不改文件）',
  'workspace-write': '可写工作目录（默认）',
  'danger-full-access': '完全访问（跳过审批与沙箱）',
}

export function externalKindLabel(kind: AiExternalKind): string {
  return AI_EXTERNAL_KINDS.find(item => item.kind === kind)?.label ?? '本地 CLI Agent'
}

/**
 * 与 Go 侧 config.NormalizeAgentBackend 同一规则：只放行 external，其余一律 mastra。
 * Mastra 是唯一的内建执行路径，内建模型循环不再是一档可选后端，所以旧配置里的
 * builtin / dsh 在这里改写，而不是报错。
 */
export function normalizeAgentBackend(value: string): AiAgentBackend {
  return value === 'external' ? 'external' : 'mastra'
}

export function normalizeExternalKind(value: string): AiExternalKind {
  return AI_EXTERNAL_KINDS.some(item => item.kind === value) ? value as AiExternalKind : 'claude-code'
}

/**
 * opencode 没有分级沙箱，只有 `--auto` 一档，因此只提供两档权限
 * （与 Go 侧 config.ExternalAgentPermissionModes 保持一致）。
 */
export function externalPermissionModes(kind: AiExternalKind): AiExternalPermissionMode[] {
  return kind === 'opencode'
    ? ['workspace-write', 'danger-full-access']
    : ['read-only', 'workspace-write', 'danger-full-access']
}

/** 「本地 CLI Agent」模型清单里的一项（对应 Go 侧 agent_runtime.ExternalAgentModel） */
export interface AiExternalModel {
  id: string
  label?: string
  source?: string
}

/** 一次模型清单查询的结果（对应 Go 侧 agent_runtime.ExternalAgentModelList） */
export interface AiExternalModelList {
  kind: string
  models: AiExternalModel[]
  source?: string
  detail?: string
}

/** 清单来源的界面用词：让用户知道这个名字是从哪儿读来的 */
export const AI_EXTERNAL_MODEL_SOURCE_LABELS: Record<string, string> = {
  cli: 'CLI',
  gateway: '网关',
  settings: '当前配置',
  builtin: '内置别名',
}

/** 下拉框下方的来源说明；detail 承载「拉不全但不致命」的原因（网关 401、没配 base_url 等） */
export function describeExternalModelList(list: AiExternalModelList): string {
  const label = AI_EXTERNAL_MODEL_SOURCE_LABELS[list.source ?? ''] ?? list.source ?? ''
  const summary = label
    ? `已读取 ${list.models.length} 个可选模型（来源：${label}）`
    : `已读取 ${list.models.length} 个可选模型`
  return list.detail ? `${summary}。${list.detail}` : summary
}

/** 非法档位一律回 workspace-write，绝不静默升级到 danger-full-access */
export function normalizeExternalPermissionMode(kind: string, value: string): AiExternalPermissionMode {
  const modes = externalPermissionModes(normalizeExternalKind(kind))
  return modes.includes(value as AiExternalPermissionMode) ? value as AiExternalPermissionMode : 'workspace-write'
}

export type AiVisionOutputMode = 'vision' | 'primary'

/** 模型能力字段：与模型行中的开关一一对应 */
export type AiCapabilityKey = 'vision_models' | 'tool_models' | 'structured_output_models' | 'image_models'

export const emptyAiConfig: AiConfig = {
  default_model: '', default_image_model: '', default_agent_id: '', default_expert_id: '',
  providers: {}, agents: [], experts: [], prompts: {}, scene_models: {},
  search: emptyAiSearchConfig(),
  agent_permission_mode: 'confirm',
}

/** 未知通道一律按「关闭」处理：宁可少一个工具，也不要把用户配了一半的通道当可用 */
export function normalizeAiSearch(value: unknown): AiSearchConfig {
  const search = isRecord(value) ? value : {}
  const provider = getString(search.provider).trim().toLowerCase()
  const rawMax = typeof search.max_results === 'number' ? search.max_results : AI_SEARCH_DEFAULT_MAX_RESULTS
  return {
    provider: findAiSearchProvider(provider) ? provider : '',
    api_key: getString(search.api_key).trim(),
    base_url: getString(search.base_url).trim(),
    max_results: Number.isFinite(rawMax)
      ? Math.min(AI_SEARCH_MAX_RESULTS_LIMIT, Math.max(1, Math.floor(rawMax)))
      : AI_SEARCH_DEFAULT_MAX_RESULTS,
  }
}

export function createEmptyAgent(id = 'agent1'): AiAgentProfile {
  return {
    id, name: '新 Agent', enabled: true, backend: 'mastra', primary_model: '', text_model: '', image_model: '',
    vision_model: '', vision_output_mode: 'vision', system_prompt: '', max_steps: 8, temperature: 0.3,
    external_kind: 'claude-code', external_executable: '', external_executable_args: [], external_model: '',
    external_permission_mode: 'workspace-write',
  }
}

export function createEmptyAiProvider(): AiProviderConfig {
  return {
    base_url: '',
    api_key: '',
    models: [''],
    image_models: [],
    vision_models: [],
    tool_models: [],
    structured_output_models: [],
    context_windows: {},
    max_output_tokens: {},
    catalog_provider: '',
    // 新模型源默认按兼容 OpenAI 处理，需要百炼协议时在表单上方切换。
    type: 'openai',
    disabled: false,
  }
}

/** 模型的全局标识：`模型源:模型名` */
export function toModelId(providerId: string, model: string): string {
  return `${providerId}:${model}`
}

export function normalizeModelNames(models: string[]): string[] {
  return [...new Set(models.map(model => model.trim()).filter(Boolean))]
}

/**
 * 提示词覆盖表：只保留「目录里认识的提示词」且与默认文案不同的项。
 * 存成默认值等于没改过，一律丢弃——这样以后调整默认文案时用户能直接拿到新版本。
 */
export function normalizePrompts(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {}
  const prompts: Record<string, string> = {}
  for (const [id, raw] of Object.entries(value)) {
    const definition = findAiPrompt(id)
    if (!definition) continue
    const text = getString(raw).trim()
    if (!text || text === definition.defaultText.trim()) continue
    prompts[id] = text
  }
  return prompts
}

/**
 * 未配置上下文窗口时的兜底值，必须与 Go 侧 defaultDesktopModelContextWindow 保持一致
 * （desktop/services/editor-ai.go）。官方参数由 models.dev 目录在添加模型时写入配置，
 * 这里只是「配置为空」时的真实生效值。
 */
export const DEFAULT_AI_MODEL_CONTEXT_WINDOW = 8192

export function inferAiModelContextWindow(_model: string): number {
  return DEFAULT_AI_MODEL_CONTEXT_WINDOW
}

export function formatContextWindow(value: number): string {
  return new Intl.NumberFormat('en-US').format(value)
}

function getString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function getStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

/** 「模型名 → 正整数」表（上下文窗口 / 输出上限共用）：只留有限正数。 */
export function getModelIntMap(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {}
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => (
    typeof entry[1] === 'number' && Number.isFinite(entry[1]) && entry[1] > 0
  )))
}

function normalizeExperts(value: unknown): AiExpertProfile[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  return value.flatMap((entry, index) => {
    const expert = isRecord(entry) ? entry : {}
    const id = getString(expert.id).trim() || `expert${index + 1}`
    if (seen.has(id)) return []
    seen.add(id)
    return [{
      id,
      name: getString(expert.name).trim() || id,
      enabled: expert.enabled !== false,
      system_prompt: getString(expert.system_prompt),
      skill_ids: normalizeExpertSkillIds(expert.skill_ids),
      suggested_model: getString(expert.suggested_model),
      suggested_reasoning_effort: normalizeExpertReasoningEffort(getString(expert.suggested_reasoning_effort)),
      tagline: getString(expert.tagline).trim(),
    }]
  })
}

/** 思考强度收敛：未知值一律 default（= 请求里省略该字段）。与 Go 侧 NormalizeReasoningEffort 对齐。 */
export function normalizeExpertReasoningEffort(value: string): AiExpertReasoningEffort {
  const normalized = value.trim().toLowerCase()
  return normalized === 'low' || normalized === 'medium' || normalized === 'high' ? normalized : 'default'
}

export function createEmptyExpert(id = 'expert1'): AiExpertProfile {
  return {
    id,
    name: '',
    enabled: true,
    system_prompt: '',
    skill_ids: [],
    suggested_model: '',
    suggested_reasoning_effort: 'default',
    tagline: '',
  }
}

function normalizeAgents(value: unknown): AiAgentProfile[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  return value.flatMap((entry, index) => {
    const agent = isRecord(entry) ? entry : {}
    const id = getString(agent.id).trim() || `agent${index + 1}`
    if (seen.has(id)) return []
    seen.add(id)
    const maxSteps = typeof agent.max_steps === 'number' && Number.isFinite(agent.max_steps)
      ? Math.min(32, Math.max(1, Math.floor(agent.max_steps)))
      : 8
    const temperature = typeof agent.temperature === 'number' && Number.isFinite(agent.temperature)
      ? Math.min(2, Math.max(0, agent.temperature))
      : 0.3
    const backend = normalizeAgentBackend(getString(agent.backend))
    const externalKind = normalizeExternalKind(getString(agent.external_kind))
    return [{
      id,
      name: getString(agent.name).trim() || id,
      enabled: agent.enabled !== false,
      backend,
      primary_model: getString(agent.primary_model).trim(),
      text_model: getString(agent.text_model).trim(),
      image_model: getString(agent.image_model).trim(),
      vision_model: getString(agent.vision_model).trim(),
      vision_output_mode: getString(agent.vision_output_mode) === 'primary' ? 'primary' : 'vision',
      system_prompt: getString(agent.system_prompt),
      max_steps: maxSteps,
      temperature,
      external_kind: externalKind,
      external_executable: getString(agent.external_executable).trim(),
      external_executable_args: getStringList(agent.external_executable_args).map(arg => arg.trim()).filter(Boolean),
      external_model: getString(agent.external_model).trim(),
      external_permission_mode: normalizeExternalPermissionMode(externalKind, getString(agent.external_permission_mode)),
    }]
  })
}

export function normalizeAiConfig(value: unknown): AiConfig {
  const config = isRecord(value) ? value : {}
  const rawProviders = isRecord(config.providers) ? config.providers : {}
  return {
    default_model: getString(config.default_model) || getString(config.model),
    default_image_model: getString(config.default_image_model),
    default_agent_id: getString(config.default_agent_id),
    providers: Object.fromEntries(Object.entries(rawProviders).map(([id, value]) => {
      const provider = isRecord(value) ? value : {}
      const models = getStringList(provider.models)
      return [id, {
        base_url: getString(provider.base_url),
        api_key: getString(provider.api_key),
        models: models.length > 0 ? models : [''],
        image_models: getStringList(provider.image_models),
        vision_models: getStringList(provider.vision_models),
        tool_models: getStringList(provider.tool_models),
        structured_output_models: getStringList(provider.structured_output_models),
        context_windows: getModelIntMap(provider.context_windows),
        max_output_tokens: getModelIntMap(provider.max_output_tokens),
        catalog_provider: getString(provider.catalog_provider),
        // 缺省视为启用：历史配置里没有这个字段，一次升级不该把所有模型源都关掉。
        disabled: provider.disabled === true,
        type: normalizeAiProviderType(getString(provider.type)),
      }]
    })),
    agents: normalizeAgents(config.agents),
    experts: normalizeExperts(config.experts),
    default_expert_id: getString(config.default_expert_id),
    prompts: normalizePrompts(config.prompts),
    scene_models: isRecord(config.scene_models)
      ? Object.fromEntries(Object.entries(config.scene_models).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
      : {},
    search: normalizeAiSearch(config.search),
    agent_permission_mode: normalizeAgentPermissionMode(getString(config.agent_permission_mode)),
  }
}

/** 保存载荷：能力数组只保留已配置的模型，并清理失效的默认模型 */
export function buildAiConfigPayload(aiConfig: AiConfig): AiConfig {
  const providers: Record<string, AiProviderConfig> = {}
  for (const [providerId, provider] of Object.entries(aiConfig.providers)) {
    const id = providerId.trim()
    if (!id) continue
    const models = normalizeModelNames(provider.models)
    const configuredModels = new Set(models)
    providers[id] = {
      ...provider,
      models,
      image_models: normalizeModelNames(provider.image_models).filter(model => configuredModels.has(model)),
      vision_models: normalizeModelNames(provider.vision_models).filter(model => configuredModels.has(model)),
      tool_models: normalizeModelNames(provider.tool_models).filter(model => configuredModels.has(model)),
      structured_output_models: normalizeModelNames(provider.structured_output_models).filter(model => configuredModels.has(model)),
      context_windows: Object.fromEntries(Object.entries(provider.context_windows).filter(([model, size]) => (
        configuredModels.has(model) && Number.isFinite(size) && size > 0
      ))),
      max_output_tokens: Object.fromEntries(Object.entries(provider.max_output_tokens ?? {}).filter(([model, size]) => (
        configuredModels.has(model) && Number.isFinite(size) && size > 0
      ))),
    }
  }
  const chatModelIds = new Set(Object.entries(providers).flatMap(([providerId, provider]) => (
    provider.models.map(model => toModelId(providerId, model))
  )))
  const imageModelIds = new Set(Object.entries(providers).flatMap(([providerId, provider]) => (
    provider.image_models.map(model => toModelId(providerId, model))
  )))
  return {
    ...aiConfig,
    default_model: chatModelIds.has(aiConfig.default_model) ? aiConfig.default_model : '',
    default_image_model: imageModelIds.has(aiConfig.default_image_model) ? aiConfig.default_image_model : '',
    default_agent_id: aiConfig.agents.some(agent => agent.id === aiConfig.default_agent_id)
      ? aiConfig.default_agent_id
      : '',
    agents: aiConfig.agents.map(agent => ({
      ...agent,
      backend: normalizeAgentBackend(agent.backend),
      external_kind: normalizeExternalKind(agent.external_kind),
      external_executable: agent.external_executable.trim(),
      external_executable_args: agent.external_executable_args.map(arg => arg.trim()).filter(Boolean),
      external_model: agent.external_model.trim(),
      external_permission_mode: normalizeExternalPermissionMode(agent.external_kind, agent.external_permission_mode),
      primary_model: agent.backend === 'external' || chatModelIds.has(agent.primary_model) ? agent.primary_model : '',
      text_model: chatModelIds.has(agent.text_model) ? agent.text_model : '',
      image_model: imageModelIds.has(agent.image_model) ? agent.image_model : '',
      vision_model: chatModelIds.has(agent.vision_model) ? agent.vision_model : '',
      max_steps: Math.min(32, Math.max(1, Math.floor(agent.max_steps || 8))),
      temperature: Number.isFinite(agent.temperature) ? Math.min(2, Math.max(0, agent.temperature)) : 0.3,
    })),
    // 专家不引用模型源里的具体模型时也无妨：suggested_model 只是「建议」，
    // 失效时留空（回落到所选 Agent / 模型源），不做 chatModelIds 过滤 ——
    // 否则用户改了模型源配置就会把专家的建议悄悄清掉。
    experts: aiConfig.experts.map(expert => ({
      ...expert,
      name: expert.name.trim() || expert.id,
      system_prompt: expert.system_prompt.trim(),
      skill_ids: normalizeExpertSkillIds(expert.skill_ids),
      suggested_model: expert.suggested_model.trim(),
      suggested_reasoning_effort: normalizeExpertReasoningEffort(expert.suggested_reasoning_effort),
      tagline: expert.tagline.trim(),
    })),
    // 不再有「默认专家」：专家只认输入区那一次显式选择，没选就是不使用。
    // 早先专家广场装模板时会随手写这里，导致启动即挂上用户没挑过的人设；
    // 字段留在配置结构里只为兼容旧数据，保存时一律清空，别让残留值再被读到。
    default_expert_id: '',
    providers,
    prompts: normalizePrompts(aiConfig.prompts),
    // 搜索通道没有「失效引用」问题，只需再夹一次条数：输入框里敲进来的可能是 '0' 或 '99'。
    search: normalizeAiSearch(aiConfig.search),
    agent_permission_mode: normalizeAgentPermissionMode(aiConfig.agent_permission_mode),
  }
}

export function isProviderConfigured(provider: AiProviderConfig): boolean {
  if (!provider.base_url.trim()) return false
  // 本机 Ollama 不校验密钥，有地址即可用（见 AI_PROVIDER_TYPES 的提示文案）。
  if (provider.type === 'ollama') return true
  return Boolean(provider.api_key.trim())
}

/**
 * 模型是否尚未配置过任何参数。自动填入据此判断能否安全写入：
 * 有任意能力标记或上下文窗口，就说明用户（或上一次填充）已经设置过，不再覆盖。
 */
export function isModelUnconfigured(provider: AiProviderConfig, model: string): boolean {
  const modelName = model.trim()
  if (!modelName) return false
  return !provider.vision_models.includes(modelName)
    && !provider.tool_models.includes(modelName)
    && !provider.structured_output_models.includes(modelName)
    && !provider.image_models.includes(modelName)
    && provider.context_windows[modelName] === undefined
}

/** 模型源选中项持久化（跨页面/重启保留，与胶卷页视图偏好一致） */
const AI_SELECTED_PROVIDER_KEY = 'mo-gallery:ai:selected-provider'

export function readSelectedAiProvider(): string | null {
  try {
    return window.localStorage.getItem(AI_SELECTED_PROVIDER_KEY)
  } catch {
    return null
  }
}

export function writeSelectedAiProvider(providerId: string | null): void {
  try {
    if (providerId) window.localStorage.setItem(AI_SELECTED_PROVIDER_KEY, providerId)
    else window.localStorage.removeItem(AI_SELECTED_PROVIDER_KEY)
  } catch {
    // localStorage 不可用时忽略
  }
}
