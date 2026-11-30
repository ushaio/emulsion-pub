"use client"

import * as React from "react"
import { cn } from "@/lib/utils"
import { ScrollArea as ScrollAreaPrimitive } from "radix-ui"
import "./scroll-area.css"

/** 滚动停止多久后收起滚动条。 */
const SCROLLBAR_HIDE_DELAY_MS = 2000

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
  /**
   * 滚动条常显。默认全局滚动条只在滚动时出现、停下 2 秒后收起；
   * 资源库浏览区（`LibraryScrollArea`）需要一条始终可拖动的滚动条，显式传 true。
   */
  scrollbarAlwaysVisible?: boolean
  rootProps?: React.HTMLAttributes<HTMLElement> & { [key: `data-${string}`]: string | number | boolean | undefined }
}

/**
 * 滚动中显示、停手 2 秒后收起的滚动条状态。
 * 监听挂在视口上（不额外占 DOM），隐藏只改透明度与指针事件，宽度仍然留着，
 * 内容不会因为滚动条出现/消失而横向抖动。
 */
function useAutoHideScrollbar(enabled: boolean) {
  const [visible, setVisible] = React.useState(false)
  const timerRef = React.useRef<number | null>(null)
  React.useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
  }, [])
  const handleScroll = React.useCallback(() => {
    if (!enabled) return
    setVisible(true)
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      setVisible(false)
    }, SCROLLBAR_HIDE_DELAY_MS)
  }, [enabled])
  return { visible: enabled && visible, handleScroll }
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
  scrollbarAlwaysVisible = false,
  rootProps,
  onScroll,
  ...props
}: ScrollAreaProps) {
  const autoHide = !scrollbarAlwaysVisible
  const scrollbar = useAutoHideScrollbar(autoHide)
  if (!scrollable) {
    return <Element {...props} {...rootProps} ref={viewportRef} onScroll={onScroll} className={cn(className, viewportClassName, contentClassName)} style={{ ...style, ...viewportStyle, ...contentStyle }}>{children}</Element>
  }
  return (
    <ScrollAreaPrimitive.Root asChild type={type} style={{ position: undefined }}>
      <Element {...rootProps} data-slot="scroll-area" className={cn("app-scroll-area", className)} style={{ ...style, overflow: 'hidden', scrollbarGutter: 'auto' }}>
        <ScrollAreaPrimitive.Viewport
          {...props}
          ref={viewportRef}
          onScroll={(event) => {
            scrollbar.handleScroll()
            onScroll?.(event)
          }}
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
        {orientation !== "horizontal" && <ScrollBar autoHide={autoHide} visible={scrollbar.visible} />}
        {orientation !== "vertical" && <ScrollBar orientation="horizontal" autoHide={autoHide} visible={scrollbar.visible} />}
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
  const scrollbar = useAutoHideScrollbar(enabled)
  if (!enabled) return children
  return (
    <ScrollAreaPrimitive.Root asChild type="auto" style={{ position: undefined }}>
      {React.cloneElement(children, {
        className: cn('app-scroll-area', children.props.className),
        style: { ...children.props.style, overflow: 'hidden', scrollbarGutter: 'auto' },
        children: <>
          <ScrollAreaPrimitive.Viewport data-slot="scroll-area-viewport" onScroll={scrollbar.handleScroll} className="app-scroll-viewport app-scroll-surface-viewport" disableImplicitContentElement>
            <ScrollAreaPrimitive.Content data-slot="scroll-area-content" className={cn('app-scroll-content app-scroll-surface-content', contentClassName)} style={{ display: undefined }}>
              {children.props.children}
            </ScrollAreaPrimitive.Content>
          </ScrollAreaPrimitive.Viewport>
          <ScrollBar autoHide visible={scrollbar.visible} />
          <ScrollAreaPrimitive.Corner />
        </>,
      })}
    </ScrollAreaPrimitive.Root>
  )
}

function ScrollBar({
  className,
  orientation = "vertical",
  autoHide = false,
  visible = false,
  ...props
}: React.ComponentProps<typeof ScrollAreaPrimitive.ScrollAreaScrollbar> & {
  /** 是否参与「滚动才显示」的行为（常显的滚动条不传）。 */
  autoHide?: boolean
  visible?: boolean
}) {
  return (
    <ScrollAreaPrimitive.ScrollAreaScrollbar
      data-slot="scroll-area-scrollbar"
      data-orientation={orientation}
      data-autohide={autoHide ? "true" : undefined}
      data-visible={autoHide && visible ? "true" : undefined}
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
