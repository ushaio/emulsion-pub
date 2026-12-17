/**
 * 渲染层工具面的唯一入口。
 *
 * 约定：
 *  - **目录**在 `catalog.generated.ts`（由 `backend-src/services/mcp/catalog.json` 生成，
 *    模型看到的名字 / 描述 / schema 就是它）；
 *  - **执行器**在 `executors/*`，按工具名注册，注册即生效（下面三行 import 就是全部注册）；
 *  - 桥只做搬运：收到 Go 的事件 → `runAgentTool` → 把字符串回填。
 *
 * 新增一个工具的顺序：改 catalog.json → 跑 `pnpm gen:agent-tools` → 在对应场景的
 * `executors/*.ts` 里补一条。漏补执行器时，开发期会在控制台看到缺口清单；
 * 多出来的（目录里没有）也会报出来，避免拼错名字却一直静默失败。
 */
import './executors/desktop'
import './executors/zine'
import './executors/editor'

import { errorEnvelope } from './payload'
import {
  agentToolSceneLabel,
  describeAgentToolRegistryGaps,
  resolveAgentToolExecutor,
} from './registry'
import { BRIDGE_AGENT_TOOL_APPROVAL_TIMEOUT_MS, authorizeAgentTool } from '@/lib/agent/permission'
import type { AgentToolInvocation } from './types'

export * from './types'
export * from './payload'
export { AGENT_TOOL_CATALOG, AGENT_TOOL_CATALOG_SHA256 } from './catalog.generated'
export { normalizeAgentToolName } from './tool-name'
export {
  agentToolSceneLabel,
  describeAgentToolRegistryGaps,
  missingAgentToolExecutors,
  registerAgentTool,
  registerAgentTools,
  registeredAgentToolNames,
  resolveAgentToolExecutor,
  strayAgentToolExecutors,
} from './registry'

/**
 * 执行一次工具调用，返回模型直接读到的载荷。
 *
 * 找不到执行器、或者执行器属于别的场景时，都按失败信封回：这两种都是接线错误，
 * 让模型看到「没有这个工具」比抛异常导致桥挂掉更好——桥挂掉会让整台 MCP 服务超时。
 */
export async function runAgentTool(invocation: AgentToolInvocation): Promise<string> {
  const resolved = resolveAgentToolExecutor(invocation.tool)
  if (!resolved) {
    return errorEnvelope(`未知的${agentToolSceneLabel(invocation.scene)}工具：${invocation.tool}`)
  }
  if (resolved.scene !== invocation.scene) {
    return errorEnvelope(
      `工具 ${invocation.tool} 属于${agentToolSceneLabel(resolved.scene)}场景，不能在这条桥上执行`,
    )
  }
  // 权限闸门在**执行之前**：只读档拒绝、确认档挂起等审批、完全访问放行。
  // 放在这里而不是每个执行器里，是为了让三条桥与内建循环共用一个判断（内建循环
  // 见 `guardAgentRuntimeTools`）。
  const authorization = await authorizeAgentTool({
    tool: invocation.tool,
    args: invocation.arguments,
    toolCallId: invocation.id,
    timeoutMs: BRIDGE_AGENT_TOOL_APPROVAL_TIMEOUT_MS,
  })
  if (!authorization.ok) return errorEnvelope(authorization.error)
  return await resolved.run(invocation)
}

/** 开发期自检：登记表与目录对不上时把缺口打出来（生产不跑）。 */
if (import.meta.env?.DEV) {
  const gaps = describeAgentToolRegistryGaps()
  if (gaps.length > 0) {
    console.warn(`[agent-tools] 工具目录与执行器不一致：${gaps.join('；')}`)
  }
}
