// Emulsion — Electron preload.
// 只暴露一个极小的桥：window.__EMULSION__。渲染层的 electron-transport.ts 用它
// 实现 Wails 的 setTransport()，从而让原样的前端 + bindings 跑在 Electron 里。
const { contextBridge, ipcRenderer, webUtils } = require('electron')

function platformOf() {
  const p = process.platform
  return p === 'win32' ? 'windows' : p === 'darwin' ? 'darwin' : 'linux'
}

contextBridge.exposeInMainWorld('__EMULSION__', {
  isElectron: true,
  platform: platformOf(),
  arch: process.arch,
  immersive: {
    enter: () => ipcRenderer.invoke('emulsion:immersive:enter'),
    exit: () => ipcRenderer.invoke('emulsion:immersive:exit'),
    onExit: (callback) => {
      const handler = () => callback()
      ipcRenderer.on('emulsion:immersive:exit', handler)
      return () => ipcRenderer.removeListener('emulsion:immersive:exit', handler)
    },
  },
  getLibraryFileIcon: (request) => ipcRenderer.invoke('emulsion:library:file-icon', request),
  /**
   * object: Wails runtime object id (Call=0, Clipboard=1, Events=3, Dialog=5, Window=6, System=8, Browser=9, ...)
   * method: 对 Call 来说是生成的数字方法 ID；其余对象是方法序号
   */
  call: (object, method, windowName, args) =>
    ipcRenderer.invoke('emulsion:call', { object, method, windowName: windowName || '', args }),
  /**
   * 把渲染层拿到的 File（粘贴 / 投放来的）换回磁盘路径。
   *
   * Electron 32 起 `File.path` 被移除，只有本进程的 `webUtils.getPathForFile` 还能
   * 读到真实路径。纯内存文件（截图、网页里拖出的 blob）没有路径，返回空串——
   * 调用方据此区分「复制了文件」和「剪贴板里只有图片数据」。
   */
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || ''
    } catch {
      return ''
    }
  },
  /** 订阅后端推送的事件；返回取消订阅函数 */
  onEvent: (cb) => {
    const handler = (_e, payload) => {
      try {
        cb(payload)
      } catch (err) {
        console.error('[emulsion] event handler failed', err)
      }
    }
    ipcRenderer.on('emulsion:event', handler)
    return () => ipcRenderer.removeListener('emulsion:event', handler)
  },
  /**
   * 原生弹层桥：把浮层做成独立原生窗口，由 OS 合成器画在内嵌 WebContentsView（平台网页）
   * 之上。规范见 electron/native-popup.cjs。仅在 #/__native_popup__ 宿主与打开方用到。
   */
  popup: {
    /** 打开一个原生弹层，resolve 为用户选择（菜单项 id）或 null（关闭/点外部）。 */
    open: (spec) => ipcRenderer.invoke('emulsion:popup:open', spec),
    /** 宿主启动时拉取本窗口的 spec。 */
    getSpec: () => ipcRenderer.invoke('emulsion:popup:spec'),
    /** 内容量好尺寸后上报，主进程据此 setBounds + show。 */
    size: (size) => ipcRenderer.send('emulsion:popup:size', size),
    /** 用户点选某项。 */
    select: (value) => ipcRenderer.send('emulsion:popup:select', value),
    /** 主动关闭（Esc / 点空白）。 */
    close: () => ipcRenderer.send('emulsion:popup:close'),
  },
  /** Electron 网页采集：开启后主进程会在内嵌 webview 的右键菜单里提供「采集」入口。 */
  capture: {
    setEnabled: (enabled) => ipcRenderer.invoke('emulsion:capture:set-enabled', enabled),
  },
  /** 网页诊断捕获：所有内嵌平台网页的网络 / 控制台 / 页面日志，仅本机落盘。 */
  platformCapture: {
    status: () => ipcRenderer.invoke('emulsion:platform-capture:status'),
    start: () => ipcRenderer.invoke('emulsion:platform-capture:start'),
    stop: () => ipcRenderer.invoke('emulsion:platform-capture:stop'),
    export: () => ipcRenderer.invoke('emulsion:platform-capture:export'),
    /** 文章只读 webview 等不参与平台页签登记的内嵌页，只登记给诊断捕获。 */
    trackGuest: (webContentsId, instanceKey, kind) =>
      ipcRenderer.send('emulsion:platform-capture:track', { webContentsId, instanceKey, kind }),
  },
  /**
   * AI 对话里内联登录卡片的摆位：卡片在消息流里的位置由渲染层量好传给主进程，
   * 主进程据此把登录 WebContentsView 摆进卡片里的「洞」（与弹窗的居中固定几何分开）。
   */
  platformLogin: {
    place: (payload) => ipcRenderer.send('emulsion:platform-login:place', payload),
  },
  /** 内嵌平台页：登记 webview guest（供 new-tab 归组）与接收「开新标签页」通知。 */
  pane: {
    registerGuest: (webContentsId, instanceKey) =>
      ipcRenderer.send('emulsion:pane:register', { webContentsId, instanceKey }),
    library: () => ipcRenderer.invoke('emulsion:pane:library'),
    toggleBookmark: (key) => ipcRenderer.invoke('emulsion:pane:toggle-bookmark', key),
    removeBookmark: (id) => ipcRenderer.invoke('emulsion:pane:remove-bookmark', id),
    restore: () => ipcRenderer.invoke('emulsion:pane:restore'),
    openBookmark: (id) => ipcRenderer.invoke('emulsion:pane:open-bookmark', id),
    onLibraryChanged: (cb) => {
      const handler = (_event, snapshot) => cb(snapshot)
      ipcRenderer.on('emulsion:pane:library-changed', handler)
      return () => ipcRenderer.removeListener('emulsion:pane:library-changed', handler)
    },
    onOpenNewTab: (cb) => {
      const handler = (_e, payload) => {
        try {
          cb(payload)
        } catch (err) {
          console.error('[emulsion] open-new-tab handler failed', err)
        }
      }
      ipcRenderer.on('emulsion:pane:open-tab', handler)
      return () => ipcRenderer.removeListener('emulsion:pane:open-tab', handler)
    },
  },
  /**
   * 右侧文章网页视图：正文提取与导出 PDF。
   * `read` 返回的文章文档是导出文件名与将来 AI 内容提炼的共同输入。
   */
  article: {
    read: (payload) => ipcRenderer.invoke('emulsion:article:read', payload),
    exportPdf: (payload) => ipcRenderer.invoke('emulsion:article:export-pdf', payload),
  },
})
