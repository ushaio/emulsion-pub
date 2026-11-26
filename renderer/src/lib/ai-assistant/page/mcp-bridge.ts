/**
 * 外部 CLI Agent 的桌面场景桥（前端半边）。
 *
 * 链路：CLI 的 MCP 客户端 → `emulsion --desktop-mcp`（stdio，见 services/desktop_mcp.go）
 * → 应用回环 HTTP（desktop_mcp.go）→ 这里 → `lib/agent-tools` 的注册表 → 对应执行器。
 *
 * 为什么工具执行必须落在这里：用户打开的那一页只存在于渲染层 —— 正文的真身在编辑器
 * 实例里，文件夹路径要现问 Go 拿。Go 那边只做搬运：把请求发过来，等这里回填结果。
 *
 * 这个文件只负责「收事件、转成调用、回填结果」。工具本身的分支语义（读不到页面时怎么回、
 * 哪些该回 JSON、哪些要等用户确认）都在 `agent-tools/executors/desktop.ts` 里。
 *
 * 回填格式与 zine 桥的差别：成功时回**纯文本或 JSON 字符串**，失败时回
 * `{"ok":false,"error":"…"}` 信封。Go 侧 mcpToolResult（services/zine_mcp.go）把整个载荷
 * 原样当作工具输出交给模型，只在载荷是 ok=false 的信封时才翻成 isError。所以成功路径
 * 不套信封，模型直接读到干净的正文，而不是一圈被转义过的字符串。
 */
import { Events } from '@wailsio/runtime'

import { CompleteDesktopMCPCall } from '@/lib/api/editor-ai-bridge'
import { errorEnvelope, errorMessage, runAgentTool } from '@/lib/agent-tools'

export const PAGE_MCP_REQUEST_EVENT = 'desktop:mcp:request'

/** Go 侧发来的一次工具调用。 */
export interface PageMcpCall {
  id: string
  tool: string
  arguments?: Record<string, unknown> | null
}

async function handleCall(call: PageMcpCall): Promise<string> {
  return await runAgentTool({
    id: call.id,
    tool: call.tool,
    arguments: call.arguments ?? null,
    scene: 'desktop',
  })
}

/**
 * 注册桥。返回取消订阅函数；应用启动时注册一次即可（与 zine 桥同样的做法）。
 */
export function initializePageMcpBridge(): () => void {
  return Events.On(PAGE_MCP_REQUEST_EVENT, (event: { data?: PageMcpCall } | PageMcpCall) => {
    const call = (event as { data?: PageMcpCall })?.data ?? (event as PageMcpCall)
    if (!call?.id) return
    void handleCall({ id: call.id, tool: call.tool, arguments: call.arguments ?? null })
      .then(payload => CompleteDesktopMCPCall(call.id, payload))
      .catch(error => CompleteDesktopMCPCall(call.id, errorEnvelope(errorMessage(error, '桌面工具执行失败'))))
  })
}
