"use client"

import { ScrollAreaSurface } from '@/components/ui/scroll-area'

import * as React from "react"
import { cn } from "@/lib/utils"
import {
  claimExclusiveOverlay,
  releaseExclusiveOverlay,
} from "@/lib/ui/exclusive-overlay"
import {
  OverlayLayerZContext,
  resolveOverlayZ,
  useEnclosingOverlayZ,
} from "@/lib/ui/overlay-layers"
import { Popover as PopoverPrimitive } from "radix-ui"

/**
 * 浮层根节点：可选「互斥」语义。
 *
 * `exclusive`（默认开）表示这是一个菜单型浮层 —— 打开时先关掉同时开着的另一个。
 * 菜单类浮层（下拉选择、筛选、下载至…）天生该独占：同时展开两个既互相遮挡，
 * 也让「点哪算选中」变得不可预期。Radix 只在点击外部时关自己，从触发器 A 点到
 * 触发器 B 时两个会同时开着（上传设置那栏三个下拉就是这样叠起来的）。
 *
 * 关掉别人走的是它自己的 `onOpenChange(false)`：受控调用方会收到回调（SelectDropdown
 * 的 `open` 状态因此同步复位），非受控的由本组件在内部收口，两条路表现一致。
 *
 * 还有一个坑：被关掉的浮层默认会把焦点**还回自己的触发器**（Radix 的
 * `onCloseAutoFocus`），而这一步正好发生在用户刚点开的新浮层上 —— 新浮层的
 * focus guard 看到焦点跑到外面，立刻把自己也关掉，表现成「点第二个下拉什么也没开」。
 * 所以交接时打个标记，让被关那个跳过焦点归还（见下面的 handoffRef）。
 *
 * 需要「父子浮层同时存在」（浮层里再开一个浮层）时传 `exclusive={false}`。
 */
function Popover({
  exclusive = true,
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Root> & {
  exclusive?: boolean
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen)
  const open = openProp ?? uncontrolledOpen

  // 回调与受控标记走 ref：注册表里存的 close 要能随时拿到最新回调，
  // 而不必因为回调函数换了身份就把浮层重开一遍。
  const onOpenChangeRef = React.useRef(onOpenChange)
  onOpenChangeRef.current = onOpenChange
  const controlledRef = React.useRef(openProp !== undefined)
  controlledRef.current = openProp !== undefined

  const changeRef = React.useRef<(next: boolean) => void>(() => {})
  changeRef.current = (next: boolean) => {
    if (!controlledRef.current) setUncontrolledOpen(next)
    onOpenChangeRef.current?.(next)
  }

  /** 本次关闭是「让位给另一个浮层」：卸载时不要抢回焦点。 */
  const handoffRef = React.useRef(false)
  const idRef = React.useRef<symbol>(Symbol('popover'))

  React.useEffect(() => {
    if (!exclusive) return
    if (!open) {
      releaseExclusiveOverlay(idRef.current)
      return
    }
    // 重新展开时清掉上一次的交接标记：万一上次关闭没走到 onCloseAutoFocus
    // （instantClose 之类），标记会留在 true 上，害得下一次正常关闭也不还焦点。
    handoffRef.current = false
    claimExclusiveOverlay({
      id: idRef.current,
      close: () => {
        handoffRef.current = true
        changeRef.current(false)
      },
    })
    return () => releaseExclusiveOverlay(idRef.current)
  }, [exclusive, open])

  return (
    <PopoverHandoffContext.Provider value={handoffRef}>
      <PopoverPrimitive.Root
        data-slot="popover"
        open={open}
        onOpenChange={(next) => changeRef.current(next)}
        {...props}
      />
    </PopoverHandoffContext.Provider>
  )
}

/** 把「让位关闭」的标记传给浮层内容，供 onCloseAutoFocus 判断要不要抢回焦点。 */
const PopoverHandoffContext = React.createContext<React.RefObject<boolean> | null>(null)

function PopoverTrigger({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />
}

function PopoverContent({
  scrollable = false,
  scrollContentClassName,
  className,
  align = "center",
  sideOffset = 4,
  instantClose = false,
  style,
  children,
  onCloseAutoFocus,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content> & { scrollable?: boolean; scrollContentClassName?: string } & {
  /**
   * 关闭时不播放退出动画。用于资源库这类 keep-alive（切换菜单只隐藏不卸载）场景：
   * 视图被隐藏后退出动画不会触发 animationend，Radix Presence 会卡住、把 portal 节点
   * 孤零零留在 document.body 上且回弹为可见。关掉退出动画后 Presence 会同步卸载，杜绝孤儿。
   */
  instantClose?: boolean
}) {
  // 挂在高 z 的容器浮层里（系统设置 z-[170]、抽屉 z-[130]…）时跟着抬一档，否则
  // portal 出去会被容器本体盖住。Popper 会把这个 computed z 复制到 wrapper 上。
  const enclosingZ = useEnclosingOverlayZ()
  const contentZ = resolveOverlayZ(undefined, enclosingZ)
  // 互斥交接时跳过焦点归还：否则被关掉的浮层会把焦点抢回自己的触发器，
  // 紧接着打开的那个浮层发现焦点在外，立刻自关（点第二个下拉没反应）。
  const handoffRef = React.useContext(PopoverHandoffContext)

  const handleCloseAutoFocus = (event: Event) => {
    onCloseAutoFocus?.(event)
    if (event.defaultPrevented) return
    if (handoffRef?.current) {
      handoffRef.current = false
      event.preventDefault()
    }
  }

  return (
    <PopoverPrimitive.Portal>
      <ScrollAreaSurface enabled={scrollable} contentClassName={scrollContentClassName}><PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset}
        onCloseAutoFocus={handleCloseAutoFocus}
        className={cn(
          "z-50 flex w-72 origin-(--radix-popover-content-transform-origin) flex-col gap-2.5 rounded-lg bg-popover p-2.5 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95",
          !instantClose &&
            "data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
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
      </PopoverPrimitive.Content></ScrollAreaSurface>
    </PopoverPrimitive.Portal>
  )
}

function PopoverAnchor({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Anchor>) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />
}

function PopoverHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="popover-header"
      className={cn("flex flex-col gap-0.5 text-sm", className)}
      {...props}
    />
  )
}

function PopoverTitle({ className, ...props }: React.ComponentProps<"h2">) {
  return (
    <div
      data-slot="popover-title"
      className={cn("font-medium", className)}
      {...props}
    />
  )
}

function PopoverDescription({
  className,
  ...props
}: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="popover-description"
      className={cn("text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
}
