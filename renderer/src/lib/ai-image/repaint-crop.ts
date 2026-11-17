/**
 * 「裁片 + 位置提示词 + 贴回」的局部重绘实现。
 *
 * 动机：蒙版局部重绘原本依赖 provider 的 mask 协议（OpenAI `/images/edits` 的 mask 字段、
 * 百炼万相的 `description_edit_with_mask`），模型不支持时这条路就死了。改用客户端合成后，
 * **任何图生图模型**都能做局部重绘：
 *
 * 1. 从蒙版笔迹求出重绘区域的包围盒，外扩一圈上下文，从目标图裁出「裁片」
 *    （缩放进 512–4096 的通用尺寸区间，见 photo-repaint/core 的 `repaintSourceScale`）；
 * 2. 裁片 + 用户提示词 + 一句自动生成的位置提示（九宫格方位）交给模型做普通图生图；
 * 3. 结果按原坐标贴回目标图，**只在蒙版区域内**（边缘羽化）合成 —— 蒙版外像素级不动。
 *
 * 全部纯浏览器 canvas，不碰 Go 协议层；`run.ts` 在 mode === 'repaint' 且拿到本地
 * data URL 时走这里，拿不到（MO云 云图只有 id）时回落旧的「蒙版直发 provider」链路。
 * 蒙版语义与 photo-repaint/mask.ts 一致：**透明（alpha 低）＝要重绘**。
 */

import { recommendRepaintSize, repaintSourceScale } from '@/lib/photo-repaint/core'

/** 蒙版包围盒的探针分辨率（长边像素）：量包围盒不必按原分辨率扫 alpha。 */
const MASK_BBOX_PROBE_MAX_EDGE = 512
/** 与 mask.ts 的 `maskHasInpaintArea` 同一条判定：alpha 低于它算「要重绘」。 */
const MASK_REPAINT_ALPHA_MAX = 200
/** 包围盒外扩比例（相对包围盒较长边）：给模型留上下文，但别大到淹没主体。 */
const CROP_PAD_RATIO = 0.25
const CROP_PAD_MIN_PX = 24
/** 裁片长边超过它且不破坏 512 下限时再压一档，控制请求体积。 */
const CROP_MAX_LONG_EDGE = 2048
/** 包围盒占满整张图的比例阈值：这时不裁剪、也不生成位置提示。 */
const WHOLE_IMAGE_AREA_RATIO = 0.85
/**
 * 变更门控的软坡阈值（与原图逐像素比的最大通道色差，0–255）：
 * 生图模型重合成整张裁片时，「没改动」的背景也会带 ±10 上下的噪声，低于下限视作未改动；
 * 高于上限视作真改动，中间线性过渡。偏大时宁可少贴（保留原图），不会出现糊斑。
 */
const DIFF_GATE_LOW = 10
const DIFF_GATE_HIGH = 40

/**
 * 裁片链路始终追加的主体约束：画笔涂抹难免越过主体轮廓一圈，靠这句把模型的编辑
 * 压回区域内的主体上 —— 配合合成侧的变更门控（没改的像素贴回原图），超出部分不会
 * 在成图里留下与原图的差异。
 */
export const REPAINT_SUBJECT_PROMPT =
  'Restrict your changes to the main subject inside this region; the background and every pixel outside the subject must stay exactly the same as in the input image.'

/** 目标图坐标系里的矩形（像素）。 */
export interface RepaintRect {
  x: number
  y: number
  width: number
  height: number
}

/** 把 alpha 图里的「要重绘」区域扫成包围盒；找不到时返回 null。 */
export function scanRepaintBBox(alphaAt: (x: number, y: number) => number, width: number, height: number): RepaintRect | null {
  let minX = width
  let minY = height
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (alphaAt(x, y) < MASK_REPAINT_ALPHA_MAX) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  if (maxX < 0) return null
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 }
}

/** 包围盒按比例外扩并夹回图像边界。 */
export function expandRepaintRect(rect: RepaintRect, width: number, height: number, padRatio = CROP_PAD_RATIO): RepaintRect {
  const pad = Math.max(CROP_PAD_MIN_PX, Math.round(padRatio * Math.max(rect.width, rect.height)))
  const x = Math.max(0, rect.x - pad)
  const y = Math.max(0, rect.y - pad)
  return {
    x,
    y,
    width: Math.min(width, rect.x + rect.width + pad) - x,
    height: Math.min(height, rect.y + rect.height + pad) - y,
  }
}

/**
 * 把重绘区域在整张图里的方位翻成一句英文提示（九宫格）。
 * 包围盒大到接近整图（或就是整图）时返回空串 —— 那时没有「其余部分」可言。
 */
export function describeRepaintRegion(rect: RepaintRect, width: number, height: number): string {  if (width <= 0 || height <= 0 || rect.width <= 0 || rect.height <= 0) return ''
  if ((rect.width * rect.height) / (width * height) > WHOLE_IMAGE_AREA_RATIO) return ''
  const centerX = rect.x + rect.width / 2
  const centerY = rect.y + rect.height / 2
  const col = centerX < width / 3 ? 0 : centerX < (2 * width) / 3 ? 1 : 2
  const row = centerY < height / 3 ? 0 : centerY < (2 * height) / 3 ? 1 : 2
  const phrase = row === 1 && col === 1 ? 'center' : `${['upper', 'middle', 'lower'][row]}-${['left', 'center', 'right'][col]}`
  return `Apply the requested edit only to the ${phrase} area of the image; keep the rest of the image exactly as it is.`
}

/** 「把 source 等比放大到恰好盖住 dest」的取材矩形（cover）：贴回时宁可裁掉一点，不拉伸变形。 */
export function coverDrawRect(sourceWidth: number, sourceHeight: number, destWidth: number, destHeight: number): RepaintRect {
  const scale = Math.max(destWidth / sourceWidth, destHeight / sourceHeight)
  const width = destWidth / scale
  const height = destHeight / scale
  return {
    x: (sourceWidth - width) / 2,
    y: (sourceHeight - height) / 2,
    width,
    height,
  }
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('图片解码失败'))
    image.src = src
  })
}

function createCanvas(width: number, height: number): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('当前环境不支持画布，无法进行局部重绘合成')
  return ctx
}

/** 裁片重编码格式随目标图：PNG 保持透明通道，其余（JPEG/WebP 源）编 JPEG 控制体积。 */
function cropMime(targetDataUrl: string): 'image/png' | 'image/jpeg' {
  return targetDataUrl.toLowerCase().startsWith('data:image/png') ? 'image/png' : 'image/jpeg'
}

export interface RepaintCropPlan {
  /** 裁片在目标图坐标系里的矩形（贴回时用同一份）。 */
  rect: RepaintRect
  /** 交给模型的目标图：目标图的裁片（已缩放进通用尺寸区间）。 */
  cropDataUrl: string
  /** 按裁片比例挑的输出尺寸（与整图的 imageSize 无关，减少贴回时的取材裁切）。 */
  imageSize: ReturnType<typeof recommendRepaintSize>
  /** 自动位置提示；空串表示不需要（重绘区域接近整图）。 */
  regionHint: string
}

/**
 * 量出重绘区域、裁出裁片、生成位置提示。
 *
 * 蒙版必须与目标图像素同尺寸（生图页本来就有这条断言，这里再拦一次给出可读错误）。
 * 包围盒在 ≤512px 的探针上扫 alpha（4096² 原图按原分辨率扫要 64MB ImageData），
 * 坐标按比例还原并外扩 1 个探针像素，避免缩放误差吃掉边缘。
 */
export async function buildRepaintCropPlan(targetDataUrl: string, maskDataUrl: string): Promise<RepaintCropPlan> {
  const [target, mask] = await Promise.all([loadImageElement(targetDataUrl), loadImageElement(maskDataUrl)])
  const targetWidth = target.naturalWidth
  const targetHeight = target.naturalHeight
  if (targetWidth < 1 || targetHeight < 1) throw new Error('目标图尺寸不可用')
  if (mask.naturalWidth !== targetWidth || mask.naturalHeight !== targetHeight) {
    throw new Error('蒙版尺寸与目标图不一致，请重新涂抹蒙版')
  }

  const probeScale = Math.min(1, MASK_BBOX_PROBE_MAX_EDGE / Math.max(targetWidth, targetHeight))
  const probeWidth = Math.max(1, Math.round(targetWidth * probeScale))
  const probeHeight = Math.max(1, Math.round(targetHeight * probeScale))
  const probeCtx = createCanvas(probeWidth, probeHeight)
  probeCtx.drawImage(mask, 0, 0, probeWidth, probeHeight)
  const { data } = probeCtx.getImageData(0, 0, probeWidth, probeHeight)
  const bbox = scanRepaintBBox(
    (x, y) => data[(y * probeWidth + x) * 4 + 3],
    probeWidth,
    probeHeight,
  )
  if (!bbox) throw new Error('蒙版里没有要重绘的区域，请先涂抹')
  const bboxOnTarget: RepaintRect = {
    x: Math.floor(bbox.x / probeScale),
    y: Math.floor(bbox.y / probeScale),
    width: Math.ceil(bbox.width / probeScale),
    height: Math.ceil(bbox.height / probeScale),
  }

  let rect = expandRepaintRect(bboxOnTarget, targetWidth, targetHeight)
  const isWholeImage = (rect.width * rect.height) / (targetWidth * targetHeight) > WHOLE_IMAGE_AREA_RATIO
  if (isWholeImage) rect = { x: 0, y: 0, width: targetWidth, height: targetHeight }

  // 裁片也要落进 512–4096 的通用区间；长边还能压到 2048 且不破坏 512 下限时再压一档。
  let scale = repaintSourceScale(rect.width, rect.height)
  const minEdge = Math.min(rect.width, rect.height)
  const capped = Math.min(scale, CROP_MAX_LONG_EDGE / Math.max(rect.width, rect.height))
  if (minEdge * capped >= 512) scale = capped
  const cropWidth = Math.max(1, Math.round(rect.width * scale))
  const cropHeight = Math.max(1, Math.round(rect.height * scale))
  const cropCtx = createCanvas(cropWidth, cropHeight)
  cropCtx.drawImage(target, rect.x, rect.y, rect.width, rect.height, 0, 0, cropWidth, cropHeight)
  const mime = cropMime(targetDataUrl)
  const cropDataUrl = mime === 'image/jpeg' ? cropCtx.canvas.toDataURL('image/jpeg', 0.92) : cropCtx.canvas.toDataURL('image/png')

  return {
    rect,
    cropDataUrl,
    imageSize: recommendRepaintSize(cropWidth, cropHeight),
    regionHint: isWholeImage ? '' : describeRepaintRegion(bboxOnTarget, targetWidth, targetHeight),
  }
}

/**
 * 把生成结果贴回目标图：结果按 cover 取材（不拉伸），最终贴回区域 = 蒙版（羽化）∩
 * 变更门控 —— 蒙版限制不越出涂抹范围，变更门控把模型「没真正改动」的像素（含涂抹
 * 超出主体的部分）直接换回原图，保证成图与原图的差异只来自真实的编辑。
 * 返回合成后的完整图 data URL（记录与详情里展示的就是它）。
 */
export async function compositeRepaintResult(
  targetDataUrl: string,
  resultUrl: string,
  maskDataUrl: string,
  rect: RepaintRect,
): Promise<string> {
  const [target, mask, result] = await Promise.all([
    loadImageElement(targetDataUrl),
    loadImageElement(maskDataUrl),
    loadImageElement(resultUrl),
  ])
  const targetWidth = target.naturalWidth
  const targetHeight = target.naturalHeight
  if (targetWidth < 1 || targetHeight < 1) throw new Error('目标图尺寸不可用')

  // 结果层：结果图 cover 取材画进裁片矩形，多余部分被裁掉而不是拉伸。
  const layerCtx = createCanvas(rect.width, rect.height)
  const source = coverDrawRect(result.naturalWidth, result.naturalHeight, rect.width, rect.height)
  layerCtx.drawImage(result, source.x, source.y, source.width, source.height, 0, 0, rect.width, rect.height)

  // 变更门控：生图模型会重排整张裁片的像素（没动过的地方也有重合成噪声），涂抹超出主体的
  // 那部分模型多半根本没改 —— 逐像素比对结果与原图，颜色几乎没变的像素视为「未改动」，
  // 贴回时直接用原图，把「涂抹超出主体」的代价钳到零。软坡（低于下限全保留、高于上限全放行、
  // 中间线性过渡）让边界自然羽化，也容忍模型对背景的无害微扰。
  const baseCtx = createCanvas(rect.width, rect.height)
  baseCtx.drawImage(target, rect.x, rect.y, rect.width, rect.height, 0, 0, rect.width, rect.height)
  const base = baseCtx.getImageData(0, 0, rect.width, rect.height).data
  const generated = layerCtx.getImageData(0, 0, rect.width, rect.height)
  const pixels = rect.width * rect.height
  const gate = new Float32Array(pixels)
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    const offset = pixel * 4
    const distance = Math.max(
      Math.abs(generated.data[offset] - base[offset]),
      Math.abs(generated.data[offset + 1] - base[offset + 1]),
      Math.abs(generated.data[offset + 2] - base[offset + 2]),
    )
    gate[pixel] = Math.min(1, Math.max(0, (distance - DIFF_GATE_LOW) / (DIFF_GATE_HIGH - DIFF_GATE_LOW)))
  }
  const gateCtx = createCanvas(rect.width, rect.height)
  const gateImage = gateCtx.createImageData(rect.width, rect.height)
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    gateImage.data[pixel * 4 + 3] = Math.round(gate[pixel] * 255)
  }
  gateCtx.putImageData(gateImage, 0, 0)

  // 裁片矩形内的蒙版反相成「要贴上的区域」（蒙版透明＝重绘 → 反相后不透明），再羽化边缘。
  const clipCtx = createCanvas(rect.width, rect.height)
  clipCtx.drawImage(mask, rect.x, rect.y, rect.width, rect.height, 0, 0, rect.width, rect.height)
  const clipImage = clipCtx.getImageData(0, 0, rect.width, rect.height)
  for (let index = 3; index < clipImage.data.length; index += 4) {
    clipImage.data[index] = 255 - clipImage.data[index]
  }
  clipCtx.putImageData(clipImage, 0, 0)
  const featherCtx = createCanvas(rect.width, rect.height)
  featherCtx.filter = `blur(${Math.max(2, Math.round(Math.min(rect.width, rect.height) * 0.02))}px)`
  featherCtx.drawImage(clipCtx.canvas, 0, 0)

  // 最终贴回区域 = 蒙版（羽化） ∩ 变更门控：既不越出涂抹范围，也不把模型没改的像素搬进来。
  gateCtx.globalCompositeOperation = 'destination-in'
  gateCtx.drawImage(featherCtx.canvas, 0, 0)

  layerCtx.globalCompositeOperation = 'destination-in'
  layerCtx.drawImage(gateCtx.canvas, 0, 0)

  const outCtx = createCanvas(targetWidth, targetHeight)
  outCtx.drawImage(target, 0, 0)
  outCtx.drawImage(layerCtx.canvas, rect.x, rect.y)
  return cropMime(targetDataUrl) === 'image/jpeg' ? outCtx.canvas.toDataURL('image/jpeg', 0.95) : outCtx.canvas.toDataURL('image/png')
}
