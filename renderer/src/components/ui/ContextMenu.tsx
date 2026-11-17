import * as React from 'react'

import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuGroup,
  ContextMenuPortal,
  ContextMenuSub,
  ContextMenuRadioGroup,
  ContextMenuSubTrigger,
  ContextMenuCheckboxItem,
  ContextMenuRadioItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuItem,
  ContextMenuContent as NovaContextMenuContent,
  ContextMenuSubContent as NovaContextMenuSubContent,
} from './context-menu'
import { cn } from '@/lib/utils'

/**
 * 右键菜单：Nova 原语的薄包装。
 *
 * 这里只做两件 Nova 原语本身不提供的事：
 *
 * 1. 抬高层级。Nova 的 Content 写死 z-50，而桌面端口径是 z-[120]（更上面还有 z-[130]
 *    的设计台详情弹窗），所以要能整段替换而不是叠加——`zIndexClass` 就是给这种场景的，
 *    调用方容器层级更高时传自己的值（如 AiImageJobCard 传 z-[140]）。
 * 2. 与指针留出间隙。Radix 的 ContextMenuContent 把锚点放在光标处，并且在 props 之后
 *    才写死 side="right" / sideOffset={2} / align="start"（见
 *    @radix-ui/react-context-menu/dist/index.mjs 的 ContextMenuContent），所以调用方传的
 *    sideOffset / alignOffset 一律被覆盖——菜单左上角只能紧贴光标右下 2px，指针正好压住
 *    第一项。改用外边距把菜单从指针推开：向右弹出加左外边距，贴右边被翻转成向左弹出时
 *    加负的左外边距，竖直方向统一下移一点。调用方仍可用 className 追加自己的偏移。
 *
 * 其余外观、动画、无障碍与键盘导航全部由 ui/context-menu 里的 Nova 原语负责。
 */
export const menuDefaultZClass = 'z-[120]'

const menuPointerGapClass = 'mt-1.5 data-[side=right]:ml-2 data-[side=left]:-ml-2'

const ContextMenuContent = ({
  className,
  zIndexClass = menuDefaultZClass,
  ...props
}: React.ComponentProps<typeof NovaContextMenuContent> & {
  /** 整段替换默认层级（默认 z-[120]），用于在更高层的弹窗上打开菜单。 */
  zIndexClass?: string
}) => (
  <NovaContextMenuContent
    className={cn(zIndexClass, menuPointerGapClass, className)}
    collisionPadding={16}
    {...props}
  />
)
ContextMenuContent.displayName = 'ContextMenuContent'

const ContextMenuSubContent = ({
  className,
  zIndexClass = menuDefaultZClass,
  ...props
}: React.ComponentProps<typeof NovaContextMenuSubContent> & {
  zIndexClass?: string
}) => <NovaContextMenuSubContent className={cn(zIndexClass, className)} {...props} />
ContextMenuSubContent.displayName = 'ContextMenuSubContent'

export {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuCheckboxItem,
  ContextMenuRadioItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuGroup,
  ContextMenuPortal,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuRadioGroup,
}
