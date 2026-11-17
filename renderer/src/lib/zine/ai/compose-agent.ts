import {
  buildZineComposeMessages,
  streamEditorAiText,
  withZineComposeReviewContext,
  parseZineComposeResult,
  ZINE_COMPOSE_MAX_ASSETS,
  type ZineComposeAsset,
  type ZineComposeResult,
  type ZineComposeTurn,
  type EditorAiStreamEvent,
} from '@mo-gallery/ai-agent'

import { getLocalEndpoint, getLocalStoryAiModels } from '@/lib/api/editor-ai-local'
import { visionModelId } from '@/lib/ai-assistant/chat/routing'

import { createZineAssetAiThumbnail } from '@/lib/zine/render/spread-raster'
import type { ZineAsset } from '@/lib/zine/types'

interface RequestZineComposeInput {
  assets: ZineAsset[]
  brief: string
  language: 'zh' | 'en'
  history?: ZineComposeTurn[]
  selectedProposalId?: string
  signal: AbortSignal
  onProgress?: (stage: 'context' | 'previews' | 'model' | 'validation', detail?: string) => void
  onEvent?: (event: EditorAiStreamEvent) => void
}

const REQUEST_TIMEOUT_MS = 180_000
const MAX_PREVIEW_DATA_LENGTH = 12 * 1024 * 1024

/** Read-only planning. No editor tools, document writes, or automatic fallback layouts. */
export async function requestZineCompose(input: RequestZineComposeInput): Promise<ZineComposeResult> {
  const zh = input.language === 'zh'
  const abortError = () => new DOMException(zh ? '已取消策划' : 'Planning cancelled', 'AbortError')
  if (input.signal.aborted) throw abortError()
  if (!input.assets.length || input.assets.length > ZINE_COMPOSE_MAX_ASSETS) {
    throw new Error(zh
      ? `请选择 1–${ZINE_COMPOSE_MAX_ASSETS} 张照片进行内容初审。`
      : `Select 1–${ZINE_COMPOSE_MAX_ASSETS} photos for review.`)
  }
  if (new Set(input.assets.map(asset => asset.id)).size !== input.assets.length) {
    throw new Error(zh ? '素材编号重复，请重新选择照片。' : 'Duplicate material IDs. Select your photos again.')
  }

  const controller = new AbortController()
  const cancel = () => controller.abort(abortError())
  input.signal.addEventListener('abort', cancel, { once: true })
  const timeout = setTimeout(() => controller.abort(new Error(zh
    ? '内容策划超时，请减少照片数量或检查模型连接后重试。'
    : 'Planning timed out. Try fewer photos or check the model connection.')), REQUEST_TIMEOUT_MS)
  const { signal } = controller
  let onAbort: (() => void) | undefined
  const cancelled = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason ?? abortError())
    signal.addEventListener('abort', onAbort, { once: true })
  })
  const checkAbort = () => {
    if (signal.aborted) throw signal.reason ?? abortError()
  }

  try {
    return await Promise.race([cancelled, (async () => {
      input.onProgress?.('context')
      const [models, endpoint] = await Promise.all([getLocalStoryAiModels(), getLocalEndpoint()])
      checkAbort()
      // 模型只跟随「模型源」：默认对话模型能看图就用它，否则自动挑标记了「视觉理解」的模型。
      const modelId = visionModelId(models, models.defaultModel) || models.defaultModel
      const model = models.models.find(option => option.id === modelId)
      if (!model || !model.vision || (model.capabilities?.length && !model.capabilities.includes('chat'))) {
        throw new Error(zh
          ? '内容初审需要看图模型。请在「模型源」里给模型标记「视觉理解」，或把支持看图的模型设为默认对话模型。'
          : 'Material review requires a vision chat model. Mark a model as vision-capable in the model source, or set a vision model as the default chat model.')
      }

      // Prepare sequentially: decoding many originals simultaneously can exhaust WebView memory.
      const assets: ZineComposeAsset[] = []
      const unseen: ZineAsset[] = []
      let previewSize = 0
      for (const asset of input.assets) {
        checkAbort()
        const thumbnail = await createZineAssetAiThumbnail(asset, signal)
        checkAbort()
        input.onProgress?.('previews', `${assets.length + 1}/${input.assets.length}`)
        const imageDataUrl = thumbnail?.dataUrl
        if (!imageDataUrl) unseen.push(asset)
        previewSize += imageDataUrl?.length ?? 0
        if (previewSize > MAX_PREVIEW_DATA_LENGTH) {
          throw new Error(zh
            ? '照片预览总量过大，请减少所选照片后重试。'
            : 'The photo previews are too large. Select fewer photos and retry.')
        }
        assets.push({
          id: asset.id,
          fileName: asset.fileName,
          width: Number.isInteger(asset.width) && asset.width > 0 && asset.width <= 100_000 ? asset.width : thumbnail?.width ?? asset.width,
          height: Number.isInteger(asset.height) && asset.height > 0 && asset.height <= 100_000 ? asset.height : thumbnail?.height ?? asset.height,
          imageDataUrl,
        })
      }
      if (unseen.length === assets.length) {
        throw new Error(zh
          ? '无法读取所选照片的预览，尚未进行内容初审。请重新关联或导入照片后重试。'
          : 'None of the photo previews could be read. Relink or import the photos before retrying.')
      }

      input.onProgress?.('model', model.label)
      const text = await streamEditorAiText({
        endpoint,
        model: model.id,
        temperature: 0.6,
        signal,
        onChunk: () => {}, // The structured proposal is rendered only after validation.
        onEvent: event => { if (!signal.aborted) input.onEvent?.(event) },
        messages: buildZineComposeMessages({
          assets,
          brief: input.brief,
          language: input.language,
          history: input.history,
          selectedProposalId: input.selectedProposalId,
        }),
      })
      checkAbort()
      input.onProgress?.('validation')
      let result: ZineComposeResult
      try {
        result = parseZineComposeResult(text, assets.map(asset => asset.id))
      } catch {
        throw new Error(zh
          ? '模型返回的策划方案不完整或素材引用不正确，未改动作品。请重试或更换模型。'
          : 'The model returned incomplete plans or invalid photo references. Nothing was changed. Retry or change models.')
      }
      // Deterministic host-side disclosure, even if the model omits its own caveat.
      const reviewScope = zh
        ? `使用模型 ${model.label.slice(0, 200)}；已提供 ${assets.length - unseen.length}/${assets.length} 张压缩预览，未审阅原图细节。`
        : `Model: ${model.label.slice(0, 200)}. Provided ${assets.length - unseen.length}/${assets.length} compressed previews, not full-resolution detail.`
      return withZineComposeReviewContext(result, assets.map(asset => asset.id), {
        limitation: reviewScope,
        concern: unseen.length ? {
          assetIds: unseen.map(asset => asset.id),
          observation: zh ? '这些素材的预览未能读取，尚未完成视觉审阅。' : 'These previews could not be read and have not been visually reviewed.',
          reason: zh ? '不能仅凭文件名判断它们是否符合主题。' : 'File names alone cannot establish whether these photos fit the theme.',
          question: zh ? '请核对这些素材，或重新关联图片后再进行初审。' : 'Please check these materials, or relink their images and review again.',
        } : undefined,
      })
    })()])
  } finally {
    clearTimeout(timeout)
    input.signal.removeEventListener('abort', cancel)
    if (onAbort) signal.removeEventListener('abort', onAbort)
  }
}
