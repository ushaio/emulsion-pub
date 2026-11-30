"use client"

import * as React from "react"
import { cn } from "@/lib/utils"
import { resolveOverlayZ, useEnclosingOverlayZ } from "@/lib/ui/overlay-layers"
import { HoverCard as HoverCardPrimitive } from "radix-ui"

/**
 * 悬停浮层：触发器上停留即展开、移开即收起，内容可交互（链接、按钮都能点）。
 * 与 `HoverTip`（Radix Tooltip，纯说明文字、不吃指针事件）的分工就在这里：
 * 需要「把鼠标移进去继续操作」的内容用这个。
 */
function HoverCard(props: React.ComponentProps<typeof HoverCardPrimitive.Root>) {
  return <HoverCardPrimitive.Root data-slot="hover-card" openDelay={120} closeDelay={80} {...props} />
}

function HoverCardTrigger(props: React.ComponentProps<typeof HoverCardPrimitive.Trigger>) {
  return <HoverCardPrimitive.Trigger data-slot="hover-card-trigger" {...props} />
}

function HoverCardContent({
  className,
  align = "start",
  sideOffset = 6,
  style,
  children,
  ...props
}: React.ComponentProps<typeof HoverCardPrimitive.Content>) {
  // 和 Popover / Tooltip 同理：挂在高 z 容器浮层里时跟着抬一档。
  const enclosingZ = useEnclosingOverlayZ()
  const contentZ = resolveOverlayZ(undefined, enclosingZ)
  return (
    <HoverCardPrimitive.Portal>
      <HoverCardPrimitive.Content
        data-slot="hover-card-content"
        align={align}
        sideOffset={sideOffset}
        className={cn(
          "z-50 w-max max-w-72 origin-(--radix-hover-card-content-transform-origin) rounded-lg bg-popover p-2 text-[11px] leading-snug text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          className,
        )}
        style={contentZ === null ? style : { ...style, zIndex: contentZ }}
        {...props}
      >
        {children}
      </HoverCardPrimitive.Content>
    </HoverCardPrimitive.Portal>
  )
}

export { HoverCard, HoverCardTrigger, HoverCardContent }
