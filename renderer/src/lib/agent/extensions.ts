export type AgentSkill = {
  id: string
  name: string
  description: string
  version?: string
  sourceType: string
  sourcePath: string
  installPath: string
  contentHash: string
  enabled: boolean
  scriptExecutionEnabled: boolean
  skillType: AgentSkillType
  validationStatus: string
  validationError?: string
  installedAt: string
  updatedAt: string
}

/**
 * Skill 用途类型：默认（只在 Agent 对话里按需匹配）与 AI生图（可在 AI 生图页直接加载为提示词）。
 * 取值与 Go 侧 agent_extensions 的 SkillTypeDefault / SkillTypeAIImage 一一对应。
 */
export type AgentSkillType = 'default' | 'ai-image'

export const AGENT_SKILL_TYPE_OPTIONS: Array<{ value: AgentSkillType; label: string; description: string }> = [
  { value: 'default', label: '默认', description: '仅在 Agent 对话中按需匹配，不出现在 AI 生图页的 Skill 列表里。' },
  { value: 'ai-image', label: 'AI生图', description: '可在 AI 生图页直接加载为提示词模板。' },
]

/** 把后端返回的任意字符串收敛为已知类型，未知值一律按默认处理。 */
export function normalizeAgentSkillType(value: string | null | undefined): AgentSkillType {
  return value === 'ai-image' ? 'ai-image' : 'default'
}

export type AgentSkillContent = {
  manifest?: AgentSkillManifest
  skill: AgentSkill
  instructions: string
  readme: string
  references: Array<{ path: string; content: string }>
}

export type AgentSkillResource = {
  manifest?: AgentSkillManifest
  skill: AgentSkill
  path: string
  content: string
  references: string[]
}

export type AgentSkillManifest = {
  schemaVersion: number
  requiredTools: string[]
  requiredRuntime?: string
}

export type AgentMcpEnvironmentVariable = {
  name: string
  value?: string
  secret: boolean
  configured: boolean
  credentialRef?: string
}

export type AgentMcpTool = {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
  riskClass: 'read' | 'write' | 'execute' | 'delete' | 'network'
}

export type AgentMcpServer = {
  id: string
  name: string
  description?: string
  command: string
  args: string[]
  env: AgentMcpEnvironmentVariable[]
  enabled: boolean
  capabilityFingerprint: string
  runtimeStatus: 'stopped' | 'starting' | 'ready' | 'degraded' | 'crashed'
  lastError?: string
  lastStartedAt?: string
  lastUsedAt?: string
  idleTimeoutSeconds: number
  requestTimeoutSeconds: number
  tools?: AgentMcpTool[]
  createdAt: string
  updatedAt: string
}

export type AgentAuthorization = {
  id: string
  sourceId: string
  sourceType: string
  capabilityName: string
  parameterScope: string
  decision: string
  mode: string
  fingerprint: string
  createdAt: string
  expiresAt?: string
}

export type AgentToolAudit = {
  id: string
  conversationId?: string
  sourceId: string
  capabilityName: string
  parameterSummary: string
  authorizationDecision: string
  riskClass: string
  startedAt: string
  durationMs: number
  resultStatus: string
  errorCode?: string
}

/** 内置桥暴露的一个工具：名字 + 一句说明（与 Agent 看到的工具描述同源）。 */
export type AgentBuiltinMcpTool = {
  name: string
  description: string
}

/** 内置 MCP 桥：由应用启动时注入，没有开关也没有增删接口，前端只做展示。 */
export type AgentBuiltinMcpServer = {
  id: string
  name: string
  description: string
  command?: string
  args?: string[]
  tools: AgentBuiltinMcpTool[]
  available: boolean
}

export type AgentExtensionSnapshot = {
  skills: AgentSkill[]
  mcpServers: AgentMcpServer[]
  /** 应用自己注入的三条 MCP 桥（desktop / zine / editor）：只读，不参与增删改。 */
  builtinMcpServers: AgentBuiltinMcpServer[]
  authorizations: AgentAuthorization[]
  audits: AgentToolAudit[]
}

export type AgentMcpServerInput = {
  id?: string
  name: string
  description?: string
  command: string
  args: string[]
  env: AgentMcpEnvironmentVariable[]
  enabled: boolean
  idleTimeoutSeconds: number
  requestTimeoutSeconds: number
}

export type AgentMcpToolCallInput = {
  serverId: string
  toolName: string
  arguments: Record<string, unknown>
  conversationId?: string
  approved: boolean
  remember: boolean
  parameterScope?: string
  invocationId?: string
}

export type AgentMcpToolCallResult = {
  content?: unknown
  isError: boolean
  permissionRequired: boolean
  riskClass: string
  parameterSummary: string
}

/** 随应用打包的内置 Skill 描述；installed 表示当前已落盘安装。 */
export type BuiltinSkillDescriptor = {
  manifest?: AgentSkillManifest
  id: string
  name: string
  description: string
  installed: boolean
}

type AgentExtensionBridge = {
  GetAgentExtensionSnapshot(): Promise<AgentExtensionSnapshot>
  SelectAndImportSkillDirectory(): Promise<AgentSkill[]>
  SelectAndImportSkillArchive(): Promise<AgentSkill[]>
  ImportAgentSkillFromURL(sourceURL: string): Promise<AgentSkill[]>
  GetBuiltinSkillCatalog(): Promise<BuiltinSkillDescriptor[]>
  InstallBuiltinAgentSkills(): Promise<AgentSkill[]>
  InstallBuiltinAgentSkill(id: string): Promise<AgentSkill>
  ReadAgentSkill(id: string): Promise<AgentSkillContent>
  ReadAgentSkillResource(id: string, path: string): Promise<AgentSkillResource>
  PrepareAgentSkills(skillIDs: string[]): Promise<AgentSkillResource[]>
  SetAgentSkillEnabled(id: string, enabled: boolean): Promise<void>
  SetAgentSkillScriptExecution(id: string, enabled: boolean): Promise<void>
  SetAgentSkillType(id: string, skillType: string): Promise<void>
  RemoveAgentSkill(id: string): Promise<void>
  SaveAgentMCPServer(input: AgentMcpServerInput): Promise<AgentMcpServer>
  ImportAgentMCPServers(data: string): Promise<AgentMcpServer[]>
  SetAgentMCPServerEnabled(id: string, enabled: boolean): Promise<void>
  RemoveAgentMCPServer(id: string): Promise<void>
  TestAgentMCPServer(id: string): Promise<AgentMcpServer>
  DiscoverAgentMCPServerTools(id: string): Promise<AgentMcpServer>
  CallAgentMCPTool(input: AgentMcpToolCallInput): Promise<AgentMcpToolCallResult>
  CancelAgentMCPTool(invocationId: string): Promise<boolean>
  RevokeAgentAuthorization(id: string): Promise<void>
}

import * as App from '@/../bindings/mo-gallery-desktop/app'
import type { MCPServer, AgentExtensionSnapshot as WireSnapshot } from '@/../bindings/mo-gallery-desktop/agent_extensions/models'

function bridge() {
  return App
}

function normalizeMcpServer(server: MCPServer): AgentMcpServer {
  const runtimeStatus = server.runtimeStatus
  if (runtimeStatus !== 'stopped' && runtimeStatus !== 'starting' && runtimeStatus !== 'ready' && runtimeStatus !== 'degraded' && runtimeStatus !== 'crashed') {
    throw new Error(`Unknown MCP runtime status: ${runtimeStatus}`)
  }
  return {
    ...server, runtimeStatus, args: server.args ?? [], env: server.env ?? [],
    lastStartedAt: server.lastStartedAt ?? undefined,
    lastUsedAt: server.lastUsedAt ?? undefined,
    tools: (server.tools ?? []).map(tool => {
      const riskClass = tool.riskClass
      if (riskClass !== 'read' && riskClass !== 'write' && riskClass !== 'execute' && riskClass !== 'delete' && riskClass !== 'network') {
        throw new Error(`Unknown MCP risk class: ${riskClass}`)
      }
      return { ...tool, riskClass }
    }),
  }
}

type WireSkill = Omit<AgentSkill, 'skillType'> & { skillType?: string }

function normalizeSkill(skill: WireSkill): AgentSkill {
  return { ...skill, skillType: normalizeAgentSkillType(skill.skillType) }
}

function normalizeSnapshot(snapshot: WireSnapshot | null | undefined): AgentExtensionSnapshot {
  return {
    skills: (snapshot?.skills ?? []).map(normalizeSkill),
    mcpServers: (snapshot?.mcpServers ?? []).map(normalizeMcpServer),
    builtinMcpServers: (snapshot?.builtinMcpServers ?? []).map(server => ({
      ...server,
      command: server.command ?? undefined,
      args: server.args ?? [],
      // 兼容旧版 Go 端只给工具名（string[]）的快照：老二进制配新前端时仍能显示名字。
      tools: ((server.tools ?? []) as Array<AgentBuiltinMcpTool | string>).map(tool =>
        typeof tool === 'string' ? { name: tool, description: '' } : { name: tool.name, description: tool.description ?? '' },
      ),
    })),
    authorizations: (snapshot?.authorizations ?? []).map(grant => ({ ...grant, expiresAt: grant.expiresAt ?? undefined })),
    audits: snapshot?.audits ?? [],
  }
}

type WireSkillContent = Omit<AgentSkillContent, 'skill' | 'manifest'> & { skill: WireSkill; manifest?: AgentSkillManifest | null }

function normalizeSkillContent(content: WireSkillContent): AgentSkillContent {
  return {
    ...content,
    skill: normalizeSkill(content.skill),
    manifest: content.manifest ?? undefined,
    readme: content.readme ?? '',
    references: content.references ?? [],
  }
}

type WireSkillResource = Omit<AgentSkillResource, 'skill' | 'manifest'> & { skill: WireSkill; manifest?: AgentSkillManifest | null }

function normalizeSkillResource(resource: WireSkillResource): AgentSkillResource {
  return { ...resource, skill: normalizeSkill(resource.skill), manifest: resource.manifest ?? undefined }
}

export const agentExtensions = {
  snapshot: async () => normalizeSnapshot(await bridge().GetAgentExtensionSnapshot()),
  importSkillDirectory: () => bridge().SelectAndImportSkillDirectory(),
  importSkillArchive: () => bridge().SelectAndImportSkillArchive(),
  /** 从 GitHub 公开仓库导入（下载与安全校验都在 Go 侧，见 agent_extensions/github_import.go）。 */
  importSkillFromURL: async (sourceURL: string) =>
    (await bridge().ImportAgentSkillFromURL(sourceURL)).map(normalizeSkill),
  /** 内置 Skill 套件清单（随二进制打包，含安装状态）。 */
  builtinCatalog: async (): Promise<BuiltinSkillDescriptor[]> =>
    (await bridge().GetBuiltinSkillCatalog()).map(skill => ({ ...skill, manifest: skill.manifest ?? undefined })),
  /** 一键安装全部内置 Skill，已装过的按内容哈希覆盖更新。 */
  installBuiltinSkills: async () => (await bridge().InstallBuiltinAgentSkills()).map(normalizeSkill),
  installBuiltinSkill: async (id: string) => normalizeSkill(await bridge().InstallBuiltinAgentSkill(id)),
  readSkill: async (id: string) => normalizeSkillContent(await bridge().ReadAgentSkill(id)),
  readSkillResource: async (id: string, path = 'SKILL.md'): Promise<AgentSkillResource> =>
    normalizeSkillResource(await bridge().ReadAgentSkillResource(id, path)),
  prepareSkills: async (ids: string[]): Promise<AgentSkillResource[]> =>
    (await bridge().PrepareAgentSkills(ids)).map(normalizeSkillResource),
  setSkillEnabled: (id: string, enabled: boolean) => bridge().SetAgentSkillEnabled(id, enabled),
  setSkillScriptExecution: (id: string, enabled: boolean) => bridge().SetAgentSkillScriptExecution(id, enabled),
  setSkillType: (id: string, skillType: AgentSkillType) => bridge().SetAgentSkillType(id, skillType),
  removeSkill: (id: string) => bridge().RemoveAgentSkill(id),
  saveMcpServer: async (input: AgentMcpServerInput) => normalizeMcpServer(await bridge().SaveAgentMCPServer(input)),
  importMcpServers: async (data: string) => (await bridge().ImportAgentMCPServers(data)).map(normalizeMcpServer),
  setMcpServerEnabled: (id: string, enabled: boolean) => bridge().SetAgentMCPServerEnabled(id, enabled),
  removeMcpServer: (id: string) => bridge().RemoveAgentMCPServer(id),
  testMcpServer: async (id: string) => normalizeMcpServer(await bridge().TestAgentMCPServer(id)),
  discoverMcpTools: async (id: string) => normalizeMcpServer(await bridge().DiscoverAgentMCPServerTools(id)),
  callMcpTool: (input: AgentMcpToolCallInput) => bridge().CallAgentMCPTool(input),
  cancelMcpTool: (invocationId: string) => bridge().CancelAgentMCPTool(invocationId),
  revokeAuthorization: (id: string) => bridge().RevokeAgentAuthorization(id),
}

function tokenize(value: string): string[] {
  return value.toLocaleLowerCase().split(/[^\p{L}\p{N}_-]+/u).filter(token => token.length > 1)
}

/**
 * 中文没有空格，`tokenize` 会把一整句汉字切成一个 token，导致中文提示词几乎永不命中
 * Skill（只有 `name`/`description` 里恰好出现同一长串才会命中）。这里补一层汉字二元组：
 * 把连续汉字切成彼此重叠的两字片段，"胶片色调" → 胶片/片色/色调，两边取交集再计数。
 * 只对汉字做，日文假名与拉丁词仍走整词匹配，避免把英文词拆碎后噪声飙升。
 */
function cjkBigrams(value: string): Set<string> {
  const grams = new Set<string>()
  const runs = value.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g) ?? []
  for (const run of runs) {
    if (run.length === 2) grams.add(run)
    for (let index = 0; index + 1 < run.length; index += 1) grams.add(run.slice(index, index + 2))
  }
  return grams
}

export function matchAgentSkills(prompt: string, skills: AgentSkill[] | null | undefined, maximum = 3): AgentSkill[] {
  const candidates = (skills ?? []).filter(skill => skill.enabled && skill.validationStatus === 'valid')
  const promptTokens = new Set(tokenize(prompt))
  const promptGrams = cjkBigrams(prompt)
  // 一份 Skill 库里高频出现的二元组不承载区分度（"照片""帮我""怎么""这组" 几乎每份描述都有），
  // 命中它们不能说明意图。文档频率超过四成（且至少两份）的二元组直接当噪声剔掉，
  // 否则只要提示词里带一句口语，十条 Skill 会一起过线，前三名全靠巧合。
  const documentFrequency = new Map<string, number>()
  for (const skill of candidates) {
    for (const gram of cjkBigrams(`${skill.name} ${skill.description}`)) {
      documentFrequency.set(gram, (documentFrequency.get(gram) ?? 0) + 1)
    }
  }
  const genericCutoff = Math.max(2, Math.ceil(candidates.length * 0.4))
  // 两句以内的短提示（"审片""配文""怎么调色"）本来就只有两三个二元组，
  // 剔掉高频词后可能只剩一个，所以它们的门槛放宽到命中一个即算。
  const isShortPrompt = promptGrams.size <= 4
  return candidates
    .map(skill => {
      const metadata = `${skill.name} ${skill.description}`
      const tokenScore = tokenize(metadata).reduce((total, token) => total + (promptTokens.has(token) ? 1 : 0), 0)
      const metadataGrams = cjkBigrams(metadata)
      let gramScore = 0
      for (const gram of promptGrams) {
        if (metadataGrams.has(gram) && (documentFrequency.get(gram) ?? 0) < genericCutoff) gramScore += 1
      }
      // 整词权重高于二元组：一个完整英文词/数字命中比两个偶然相同的汉字更可信。
      const score = tokenScore * 4 + gramScore
      const relevant = tokenScore >= 1 || (isShortPrompt ? gramScore >= 1 : gramScore >= 2)
      return { skill, score, relevant }
    })
    .filter(candidate => candidate.relevant)
    .sort((a, b) => b.score - a.score || a.skill.name.localeCompare(b.skill.name))
    .slice(0, maximum)
    .map(candidate => candidate.skill)
}

export async function buildSkillSystemContext(prompt: string, disabledIds: Set<string>, selectedIds: Set<string> = new Set()): Promise<{
  matched: AgentSkill[]
  context: string
}> {
  const snapshot = await agentExtensions.snapshot()
  const automaticallyMatched = matchAgentSkills(prompt, snapshot.skills)
  const explicitlySelected = snapshot.skills.filter(skill => selectedIds.has(skill.id) && skill.enabled && skill.validationStatus === 'valid')
  const matched = [...new Map([...automaticallyMatched, ...explicitlySelected].map(skill => [skill.id, skill])).values()]
    .filter(skill => !disabledIds.has(skill.id))
  const context = matched.length > 0
    ? [
        '## Available Agent Skills',
        'Only metadata is included here. Call read_agent_skill with a listed skillId before following that Skill. Read a listed reference only when the instructions require it.',
        ...matched.map(skill => `- skillId: ${JSON.stringify(skill.id)}; name: ${JSON.stringify(skill.name)}; description: ${JSON.stringify(skill.description)}`),
      ].join('\n')
    : ''
  return { matched, context }
}

function jsonRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

export function normalizeAgentToolSchema(value: unknown): Record<string, unknown> {
  const schema = jsonRecord(value)
  if (!schema) return { type: 'object', properties: {} }
  const properties = jsonRecord(schema.properties) ?? {}
  const normalized: Record<string, unknown> = {
    ...schema,
    type: 'object',
    properties,
  }
  delete normalized.$schema
  if (Array.isArray(schema.required)) {
    normalized.required = schema.required.filter((name): name is string => (
      typeof name === 'string' && Object.hasOwn(properties, name)
    ))
  } else {
    delete normalized.required
  }
  return normalized
}

function stableHash(value: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function buildAgentMcpToolName(serverId: string, toolName: string): string {
  const sanitize = (value: string) => value.trim().replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '')
  const server = sanitize(serverId) || 'server'
  const tool = sanitize(toolName) || 'tool'
  const base = `mcp_${server}_${tool}`
  if (base.length <= 64) return base
  return `mcp_${server.slice(0, 16)}_${tool.slice(0, 24)}_${stableHash(`${serverId}::${toolName}`)}`.slice(0, 64)
}
