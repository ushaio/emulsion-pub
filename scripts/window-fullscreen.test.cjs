const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { setWindowFullscreen } = require('../electron/window-fullscreen.cjs')

class Window extends EventEmitter {
  state = false
  destroyed = false
  requested = []
  isDestroyed() { return this.destroyed }
  isFullScreen() { return this.state }
  setFullScreen(enabled) { this.requested.push(enabled) }
  finish(enabled) { this.state = enabled; this.emit(enabled ? 'enter-full-screen' : 'leave-full-screen') }
}

test('fullscreen promise waits for native completion before animation can begin', async () => {
  const window = new Window()
  let settled = false
  const operation = setWindowFullscreen(window, true).then(() => { settled = true })
  await Promise.resolve()
  assert.equal(settled, false)
  window.finish(true)
  await operation
  assert.equal(settled, true)
  assert.equal(window.listenerCount('enter-full-screen'), 0)
  assert.equal(window.listenerCount('closed'), 0)
})

test('rapid enter and exit requests complete in order', async () => {
  const window = new Window()
  const entering = setWindowFullscreen(window, true)
  const leaving = setWindowFullscreen(window, false)
  assert.deepEqual(window.requested, [true])
  window.finish(true)
  await entering
  await Promise.resolve()
  assert.deepEqual(window.requested, [true, false])
  window.finish(false)
  await leaving
  assert.equal(window.isFullScreen(), false)
  await setWindowFullscreen(window, false)
  assert.deepEqual(window.requested, [true, false])
})

test('closing a window rejects pending transitions and removes listeners', async () => {
  const window = new Window()
  const operation = setWindowFullscreen(window, true)
  const rejected = assert.rejects(operation, /closed/)
  window.destroyed = true
  window.emit('closed')
  await rejected
  assert.equal(window.listenerCount('enter-full-screen'), 0)
  await assert.rejects(setWindowFullscreen(window, false), /closed/)
})
