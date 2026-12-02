/**
 * 外部 CLI Agent 的 zine 场景桥。
 *
 * 链路：CLI 的 MCP 客户端 → `emulsion --zine-mcp`（stdio，见 services/zine_mcp.go）
 * → 应用回环 HTTP → 这里 → `lib/agent-tools` 注册表 → `lib/zine/ai/mcp-tools.ts`。
 *
 * 这个文件只负责「收事件、转成调用、回填结果」。工具本身的行为（快照读取、批次校验、
 * 宿主提交与可撤销改动集）在 `mcp-tools.ts` 里，内建模型走的是同一个执行体。
 *
 * 回填格式与 desktop 桥的差别：zine 永远回 `{ok:true,result}` / `{ok:false,error}` 信封，
 * 连成功也套一层，因为宿主提交的结果本身就是结构化的（applied / summary / changeEntries）。
 * Go 侧只在 ok=false 时翻成 isError。
 */
import { Events } from '@wailsio/runtime'

import { CompleteZineMCPCall } from '@/lib/api/editor-ai-bridge'
import { errorMessage, runAgentTool } from '@/lib/agent-tools'

export { currentZineTargetLabel, executeZineMcpTool, hasZineTarget } from './mcp-tools'

export const ZINE_MCP_REQUEST_EVENT = 'zine:mcp:request'

/** Go 侧发来的一次工具调用。 */
export interface ZineMcpCall {
  id: string
  requestId: string
  tool: string
  arguments?: Record<string, unknown> | null
}

function encode(envelope: unknown): string {
  return JSON.stringify(envelope)
}

/**
 * 注册桥。返回取消订阅函数；应用启动时注册一次即可（与编辑器自动化桥同样的做法）。
 */
export function initializeZineMcpBridge(): () => void {
  return Events.On(ZINE_MCP_REQUEST_EVENT, (event: { data?: ZineMcpCall } | ZineMcpCall) => {
    const call = (event as { data?: ZineMcpCall })?.data ?? (event as ZineMcpCall)
    if (!call?.id) return
    void runAgentTool({
      id: call.id,
      requestId: call.requestId,
      tool: call.tool,
      arguments: call.arguments ?? null,
      scene: 'zine',
    })
      .then(payload => CompleteZineMCPCall(call.id, payload))
      .catch(error => CompleteZineMCPCall(call.id, encode({ ok: false, error: errorMessage(error, 'zine 工具执行失败') })))
  })
}
