"use client"

import { ScrollAreaSurface } from '@/components/ui/scroll-area'

import * as React from "react"
import { XIcon, type LucideIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import {
  OverlayLayerZContext,
  resolveOverlayZ,
  useEnclosingOverlayZ,
} from "@/lib/ui/overlay-layers"
import { Dialog as DialogPrimitive } from "radix-ui"

import { Button } from "./button"
import { dialogContentLayout, dialogDescription, dialogFooter, dialogHeader, dialogMedia, dialogMediaTones, dialogMotion, dialogScrim, dialogSurface, dialogTitle } from "./dialog-styles"

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        // 遮罩只压暗、不挂 backdrop-filter（15% 补上原本靠模糊拿到的分量）。
        // 满视口 blur 要先把整个视口渲进一张离屏表面再取回高斯模糊：1441×901 逻辑面
        // 在 @1.75 下约 400 万物理像素，核显上一帧超预算，合成器就甩一帧脏的上去 ——
        // 表现是「第一次开弹窗整窗闪一下，之后不闪」（离屏层被缓存住了）。
        // 本仓 2026-10-19 那批弹窗已经按这条判据逐个摘过一遍，Nova 全站迁移把
        // shadcn 的 supports-backdrop-filter:backdrop-blur-xs 又原样带了回来。
        dialogScrim,
        className
      )}
      {...props}
    />
  )
}

/**
 * 落在「应用窗口栏」上的交互（标题栏拖动区、最小化/最大化/关闭按钮）不该算成点到了弹窗外。
 *
 * 桌面端是无边框窗口，窗口栏就是同一张 DOM 里的 `.desktop-title-bar`；Radix 的
 * DismissableLayer 只认「指针/焦点跑到弹窗外面了」，于是动一下窗口栏就把弹窗关掉。
 * 这里只拦窗口栏子树，正文区域的点按仍然照常关闭弹窗。
 */
function isDesktopWindowChrome(target: EventTarget | null | undefined): boolean {
  return target instanceof Element && target.closest('.desktop-title-bar, [data-desktop-window-frame]') !== null
}

function interactionTarget(event: Event): EventTarget | null {
  const original = (event as CustomEvent<{ originalEvent?: Event }>).detail?.originalEvent
  return original?.target ?? event.target
}

function DialogContent({
  scrollable = false,
  scrollContentClassName,
  className,
  children,
  showCloseButton = true,
  layerZ,
  style,
  portal = true,
  overlayClassName,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & { scrollable?: boolean; scrollContentClassName?: string } & {
  showCloseButton?: boolean
  /**
   * 本弹窗的数值层级。给了之后，弹窗内部再打开的浮层（确认框、下拉、气泡提示）会比它
   * 高一档，不会再被弹窗本体盖住；传 null 表示退出这套接力、以 className 里的 z 为准。
   * 见 lib/ui/overlay-layers.ts 的「嵌套浮层的层级接力」。
   */
  layerZ?: number | null
  /**
   * 是否挂 Portal。默认挂到 body；传 false 时弹窗留在调用方的 React 树里，
   * 于是 `absolute` 一类的定位按最近的定位祖先算 —— 浏览区里那些「只盖住内容列」
   * 的满块面板需要它（见 features/library 的裁剪 / AI 改图）。
   */
  portal?: boolean
  /** 遮罩额外的类名，用来在非 Portal 模式下把遮罩也收进同一个定位祖先。 */
  overlayClassName?: string
}) {
  const enclosingZ = useEnclosingOverlayZ()
  const contentZ = resolveOverlayZ(layerZ, enclosingZ)
  // 只有「被外层浮层抬上来」的这一层才写内联 z（遮罩比内容低一格）；容器弹窗自己
  // （layerZ 是数字）保持它现有的遮罩层级不变，避免顺带盖住全局浮动入口。
  // 必须走内联样式：className 的 z 会与调用方 / cn 打架，而 Radix Popper 会把 content
  // 的 computed z-index 复制到 data-radix-popper-content-wrapper 上，内联最稳。
  const scrimZ = layerZ === undefined && contentZ !== null ? contentZ - 1 : null

  const content = (
    <>
      <DialogOverlay className={overlayClassName} style={scrimZ === null ? undefined : { zIndex: scrimZ }} />
      <ScrollAreaSurface enabled={scrollable} contentClassName={scrollContentClassName}><DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          dialogContentLayout,
          dialogSurface,
          dialogMotion,
          "sm:max-w-sm",
          className
        )}
        style={contentZ === null ? style : { ...style, zIndex: contentZ }}
        // Portal 只搬 DOM、不搬 React 树：从标题栏子树里渲染的弹窗，其内部双击仍会
        // 冒到标题栏的 onDoubleClick（最大化/还原窗口）。弹窗里的双击没有其他消费者。
        onDoubleClick={(event) => event.stopPropagation()}
        onPointerDownOutside={(event) => {
          if (isDesktopWindowChrome(interactionTarget(event))) event.preventDefault()
        }}
        onFocusOutside={(event) => {
          if (isDesktopWindowChrome(interactionTarget(event))) event.preventDefault()
        }}
        {...props}
      >
        {contentZ === null ? (
          children
        ) : (
          <OverlayLayerZContext.Provider value={contentZ}>
            {children}
          </OverlayLayerZContext.Provider>
        )}
        {showCloseButton && (
          <DialogPrimitive.Close data-slot="dialog-close" asChild>
            <Button
              variant="ghost"
              className="absolute top-3 right-3"
              size="icon-sm"
            >
              <XIcon />
              <span className="sr-only">Close</span>
            </Button>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content></ScrollAreaSurface>
    </>
  )

  return portal ? <DialogPortal>{content}</DialogPortal> : content
}

function DialogHeader({ className, icon: Icon, tone = 'default', children, ...props }: React.ComponentProps<"div"> & {
  icon?: LucideIcon
  tone?: keyof typeof dialogMediaTones
}) {
  return (
    <div
      data-slot="dialog-header"
      className={cn(dialogHeader, Icon && 'flex-row items-start gap-3.5', className)}
      {...props}
    >
      {Icon ? <><DialogMedia className={dialogMediaTones[tone]}><Icon aria-hidden="true" /></DialogMedia><div className="min-w-0 flex-1 space-y-1.5">{children}</div></> : children}
    </div>
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        dialogFooter,
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">Close</Button>
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        dialogTitle,
        className
      )}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        dialogDescription,
        className
      )}
      {...props}
    />
  )
}

function DialogMedia({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dialog-media" className={cn(dialogMedia, className)} {...props} />
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogMedia,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
