/**
 * 「裁切填充」（crop）视图：按行虚拟化。云端照片库用，几何与本地资源库
 * （`features/library/local/workbench/LocalAssetGrid.tsx` 里那段内联实现）一致。
 *
 * 为什么是「照着写一份」而不是把本地那段抽出来共用：本地网格的手感是已验证的，
 * 这次只对齐云端，不动参照物；真要合并成一份共享实现，应该单独一次改动、单独验证。
 * 两边的差异只有一处：云端滚动容器顶部还压着一条计数栏，所以这里必须把
 * 「容器之上还有多高」量出来当 scrollMargin（见 virtual-window.ts），否则可见窗口
 * 会整体偏前，底部那截没挂载的行就会露白。本地那段目前没做这件事 —— 那边的计数条
 * 与网格同在一个滚动流里，偏差只表现为多渲染几行，不影响观感。
 *
 * 与 LibraryJustifiedRows 同构，区别只在几何：这里是等宽网格，每行列数固定、
 * 行高恒等于「列宽取整 + 行距」，所以第 i 行的位置就是 i × rowHeight，不需要
 * 像完整比例视图那样先算分行。
 *
 * 为什么云端必须走这一层：本地一次拿到整份清单，未虚拟化顶多是首屏多挂几十个节点；
 * 云端照片库是**滚动翻页**的，每翻一页就往同一个 DOM 里再挂几十张卡——几千张原图
 * 同时解码，滚动就再也跟不上了。
 */
import { memo, useCallback, useEffect, useRef } from 'react'
import type { ReactNode, RefObject } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'

import { useScrollContentMargin } from './virtual-window'
import { LIBRARY_TILE_GAP } from './justified-layout'

/** 列/行间距：与本地网格、瀑布流、完整比例视图同一个来源（`LIBRARY_TILE_GAP`）。 */
const GRID_GAP = LIBRARY_TILE_GAP

export interface LibraryGridRowsProps<T> {
  items: readonly T[]
  /** 每行列数；小于 1 时按 1 处理。 */
  columns: number
  /** 行高，含行距（= 列宽取整 + 8）。 */
  rowHeight: number
  scrollRef: RefObject<HTMLElement | null>
  /** 会影响「容器之上高度」的输入摘要，用于重量偏移。 */
  layoutKey: string
  /**
   * 视口上下各多渲染的行数。默认 5：快速甩动时新行必须已经挂在 DOM 里，
   * Chromium 才有机会在它进入视口前栅格化完（3 行只够温和滚动）。
   */
  overscan?: number
  renderItem: (item: T) => ReactNode
}

function LibraryGridRowsInner<T>({
  items,
  columns,
  rowHeight,
  scrollRef,
  layoutKey,
  overscan = 5,
  renderItem,
}: LibraryGridRowsProps<T>) {
  const cols = Math.max(1, Math.floor(columns))
  const rowCount = Math.ceil(items.length / cols)
  const rowsRef = useRef<HTMLDivElement>(null)
  // 行容器之上还有计数条/工具栏：量出来交给 scrollMargin，否则可见窗口会整体偏后。
  const scrollMargin = useScrollContentMargin(scrollRef, rowsRef, layoutKey)
  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current ?? null,
    scrollMargin,
    estimateSize: useCallback(() => rowHeight, [rowHeight]),
    overscan,
  })
  const virtualRows = virtualizer.getVirtualItems()

  useEffect(() => {
    // 行高或列数变了 ⇒ 让虚拟器丢掉旧的尺寸缓存。
    virtualizer.measure()
  }, [rowHeight, cols, virtualizer])

  return (
    // isolate：卡片内浮层的 z-10/20/30 不能压住粘性计数栏；用 isolation 而不是
    // position/z-index，因为它不改变包含块与 offsetParent，虚拟化测距不受影响。
    <div ref={rowsRef} className="relative isolate" style={{ height: virtualizer.getTotalSize() }}>
      {virtualRows.map((row) => {
        const start = row.index * cols
        return (
          <div
            key={row.key}
            className="absolute inset-x-0 top-0 grid"
            // scrollMargin 已经体现在 row.start 里，这里减掉才是容器内的真实位置。
            // 不挂 virtualizer.measureElement：行高是固定值，每行还显式写了 height，
            // 量出来的永远是这个数；挂上去反而每次行挂载/卸载都要读一次
            // getBoundingClientRect（同步重排），快速滚动时每帧十几次，主线程被占满。
            style={{
              gap: GRID_GAP,
              paddingBottom: GRID_GAP,
              gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
              height: rowHeight,
              transform: `translateY(${row.start - scrollMargin}px)`,
              contain: 'layout style',
            }}
          >
            {items.slice(start, start + cols).map((item) => renderItem(item))}
          </div>
        )
      })}
    </div>
  )
}

/** 泛型组件套 memo 会丢掉类型参数，转回内层签名即可保住。 */
export const LibraryGridRows = memo(LibraryGridRowsInner) as typeof LibraryGridRowsInner
