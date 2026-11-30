import { createContext, useContext } from 'react'

/**
 * 桌面端浮层层级表：弹层层级目前写在各自 DialogContent / AlertDialogContent 的 className 里
 * （Tailwind 任意值，会经 cn 的 tailwind-merge 覆盖 Nova 自带的 z-50）。现有阶梯：
 *
 *   z-[45]          侧栏底部浮窗（账号偏好 / 云容量），要盖住浏览区内容覆盖层
 *   z-50            Nova Dialog / AlertDialog 默认
 *   z-[70]~[80]     图片查看、媒体播放、本地编辑器这类铺满窗口、但仍让出标题栏的整页浮层
 *   z-[120]~[121]   右键菜单与普通弹窗
 *   z-[130]~[140]   设计台详情、模型选择与 AI 侧栏浮层
 *   z-[150]~[170]   本地资源库的扩展 / 设置弹窗
 *   z-[200]         草稿恢复
 *   z-[9999]~10000  云信息、资源库使用引导（portal 进标题栏，挡在整页浮层之上）
 *
 * 下面这一档刻意压过全部：通知浮窗与退出确认是「任何浮层都不该盖住」的全局入口，
 * 被盖住就等于功能失效（用户看不见新消息，也无法确认退出）。取比最高一档再高 50，
 * 留出后续插档空间。注意 AlertDialog 的遮罩默认仍是 z-50，要让退出确认连遮罩一起
 * 压过系统设置，两处都得用这一档（见 AlertDialogContent 的 overlayClassName）。
 *
 * sonner 的 toast 在这张表之外更高的一档：它由 App.tsx portal 到 document.body，
 * 层级就是 sonner 自带的 z-index: 999999999，压过含本档在内的所有浮层。
 * 注意 toaster **不能**挂回 `.desktop-window-body`（relative z-0）里 —— 那是层叠上下文，
 * 挂进去后 999999999 只在上下文内部有效，对外等于 z-0，任何 portal 出来的弹窗都能盖住它。
 */
export const topLayerZClass = 'z-[10050]'

/**
 * 收进浏览区的整页浮层（大图浏览 / 播放器 / 裁剪 / AI 改图）用的层级。
 *
 * 满窗时它们是 z-[70] 的「整页浮层」，压在一切内容之上；但设置成「仅浏览区域」后，
 * 它们只盖住浏览区那一列，左右两栏照常可见、可点，就不该再压过全局入口 ——
 * 侧栏底部的 MO云容量浮窗与账号浮窗是 z-[45]，Nova 的浮层是 z-50，都比它高一档才对。
 * 这一档同时仍要盖住浏览区自己的工具栏与网格（内容层没有 z）。
 */
export const lightboxBoundedZClass = 'z-20'

/**
 * 侧栏底部的浮窗（账号偏好 / MO 云容量）用的层级。
 *
 * 这两个浮窗从侧栏底边向上弹，收起态则从图标右侧向右弹，都会伸进浏览区；而浏览区里的
 * 「人物」「相似图检查」是 `absolute inset-0 z-40` 的整块覆盖层，伸过去的那半截浮窗
 * 会被它整片盖住（收起态几乎是整个浮窗），看着就像浮窗根本没打开。
 * 所以这一档要压过内容覆盖层（z-40），但仍留在所有对话框（z-50）之下 —— 浮窗开着时
 * 再弹确认框，确认框必须还在最上面。
 */
export const sidebarPopoverZClass = 'z-[45]'

/**
 * 嵌套浮层的层级接力。
 *
 * 上面那张表是「全局固定档位」，每个浮层自己写死 z 类 —— 对**兄弟**浮层够用，对
 * **容器里再开的浮层**不成立：系统设置现在是 z-[170] 的弹窗，里面打开的确认框
 * （SimpleDeleteDialog 的 z-[121]）、下拉（SelectDropdown 的 Popover）、气泡提示
 * （HoverTip 的 Tooltip，都是 z-50）全被设置弹窗整块盖住，表现就是「点不开」。
 * 手工给每个调用点补一档（SyncDrawer / PublishDialog 现在就是这么做的）既散又容易漏。
 *
 * 于是加一条接力规则：容器浮层用 `layerZ` 声明自己的**数值**层级，它内部打开的浮层
 * 自动跳一档（`nestedOverlayStep`），遮罩再低一格。是否「在内部」由 React context 判断 ——
 * portal 只搬 DOM、不搬 React 树，所以 portal 出去的浮层照样接得上。
 *
 *   <DialogContent layerZ={settingsModalLayerZ}>   容器：内部浮层从 170 起算
 *     … <SimpleDeleteDialog />                     自动 180（遮罩 179）
 *   </DialogContent>
 *
 * 已经被显式指定档位、语义上「必须压过一切」的浮层（SimpleDeleteDialog 的 zClassName、
 * ContextMenu 的 zIndexClass）传 `layerZ={null}` 退出接力，仍以类名为准。
 * 新增会 portal 的浮层原语时，记得读 `useEnclosingOverlayZ()` 把内容层抬上去。
 */

/** 系统设置（`/settings` 弹窗）与资源库「选项」弹窗自身的 z-index。 */
export const settingsModalLayerZ = 170

/** 嵌套浮层相对容器浮层的步长；遮罩取内容 z - 1，仍落在两档之间。 */
export const nestedOverlayStep = 10

/** 最近一层「声明了数值层级」的浮层的 z；null = 祖先里没有，照旧按 className 的 z 走。 */
export const OverlayLayerZContext = createContext<number | null>(null)

export function useEnclosingOverlayZ(): number | null {
  return useContext(OverlayLayerZContext)
}

/**
 * 浮层该用的 z：
 * - `layerZ` 是数字 → 用它（容器浮层自己声明的档位）；
 * - `layerZ` 是 null → 退出接力，不写内联 z，className 说了算；
 * - `layerZ` 省略 → 外面有容器就跳一档，否则不写。
 */
export function resolveOverlayZ(
  layerZ: number | null | undefined,
  enclosingZ: number | null,
): number | null {
  if (layerZ === null) return null
  if (layerZ !== undefined) return layerZ
  return enclosingZ === null ? null : enclosingZ + nestedOverlayStep
}