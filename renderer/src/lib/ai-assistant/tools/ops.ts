/**
 * 运营工作台的两个 AI 工具（读雷达 + 按链接加素材）。
 *
 * 与 `page-tools.ts` / `decision-tools.ts` 一样的「一副定义两副面孔」：
 *
 * - 内建桌面模型：`buildOpsTools()` 把工具塞进工具循环（`editor-ai-local.ts`）；
 * - 外部 CLI（Claude Code / Codex）：同名工具由 Go 侧 desktop MCP server 声明，
 *   `page-mcp-bridge.ts` 在渲染层回答。
 *
 * 两边的名字与入参必须一致，否则「同一个工具」在不同 Agent 下的行为不同。
 *
 * 为什么是这两个、而不是「分析/蒸馏」这类：分析、蒸馏本来就有按钮，AI 也能通过
 * 既有的 decide 工具做判断；真正卡住用户的是**读不到他眼前的这批素材**（话题得靠
 * 他复述）和**加一条要手动开弹层粘链接**。所以只把这两件事变成工具。
 */
import type { EditorAiRuntimeTool } from '@mo-gallery/ai-agent'

import { addOpsLink, hasOpsLinkAdder, hasOpsRadar, readOpsRadar } from '@/lib/ai-assistant/page/ops-context'

/** 工具名：与 Go 侧 MCP 里的 `mcp__desktop__ops_read_radar` 一致。 */
export const OPS_READ_RADAR_TOOL = 'ops_read_radar'

/** 工具名：与 Go 侧 MCP 里的 `mcp__desktop__ops_add_link` 一致。 */
export const OPS_ADD_LINK_TOOL = 'ops_add_link'

export const OPS_READ_RADAR_DESCRIPTION = [
  'Read the current trend-radar batch in the desktop ops workbench (运营工作台 → 热点雷达).',
  'Returns the batch title, the collected keywords, the account positioning text, the pipeline stage, and every material item with its title, url, platform, publish date, summary, analysis verdict (worth 0-1, angle, heat) and selection state.',
  'Call it whenever the user says "these materials", "this batch", "我的这批素材", "热点雷达里的东西" — instead of asking them to paste it.',
  'Analysis fields are null for items that have not been analyzed yet.',
].join(' ')

export const OPS_READ_RADAR_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    includeSummary: {
      type: 'boolean',
      description: 'Include each item summary (default true). Pass false for a compact list when only titles matter.',
    },
    limit: {
      type: 'integer',
      description: 'Maximum number of items to return, counted from the first. Omit for all items.',
    },
  },
  additionalProperties: false,
}

export const OPS_ADD_LINK_DESCRIPTION = [
  'Add one material to the current trend-radar batch by URL.',
  'The desktop side fetches the page, extracts the readable body, picks candidate images, and asks the local model for a title, a Markdown summary, the platform and the publish date, then appends the result to the batch that is already on screen.',
  'Use it when the user pastes a link or says "把这篇加进来" / "add this article" — do not tell them to open the manual dialog.',
  'Existing items are kept (this is not a "collect a new batch"), and duplicates are rejected with a reason.',
  'Returns JSON: {"ok":true,"title":...,"index":...} on success, or {"ok":false,"reason":...} when the page could not be fetched or read.',
].join(' ')

export const OPS_ADD_LINK_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    url: {
      type: 'string',
      description: 'The article URL. A bare domain is not enough; pass the full link the user gave.',
    },
  },
  required: ['url'],
  additionalProperties: false,
}

/**
 * 注入到本轮用户消息尾部的提示。
 *
 * 与其它工具提示同样的理由：追加到最后一条用户消息而不是 system —— system 前缀
 * 每轮变化会让 prefix cache 永远命中不了。
 */
export const OPS_RADAR_TOOL_HINT = [
  'The desktop ops workbench (运营工作台 → 热点雷达) is open, and the ops_read_radar tool reads the batch the user is looking at: items with title/url/summary/analysis/selected.',
  'Call it before answering anything about "这批素材 / 这个任务 / 我的雷达", instead of asking the user to repeat the list. Then reasoning is grounded in what is actually on their screen.',
].join(' ')

export const OPS_ADD_LINK_TOOL_HINT = [
  'ops_add_link adds a URL to that same batch: the app fetches the page, reads the body, picks images and appends a material with a Markdown summary. Call it as soon as the user gives a link, rather than telling them to use the manual dialog.',
  'It keeps the existing batch and rejects duplicates; the result is JSON with ok/reason — report the real outcome, and never claim a link was added when ok is false.',
].join(' ')

/** 把快照排成一段可读文本（与 page_read_context 一样：模型读的是文字，不是 JSON 噪声）。 */
function formatRadar(includeSummary: boolean, limit: number): string {
  const snapshot = readOpsRadar()
  if (!snapshot) return '当前不在运营工作台的「热点雷达」页。'

  const total = snapshot.items.length
  const rows = Number.isFinite(limit) && limit > 0 ? snapshot.items.slice(0, limit) : snapshot.items

  const header = [
    `任务：${snapshot.title || '未命名任务'}`,
    `关键词：${snapshot.keywords.length > 0 ? snapshot.keywords.join('、') : '（未填）'}`,
    snapshot.profile ? `账号定位：${snapshot.profile}` : '',
    `流程状态：${stageLabel(snapshot.stage)}`,
    `素材：共 ${total} 条${rows.length < total ? `，下面只列前 ${rows.length} 条` : ''}`,
    `已分析 ${snapshot.analyzedCount} 条，精选 ${snapshot.selectedCount} 条`,
    snapshot.brief ? '已有选题简报（用户可在「选题库」页查看）。' : '还没有选题简报。',
  ].filter(Boolean)

  if (rows.length === 0) {
    header.push('', '这批还没有任何素材。可以用 ops_add_link 按链接加一条，或者让用户在界面上采集。')
    return header.join('\n')
  }

  const body = rows.map((item) => {
    const bits = [`[${item.index}] ${item.title || '(无标题)'}`]
    const meta = [
      item.platform || '',
      item.publishedAt ? item.publishedAt.slice(0, 10) : '',
      item.manual ? '手动添加' : `原始分 ${item.score}`,
      item.selected ? '已选中' : '',
    ].filter(Boolean)
    if (meta.length > 0) bits.push(`    ${meta.join(' · ')}`)
    if (item.url) bits.push(`    ${item.url}`)
    if (item.worth !== null) {
      // worth/heat 是 0–1 与档位下标，直接给数字模型读不出轻重，所以补一句人话。
      bits.push(`    分析：值得做 ${Math.round(item.worth * 100)}%${item.angle ? ` · 角度 ${item.angle}` : ''}${item.heat !== null ? ` · 热度档 ${item.heat}` : ''}`)
    }
    if (includeSummary && item.summary) bits.push(`    摘要：${item.summary.replace(/\s+/g, ' ').slice(0, 300)}`)
    return bits.join('\n')
  })

  return [...header, '', body.join('\n\n')].join('\n')
}

function stageLabel(stage: string): string {
  switch (stage) {
    case 'collecting':
      return '正在采集'
    case 'adding':
      return '正在按链接添加素材'
    case 'analyzing':
      return '正在分析'
    case 'distilling':
      return '正在蒸馏简报'
    default:
      return '空闲'
  }
}

/** 工具执行体：读雷达。两副面孔共用。 */
export async function executeOpsReadRadar(args: unknown): Promise<string> {
  const value = args && typeof args === 'object' ? (args as Record<string, unknown>) : {}
  const includeSummary = value.includeSummary !== false
  const limit = typeof value.limit === 'number' ? value.limit : Number.NaN
  return formatRadar(includeSummary, limit)
}

/** 工具执行体：按链接加素材。返回 JSON 字符串，成功失败都带着可读原因。 */
export async function executeOpsAddLink(args: unknown): Promise<string> {
  const value = args && typeof args === 'object' ? (args as Record<string, unknown>) : {}
  const url = typeof value.url === 'string' ? value.url.trim() : ''
  if (!url) return JSON.stringify({ ok: false, reason: 'url 不能为空，要给一个完整链接。' })
  const result = await addOpsLink(url)
  return JSON.stringify(result)
}

/**
 * 给内建模型装工具。
 *
 * 能力面统一之后，这两个工具始终摆在模型面前：不在运营页时执行体会回一句
 * 「当前不在热点雷达页」，模型据此请用户先打开，而不是凭空编一份素材列表。
 * 页面在但已经有动作在跑时，添加会由执行体返回可读的失败原因。
 */
export function buildOpsTools(): Record<string, EditorAiRuntimeTool> {
  return {
    [OPS_READ_RADAR_TOOL]: {
      description: OPS_READ_RADAR_DESCRIPTION,
      inputSchema: OPS_READ_RADAR_INPUT_SCHEMA as unknown as Record<string, unknown>,
      execute: async (value: unknown) => executeOpsReadRadar(value),
    },
    [OPS_ADD_LINK_TOOL]: {
      description: OPS_ADD_LINK_DESCRIPTION,
      inputSchema: OPS_ADD_LINK_INPUT_SCHEMA as unknown as Record<string, unknown>,
      execute: async (value: unknown) => executeOpsAddLink(value),
    },
  }
}

/** 本轮要追加到用户消息尾部的工具提示：无论雷达开没开都说明当前状态。 */
export function buildOpsToolsHint(): string {
  const canRead = hasOpsRadar()
  const canAdd = hasOpsLinkAdder()
  if (!canRead && !canAdd) {
    return 'No trend-radar batch is open right now. ops_read_radar and ops_add_link are available but will report that; ask the user to open 运营工作台 → 热点雷达 if that is what they mean.'
  }
  return [
    canRead ? OPS_RADAR_TOOL_HINT : '',
    canAdd ? OPS_ADD_LINK_TOOL_HINT : '',
  ].filter(Boolean).join('\n\n')
}
