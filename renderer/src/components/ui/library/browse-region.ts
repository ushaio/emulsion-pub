import { useState } from 'react'

/** 资源库「浏览区」（内容列，即各页那块 `<main>`）在 DOM 上的标记，与 `data-library-toolbar-slot` 同一套做法。 */
const LIBRARY_BROWSE_REGION_ATTR = 'data-library-browse-region'

/**
 * 把浮层的活动范围收进触发器所在的浏览区。
 *
 * 筛选面板有 54rem 宽，而「筛选」按钮在工具栏末尾（搜索框是 flex-1，把右侧那排控件推到边上）：
 * 以按钮为锚点向右展开时，面板会一路盖过右侧信息栏直到窗口边缘 —— Radix 默认只避让窗口，
 * 所以这里把碰撞边界换成浏览区：shift 会把面板推回区内，size 给出的可用宽度
 * （`--radix-popover-content-available-width`）再让面板在区窄时跟着收窄。
 *
 * 边界在「打开」时才解析：资源库是 keep-alive，本地与云端两个浏览区可能同时挂在 DOM 里，
 * 只能从触发器自己往上找，不能全局 querySelector。
 */
export function useLibraryBrowseBoundary(open: boolean) {
  const [trigger, setTrigger] = useState<HTMLElement | null>(null)
  const boundary =
    open && trigger ? trigger.closest<HTMLElement>(`[${LIBRARY_BROWSE_REGION_ATTR}]`) ?? undefined : undefined
  return { setTriggerRef: setTrigger, boundary }
}
