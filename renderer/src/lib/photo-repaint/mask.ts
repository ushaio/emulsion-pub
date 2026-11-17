/**
 * 局部重绘蒙版的纯几何/绘制逻辑：不碰 React，也不碰网络，只负责「一份笔迹 → 一张蒙版」。
 *
 * 两条必须同时成立的约束决定了这里的形状：
 *
 * 1. **笔迹存归一化坐标**。同一个蒙版要落在两种尺寸上 —— 编辑器里受窗口限制的显示画布
 *    （缩略图），和真正发给 provider 的蒙版。后者必须与参考图**像素严格同尺寸**：OpenAI
 *    兼容端点在 `/images/edits` 上会直接拒绝尺寸不符的 mask。如果笔迹存的是像素坐标，
 *    显示层缩一次就再也对不回原图了。
 * 2. **透明＝要重绘**。按 `/images/edits` 的约定，mask 里 alpha=0 的像素才是 provider
 *    该重绘的区域。所以导出时先铺满不透明底（＝全部保留），再把用户涂过的地方抠成透明。
 *
 * 显示画布与导出蒙版共用同一份笔迹和同一个绘制函数（只换配色，见 `MaskDrawMode`），
 * 因此「看到的涂抹范围」和「发出去的蒙版」不可能对不上。
 */

export interface MaskPoint {
  x: number
  y: number
}

export interface MaskStroke {
  /** 归一化坐标（0-1），相对参考图的宽高。 */
  points: MaskPoint[]
  /** 笔宽，同样按参考图**宽度**归一化；导出时乘目标宽度还原成像素。 */
  width: number
  /** 橡皮擦：把已经涂上的区域恢复成「保留」。 */
  erase: boolean
}

/** 导出后的蒙版。`width`/`height` 是实际像素尺寸，调用方可用它做一次尺寸断言。 */
export interface RepaintMask {
  dataUrl: string
  width: number
  height: number
}

/**
 * `mask` 是真正导出的配色（白＝保留、抠空＝重绘）；`preview` 是给人看的
 * （高亮色＝会被重绘的地方、透明＝保留）。两者只差配色与橡皮的合成方向。
 */
export type MaskDrawMode = 'mask' | 'preview'

export const MASK_MIN_STROKE_WIDTH = 0.01
export const MASK_MAX_STROKE_WIDTH = 0.25
export const MASK_DEFAULT_STROKE_WIDTH = 0.06
/** 采样抽稀：两点距离小于这个比例就丢掉后面那个，避免一次拖动塞进上千个点。 */
export const MASK_MIN_POINT_DISTANCE = 0.0015

/**
 * 「会被重绘」的高亮色：编辑器里的涂抹预览与记录详情里的「重绘区域」叠层共用它 ——
 * 同一片区域在两处是同一个颜色语言，用户不必重新认一遍。
 */
export const MASK_PREVIEW_COLOR = 'rgba(56, 189, 248, 0.55)'
/** 判断「有没有可重绘区域」时用的探针分辨率（长边像素）。 */
const MASK_PROBE_MAX_EDGE = 256

export function clampMaskStrokeWidth(value: number): number {
  if (!Number.isFinite(value)) return MASK_DEFAULT_STROKE_WIDTH
  return Math.min(MASK_MAX_STROKE_WIDTH, Math.max(MASK_MIN_STROKE_WIDTH, value))
}

/**
 * 抽稀后把点接到笔迹末尾。返回是否真的接上了 —— 调用方据此决定要不要重绘，
 * 免得在原地微抖时白白重画一遍整张画布。
 *
 * 有意直接改 `stroke`（它在 canvas 事件里以 ref 形式存在），避免每次移动都触发一次
 * React 渲染；笔迹只在 pointerup 时才提交进 state。
 */
export function appendMaskPoint(stroke: MaskStroke, x: number, y: number): boolean {
  const last = stroke.points[stroke.points.length - 1]
  if (last && Math.hypot(x - last.x, y - last.y) < MASK_MIN_POINT_DISTANCE) return false
  stroke.points.push({ x, y })
  return true
}

/**
 * 把笔迹按顺序画到画布上。顺序有意义：橡皮只擦掉它**之前**涂上的区域，
 * 所以必须一笔一笔地画，不能按键值分组。
 */
export function drawMaskStrokes(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  strokes: readonly MaskStroke[],
  mode: MaskDrawMode,
): void {
  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  for (const stroke of strokes) {
    if (stroke.points.length === 0) continue
    const lineWidth = Math.max(1, stroke.width * width)
    // 「要重绘」在蒙版里是透明、在预览里是高亮色；橡皮恰好相反，所以两者的合成方向
    // 是互补的：蒙版里画笔抠空、橡皮补回；预览里画笔上色、橡皮抹掉。
    const punchThrough = mode === 'mask' ? !stroke.erase : stroke.erase
    ctx.globalCompositeOperation = punchThrough ? 'destination-out' : 'source-over'
    ctx.strokeStyle = mode === 'mask' ? '#ffffff' : MASK_PREVIEW_COLOR
    ctx.fillStyle = ctx.strokeStyle
    ctx.lineWidth = lineWidth
    if (stroke.points.length === 1) {
      // 单击（没有拖动）也要留下一个圆点，否则用户点一下看不到任何反馈。
      const point = stroke.points[0]
      ctx.beginPath()
      ctx.arc(point.x * width, point.y * height, lineWidth / 2, 0, Math.PI * 2)
      ctx.fill()
      continue
    }
    ctx.beginPath()
    stroke.points.forEach((point, index) => {
      const x = point.x * width
      const y = point.y * height
      if (index === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    })
    ctx.stroke()
  }
  ctx.restore()
}

function createMaskCanvas(width: number, height: number): CanvasRenderingContext2D {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    throw new Error('参考图尺寸无效，无法生成蒙版')
  }
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(width)
  canvas.height = Math.round(height)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('当前环境不支持画布，无法生成蒙版')
  return ctx
}

/**
 * 导出与参考图同尺寸的 PNG 蒙版。`width`/`height` 必须来自参考图**解码后的真实像素**，
 * 不能拿显示画布的尺寸顶替。
 */
export function renderMaskDataUrl(width: number, height: number, strokes: readonly MaskStroke[]): RepaintMask {
  const ctx = createMaskCanvas(width, height)
  // 先铺满不透明＝「整张都保留」，再由笔迹抠出需要重绘的透明区域。
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height)
  drawMaskStrokes(ctx, ctx.canvas.width, ctx.canvas.height, strokes, 'mask')
  return { dataUrl: ctx.canvas.toDataURL('image/png'), width: ctx.canvas.width, height: ctx.canvas.height }
}

/**
 * 蒙版里是否真的有「要重绘」的区域。
 *
 * 不能只看「有没有画笔笔迹」：先涂一片再整片擦掉，笔迹还在但蒙版已是全不透明 —— 这种
 * 蒙版发出去会被 provider 当成「什么都不用改」，白烧一次配额。所以这里按缩放后的小图
 * （长边 ≤ 256px，几万像素）真的扫一遍 alpha，把结果算准。
 */
export function maskHasInpaintArea(width: number, height: number, strokes: readonly MaskStroke[]): boolean {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return false
  const scale = Math.min(1, MASK_PROBE_MAX_EDGE / Math.max(width, height))
  const probeWidth = Math.max(1, Math.round(width * scale))
  const probeHeight = Math.max(1, Math.round(height * scale))
  let ctx: CanvasRenderingContext2D
  try {
    ctx = createMaskCanvas(probeWidth, probeHeight)
  } catch {
    return false
  }
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, probeWidth, probeHeight)
  drawMaskStrokes(ctx, probeWidth, probeHeight, strokes, 'mask')
  const { data } = ctx.getImageData(0, 0, probeWidth, probeHeight)
  for (let index = 3; index < data.length; index += 4) {
    if (data[index] < 200) return true
  }
  return false
}

/**
 * 把已经导出的蒙版反相叠成「这里当初被重绘过」的高亮层：先铺满高亮色，再用蒙版把其中
 * 一部分抠掉 —— 剩下可见的正是蒙版里**透明**的那片，也就是当初真正交给 provider 重绘的像素。
 *
 * 极性必须与蒙版严格互补（白＝保留、透明＝重绘），所以这里是 `destination-out` 而不是
 * `source-over`：画反了会把从没动过的地方标成重绘区域，比不显示这一层更误导。
 *
 * `width`/`height` 用**显示**尺寸即可（只负责把 mask 缩到同一套坐标），`mask` 本身
 * 是当初那份 PNG 蒙版，缩放交给 `drawImage`。
 */
export function drawMaskRepaintHighlight(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  mask: CanvasImageSource,
): void {
  ctx.save()
  ctx.clearRect(0, 0, width, height)
  ctx.globalCompositeOperation = 'source-over'
  ctx.fillStyle = MASK_PREVIEW_COLOR
  ctx.fillRect(0, 0, width, height)
  ctx.globalCompositeOperation = 'destination-out'
  ctx.drawImage(mask, 0, 0, width, height)
  ctx.restore()
}

/** 读 data URL / URL 的真实像素尺寸。局部重绘要靠它保证蒙版与参考图同尺寸。 */
export function loadImageSize(src: string): Promise<{ width: number, height: number }> {
  return new Promise((resolve, reject) => {
    const probe = new Image()
    probe.onload = () => {
      if (probe.naturalWidth < 1 || probe.naturalHeight < 1) {
        reject(new Error('无法读取参考图尺寸'))
        return
      }
      resolve({ width: probe.naturalWidth, height: probe.naturalHeight })
    }
    probe.onerror = () => reject(new Error('无法读取参考图尺寸'))
    probe.src = src
  })
}
