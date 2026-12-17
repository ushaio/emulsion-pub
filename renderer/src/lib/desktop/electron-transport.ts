// Wails 运行时 → Electron IPC 的传输适配器。
//
// 原样复制的 React 前端用的是 Wails 官方 `@wailsio/runtime`，它的每一个 runtime 调用
// （绑定的 Call.ByID、Events、Window、Browser、System、Clipboard、Dialog）最终都会经过
// `runtimeCallWithID(object, method, windowName, args)`。官方 runtime 暴露了
// `setTransport()`：装上自定义 transport 后，所有这些调用都会改走我们的实现——于是
// 生成的 bindings 和业务组件一个字都不用改，只要把 transport 接到 Electron 主进程即可。
//
// 对象编号见 @wailsio/runtime 的 objectNames：
//   Call=0, Clipboard=1, Application=2, Events=3, ContextMenu=4, Dialog=5,
//   Window=6, Screens=7, System=8, Browser=9, CancelCall=10
// 其中 object=0 的 `method` 是生成的数字方法 ID（= FNV-1a-32("main.App."+MethodName)），
// 由 Electron 主进程转给本机 Go sidecar 精确匹配。
import { setTransport } from '@wailsio/runtime'
import type { PlatformBrowserSnapshot, PlatformBrowserOpenResult } from './platform-browser'

export type PlatformCaptureStatus = {
  active: boolean
  startedAt?: number
  file?: string
  bytes?: number
  events?: number
  lastFile?: string
  lastBytes?: number
  lastEvents?: number
  lastReason?: string
}

type EmulsionBridge = {
  isElectron: true
  platform: string
  arch: string
  immersive: {
    enter: () => Promise<void>
    exit: () => Promise<void>
    onExit: (callback: () => void) => () => void
  }
  getLibraryFileIcon: (request: { sessionId: string; assetId: string; version: string }) => Promise<string>
  call: (object: number, method: number | string, windowName: string, args: unknown) => Promise<unknown>
  onEvent: (cb: (e: { name: string; data: unknown }) => void) => () => void
  /** 原生弹层桥（见 electron/preload.cjs 与 lib/desktop/native-popup.ts）。 */
  popup?: {
    open: (spec: unknown) => Promise<unknown>
    getSpec: () => Promise<unknown>
    size: (size: { width: number; height: number }) => void
    select: (value: unknown) => void
    close: () => void
  }
  /** Electron 网页采集：开启后主进程在内嵌 webview 右键菜单提供「采集」。 */
  capture?: {
    setEnabled: (enabled: boolean) => Promise<unknown>
  }
  /** 网页诊断捕获：所有内嵌平台网页的网络 / 控制台 / 页面日志，仅本机落盘。 */
  platformCapture?: {
    status: () => Promise<PlatformCaptureStatus>
    start: () => Promise<PlatformCaptureStatus>
    stop: () => Promise<PlatformCaptureStatus>
    export: () => Promise<{ path: string } | null>
    trackGuest: (webContentsId: number, instanceKey: string, kind?: string) => void
  }
  /** 内嵌平台页：new-tab 归组登记 + 接收开新标签页通知。 */
  pane?: {
    registerGuest: (webContentsId: number, instanceKey: string) => void
    library: () => Promise<PlatformBrowserSnapshot>
    toggleBookmark: (key: string) => Promise<PlatformBrowserSnapshot>
    removeBookmark: (id: string) => Promise<PlatformBrowserSnapshot>
    restore: () => Promise<PlatformBrowserOpenResult>
    openBookmark: (id: string) => Promise<PlatformBrowserOpenResult>
    onLibraryChanged: (cb: (snapshot: PlatformBrowserSnapshot) => void) => () => void
    onOpenNewTab: (cb: (payload: { page?: { key: string; accountKey: string; url: string } }) => void) => () => void
  }
  /** 右侧文章网页视图：正文提取（AI 提炼的输入）与导出 PDF。 */
  article?: {
    read: (payload: { webContentsId: number }) => Promise<unknown>
    exportPdf: (payload: { webContentsId: number; title?: string }) => Promise<unknown>
  }
  /**
   * 粘贴 / 投放得到的 `File` → 磁盘路径（Electron 32 起 `File.path` 已移除，只有
   * 主进程侧的 `webUtils.getPathForFile` 能拿到）。截图这类纯内存文件返回空串。
   */
  getPathForFile?: (file: File) => string
}

declare global {
  interface Window {
    __EMULSION__?: EmulsionBridge
    _wails?: any
  }
}

let installed = false

/** 是否运行在 Electron 外壳里（而非浏览器预览 / Wails）。 */
export function isElectronRuntime(): boolean {
  return typeof window !== 'undefined' && !!window.__EMULSION__?.isElectron
}

/**
 * 安装 Electron transport。必须在调用任何 runtime 方法之前执行一次（connectWailsRuntime
 * 会在发起 System.Environment 握手前调用它）。返回是否成功安装。
 */
export function installElectronTransport(): boolean {
  if (installed) return true
  if (typeof window === 'undefined') return false
  const bridge = window.__EMULSION__
  if (!bridge) return false

  setTransport({
    call: (object: number, method: number | string, windowName: string, args: unknown) =>
      bridge.call(object, method, windowName ?? '', args),
  })

  // System.IsWindows()/IsMac()/IsLinux() 读 window._wails.environment，补一份原生环境。
  window._wails = window._wails || {}
  const os = bridge.platform
  window._wails.environment = {
    OS: os,
    Arch: bridge.arch,
    Platform: `${os}/${bridge.arch}`,
  }

  // 后端推送的事件 → Wails 自己的事件派发器（Events.On 注册的监听器会收到）。
  bridge.onEvent((evt) => {
    const dispatch = window._wails?.dispatchWailsEvent
    if (typeof dispatch === 'function') dispatch(evt)
  })

  installed = true
  return true
}
