/**
 * Agent 业务操作权限：应用自己执行的写入闸门。
 *
 * 三档（设置 · AI · Agent · 业务操作权限，存在 AIConfig.agent_permission_mode）：
 *   - read-only：允许查询与分析，任何业务写入直接拒绝；
 *   - confirm（默认）：写入前弹审批卡，用户确认后才执行；拒绝、取消、超时都不执行；
 *   - full-access：授权范围内直接执行，不再逐次确认。
 *
 * 闸门看的是工具注册表里的 mutation 声明，而不是提示词：
 *   - `none`：只读，永远放行；
 *   - `user-confirmed`：工具自己已经带差异浮窗 / 预览卡，confirm 档不再叠加第二张卡；
 *   - `commits-directly` / `undoable-batch`：调用即落盘，confirm 档必须先过审批。
 *
 * 第三方 MCP 工具不在这张表里（它们由 Go 侧的 riskClass 与自己的连接授权管理），
 * 因此不会因为这里没登记而获得额外放行；内建工具漏登记则按只读处理。
 */
import type { EditorAiRuntimeTool } from '@mo-gallery/ai-agent'

import { activeAgentConversationId } from '@/lib/ai-assistant/chat/active-surface'
import { agentToolMutationOf } from '@/lib/agent-tools/registry'
import {
  AGENT_TOOL_APPROVAL_TIMEOUT_MS,
  isAgentToolSessionApproved,
  requestAgentToolApproval,
} from '@/lib/agent/tool-approval'
import { normalizeAgentPermissionMode, type AgentPermissionMode } from './permission-mode'
import { useAiConfigStore } from '@/store/ai-config'
import {
  agentToolPermissionAction,
  resolveAgentToolMutation,
  summarizeAgentToolArguments,
} from './permission-policy'

/** 内建工具不属于任何 MCP 服务器，审批记录按伪 serverId 分组（与 run_command 同一做法）。 */
export const BUILTIN_AGENT_TOOL_SERVER_ID = 'builtin-agent'
const BUILTIN_AGENT_TOOL_SERVER_NAME = 'Agent 业务操作'

/**
 * 桥上的审批预算：Go 侧单次 MCP 调用上限 100 秒，这里留出往返余量，宁可早一点回
 * 「未确认」，也别让整条调用先崩成 transport error。
 */
export const BRIDGE_AGENT_TOOL_APPROVAL_TIMEOUT_MS = 70_000

/**
 * 读取当前生效的权限档位。配置还没加载时先拉一次；拉不到就按 confirm 处理——
 * 默认档位本身就是「用户确认」，不会因为配置缺失而放开写入。
 */
export async function resolveAgentPermissionMode(): Promise<AgentPermissionMode> {
  const store = useAiConfigStore.getState()
  const config = store.config ?? await store.refresh()
  return config ? normalizeAgentPermissionMode(config.agent_permission_mode) : 'confirm'
}

export type AgentToolAuthorization =
  | { ok: true; mode: AgentPermissionMode }
  | { ok: false; error: string }

export interface AuthorizeAgentToolInput {
  tool: string
  args?: Record<string, unknown> | null
  /** 内建循环直接传会话；桥上没有会话身份，回落到当前打开的对话。 */
  conversationId?: string | null
  toolCallId?: string
  signal?: AbortSignal
  timeoutMs?: number
}

function riskClassFor(tool: string): string {
  return /delete|remove|trash|permanently/i.test(tool) ? 'delete' : 'write'
}

const READ_ONLY_REFUSAL = '当前 Agent 业务操作权限为只读：该调用会修改业务数据，已阻止。'
  + '需要写入时，请在 设置 → AI → Agent 把「业务操作权限」改为「用户确认」。'

/**
 * 判断一次工具调用能不能执行；需要审批时会挂起等待用户。
 *
 * 返回 `{ok:false}` 时调用方必须原样把 error 回给模型，且不得执行工具。
 */
export async function authorizeAgentTool(input: AuthorizeAgentToolInput): Promise<AgentToolAuthorization> {
  const mode = await resolveAgentPermissionMode()
  const mutation = resolveAgentToolMutation(
    input.tool,
    input.args,
    agentToolMutationOf(input.tool) ?? 'none',
  )
  const action = agentToolPermissionAction(mode, mutation)
  if (action === 'allow' || action === 'self-confirmed') return { ok: true, mode }
  if (action === 'forbid') return { ok: false, error: `${READ_ONLY_REFUSAL}（${input.tool}）` }

  const conversationId = input.conversationId || activeAgentConversationId()
  if (!conversationId) {
    return {
      ok: false,
      error: `本次调用（${input.tool}）需要用户确认，但当前没有打开的 AI 对话，无法显示审批卡。`
        + '请让用户打开 AI 对话后重试，或先说明要做什么再调用。',
    }
  }

  if (isAgentToolSessionApproved(conversationId, BUILTIN_AGENT_TOOL_SERVER_ID, input.tool)) {
    return { ok: true, mode }
  }

  const settlement = await requestAgentToolApproval({
    id: input.toolCallId || `agent-tool-${input.tool}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    conversationId,
    serverId: BUILTIN_AGENT_TOOL_SERVER_ID,
    serverName: BUILTIN_AGENT_TOOL_SERVER_NAME,
    toolName: input.tool,
    riskClass: riskClassFor(input.tool),
    parameterSummary: summarizeAgentToolArguments(input.tool, input.args),
    signal: input.signal,
    timeoutMs: input.timeoutMs ?? AGENT_TOOL_APPROVAL_TIMEOUT_MS,
  })

  if (settlement.kind === 'cancelled') {
    return { ok: false, error: `这一轮已中止，${input.tool} 没有执行。` }
  }
  if (settlement.kind === 'timeout') {
    return { ok: false, error: `用户没有在时限内确认，${input.tool} 没有执行。` }
  }
  // 写操作只认「允许本次」：审批卡对非 read 风险不提供记住 / 本会话。
  if (settlement.decision !== 'approve') {
    return { ok: false, error: `用户拒绝了这次操作，${input.tool} 没有执行。` }
  }
  return { ok: true, mode }
}

/**
 * 执行器自带的确认：当某个工具在注册表里标成 `user-confirmed`，闸门不再弹卡，
 * 由执行体自己保证确认。编辑器 adapter 的 TipTap 路径没有差异浮窗，用这里补一张
 * 审批卡；Milkdown 路径则由 `applyTextEdit` 的字级差异窗口完成确认。
 *
 * read-only 仍然拒绝，full-access 直接放行，只有 confirm 档才等待。
 */
export async function requestDirectWriteConfirmation(input: {
  tool: string
  parameterSummary: string
  conversationId?: string | null
  toolCallId?: string
  signal?: AbortSignal
  timeoutMs?: number
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const mode = await resolveAgentPermissionMode()
  if (mode === 'full-access') return { ok: true }
  if (mode === 'read-only') return { ok: false, error: `${READ_ONLY_REFUSAL}（${input.tool}）` }

  const conversationId = input.conversationId || activeAgentConversationId()
  if (!conversationId) {
    return {
      ok: false,
      error: `本次调用（${input.tool}）需要用户确认，但当前没有打开的 AI 对话，无法显示审批卡。`,
    }
  }

  const settlement = await requestAgentToolApproval({
    id: input.toolCallId || `agent-tool-${input.tool}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    conversationId,
    serverId: BUILTIN_AGENT_TOOL_SERVER_ID,
    serverName: BUILTIN_AGENT_TOOL_SERVER_NAME,
    toolName: input.tool,
    riskClass: riskClassFor(input.tool),
    parameterSummary: input.parameterSummary,
    signal: input.signal,
    timeoutMs: input.timeoutMs ?? AGENT_TOOL_APPROVAL_TIMEOUT_MS,
  })
  if (settlement.kind === 'cancelled') return { ok: false, error: `这一轮已中止，${input.tool} 没有执行。` }
  if (settlement.kind === 'timeout') return { ok: false, error: `用户没有在时限内确认，${input.tool} 没有执行。` }
  if (settlement.decision !== 'approve') return { ok: false, error: `用户拒绝了这次操作，${input.tool} 没有执行。` }
  return { ok: true }
}

/**
 * 给内建模型的 runtimeTools 统一套上闸门。
 *
 * 内建循环直接调用执行体，不经过 `runAgentTool` 注册表入口；如果只保护桥，
 * 换到内建后端就能绕过同一档权限。未登记的工具保持原样（第三方 MCP 有自己的审批）。
 */
export function guardAgentRuntimeTools(
  tools: Record<string, EditorAiRuntimeTool>,
  options: { conversationId: string | null; timeoutMs?: number },
): Record<string, EditorAiRuntimeTool> {
  const guarded: Record<string, EditorAiRuntimeTool> = {}
  for (const [name, tool] of Object.entries(tools)) {
    if (agentToolMutationOf(name) === undefined) {
      guarded[name] = tool
      continue
    }
    guarded[name] = {
      ...tool,
      execute: async (input: unknown, context) => {
        const authorization = await authorizeAgentTool({
          tool: name,
          args: input && typeof input === 'object' ? input as Record<string, unknown> : null,
          conversationId: options.conversationId,
          toolCallId: context?.toolCallId,
          signal: context?.signal,
          timeoutMs: options.timeoutMs,
        })
        if (!authorization.ok) throw new Error(authorization.error)
        return await tool.execute(input, context)
      },
    }
  }
  return guarded
}
