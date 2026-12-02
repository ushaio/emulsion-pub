/**
 * 影集（zine）工具：内建模型与外部 CLI 共用同一条执行管线。
 *
 * 外部 CLI 走 zine MCP（stdio → 回环 HTTP → `zine:mcp:request`），内建模型没有事件
 * 可等，所以这里直接调用同一个执行体（`executeZineMcpTool`）。工具名、入参与返回结构
 * 必须与 `services/mcp/zine_mcp.go` 的目录保持一致 —— 否则同一个能力在不同 Agent
 * 下会长成两副样子，用户换一个 Agent 就得重新学一遍。
 *
 * 工具始终摆在模型面前，不按「当前在不在影集编辑器」增删：能力已经统一，目标没打开
 * 时由工具回一句可读的原因，模型据此请用户先打开项目。
 */
import type { EditorAiRuntimeTool } from '@mo-gallery/ai-agent'
import { executeZineMcpTool } from '@/lib/zine/ai/mcp-tools'
import type { ZineAgentTarget } from '@/lib/zine/ai/request-target'

export const ZINE_READ_SPREAD_TOOL = 'zine_read_spread'
export const ZINE_OPERATIONS_GUIDE_TOOL = 'zine_operations_guide'
export const ZINE_SUBMIT_OPERATIONS_TOOL = 'zine_submit_operations'

const READ_SPREAD_DESCRIPTION = [
  'Read the Zine spread the user currently has open: its revision, pages, text/image slots, geometry and the asset index available for assignment.',
  'Pass the returned revision back to zine_submit_operations; a batch built on a stale revision is rejected instead of being applied to different content.',
  'If no project is open, this returns a readable error — ask the user to open their zine project instead of guessing.',
].join(' ')

const OPERATIONS_GUIDE_DESCRIPTION = [
  'Return the operation vocabulary the Zine editor accepts (operation types, required fields, units and limits).',
  'Read this before writing operations; unknown or malformed operations are rejected by the host.',
].join(' ')

const SUBMIT_OPERATIONS_DESCRIPTION = [
  'Submit exactly one operation batch for the current spread.',
  'The host validates the batch against the revision from zine_read_spread, checks authorization (deletions are refused unless the user allowed them), simulates it, and commits it as an undoable change set.',
  'The user can undo the whole batch as one step. There is no second confirmation popup: the tool call is the commit.',
].join(' ')

const EMPTY_SCHEMA = {
  type: 'object',
  properties: {},
  additionalProperties: false,
} as const

const SUBMIT_OPERATIONS_SCHEMA = {
  type: 'object',
  properties: {
    baseRevision: {
      type: 'string',
      description: 'The revision returned by zine_read_spread.',
    },
    summary: {
      type: 'array',
      items: { type: 'string' },
      description: 'One short line per user-visible change; shown to the user in the change-set card.',
    },
    operations: {
      type: 'array',
      items: { type: 'object', additionalProperties: true },
      description: 'Zine operations as described by zine_operations_guide.',
    },
  },
  required: ['baseRevision', 'summary', 'operations'],
  additionalProperties: false,
} as const

/** 执行结果统一成「成功返回数据，失败返回一句可读的话」，不抛异常中断整轮。 */
async function execute(tool: string, value: unknown, conversationId: string, target: ZineAgentTarget) {
  const args = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
  const envelope = await executeZineMcpTool(tool, args, conversationId, target)
  if (envelope.ok) return envelope.result
  return { error: envelope.error }
}

export function buildZineTools(conversationId: string, target: ZineAgentTarget): Record<string, EditorAiRuntimeTool> {
  return {
    [ZINE_READ_SPREAD_TOOL]: {
      description: READ_SPREAD_DESCRIPTION,
      inputSchema: EMPTY_SCHEMA as unknown as Record<string, unknown>,
      execute: async value => await execute(ZINE_READ_SPREAD_TOOL, value, conversationId, target),
    },
    [ZINE_OPERATIONS_GUIDE_TOOL]: {
      description: OPERATIONS_GUIDE_DESCRIPTION,
      inputSchema: EMPTY_SCHEMA as unknown as Record<string, unknown>,
      execute: async value => await execute(ZINE_OPERATIONS_GUIDE_TOOL, value, conversationId, target),
    },
    [ZINE_SUBMIT_OPERATIONS_TOOL]: {
      description: SUBMIT_OPERATIONS_DESCRIPTION,
      inputSchema: SUBMIT_OPERATIONS_SCHEMA as unknown as Record<string, unknown>,
      execute: async value => await execute(ZINE_SUBMIT_OPERATIONS_TOOL, value, conversationId, target),
    },
  }
}

/**
 * 本轮提示：模型看不见自己的工具表，只有这段话告诉它「影集能力在手上」以及
 * 「目标是不是已经打开」。目标不在时不是把工具收走，而是让它先问用户。
 */
export function buildZineToolsHint(target: ZineAgentTarget): string {
  let state: string
  try {
    target.assertCurrent()
    state = `This request is bound to zine project ${target.projectId}, spread ${target.spreadId}; read it with zine_read_spread before changing anything. Switching project or spread invalidates this request, even when the user switches back.`
  } catch (error) {
    state = `Zine tools are unavailable for this request: ${error instanceof Error ? error.message : String(error)}`
  }
  return [
    'You have the zine tools: zine_read_spread, zine_operations_guide and zine_submit_operations.',
    state,
    'Zine changes are committed as one undoable batch — the tool call is the confirmation step, so do not ask for a second confirmation. Deletions are refused unless the user authorized them.',
    'If the user is talking about an article or the live editor instead, use those capabilities; only reach for the zine tools when the target is a zine layout.',
  ].join(' ')
}
