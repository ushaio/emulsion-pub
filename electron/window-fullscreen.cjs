const pending = new WeakMap()

function setWindowFullscreen(window, enabled) {
  const change = () => {
    if (window.isDestroyed()) return Promise.reject(new Error('Window is closed'))
    if (window.isFullScreen() === enabled) return Promise.resolve(null)
    return new Promise((resolve, reject) => {
      const event = enabled ? 'enter-full-screen' : 'leave-full-screen'
      const cleanup = () => {
        window.removeListener(event, completed)
        window.removeListener('closed', closed)
      }
      const completed = () => { cleanup(); resolve(null) }
      const closed = () => { cleanup(); reject(new Error('Window closed during fullscreen transition')) }
      window.once(event, completed)
      window.once('closed', closed)
      try { window.setFullScreen(enabled) }
      catch (error) { cleanup(); reject(error) }
    })
  }
  const previous = pending.get(window)
  const operation = previous ? previous.then(change, change) : change()
  pending.set(window, operation)
  const cleanup = () => { if (pending.get(window) === operation) pending.delete(window) }
  operation.then(cleanup, cleanup)
  return operation
}

module.exports = { setWindowFullscreen }
