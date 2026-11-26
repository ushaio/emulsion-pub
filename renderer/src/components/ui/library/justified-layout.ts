/**
 * 「完整比例」（fit）视图的分行规则。
 *
 * 这个视图用 flex 容器 + `flex-grow: ratio × 100` 把每行撑满两端对齐，卡片的
 * `height: var(--mo-library-tile)`、`width: calc(var(--mo-library-tile) * ratio)`
 * 由 CSS 变量驱动。也就是说 **行的几何完全由浏览器自己算**，这很好；但前提是
 * 每张卡片都在 DOM 里，而卡片数一多，滑杆每改一次尺寸就要把整份列表重新分行、
 * 重新布局（实测 2000 张 ≈ 43ms/帧，4000 张 ≈ 155ms/帧）。
 *
 * 要按行虚拟化，就得知道「谁和谁在同一行」——这个信息浏览器不会告诉你，只能自己算。
 * 本模块只做这一件事：**复现 flex 换行的判据**，把资产切成行。
 *
 * 判据（与浏览器一致）：逐项累加基准宽 `tile × ratio`；把下一项放上去会超出容器宽
 * （本行基准宽之和 + 本行已占间隙 + 间隙 + 下一项基准宽 > 容器宽）就换行。
 * 每行**至少一项**：单项比容器还宽时浏览器也不会再换行，而是让 flex-shrink 把它压窄。
 *
 * 两条已被无头浏览器逐项验证的性质（见 .tmp/zoom-perf/verify-lines.cjs）：
 *   1. 行高恒等于瓦片尺寸（每张卡都有显式 height），所以第 i 行的纵向位置是 i × (tile + gap)；
 *   2. 行内宽度由浏览器按 `可用宽 / 基准宽之和` 拉伸，不需要（也不应该）在 JS 里算。
 * 于是虚拟化只需提供分行，宽度与高度仍全权交给 CSS。
 */

/**
 * 行间隙（px），全站瓦片间距的唯一来源：裁切网格、完整比例分行、瀑布流都用它。
 * 6 → 4：瓦片本身带边框与投影，间距再大整页就散，4px 还是能分清相邻两张。
 */
export const LIBRARY_TILE_GAP = 4

/** 比例非法（0 / 负数 / NaN）时的退化值：按 1:1 参与分行，避免整库被挤成一行。 */
const FALLBACK_RATIO = 1

/**
 * 换行判定的溢出容差（px）。
 *
 * 浏览器把长度吸附到 LayoutUnit（1/64px）之后比较，因此引擎自己的换行容差不是 0，
 * 而且**随配置浮动**（实测在 1~3 个 LayoutUnit ≈ 0.016~0.047px 之间，见
 * .tmp/zoom-perf 的容差扫描），用常数无法精确复刻。这里取 8 个 LayoutUnit。
 *
 * 之所以刻意偏向「放得下」一侧，是因为两个方向的代价不对称：
 *   判宽了 ⇒ 本行最多溢出 0.125px，被 flex-shrink 吸收，肉眼不可见；
 *   判窄了 ⇒ 本行少一项、留下最多一张图宽的空档，flex-grow 会按比例把整行放大成明显错版。
 * 扫描也验证了这一点：容差取到 16/64 以上才会开始出现反向的错（把引擎已拆开的行又合并）。
 */
const LINE_BREAK_TOLERANCE = 8 / 64

export interface LibraryJustifiedRow {
  /** 该行第一项在资产数组中的下标。 */
  start: number
  /** 该行的项数，至少 1。 */
  count: number
}

export interface LibraryJustifiedLayoutOptions {
  /** 当前瓦片尺寸（px），即 100% 基准下的内容高度。 */
  tile: number
  /** 网格内容区可用宽度（px，已扣掉左右内边距）。 */
  containerWidth: number
  gap?: number
}

/**
 * 把比例序列切成行。
 *
 * 纯函数，无 React / DOM 依赖：给定同样的输入永远是同样的分行，
 * 因此可以在 node 里断言，也可以拿去跟浏览器的真实换行逐行对照。
 */
export function layoutLibraryJustifiedRows(
  ratios: ArrayLike<number>,
  options: LibraryJustifiedLayoutOptions,
): LibraryJustifiedRow[] {
  const total = ratios.length
  if (total === 0) return []
  const tile = Math.max(1, options.tile)
  const gap = options.gap ?? LIBRARY_TILE_GAP
  const containerWidth = options.containerWidth

  const rows: LibraryJustifiedRow[] = []
  let start = 0
  let count = 0
  /** 本行所有项的基准宽之和（不含间隙）。 */
  let basisSum = 0

  for (let index = 0; index < total; index += 1) {
    const ratio = ratios[index]
    const basis = tile * (Number.isFinite(ratio) && ratio > 0 ? ratio : FALLBACK_RATIO)
    // 已有项时才可能换行：一行至少留一项（单项比容器还宽时浏览器也不换行，交给 flex-shrink 压窄）。
    if (count > 0 && basisSum + count * gap + basis > containerWidth + LINE_BREAK_TOLERANCE) {
      rows.push({ start, count })
      start = index
      count = 1
      basisSum = basis
      continue
    }
    basisSum += basis
    count += 1
  }
  rows.push({ start, count })
  return rows
}
