import { create } from 'zustand'
import { Events } from '@wailsio/runtime'

import { GetMenuWindows } from '@/../bindings/mo-gallery-desktop/app'

/**
 * 菜单窗口占用表：哪些菜单页已经被独立窗口（Go 侧 app_menu_window.go）接走。
 *
 * 主窗口据此把内容区换成「去那个窗口操作」的提示——同一个菜单在两处同时可操作会
 * 互相打断（例如本地资源库两边都在扫描 / 写同一份状态），所以一处界面只出现在一个
 * 窗口里。
 *
 * 这份列表的权威只在 Go 侧：窗口的开关发生在进程里（用户可能点标题栏关闭、从任务栏
 * 关掉、或让窗口随应用退出），前端不一定收得到每一次变化。因此这里从不自己记账，
 * 一律「回源 + 订阅广播」。
 */
export const MENU_WINDOWS_CHANGED_EVENT = 'menu-windows:changed'

interface MenuWindowsState {
  /** 已被独立窗口占用的菜单路由，形如 "/library?source=local"。 */
  routes: string[]
  setRoutes: (routes: string[]) => void
}

export const useMenuWindows = create<MenuWindowsState>((set) => ({
  routes: [],
  setRoutes: (routes) => set({ routes }),
}))

/** 从 Go 侧拉一次当前列表。没有 Wails 桥接（浏览器开发模式）时保持为空。 */
export async function refreshMenuWindows() {
  try {
    const routes = await GetMenuWindows()
    useMenuWindows.getState().setRoutes(Array.isArray(routes) ? routes : [])
  } catch {
    // 浏览器开发模式没有桥接；此时不存在独立窗口。
  }
}

let subscribed = false

/**
 * 订阅 Go 侧的窗口变化广播。**调用前请先 `await refreshMenuWindows()`**：首帧就该知道
 * 哪些菜单已被接走，否则被接走的页面会在主窗口里闪一下再被撤下（闪的这一刻正是两个
 * 窗口同时挂着同一页）。重复调用只订阅一次。
 */
export function subscribeMenuWindows() {
  if (subscribed) return
  subscribed = true
  try {
    Events.On(MENU_WINDOWS_CHANGED_EVENT, () => {
      // 载荷只当「变了」的信号，列表一律回源，免得依赖序列化后的字段形状。
      void refreshMenuWindows()
    })
  } catch {
    // 没有桥接时无从订阅。
  }
}
