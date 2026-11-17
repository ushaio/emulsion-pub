import { System } from '@wailsio/runtime'
import { installElectronTransport } from './electron-transport'

let connected = false
let runtimePlatform: string | null = null

/**
 * Confirm native communication before mounting features that access local data.
 *
 * 用一次 IPC（HTTP fetch 到 `/wails/runtime`）作为权威判定 —— **不要**改成读注入的
 * `window._wails.environment`：那一段是 Wails 在 NavigationCompleted 时才 execJS
 * 注入的（`webview_window_windows.go` 的 navigationCompleted → `runtime.Core`），
 * 晚于入口 module 脚本执行，首帧读不到，会谎报「无桥接」让 lib/* 全部退回浏览器实现。
 * IPC 本身不经过 `window._wails`（`runtimeURL()` 只拼 `window.location.origin`），
 * 所以这里在首帧调用是有效的。
 *
 * 判定结果必须同步可得：lib/db/client-db、lib/design-canvas/project、lib/editor/automation、
 * lib/zine/* 都用 isWailsRuntimeAvailable() 在「Go 桥接 / 浏览器兜底」之间二选一，
 * 且是同步分支，所以入口在首次渲染前 await 它一次。等待期间不再渲染 Loading 屏
 * （见 main.tsx）：本地请求通常只有几十毫秒，窗口显示自己的背景。
 */
export async function connectWailsRuntime(): Promise<void> {
  connected = false
  runtimePlatform = null
  document.documentElement.removeAttribute('data-platform')
  // Electron 外壳：在发起任何 runtime 调用前，把 Wails 运行时接到 Electron IPC。
  installElectronTransport()
  const environment = await System.Environment()
  // A standalone Vite server can return its HTML fallback for an unknown URL.
  // Only a native environment response enables desktop persistence.
  if (!environment || typeof environment !== 'object' || typeof environment.OS !== 'string' || typeof environment.Arch !== 'string') {
    throw new Error('Desktop runtime returned an invalid environment response')
  }
  connected = true

  // 平台分支（目前只有 macOS 的窗口装饰：原生交通灯占掉标题栏左侧）必须在首帧就决定，
  // 否则会出现「先画 Windows 版布局、再跳到 macOS 版」的抖动。这段握手在首次渲染之前
  // await 完成（见 main.tsx），所以这里同步写进 <html data-platform>，CSS 用
  // :root[data-platform='darwin'] 选中即可；组件要分支时用下面的 getRuntimePlatform()。
  runtimePlatform = environment.OS
  document.documentElement.dataset.platform = environment.OS
}

/** The startup handshake owns this state; generated exports alone prove nothing. */
export function isWailsRuntimeAvailable(): boolean {
  return connected
}

/**
 * 运行平台，取 Wails 的 `environment.OS`：'windows' / 'darwin'；浏览器里为 null。
 * （桌面端只发布这两个平台；非发布平台的开发构建取到的值不做承诺。）
 *
 * 与 isWailsRuntimeAvailable() 一样是同步可得的值（由启动握手写入）。目前只有 macOS 会用到
 * 它 —— 窗口装饰交给原生红黄绿，前端不再自绘那三个按钮，见 DesktopWindowFrame。
 */
export function getRuntimePlatform(): string | null {
  return runtimePlatform
}

/** 是否跑在 macOS 上。组件里判断平台统一用它，别各自比字符串。 */
export function isMacOSRuntime(): boolean {
  return runtimePlatform === 'darwin'
}
