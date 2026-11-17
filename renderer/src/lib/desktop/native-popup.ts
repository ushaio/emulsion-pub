import type { ComponentType } from 'react'

/**
 * 原生弹层（原生浮窗）渲染侧 API。
 *
 * 内嵌平台网页是 WebContentsView（原生合成层），永远画在主窗口 HTML 之上。要让浮层显示在
 * 网页之上，浮层必须由独立的原生窗口承载（见 electron/native-popup.cjs）。这里给业务代码
 * 一个统一的打开入口，并把「浮层内容」抽象成两种可 JSON 序列化的 spec：
 *
 *  - menu：数据驱动的菜单（items + id），点选后 resolve(id) —— 零跨窗口状态，最稳；
 *  - panel：按 componentId 从注册表取 React 组件渲染（外观/云服务/语言这类面板）。
 *
 * 主进程与渲染宿主（#/__native_popup__）共享同一份 spec 结构。
 */

export type NativePopupPlacement =
  | 'bottom-start'
  | 'bottom-center'
  | 'bottom-end'
  | 'top-start'
  | 'top-center'
  | 'top-end'
  | 'right-start'
  | 'right-end'
  | 'left-start'
  | 'left-end'

/** 屏幕坐标锚点（DIP = CSS px）。 */
export interface NativePopupAnchor {
  x: number
  y: number
  width: number
  height: number
}

export interface NativePopupMenuItem {
  id: string
  label: string
  danger?: boolean
  disabled?: boolean
  separatorBefore?: boolean
}

interface NativePopupBase {
  anchor: NativePopupAnchor
  placement?: NativePopupPlacement
  /** 锚点与浮层间距（DIP），默认 4。 */
  gap?: number
  /** 内容最大高度，超出内部滚动。 */
  maxHeight?: number
}

export interface NativeMenuPopupSpec extends NativePopupBase {
  kind: 'menu'
  items: NativePopupMenuItem[]
  minWidth?: number
}

export interface NativePanelPopupSpec extends NativePopupBase {
  kind: 'panel'
  componentId: string
  props?: Record<string, unknown>
  width?: number
}

export type NativePopupSpec = NativeMenuPopupSpec | NativePanelPopupSpec

/** 宿主窗口拉到的 spec 会多带一个 id。 */
export type NativePopupHostSpec = NativePopupSpec & { id?: string }

export interface EmulsionPopupBridge {
  open: (spec: NativePopupSpec) => Promise<string | null>
  getSpec: () => Promise<NativePopupHostSpec | null>
  size: (size: { width: number; height: number }) => void
  select: (value: string) => void
  close: () => void
}

/** 取原生弹层桥；非 Electron / 未注入时返回 null。 */
export function nativePopupBridge(): EmulsionPopupBridge | null {
  if (typeof window === 'undefined') return null
  const bridge = (window as unknown as { __EMULSION__?: { popup?: EmulsionPopupBridge } }).__EMULSION__
  return bridge?.popup ?? null
}

/** 当前环境是否支持原生弹层。 */
export function nativePopupAvailable(): boolean {
  return nativePopupBridge() !== null
}

/**
 * 打开一个原生浮层，resolve 为用户选择（menu 项 id）或 null（关闭 / 点外部）。
 * 非 Electron 环境（浏览器预览）直接 resolve(null)，调用方按“没选”处理即可。
 */
export function openNativePopup(spec: NativePopupSpec): Promise<string | null> {
  const bridge = nativePopupBridge()
  if (!bridge) return Promise.resolve(null)
  return bridge.open(spec)
}

/**
 * 把 DOM 元素换算成屏幕坐标锚点（DIP）。
 * window.screenX/Y 是窗口左上角的屏幕坐标，getBoundingClientRect 返回元素相对窗口视口的
 * 位置；两者相加即元素在屏幕上的位置。都为 CSS px，无需乘 dpr（Electron setBounds 用 DIP）。
 */
export function anchorFromElement(el: Element, win: Window = window): NativePopupAnchor {
  const r = el.getBoundingClientRect()
  const sx = typeof win.screenX === 'number' ? win.screenX : win.screenLeft
  const sy = typeof win.screenY === 'number' ? win.screenY : win.screenTop
  return { x: sx + r.left, y: sy + r.top, width: r.width, height: r.height }
}

/** 锚点取一个矩形（例如右键菜单的点击位置）。 */
export function anchorFromPoint(clientX: number, clientY: number, win: Window = window): NativePopupAnchor {
  const sx = typeof win.screenX === 'number' ? win.screenX : win.screenLeft
  const sy = typeof win.screenY === 'number' ? win.screenY : win.screenTop
  return { x: sx + clientX, y: sy + clientY, width: 0, height: 0 }
}

/** 面板组件契约：宿主把 spec 与关闭函数传进来。 */
export type NativePanelComponent = ComponentType<{
  spec: NativePanelPopupSpec
  close: () => void
}>

const panelRegistry = new Map<string, NativePanelComponent>()

/**
 * 注册一个可在原生浮层里渲染的面板。主窗口与弹层窗口共用同一份 bundle，注册一次两边都可见。
 * 注意：面板在独立窗口里渲染，拿不到主窗口的 React Context；需要状态的组件应自带数据来源
 * （Go 绑定 / 持久化 store / 跨窗口事件），不要依赖父级 Provider。
 */
export function registerNativePopupPanel(id: string, component: NativePanelComponent): void {
  panelRegistry.set(id, component)
}

export function getNativePopupPanel(id: string): NativePanelComponent | undefined {
  return panelRegistry.get(id)
}
