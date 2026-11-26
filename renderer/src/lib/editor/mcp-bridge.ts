/**
 * 外部 CLI Agent 的 editor 场景桥（前端半边）。
 *
 * 链路：CLI 的 MCP 客户端 → `emulsion --editor-mcp`（stdio，见 services/mcp/editor_mcp.go）
 * → 应用回环 HTTP → 这里 → `lib/agent-tools` 注册表 → `lib/editor/mcp-tools.ts`。
 *
 * 这个文件只负责「收事件、转成调用、回填结果」。工具本身的行为（校验、automation 调用、
 * 草稿读写）在 `mcp-tools.ts` 里，内建模型走的是同一个执行体。
 *
 * 编辑器是直接落笔的：每一条改动性调用都没有二次确认，所以 `executors/editor.ts` 把它们
 * 标成 `commits-directly`；模型调一次就已经提交，之后再读 `editor_get_format_state` 确认。
 */
import { Events } from '@wailsio/runtime'

import { CompleteEditorMCPCall } from '@/lib/api/editor-ai-bridge'
import { errorEnvelope, errorMessage, runAgentTool } from '@/lib/agent-tools'

export { executeEditorMcpTool } from './mcp-tools'

export const EDITOR_MCP_REQUEST_EVENT = 'editor:mcp:request'

/** Go 侧发来的一次工具调用。 */
export interface EditorMcpCall {
  id: string
  tool: string
  arguments?: Record<string, unknown> | null
}

/**
 * 注册桥。返回取消订阅函数；应用启动时在主窗口注册一次即可（与 zine / desktop 桥
 * 同样的做法 —— 事件是广播的，第二个窗口再订阅会把同一次调用应答两遍）。
 */
export function initializeEditorMcpBridge(): () => void {
  return Events.On(EDITOR_MCP_REQUEST_EVENT, (event: { data?: EditorMcpCall } | EditorMcpCall) => {
    const call = (event as { data?: EditorMcpCall })?.data ?? (event as EditorMcpCall)
    if (!call?.id) return
    void runAgentTool({
      id: call.id,
      tool: call.tool,
      arguments: call.arguments ?? null,
      scene: 'editor',
    })
      .then(payload => CompleteEditorMCPCall(call.id, payload))
      .catch(error => CompleteEditorMCPCall(call.id, errorEnvelope(errorMessage(error, 'editor 工具调用失败'))))
  })
}
