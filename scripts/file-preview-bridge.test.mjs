import assert from 'node:assert/strict'
import test from 'node:test'
import { createFilePreviewBridge } from '../renderer/src/features/library/local/file-preview-bridge.ts'

function harness(invoke = async () => ({ tree: [1, 2] })) {
  const events = new EventTarget()
  const sent = []
  const frame = { postMessage: value => sent.push(value) }
  const calls = []
  const bridge = createFilePreviewBridge({ events, frame: () => frame, context: () => ({ file: { name: 'file.json' } }), invoke: (...args) => { calls.push(args); return invoke(...args) }, copyText: async () => {}, notify() {}, close() {}, shellAction() {}, ready() {}, invalidated() {} })
  bridge.loaded()
  const session = sent[0].session
  const send = (data, source = frame) => {
    const event = new Event('message')
    Object.defineProperties(event, { source: { value: source }, data: { value: { channel: 'mo-gallery-file-preview', session, ...data } } })
    events.dispatchEvent(event)
  }
  return { bridge, sent, send, calls }
}
const settle = () => new Promise(resolve => setImmediate(resolve))

test('only active iframe and session can invoke current-file operations', async () => {
  const h = harness()
  try {
    const request = { kind: 'request', id: 1, method: 'plugin.invoke', params: { method: 'tree.expand', params: { id: 2 } } }
    h.send(request, {})
    h.send({ ...request, session: 'old' })
    assert.equal(h.calls.length, 0)
    h.send(request)
    await settle()
    assert.equal(h.calls.length, 1)
    assert.deepEqual(h.calls[0].slice(0, 2), ['tree.expand', { id: 2 }])
    assert.deepEqual(h.sent.at(-1).result, { tree: [1, 2] })
    h.send({ ...request, id: 2, method: 'source.save' })
    await settle()
    assert.equal(h.sent.at(-1).error, 'FILE_PREVIEW_UNKNOWN_HOST_METHOD')
  } finally { h.bridge.dispose() }
})

test('close and frame navigation abort calls and suppress their late results', async () => {
  let resolve
  const h = harness(() => new Promise(done => { resolve = done }))
  h.send({ kind: 'request', id: 1, method: 'plugin.invoke', params: { method: 'preview', params: {} } })
  assert.equal(h.calls[0][2].aborted, false)
  h.bridge.loaded()
  assert.equal(h.calls[0][2].aborted, true)
  resolve({ stale: true })
  await settle()
  assert.equal(h.sent.some(value => value.kind === 'response'), false)
  const count = h.sent.length
  h.send({ kind: 'ready' })
  assert.equal(h.sent.length, count)
  h.bridge.dispose()
})

test('context refresh keeps the current session and its active request', async () => {
  const h = harness()
  h.send({ kind: 'request', id: 1, method: 'plugin.invoke', params: { method: 'preview', params: {} } })
  h.bridge.update()
  await settle()
  assert.equal(h.calls[0][2].aborted, false)
  assert.deepEqual(h.sent.at(-1).result, { tree: [1, 2] })
  h.bridge.dispose()
})

test('find is forwarded to the active frame and stops after dispose', () => {
  const h = harness()
  h.bridge.find()
  const message = h.sent.at(-1)
  assert.equal(message.kind, 'find')
  assert.equal(message.channel, 'mo-gallery-file-preview')
  assert.equal(message.session, h.sent[0].session)
  h.bridge.dispose()
  const count = h.sent.length
  h.bridge.find()
  assert.equal(h.sent.length, count)
})
