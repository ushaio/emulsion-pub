// 本地资源库右栏「标签」行：让看图模型直接生成标签建议。
//
// 和 ai-describe.ts 走同一条视觉模型管线（桌面端本地 AI 代理 `/v1/chat/completions`，
// 无鉴权、原样透传）：前端把资产图片压成 data URL 直接发给视觉模型，不需要新增 Go 服务。
// 与旧的 embedding 零样本方案不同——这里不限定候选词表，模型看图自由给词；「结合已有标签」
// 只作为两点：① 提示词里把库里已有标签列为「可优先复用」的参考；② 返回后前端做一次命中匹配，
// 命中的建议直接复用已有标签，避免重复建同义标签。
//
// 提示词来自「系统设置 · AI · 提示词管理」，见 `@/lib/ai/prompts`。

import { generateEditorAiText } from '@mo-gallery/ai-agent'
import { GetAiConfig } from '@/lib/api/editor-ai-bridge'
import { getLocalEndpoint, resolveAgentRoleModel } from '@/lib/api/editor-ai-local'
import { AI_PROMPT_ASSET_TAGS, resolveAiPromptText } from '@/lib/ai/prompts'
import { fetchImageAsDataUrl } from '@/lib/ai-assistant/chat/image-data'
import type { LocalAsset } from './types'

/** 送给模型前把图片缩到这条边以内：够看清内容，又不至于把请求体撑爆。 */
const TAGS_IMAGE_MAX_EDGE = 1024
/** 单条标签的字符上限，防止模型把一整句话塞进一个标签。 */
const TAG_MAX_CHARS = 12
/** 送进提示词作「可优先复用」参考的已有标签条数上限，避免提示词被几百个词撑爆。 */
const EXISTING_TAG_HINT_LIMIT = 80
/** 代码层硬截断：模型可能多给，最终只保留这么多条建议。 */
export const AI_ASSET_TAGS_MAX_COUNT = 8

/**
 * 生成标签建议。
 *
 * @param existingTagNames 库里已有的标签名，作为「可优先复用」参考 + 提示词参考。
 * @returns 清洗、去重（大小写无关）后的标签名数组，最多 {@link AI_ASSET_TAGS_MAX_COUNT} 条。
 */
export async function generateAssetTags(
  asset: Pick<LocalAsset, 'previewUrl' | 'originalUrl' | 'thumbnailUrl'>,
  existingTagNames: string[] = [],
  signal?: AbortSignal,
): Promise<string[]> {
  const imageUrl = asset.previewUrl || asset.originalUrl || asset.thumbnailUrl
  if (!imageUrl) throw new Error('该资源没有可用的图片')

  const [endpoint, model, config, dataUrl] = await Promise.all([
    getLocalEndpoint(),
    resolveAgentRoleModel(undefined, 'vision'),
    GetAiConfig(),
    fetchImageAsDataUrl(imageUrl, signal, TAGS_IMAGE_MAX_EDGE),
  ])

  const systemPrompt = resolveAiPromptText(config?.prompts, AI_PROMPT_ASSET_TAGS)
  const hints = existingTagNames
    .map((name) => name.trim())
    .filter(Boolean)
    .slice(0, EXISTING_TAG_HINT_LIMIT)
  const userText = hints.length
    ? `请为这张照片生成标签。若下列已有标签语义合适，请优先原样使用它们：${hints.join('、')}`
    : '请为这张照片生成标签。'

  const text = await generateEditorAiText({
    endpoint,
    model,
    temperature: 0.2,
    signal,
    messages: [
      { role: 'system', text: systemPrompt },
      { role: 'user', text: userText, images: [dataUrl] },
    ],
  })
  return parseAssetTags(text)
}

/**
 * 把模型返回的文本解析成标签数组。
 * 优先按 JSON 数组解析（去掉 ``` 代码块围栏）；失败则退化为按分隔符切分。
 * 统一清洗：去项目符号/引号/多余空白、限长、不分大小写去重、保序。
 */
export function parseAssetTags(raw: string): string[] {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json|JSON)?\s*/u, '')
    .replace(/\s*```$/u, '')
    .trim()

  let candidates: unknown[] = []
  const parsed = tryParseJsonArray(cleaned)
  if (parsed) {
    candidates = parsed
  } else {
    candidates = cleaned.split(/[\n,，、;；|]+/u)
  }

  const result: string[] = []
  const seen = new Set<string>()
  for (const item of candidates) {
    const name = sanitizeTagName(typeof item === 'string' ? item : String(item ?? ''))
    if (!name) continue
    const key = name.toLocaleLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(name)
    if (result.length >= AI_ASSET_TAGS_MAX_COUNT) break
  }
  return result
}

function tryParseJsonArray(text: string): unknown[] | null {
  if (!text.startsWith('[')) return null
  try {
    const value: unknown = JSON.parse(text)
    return Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

function sanitizeTagName(value: string): string {
  const trimmed = value
    .trim()
    .replace(/^[\s#\-*·•>]+/u, '') // 去掉列表符号/前缀
    .replace(/^[「“"'`]+|[」”"'`]+$/gu, '') // 去首尾引号
    .trim()
  if (!trimmed) return ''
  const characters = Array.from(trimmed)
  return characters.length <= TAG_MAX_CHARS
    ? trimmed
    : characters.slice(0, TAG_MAX_CHARS).join('')
}
