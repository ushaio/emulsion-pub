import * as App from '@/../bindings/mo-gallery-desktop/app'

/**
 * 关闭应用前的「未保存内容」守卫（前端侧）。
 *
 * 关窗本身由 Go 侧的钩子拦住（app_close.go），拦下后往前端发
 * `desktop:close-requested`；这里负责在那一刻把编辑器里还没落盘的正文写进文件，
 * 并决定要不要再弹一次确认。退出意图明确的那条路（托盘菜单的「退出程序」、macOS 的
 * ⌘Q）发的是 `desktop:quit-requested`：同样先落盘，但落完直接退出、不再问用户。
 * 渲染层拿不到文件系统，所以「落盘」就是调编辑器自己的保存流程（同样是 IPC 到 Go）。
 */

export interface UnsavedFlushResult {
  /** 这次 flush 是不是真的存了东西（决定要不要弹确认框）。 */
  hadChanges?: boolean
  /** 有没有保存失败（决定弹的是「已保存」还是「保存失败」）。 */
  failed?: boolean
}

export type UnsavedFlushHandler = () => UnsavedFlushResult | void | Promise<UnsavedFlushResult | void>

/** 想参与关窗保护的编辑器在这里登记自己的落盘回调。 */
const flushHandlers = new Set<UnsavedFlushHandler>()

export function registerUnsavedFlush(handler: UnsavedFlushHandler): () => void {
  flushHandlers.add(handler)
  return () => {
    flushHandlers.delete(handler)
  }
}

/** 挨个让登记的编辑器落盘；单个失败不影响其它编辑器，也不阻断退出。 */
export async function flushUnsavedChanges(): Promise<{ hadChanges: boolean; failed: boolean }> {
  let hadChanges = false
  let failed = false
  for (const handler of Array.from(flushHandlers)) {
    try {
      const result = await handler()
      if (result?.hadChanges) hadChanges = true
      if (result?.failed) failed = true
    } catch (error) {
      failed = true
      console.error('未保存内容落盘失败:', error)
    }
  }
  return { hadChanges, failed }
}

/** Go 侧拦下关窗后发来的事件名，与 app_close.go 的 AppCloseEvent 一致。 */
export const APP_CLOSE_REQUEST_EVENT = 'desktop:close-requested'

/**
 * Go 侧发来的「明确要退出」事件名，与 app_close.go 的 AppQuitEvent 一致：托盘菜单的
 * 「退出程序」（macOS 上是 ⌘Q）走这条路 —— 先落盘，落完直接退出，不再弹确认框。
 */
export const APP_QUIT_REQUEST_EVENT = 'desktop:quit-requested'

/** 标题栏关闭按钮：交给 Go 侧的守卫，和 Alt+F4 / 任务栏关闭走同一条路。 */
export function requestAppClose(): void {
  void App.RequestClose()
}

/**
 * 确认退出：Go 侧放行并 Quit —— 唯一的正常退出入口。确认框里的「退出程序」与落盘完成的
 * 托盘 / ⌘Q 退出都走这里。
 */
export function confirmAppClose(): void {
  void App.ConfirmAppQuit()
}

/**
 * 守卫是否已挂载。前端没挂载时不武装 Go 侧守卫 —— 否则前端加载失败会让窗口
 * 关不掉，只能去任务管理器杀进程。
 */
export function setAppCloseGuardArmed(armed: boolean): void {
  void App.SetCloseGuardArmed(armed)
}

/**
 * 用户选择「最小化到托盘」：只把窗口藏起来，应用继续在后台跑（上传、下载与本地库
 * 任务都不中断）—— 之后点托盘图标或再启动一次应用就能把窗口叫回来，见 app_tray.go。
 */
export function hideAppToTray(): void {
  void App.HideToTray()
}

/**
 * 把当前界面语言推给 Go：托盘菜单与 tooltip 长在原生层，只能由前端告诉它用哪套
 * 文案（见 app_tray.go 的 SetUiLanguage）。
 */
export function syncUiLanguageToNative(language: string): void {
  void App.SetUiLanguage(language)
}
