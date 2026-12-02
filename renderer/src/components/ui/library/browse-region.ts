import { useLayoutEffect, useState } from 'react'
import { observeLayoutSize } from '@/lib/ui/observe-layout-size'

/** 资源库「浏览区」（内容列，即各页那块 `<main>`）在 DOM 上的标记，与 `data-library-toolbar-slot` 同一套做法。 */
const LIBRARY_BROWSE_REGION_ATTR = 'data-library-browse-region'

/** 面板离浏览区两侧各留多少：够看出「面板在区内」，又不至于贴着边。
 *  比 Radix 的 collisionPadding（16）略大一点，留几像素余量，免得正好贴线被 shift 微调。 */
const BROWSE_GUTTER = 20

export interface LibraryBrowsePlacement {
  /** 面板左边相对触发器的偏移（px）。 */
  alignOffset: number
  /** 面板宽度不超过 620px，并限制在浏览区内。 */
  width: number
}

/**
 * 把浮层的活动范围收进触发器所在的浏览区。
 *
 * 面板优先与触发器右边缘对齐，宽度不超过 620px，左右边界限制在浏览区留白之内。
 *
 * 边界与尺寸都在「打开」时才解析：资源库是 keep-alive，本地与云端两个浏览区可能同时挂在
 * DOM 里，只能从触发器自己往上找，不能全局 querySelector。
 */
export function useLibraryBrowseBoundary(open: boolean) {
  const [trigger, setTrigger] = useState<HTMLElement | null>(null)
  const [placement, setPlacement] = useState<LibraryBrowsePlacement | null>(null)
  const boundary =
    open && trigger ? trigger.closest<HTMLElement>(`[${LIBRARY_BROWSE_REGION_ATTR}]`) ?? undefined : undefined

  useLayoutEffect(() => {
    if (!open || !trigger || !boundary) {
      setPlacement(null)
      return
    }
    const measure = () => {
      const region = boundary.getBoundingClientRect()
      const anchor = trigger.getBoundingClientRect()
      const width = Math.min(620, Math.round(region.width - BROWSE_GUTTER * 2))
      if (width <= 0) { setPlacement(null); return }
      const left = Math.max(region.left + BROWSE_GUTTER, Math.min(anchor.right - width, region.right - BROWSE_GUTTER - width))
      const alignOffset = Math.round(left - anchor.left)
      setPlacement(current => current?.width === width && current.alignOffset === alignOffset ? current : { width, alignOffset })
    }
    measure()
    const stopTrigger = observeLayoutSize(trigger, measure)
    const stopBoundary = observeLayoutSize(boundary, measure)
    return () => { stopTrigger(); stopBoundary() }
  }, [open, trigger, boundary])

  return { setTriggerRef: setTrigger, boundary, placement }
}
