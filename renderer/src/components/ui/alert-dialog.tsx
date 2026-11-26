"use client"

import * as React from "react"
import type { LucideIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import {
  OverlayLayerZContext,
  resolveOverlayZ,
  useEnclosingOverlayZ,
} from "@/lib/ui/overlay-layers"
import { AlertDialog as AlertDialogPrimitive } from "radix-ui"

import { Button } from "./button"
import { dialogContentLayout, dialogDescription, dialogFooter, dialogMedia, dialogMediaTones, dialogMotion, dialogScrim, dialogSurface, dialogTitle } from "./dialog-styles"

const AlertDialogCloseContext = React.createContext<(() => void) | null>(null)

function AlertDialog({
  open,
  defaultOpen = false,
  onOpenChange,
  children,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Root>) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen)
  const changeOpen = (next: boolean) => {
    if (open === undefined) setUncontrolledOpen(next)
    onOpenChange?.(next)
  }
  return (
    <AlertDialogPrimitive.Root data-slot="alert-dialog" open={open ?? uncontrolledOpen} onOpenChange={changeOpen} {...props}>
      <AlertDialogCloseContext.Provider value={() => changeOpen(false)}>
        {children}
      </AlertDialogCloseContext.Provider>
    </AlertDialogPrimitive.Root>
  )
}

function AlertDialogTrigger({
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Trigger>) {
  return (
    <AlertDialogPrimitive.Trigger data-slot="alert-dialog-trigger" {...props} />
  )
}

function AlertDialogPortal({
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Portal>) {
  return (
    <AlertDialogPrimitive.Portal data-slot="alert-dialog-portal" {...props} />
  )
}

function AlertDialogOverlay({
  className,
  onPointerDown,
  onPointerUp,
  onPointerCancel,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Overlay>) {
  const close = React.useContext(AlertDialogCloseContext)
  const pressedOutside = React.useRef(false)
  return (
    <AlertDialogPrimitive.Overlay
      data-slot="alert-dialog-overlay"
      className={cn(
        // 遮罩只压暗、不挂 backdrop-filter —— 理由见 dialog.tsx 同名处。
        dialogScrim,
        className
      )}
      onPointerDown={event => {
        onPointerDown?.(event)
        pressedOutside.current = !event.defaultPrevented && event.target === event.currentTarget && event.button === 0 && !event.ctrlKey
      }}
      onPointerUp={event => {
        onPointerUp?.(event)
        const dismiss = pressedOutside.current && event.target === event.currentTarget && !event.defaultPrevented
        pressedOutside.current = false
        if (dismiss) close?.()
      }}
      onPointerCancel={event => {
        pressedOutside.current = false
        onPointerCancel?.(event)
      }}
      {...props}
    />
  )
}

function AlertDialogContent({
  className,
  overlayClassName,
  size = "default",
  layerZ,
  style,
  children,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Content> & {
  size?: "default" | "sm"
  /**
   * 遮罩额外的类名。与 DialogContent 的同名参数一致：需要连遮罩一起抬到顶层时
   * （例如退出确认要压过系统设置弹窗），content 与 overlay 得同时写 z 类 ——
   * 只抬 content 会出现「弹窗在上面、遮罩还在底下」的分层。
   */
  overlayClassName?: string
  /**
   * 本对话框的数值层级。给了之后，内部再打开的浮层会比它高一档；传 null 表示退出
   * 这套接力、以 className 里的 z 为准。见 lib/ui/overlay-layers.ts。
   */
  layerZ?: number | null
}) {
  const enclosingZ = useEnclosingOverlayZ()
  const contentZ = resolveOverlayZ(layerZ, enclosingZ)
  const scrimZ = layerZ === undefined && contentZ !== null ? contentZ - 1 : null

  return (
    <AlertDialogPortal>
      <AlertDialogOverlay
        className={overlayClassName}
        style={scrimZ === null ? undefined : { zIndex: scrimZ }}
      />
      <AlertDialogPrimitive.Content
        data-slot="alert-dialog-content"
        data-size={size}
        className={cn(
          dialogContentLayout,
          dialogSurface,
          dialogMotion,
          "group/alert-dialog-content data-[size=sm]:sm:max-w-xs data-[size=default]:sm:max-w-sm",
          className
        )}
        style={contentZ === null ? style : { ...style, zIndex: contentZ }}
        {...props}
      >
        {contentZ === null ? (
          children
        ) : (
          <OverlayLayerZContext.Provider value={contentZ}>
            {children}
          </OverlayLayerZContext.Provider>
        )}
      </AlertDialogPrimitive.Content>
    </AlertDialogPortal>
  )
}

function AlertDialogHeader({
  className,
  icon: Icon,
  tone = 'default',
  children,
  ...props
}: React.ComponentProps<"div"> & {
  icon?: LucideIcon
  tone?: keyof typeof dialogMediaTones
}) {
  return (
    <div
      data-slot="alert-dialog-header"
      className={cn(
        "grid items-start gap-1.5 text-left has-data-[slot=alert-dialog-media]:grid-cols-[auto_minmax(0,1fr)] has-data-[slot=alert-dialog-media]:gap-x-3.5",
        className
      )}
      {...props}
    >
      {Icon && <AlertDialogMedia className={dialogMediaTones[tone]}><Icon aria-hidden="true" /></AlertDialogMedia>}
      {children}
    </div>
  )
}

function AlertDialogFooter({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-footer"
      className={cn(
        dialogFooter,
        className
      )}
      {...props}
    />
  )
}

function AlertDialogMedia({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-media"
      className={cn(
        dialogMedia,
        "row-span-2",
        className
      )}
      {...props}
    />
  )
}

function AlertDialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Title>) {
  return (
    <AlertDialogPrimitive.Title
      data-slot="alert-dialog-title"
      className={cn(
        dialogTitle,
        "group-has-data-[slot=alert-dialog-media]/alert-dialog-content:col-start-2",
        className
      )}
      {...props}
    />
  )
}

function AlertDialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Description>) {
  return (
    <AlertDialogPrimitive.Description
      data-slot="alert-dialog-description"
      className={cn(
        dialogDescription,
        className
      )}
      {...props}
    />
  )
}

function AlertDialogAction({
  className,
  variant = "default",
  size = "default",
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Action> &
  Pick<React.ComponentProps<typeof Button>, "variant" | "size">) {
  return (
    <Button variant={variant} size={size} asChild>
      <AlertDialogPrimitive.Action
        data-slot="alert-dialog-action"
        className={cn(className)}
        {...props}
      />
    </Button>
  )
}

function AlertDialogCancel({
  className,
  variant = "ghost",
  size = "default",
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Cancel> &
  Pick<React.ComponentProps<typeof Button>, "variant" | "size">) {
  return (
    <Button variant={variant} size={size} asChild>
      <AlertDialogPrimitive.Cancel
        data-slot="alert-dialog-cancel"
        className={cn(className)}
        {...props}
      />
    </Button>
  )
}

export {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogTitle,
  AlertDialogTrigger,
}
