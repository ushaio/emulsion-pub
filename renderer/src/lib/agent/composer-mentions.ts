import type { AgentExtensionSnapshot } from './extensions'

/**
 * 可被提及的东西：`/` 挑技能，`@` 挑文章与 MCP 服务。
 *
 * 文章不是「扩展」，但它和扩展一样是「这轮对话要带上的东西」，所以共用同一套
 * 候选列表与键盘操作 —— 用户只需要记住一个 `@`。
 */
export type AgentMentionKind = 'skill' | 'mcp' | 'article'

/**
 * 触发符决定的候选范围：`/` 只挑技能；`@` 是「可提及的内容」，文章与 MCP 服务
 * 同处一个列表（文章在前）。再打 `@mcp:` / `@文章:` 这样的前缀可以把范围收窄到一类。
 */
export type AgentMentionScope = 'skill' | 'mention'

export type AgentMentionContext = {
  scope: AgentMentionScope
  start: number
  end: number
  query: string
}

export type AgentMentionCandidate = {
  id: string
  kind: AgentMentionKind
  label: string
  description: string
  /** 候选列表右侧展示的标记（`/skill-id`、`@mcp:server-id`、`@文章`）。 */
  token: string
  /**
   * 真正插进输入框的那串字；省略时就是 `token`。
   * 文章按标题插入（`@文章:标题`），展示用的标记仍是一枚短标签，两者不同。
   */
  insert?: string
}

/** 候选列表一次最多摆几条：再多键盘也翻不过来，模型也用不上。 */
const AGENT_MENTION_LIMIT = 8

/**
 * `@` 之后的关键词前缀 → 候选范围。顺序有意义：先匹配更长的前缀。
 * `@文章` 与 `@article` 都认，用户记哪个都行。
 */
const MENTION_QUERY_PREFIXES: readonly { prefix: string; kind: AgentMentionKind }[] = [
  { prefix: 'mcp:', kind: 'mcp' },
  { prefix: '文章:', kind: 'article' },
  { prefix: '文章', kind: 'article' },
  { prefix: 'article:', kind: 'article' },
  { prefix: 'article', kind: 'article' },
]

/**
 * 把 `@` 后面的输入拆成「要哪几类」和「真正用来搜的词」。
 *
 * 文章的检索在 Go 侧（标题 / 分类 / 标签 / 正文都算命中），所以这里返回的关键词
 * 就是发给 `ListArticles` 的那个词；技能与 MCP 只按本地候选过滤。
 */
export function resolveMentionQuery(
  context: AgentMentionContext,
): { kinds: AgentMentionKind[]; query: string } {
  if (context.scope === 'skill') return { kinds: ['skill'], query: context.query }
  const lower = context.query.toLocaleLowerCase()
  for (const { prefix, kind } of MENTION_QUERY_PREFIXES) {
    if (lower.startsWith(prefix)) {
      return { kinds: [kind], query: context.query.slice(prefix.length).trim() }
    }
  }
  return { kinds: ['article', 'mcp'], query: context.query }
}

export function findAgentMentionContext(text: string, caret: number): AgentMentionContext | null {
  const safeCaret = Math.max(0, Math.min(caret, text.length))
  const prefix = text.slice(0, safeCaret)
  const match = prefix.match(/(?:^|\s)([/@])([^\s]*)$/u)
  if (!match || match.index === undefined) return null
  const trigger = match[1]
  const query = match[2] ?? ''
  if (trigger === '/' && query.includes('/')) return null
  const leadingBoundaryLength = match[0].length - 1 - query.length
  const start = match.index + leadingBoundaryLength
  return {
    scope: trigger === '/' ? 'skill' : 'mention',
    start,
    end: safeCaret,
    query,
  }
}

export function replaceAgentMention(
  text: string,
  context: AgentMentionContext,
  token: string,
): { text: string; caret: number } {
  const before = text.slice(0, context.start)
  const after = text.slice(context.end)
  const existingSpace = after.startsWith(' ')
  const suffix = existingSpace ? '' : ' '
  const next = `${before}${token}${suffix}${after}`
  return { text: next, caret: before.length + token.length + suffix.length + (existingSpace ? 1 : 0) }
}

export function removeAgentMentionQuery(
  text: string,
  context: AgentMentionContext,
): { text: string; caret: number } {
  let before = text.slice(0, context.start)
  let after = text.slice(context.end)

  if (!before && /^\s/u.test(after)) {
    after = after.slice(1)
  } else if (/\s$/u.test(before) && /^\s/u.test(after)) {
    after = after.slice(1)
  } else if (!after && /\s$/u.test(before)) {
    before = before.slice(0, -1)
  }

  return { text: `${before}${after}`, caret: before.length }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function hasToken(text: string, token: string): boolean {
  return new RegExp(`(^|\\s)${escapeRegExp(token)}(?=\\s|$)`, 'u').test(text)
}

export function buildAgentMentionCandidates(snapshot: AgentExtensionSnapshot): AgentMentionCandidate[] {
  const skills = snapshot.skills
    .filter(skill => skill.enabled && skill.validationStatus === 'valid')
    .map(skill => ({
      id: skill.id,
      kind: 'skill' as const,
      label: skill.name,
      description: skill.description,
      token: `/${skill.id}`,
    }))
  const servers = snapshot.mcpServers
    .filter(server => server.enabled)
    .map(server => ({
      id: server.id,
      kind: 'mcp' as const,
      label: server.name,
      description: server.description || `${server.tools?.length ?? 0} tools`,
      token: `@mcp:${server.id}`,
    }))
  return [...skills, ...servers]
}

export function filterAgentMentionCandidates(
  candidates: AgentMentionCandidate[],
  context: AgentMentionContext | null,
): AgentMentionCandidate[] {
  if (!context) return []
  const { kinds, query } = resolveMentionQuery(context)
  const needle = query.toLocaleLowerCase()
  return candidates
    .filter(candidate => kinds.includes(candidate.kind))
    // 文章候选已经由 Go 侧按关键词检索过（正文命中也在其中），本地不再拿标题筛第二遍，
    // 否则「正文里出现过这个词」的那篇会被悄悄滤掉。
    .filter(candidate => candidate.kind === 'article' || !needle
      || `${candidate.label} ${candidate.id} ${candidate.description}`.toLocaleLowerCase().includes(needle))
    .slice(0, AGENT_MENTION_LIMIT)
}

export function resolveAgentMentionSelection(
  text: string,
  snapshot: AgentExtensionSnapshot,
  selectedMentions: AgentMentionCandidate[] = [],
): {
  selectedSkillIds: string[]
  selectedMcpServerIds: string[]
  hasExplicitMcpMention: boolean
} {
  const candidates = buildAgentMentionCandidates(snapshot)
  const selectedKeys = new Set(selectedMentions.map(candidate => `${candidate.kind}:${candidate.id}`))
  return {
    selectedSkillIds: candidates
      .filter(candidate => candidate.kind === 'skill' && (hasToken(text, candidate.token) || selectedKeys.has(`skill:${candidate.id}`)))
      .map(candidate => candidate.id),
    selectedMcpServerIds: candidates
      .filter(candidate => candidate.kind === 'mcp' && (hasToken(text, candidate.token) || selectedKeys.has(`mcp:${candidate.id}`)))
      .map(candidate => candidate.id),
    hasExplicitMcpMention: /(^|\s)@mcp:[^\s]+/u.test(text) || selectedMentions.some(candidate => candidate.kind === 'mcp'),
  }
}
