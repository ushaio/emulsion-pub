// 本地资源库右栏「描述」区块：让看图模型描述当前图片。
//
// 走的是桌面端已有的本地 AI 代理（`/v1/chat/completions`，无鉴权、原样透传），
// 所以不需要新增任何 Go 侧服务：前端把资产图片压成 data URL 后直接发给视觉模型。
// 提示词本身来自「系统设置 · AI · 提示词管理」，见 `@/lib/ai/prompts`。

import { generateEditorAiText } from '@mo-gallery/ai-agent'
import { GetAiConfig } from '@/lib/api/editor-ai-bridge'
import { getLocalEndpoint, resolveAgentRoleModel } from '@/lib/api/editor-ai-local'
import {
  AI_ASSET_DESCRIPTION_MAX_CHARS,
  AI_PROMPT_ASSET_DESCRIPTION,
  resolveAiPromptText,
} from '@/lib/ai/prompts'
import { fetchImageAsDataUrl } from '@/lib/ai-assistant/chat/image-data'
import type { LocalAsset } from './types'

/** 送给模型前把图片缩到这条边以内：够看清内容，又不至于把请求体撑爆。 */
const DESCRIPTION_IMAGE_MAX_EDGE = 1024

/**
 * 生成一段资源描述。
 * 图片优先用预览图（比缩略图清楚、比原图小），失败再退到原图。
 */
export async function generateAssetDescription(
  asset: Pick<LocalAsset, 'previewUrl' | 'originalUrl' | 'thumbnailUrl'>,
  signal?: AbortSignal,
): Promise<string> {
  const imageUrl = asset.previewUrl || asset.originalUrl || asset.thumbnailUrl
  if (!imageUrl) throw new Error('该资源没有可用的图片')

  const [endpoint, model, config, dataUrl] = await Promise.all([
    getLocalEndpoint(),
    resolveAgentRoleModel(undefined, 'vision'),
    GetAiConfig(),
    fetchImageAsDataUrl(imageUrl, signal, DESCRIPTION_IMAGE_MAX_EDGE),
  ])

  const systemPrompt = resolveAiPromptText(config?.prompts, AI_PROMPT_ASSET_DESCRIPTION)
  const text = await generateEditorAiText({
    endpoint,
    model,
    temperature: 0.3,
    signal,
    messages: [
      { role: 'system', text: systemPrompt },
      { role: 'user', text: '请描述这张图片。', images: [dataUrl] },
    ],
  })
  return clampAssetDescription(text)
}

/**
 * 代码层硬截断到 50 字：不能指望模型一定守字数，所以最后再兜一次底。
 * 用 Array.from 按码点切，避免把代理对（emoji）劈成半个字符。
 */
export function clampAssetDescription(text: string): string {
  const trimmed = text.trim().replace(/^[「“"']+/, '').replace(/[」”"']+$/, '').trim()
  const characters = Array.from(trimmed)
  return characters.length <= AI_ASSET_DESCRIPTION_MAX_CHARS
    ? trimmed
    : characters.slice(0, AI_ASSET_DESCRIPTION_MAX_CHARS).join('')
}

/** 读同源资产 URL → 缩放 → JPEG data URL 的实现见 `@/lib/ai-assistant/chat/image-data`（与悬浮球附件共用一套）。 */
