import { useEffect, useRef, useState } from 'react'

/**
 * 量出元素的内容区宽度。
 *
 * `LibraryJustifiedRows` 需要 `containerWidth` 才能复刻浏览器的换行判据，仓库里
 * 没有公共 hook（`LocalAssetGrid` 是内联用 ResizeObserver 量的），这里只抽出一份
 * 供公众号网格使用：ref 挂在**恒定存在**的滚动容器上，所以隐藏 / 显示切换时
 * 元素不会变，测量也不需要跟着重跑。
 */
export function useElementWidth<T extends HTMLElement>() {
  const elementRef = useRef<T | null>(null)
  const [width, setWidth] = useState(0)

  useEffect(() => {
    const element = elementRef.current
    if (!element) return
    const measure = () => setWidth(element.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  return { elementRef, width }
}
