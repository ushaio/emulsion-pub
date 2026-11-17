/**
 * 画布元素拖动的吸附对齐（纯函数）。
 *
 * 设计约定，改这里之前先读完：
 * - 只做「平移吸附」。缩放要同时改尺寸与锚点，规则比平移复杂得多，先不混进来。
 * - 旋转元素整体跳过（既不当吸附目标，也不当被吸附者）：旋转后的视觉包围盒与 `x / y / width / height`
 *   不是同一回事，拿这组数算出来的「边」和用户看到的边对不上，宁可不对齐也不要给出错的线。
 * - 阈值由调用方按**屏幕像素**给（`SNAP_THRESHOLD_PX / zoom` 换成 world），这样不同缩放下手感一致。
 * - 坐标就是项目坐标（world），和 `camera.ts` 一样不含任何持久化或导出语义。
 * - 无副作用、无 React 依赖，与 `camera.ts` 同一风格，方便日后补单测（当前仓库前端无测试运行器）。
 */

import type { WorldRect } from './camera'

/** 吸附阈值（屏幕 px）：再大就会在密集布局里「粘住」，再小又几乎碰不到。 */
export const SNAP_THRESHOLD_PX = 6

/** 判断两条线是否「同一位置」的容差（world px），只用于收集同一条线上的多个元素。 */
const SAME_LINE_EPSILON = 0.5

export type SnapRect = WorldRect

/**
 * 一条对齐线。`axis: 'x'` 是竖线（世界 x = position，纵向从 start 画到 end），
 * `axis: 'y'` 是横线。`start / end` 覆盖被吸附元素与所有目标元素的并集，
 * 所以线会从一个元素连到另一个元素，而不是只在被拖的元素旁边画一小截。
 */
export interface SnapGuide {
  axis: 'x' | 'y'
  position: number
  start: number
  end: number
}

export interface SnapOutcome {
  x: number
  y: number
  guides: SnapGuide[]
}

export const EMPTY_GUIDES: SnapGuide[] = []

type Axis = 'x' | 'y'

/** 一条轴上的三条参考线：两条边 + 中线。 */
function axisLines(rect: SnapRect, axis: Axis): [number, number, number] {
  return axis === 'x'
    ? [rect.x, rect.x + rect.width / 2, rect.x + rect.width]
    : [rect.y, rect.y + rect.height / 2, rect.y + rect.height]
}

/** 垂直于 `axis` 的那条轴上的跨度（`axis: 'x'` 的竖线量的是 y 方向）。 */
function crossSpan(rect: SnapRect, axis: Axis): { start: number; end: number } {
  return axis === 'x'
    ? { start: rect.y, end: rect.y + rect.height }
    : { start: rect.x, end: rect.x + rect.width }
}

interface AxisHit {
  /** 需要平移的量（world px），直接加到 x / y 上。 */
  delta: number
  position: number
  matches: SnapRect[]
}

/**
 * 在单条轴上找最近的一条可吸附线。位移取绝对值最小者；相等时保留先出现的
 * （边 → 中线 → 另一条边的顺序），结果才是稳定的。
 */
function bestHit(moving: SnapRect, targets: readonly SnapRect[], axis: Axis, threshold: number): AxisHit | null {
  const movingLines = axisLines(moving, axis)
  let bestDelta = 0
  let bestPosition = 0
  let found = false

  for (const target of targets) {
    for (const line of axisLines(target, axis)) {
      for (const movingLine of movingLines) {
        const delta = line - movingLine
        if (Math.abs(delta) > threshold) continue
        if (!found || Math.abs(delta) < Math.abs(bestDelta)) {
          bestDelta = delta
          bestPosition = line
          found = true
        }
      }
    }
  }

  if (!found) return null

  // 同一位置常常不止一个元素（三等分并排、网格），把它们都收进来，线才连得完整。
  const matches = targets.filter((target) => axisLines(target, axis).some((line) => Math.abs(line - bestPosition) <= SAME_LINE_EPSILON))
  return { delta: bestDelta, position: bestPosition, matches }
}

/** 被吸附后的矩形与所有命中的目标在交叉轴上的并集。 */
function guideSpan(rects: readonly SnapRect[], axis: Axis): { start: number; end: number } {
  let start = Number.POSITIVE_INFINITY
  let end = Number.NEGATIVE_INFINITY
  for (const rect of rects) {
    const span = crossSpan(rect, axis)
    start = Math.min(start, span.start)
    end = Math.max(end, span.end)
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return { start: 0, end: 0 }
  return { start, end }
}

/**
 * 把被拖动的矩形吸到目标矩形的边 / 中线上。两条轴各自独立求解，
 * 所以可以同时贴住一条竖线和一条横线（角落对齐）。
 *
 * `targets` 里通常包含其它元素和画板本身；`threshold` 用 world 单位，
 * 传 `SNAP_THRESHOLD_PX / zoom` 即可。
 */
export function snapRect(moving: SnapRect, targets: readonly SnapRect[], threshold: number): SnapOutcome {
  if (!Number.isFinite(threshold) || threshold <= 0 || targets.length === 0) {
    return { x: moving.x, y: moving.y, guides: EMPTY_GUIDES }
  }

  const hitX = bestHit(moving, targets, 'x', threshold)
  const hitY = bestHit(moving, targets, 'y', threshold)
  const snapped: SnapRect = {
    ...moving,
    x: moving.x + (hitX?.delta ?? 0),
    y: moving.y + (hitY?.delta ?? 0),
  }

  const guides: SnapGuide[] = []
  if (hitX) guides.push({ axis: 'x', position: hitX.position, ...guideSpan([snapped, ...hitX.matches], 'x') })
  if (hitY) guides.push({ axis: 'y', position: hitY.position, ...guideSpan([snapped, ...hitY.matches], 'y') })

  return { x: snapped.x, y: snapped.y, guides }
}

/** 吸附目标：除自己以外的元素（跳过旋转的）+ 画板。调用方在拖动开始时取一次即可。 */
export function snapTargetsOf(
  elements: ReadonlyArray<{ id: string; x: number; y: number; width: number; height: number; rotation?: number }>,
  selfId: string,
  artboard: WorldRect,
): SnapRect[] {
  const targets: SnapRect[] = [{ x: artboard.x, y: artboard.y, width: artboard.width, height: artboard.height }]
  for (const element of elements) {
    if (element.id === selfId) continue
    if ((element.rotation ?? 0) !== 0) continue
    targets.push({ x: element.x, y: element.y, width: element.width, height: element.height })
  }
  return targets
}
