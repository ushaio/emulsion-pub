/**
 * AI 改图（photo-repaint）的纯逻辑层。
 *
 * 这里只放不依赖 React、DOM 与 Wails 绑定的判定与拼装：请求体、SSE 事件流解析、
 * 参考图预处理策略、尺寸推荐、风格后缀。面板与网络调用在 ./client.ts，
 * 单测（tests/photo-repaint.test.mjs）直接 bundle 本文件，因此不要在这里 import
 * `@wailsio/runtime`、Wails 绑定或任何 `.tsx`。
 */

/** editor-ai 会话作用域：与「AI 生图」的 ai-image 分开，改图记录不混进生图历史。 */
export const REPAINT_SCOPE_ID = 'photo-repaint'

/**
 * 与后端 `local_library.maxRepaintPromptLength` 对齐：超出即拒绝，不截断。
 * 面板据此在提交前拦住，避免让用户写完再被后端打回。
 */
export const REPAINT_PROMPT_MAX_LENGTH = 8000

/**
 * 参考图直传上限。后端 `readImageInput` 对 data URL 有 50MB 硬上限，但把一张
 * 几十 MB 的原始 JPEG 原样塞进 multipart 既慢又常被上游拒绝，因此超过该阈值就
 * 先经画布缩放重编码。
 */
export const REPAINT_REFERENCE_MAX_BYTES = 8 * 1024 * 1024

/** 重编码参考图时保留的长边像素。 */
export const REPAINT_REFERENCE_MAX_EDGE = 1536

/**
 * 参考图两边必须落进的像素区间，与百炼万相图像编辑（image2image 异步接口）对
 * base_image_url / mask_image_url 的硬约束一致：任一边 < 512 或 > 4096 都会被
 * 上游以「The height/width of the image should be between 512 and 4096 pixels.」
 * 打回。OpenAI 兼容的 /images/edits 对尺寸宽松，落在区间内对它无害。
 */
export const REPAINT_SOURCE_MIN_EDGE = 512
export const REPAINT_SOURCE_MAX_EDGE = 4096

/** 后端 `isSupportedImageEditMime` 仅接受这三种（jpg 归入 jpeg）。 */
export const REPAINT_ACCEPTED_REFERENCE_MIMES = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'] as const

/** 后端 `normalizeImageSize` 只认这三个值，其余一律回落 1024x1024。 */
export const REPAINT_IMAGE_SIZES = ['1024x1024', '1024x1792', '1792x1024'] as const

export type RepaintImageSize = (typeof REPAINT_IMAGE_SIZES)[number]

export interface RepaintStylePreset {
  id: string
  /** 追加到用户指令后的英文风格描述：图像模型对英文风格词的响应更稳定。 */
  suffix: string
}

export const REPAINT_STYLE_PRESETS: readonly RepaintStylePreset[] = [
  { id: 'natural', suffix: 'Keep it photorealistic and faithful to the original photograph.' },
  { id: 'portrait', suffix: 'Retouch it as a polished studio portrait with soft, even lighting.' },
  { id: 'film', suffix: 'Grade it like 35mm film: fine grain, warm highlights, muted color.' },
  { id: 'anime', suffix: 'Redraw it as a clean Japanese anime illustration.' },
  { id: 'watercolor', suffix: 'Render it as a loose watercolor painting on visible paper texture.' },
  { id: 'cyberpunk', suffix: 'Restage the scene as a neon cyberpunk night scene.' },
]

/** 未选风格（null）或未知 id 时不追加任何后缀。 */
export function repaintStyleSuffix(styleId: string | null | undefined): string {
  if (!styleId) return ''
  return REPAINT_STYLE_PRESETS.find((preset) => preset.id === styleId)?.suffix ?? ''
}

/**
 * 百炼侧能不能用这个模型跑「蒙版局部重绘」。
 *
 * 百炼把生成与编辑分在两个协议上：万相图像编辑系列（`wanx2.1-imageedit` 一类，名称里带
 * `imageedit`，旧版的局部重绘模型带 `painting`）走 image2image 图像编辑的异步接口、吃蒙版；
 * 千问图像（`qwen-image-2.1-pro` 等）把文生图 / 图生图合并在兼容模式的同步接口上，既不吃
 * 蒙版、也不支持异步调用 —— 选错时上游回的是 403「current user api does not support
 * asynchronous calls」，与「密钥没权限」几乎一样，用户看不出是模型选错了。
 *
 * 与后端 `services/editor-ai-image-dashscope.go` 的 `dashScopeSupportsMaskEdit` 是同一条
 * 判据：这里用来**不把它列进选择器**，后端用来在提交前拦住并给出可执行建议。
 */
export function dashScopeSupportsMaskRepaint(model: string): boolean {
  const name = model.trim().toLowerCase()
  if (!name) return false
  return name.includes('imageedit') || name.includes('painting')
}

/**
 * 某个模型源（按协议类型区分）下的模型能否用于带蒙版的局部重绘。
 *
 * 只有百炼需要按模型名筛：它的蒙版重绘是一个独立接口。其余模型源（OpenAI 兼容）走
 * `/images/edits` 的 multipart，能不能吃蒙版由具体模型决定、这里无从判断，因此一律放行，
 * 真不支持时由后端给出可读错误。
 */
export function supportsMaskRepaint(providerType: string, model: string): boolean {
  if (providerType.trim().toLowerCase() === 'dashscope') return dashScopeSupportsMaskRepaint(model)
  return true
}

/**
 * 最终提交给 image model 的 prompt：用户指令原样保留，风格作为独立一段追加，
 * 让风格词与指令互不污染，也便于用户在同一条指令上换风格重试。
 */
export function composeRepaintPrompt(instruction: string, styleId: string | null | undefined): string {
  const base = instruction.trim()
  const suffix = repaintStyleSuffix(styleId)
  if (!suffix) return base
  return base ? `${base}\n\nStyle: ${suffix}` : `Style: ${suffix}`
}

/**
 * 按原图比例推荐输出尺寸。竖构图给竖尺寸而不是方形，避免生成结果把主体裁掉
 * 或两侧补出空白。宽高不可用时保守取方形。
 */
export function recommendRepaintSize(width: number, height: number): RepaintImageSize {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return '1024x1024'
  const ratio = width / height
  if (ratio >= 1.15) return '1792x1024'
  if (ratio <= 1 / 1.15) return '1024x1792'
  return '1024x1024'
}

/** 面板下拉框的值必须始终落在后端认识的三个值里。 */
export function isRepaintImageSize(value: unknown): value is RepaintImageSize {
  return typeof value === 'string' && (REPAINT_IMAGE_SIZES as readonly string[]).includes(value)
}

export type RepaintRequestProblem = 'NO_IMAGE_MODEL' | 'EMPTY_PROMPT' | 'PROMPT_TOO_LONG' | 'PROMPT_TOO_LONG_AFTER_STYLE' | 'NO_REFERENCE'

export interface RepaintRequestInput {
  /** 用户输入的改图指令（未附加风格）。 */
  instruction: string
  styleId: string | null
  /** 形如 `provider:model` 的可用图像模型；空串表示没有可用的图像模型。 */
  imageModel: string
  /** 参考图（源照片）的 data URL；空串表示还没取到。 */
  referenceImageUrl: string
  imageSize: string
}

/**
 * 提交前的可读性检查。返回 null 表示可以发请求。
 *
 * 分开暴露 problem 而不是抛异常，是为了让面板能在「无图像模型」时**根本不发请求**
 * 就直接给出设置引导，而不是等后端返回一个 500。
 */
export function repaintRequestProblem(input: RepaintRequestInput): RepaintRequestProblem | null {
  if (!input.imageModel) return 'NO_IMAGE_MODEL'
  if (!input.instruction.trim() && !repaintStyleSuffix(input.styleId)) return 'EMPTY_PROMPT'
  if (input.instruction.trim().length > REPAINT_PROMPT_MAX_LENGTH) return 'PROMPT_TOO_LONG'
  if (composeRepaintPrompt(input.instruction, input.styleId).length > REPAINT_PROMPT_MAX_LENGTH) return 'PROMPT_TOO_LONG_AFTER_STYLE'
  if (!input.referenceImageUrl) return 'NO_REFERENCE'
  return null
}

export interface RepaintGenerateBody {
  conversationId: string
  generateImage: true
  prompt: string
  userPrompt: string
  imageModel: string
  imageSize: string
  images: string[]
}

/**
 * 拼 `/ai/generate` 请求体。返回 null 表示当前状态不该发请求（与
 * `repaintRequestProblem` 同一判据，供调用方一次性拿结果）。
 */
export function buildRepaintGenerateBody(input: RepaintRequestInput & { conversationId: string }): RepaintGenerateBody | null {
  if (repaintRequestProblem(input)) return null
  const prompt = composeRepaintPrompt(input.instruction, input.styleId)
  return {
    conversationId: input.conversationId,
    generateImage: true,
    prompt,
    userPrompt: prompt,
    imageModel: input.imageModel,
    imageSize: isRepaintImageSize(input.imageSize) ? input.imageSize : '1024x1024',
    images: [input.referenceImageUrl],
  }
}

/** 参考图是否需要先经画布重编码（尺寸/格式不合适时）。 */
export type RepaintReferencePlan = 'passthrough' | 'transcode'

export function repaintReferencePlan(mimeType: string, byteSize: number): RepaintReferencePlan {
  const normalized = (mimeType || '').toLowerCase().split(';')[0].trim()
  if (!(REPAINT_ACCEPTED_REFERENCE_MIMES as readonly string[]).includes(normalized)) return 'transcode'
  if (!Number.isFinite(byteSize) || byteSize <= 0) return 'transcode'
  if (byteSize > REPAINT_REFERENCE_MAX_BYTES) return 'transcode'
  return 'passthrough'
}

/**
 * 把源图两边收进 `[REPAINT_SOURCE_MIN_EDGE, REPAINT_SOURCE_MAX_EDGE]` 的等比缩放系数。
 *
 * 返回 1 表示无需缩放。只缩不放大超限的长边；只有当放大后长边仍不越界时才为短边
 * 不足 512 的图放大 —— 极端长宽比（> 8:1）两边不可兼得，此时保留长边缩放系数，
 * 短边交给上游报错（这种图本来也不该整张送去重绘）。
 */
export function repaintSourceScale(width: number, height: number): number {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return 1
  const maxEdge = Math.max(width, height)
  const minEdge = Math.min(width, height)
  let scale = 1
  if (maxEdge > REPAINT_SOURCE_MAX_EDGE) scale = REPAINT_SOURCE_MAX_EDGE / maxEdge
  if (minEdge * scale < REPAINT_SOURCE_MIN_EDGE) {
    const needed = REPAINT_SOURCE_MIN_EDGE / minEdge
    if (maxEdge * needed <= REPAINT_SOURCE_MAX_EDGE) scale = needed
  }
  return scale
}

export interface RepaintStream {
  /** 尚未以空行结尾的半个 SSE 帧。 */
  buffer: string
  /** `done` 事件里的消息 id；空串表示还没生成完。 */
  messageId: string
  /** 最近一次 `status` 事件的可读进度文案。 */
  status: string
  /** `error` 事件的可读错误；非空表示流以失败结束。 */
  error: string | null
}

export function createRepaintStream(): RepaintStream {
  return { buffer: '', messageId: '', status: '', error: null }
}

/** SSE 的 data 段既可能是 JSON（done），也可能是纯文本（error），统一取值。 */
function readEventData(raw: string): string {
  const text = raw.trim()
  if (!text.startsWith('{')) return text
  try {
    const parsed = JSON.parse(text) as { messageId?: unknown, content?: unknown, error?: unknown, message?: unknown }
    if (typeof parsed.messageId === 'string' && parsed.messageId) return parsed.messageId
    if (typeof parsed.error === 'string' && parsed.error) return parsed.error
    if (typeof parsed.message === 'string' && parsed.message) return parsed.message
    if (typeof parsed.content === 'string' && parsed.content) return parsed.content
    return text
  } catch {
    return text
  }
}

/**
 * 逐块消费 SSE 文本，返回新的状态（纯函数，方便单测覆盖跨块断帧、未知事件、
 * 错误帧与 done 帧）。`/ai/generate` 会发 status / error / done 三种事件，
 * 其余一律忽略。
 */
export function consumeRepaintStream(stream: RepaintStream, chunk: string): RepaintStream {
  const next: RepaintStream = { ...stream, buffer: stream.buffer + chunk }
  const parts = next.buffer.split('\n\n')
  next.buffer = parts.pop() ?? ''
  for (const part of parts) {
    const event = part.match(/^event:\s*(.+)$/m)?.[1]?.trim()
    const data = part.match(/^data:\s*(.*)$/m)?.[1] ?? ''
    if (!event) continue
    const value = readEventData(data)
    if (event === 'done') next.messageId = value
    else if (event === 'error') next.error = value || '生成失败'
    else if (event === 'status') next.status = value
  }
  return next
}
