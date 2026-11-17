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
          else if (req.url.startsWith('/platform-pane-nav')) {
            const e = platformPanes.get(String(body.key || ''))
            if (e) {
              try {
                if (body.action === 'back') e.view.webContents.navigationHistory.goBack()
                else if (body.action === 'forward') e.view.webContents.navigationHistory.goForward()
                else e.view.webContents.reload()
              } catch {}
            }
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

// ── 内嵌平台 pane（WebContentsView，盖在主窗口内容区上，替代 WebView2 子窗口）──
/** key → { view: WebContentsView, added: boolean } */
const platformPanes = new Map()

function paneAttach(spec) {
  if (!mainWindow || mainWindow.isDestroyed()) return
  const key = String(spec.key || '')
  const url = String(spec.url || '')
  if (!key) return
  let entry = platformPanes.get(key)
  if (!entry) {
    const view = new WebContentsView({
      webPreferences: {
        // 与登录窗口同一分区：内嵌 pane 复用该账号的登录态
        partition: `persist:platform-${key}`,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    entry = { view, added: false }
    platformPanes.set(key, entry)
    if (url) view.webContents.loadURL(url)
    console.log(`[pane] created key=${key} url=${url}`)
    if (process.env.EMULSION_CAPTURE_PANE) {
      view.webContents.once('did-finish-load', () => {
        setTimeout(async () => {
          try {
            const img = await view.webContents.capturePage()
            require('fs').writeFileSync(process.env.EMULSION_CAPTURE_PANE, img.toPNG())
            console.log('[pane] captured', process.env.EMULSION_CAPTURE_PANE)
          } catch (e) {
            console.error('[pane] capture failed', e)
          }
        }, 8000)
      })
    }
  }
  if (!entry.added) {
    mainWindow.contentView.addChildView(entry.view)
    entry.added = true
  }
  entry.view.setBounds({ x: spec.x | 0, y: spec.y | 0, width: Math.max(1, spec.w | 0), height: Math.max(1, spec.h | 0) })
  console.log(`[pane] attach key=${key} ${spec.x},${spec.y},${spec.w},${spec.h}`)
}

function paneBounds(spec) {
  const entry = platformPanes.get(String(spec.key || ''))
  if (entry && entry.added) {
    entry.view.setBounds({ x: spec.x | 0, y: spec.y | 0, width: Math.max(1, spec.w | 0), height: Math.max(1, spec.h | 0) })
  }
}

function paneVisible(spec) {
  const key = String(spec.key || '')
  const entry = platformPanes.get(key)
  if (!entry || !mainWindow || mainWindow.isDestroyed()) return
  if (spec.visible) {
    if (!entry.added) {
      mainWindow.contentView.addChildView(entry.view)
      entry.added = true
    }
  } else if (entry.added) {
    mainWindow.contentView.removeChildView(entry.view)
    entry.added = false
  }
}

function paneClose(key) {
  const entry = platformPanes.get(key)
  if (!entry) return
  try {
    if (entry.added && mainWindow && !mainWindow.isDestroyed()) mainWindow.contentView.removeChildView(entry.view)
  } catch {}
  try {
    entry.view.webContents.close()
  } catch {}
  platformPanes.delete(key)
  console.log(`[pane] closed key=${key}`)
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
    },
  })

  mainWindow.webContents.insertCSS(`
    .window-drag-region { -webkit-app-region: drag; }
    .window-no-drag { -webkit-app-region: no-drag; }
  `)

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
