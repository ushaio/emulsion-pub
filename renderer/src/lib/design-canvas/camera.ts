/**
 * 画布相机（viewport ↔ world）纯函数。
 *
 * 设计约定，改这里之前先读完：
 * - world 坐标就是项目坐标，与 CanvasProject 里的元素 `x / y` 完全同一套，导出也直接用它。
 *   所以相机只负责「怎么显示」，不允许参与任何持久化或导出计算。
 * - 世界层用单层 `translate(x, y) scale(zoom)` + `transformOrigin: '0 0'` 渲染，
 *   因此 `screen = camera + world * zoom`。不要引入多层嵌套 transform，
 *   否则 react-moveable 的 `zoom` 属性对不上（后续接 Moveable 时依赖这条）。
 * - 函数全部无副作用、无 React 依赖，方便日后直接补单测（当前仓库前端无测试运行器）。
 */

export interface Camera {
  /** 世界原点在视口内的 x（屏幕 px）。 */
  x: number
  /** 世界原点在视口内的 y（屏幕 px）。 */
  y: number
  /** 缩放倍率，1 = 100%。 */
  zoom: number
}

export interface ViewportSize {
  width: number
  height: number
}

export interface WorldRect {
  x: number
  y: number
  width: number
  height: number
}

export interface WorldPoint {
  x: number
  y: number
}

export interface ScreenPoint {
  x: number
  y: number
}

export interface GridStyle {
  backgroundSize: string
  backgroundPosition: string
}

/** 缩放下限：再小画板就只剩几个像素，工具栏步进也会失灵。 */
export const MIN_ZOOM = 0.1
/** 缩放上限：图片是位图，放到 4 倍以上只是糊，没有编辑价值。 */
export const MAX_ZOOM = 4

export const DEFAULT_CAMERA: Camera = { x: 0, y: 0, zoom: 1 }

/** 网格基准步长（world px），与 `.zine-desk` 的 22px 保持一致。 */
const GRID_BASE_SIZE = 22
/** 网格在屏幕上的可接受密度区间，超出就按 2 的幂换步长。 */
const GRID_MIN_PX = 12
const GRID_MAX_PX = 44

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return DEFAULT_CAMERA.zoom
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom))
}

export function screenToWorld(camera: Camera, screenX: number, screenY: number): WorldPoint {
  return {
    x: (screenX - camera.x) / camera.zoom,
    y: (screenY - camera.y) / camera.zoom,
  }
}

export function worldToScreen(camera: Camera, worldX: number, worldY: number): ScreenPoint {
  return {
    x: worldX * camera.zoom + camera.x,
    y: worldY * camera.zoom + camera.y,
  }
}

export function panBy(camera: Camera, deltaX: number, deltaY: number): Camera {
  return { x: camera.x + deltaX, y: camera.y + deltaY, zoom: camera.zoom }
}

/**
 * 缩放到指定倍率，并让锚点（视口坐标）下的 world 点保持不动。
 * 这是滚轮缩放不「漂」的唯一实现，别在调用方另写一份公式。
 */
export function zoomAt(camera: Camera, nextZoom: number, anchorX: number, anchorY: number): Camera {
  const zoom = clampZoom(nextZoom)
  if (zoom === camera.zoom) return camera
  const anchor = screenToWorld(camera, anchorX, anchorY)
  return {
    zoom,
    x: anchorX - anchor.x * zoom,
    y: anchorY - anchor.y * zoom,
  }
}

export function zoomBy(camera: Camera, factor: number, anchorX: number, anchorY: number): Camera {
  if (!Number.isFinite(factor) || factor <= 0) return camera
  return zoomAt(camera, camera.zoom * factor, anchorX, anchorY)
}

/**
 * 把一段 world 矩形装进视口：居中 + 留白 + 不放大超过 maxZoom。
 * 适配画板用 maxZoom=1（避免小画板被放到 2 倍），适配内容允许放大。
 */
export function fitBounds(
  bounds: WorldRect,
  viewport: ViewportSize,
  padding = 64,
  maxZoom = MAX_ZOOM,
): Camera {
  const width = Math.max(1, bounds.width)
  const height = Math.max(1, bounds.height)
  const availableWidth = Math.max(1, viewport.width - padding * 2)
  const availableHeight = Math.max(1, viewport.height - padding * 2)
  const zoom = clampZoom(Math.min(availableWidth / width, availableHeight / height, maxZoom))
  return {
    zoom,
    x: (viewport.width - width * zoom) / 2 - bounds.x * zoom,
    y: (viewport.height - height * zoom) / 2 - bounds.y * zoom,
  }
}

/**
 * 所有元素的 world 包围盒。旋转元素按外接矩形算，宁可多留白也不要裁掉角。
 * 空画布返回 null，由调用方回退到画板边界。
 */
export function boundsOfElements(
  elements: ReadonlyArray<{ x: number; y: number; width: number; height: number; rotation?: number }>,
): WorldRect | null {
  if (elements.length === 0) return null
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const element of elements) {
    const radians = ((element.rotation ?? 0) * Math.PI) / 180
    const cos = Math.abs(Math.cos(radians))
    const sin = Math.abs(Math.sin(radians))
    const halfWidth = (element.width * cos + element.height * sin) / 2
    const halfHeight = (element.width * sin + element.height * cos) / 2
    const centerX = element.x + element.width / 2
    const centerY = element.y + element.height / 2
    minX = Math.min(minX, centerX - halfWidth)
    minY = Math.min(minY, centerY - halfHeight)
    maxX = Math.max(maxX, centerX + halfWidth)
    maxY = Math.max(maxY, centerY + halfHeight)
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) }
}

/**
 * 随相机移动、并限制屏幕密度的点阵网格样式。
 * 只返回 background-size / background-position，颜色与渐变形状仍由 `.zine-desk` 负责；
 * 偏移取模保证网格始终与世界原点对齐（平移时点阵跟着画板走，而不是固定在屏幕上）。
 */
export function gridStyle(camera: Camera, baseSize = GRID_BASE_SIZE): GridStyle {
  const safeBase = Number.isFinite(baseSize) && baseSize > 0 ? baseSize : GRID_BASE_SIZE
  let size = safeBase * camera.zoom
  if (!Number.isFinite(size) || size <= 0) size = safeBase
  while (size < GRID_MIN_PX) size *= 2
  while (size > GRID_MAX_PX) size /= 2
  const offsetX = ((camera.x % size) + size) % size
  const offsetY = ((camera.y % size) + size) % size
  return {
    backgroundSize: `${size}px ${size}px`,
    backgroundPosition: `${offsetX}px ${offsetY}px`,
  }
}

/** 视口中心对应的 world 点：新建元素落在用户正在看的位置，而不是固定画板左上角。 */
export function viewportCenterInWorld(camera: Camera, viewport: ViewportSize): WorldPoint {
  return screenToWorld(camera, viewport.width / 2, viewport.height / 2)
}
