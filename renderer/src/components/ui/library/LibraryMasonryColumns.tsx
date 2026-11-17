/**
 * 「瀑布流」（masonry）视图：按列虚拟化。本地资源库与云端照片库共用。
 *
 * 这个视图的排布全由 JS 决定（谁进哪一列、每张卡多高），浏览器只负责把卡片按
 * `aspect-ratio` 撑高。此前两边都是全量渲染，换一次列数就要把 N 张卡全部重新布局：
 * 实测 2000 张 48.7ms、4000 张 98.1ms（.tmp/zoom-perf/masonry-perf.html），而一次拖动
 * 会跨 7 个列数 —— 这就是瀑布流「拖动一顿一顿」的来源。它与完整比例视图不同：卡片不引用
 * `--mo-library-tile`，所以**同列数区间内本来就没有逐帧代价**，只有跨列那一下很贵。
 *
 * 做法：每列只渲染可见带内的卡片，上下用等高占位元素补足高度。占位高度取自
 * ./masonry-layout 的累加值；它与真实渲染有系统性微差（每张卡约 0.01px，深层滚动实测
 * 累计 ≤1.8px），故窗口上下各多留一截（由调用方通过 overscanPx 给出）。
 *
 * 卡片由调用方通过 `renderItem` 提供，因此本地与云端共用这一层窗口逻辑。
 */
import { memo, useEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'

import { LIBRARY_MASONRY_GAP } from './masonry-layout'
import type { LibraryMasonryColumn } from './masonry-layout'
import { firstEntryBelow, firstEntryFrom, useScrollContentMargin } from './virtual-window'

export interface LibraryMasonryColumnsProps<T> {
  items: readonly T[]
  /** 分列结果（见 ./masonry-layout），元素下标与 items 对应。 */
  columns: readonly LibraryMasonryColumn[]
  scrollRef: RefObject<HTMLElement | null>
  /** 滚动视口高度。 */
  viewportHeight: number
  /** 会影响「容器之上高度」的输入摘要，用于重量偏移。 */
  layoutKey: string
  /** 窗口上下各多渲染的像素，用来兜住占位模型的微差。 */
  overscanPx?: number
  renderItem: (item: T) => ReactNode
}

function LibraryMasonryColumnsInner<T>({
  items, columns, scrollRef, viewportHeight, layoutKey, overscanPx = 400, renderItem,
}: LibraryMasonryColumnsProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null)
  const margin = useScrollContentMargin(scrollRef, containerRef, layoutKey)
  const [scrollTop, setScrollTop] = useState(0)

  // 订阅滚动：按帧合并，一帧最多一次 setState（滚动中每帧只重算窗口，不重渲染卡片）。
  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) return
    let frame = 0
    const apply = () => {
      frame = 0
      setScrollTop(scroller.scrollTop)
    }
    const onScroll = () => {
      if (frame === 0) frame = window.requestAnimationFrame(apply)
    }
    setScrollTop(scroller.scrollTop)
    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      scroller.removeEventListener('scroll', onScroll)
      if (frame !== 0) window.cancelAnimationFrame(frame)
    }
  }, [scrollRef])

  const bandTop = scrollTop - margin - overscanPx
  const bandBottom = scrollTop - margin + viewportHeight + overscanPx

  return (
    // isolate：网格自成层叠上下文。卡片内部的角标 / 复选框用 z-10 / z-20 / z-30，
    // 与粘性计数栏（LibraryCountBar 的 z-10）同处一个上下文时，DOM 靠后的卡片会连同上浮层
    // 一起压住计数栏；隔离后卡片内部的层级只在本网格内比较。
    <div ref={containerRef} className="isolate flex items-start" style={{ gap: LIBRARY_MASONRY_GAP }}>
      {columns.map((column, columnIndex) => {
        const first = firstEntryFrom(column.entries, bandTop)
        const last = firstEntryBelow(column.entries, bandBottom)
        const visible = column.entries.slice(first, Math.max(first, last))
        // 没有可见项时整列都用占位撑住，列高才不变（否则滚动条会随窗口抖动）。
        const topSpacer = visible.length > 0 ? visible[0].top : column.height
        const bottomSpacer = visible.length > 0
          ? Math.max(0, column.height - (visible[visible.length - 1].top + visible[visible.length - 1].height))
          : 0
        return (
          <div key={columnIndex} className="min-w-0 flex-1">
            <div aria-hidden style={{ height: topSpacer }} />
            {visible.map((entry) => {
              const item = items[entry.index]
              return item === undefined ? null : renderItem(item)
            })}
            <div aria-hidden style={{ height: bottomSpacer }} />
          </div>
        )
      })}
    </div>
  )
}

/** 泛型组件套 memo 会丢掉类型参数，转回内层签名即可保住。 */
export const LibraryMasonryColumns = memo(LibraryMasonryColumnsInner) as typeof LibraryMasonryColumnsInner
