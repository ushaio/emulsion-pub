// Emulsion — Electron main process.
//
// 角色：只做「外壳」。渲染层是原样复制的 React 前端（renderer/），它通过 Wails 官方
// @wailsio/runtime 的 setTransport() 把每个 runtime 调用（Call/Events/Window/Browser/
// System/Clipboard/Dialog）转到本文件暴露的 IPC（见 preload.cjs），再由这里分流：
//   object=0(Call) → 本机 Go sidecar 的 JSON-RPC；其余对象由 Electron 原生实现。
//
// Go sidecar 就是 backend-src/（emulsion-desktop-v3 的 Go 后端 fork，仅加 sidecar 入口）
// 编译出的二进制，以 `-electron-rpc` 模式启动；方法调用按 FNV("main.App."+Method) 的 ID
// 精确匹配前端生成的 bindings。业务逻辑一行未改。
//
// 多窗口：Go 侧的 OpenMenuWindow / OpenSourceFormWindow 在 sidecar 模式下经
// -electron-callback /window 回调到这里开「同源的第二个 BrowserWindow」；窗口关闭时
// 回 POST /window-closed，让 Go 侧的菜单槽位表能更新。

const { app, BrowserWindow, WebContentsView, ipcMain, clipboard, shell, dialog, nativeTheme, Menu, Tray, nativeImage, session } = require('electron')
const path = require('path')
const { registerNativePopup } = require('./native-popup.cjs')
const net = require('net')
const http = require('http')
const { spawn } = require('child_process')

const isDev = process.env.EMULSION_DEV === '1'
const DEV_URL = process.env.EMULSION_DEV_URL || 'http://127.0.0.1:5173'

// Windows 任务栏 / Alt-Tab / 悬浮提示里显示的应用名与分组标识。
// 不显式设置时，运行时可能沿用 Electron 默认名，且窗口标题会被页面 <title> 覆盖，
// 导致任务栏显示成旧名字。这里统一锁定为产品名 Emulsion。
app.setName('Emulsion')
if (process.platform === 'win32') app.setAppUserModelId('gallery.mo.emulsion')

// 打包后（electron-builder）资源在 resources/ 下；开发时在后端同级目录。
function sidecarExecutable() {
  if (app.isPackaged) return path.join(process.resourcesPath, 'backend', 'emulsion-backend.exe')
  return path.join(__dirname, '..', 'backend', 'emulsion-backend.exe')
}
function rendererWebRoot() {
  if (app.isPackaged) return path.join(process.resourcesPath, 'renderer', 'dist')
  return path.join(__dirname, '..', 'renderer', 'dist')
}
function assetPath(name) {
  if (app.isPackaged) return path.join(process.resourcesPath, 'build', name)
  return path.join(__dirname, '..', 'build', name)
}

// Go 侧 RequestClose 的绑定方法 ID（FNV-1a-32("main.App.RequestClose")）。
const REQUEST_CLOSE_ID = 4269026070
// FNV-1a-32("main.App.SavePlatformCapturedFile")：Electron 网页采集把下载好的文件交给 Go 入库。
const SAVE_CAPTURED_FILE_ID = 4106869635
// FNV-1a-32("main.App.RegisterPlatformChildPage")：为新标签页（window.open / target=_blank）登记子页签。
const REGISTER_CHILD_PAGE_ID = 2768320992

// 生产固定端口：保证页面 origin 稳定（否则每次随机端口 = 新 origin = localStorage 全丢，
// 引导「已进入」状态、偏好、缓存等跨启动就留不住）。dev 用另一个固定端口给 vite 代理。
const PROD_PORT = 47811
// Electron CDP 端口：供 Go sidecar 的平台登录检测复用（对齐原 WebView2 的 DebugPort）。
// 必须在 app ready 之前开启。
const CDP_PORT = 47812
app.commandLine.appendSwitch('remote-debugging-port', String(CDP_PORT))

/** @type {Tray | null} */
let tray = null

/** @type {BrowserWindow | null} 主窗口 */
let mainWindow = null
/** 次级窗口：key → BrowserWindow（Go 侧 singletonWindow 的 key） */
const secondaryWindows = new Map()
/** 原生弹层窗口管理器（见 native-popup.cjs）：退出时统一清理。 */
let nativePopup = null
/** Electron 网页采集开关：开启后，内嵌 webview 右键媒体会弹出「采集」菜单。 */
let captureEnabledInMain = false
/** webview guest 的 webContents.id → 账号根键（平台#账号ID），用于 new-tab 归组。 */
const webviewAccounts = new Map()
/** @type {import('child_process').ChildProcess | null} */
let sidecar = null
let sidecarPort = 0
let callbackPort = 0
/** @type {http.Server | null} */
let callbackServer = null
let quitting = false

// ── 端口与 HTTP 小工具 ────────────────────────────────────────────────────────
function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port
      srv.close(() => resolve(port))
    })
  })
}

function postJson(port, urlPath, body, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body ?? {}))
    const req = http.request(
      { host: '127.0.0.1', port, path: urlPath, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': payload.length }, timeout: timeoutMs },
      (res) => {
        let buf = ''
        res.setEncoding('utf8')
        res.on('data', (c) => (buf += c))
        res.on('end', () => {
          let json
          try {
            json = buf ? JSON.parse(buf) : {}
          } catch (e) {
            return reject(new Error(`sidecar 返回非 JSON（${res.statusCode}）: ${buf.slice(0, 200)}`))
          }
          if (res.statusCode && res.statusCode >= 400) {
            const err = new Error(json?.error?.message || `sidecar HTTP ${res.statusCode}`)
            err.kind = json?.error?.kind
            return reject(err)
          }
          resolve(json)
        })
      },
    )
    req.on('timeout', () => req.destroy(new Error('sidecar 请求超时')))
    req.on('error', reject)
    req.write(payload)
    req.end()
  })
}

async function rpcCall(methodId, args) {
  const res = await postJson(sidecarPort, '/rpc', { id: methodId, args: args ?? [] })
  if (res && res.error) {
    const err = new Error(res.error.message || 'sidecar 调用失败')
    err.kind = res.error.kind
    throw err
  }
  return res ? res.result : null
}

function pageOrigin() {
  return isDev ? DEV_URL : `http://127.0.0.1:${sidecarPort}`
}
function joinPageUrl(pathAndHash) {
  const p = String(pathAndHash || '/')
  return pageOrigin() + (p.startsWith('/') ? p : '/' + p)
}

async function waitHealth(port, timeoutMs = 20000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      await new Promise((resolve, reject) => {
        const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 1000 }, (res) => {
          res.resume()
          res.on('end', () => (res.statusCode === 200 ? resolve() : reject(new Error('status ' + res.statusCode))))
        })
        req.on('timeout', () => req.destroy(new Error('timeout')))
        req.on('error', reject)
      })
      return
    } catch {
      await new Promise((r) => setTimeout(r, 200))
    }
  }
  throw new Error('sidecar 启动超时（/health 无响应）')
}

// ── Go sidecar → Electron 的回调服务（事件 / 原生对话框 / 开窗口） ─────────────
function allWindows() {
  const list = []
  if (mainWindow && !mainWindow.isDestroyed()) list.push(mainWindow)
  for (const w of secondaryWindows.values()) if (!w.isDestroyed()) list.push(w)
  return list
}

function broadcastEvent(evt) {
  for (const w of allWindows()) {
    try {
      w.webContents.send('emulsion:event', evt)
    } catch {}
  }
}

function startCallbackServer() {
  callbackServer = http.createServer((req, res) => {
    let buf = ''
    req.on('data', (c) => (buf += c))
    req.on('end', async () => {
      try {
        if (req.url.startsWith('/event')) {
          let evt = {}
          try {
            evt = JSON.parse(buf || '{}')
          } catch {}
          broadcastEvent(evt)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end('{"ok":true}')
          return
        }
        if (req.url.startsWith('/window')) {
          const body = JSON.parse(buf || '{}')
          openSecondaryWindow(body)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end('{"ok":true}')
          return
        }
        if (req.url.startsWith('/platform-pane')) {
          const body = JSON.parse(buf || '{}')
          if (req.url.startsWith('/platform-pane-attach')) paneAttach(body)
          else if (req.url.startsWith('/platform-pane-bounds')) paneBounds(body)
          else if (req.url.startsWith('/platform-pane-visible')) paneVisible(body)
          else if (req.url.startsWith('/platform-pane-close')) paneClose(String(body.key || ''))
          else if (req.url.startsWith('/platform-pane-clear')) paneClear(String(body.key || ''))
          else if (req.url.startsWith('/platform-pane-nav')) {
            // webview 模式下导航由渲染层直接调 <webview> 元素方法，主进程无需处理。
          }
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end('{"ok":true}')
          return
        }
        if (req.url.startsWith('/platform-close')) {
          const body = JSON.parse(buf || '{}')
          const key = String(body.key || '')
          const win = platformWindows.get(key)
          if (win && !win.isDestroyed()) win.close()
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end('{"ok":true}')
          return
        }
        if (req.url.startsWith('/platform')) {
          const body = JSON.parse(buf || '{}')
          openPlatformWindow(body)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end('{"ok":true}')
          return
        }
        if (req.url.startsWith('/quit')) {
          quitting = true
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end('{"ok":true}')
          setTimeout(() => app.quit(), 0)
          return
        }
        if (req.url.startsWith('/tray-hide')) {
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide()
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end('{"ok":true}')
          return
        }
        if (req.url.startsWith('/dialog')) {
          const body = JSON.parse(buf || '{}')
          const value = await handleNativeDialog(body)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(value))
          return
        }
        res.writeHead(404)
        res.end()
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: String(e && e.message ? e.message : e) }))
      }
    })
  })
  return new Promise((resolve) => callbackServer.listen(callbackPort, '127.0.0.1', resolve))
}

/** 平台网页窗口：外部站点 + 每个 key 独立持久分区（登录态跨启动保留）。 */
const platformWindows = new Map()

// ── 内嵌平台 pane ──
// 现在用 DOM 里的 <webview partition=...> 渲染（见 renderer/src/components/wechat-web/PlatformWebPane.tsx）：
// 网页回到 DOM 层，应用自己的下拉/弹窗/Popover/Toast 才能浮在它上面。
// 主进程不再创建 WebContentsView 原生表面；下面同名函数保留成 no-op，因为 Go 侧仍会调用
// Attach/Bounds/Visible/Close 做「已打开网页」列表与登录检测的登记。若将来要回退
// WebContentsView 方案，把本段恢复成创建 view 的实现即可。
function paneAttach(spec) {
  console.log(`[pane] webview-mode: attach key=${String(spec && spec.key)} (no native surface)`)
}

function paneBounds() {}

function paneVisible() {}

function paneClose(key) {
  console.log(`[pane] webview-mode: close key=${String(key)}`)
}

// 退出账号：清空该账号 persist 分区的 cookie / localStorage / cache（webview 版没有 WebView2 profile）。
async function paneClear(key) {
  const partition = `persist:platform-${key}`
  try {
    const ses = session.fromPartition(partition)
    await ses.clearStorageData()
    await ses.clearCache()
    console.log(`[pane] webview-mode: cleared partition ${partition}`)
  } catch (e) {
    console.error('[pane] clear partition failed', partition, e)
  }
}
function openPlatformWindow(spec) {
  const key = String(spec.key || `platform:${spec.platform || 'unknown'}`)
  const existing = platformWindows.get(key)
  if (existing && !existing.isDestroyed()) {
    if (spec.url) existing.loadURL(String(spec.url))
    if (existing.isMinimized()) existing.restore()
    existing.show()
    existing.focus()
    return
  }
  const win = new BrowserWindow({
    title: spec.title || 'Emulsion · 平台网页',
    width: 1100,
    height: 820,
    minWidth: 820,
    minHeight: 600,
    backgroundColor: '#ffffff',
    show: false,
    webPreferences: {
      // 每个账号独立 profile：登录态隔离且持久（对齐 Wails 每个平台#账号 独立 WebView2 profile）
      partition: `persist:platform-${key}`,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  win.once('ready-to-show', () => win.show())
  win.loadURL(String(spec.url))
  platformWindows.set(key, win)
  win.on('closed', () => {
    if (platformWindows.get(key) === win) platformWindows.delete(key)
  })
  console.log(`[platform] opened key=${key} url=${spec.url}`)
  if (process.env.EMULSION_CAPTURE_SECONDARY) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const img = await win.webContents.capturePage()
          require('fs').writeFileSync(process.env.EMULSION_CAPTURE_SECONDARY, img.toPNG())
          console.log('[capture] platform saved', process.env.EMULSION_CAPTURE_SECONDARY)
        } catch (e) {
          console.error('[capture] platform failed', e)
        }
      }, 8000)
    })
  }
}

// 打开/聚焦 Go 侧请求的次级窗口（菜单窗口、存储源表单窗口）。
function openSecondaryWindow(spec) {
  const key = String(spec.key || '')
  const url = joinPageUrl(spec.url || '/')
  const existing = key ? secondaryWindows.get(key) : null
  if (existing && !existing.isDestroyed()) {
    existing.loadURL(url)
    if (existing.isMinimized()) existing.restore()
    existing.show()
    existing.focus()
    return
  }
  const win = new BrowserWindow({
    title: spec.title || 'Emulsion',
    width: spec.width || 1100,
    height: spec.height || 800,
    minWidth: spec.minWidth || 720,
    minHeight: spec.minHeight || 560,
    frame: false,
    backgroundColor: '#0b0b0c',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  })
  win.webContents.insertCSS(`.window-drag-region{-webkit-app-region:drag} .window-no-drag{-webkit-app-region:no-drag}`)
  win.once('ready-to-show', () => win.show())
  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    console.log(`[win:${key}:${level}] ${message} (${sourceId}:${line})`)
  })
  win.loadURL(url)
  if (key) secondaryWindows.set(key, win)
  win.on('closed', () => {
    if (key && secondaryWindows.get(key) === win) secondaryWindows.delete(key)
    if (key) postJson(sidecarPort, '/window-closed', { key }).catch(() => {})
  })
  console.log(`[window] opened key=${key} url=${url}`)

  if (process.env.EMULSION_CAPTURE_SECONDARY) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const img = await win.webContents.capturePage()
          require('fs').writeFileSync(process.env.EMULSION_CAPTURE_SECONDARY, img.toPNG())
          console.log('[capture] secondary saved', process.env.EMULSION_CAPTURE_SECONDARY)
        } catch (e) {
          console.error('[capture] secondary failed', e)
        }
      }, 7000)
    })
  }
}

// 把 Go 侧 FileFilter（displayName + "*.jpg;*.png" 形式 pattern）转成 Electron 的 filters。
function mapFilters(filters) {
  if (!Array.isArray(filters) || filters.length === 0) return undefined
  const out = []
  for (const f of filters) {
    const exts = String(f.pattern || '')
      .split(/[;,]/)
      .map((s) => s.trim())
      .map((s) => (s === '*.*' || s === '*' ? '*' : s.replace(/^\*?\./, '')))
      .filter(Boolean)
    if (exts.length) out.push({ name: f.displayName || 'Files', extensions: Array.from(new Set(exts)) })
  }
  return out.length ? out : undefined
}

async function handleNativeDialog(body) {
  const kind = body.kind
  const opts = body.options || {}
  const owner = BrowserWindow.getFocusedWindow() || mainWindow || undefined
  if (kind === 'openFile') {
    const result = await dialog.showOpenDialog(owner, {
      title: opts.title,
      defaultPath: opts.defaultDirectory || opts.defaultFilename,
      filters: mapFilters(opts.filters),
      properties: [opts.allowsMultipleSelection ? 'multiSelections' : null, opts.canChooseDirectories ? 'openDirectory' : 'openFile'].filter(Boolean),
    })
    if (result.canceled) return { canceled: true, paths: [] }
    return { canceled: false, paths: result.filePaths }
  }
  if (kind === 'saveFile') {
    const result = await dialog.showSaveDialog(owner, {
      title: opts.title,
      defaultPath: opts.defaultDirectory || opts.defaultFilename,
      filters: mapFilters(opts.filters),
    })
    if (result.canceled || !result.filePath) return { canceled: true, path: '' }
    return { canceled: false, path: result.filePath }
  }
  return { canceled: true }
}

// ── 非 Call 的 runtime 对象：由 Electron 原生实现 ─────────────────────────────
const ENV = {
  OS: process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'darwin' : 'linux',
  Arch: process.arch,
  Platform: `${process.platform}/${process.arch}`,
  BuildType: isDev ? 'dev' : 'production',
}

async function handleRuntime(object, method, args, win) {
  switch (object) {
    case 1: // Clipboard
      if (method === 0) {
        clipboard.writeText(String(args?.text ?? ''))
        return null
      }
      if (method === 1) return clipboard.readText()
      return null
    case 2: // Application
      return null
    case 3: // Events (Emit) — 同进程内事件由渲染层自行派发
      return null
    case 4: // ContextMenu
      return null
    case 5: // Dialog
      return handleDialog(method, args)
    case 6: // Window（作用于调用者所在的窗口）
      return handleWindow(method, args, win)
    case 7: // Screens
      return []
    case 8: // System
      if (method === 0) return nativeTheme.shouldUseDarkColors
      if (method === 1) return ENV
      if (method === 2) return { windows: true, darkMode: true }
      return null
    case 9: // Browser
      if (method === 0 && args?.url) await shell.openExternal(String(args.url))
      return null
    case 10: // CancelCall
      return null
    default:
      return null
  }
}

async function handleDialog(method, args) {
  const owner = BrowserWindow.getFocusedWindow() || mainWindow || undefined
  const opt = args || {}
  if (method === 0) {
    await dialog.showMessageBox(owner, { type: 'info', message: opt.title || '', detail: opt.message || '', buttons: (opt.buttons || ['OK']).map((b) => b.label || b) })
    return 'OK'
  }
  if (method === 1) {
    await dialog.showMessageBox(owner, { type: 'warning', message: opt.title || '', detail: opt.message || '' })
    return 'OK'
  }
  if (method === 2) {
    await dialog.showMessageBox(owner, { type: 'error', message: opt.title || '', detail: opt.message || '' })
    return 'OK'
  }
  if (method === 3) {
    const r = await dialog.showMessageBox(owner, { type: 'question', message: opt.title || '', detail: opt.message || '', buttons: ['Yes', 'No'] })
    return r.response === 0 ? 'Yes' : 'No'
  }
  if (method === 4) {
    const r = await handleNativeDialog({ kind: 'openFile', options: opt })
    return r.paths || []
  }
  if (method === 5) {
    const r = await handleNativeDialog({ kind: 'saveFile', options: opt })
    return r.path || ''
  }
  return null
}

function handleWindow(method, args, win) {
  const w = win && !win.isDestroyed() ? win : mainWindow
  if (!w) return null
  switch (method) {
    case 2: // Close
      w.close()
      return null
    case 5: // Focus
      w.focus()
      return null
    case 7: // Fullscreen
      w.setFullScreen(true)
      return null
    case 11: // Hide
      w.hide()
      return null
    case 13: // IsFullscreen
      return w.isFullScreen()
    case 14: // IsMaximised
      return w.isMaximized()
    case 15: // IsMinimised
      return w.isMinimized()
    case 16: // Maximise
      w.maximize()
      return null
    case 17: // Minimise
      w.minimize()
      return null
    case 23: // Restore
      if (w.isMinimized()) w.restore()
      return null
    case 34: // SetTitle
      if (args?.title) w.setTitle(String(args.title))
      return null
    case 36: // Show
      w.show()
      return null
    case 39: // ToggleMaximise
      if (w.isMaximized()) w.unmaximize()
      else w.maximize()
      return null
    case 41: // UnFullscreen
      w.setFullScreen(false)
      return null
    case 42: // UnMaximise
      w.unmaximize()
      return null
    default:
      return null
  }
}

// ── 启动 ─────────────────────────────────────────────────────────────────────
async function spawnSidecarAt(port) {
  const exe = sidecarExecutable()
  sidecarPort = port
  const args = ['-electron-rpc', `127.0.0.1:${sidecarPort}`, '-electron-callback', `http://127.0.0.1:${callbackPort}`]
  if (!isDev) {
    args.push('-electron-web-root', rendererWebRoot())
  }
  if (process.env.EMULSION_CONFIG) args.push('-config', process.env.EMULSION_CONFIG)
  if (process.env.EMULSION_AUTOMATION === '1') args.push('-automation')

  sidecar = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, EMULSION_CDP_PORT: String(CDP_PORT) } })
  sidecar.stdout.on('data', (d) => process.stdout.write(`[sidecar] ${d}`))
  sidecar.stderr.on('data', (d) => process.stderr.write(`[sidecar] ${d}`))
  sidecar.on('exit', (code) => {
    // 启动阶段（mainWindow 还没建）不弹框，交给 startSidecar 的重试逻辑处理。
    if (!quitting && mainWindow) {
      console.error(`[sidecar] exited with code ${code}`)
      dialog.showErrorBox('Emulsion 后端已退出', `Go sidecar 进程退出（code=${code}）。请查看控制台日志。`)
    }
  })
  await waitHealth(sidecarPort)
}

// 清掉上一次遗留的 sidecar（Electron 崩溃 / 终端被关时子进程可能没被回收）：它会占住固定端口
// 并持有本地库锁，导致新实例 ECONNREFUSED / 库被占用。只针对本工程自己的 emulsion-backend.exe。
function killStaleSidecars() {
  try {
    require('child_process').execSync('taskkill /F /IM emulsion-backend.exe', { stdio: 'ignore', windowsHide: true })
  } catch {
    // 没有残留进程时 taskkill 返回非 0，忽略
  }
}

async function startSidecar() {
  callbackPort = await getFreePort()
  await startCallbackServer()
  killStaleSidecars()
  await new Promise((r) => setTimeout(r, 300))

  if (isDev) {
    // 固定 47901：vite 的 server.proxy 把 /__* 同源转发给它，保持同源（fetch/<img> 都不跨域）。
    await spawnSidecarAt(47901)
    return
  }
  // 生产：优先固定端口（稳定 origin，localStorage 跨启动保留）；被占用再退随机端口。
  try {
    await spawnSidecarAt(PROD_PORT)
  } catch (e) {
    console.warn(`[sidecar] 固定端口 ${PROD_PORT} 启动失败，改用随机端口（本次 UI 状态可能不持久）`, e)
    try {
      if (sidecar && !sidecar.killed) sidecar.kill()
    } catch {}
    await spawnSidecarAt(await getFreePort())
  }
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

// 托盘「退出程序」：先让前端把未保存内容落盘（desktop:quit-requested），落完由前端调
// ConfirmAppQuit → Go → /quit；3 秒兜底强制退出。
function requestQuitFromFrontend() {
  broadcastEvent({ name: 'desktop:quit-requested', data: null })
  setTimeout(() => {
    if (!quitting) {
      quitting = true
      app.quit()
    }
  }, 3000)
}

function createTray() {
  try {
    const img = nativeImage.createFromPath(assetPath('tray.png'))
    tray = new Tray(img.isEmpty() ? nativeImage.createFromPath(assetPath('icon.png')) : img)
    tray.setToolTip('Emulsion — 点击显示主窗口')
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '显示主窗口', click: showMainWindow },
        { type: 'separator' },
        { label: '退出程序', click: requestQuitFromFrontend },
      ]),
    )
    tray.on('click', showMainWindow)
    tray.on('double-click', showMainWindow)
  } catch (e) {
    console.error('[tray] create failed', e)
  }
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    title: 'Emulsion',
    icon: assetPath('icon.png'),
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    frame: false,
    backgroundColor: '#0b0b0c',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      // 平台内嵌 pane 用 DOM 里的 <webview partition>（见 PlatformWebPane）。
      webviewTag: true,
    },
  })

  // 页面里的 <title> 会覆盖窗口标题（任务栏、Alt-Tab、悬浮提示都读它）。
  // 锁定为应用名，避免 document.title 变化把任务栏名字改回去。
  mainWindow.on('page-title-updated', (event) => {
    event.preventDefault()
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setTitle('Emulsion')
  })

  mainWindow.webContents.insertCSS(`
    .window-drag-region { -webkit-app-region: drag; }
    .window-no-drag { -webkit-app-region: no-drag; }
  `)

  // <webview> 安全加固：只允许我们自己的持久分区（persist:platform-*）+ http(s) 地址，
  // 并强制关掉 node/preload —— 否则内嵌的第三方页面就能拿到不该有的能力。
  mainWindow.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    const partition = String((params && params.partition) || '')
    const src = String((params && params.src) || '')
    let ok = partition.startsWith('persist:platform-')
    try {
      const u = new URL(src)
      ok = ok && (u.protocol === 'https:' || u.protocol === 'http:')
    } catch {
      ok = false
    }
    if (!ok) {
      console.warn('[webview] blocked attach', partition, src)
      event.preventDefault()
      return
    }
    delete webPreferences.preload
    webPreferences.nodeIntegration = false
    webPreferences.contextIsolation = true
    webPreferences.sandbox = true
  })

  mainWindow.once('ready-to-show', () => mainWindow && mainWindow.show())

  mainWindow.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    console.log(`[renderer:${level}] ${message} (${sourceId}:${line})`)
  })
  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
    console.error('[renderer] load failed', code, desc, url)
  })
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    console.error('[renderer] process gone', JSON.stringify(details))
  })

  if (isDev) {
    mainWindow.loadURL(DEV_URL)
    mainWindow.webContents.openDevTools({ mode: 'detach' })
  } else {
    mainWindow.loadURL(`http://127.0.0.1:${sidecarPort}/`)
  }

  mainWindow.webContents.once('did-finish-load', () => {
    if (process.env.EMULSION_INITIAL_HASH) {
      mainWindow.webContents
        .executeJavaScript(`location.hash = ${JSON.stringify(process.env.EMULSION_INITIAL_HASH)}`)
        .catch(() => {})
    }
    if (process.env.EMULSION_EVAL) {
      mainWindow.webContents
        .executeJavaScript(process.env.EMULSION_EVAL)
        .then((r) => console.log('[eval]', JSON.stringify(r)))
        .catch((e) => console.error('[eval] err', String(e && e.message ? e.message : e)))
    }
    // QA：EMULSION_QA_ROUTES="/a,/b,..." → 依次切路由并各截一张图（EMULSION_QA_OUT 前缀）。
    if (process.env.EMULSION_QA_ROUTES) {
      const routes = process.env.EMULSION_QA_ROUTES.split(',')
      const outPrefix = process.env.EMULSION_QA_OUT || path.join(__dirname, '..', '.tmp', 'qa')
      ;(async () => {
        await new Promise((r) => setTimeout(r, 4000))
        for (let i = 0; i < routes.length; i++) {
          const route = routes[i]
          await mainWindow.webContents.executeJavaScript(`location.hash = ${JSON.stringify(route)}`).catch(() => {})
          await new Promise((r) => setTimeout(r, 5000))
          try {
            const img = await mainWindow.webContents.capturePage()
            require('fs').writeFileSync(`${outPrefix}-${i}.png`, img.toPNG())
            console.log(`[qa] saved ${route} -> ${outPrefix}-${i}.png`)
          } catch (e) {
            console.error('[qa] capture failed', route, e)
          }
        }
        console.log('[qa] done')
      })()
    }
  })

  if (process.env.EMULSION_CAPTURE) {
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const img = await mainWindow.webContents.capturePage()
          require('fs').writeFileSync(process.env.EMULSION_CAPTURE, img.toPNG())
          console.log('[capture] saved', process.env.EMULSION_CAPTURE)
        } catch (e) {
          console.error('[capture] failed', e)
        }
      }, Number(process.env.EMULSION_CAPTURE_DELAY || 0) || 8000)
    })
  }

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  // 标题栏关闭按钮由前端调 Go 的 RequestClose；OS 级关闭（Alt+F4 / 任务栏）也走同一守卫。
  mainWindow.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    rpcCall(REQUEST_CLOSE_ID, []).catch(() => {})
    // 兜底：守卫链路若卡住，8 秒后强制退出，避免留下关不掉/退不出的窗口。
    setTimeout(() => {
      if (!quitting) {
        quitting = true
        app.quit()
      }
    }, 8000)
  })
}

app.on('window-all-closed', () => {
  quitting = true
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  quitting = true
  if (nativePopup) {
    try {
      nativePopup.closeAll()
    } catch {}
  }
  if (sidecar && !sidecar.killed) {
    try {
      sidecar.kill()
    } catch {}
  }
  if (callbackServer) {
    try {
      callbackServer.close()
    } catch {}
  }
  if (tray) {
    try {
      tray.destroy()
    } catch {}
    tray = null
  }
})

// IPC：渲染层 transport 的唯一入口
ipcMain.handle('emulsion:call', async (event, { object, method, windowName, args }) => {
  const callerWindow = BrowserWindow.fromWebContents(event.sender) || mainWindow
  if (object === 0) {
    const opts = args || {}
    const methodId = typeof opts.methodID === 'number' ? opts.methodID : Number(opts.methodID)
    const realArgs = Array.isArray(opts.args) ? opts.args : []
    return rpcCall(methodId, realArgs)
  }
  return handleRuntime(object, method, args, callerWindow)
})

ipcMain.handle('emulsion:env', async () => ENV)

// 原生弹层：浮层做成独立原生窗口，压在 contentView 里的平台网页之上（见 native-popup.cjs）。
// pageOrigin() 延迟读 sidecarPort，注册时机早于 startSidecar 也没问题（真正开窗时端口已就绪）。
nativePopup = registerNativePopup({
  pageUrlFor: (id) => `${pageOrigin()}/#/__native_popup__?id=${id}`,
})

// ── Electron 网页采集 ───────────────────────────────────────────────────────
// 网页在 <webview> 里，没有 WebView2 的采集通道。改为：右键媒体 → 主进程用该账号 session
//（带登录 cookie）下载到临时文件 → 交给 Go SavePlatformCapturedFile 入库到「采集箱」。
ipcMain.handle('emulsion:capture:set-enabled', (_e, enabled) => {
  captureEnabledInMain = Boolean(enabled)
  return true
})

// 渲染层在 webview dom-ready 后登记它的 webContents.id → 账号根键，供 new-tab 归组。
ipcMain.on('emulsion:pane:register', (_e, payload) => {
  try {
    const id = payload && payload.webContentsId
    const accountKey = String((payload && payload.accountKey) || '')
    if (id != null && accountKey) webviewAccounts.set(Number(id), accountKey)
  } catch {}
})

function suggestCaptureFilename(rawUrl, contentType) {
  let base = '素材'
  try {
    const u = new URL(rawUrl)
    const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '')
    if (last) base = last
  } catch {}
  let ext = path.extname(base)
  if (!ext) {
    const ct = String(contentType || '').toLowerCase().split(';')[0].trim()
    const map = {
      'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif',
      'image/avif': '.avif', 'image/svg+xml': '.svg', 'video/mp4': '.mp4', 'video/webm': '.webm',
      'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'audio/aac': '.aac', 'audio/wav': '.wav',
    }
    ext = map[ct] || ''
    if (!ext && ct.startsWith('image/')) ext = '.' + ct.slice(6)
    if (!ext && ct.startsWith('video/')) ext = '.' + ct.slice(6)
    if (!ext && ct.startsWith('audio/')) ext = '.' + ct.slice(6)
  }
  base = base.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 80) || '素材'
  if (!path.extname(base) && ext) base += ext
  return base
}

function captureTitleFor(url) {
  try {
    const u = new URL(url)
    const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '').replace(/\.[^.]+$/, '')
    if (last) return last
  } catch {}
  return '网页素材'
}

async function captureWebMedia(contents, info) {
  try {
    let res
    try {
      res = await contents.session.fetch(info.url, info.pageURL ? { headers: { Referer: info.pageURL } } : undefined)
    } catch {
      // 个别服务器拒绝自定义 Referer 头时退回默认请求。
      res = await contents.session.fetch(info.url)
    }
    if (!res.ok) throw new Error(`下载失败（HTTP ${res.status}）`)
    const buf = Buffer.from(await res.arrayBuffer())
    if (!buf.length) throw new Error('下载内容为空')
    const os = require('os')
    const fs = require('fs')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emulsion-capture-'))
    const name = suggestCaptureFilename(info.url, res.headers.get('content-type'))
    const tmp = path.join(dir, name)
    fs.writeFileSync(tmp, buf)
    const task = await rpcCall(SAVE_CAPTURED_FILE_ID, [{
      sourcePath: tmp,
      title: captureTitleFor(info.url),
      kind: info.kind,
      pageUrl: info.pageURL || '',
      suggestedName: name,
    }])
    console.log('[capture] saved', JSON.stringify(task))
  } catch (e) {
    const message = String((e && e.message) || e)
    console.error('[capture] failed', message)
    broadcastEvent({ name: 'platform-web:capture-error', data: { message } })
  }
}

async function saveWebviewMediaAs(contents, info) {
  try {
    const hostWin = BrowserWindow.fromWebContents(contents.hostWebContents || contents) || mainWindow
    const name = suggestCaptureFilename(info.url, '')
    const { canceled, filePath } = await dialog.showSaveDialog(hostWin, { defaultPath: name })
    if (canceled || !filePath) return
    let res
    try {
      res = await contents.session.fetch(info.url, info.pageURL ? { headers: { Referer: info.pageURL } } : undefined)
    } catch {
      res = await contents.session.fetch(info.url)
    }
    if (!res.ok) throw new Error(`下载失败（HTTP ${res.status}）`)
    const buf = Buffer.from(await res.arrayBuffer())
    require('fs').writeFileSync(filePath, buf)
  } catch (e) {
    broadcastEvent({ name: 'platform-web:capture-error', data: { message: String((e && e.message) || e) } })
  }
}

function cmText(zh, en) {
  return String(app.getLocale() || 'zh').toLowerCase().startsWith('zh') ? zh : en
}

// 内嵌 <webview> 的浏览器式右键菜单（Electron 不提供默认菜单，需宿主自己构建）。
// 依据点击上下文给出：后退/前进/刷新、链接、图片（复制/另存为/采集）、编辑（剪贴板）、
// 在浏览器打开当前页、开发期「检查元素」。
function handleWebviewContextMenu(contents, params) {
  const hostWin = BrowserWindow.fromWebContents(contents.hostWebContents || contents) || mainWindow
  if (!hostWin || hostWin.isDestroyed()) return
  const template = []

  try {
    const nav = contents.navigationHistory
    template.push({ label: cmText('后退', 'Back'), enabled: nav.canGoBack(), click: () => nav.goBack() })
    template.push({ label: cmText('前进', 'Forward'), enabled: nav.canGoForward(), click: () => nav.goForward() })
    template.push({ label: cmText('刷新', 'Reload'), click: () => contents.reload() })
  } catch {}
  template.push({ type: 'separator' })

  const linkURL = String(params.linkURL || '')
  if (linkURL) {
    template.push({ label: cmText('在新窗口打开链接', 'Open link in new window'), click: () => { void shell.openExternal(linkURL) } })
    template.push({ label: cmText('复制链接地址', 'Copy link address'), click: () => clipboard.writeText(linkURL) })
    template.push({ type: 'separator' })
  }

  const srcURL = String(params.srcURL || '')
  const kind =
    params.mediaType === 'image' ? 'image'
    : params.mediaType === 'video' ? 'video'
    : params.mediaType === 'audio' ? 'audio'
    : ''
  if (kind && /^https?:/i.test(srcURL)) {
    if (kind === 'image') {
      template.push({ label: cmText('复制图片', 'Copy image'), click: () => { try { contents.copyImageAt(params.x, params.y) } catch {} } })
      template.push({ label: cmText('图片另存为…', 'Save image as…'), click: () => { void saveWebviewMediaAs(contents, { url: srcURL, pageURL: params.pageURL }) } })
    }
    if (captureEnabledInMain) {
      const label = kind === 'image'
        ? cmText('采集图片到 Emulsion（采集箱）', 'Capture image to Emulsion (Inbox)')
        : cmText('采集素材到 Emulsion（采集箱）', 'Capture media to Emulsion (Inbox)')
      template.push({ label, click: () => { void captureWebMedia(contents, { url: srcURL, kind, pageURL: params.pageURL }) } })
    }
    template.push({ type: 'separator' })
  }

  if (params.isEditable) {
    const f = params.editFlags || {}
    template.push({ label: cmText('撤销', 'Undo'), enabled: !!f.canUndo, click: () => contents.undo() })
    template.push({ label: cmText('重做', 'Redo'), enabled: !!f.canRedo, click: () => contents.redo() })
    template.push({ type: 'separator' })
    template.push({ label: cmText('剪切', 'Cut'), enabled: !!f.canCut, click: () => contents.cut() })
    template.push({ label: cmText('复制', 'Copy'), enabled: !!f.canCopy, click: () => contents.copy() })
    template.push({ label: cmText('粘贴', 'Paste'), enabled: !!f.canPaste, click: () => contents.paste() })
    template.push({ label: cmText('全选', 'Select all'), enabled: !!f.canSelectAll, click: () => contents.selectAll() })
  } else if (String(params.selectionText || '').trim()) {
    template.push({ label: cmText('复制', 'Copy'), click: () => contents.copy() })
  }

  const pageURL = String(params.pageURL || '')
  if (pageURL) {
    template.push({ type: 'separator' })
    template.push({ label: cmText('在浏览器中打开当前页', 'Open page in browser'), click: () => { void shell.openExternal(pageURL) } })
  }
  if (!app.isPackaged) {
    template.push({ type: 'separator' })
    template.push({ label: cmText('检查元素', 'Inspect element'), click: () => { try { contents.inspectElement(params.x, params.y) } catch {} } })
  }

  Menu.buildFromTemplate(template).popup({ window: hostWin })
}

app.on('web-contents-created', (_event, contents) => {
  try {
    if (contents.getType() !== 'webview') return
    contents.on('context-menu', (_evt, params) => handleWebviewContextMenu(contents, params))
    contents.on('destroyed', () => webviewAccounts.delete(contents.id))
    // window.open / target=_blank：不弹无主原生窗口，改为在应用内开一个新页签。
    contents.setWindowOpenHandler(({ url }) => {
      const accountKey = webviewAccounts.get(contents.id) || ''
      if (accountKey && /^https?:/i.test(url)) {
        rpcCall(REGISTER_CHILD_PAGE_ID, [accountKey, url])
          .then((page) => {
            if (page && page.key && mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('emulsion:pane:open-tab', { page })
            }
          })
          .catch((e) => console.error('[pane] open child page failed', e))
        return { action: 'deny' }
      }
      // 没登记账号（极少见）：外部浏览器打开，避免留下无主窗口。
      if (/^https?:/i.test(url)) {
        try {
          void shell.openExternal(url)
        } catch {}
      }
      return { action: 'deny' }
    })
  } catch {}
})

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null)
    try {
      await startSidecar()
    } catch (e) {
      // sidecar 起不来时不要开一个会满屏 ECONNREFUSED 的窗口，直接报错退出。
      dialog.showErrorBox('无法启动 Emulsion 后端', String((e && e.message) || e))
      app.quit()
      return
    }
    createMainWindow()
    createTray()
  })
}
