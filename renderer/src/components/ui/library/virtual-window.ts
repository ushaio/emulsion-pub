/**
 * 两个虚拟化视图共用的窗口工具：量「容器之上有多少内容」，以及按纵向带二分取可见区间。
 *
 * 本地资源库与云端照片库共享这一层：两边的三个视图模式相同、几何也相同，区别只在
 * 卡片组件与数据来源（各自用自己的 `renderItem`）。
 */
import { useLayoutEffect, useState } from 'react'
import type { RefObject } from 'react'

/**
 * 量出「虚拟化容器之上还有多少内容」（计数条、工具栏、网格区上内边距）。
 *
 * 虚拟器默认以为自己的原点就是滚动内容的原点，不把这层偏移告诉它，算出的可见窗口就会
 * 整体偏后若干行，表现为顶部露出空白。渲染时把量到的值减掉，于是「元素位置」永远精确，
 * 只有「窗口」在量值过期时才偏。
 *
 * `layoutKey` 用来在「可能改变上方高度」的输入变化时重量（工具栏出现/消失、路径变、
 * 容器宽变）。更细的过期（例如计数条自身文案换行）由各自的 overscan 兜住。
 */
export function useScrollContentMargin(
  scrollRef: RefObject<HTMLElement | null>,
  containerRef: RefObject<HTMLElement | null>,
  layoutKey: string,
) {
  const [margin, setMargin] = useState(0)
  useLayoutEffect(() => {
    const container = containerRef.current
    const scroller = scrollRef.current
    if (!container || !scroller) return
    const next = container.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
    // 亚像素抖动不重设，避免多余的 setState。
    setMargin((previous) => (Math.abs(previous - next) < 0.5 ? previous : next))
  }, [scrollRef, containerRef, layoutKey])
  return margin
}

/** 第一个「下边界超过 bandTop」的项下标（要求 top 单调递增）。 */
export function firstEntryFrom(entries: readonly { top: number; height: number }[], bandTop: number) {
  let low = 0
  let high = entries.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (entries[mid].top + entries[mid].height <= bandTop) low = mid + 1
    else high = mid
  }
  return low
}

/** 第一个「上边界到达 bandBottom」的项下标，用作可见区间的开区间右端。 */
export function firstEntryBelow(entries: readonly { top: number }[], bandBottom: number) {
  let low = 0
  let high = entries.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (entries[mid].top < bandBottom) low = mid + 1
    else high = mid
  }
  return low
}
