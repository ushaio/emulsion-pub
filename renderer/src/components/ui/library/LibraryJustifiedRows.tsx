/**
 * 「完整比例」（fit）视图：按行虚拟化。本地资源库与云端照片库共用。
 *
 * 几何只有两条事实（已用无头浏览器逐行验过，见 .tmp/zoom-perf）：
 *   ① 行高恒等于瓦片尺寸 —— 每张卡都有显式 `height: var(--mo-library-tile)`，
 *      所以第 i 行的纵向位置就是 i × (瓦片 + 行距)；
 *   ② 行内宽度由浏览器按「可用宽 / 基准宽之和」拉伸 —— 只要每行是一个独立的
 *      flex 容器，flex-grow 的分配与原来那个大容器逐行等价，JS 不必也不该插手。
 * 于是需要自己算的只剩「谁和谁在同一行」（见 ./justified-layout）。
 *
 * 为什么必须虚拟化：此前两边都是把全部资产一次渲染，而每张卡的样式都引用
 * `--mo-library-tile`，滑杆每改一次尺寸就要把整份列表重新分行、重新布局。
 * 实测每帧代价（.tmp/zoom-perf/fit-perf.html）：200 张 2.9ms、800 张 13.8ms、
 * 2000 张 43ms、4000 张 155ms；虚拟化后恒为 0.5ms 且与总数无关。
 *
 * 卡片由调用方通过 `renderItem` 提供，因此本地（AssetCard）与云端（PhotoGridCard）
 * 共用这一层窗口逻辑，各自的卡片与交互保持独立。
 */
import { memo, useCallback, useEffect, useMemo, useRef } from 'react'
import type { ReactNode, RefObject } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'

import { LibraryJustifiedFiller } from './LibraryGridCard'
import { layoutLibraryJustifiedRows, LIBRARY_TILE_GAP } from './justified-layout'
import { useLibraryTileSize } from './zoom'
import { useScrollContentMargin } from './virtual-window'

export interface LibraryJustifiedRowsProps<T> {
  items: readonly T[]
  /** 与 items 一一对应的宽高比（必须与卡片自身的样式同源，见各库的 aspect 帮助函数）。 */
  ratios: readonly number[]
  /** 网格内容区可用宽度（已扣掉左右内边距）。 */
  containerWidth: number
  scrollRef: RefObject<HTMLElement | null>
  /** 会影响「容器之上高度」的输入摘要，用于重量偏移。 */
  layoutKey: string
  renderItem: (item: T) => ReactNode
}

function LibraryJustifiedRowsInner<T>({
  items, ratios, containerWidth, scrollRef, layoutKey, renderItem,
}: LibraryJustifiedRowsProps<T>) {
  // 逐帧的连续值只在这里订阅：拖动滑杆时本组件按帧重渲染，但可见行之外的资产根本不在
  // DOM 里，卡片又因 memo 不重算，代价与「可见行数」成正比而非与总数。
  const tile = useLibraryTileSize()
  const rows = useMemo(
    () => layoutLibraryJustifiedRows(ratios, { tile, containerWidth }),
    [ratios, tile, containerWidth],
  )
  const rowPitch = tile + LIBRARY_TILE_GAP
  const rowsRef = useRef<HTMLDivElement>(null)
  // 行容器之上还有计数条/工具栏：量出来交给 scrollMargin，否则可见窗口会整体偏后。
  const scrollMargin = useScrollContentMargin(scrollRef, rowsRef, layoutKey)
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current ?? null,
    scrollMargin,
    estimateSize: useCallback(() => rowPitch, [rowPitch]),
    overscan: 3,
  })
  const virtualRows = virtualizer.getVirtualItems()

  useEffect(() => {
    // 行距变了 ⇒ 让虚拟器丢掉旧的尺寸缓存（与裁切视图同处理）。
    virtualizer.measure()
  }, [rowPitch, virtualizer])

  const lastIndex = rows.length - 1
  return (
    // isolate：理由同 LibraryMasonryColumns —— 卡片内浮层的 z-10/20/30 不能压住粘性计数栏。
    // 用 isolation 而非 position/z-index：它不改变包含块与 offsetParent，虚拟化的测距不受影响。
    <div ref={rowsRef} className="relative isolate" style={{ height: Math.max(0, virtualizer.getTotalSize() - LIBRARY_TILE_GAP) }}>
      {virtualRows.map((row) => {
        const line = rows[row.index]
        if (!line) return null
        return (
          <div
            key={row.key}
            className="absolute inset-x-0 top-0 flex"
            // scrollMargin 已经体现在 row.start 里，这里减掉才是容器内的真实位置。
            style={{ gap: LIBRARY_TILE_GAP, transform: `translateY(${row.start - scrollMargin}px)` }}
          >
            {items.slice(line.start, line.start + line.count).map((item) => renderItem(item))}
            {/* 末行需要一个占位元素吸收剩余空间，否则 flex-grow 会把末行那几张图放大铺满。
                但它与末项之间那个行距不该由图片承担：原实现里这个元素会因为「放不下」而
                自己换到下一行，末行因此能占满整个容器宽；这里用等量负外边距把那个行距抵消掉，
                两种落点（末行放得下 / 放不下）才都与原实现一致（实测相差 4px）。 */}
            {row.index === lastIndex && (
              <LibraryJustifiedFiller style={{ marginLeft: -LIBRARY_TILE_GAP }} />
            )}
          </div>
        )
      })}
    </div>
  )
}

/** 泛型组件套 memo 会丢掉类型参数，转回内层签名即可保住。 */
export const LibraryJustifiedRows = memo(LibraryJustifiedRowsInner) as typeof LibraryJustifiedRowsInner
