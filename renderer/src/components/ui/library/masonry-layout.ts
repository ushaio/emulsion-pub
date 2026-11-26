/**
 * 「瀑布流」（masonry）视图的分列与占位高度。
 *
 * 与完整比例视图不同，这个视图的排布**全由 JS 决定**：谁进哪一列、每张卡多高。
 * 浏览器只负责把卡片按 `aspect-ratio` 撑高。因此这里不做「复刻引擎规则」那件事，
 * 只做两件事：贪心分列（沿用既有口径，保证排布不变）+ 逐卡累计纵向偏移。
 *
 * 为什么要算累计偏移：这个视图此前是全量渲染，换一次列数就要把 N 张卡全部重新布局
 * （实测 2000 张 48.7ms、4000 张 98.1ms，一次拖动会跨 7 个列数）。按列虚拟化需要
 * 「占位高度」来替代被隐藏的卡片，而占位高度必须能代表它们的真实累计高度。
 *
 * 关于精度（实测，见 .tmp/zoom-perf/masonry-drift.html）：模型的累计高度与浏览器真实
 * 布局存在**系统性**微差——每张卡约 0.01px，来自「浏览器把列宽与高度吸附到 1/64px」，
 * 且各列宽度本身还会因分配余数相差 1/64。做不到逐位对齐，也不需要：误差随卡片数线性
 * 累积，4000 张时约 16px，也就是**每滚动一张卡才变化 0.016px**；瀑布流没有绝对参照物，
 * 这点偏移既看不见、也不会在滚动时抖动。
 *
 * 取整口径的差异是有意保留的：**分列**用取整估计（`Math.round`，与既有实现一致，
 * 从而每张卡落在哪一列不变），**渲染与占位**用不取整的真实高度（与卡片实际渲染一致）。
 */

import { LIBRARY_TILE_GAP } from './justified-layout'

/** 列间距，取自 `LIBRARY_TILE_GAP`，与裁切网格保持一致。 */
export const LIBRARY_MASONRY_GAP = LIBRARY_TILE_GAP

/** 卡片底边距，与卡片 class `mb-1.5` 的 6px 一致；改任一侧都要同步另一侧。 */
export const LIBRARY_MASONRY_MARGIN = LIBRARY_TILE_GAP

/** 比例非法（0 / 负数 / NaN）时的退化值，避免出现 ±Infinity 的高度。 */
const FALLBACK_RATIO = 1

function normalizeRatio(ratio: number): number {
  return Number.isFinite(ratio) && ratio > 0 ? ratio : FALLBACK_RATIO
}

export interface LibraryMasonryEntry {
  /** 项目在原数组中的下标。 */
  index: number
  /** 该卡在本列内的纵向偏移（px，相对列顶）。 */
  top: number
  /** 该卡的外框高度（含底边距），用于占位与窗口判定。 */
  height: number
}

export interface LibraryMasonryColumn {
  entries: LibraryMasonryEntry[]
  /** 本列总高（含所有卡的底边距），用于算末尾占位。 */
  height: number
}

export interface LibraryMasonryLayoutOptions {
  columnCount: number
  /** 单列内容宽（px）。 */
  columnWidth: number
  gap?: number
  margin?: number
}

/**
 * 单张卡的外框高度：按列宽撑出的高度 + 底边距。
 *
 * **必须与卡片真实渲染出来的高度一致**（卡片是 `w-full` + `aspect-ratio`，所以高度由
 * 列宽推出来），否则占位高度会与被隐藏的卡片不等高。
 */
export function masonryEntryHeight(ratio: number, columnWidth: number, margin = LIBRARY_MASONRY_MARGIN): number {
  return columnWidth / normalizeRatio(ratio) + margin
}

/**
 * 按列切分：逐项放进当前最矮的一列（与既有 `distributeMasonryEntries` 同一口径），
 * 并为每张卡记录列内纵向偏移。
 */
export function layoutLibraryMasonryColumns(
  ratios: ArrayLike<number>,
  options: LibraryMasonryLayoutOptions,
): LibraryMasonryColumn[] {
  const columnCount = Math.max(1, Math.floor(options.columnCount))
  const columnWidth = options.columnWidth
  const margin = options.margin ?? LIBRARY_MASONRY_MARGIN
  const columns: LibraryMasonryColumn[] = Array.from(
    { length: columnCount },
    () => ({ entries: [], height: 0 }),
  )
  if (ratios.length === 0) return columns

  // 分列决策用取整估计（既有口径）：改这里会改变每张卡落在哪一列。
  const decisionHeights = new Array<number>(columnCount).fill(0)

  for (let index = 0; index < ratios.length; index += 1) {
    let target = 0
    for (let column = 1; column < columnCount; column += 1) {
      if (decisionHeights[column] < decisionHeights[target]) target = column
    }
    const ratio = ratios[index]
    const height = masonryEntryHeight(ratio, columnWidth, margin)
    const column = columns[target]
    column.entries.push({ index, top: column.height, height })
    column.height += height
    decisionHeights[target] += Math.round(columnWidth / normalizeRatio(ratio)) + margin
  }

  return columns
}
