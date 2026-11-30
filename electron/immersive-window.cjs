const { desktopEntry } = require('./desktop-window.cjs')
const { setWindowFullscreen } = require('./window-fullscreen.cjs')

const sessions = new WeakMap()

async function enterImmersiveWindow(contents) {
  if (sessions.has(contents)) throw new Error('Immersive fullscreen is already active')
  const { window } = desktopEntry(contents)
  const session = { window, fullscreen: window.isFullScreen() }
  const restore = () => { void exitImmersiveWindow(contents).catch(error => console.error('[immersive] restore failed', error)) }
  const navigation = (_event, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace) restore() }
  const leftFullscreen = () => {
    session.fullscreen = false
    contents.send('emulsion:immersive:exit')
  }
  session.removeListeners = () => {
    contents.removeListener('did-start-navigation', navigation)
    contents.removeListener('render-process-gone', restore)
    window.removeListener('leave-full-screen', leftFullscreen)
  }
  sessions.set(contents, session)
  contents.on('did-start-navigation', navigation)
  contents.on('render-process-gone', restore)
  window.on('leave-full-screen', leftFullscreen)
  await setWindowFullscreen(window, true)
}

async function exitImmersiveWindow(contents) {
  const session = sessions.get(contents)
  if (!session) return
  if (session.restoring) return session.restoring
  session.removeListeners()
  session.restoring = (async () => {
    if (!session.window.isDestroyed()) await setWindowFullscreen(session.window, session.fullscreen)
  })().finally(() => sessions.delete(contents))
  return session.restoring
}

module.exports = { enterImmersiveWindow, exitImmersiveWindow }
