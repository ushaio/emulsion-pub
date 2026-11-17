/**
 * AI 改图（photo-repaint）的网络/副作用层：拉取可用图像模型、把源照片读成参考图
 * data URL、走 SSE 调用本地 `/ai/generate` 并取回生成图。
 *
 * 纯判定与拼装都在 ./core.ts；本文件只做 IO，因此不进单测。调用方有两个面板：
 * - `features/library/local/workbench/LocalAssetRepaint.tsx`（本地资源库）
 * - `features/library/cloud/photos/CloudAssetRepaint.tsx`（MO云 云端资源库）
 * 两者走**完全不同的生成链路**：本地库经本地 editor-ai（BYOK provider 由本机配置），
 * MO云 经官网 `/api/ai/image-edits`（provider 由站点管理员配置）。链路由调用方以
 * `RepaintChannel` 显式给出，`loadRepaintImageModels` / `generateRepaintImage` 据此分派，
 * 面板不需要知道区别。
 */
import {
  CreateEditorAiConversation,
  GetAiImageDataURL,
} from '@/../bindings/mo-gallery-desktop/app'
import * as wailsServices from '@/types/service-models'
import { getLocalStoryAiModels } from '@/lib/api/editor-ai-local'
import { ensureAiPort, selectAvailableModel, supportsImageGeneration } from '@/lib/ai-assistant/chat/utils'
import {
  editCloudImage,
  listCloudImageDerivations,
  type CloudImageDerivation,
  type CloudImageItem,
} from '@/lib/official/cloud'
import {
  REPAINT_REFERENCE_MAX_EDGE,
  REPAINT_SCOPE_ID,
  buildRepaintGenerateBody,
  composeRepaintPrompt,
  consumeRepaintStream,
  createRepaintStream,
  repaintReferencePlan,
  repaintRequestProblem,
  repaintSourceScale,
  supportsMaskRepaint,
} from './core'
import type { RepaintImageSize } from './core'

/**
 * 生成链路。**必须由调用方显式给出，不能按当前云服务去猜**：
 * 本地资源库在 MO云 模式下照样打开（那是两条独立的资源库），它永远走本地
 * editor-ai；反过来说，云端资源库在自部署模式下也不该落本地盘。用「当前云服务」
 * 推断会把这两种情况都判错。
 */
export type RepaintChannel = 'local' | 'cloud'

export interface RepaintModelOption {
  /** `provider:model`，与 `StoryAiModelOption.ID` 一致，直接写进请求体。 */
  id: string
  label: string
  provider: string
  model: string
  /**
   * 该模型能否用于**带蒙版的局部重绘**（见 core.ts 的 `supportsMaskRepaint`）。
   *
   * 由调用方按用途决定要不要筛：AI 生图页的「局部重绘」只列 true 的那批，文生图 / 图生图
   * 与资源库改图面板照旧展示全部 —— 百炼的 `qwen-image-2.1-pro` 是一条好用的文生图 / 图生图
   * 模型，只因为不吃蒙版就把它从所有下拉里抹掉是过度收缩。
   */
  supportsMask: boolean
}

export interface RepaintModelSelection {
  options: RepaintModelOption[]
  /** 默认选中项；空串表示没有可用图像模型。 */
  selected: string
}

/**
 * 可用的图像模型列表。`getLocalStoryAiModels` 已把「默认 Agent 配置的图像模型」
 * 与能力过滤做在前面，这里只挑出 `image` 能力项并保持它的默认选择。
 *
 * `cloud` 通道的模型由官网管理员配置、桌面端拿不到清单，因此返回一个占位选项：
 * 面板据此知道「可以生成」而不必显示选择器（`repaintModelsEditable` 同步为 false）。
 */
export async function loadRepaintImageModels(channel: RepaintChannel): Promise<RepaintModelSelection> {
  if (channel === 'cloud') return MO_CLOUD_MODEL_SELECTION
  const response = await getLocalStoryAiModels()
  const imageModels = response.models.filter(supportsImageGeneration)
  const options = imageModels.map((model) => ({
    id: model.id,
    label: model.label,
    provider: model.provider ?? '',
    model: model.model ?? '',
    supportsMask: supportsMaskRepaint(model.providerType ?? '', model.model ?? ''),
  }))
  const preferred = selectAvailableModel(imageModels, response.defaultImageModel)
  return { options, selected: options.some((option) => option.id === preferred) ? preferred : options[0]?.id ?? '' }
}

/** MO云 通道下的模型单选：模型名由官网配置决定，这里只表达「已有一个可用服务」。 */
const MO_CLOUD_MODEL_SELECTION: RepaintModelSelection = {
  // 云端改图由官网代发，那条端点没有蒙版契约（见 AiImagePage 里「局部重绘」在 MO云 下不开放）。
  options: [{ id: 'official', label: 'MO云 AI 服务', provider: 'official', model: '', supportsMask: false }],
  selected: 'official',
}

/** 模型是否可以由用户在面板里切换。`cloud` 通道由管理员配置，不可选。 */
export function repaintModelsEditable(channel: RepaintChannel): boolean {
  return channel === 'local'
}

export interface RepaintReference {
  /** 可直接放进 `images` 的 data URL（base64）。 */
  dataUrl: string
  mimeType: string
  byteSize: number
  /** 是否走了画布重编码（格式不被 /images/edits 接受，或原始体积过大）。 */
  transcoded: boolean
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string'
      ? resolve(reader.result)
      : reject(new Error('参考图读取失败'))
    reader.onerror = () => reject(reader.error || new Error('参考图读取失败'))
    reader.readAsDataURL(blob)
  })
}

function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('参考图解码失败'))
    image.src = url
  })
}

async function decodeImageBlob(blob: Blob): Promise<HTMLImageElement> {
  const objectUrl = URL.createObjectURL(blob)
  try {
    return await loadImageElement(objectUrl)
  } finally {
    // loadImageElement 已把像素解码进内存，URL 失效不影响后续 drawImage。
    URL.revokeObjectURL(objectUrl)
  }
}

function imageDimensions(image: HTMLImageElement): { width: number; height: number } {
  return { width: image.naturalWidth || image.width, height: image.naturalHeight || image.height }
}

/**
 * 画布重编码：按 scale 等比缩放后重编码。
 *
 * 编码格式按源图选择：JPEG / WebP 照片重编码为 JPEG（质量 0.92），避免大尺寸照片
 * 编码成 PNG 后体积膨胀到几十 MB；PNG 与其余格式（HEIC/AVIF/GIF 等，经解码后）保持
 * PNG，不丢透明通道。后端 `readImageInput` 两种 mime 都放行。
 */
function rescaleToDataUrl(image: HTMLImageElement, scale: number, sourceMime: string): string {
  const { width, height } = imageDimensions(image)
  if (!width || !height) throw new Error('参考图尺寸不可用')
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('无法创建画布上下文')
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  const normalized = (sourceMime || '').toLowerCase().split(';')[0].trim()
  const asJpeg = normalized === 'image/jpeg' || normalized === 'image/jpg' || normalized === 'image/webp'
  return asJpeg ? canvas.toDataURL('image/jpeg', 0.92) : canvas.toDataURL('image/png')
}

/**
 * 把库里的源照片读成参考图。
 *
 * 资产 URL 是同源相对路径，`fetch` 直接可用（本地库走 `/__local-library/*`、
 * MO云 走 `/__mo-cloud/*`，都由 Wails 中间件提供且自带鉴权，不在 AI 端口上）。
 *
 * 除体积 / 格式外还要保证两边像素落进 `[512, 4096]`（与百炼万相图像编辑的硬约束
 * 一致，见 core.ts 的 `repaintSourceScale`）：超限就等比缩放，缩放后的尺寸即后续
 * 蒙版画布的基准尺寸，两者天然对齐。
 */
export async function readRepaintReference(asset: { originalUrl: string; mimeType: string; byteSize: number }): Promise<RepaintReference> {
  const response = await fetch(asset.originalUrl)
  if (!response.ok) throw new Error(`读取源图片失败 (${response.status})`)
  const blob = await response.blob()
  const mimeType = (blob.type || asset.mimeType || '').toLowerCase()
  const plan = repaintReferencePlan(mimeType, blob.size)
  const image = await decodeImageBlob(blob)
  const { width, height } = imageDimensions(image)
  if (!width || !height) throw new Error('参考图尺寸不可用')
  let scale = repaintSourceScale(width, height)
  // 体积 / 格式驱动的重编码沿用旧的长边上限，避免几十 MB 的原图原样进请求。
  if (plan === 'transcode') scale = Math.min(scale, REPAINT_REFERENCE_MAX_EDGE / Math.max(width, height))
  if (plan === 'passthrough' && scale === 1) {
    return { dataUrl: await blobToDataUrl(blob), mimeType, byteSize: blob.size, transcoded: false }
  }
  const dataUrl = rescaleToDataUrl(image, scale, mimeType)
  return {
    dataUrl,
    mimeType: dataUrl.startsWith('data:image/jpeg') ? 'image/jpeg' : 'image/png',
    byteSize: Math.round(dataUrl.length * 0.75),
    transcoded: true,
  }
}

export interface RepaintGenerationInput {
  /** 生成链路；由调用方显式给出（见 `RepaintChannel` 的说明）。 */
  channel: RepaintChannel
  reference: RepaintReference
  /** 用户输入的改图指令，不含风格后缀。 */
  instruction: string
  styleId: string | null
  imageSize: RepaintImageSize
  imageModel: string
  /**
   * MO云 通道的源照片 id。官网按 id 自己从对象存储取字节，参考图 data URL 不上传；
   * 本地通道忽略该字段（走 multipart 直传参考图）。
   */
  cloudSourceImageId?: string
  signal?: AbortSignal
  /** SSE 的 `status` 事件（「正在生成图片...」等），用于面板上的进度文案。 */
  onStatus?: (status: string) => void
}

export interface RepaintGeneration {
  /** 本地通道：生成图的 data URL，可直接交给 `RegisterLocalAssetRepaintResult`。
   *  云通道：官网产物的鉴权地址（仅用于展示，入库由官网完成）。 */
  imageUrl: string
  messageId: string
  conversationId: string
  /** 云通道命中时携带：产物已由官网落成云图，面板据此调用 `onCloudDerived`。 */
  cloudImage?: CloudImageItem
}

const PROBLEM_MESSAGES: Record<string, string> = {
  NO_IMAGE_MODEL: '未配置可用的图像模型',
  EMPTY_PROMPT: '请输入改图指令',
  PROMPT_TOO_LONG: '改图指令过长',
  PROMPT_TOO_LONG_AFTER_STYLE: '改图指令加上风格描述后过长',
  NO_REFERENCE: '源图片尚未准备好',
}

/**
 * 生成改图。
 *
 * 失败一律抛错且**不落库**：注册派生资产是调用方在拿到结果之后的第二步，
 * 因此生成失败、被取消、上游报错都不会在库里留下半成品。
 *
 * MO云 分支直接返回官网产物的 `cloudImage`（已在官网侧入库），不经过本地库的
 * `RegisterLocalAssetRepaintResult`。
 */
export async function generateRepaintImage(input: RepaintGenerationInput): Promise<RepaintGeneration> {
  if (input.channel === 'cloud') {
    const sourceImageId = input.cloudSourceImageId ?? ''
    if (!sourceImageId) throw new Error(PROBLEM_MESSAGES.NO_REFERENCE)
    const problem = repaintRequestProblem({
      instruction: input.instruction,
      styleId: input.styleId,
      imageModel: input.imageModel,
      referenceImageUrl: sourceImageId,
      imageSize: input.imageSize,
    })
    if (problem) throw new Error(PROBLEM_MESSAGES[problem] ?? '改图请求不完整')
    const prompt = composeRepaintPrompt(input.instruction, input.styleId)
    const created = await editCloudImage({ sourceImageId, prompt, size: input.imageSize })
    return {
      // 官网产物的地址需要鉴权，交给宿主用云通道渲染（这里的 imageUrl 只作占位）。
      imageUrl: created.image.url,
      messageId: created.image.id,
      conversationId: '',
      cloudImage: created.image,
    }
  }

  const port = await ensureAiPort()
  if (!port) throw new Error('AI 服务未启动')

  const conversation = await CreateEditorAiConversation(wailsServices.EditorAiConversationCreateInput.createFrom({
    scopeId: REPAINT_SCOPE_ID,
    title: deriveRepaintTitle(input.instruction),
  }))
  if (!conversation?.id) throw new Error('无法创建改图会话')

  const body = buildRepaintGenerateBody({
    conversationId: conversation.id,
    instruction: input.instruction,
    styleId: input.styleId,
    imageModel: input.imageModel,
    referenceImageUrl: input.reference.dataUrl,
    imageSize: input.imageSize,
  })
  if (!body) throw new Error(PROBLEM_MESSAGES[repaintRequestProblem({
    instruction: input.instruction,
    styleId: input.styleId,
    imageModel: input.imageModel,
    referenceImageUrl: input.reference.dataUrl,
    imageSize: input.imageSize,
  }) ?? 'NO_IMAGE_MODEL'])

  const response = await fetch(`http://127.0.0.1:${port}/ai/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: input.signal,
  })
  if (!response.ok || !response.body) {
    const detail = await response.text().catch(() => '')
    throw new Error(detail || '生成失败')
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let stream = createRepaintStream()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    stream = consumeRepaintStream(stream, decoder.decode(value, { stream: true }))
    if (stream.status) input.onStatus?.(stream.status)
    if (stream.error) throw new Error(stream.error)
  }
  if (stream.error) throw new Error(stream.error)
  if (!stream.messageId) throw new Error('生成未返回结果')

  const imageUrl = await GetAiImageDataURL(stream.messageId)
  if (!imageUrl) throw new Error('生成结果读取失败')
  return { imageUrl, messageId: stream.messageId, conversationId: conversation.id }
}

/** MO云 改图历史（官网派生关系），字段与官网控制台一致。 */
export type { CloudImageDerivation }
export { listCloudImageDerivations }

/** 会话标题：截断后的指令，空指令回落到风格名，便于在改图历史里辨认。 */
function deriveRepaintTitle(instruction: string): string {
  const text = instruction.replace(/\s+/g, ' ').trim()
  return text.slice(0, 40) || 'AI 改图'
}
