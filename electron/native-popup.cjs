// Emulsion — 原生弹层窗口管理器（P0 基础设施）。
//
// 背景：内嵌平台网页是挂在 mainWindow.contentView 上的 WebContentsView（原生 OS 合成层），
// 它永远画在主窗口 HTML 之上 —— React 的 z-index / portal 都碰不到这一层。要让「外部应用的
// 浮层」显示在网页之上，只能把浮层做成**另一个独立的原生窗口**：它作为 mainWindow 的 owned
// 子窗口，由 OS 合成器保证压在内嵌网页之上，而网页保持实时可交互。
//
// 本模块只负责「窗口」这一层：开窗、定位、随内容尺寸调整、焦点/失焦/Esc 生命周期、把用户
// 选择回传给打开方。浮层内容（菜单 / 面板）由渲染层 #/__native_popup__ 宿主按 spec 渲染。
//
// 通信协议（ipcMain）：
//   invoke 'emulsion:popup:open'   (spec)   → Promise<result | null>
//   invoke 'emulsion:popup:spec'   ()       → 当前窗口的 spec（渲染宿主启动时拉取）
//   on     'emulsion:popup:size'   ({w,h})  → 内容量好尺寸后上报，宿主据此 setBounds + show
//   on     'emulsion:popup:select' (value)  → 用户点选，resolve(value) 并关窗
//   on     'emulsion:popup:close'  ()       → 主动关闭，resolve(null)
//
// spec 结构（全部可 JSON 序列化）：
//   { kind:'menu', items:[{id,label,danger?,disabled?,separatorBefore?}], anchor, minWidth?, maxHeight?, gap?, placement? }
//   { kind:'panel', componentId, props?, anchor, width?, maxHeight?, gap?, placement? }
//   anchor: { x, y, width, height }  —— 屏幕坐标（DIP，= CSS px：getBoundingClientRect + window.screenX/Y）
//   placement: 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end' | 'right-start' | 'left-start' | ... 默认 bottom-start

const { BrowserWindow, ipcMain, screen } = require('electron')
const path = require('path')

/** 锚点与浮层之间的间距（DIP）。 */
const ANCHOR_GAP = 4

let seq = 0
/** id → { id, win, spec, owner, resolve, settled, finish } */
const popups = new Map()

function popupFor(sender) {
  for (const entry of popups.values()) {
    if (entry.win && !entry.win.isDestroyed() && entry.win.webContents === sender) return entry
  }
  return null
}

/** 把内容尺寸 + 锚点解析成屏幕矩形，clamp 进显示器工作区，然后 setBounds + show。 */
function layout(entry, size) {
  const { win, spec } = entry
  if (!win || win.isDestroyed()) return
  const anchor = spec.anchor || { x: 0, y: 0, width: 0, height: 0 }
  const w = Math.max(Math.ceil(Number(spec.minWidth) || 0), Math.ceil(Number(size && size.width) || 1), 1)
  const h = Math.max(Math.ceil(Number(size && size.height) || 1), 1)

  const ax = Math.round(anchor.x || 0)
  const ay = Math.round(anchor.y || 0)
  const aw = Math.max(1, Math.round(anchor.width || 0))
  const ah = Math.max(1, Math.round(anchor.height || 0))

  let wa
  try {
    const disp = screen.getDisplayMatching({ x: ax, y: ay, width: aw, height: ah })
    wa = disp.workArea
  } catch {
    wa = { x: 0, y: 0, width: 1920, height: 1080 }
  }

  const gap = spec.gap == null ? ANCHOR_GAP : Number(spec.gap)
  const placement = String(spec.placement || 'bottom-start')
  const [side, align] = placement.split('-')

  let x
  let y
  if (side === 'top' || side === 'bottom') {
    const below = ay + ah + gap
    const above = ay - h - gap
    if (side === 'bottom') {
      y = below
      // 下方放不下且上方放得下 → 翻到上方
      if (y + h > wa.y + wa.height && above >= wa.y) y = above
    } else {
      y = above
      if (y < wa.y && below + h <= wa.y + wa.height) y = below
    }
    if (align === 'end') x = ax + aw - w
    else if (align === 'center') x = ax + Math.round((aw - w) / 2)
    else x = ax
  } else if (side === 'left' || side === 'right') {
    x = side === 'right' ? ax + aw + gap : ax - w - gap
    if (align === 'end') y = ay + ah - h
    else if (align === 'center') y = ay + Math.round((ah - h) / 2)
    else y = ay
  } else {
    x = ax
    y = ay + ah + gap
  }

  x = Math.round(x)
  y = Math.round(y)
  // 夹紧到工作区（留 2px 边）
  if (wa.width >= w + 4) x = Math.min(Math.max(x, wa.x + 2), wa.x + wa.width - w - 2)
  if (wa.height >= h + 4) y = Math.min(Math.max(y, wa.y + 2), wa.y + wa.height - h - 2)

  win.setBounds({ x, y, width: w, height: h })
  if (!win.isVisible()) {
    win.show()
    win.focus()
    win.moveTop()
  }
}

/** 关闭并回传结果；settled 保证只结算一次（destroy 触发的 'closed' 不会覆盖真实结果）。 */
function closePopup(id, result) {
  const entry = popups.get(id)
  if (!entry) return
  popups.delete(id)
  if (entry.clearFailTimer) {
    try {
      entry.clearFailTimer()
    } catch {}
  }
  if (entry.ownerRef && entry.onOwnerClosed) {
    try {
      entry.ownerRef.removeListener('closed', entry.onOwnerClosed)
    } catch {}
  }
  if (entry.finish) entry.finish(result)
  const win = entry.win
  if (win && !win.isDestroyed()) {
    try {
      win.destroy()
    } catch {
      try {
        win.close()
      } catch {}
    }
  }
}

/**
 * 注册原生弹层 IPC。返回 { closeAll }，用于退出时统一清理。
 * @param {{ pageUrlFor: (id: string) => string }} options pageUrlFor 返回渲染宿主可加载的完整 URL
 */
function registerNativePopup(options) {
  const pageUrlFor = (options && options.pageUrlFor) || (() => 'about:blank')
  const isTrusted = (options && options.isTrusted) || (() => true)

  ipcMain.handle('emulsion:popup:open', (event, spec) => {
    if (!isTrusted(event)) return null
    const owner = BrowserWindow.fromWebContents(event.sender) || null
    // 同一 owner 只保留一个弹层：开新之前先关掉旧的（菜单型浮层本就互斥）。
    for (const [oldId, old] of popups) {
      if (old.owner && owner && old.owner.webContents === owner.webContents) closePopup(oldId, null)
    }

    const id = `np-${++seq}`
    return new Promise((resolve) => {
      const win = new BrowserWindow({
        parent: owner || undefined,
        frame: false,
        transparent: true,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        hasShadow: false,
        show: false,
        backgroundColor: '#00000000',
        webPreferences: {
          preload: path.join(__dirname, 'preload.cjs'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: false,
          spellcheck: false,
        },
      })

      const entry = { id, win, spec: spec || {}, owner, resolve, settled: false, finish: null, focused: false }
      entry.finish = (result) => {
        if (entry.settled) return
        entry.settled = true
        try {
          resolve(result == null ? null : result)
        } catch {}
      }
      popups.set(id, entry)

      win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
        console.log(`[popup:${level}] ${message} (${sourceId}:${line})`)
      })
      win.webContents.on('did-fail-load', (_e, code, desc, url) => {
        console.error('[popup] load failed', code, desc, url)
        closePopup(id, null)
      })
      win.webContents.on('render-process-gone', () => closePopup(id, null))
      // 兜底：宿主迟迟没量出尺寸（页面异常 / 桥断）时别让打开方一直挂着。
      const failTimer = setTimeout(() => {
        if (!entry.settled && !win.isDestroyed() && !win.isVisible()) closePopup(id, null)
      }, 8000)
      entry.clearFailTimer = () => clearTimeout(failTimer)
      win.on('focus', () => {
        entry.focused = true
      })
      win.on('blur', () => {
        // 失焦即视为「点外部」——菜单型浮层的标准行为。仅在拿到过一次焦点后才生效，
        // 避免窗口初次显示时的焦点抖动把它自己关掉。
        if (entry.focused && !entry.settled) closePopup(id, null)
      })
      win.on('closed', () => {
        popups.delete(id)
        entry.finish(null)
      })
      if (owner && !owner.isDestroyed()) {
        entry.ownerRef = owner
        entry.onOwnerClosed = () => closePopup(id, null)
        owner.once('closed', entry.onOwnerClosed)
      }

      win.loadURL(pageUrlFor(id))
      console.log(`[popup] open id=${id} kind=${entry.spec.kind || '?'} owner=${owner ? 'yes' : 'no'}`)
    })
  })

  ipcMain.handle('emulsion:popup:spec', (event) => {
    const entry = popupFor(event.sender)
    if (!entry) return null
    return { id: entry.id, ...entry.spec }
  })

  ipcMain.on('emulsion:popup:size', (event, size) => {
    const entry = popupFor(event.sender)
    if (entry) layout(entry, size || {})
  })

  ipcMain.on('emulsion:popup:select', (event, value) => {
    const entry = popupFor(event.sender)
    if (entry) closePopup(entry.id, value)
  })

  ipcMain.on('emulsion:popup:close', (event) => {
    const entry = popupFor(event.sender)
    if (entry) closePopup(entry.id, null)
  })

  return {
    closeAll() {
      for (const id of [...popups.keys()]) closePopup(id, null)
    },
  }
}

module.exports = { registerNativePopup }
