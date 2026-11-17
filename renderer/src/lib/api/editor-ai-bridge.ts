import * as App from '@/../bindings/mo-gallery-desktop/app'
import type { EditorAiConversationDTO } from '@/types/service-models'
import { requireWailsResult } from '@/lib/desktop/wails-contracts'
import type { EditorAiConversationDto } from './types'

// ListExternalModels：让 AI 助手按需读取外部 CLI Agent 自己的模型清单（带来源标注）。
export { DeleteEditorAiConversation, GetAiConfig, GetAiHttpPort, GetAiImageDataURL, GetDshAgentToken, ListExternalModels } from '@/../bindings/mo-gallery-desktop/app'
// 工作区目录：左栏信息卡要显示 Agent 这一轮实际能读到的目录（资源库根 / 文章存放位置）。
// 两者都可能拿不到（资源库没打开、文章位置没设置），拿不到就是空串，不当异常。
export { GetArticleWorkspaceDir, GetLocalLibraryRoot } from '@/../bindings/mo-gallery-desktop/app'
// SearchWeb：按「系统设置 · AI · 网络搜索」里选定的通道联网检索一次。放在 Go 侧做是
// 因为有 CORS 与凭据两件事：浏览器的 fetch 打不到各家搜索 API，key 也不该落在渲染层。
export { SearchWeb } from '@/../bindings/mo-gallery-desktop/app'
// Decide：向官网的决策服务问一次判断（noul 概率 / choice 分类 / score 分级）。
// 同样落在 Go 侧：桌面端不持有任何供应商凭据，请求经官网 /api/decision 转发。
export { Decide } from '@/../bindings/mo-gallery-desktop/app'
// zine 场景的 MCP 桥回填：前端执行完一次外部 Agent 的工具调用后把结果交回 Go（见
// lib/zine/ai/mcp-bridge.ts 与根目录 zine_mcp.go）。
export { CompleteZineMCPCall } from '@/../bindings/mo-gallery-desktop/app'
// 桌面场景的 MCP 桥回填：外部 CLI Agent 问「用户开着哪一页」时，由前端回答（见
// lib/ai-assistant/page/mcp-bridge.ts 与根目录 desktop_mcp.go）。
export { CompleteDesktopMCPCall } from '@/../bindings/mo-gallery-desktop/app'

// editor 场景（TipTap 直控）的回填入口，见 editor_mcp.go 的 CompleteEditorMCPCall。
export { CompleteEditorMCPCall } from '@/../bindings/mo-gallery-desktop/app'

// Fork 血缘：分支是整段复制的独立对话，血缘不参与上下文拼接，只用于导航——
// 「这条对话是从哪儿分出来的」（面包屑）与「这条消息被分岔过几次」（角标）。
export { GetEditorAiConversationForks, GetEditorAiConversationForkSource } from '@/../bindings/mo-gallery-desktop/app'

function conversation(source: EditorAiConversationDTO) {
  return {
    ...source,
    title: source.title ?? undefined,
    summary: source.summary ?? undefined,
    lastModel: source.lastModel ?? undefined,
    systemPrompt: source.systemPrompt ?? undefined,
    workspaceTarget: source.workspaceTarget ?? undefined,
  } satisfies EditorAiConversationDto
}

export async function GetEditorAiConversations(...args: Parameters<typeof App.GetEditorAiConversations>) {
  return (await App.GetEditorAiConversations(...args)).map(conversation)
}

export async function GetEditorAiConversationPage(...args: Parameters<typeof App.GetEditorAiConversationPage>) {
  const page = requireWailsResult(await App.GetEditorAiConversationPage(...args), 'GetEditorAiConversationPage')
  return { ...page, items: page.items.map(conversation) }
}


export async function GetEditorAiConversation(...args: Parameters<typeof App.GetEditorAiConversation>) {
  const result = requireWailsResult(await App.GetEditorAiConversation(...args), 'GetEditorAiConversation')
  return { ...result, ...conversation(result) }
}

export async function GetEditorAiConversationMessagesPage(...args: Parameters<typeof App.GetEditorAiConversationMessagesPage>) {
  const result = requireWailsResult(await App.GetEditorAiConversationMessagesPage(...args), 'GetEditorAiConversationMessagesPage')
  return { ...result, ...conversation(result) }
}

export async function CreateEditorAiConversation(...args: Parameters<typeof App.CreateEditorAiConversation>) {
  return conversation(requireWailsResult(await App.CreateEditorAiConversation(...args), 'CreateEditorAiConversation'))
}

export async function UpdateEditorAiConversation(...args: Parameters<typeof App.UpdateEditorAiConversation>) {
  return conversation(requireWailsResult(await App.UpdateEditorAiConversation(...args), 'UpdateEditorAiConversation'))
}

export async function ClearEditorAiConversation(...args: Parameters<typeof App.ClearEditorAiConversation>) {
  return conversation(requireWailsResult(await App.ClearEditorAiConversation(...args), 'ClearEditorAiConversation'))
}

export async function AppendEditorAiMessage(...args: Parameters<typeof App.AppendEditorAiMessage>) {
  return requireWailsResult(await App.AppendEditorAiMessage(...args), 'AppendEditorAiMessage')
}

export async function FinishEditorAiMessage(...args: Parameters<typeof App.FinishEditorAiMessage>) {
  return requireWailsResult(await App.FinishEditorAiMessage(...args), 'FinishEditorAiMessage')
}

export async function UpdateEditorAiTaskState(...args: Parameters<typeof App.UpdateEditorAiTaskState>) {
  return requireWailsResult(await App.UpdateEditorAiTaskState(...args), 'UpdateEditorAiTaskState')
}

export async function GetStoryAiModels(...args: Parameters<typeof App.GetStoryAiModels>) {
  return requireWailsResult(await App.GetStoryAiModels(...args), 'GetStoryAiModels')
}
