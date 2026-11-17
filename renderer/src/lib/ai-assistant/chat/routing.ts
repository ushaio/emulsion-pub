import type { StoryAiModelsResponse } from '@/lib/api/types'

export type AssistantAgentRoute = {
  backend?: string
}

/**
 * 带图对话要用的模型：默认对话模型本身标记了「视觉理解」就直接用它，否则挑模型源里第一个
 * 标记了「视觉理解」的模型；一个都没有时返回空串，由调用方回落到默认对话模型。
 */
export function visionModelId(catalog: StoryAiModelsResponse | null | undefined, defaultModel = ''): string {
  const configured = defaultModel.trim()
  if (configured && catalog?.models.some(model => model.id === configured && model.vision)) return configured
  return catalog?.models.find(model => model.vision)?.id || ''
}

/**
 * 桌面 Agent 路由：模型只认「系统设置 → 模型源」里的默认项，Agent 自己不再持有模型。
 *   - 对话：默认对话模型
 *   - 生图：默认图片模型
 *   - 带图对话：视觉模型（见 visionModelId），原先「视觉模型先看图 → 主模型作答」的两段式已取消
 * 「模型配置 → Agent 管理」里原来的「模型路由」面板已删除，旧字段（primary_model / text_model /
 * vision_model / image_model / vision_output_mode）保留在 config.json 里但不再被读取。
 */
export function resolveAssistantRoute(input: {
  agent?: AssistantAgentRoute | null
  catalog?: StoryAiModelsResponse | null
  manualModel?: string
  hasImages?: boolean
  imageMode?: boolean
}) {
  const { agent, catalog, imageMode = false, hasImages = false } = input
  // DSH 与外部 CLI Agent 都自带模型选择，不经过桌面模型源目录，因此没有可校验的
  // catalog 路由；只要不是生图就直接放行。
  //
  // Mastra **故意不在**这里：它是经桌面 /v1 代理调模型的 Node sidecar，模型必须来自桌面
  // 模型源，所以与内建一样走下面的 catalog 路由（解析出 provider:model 交给请求体）。
  //
  // 图片不再让路由失效：外部 CLI Agent 没有「视觉/图像」这种桌面模型分工，附带
  // 的图片会以文件形式落进本轮工作目录交给 CLI（见 /ai/agent/run 的 images）。
  // 仍然挡住的只有生图——那是桌面模型循环的能力，CLI 后端没有。
  if (agent?.backend === 'dsh' || agent?.backend === 'external') {
    return { outputModel: agent.backend, mode: 'primary', valid: !imageMode }
  }
  const manual = input.manualModel !== undefined
  const available = (id: string, image: boolean) => Boolean(id && catalog?.models.some(model =>
    model.id === id && (image ? model.capabilities?.includes('image') : !model.capabilities || model.capabilities.includes('chat')),
  ))
  const defaultModel = (imageMode ? catalog?.defaultImageModel : catalog?.defaultModel)?.trim() || ''
  // Stale global defaults may fall back; an explicit manual selection must not.
  const fallback = available(defaultModel, imageMode) ? defaultModel
    : catalog?.models.find(model => imageMode ? model.capabilities?.includes('image') : !model.capabilities || model.capabilities.includes('chat'))?.id || ''
  const outputModel = manual ? input.manualModel?.trim() || ''
    : imageMode ? fallback
      : hasImages ? visionModelId(catalog, defaultModel) || fallback : fallback
  const mode = imageMode ? 'image' : hasImages ? 'vision' : 'primary'
  return {
    outputModel,
    mode,
    valid: available(outputModel, imageMode),
  }
}
