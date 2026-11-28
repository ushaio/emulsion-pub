"use client"

import * as React from "react"
import { cn } from "@/lib/utils"
import { ScrollArea as ScrollAreaPrimitive } from "radix-ui"
import "./scroll-area.css"

type ScrollAreaProps = Omit<React.ComponentProps<"div">, "ref"> & {
  as?: "div" | "main" | "aside" | "nav" | "section"
  orientation?: "vertical" | "horizontal" | "both"
  type?: React.ComponentProps<typeof ScrollAreaPrimitive.Root>["type"]
  viewportRef?: React.Ref<HTMLDivElement>
  viewportClassName?: string
  viewportStyle?: React.CSSProperties
  contentClassName?: string
  contentStyle?: React.CSSProperties
  contentAs?: "div" | "ul" | "ol" | "pre"
  scrollable?: boolean
  rootProps?: React.HTMLAttributes<HTMLElement> & { [key: `data-${string}`]: string | number | boolean | undefined }
}

function ScrollArea({
  as: Element = "div",
  className,
  style,
  children,
  orientation = "vertical",
  type = "auto",
  viewportRef,
  viewportClassName,
  viewportStyle,
  contentClassName,
  contentStyle,
  contentAs: Content = "div",
  scrollable = true,
  rootProps,
  ...props
}: ScrollAreaProps) {
  if (!scrollable) {
    return <Element {...props} {...rootProps} ref={viewportRef} className={cn(className, viewportClassName, contentClassName)} style={{ ...style, ...viewportStyle, ...contentStyle }}>{children}</Element>
  }
  return (
    <ScrollAreaPrimitive.Root asChild type={type} style={{ position: undefined }}>
      <Element {...rootProps} data-slot="scroll-area" className={cn("app-scroll-area", className)} style={{ ...style, overflow: 'hidden', scrollbarGutter: 'auto' }}>
        <ScrollAreaPrimitive.Viewport
          {...props}
          ref={viewportRef}
          data-slot="scroll-area-viewport"
          className={cn("app-scroll-viewport", viewportClassName)}
          style={viewportStyle}
          disableImplicitContentElement
        >
          <ScrollAreaPrimitive.Content asChild style={{ display: undefined, ...contentStyle }}>
            <Content data-slot="scroll-area-content" className={cn("app-scroll-content", contentClassName)}>
              {children}
            </Content>
          </ScrollAreaPrimitive.Content>
        </ScrollAreaPrimitive.Viewport>
        {orientation !== "horizontal" && <ScrollBar />}
        {orientation !== "vertical" && <ScrollBar orientation="horizontal" />}
        <ScrollAreaPrimitive.Corner />
      </Element>
    </ScrollAreaPrimitive.Root>
  )
}

function ScrollAreaSurface({ children, enabled = true, contentClassName }: {
  children: React.ReactElement<{ children?: React.ReactNode; className?: string; style?: React.CSSProperties }>
  enabled?: boolean
  contentClassName?: string
}) {
  if (!enabled) return children
  return (
    <ScrollAreaPrimitive.Root asChild type="auto" style={{ position: undefined }}>
      {React.cloneElement(children, {
        className: cn('app-scroll-area', children.props.className),
        style: { ...children.props.style, overflow: 'hidden', scrollbarGutter: 'auto' },
        children: <>
          <ScrollAreaPrimitive.Viewport data-slot="scroll-area-viewport" className="app-scroll-viewport app-scroll-surface-viewport" disableImplicitContentElement>
            <ScrollAreaPrimitive.Content data-slot="scroll-area-content" className={cn('app-scroll-content app-scroll-surface-content', contentClassName)} style={{ display: undefined }}>
              {children.props.children}
            </ScrollAreaPrimitive.Content>
          </ScrollAreaPrimitive.Viewport>
          <ScrollBar />
          <ScrollAreaPrimitive.Corner />
        </>,
      })}
    </ScrollAreaPrimitive.Root>
  )
}

function ScrollBar({
  className,
  orientation = "vertical",
  ...props
}: React.ComponentProps<typeof ScrollAreaPrimitive.ScrollAreaScrollbar>) {
  return (
    <ScrollAreaPrimitive.ScrollAreaScrollbar
      data-slot="scroll-area-scrollbar"
      data-orientation={orientation}
      orientation={orientation}
      className={cn("app-scrollbar", className)}
      {...props}
    >
      <ScrollAreaPrimitive.ScrollAreaThumb
        data-slot="scroll-area-thumb"
        className="app-scrollbar-thumb"
      />
    </ScrollAreaPrimitive.ScrollAreaScrollbar>
  )
}

export { ScrollArea, ScrollAreaSurface, ScrollBar }
export type { ScrollAreaProps }
