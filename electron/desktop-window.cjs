const { BaseWindow, BrowserWindow, WebContentsView } = require('electron')

const windows = new Map()
const contentsOwners = new Map()

function createDesktopWindow({ webPreferences, backgroundColor, ...options }) {
  const window = new BaseWindow({ ...options, backgroundColor })
  const view = new WebContentsView({ webPreferences: { ...webPreferences, backgroundThrottling: false } })
  view.setBackgroundColor(backgroundColor)
  window.contentView.addChildView(view)
  const entry = { window, view }
  windows.set(window, entry)
  contentsOwners.set(view.webContents, entry)
  const resize = () => {
    const { width, height } = window.getContentBounds()
    view.setBounds({ x: 0, y: 0, width, height })
  }
  window.on('resize', resize)
  resize()
  window.on('closed', () => {
    windows.delete(window)
    contentsOwners.delete(view.webContents)
    if (!view.webContents.isDestroyed()) view.webContents.close()
  })
  return window
}

function desktopEntry(contents) {
  const entry = contentsOwners.get(contents)
  if (!entry) throw new Error('The caller is not a desktop workspace')
  return entry
}

function windowContents(window) {
  if (window instanceof BrowserWindow) return window.webContents
  const entry = windows.get(window)
  if (entry) return entry.view.webContents
  throw new Error('Window has no desktop contents')
}

function renderWindow(contents) {
  const entry = contentsOwners.get(contents)
  return entry ? entry.window : BrowserWindow.fromWebContents(contents)
}

module.exports = { createDesktopWindow, desktopEntry, windowContents, renderWindow }
