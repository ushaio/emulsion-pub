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

const { app, BaseWindow, BrowserWindow, WebContentsView, ipcMain, clipboard, shell, dialog, nativeTheme, Menu, Tray, nativeImage, session, webContents } = require('electron')
const path = require('path')
const { handleWechatAccountRequest } = require('./wechat-account-request.cjs')
const { registerNativePopup } = require('./native-popup.cjs')
const { PlatformBrowserLibrary } = require('./platform-browser.cjs')
const { configureAppData } = require('./app-data.cjs')
const { createFileIconHandler } = require('./file-icons.cjs')
const { setWindowFullscreen } = require('./window-fullscreen.cjs')
const { enterImmersiveWindow, exitImmersiveWindow } = require('./immersive-window.cjs')
const { createDesktopWindow, windowContents, renderWindow } = require('./desktop-window.cjs')
const net = require('net')
const http = require('http')
const { spawn } = require('child_process')
const crypto = require('crypto')

const isDev = process.env.EMULSION_DEV === '1'
const DEV_URL = process.env.EMULSION_DEV_URL || 'http://127.0.0.1:5173'

// 本地 RPC 鉴权 token：每次启动随机生成，经 env 注入 Go sidecar；主进程发出的 RPC 请求带 Bearer。
// 目的是让 /rpc 不再是「本机任何进程都能调」的无鉴权接口（见 docs/SECURITY-REVIEW.md S2）。
const RPC_TOKEN = crypto.randomBytes(32).toString('hex')

// Windows 任务栏 / Alt-Tab / 悬浮提示里显示的应用名与分组标识。
// 不显式设置时，运行时可能沿用 Electron 默认名，且窗口标题会被页面 <title> 覆盖，
// 导致任务栏显示成旧名字。这里统一锁定为产品名 Emulsion。
app.setName('Emulsion')
configureAppData(app)
if (process.platform === 'win32') app.setAppUserModelId('gallery.mo.emulsion')

// 打包后（electron-builder）资源在 resources/ 下；开发时在后端同级目录。
// Windows 产物带 .exe，macOS/Linux 无扩展名。
function backendBinaryName() {
  return process.platform === 'win32' ? 'emulsion-backend.exe' : 'emulsion-backend'
}
function sidecarExecutable() {
  const name = backendBinaryName()
  if (app.isPackaged) return path.join(process.resourcesPath, 'backend', name)
  return path.join(__dirname, '..', 'backend', name)
}
function rendererWebRoot() {
  if (app.isPackaged) return path.join(process.resourcesPath, 'renderer', 'dist')
  return path.join(__dirname, '..', 'renderer', 'dist')
}

// 静态资源的缓存策略在 Go 侧（backend-src/electron_rpc.go）已经配对：
// assets/* 带内容哈希 → 长期缓存；index.html → no-cache/no-store。
// 这里只补一次升级迁移：老版本是在没有这些头的情况下写入的缓存，可能还留着旧
// index.html；版本号变了就清一次 HTTP 缓存，之后同一版本不再清。
async function clearStaleRendererCacheOnce() {
  const fs = require('fs')
  const version = app.getVersion()
  const marker = path.join(app.getPath('userData'), 'renderer-cache-version')
  let previous = ''
  try {
    previous = fs.readFileSync(marker, 'utf8').trim()
  } catch {}
  if (previous === version) return
  try {
    await session.defaultSession.clearCache()
  } catch (err) {
    console.warn('[cache] 清理旧版本渲染缓存失败', err)
  }
  try {
    fs.writeFileSync(marker, version)
  } catch (err) {
    console.warn('[cache] 写入渲染缓存版本标记失败', err)
  }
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
const RESTORE_PLATFORM_PAGES_ID = 3851729984
const CLOSE_PLATFORM_PAGE_ID = 3291283067
// FNV-1a-32("main.App.StartPlatformLogin") / PlacePlatformLoginWindow：用于把登录网页视图绑定到
// 「真正发起这次登录的那个渲染窗口」，而不是无脑挂到主窗口（否则从次级小窗发起时，视图会
// 以那个小窗的坐标被贴到主窗口左上角，出现「左上角一块内嵌网页」）。
const START_PLATFORM_LOGIN_ID = 1853472869
const PLACE_PLATFORM_LOGIN_WINDOW_ID = 3839236608

// 生产固定端口：保证页面 origin 稳定（否则每次随机端口 = 新 origin = localStorage 全丢，
// 引导「已进入」状态、偏好、缓存等跨启动就留不住）。dev 用另一个固定端口给 vite 代理。
const PROD_PORT = 47811
// 平台网页自动化（登录/发布/采集）已改走主进程「平台调试桥」（webContents.debugger），
// 不再对全局开启 remote-debugging-port（避免主渲染器被本地任意进程接管）。
// CDP_PORT 仅作为 ElectronDebugPort 的正值哨兵注入 Go，用于「平台实例是否就绪」的判定。
const CDP_PORT = 47812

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
const { isWechatPublishKey, registerWechatPublishGuest, getWechatPublishGuest } = require('./wechat-confirmation.cjs')
const platformCapture = require('./platform-capture.cjs')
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
      // agent: false = 每次现开一条连接，不复用 keep-alive 池。sidecar 是本地短连服务
      // （ReadTimeout 2 分钟、空闲即回收），而 Node 19 起 http.request 默认走 keep-alive
      // 的 globalAgent：池里躺着的旧连接被对端悄悄关掉后，请求会发到一条半死的 socket 上，
      // 于是拿到 200 + 空 body（JSON.parse('') 兜成 {}，调用方看到的结果就是「一堆空字段」）。
      // 低频调用（点格子查详情这种）最容易踩上，高频轮询反而一直用着刚建的连接。
      // RPC 本身是本机进程间调用，省下的 TCP 握手可以忽略。
      { agent: false, host: '127.0.0.1', port, path: urlPath, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': payload.length, Authorization: `Bearer ${RPC_TOKEN}` }, timeout: timeoutMs },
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
  // /rpc 成功时一定回 `{"result": ...}`（方法返回 nil 也是 result: null）。
  // 连 result 键都没有，说明这次响应是残缺的（典型是连接被对端提前关掉、body 为空），
  // 以前这里返回 null 会被序列化成 undefined，一路走到底就变成「详情字段全空」这种幽灵结果。
  if (!res || !Object.prototype.hasOwnProperty.call(res, 'result')) {
    const err = new Error(`sidecar 返回空响应（方法 ${methodId}），重试一次`)
    err.kind = 'EmptyResponse'
    throw err
  }
  return res.result
}

function pageOrigin() {
  return isDev ? DEV_URL : `http://127.0.0.1:${sidecarPort}`
}
// 判定某个 URL 是否属于应用自身 origin（生产是本地 sidecar 端口，dev 是 vite）。
function isAppOrigin(raw) {
  try {
    return new URL(raw).origin === new URL(pageOrigin()).origin
  } catch {
    return false
  }
}
function joinPageUrl(pathAndHash) {
  const p = String(pathAndHash || '/')
  return pageOrigin() + (p.startsWith('/') ? p : '/' + p)
}

// 应用窗口的全局文本选中策略：桌面 UI 默认不可选中，避免拖动卡片、点击标签时
// 带出选区。输入框、编辑器、正文和代码由 renderer/src/index.css 显式恢复。
const APP_TEXT_SELECTION_CSS = 'html, body { user-select: none; -webkit-user-select: none; }'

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
      windowContents(w).send('emulsion:event', evt)
    } catch {}
  }
}

platformCapture.configure({
  onStatusChange: (status) => broadcastEvent({ name: 'platform-web:capture', data: status }),
})

function startCallbackServer() {
  callbackServer = http.createServer((req, res) => {
    if (req.url === '/wechat-article') return handleWechatAccountRequest(req, res, RPC_TOKEN, resolvePlatformWebContents)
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
        if (req.url.startsWith('/platform-debug-targets')) {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: true, data: listPlatformDebugTargets() }))
          return
        }
        if (req.url.startsWith('/platform-debug-send')) {
          const body = JSON.parse(buf || '{}')
          try {
            const result = await platformDebugSend(String(body.key || ''), String(body.method || ''), body.params)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ ok: true, result }))
          } catch (e) {
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ ok: false, error: String(e && e.message ? e.message : e) }))
          }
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
        if (req.url.startsWith('/platform-visible')) {
          // 显示 / 隐藏某个平台网页窗口（公众号发表时把原生窗口藏起来，让 HTML 二维码弹窗可见）。
          const body = JSON.parse(buf || '{}')
          const key = String(body.key || '')
          const win = platformWindows.get(key)
          if (win && !win.isDestroyed()) {
            if (body.visible === false) win.hide()
            else win.show()
          }
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end('{"ok":true}')
          return
        }
        if (req.url.startsWith('/platform-close')) {
          const body = JSON.parse(buf || '{}')
          const key = String(body.key || '')
          closeLoginView(key)
          const win = platformWindows.get(key)
          if (win && !win.isDestroyed()) win.close()
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end('{"ok":true}')
          return
        }
        if (req.url.startsWith('/platform-login-place')) {
          const body = JSON.parse(buf || '{}')
          placePlatformLoginWindow(body)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end('{"ok":true}')
          return
        }
        if (req.url.startsWith('/platform-cookies')) {
          // 免开窗读取某账号持久化分区的 cookie（Go 侧据此判定登录态）。
          const body = JSON.parse(buf || '{}')
          const key = String(body.key || '')
          try {
            const ses = session.fromPartition(`persist:platform-${key}`)
            const list = await ses.cookies.get({})
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ ok: true, cookies: list.map((c) => ({ name: c.name, value: c.value, domain: c.domain })) }))
          } catch (e) {
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ ok: false, error: String(e && e.message ? e.message : e) }))
          }
          return
        }
        if (req.url.startsWith('/platform-fetch')) {
          // 用某账号持久化分区的 session 发一次请求：cookie 由 session 按域名/路径精确附带，
          // 避免自拼 Cookie 头把别的子域副本带上（微博 SUB 有 .weibo.com/.weibo.cn/.sina.com.cn 多份）。
          const body = JSON.parse(buf || '{}')
          const key = String(body.key || '')
          const url = String(body.url || '')
          const headers = body.headers && typeof body.headers === 'object' ? body.headers : {}
          try {
            const ses = session.fromPartition(`persist:platform-${key}`)
            const resp = await ses.fetch(url, { method: String(body.method || 'GET'), headers, credentials: 'include' })
            const text = await resp.text()
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ ok: true, status: resp.status, body: text }))
          } catch (e) {
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ ok: false, error: String(e && e.message ? e.message : e) }))
          }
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
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.hide()
          }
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
/** 登录网页视图：key → { view: WebContentsView, win: BrowserWindow }（挂在发起登录的那个窗口里，按弹窗「洞」摆位）。 */
const loginViews = new Map()
/** accountId → 发起登录的 BrowserWindow（从 StartPlatformLogin 的 IPC 调用方记录，供开窗时正确挂载）。 */
const loginOwnerByAccount = new Map()
/** sessionId → accountId（从 StartPlatformLogin 结果记录，供 PlacePlatformLoginWindow 校正挂载窗口）。 */
const loginAccountBySession = new Map()
/** accountId → loginViews 的 key（Adopt 时按账号找到视图）。 */
const loginKeyByAccount = new Map()
/** 登录窗口的「洞」矩形可能先于窗口创建到达（Go 开窗与前端摆位是两条异步链路），先暂存，窗口一建好就套用。 */
const pendingLoginPlacement = new Map()
/**
 * AI 对话卡片（内联在消息流里）发来的显式登录视图矩形：accountId → { x, y, w, h }。
 * 登录视图可能还没建好就先到了摆位请求，先记在这里，openLoginView 建好时直接套用。
 * 有显式矩形的视图按它摆；没有（账号页 / 发布矩阵的登录弹窗）仍用居中固定几何（computeLoginHole）。
 */
const aiLoginRects = new Map()

// ── 平台网页调试桥（S1 方案 B）─────────────────────────────────────────────
// Go 侧不再连全局 CDP 端口，而是经 -electron-callback 调用这里，由主进程对该 key 对应的
// 平台 webContents 用 webContents.debugger 执行 CDP 方法（只限平台视图，主渲染器不暴露）。
function resolvePlatformWebContents(key) {
  if (isWechatPublishKey(key)) return getWechatPublishGuest(key)
  const lv = loginViews.get(key)
  if (lv && lv.view && !lv.view.webContents.isDestroyed()) return lv.view.webContents
  const win = platformWindows.get(key)
  if (win && !win.isDestroyed()) return win.webContents
  for (const [id, accKey] of webviewAccounts) {
    if (accKey === key) {
      const wc = webContents.fromId(Number(id))
      if (wc && !wc.isDestroyed()) return wc
    }
  }
  return null
}

function listPlatformDebugTargets() {
  const keys = new Set()
  for (const k of loginViews.keys()) keys.add(k)
  for (const k of platformWindows.keys()) keys.add(k)
  for (const accKey of webviewAccounts.values()) keys.add(accKey)
  const out = []
  for (const key of keys) {
    const wc = resolvePlatformWebContents(key)
    if (!wc) continue
    let url = ''
    let title = ''
    try { url = wc.getURL() } catch {}
    try { title = wc.getTitle() } catch {}
    out.push({ key, id: key, type: 'page', title, url })
  }
  return out
}

async function platformDebugSend(key, method, params) {
  const wc = resolvePlatformWebContents(key)
  if (!wc) throw new Error(`平台网页不存在或已关闭: ${key}`)
  platformCapture.track(key, wc, 'debug')
  if (!wc.debugger.isAttached()) wc.debugger.attach('1.3')
  return await wc.debugger.sendCommand(method, params || {})
}

// ── 内嵌平台 pane ──
// 现在用 DOM 里的 <webview partition=...> 渲染（见 renderer/src/components/wechat-web/PlatformWebPane.tsx）：
// 网页回到 DOM 层，应用自己的下拉/弹窗/Popover/Toast 才能浮在它上面。
// 主进程不再创建 WebContentsView 原生表面；下面同名函数保留成 no-op，因为 Go 侧仍会调用
// Attach/Bounds/Visible/Close 做「已打开网页」列表与登录检测的登记。若将来要回退
// WebContentsView 方案，把本段恢复成创建 view 的实现即可。
function paneAttach(spec) {
  getPlatformBrowserLibrary().track({ key: spec.key, accountKey: spec.key, url: spec.url, title: '' })
  console.log(`[pane] webview-mode: attach key=${String(spec && spec.key)} (no native surface)`)
}

function paneBounds() {}

function paneVisible() {}

function paneClose(key) {
  console.log(`[pane] webview-mode: close key=${String(key)}`)
}

// 退出账号：清空该账号 persist 分区的 cookie / localStorage / cache（webview 版没有 WebView2 profile）。
async function paneClear(key) {
  getPlatformBrowserLibrary().forgetAccount(key)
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
  // 登录网页走「主窗口内的 WebContentsView」，不是独立顶层窗口。
  if (spec.login) {
    openLoginView(key, spec)
    return
  }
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
  // 平台网页里的 window.open / target=_blank 同样不新开 Electron 窗口：在当前窗口内导航。
  // （登录窗口用的是 WebContentsView，handler 见 openLoginView。）
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      try { void win.loadURL(url) } catch {}
    }
    return { action: 'deny' }
  })
  win.once('ready-to-show', () => win.show())
  win.loadURL(String(spec.url))
  platformWindows.set(key, win)
  platformCapture.track(key, win.webContents, 'window')
  win.on('closed', () => {
    if (platformWindows.get(key) === win) platformWindows.delete(key)
  })
  console.log(`[platform] opened key=${key} login=false url=${spec.url}`)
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

// 登录网页：用 WebContentsView 挂在主窗口里（不是独立顶层窗口），再按登录弹窗的「洞」摆位。
//
// 为什么不是独立 BrowserWindow：那样在用户眼里就是「又开了一个窗口」，跟弹窗卡片是分离的。
// WebContentsView 是主窗口 contentView 的子视图，跟着主窗口走、不会跑到桌面别处，视觉上就
// 落在弹窗卡片内部。它的 webContents 是普通 page target，Go 的登录检测（按平台域名挑 CDP
// target、读 cookie）完全不用改。
//
// 注意：WebContentsView 是原生合成层、永远盖在同窗口 HTML 之上，所以只精确覆盖「洞」区域；
// 卡片标题 / 状态行 / 底部按钮都在洞外，照常可见可点。
function loginAccountIdFromKey(key) {
  const i = key.indexOf('#')
  return i >= 0 ? key.slice(i + 1) : ''
}

// 登录弹窗的固定几何（与 PlatformLoginDialog 的 className 对齐）：
//   DialogContent: h-[min(780px,86vh)] w-[min(1080px,92vw)] p-0 gap-0
//   header h-12(48) + footer h-11(44) + 中间 flex-1「洞」
// 直接用「发起窗口」的内容区尺寸算「洞」矩形，不依赖渲染层量出来的坐标——窗口缩放、从次级
// 窗口发起都能对齐；渲染层的 rAF 在后台/拖拽缩放时可能掉帧，会让视图卡在旧的尺寸/位置。
function computeLoginHole(win) {
  const [W, H] = win.getContentSize()
  const cardW = Math.min(1080, Math.round(0.92 * W))
  const cardH = Math.min(780, Math.round(0.86 * H))
  const cardX = Math.round((W - cardW) / 2)
  const cardY = Math.round((H - cardH) / 2)
  const HEADER = 48
  const FOOTER = 44
  return { x: cardX, y: cardY + HEADER, width: Math.max(1, cardW), height: Math.max(1, cardH - HEADER - FOOTER) }
}

function applyLoginHole(entry) {
  if (!entry || entry.view.webContents.isDestroyed() || !entry.win || entry.win.isDestroyed()) return
  const [W, H] = entry.win.getContentSize()
  if (W < 100 || H < 100) return
  // AI 对话卡片发来的显式矩形（内联在消息流里的「洞」）：按它摆；滚出窗口 / 切走对话时整块隐藏。
  if (entry.explicitRect) {
    const r = entry.explicitRect
    if (r.hidden || r.x + r.w <= 0 || r.y + r.h <= 0 || r.x >= W || r.y >= H) {
      // 只把 bounds 挪到窗口外不够稳（实测 WebContentsView 的负坐标/1px 尺寸会被系统钳回原处，
      // 原生层继续盖在别的对话上）：隐藏一律走 setVisible(false)。
      entry.view.setVisible(false)
      return
    }
    entry.view.setVisible(true)
    entry.view.setBounds({
      x: Math.round(r.x),
      y: Math.round(r.y),
      width: Math.max(1, Math.round(r.w)),
      height: Math.max(1, Math.round(r.h)),
    })
    return
  }
  entry.view.setVisible(true)
  entry.view.setBounds(computeLoginHole(entry.win))
}

function openLoginView(key, spec) {
  const accountId = loginAccountIdFromKey(key)
  // 优先挂到「发起这次登录的窗口」：从 StartPlatformLogin 的 IPC 调用方记录；未知时退回当前焦点窗口 / 主窗口。
  const owner = (accountId && loginOwnerByAccount.get(accountId)) || BaseWindow.getFocusedWindow() || mainWindow
  if (!owner || owner.isDestroyed()) return
  const existing = loginViews.get(key)
  if (existing && !existing.view.webContents.isDestroyed()) {
    if (spec.url) existing.view.webContents.loadURL(String(spec.url))
    rebindLoginView(existing, owner)
    return
  }
  const view = new WebContentsView({
    webPreferences: {
      // 与账号 pane 同一持久分区：登录拿到的 cookie，该账号后续的内嵌网页直接复用。
      partition: `persist:platform-${key}`,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  // 登录页里的 window.open / target=_blank 一律在当前登录视图内导航，绝不新开 Electron 窗口。
  // 微博首页的「登录/注册」、passport 的第三方/扫码登录都会 window.open；没有这个 handler 时
  // Electron 默认会真的建一个 BrowserWindow，看起来就是「又弹出了一个新的 Electron 窗口」。
  view.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      try { void view.webContents.loadURL(url) } catch {}
    }
    return { action: 'deny' }
  })
  owner.contentView.addChildView(view)
  view.setVisible(false)
  view.setBounds({ x: -10000, y: -10000, width: 100, height: 100 })
  view.webContents.loadURL(String(spec.url))
  const entry = { view, win: owner, key, onResize: null }
  // AI 对话卡片先到的摆位矩形：直接用它，别先按弹窗的居中几何闪一下再跳到卡片里。
  if (accountId && aiLoginRects.has(accountId)) entry.explicitRect = aiLoginRects.get(accountId)
  loginViews.set(key, entry)
  platformCapture.track(key, view.webContents, 'login')
  if (accountId) loginKeyByAccount.set(accountId, key)
  view.webContents.on('destroyed', () => {
    if ((loginViews.get(key) || {}).view === view) loginViews.delete(key)
  })
  // 立刻按发起窗口算好的「洞」摆好，并跟随窗口缩放重算（原生层驱动，不依赖渲染层 rAF）。
  applyLoginHole(entry)
  entry.onResize = () => { if (loginViews.get(key) === entry) applyLoginHole(entry) }
  owner.on('resize', entry.onResize)
  console.log(`[platform] opened key=${key} login=true url=${spec.url} owner=${owner.id}`)
}

// 把登录视图迁到新窗口（caller window 变了时），并重算「洞」。
function rebindLoginView(entry, win) {
  if (!win || win.isDestroyed() || entry.win === win) return
  const old = entry.win
  try { if (old && !old.isDestroyed() && entry.onResize) old.removeListener('resize', entry.onResize) } catch {}
  try { if (old && !old.isDestroyed()) old.contentView.removeChildView(entry.view) } catch {}
  try { win.contentView.addChildView(entry.view) } catch {}
  entry.win = win
  entry.onResize = () => { if (loginViews.get(entry.key) === entry) applyLoginHole(entry) }
  win.on('resize', entry.onResize)
  applyLoginHole(entry)
}

// 前端每次「洞」变化都会调；Electron 下直接用发起窗口的固定几何重算，忽略前端传来的坐标
// （原生层自算，窗口缩放/多窗口都稳；前端坐标只在 Wails 版用）。
function placePlatformLoginWindow(spec) {
  const key = String((spec && spec.key) || '')
  const entry = loginViews.get(key)
  if (!entry || entry.view.webContents.isDestroyed()) return
  applyLoginHole(entry)
}

// 根据 PlacePlatformLoginWindow 的 IPC 调用方校正视图挂载窗口：谁调用就挂到谁的 contentView。
// 解决「从次级小窗发起登录、视图却贴到主窗口左上角」——渲染层矩形是相对调用方窗口的。
function adoptLoginView(sessionId, win) {
  if (!win || win.isDestroyed() || !sessionId) return
  const accountId = loginAccountBySession.get(sessionId)
  if (!accountId) return
  const key = loginKeyByAccount.get(accountId)
  if (!key) return
  const entry = loginViews.get(key)
  if (!entry || entry.view.webContents.isDestroyed()) return
  rebindLoginView(entry, win)
}

// 关闭并销毁某个登录网页视图（取消 / 成功 / 超时都会走到这里）。
function closeLoginView(key) {
  const entry = loginViews.get(key)
  loginViews.delete(key)
  pendingLoginPlacement.delete(key)
  if (!entry) return
  const accountId = loginAccountIdFromKey(key)
  if (accountId) {
    loginKeyByAccount.delete(accountId)
    aiLoginRects.delete(accountId)
  }
  try { if (entry.win && !entry.win.isDestroyed() && entry.onResize) entry.win.removeListener('resize', entry.onResize) } catch {}
  try { if (entry.win && !entry.win.isDestroyed()) entry.win.contentView.removeChildView(entry.view) } catch {}
  try { if (!entry.view.webContents.isDestroyed()) entry.view.webContents.close() } catch {}
}

function guardPlatformWebviews(contents) {
  // <webview> 安全加固：只允许我们自己的持久分区（persist:platform-*）+ http(s) 地址，
  // 并强制关掉 node/preload —— 否则内嵌的第三方页面就能拿到不该有的能力。
  contents.on('will-attach-webview', (event, webPreferences, params) => {
    const partition = String((params && params.partition) || '')
    const src = String((params && params.src) || '')
    let ok = isAppOrigin(contents.getURL()) && partition.startsWith('persist:platform-')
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
}

// 打开/聚焦 Go 侧请求的次级窗口（菜单窗口、存储源表单窗口）。
function openSecondaryWindow(spec) {
  const key = String(spec.key || '')
  const url = joinPageUrl(spec.url || '/')
  const existing = key ? secondaryWindows.get(key) : null
  if (existing && !existing.isDestroyed()) {
    windowContents(existing).loadURL(url)
    if (existing.isMinimized()) existing.restore()
    existing.show()
    existing.focus()
    return
  }
  const accountWindow = /^menu:\/(?:accounts|publish-assistant)(?:\?|$)/.test(key)
  const win = createDesktopWindow({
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
      webviewTag: accountWindow,
    },
  })
  if (accountWindow) guardPlatformWebviews(windowContents(win))
  windowContents(win).once('did-finish-load', () => { if (!win.isDestroyed()) win.show() })
  windowContents(win).on('console-message', (_e, level, message, line, sourceId) => {
    console.log(`[win:${key}:${level}] ${message} (${sourceId}:${line})`)
  })
  windowContents(win).loadURL(url)
  if (key) secondaryWindows.set(key, win)
  win.on('closed', () => {
    if (key && secondaryWindows.get(key) === win) secondaryWindows.delete(key)
    if (key) postJson(sidecarPort, '/window-closed', { key }).catch(() => {})
  })
  console.log(`[window] opened key=${key} url=${url}`)

  if (process.env.EMULSION_CAPTURE_SECONDARY) {
    windowContents(win).once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const img = await windowContents(win).capturePage()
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
  const owner = BaseWindow.getFocusedWindow() || mainWindow || undefined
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
      // 只放行 http/https，避免 file:// 等 scheme 被用来拉起本地程序。
      if (method === 0 && typeof args?.url === 'string' && /^https?:\/\//i.test(args.url)) {
        try { await shell.openExternal(args.url) } catch {}
      }
      return null
    case 10: // CancelCall
      return null
    default:
      return null
  }
}

async function handleDialog(method, args) {
  const owner = BaseWindow.getFocusedWindow() || mainWindow || undefined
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
      return setWindowFullscreen(w, true)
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
      return setWindowFullscreen(w, false)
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

  sidecar = spawn(exe, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    // EMULSION_ELECTRON_BINARY：应用自带的那份 Electron 可执行文件。它同时就是一份
    // Node（带 ELECTRON_RUN_AS_NODE=1 启动），Go 侧解析 Node 运行时优先用它，
    // 于是插件宿主 / 人脸 / embedding / Mastra 都不再依赖用户机器上另装的 Node。
    env: { ...process.env, EMULSION_CDP_PORT: String(CDP_PORT), EMULSION_RPC_TOKEN: RPC_TOKEN, EMULSION_ELECTRON_BINARY: process.execPath },
  })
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
  // 只有 Windows 用 taskkill 按映像名清理；macOS/Linux 依赖进程退出信号与端口占用回退，
  // 不能用 pkill -f（会误杀同名的其它进程）。
  if (process.platform !== 'win32') return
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
  mainWindow = createDesktopWindow({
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

  // 主窗口只允许在应用自身 origin 内导航；外链交系统浏览器（仅 http/https），避免 preload 桥暴露给外部站点。
  const mainWc = windowContents(mainWindow)
  mainWc.on('will-navigate', (event, url) => {
    if (isAppOrigin(url)) return
    event.preventDefault()
    if (/^https?:\/\//i.test(url)) {
      try { void shell.openExternal(url) } catch {}
    }
  })
  mainWc.on('will-redirect', (event, url) => {
    if (!isAppOrigin(url)) event.preventDefault()
  })
  mainWc.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      try { void shell.openExternal(url) } catch {}
    }
    return { action: 'deny' }
  })
  // 拒绝高危网页权限；其余放行，避免影响正常功能。
  const deniedPermissions = new Set([
    'media', 'geolocation', 'midi', 'midiSysex', 'hid', 'serial', 'usb',
    'display-capture', 'speaker-selection', 'idle-detection',
  ])
  try {
    mainWc.session.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(!deniedPermissions.has(permission))
    })
    mainWc.session.setPermissionCheckHandler((_wc, permission) => !deniedPermissions.has(permission))
  } catch (e) {
    console.warn('[security] permission handler 设置失败', e)
  }

  // 页面里的 <title> 会覆盖窗口标题（任务栏、Alt-Tab、悬浮提示都读它）。
  // 锁定为应用名，避免 document.title 变化把任务栏名字改回去。
  windowContents(mainWindow).on('page-title-updated', (event) => {
    event.preventDefault()
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setTitle('Emulsion')
  })

  guardPlatformWebviews(mainWc)

  windowContents(mainWindow).once('did-finish-load', () => mainWindow && mainWindow.show())

  windowContents(mainWindow).on('console-message', (_e, level, message, line, sourceId) => {
    console.log(`[renderer:${level}] ${message} (${sourceId}:${line})`)
  })
  windowContents(mainWindow).on('did-fail-load', (_e, code, desc, url) => {
    console.error('[renderer] load failed', code, desc, url)
  })
  windowContents(mainWindow).on('render-process-gone', (_e, details) => {
    console.error('[renderer] process gone', JSON.stringify(details))
  })

  if (isDev) {
    windowContents(mainWindow).loadURL(DEV_URL)
    windowContents(mainWindow).openDevTools({ mode: 'detach' })
  } else {
    windowContents(mainWindow).loadURL(`http://127.0.0.1:${sidecarPort}/`)
  }

  windowContents(mainWindow).once('did-finish-load', () => {
    if (process.env.EMULSION_INITIAL_HASH) {
      windowContents(mainWindow)
        .executeJavaScript(`location.hash = ${JSON.stringify(process.env.EMULSION_INITIAL_HASH)}`)
        .catch(() => {})
    }
    if (process.env.EMULSION_EVAL) {
      windowContents(mainWindow)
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
          await windowContents(mainWindow).executeJavaScript(`location.hash = ${JSON.stringify(route)}`).catch(() => {})
          await new Promise((r) => setTimeout(r, 5000))
          try {
            const img = await windowContents(mainWindow).capturePage()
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
    windowContents(mainWindow).once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const img = await windowContents(mainWindow).capturePage()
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
// 只接受「应用自身 origin」的 frame 发来的调用，避免被导航出去的外部页面借 preload 桥调后端。
function isTrustedSender(event) {
  const url = event.senderFrame && event.senderFrame.url
  return typeof url === 'string' && isAppOrigin(url)
}
ipcMain.handle('emulsion:call', async (event, payload) => {
  if (!isTrustedSender(event)) {
    console.warn('[security] 拒绝来自非应用源的 IPC 调用')
    throw new Error('untrusted sender')
  }
  const { object, method, windowName, args } = payload || {}
  const callerWindow = renderWindow(event.sender) || mainWindow
  if (object === 0) {
    const opts = args || {}
    const methodId = typeof opts.methodID === 'number' ? opts.methodID : Number(opts.methodID)
    const realArgs = Array.isArray(opts.args) ? opts.args : []
    // 摆位调用方就是发起登录的那个窗口：先据此把登录网页视图挂到正确窗口，再转发给 Go。
    if (methodId === PLACE_PLATFORM_LOGIN_WINDOW_ID && realArgs[0] != null) {
      adoptLoginView(String(realArgs[0]), callerWindow)
    }
    const result = await rpcCall(methodId, realArgs)
    if (methodId === CLOSE_PLATFORM_PAGE_ID) getPlatformBrowserLibrary().close(String(realArgs[0]))
    // 记录发起登录的窗口（accountId/sessionId → window），供 /platform 开窗时直接挂对窗口。
    if (methodId === START_PLATFORM_LOGIN_ID && result && result.accountId) {
      loginOwnerByAccount.set(String(result.accountId), callerWindow)
      if (result.sessionId) loginAccountBySession.set(String(result.sessionId), String(result.accountId))
    }
    return result
  }
  return handleRuntime(object, method, args, callerWindow)
})

// AI 对话卡片（内联在消息流里的登录卡片）摆位：卡片的位置由渲染层量好（CSS px，相对窗口内容区），
// 这里按显式矩形 setBounds —— 与弹窗的居中固定几何（computeLoginHole）分开，卡片随消息滚动而移动。
ipcMain.on('emulsion:platform-login:place', (event, payload) => {
  if (!isTrustedSender(event)) return
  const sessionId = String((payload && payload.sessionId) || '')
  const accountId = sessionId ? loginAccountBySession.get(sessionId) : ''
  if (!accountId) return
  const hidden = Boolean(payload && payload.hidden)
  const rect = {
    x: Math.round(Number(payload && payload.x) || 0),
    y: Math.round(Number(payload && payload.y) || 0),
    w: Math.max(1, Math.round(Number(payload && payload.w) || 0)),
    h: Math.max(1, Math.round(Number(payload && payload.h) || 0)),
    hidden,
  }
  if (!hidden && (rect.w < 2 || rect.h < 2)) return
  if (!hidden) aiLoginRects.set(accountId, rect)
  const key = loginKeyByAccount.get(accountId)
  const entry = key ? loginViews.get(key) : null
  if (!entry || entry.view.webContents.isDestroyed()) return
  if (!hidden) {
    const win = renderWindow(event.sender)
    if (win) rebindLoginView(entry, win)
  }
  entry.explicitRect = rect
  applyLoginHole(entry)
})

ipcMain.handle('emulsion:env', async (event) => {
  if (!isTrustedSender(event)) throw new Error('untrusted sender')
  return ENV
})

for (const [action, handler] of Object.entries({ enter: enterImmersiveWindow, exit: exitImmersiveWindow })) {
  ipcMain.handle(`emulsion:immersive:${action}`, (event) => {
    if (!isTrustedSender(event) || event.senderFrame !== event.sender.mainFrame) throw new Error('untrusted sender')
    const window = renderWindow(event.sender)
    if (!window || window.isDestroyed()) throw new Error('Window is closed')
    return handler(event.sender)
  })
}

ipcMain.handle('emulsion:library:file-icon', createFileIconHandler({
  isTrusted: (event) => isTrustedSender(event) && event.senderFrame === event.sender.mainFrame,
  getSnapshot: () => rpcCall(697229633, []),
  originalPaths: (ids) => rpcCall(1615214315, [ids]),
  getFileIcon: (filePath, options) => app.getFileIcon(filePath, options),
}))

// 原生弹层：浮层做成独立原生窗口，压在 contentView 里的平台网页之上（见 native-popup.cjs）。
// pageOrigin() 延迟读 sidecarPort，注册时机早于 startSidecar 也没问题（真正开窗时端口已就绪）。
nativePopup = registerNativePopup({
  pageUrlFor: (id) => `${pageOrigin()}/#/__native_popup__?id=${id}`,
  isTrusted: (event) => isTrustedSender(event),
  ownerFor: renderWindow,
})

// ── Electron 网页采集 ───────────────────────────────────────────────────────
// 网页在 <webview> 里，没有 WebView2 的采集通道。改为：右键媒体 → 主进程用该账号 session
//（带登录 cookie）下载到临时文件 → 交给 Go SavePlatformCapturedFile 入库到「采集箱」。
ipcMain.handle('emulsion:capture:set-enabled', (event, enabled) => {
  if (!isTrustedSender(event)) return false
  captureEnabledInMain = Boolean(enabled)
  return true
})

for (const action of ['status', 'start', 'stop', 'export']) {
  ipcMain.handle(`emulsion:platform-capture:${action}`, async (event) => {
    if (!isTrustedSender(event)) throw new Error('untrusted sender')
    if (action === 'status') return platformCapture.status()
    if (action === 'start') return platformCapture.start()
    if (action === 'stop') return platformCapture.stop()
    return platformCapture.exportLast()
  })
}

// 渲染层在 webview dom-ready 后登记它的 webContents.id → 账号根键，供 new-tab 归组。
let platformBrowserLibrary
const webviewPageKeys = new Map()

function getPlatformBrowserLibrary() {
  if (!platformBrowserLibrary) {
    platformBrowserLibrary = new PlatformBrowserLibrary(path.join(app.getPath('userData'), 'platform-browser.json'), (snapshot) => {
      for (const contents of webContents.getAllWebContents()) {
        if (isAppOrigin(contents.getURL())) contents.send('emulsion:pane:library-changed', snapshot)
      }
    })
  }
  return platformBrowserLibrary
}

function updatePlatformGuest(contents) {
  const key = webviewPageKeys.get(contents.id)
  if (!key) return
  const url = contents.getURL()
  if (!/^https?:\/\//i.test(url)) return
  try {
    getPlatformBrowserLibrary().update(key, url, contents.getTitle())
  } catch (error) {
    broadcastEvent({ name: 'platform-web:pages-changed', data: { kind: 'error', message: String(error.message || error) } })
  }
}

for (const action of ['library', 'toggle-bookmark', 'remove-bookmark', 'restore', 'open-bookmark']) {
  ipcMain.handle(`emulsion:pane:${action}`, async (event, value) => {
    if (!isTrustedSender(event)) throw new Error('untrusted sender')
    const library = getPlatformBrowserLibrary()
    const open = (pages) => rpcCall(RESTORE_PLATFORM_PAGES_ID, [pages])
    if (action === 'restore') return library.restore(open)
    if (action === 'open-bookmark') return library.openBookmark(String(value), open)
    if (action === 'toggle-bookmark') library.toggleBookmark(String(value))
    if (action === 'remove-bookmark') library.removeBookmark(String(value))
    return library.snapshot()
  })
}

ipcMain.on('emulsion:pane:register', (event, payload) => {
  if (!isTrustedSender(event)) return
  try {
    const id = payload && payload.webContentsId
    const key = String((payload && payload.instanceKey) || '')
    const guest = webContents.fromId(Number(id))
    if (!key || !guest || guest.getType() !== 'webview' || guest.hostWebContents !== event.sender) return
    const accountKey = key.split('/')[0]
    if (guest.session !== session.fromPartition(`persist:platform-${accountKey}`)) return
    platformCapture.track(key, guest, isWechatPublishKey(key) ? 'publish' : 'pane')
    if (isWechatPublishKey(key)) {
      registerWechatPublishGuest(key, guest)
      return
    }
    webviewAccounts.set(Number(id), accountKey)
    webviewPageKeys.set(Number(id), key)
    const library = getPlatformBrowserLibrary()
    if (/^https?:\/\//i.test(guest.getURL())) library.track({ key, accountKey, url: guest.getURL(), title: guest.getTitle() })
    updatePlatformGuest(guest)
  } catch (error) {
    broadcastEvent({ name: 'platform-web:pages-changed', data: { kind: 'error', message: String(error.message || error) } })
  }
})

// 只用于诊断捕获的内嵌页（例如右侧文章只读视图）：不参与平台页签登记与 CDP target 解析。
ipcMain.on('emulsion:platform-capture:track', (event, payload) => {
  if (!isTrustedSender(event)) return
  try {
    const id = payload && payload.webContentsId
    const key = String((payload && payload.instanceKey) || '')
    const kind = String((payload && payload.kind) || 'webview')
    const guest = webContents.fromId(Number(id))
    if (!key || !guest || guest.getType() !== 'webview' || guest.hostWebContents !== event.sender) return
    platformCapture.track(key, guest, kind)
  } catch {}
})

// ── 文章文档：正文提取 + 导出 PDF ─────────────────────────────────────────────
// 右侧网页视图里读文章。两件事共用一份「文章文档」：导出 PDF 拿它的标题当文件名，
// 将来的 AI 内容提炼直接吃同一个 { title, byline, publishedAt, url, text }，
// 不必再写第二套抓取逻辑。
//
// 正文取微信文章的 #js_content；其它站点退到 <article>/rich_media_content/body。
// 脚本用 String.raw 保留 \n 这类转义，好让注入到 guest 里的代码原样执行。
const ARTICLE_EXTRACT_SCRIPT = String.raw`(() => {
  const meta = (key) => {
    const el = document.querySelector('meta[name="' + key + '"]') || document.querySelector('meta[property="' + key + '"]')
    return el ? String(el.getAttribute('content') || '').trim() : ''
  }
  const textOf = (selector) => {
    const el = document.querySelector(selector)
    return el ? String(el.textContent || '').trim() : ''
  }
  const root =
    document.querySelector('#js_content') ||
    document.querySelector('article') ||
    document.querySelector('.rich_media_content') ||
    document.body
  // 取页面里那个元素的 innerText：按真实布局断段，且天然跳过 display:none 的
  // script/style/隐藏区块。克隆到游离节点上取 innerText 会退化成 textContent，段落会挤成一团。
  const text = root ? String(root.innerText || '').replace(/\n{3,}/g, '\n\n').trim() : ''
  return {
    url: location.href,
    title: meta('og:title') || document.title || '',
    byline: meta('author') || textOf('#js_name') || '',
    publishedAt: meta('article:published_time') || textOf('#publish_time') || '',
    text,
  }
})()`

/**
 * 打印前把整篇的图片全部催到位。
 *
 * 微信文章的正文图是懒加载：真实地址写在 `data-src`，由 IntersectionObserver 在滚动到
 * 视口附近时才写进 `src` 并发请求。用户刚打开文章、没往下滚时，绝大部分图连请求都还没发，
 * 此时 printToPDF 只会在原位打印出占位图/加载态。
 *
 * 所以：先把 data-src 扶正、loading 改 eager，分段滚一遍触发观察器，再等所有图落地
 *（load 与 error 都算落地，坏图不该把导出卡住），最后把滚动位置还原。
 */
const ARTICLE_PREPARE_PRINT_SCRIPT = String.raw`(async () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const promote = () => {
    document.querySelectorAll('img').forEach((img) => {
      const real =
        img.getAttribute('data-src') ||
        img.getAttribute('data-original') ||
        img.getAttribute('data-lazy-src') ||
        img.getAttribute('data-actualsrc')
      if (real && img.getAttribute('src') !== real) img.setAttribute('src', real)
      img.setAttribute('loading', 'eager')
    })
  }

  const startY = window.scrollY
  promote()

  const pageHeight = Math.max(
    document.documentElement.scrollHeight,
    document.body ? document.body.scrollHeight : 0
  )
  const step = Math.max(320, Math.floor(window.innerHeight * 0.8))
  for (let y = 0; y <= pageHeight; y += step) {
    window.scrollTo(0, y)
    await wait(80)
  }
  window.scrollTo(0, 0)
  await wait(80)

  promote()

  const images = Array.from(document.images)
  await Promise.all(
    images.map((img) => {
      if (img.complete) return null
      return new Promise((resolve) => {
        const done = () => {
          img.removeEventListener('load', done)
          img.removeEventListener('error', done)
          resolve(null)
        }
        img.addEventListener('load', done)
        img.addEventListener('error', done)
      })
    })
  )

  window.scrollTo(0, startY)
  return {
    imageTotal: images.length,
    imageLoaded: images.filter((img) => img.complete && img.naturalWidth > 0).length,
  }
})()`

/** 按 webContents.id 找回渲染层那个 <webview> 的 guest；拿不到就是还没 dom-ready。 */
function guestContentsOf(webContentsId) {
  const id = Number(webContentsId)
  if (!Number.isFinite(id)) throw new Error('缺少 webContentsId')
  const contents = webContents.fromId(id)
  if (!contents || contents.isDestroyed()) throw new Error('网页视图尚未就绪')
  return contents
}

function suggestPdfFilename(title) {
  const base = String(title || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
  const name = base || '文章'
  return /\.pdf$/i.test(name) ? name : `${name}.pdf`
}

ipcMain.handle('emulsion:article:read', async (event, payload) => {
  if (!isTrustedSender(event)) throw new Error('untrusted sender')
  const contents = guestContentsOf(payload && payload.webContentsId)
  return contents.executeJavaScript(ARTICLE_EXTRACT_SCRIPT, true)
})

ipcMain.handle('emulsion:article:export-pdf', async (event, payload) => {
  if (!isTrustedSender(event)) throw new Error('untrusted sender')
  const contents = guestContentsOf(payload && payload.webContentsId)
  const hostWin = renderWindow(event.sender) || mainWindow
  const { canceled, filePath } = await dialog.showSaveDialog(hostWin, {
    title: cmText('导出为 PDF', 'Export as PDF'),
    defaultPath: suggestPdfFilename((payload && payload.title) || contents.getTitle()),
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  })
  if (canceled || !filePath) return { canceled: true }
  // 打印前把整篇图片催一遍：微信的图都是懒加载，没滚到就不发请求，
  // 直接打印会得到一版满是占位/加载态的 PDF（见 ARTICLE_PREPARE_PRINT_SCRIPT）。
  const stats = await contents.executeJavaScript(ARTICLE_PREPARE_PRINT_SCRIPT, true)
  const pdf = await contents.printToPDF({ printBackground: true, pageSize: 'A4' })
  require('fs').writeFileSync(filePath, pdf)
  return { filePath, imageTotal: stats.imageTotal, imageLoaded: stats.imageLoaded }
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
    const hostWin = renderWindow(contents.hostWebContents || contents) || mainWindow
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

// 在应用内为某个 <webview> 的账号开一个子页签（window.open / target=_blank / 右键「在新窗口打开链接」
// 都走这条）。返回 true 表示已按应用内页签处理；false 表示拿不到账号（调用方再退回外部浏览器）。
function openInAppTab(contents, url) {
  const accountKey = webviewAccounts.get(contents.id) || ''
  if (!accountKey || !/^https?:/i.test(String(url || ''))) return false
  rpcCall(REGISTER_CHILD_PAGE_ID, [accountKey, url])
    .then((page) => {
      if (page && page.key) {
        getPlatformBrowserLibrary().track(page)
        const hostWin = renderWindow(contents.hostWebContents || contents) || mainWindow
        if (hostWin && !hostWin.isDestroyed()) windowContents(hostWin).send('emulsion:pane:open-tab', { page })
      }
    })
    .catch((e) => console.error('[pane] open child page failed', e))
  return true
}

// 内嵌 <webview> 的浏览器式右键菜单（Electron 不提供默认菜单，需宿主自己构建）。
// 依据点击上下文给出：后退/前进/刷新、链接、图片（复制/另存为/采集）、编辑（剪贴板）、
// 在浏览器打开当前页、开发期「检查元素」。
function handleWebviewContextMenu(contents, params) {
  const hostWin = renderWindow(contents.hostWebContents || contents) || mainWindow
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
    template.push({ label: cmText('在新窗口打开链接', 'Open link in new window'), click: () => { if (!openInAppTab(contents, linkURL)) { try { void shell.openExternal(linkURL) } catch {} } } })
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

/** 开关某个 webContents 的独立 DevTools 窗口。 */
function toggleDevTools(contents) {
  if (contents.isDevToolsOpened()) contents.closeDevTools()
  else contents.openDevTools({ mode: 'detach' })
}

// 应用自身窗口（主界面、次级窗口、原生弹层）的开发期右键菜单。
// Electron 的 webContents 不含浏览器默认菜单（那是浏览器前端自己实现的），
// 而 Wails/WebView2 默认就把 Edge 的菜单（含「检查」）暴露出来，所以这里补上：
// 只在开发模式注册，正式包不挂处理器 —— 用户侧右键保持无菜单，也不暴露调试入口。
function handleAppContextMenu(contents, params) {
  const hostWin = renderWindow(contents) || mainWindow
  if (!hostWin || hostWin.isDestroyed()) return
  const template = []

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
  if (template.length) template.push({ type: 'separator' })

  // 检查元素：直接定位到右键处的那一行 DOM，等价于浏览器右键的「检查」。
  template.push({ label: cmText('检查元素', 'Inspect element'), click: () => { try { contents.inspectElement(params.x, params.y) } catch {} } })
  template.push({
    label: cmText('开发者工具', 'DevTools'),
    accelerator: 'F12',
    click: () => toggleDevTools(contents),
  })

  Menu.buildFromTemplate(template).popup({ window: hostWin })
}

/** 给应用窗口挂开发期右键菜单 + F12 / Ctrl(Cmd)+Shift+I 开关 DevTools。 */
function attachDevWindowTools(contents) {
  contents.on('context-menu', (_evt, params) => handleAppContextMenu(contents, params))
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    const accel = input.control || input.meta
    const isToggle =
      input.key === 'F12' ||
      (accel && input.shift && String(input.key).toLowerCase() === 'i')
    if (!isToggle) return
    event.preventDefault()
    toggleDevTools(contents)
  })
}

app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() === 'window') {
    const { blockPluginNavigation } = require('./plugin-frame.cjs')
    contents.on('will-frame-navigate', event => blockPluginNavigation(event, isAppOrigin))
    contents.on('will-redirect', event => blockPluginNavigation(event, isAppOrigin))
    // 只给应用自己的页面注入；平台网页窗口（isAppOrigin=false）保持原生可选。
    contents.on('dom-ready', () => {
      if (!isAppOrigin(contents.getURL())) return
      void contents.insertCSS(APP_TEXT_SELECTION_CSS).catch(() => {})
    })
  }
  try {
    // 应用自己的窗口（不是内嵌网页）只在开发模式下补右键菜单与调试快捷键。
    if (contents.getType() === 'window' && isDev) attachDevWindowTools(contents)
    if (contents.getType() !== 'webview') return
    contents.on('context-menu', (_evt, params) => handleWebviewContextMenu(contents, params))
    contents.on('did-navigate', () => updatePlatformGuest(contents))
    contents.on('did-navigate-in-page', (_event, _url, isMainFrame) => { if (isMainFrame) updatePlatformGuest(contents) })
    contents.on('page-title-updated', () => updatePlatformGuest(contents))
    contents.on('destroyed', () => { webviewAccounts.delete(contents.id); webviewPageKeys.delete(contents.id) })
    // window.open / target=_blank：不弹无主原生窗口，改为在应用内开一个新页签。
    contents.setWindowOpenHandler(({ url }) => {
      // window.open / target=_blank / 右键「在新窗口打开链接」统一走应用内页签；
      // 拿不到账号（极少见）才退回外部浏览器，避免留下无主窗口。
      if (!openInAppTab(contents, url) && /^https?:/i.test(url)) {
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
    showMainWindow()
  })

  app.on('before-quit', () => {
    platformCapture.stop('app-quit')
  })

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null)
    await clearStaleRendererCacheOnce()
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
