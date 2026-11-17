/**
 * 外部 CLI Agent 的桌面场景桥（前端半边）。
 *
 * 链路：CLI 的 MCP 客户端 → `emulsion --desktop-mcp`（stdio，见 services/desktop_mcp.go）
 * → 应用回环 HTTP（desktop_mcp.go）→ 这里 → 页面上下文注册表（page-context.ts）。
 *
 * 为什么工具执行必须落在这里：用户打开的那一页只存在于渲染层 —— 正文的真身在编辑器
 * 实例里，文件夹路径要现问 Go 拿。Go 那边只做搬运：把请求发过来，等这里回填结果。
 *
 * 回填格式与 zine 桥的差别：成功时回**纯文本**，失败时回 `{"ok":false,"error":"…"}`。
 * Go 侧 mcpToolResult（services/zine_mcp.go:373-393）把整个载荷原样当作工具输出交给
 * 模型，只在载荷是 ok=false 的信封时才翻成 isError。所以成功路径不套 JSON 信封，模型
 * 直接读到干净的正文，而不是一圈被转义过的字符串。
 */
import { Events } from '@wailsio/runtime'

import { CompleteDesktopMCPCall } from '@/lib/api/editor-ai-bridge'

import { hasArticlePageContext, hasArticlePageWriter } from './context'
import { PAGE_APPLY_EDIT_TOOL, PAGE_READ_CONTEXT_TOOL, executePageApplyEdit, executePageReadContext } from '@/lib/ai-assistant/tools/page'
import { WEB_SEARCH_TOOL, executeWebSearch } from '@/lib/ai-assistant/tools/web-search'
import { DECIDE_TOOL, executeDecide } from '@/lib/ai-assistant/tools/decision'
import { OPS_ADD_LINK_TOOL, OPS_READ_RADAR_TOOL, executeOpsAddLink, executeOpsReadRadar } from '@/lib/ai-assistant/tools/ops'
import { PHOTOS_CONTEXT_TOOL, executePhotosContext } from '@/lib/ai-assistant/tools/photos'
import { ARTICLE_PROPOSE_DRAFT_TOOL, executeArticleProposeDraft } from '@/lib/ai-assistant/tools/article-draft'

export const PAGE_MCP_REQUEST_EVENT = 'desktop:mcp:request'

/** Go 侧发来的一次工具调用。 */
export interface PageMcpCall {
  id: string
  tool: string
  arguments?: Record<string, unknown> | null
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message
  if (typeof error === 'string' && error.trim()) return error
  return fallback
}

/** 失败信封：Go 侧会把它翻成 isError，把这句话原样交给模型。 */
function errorPayload(message: string): string {
  return JSON.stringify({ ok: false, error: message })
}

async function handleCall(call: PageMcpCall): Promise<string> {
  switch (call.tool) {
    case PAGE_READ_CONTEXT_TOOL:
      // 没有可读页面时按失败回：模型需要知道「读不到」，而不是把一句提示当成正文。
      if (!hasArticlePageContext()) {
        return errorPayload('当前应用里没有打开可读的页面（用户可能不在文章编辑页）。')
      }
      return await executePageReadContext(call.arguments)
    case PAGE_APPLY_EDIT_TOOL:
      // 改不了（只读、编辑器没就绪）时同样按失败回：模型据此改口问一句，而不是以为改成了。
      if (!hasArticlePageWriter()) {
        return errorPayload('当前正文不可编辑（用户可能不在文章编辑页，或那是只读视图）。')
      }
      // 这里要等用户在浮窗里点确认：Go 侧那头的请求就一直挂着等，上限是
      // `ZineMCPCallTimeout`（120s，见 services/zine_mcp.go），超时后模型会收到失败。
      return await executePageApplyEdit(call.arguments)
    case WEB_SEARCH_TOOL:
      // 与页面无关：不管用户开着哪一页都能搜。结果是结构化数据，直接回 JSON ——
      // 模型要的是链接与摘要，转成散文反而丢字段。
      return JSON.stringify(await executeWebSearch(call.arguments))
    case DECIDE_TOOL:
      // 同样与页面无关。回 JSON 而不是散文：概率、选项、等级下标都是要靠字段取的，
      // 而且降级时要靠 degraded/note 让模型知道结论未经校验。
      return JSON.stringify(await executeDecide(call.arguments))
    case OPS_READ_RADAR_TOOL:
      // 读的是「用户眼前这批素材」。不在运营页时 executeOpsReadRadar 自己会说明；
      // 这里回纯文本 —— 素材列表本来就是给模型读的，套一层 JSON 只是多一层转义。
      return await executeOpsReadRadar(call.arguments)
    case OPS_ADD_LINK_TOOL:
      // 回 JSON：ok/reason 是模型判断「真加进去了还是被抓取挡了」的唯一依据。
      return await executeOpsAddLink(call.arguments)
    case PHOTOS_CONTEXT_TOOL:
      // 纯文本事实单：模型要的是逐张可引用的时间/地点/器材，套 JSON 只会多一层转义。
      // 本地库与云端都不可用（未建库、未连接）时执行体自己会把「查无」说清楚。
      return await executePhotosContext(call.arguments)
    case ARTICLE_PROPOSE_DRAFT_TOOL:
      // 与 page_apply_edit 同一个等待语义：确认卡要等用户点「存为文章」，Go 侧请求
      // 一直挂着（上限 ZineMCPCallTimeout 120s）。conversationId 桥这边拿不到，记空串。
      return await executeArticleProposeDraft(call.arguments, undefined)
    default:
      return errorPayload(`未知的桌面工具：${call.tool}`)
  }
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
      .catch(error => CompleteDesktopMCPCall(call.id, errorPayload(errorMessage(error, '桌面工具执行失败'))))
  })
}
