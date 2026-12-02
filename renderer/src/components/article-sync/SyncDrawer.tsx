'use client'

import { ScrollArea } from '@/components/ui/scroll-area'
import { observeLayoutSize } from '@/lib/ui/observe-layout-size'
import { useLayoutEffect, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'

/**
 * article-sync 的右侧抽屉外壳（发布面板用）：与 `SyncDialog` 同一套骨架 ——
 * 标题栏 + 可滚动正文 + 固定在底部的操作区 —— 但贴右边缘，让正文留在视野里。
 *
 * 为什么发布不用居中模态：发布是「边看正文边决定目标与可见性」的动作，居中卡片会把
 * 正文整片挡住；抽屉只占右侧 400px，弹窗的移动成本比从编辑器里退出来低。
 *
 * 定位细节：`SheetContent` 自带 `inset-y-0`，这里改回 `top-9` 让出自绘标题栏
 * （`DesktopWindowFrame.tsx:162` 的 `h-9` + `z-10`，与应用里所有全屏浮层同一口径，
 * 见 `index.css` 的 `.desktop-modal-scrim` 注释）—— 否则抽屉会盖住窗口按钮，
 * 而模态态下标题栏仍必须可点。
 *
 * z 预算：抽屉是 `z-[130]`（常规 Dialog/Select 原语是 `z-50`）。放进来的 Select /
 * Popover / DropdownMenu 都会 portal 到 body，出栈后只能靠自己的 z-index 竞争，
 * 因此**调用点必须补一档**（发布面板里是 `z-[140]`），否则面板会被抽屉本体整块盖住，
 * 表现为「点了没反应」。
 */
export function SyncDrawer({
  isOpen,
  title,
  onClose,
  closeLabel,
  children,
  footer,
  anchorSelector,
}: {
  isOpen: boolean
  title: string
  onClose: () => void
  closeLabel: string
  children: ReactNode
  footer?: ReactNode
  /**
   * 抽屉要贴合的区域选择器：给定时抽屉的高度/顶边/右缘对齐该元素（如编辑器正文区），
   * 而不是贴整个窗口。缺省或找不到元素时回落到默认的整窗高度。
   */
  anchorSelector?: string
}) {
  // 贴合区域的几何（fixed 定位覆盖）：动画/挂载后由 ResizeObserver 持续校正。
  const [region, setRegion] = useState<{ top: number; height: number; right: number } | null>(null)

  useLayoutEffect(() => {
    // 关闭时（isOpen=false）保留上一次量到的几何不变 —— 退出动画期间 SheetContent 仍在渲染，
    // 若此刻把 region 清空会瞬间掉回整窗高度的默认类，出现「关闭时闪一下占满全高」。
    if (!isOpen) return
    if (!anchorSelector) {
      setRegion(null)
      return
    }
    const el = document.querySelector(anchorSelector)
    if (!el) {
      setRegion(null)
      return
    }
    const measure = () => {
      const rect = el.getBoundingClientRect()
      const right = Math.max(0, window.innerWidth - rect.right)
      setRegion(current => current?.top === rect.top && current.height === rect.height && current.right === right
        ? current : { top: rect.top, height: rect.height, right })
    }
    measure()
    const stopRegion = observeLayoutSize(el, measure)
    const stopWindow = observeLayoutSize(document.documentElement, measure)
    return () => {
      stopRegion()
      stopWindow()
    }
  }, [isOpen, anchorSelector])

  return (
    <Sheet
      open={isOpen}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <SheetContent
        side="right"
        showCloseButton={false}
        style={
          region
            ? { top: region.top, height: region.height, bottom: 'auto', right: region.right }
            : undefined
        }
        className="z-[130] gap-0 p-0 data-[side=right]:top-9 data-[side=right]:h-[calc(100%-2.25rem)] data-[side=right]:w-[400px] data-[side=right]:sm:max-w-[400px]"
      >
        <SheetHeader className="shrink-0 flex-row items-center justify-between gap-4 px-5 py-4">
          <SheetTitle>{title}</SheetTitle>
          <SheetClose asChild>
            <Button variant="ghost" size="icon-sm" title={closeLabel} aria-label={closeLabel}>
              <X />
            </Button>
          </SheetClose>
        </SheetHeader>
        <SheetDescription className="sr-only">{title}</SheetDescription>
        <ScrollArea className="min-h-0 flex-1" contentClassName="px-5 py-4">{children}</ScrollArea>
        {footer ? (
          <SheetFooter className="shrink-0 px-5 py-4">
            {footer}
          </SheetFooter>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
