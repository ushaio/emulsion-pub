const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { createFileIconHandler } = require('../electron/file-icons.cjs')

const request = (assetId = 'asset-a', version = 'first', sessionId = 'session-a') => ({ assetId, version, sessionId })
const image = { isEmpty: () => false, toDataURL: () => 'data:image/png;base64,icon' }
function fixture(overrides = {}) {
  const calls = []
  const handler = createFileIconHandler({
    isTrusted: (event) => event.trusted === true,
    getSnapshot: async () => ({ sessionId: 'session-a' }),
    originalPaths: async (ids) => { calls.push(ids); return [path.resolve('.tmp', `${ids[0]}.csv`)] },
    getFileIcon: async () => image,
    ...overrides,
  })
  return { handler, calls }
}

test('untrusted senders and malformed identities cannot resolve files or read icons', async () => {
  const { handler, calls } = fixture()
  await assert.rejects(handler({}, request()), /untrusted/)
  for (const value of [null, {}, { ...request(), assetId: '' }, { ...request(), version: 1 }]) {
    await assert.rejects(handler({ trusted: true }, value), /INVALID_REQUEST/)
  }
  assert.equal(calls.length, 0)
})

test('concurrent and repeated reads share the cached native result; identity and version stay distinct', async () => {
  let reads = 0
  let sessionId = 'session-a'
  const { handler, calls } = fixture({
    getSnapshot: async () => ({ sessionId }),
    getFileIcon: async (_, options) => { reads++; assert.equal(options.size, 'normal'); return image },
  })
  await Promise.all(Array.from({ length: 8 }, () => handler({ trusted: true }, request())))
  await handler({ trusted: true }, request())
  assert.equal(reads, 1)
  assert.equal(calls.length, 1)
  await handler({ trusted: true }, request('asset-b'))
  await handler({ trusted: true }, request('asset-a', 'modified'))
  sessionId = 'session-b'
  await handler({ trusted: true }, request('asset-a', 'first', sessionId))
  assert.equal(reads, 4)
})

test('a library switch during path resolution or native extraction rejects the old result', async () => {
  for (const switchAt of ['path', 'icon']) {
    let sessionId = 'session-a'
    let reads = 0
    const { handler } = fixture({
      getSnapshot: async () => ({ sessionId }),
      originalPaths: async () => { if (switchAt === 'path') sessionId = 'session-b'; return [path.resolve('.tmp/file.csv')] },
      getFileIcon: async () => { reads++; sessionId = 'session-b'; return image },
    })
    await assert.rejects(handler({ trusted: true }, request()), /SESSION_CHANGED/)
    assert.equal(reads, switchAt === 'path' ? 0 : 1)
  }
})

test('native reads are bounded and failed results are never replaced with a generic icon', async () => {
  let active = 0
  let peak = 0
  const { handler } = fixture({ getFileIcon: async () => {
    active++; peak = Math.max(peak, active)
    await new Promise(resolve => setImmediate(resolve))
    active--
    return image
  } })
  await Promise.all(Array.from({ length: 20 }, (_, index) => handler({ trusted: true }, request(String(index)))))
  assert.ok(peak <= 4)
  const empty = fixture({ getFileIcon: async () => ({ isEmpty: () => true }) })
  await assert.rejects(empty.handler({ trusted: true }, request()), /UNAVAILABLE/)
  const missing = fixture({ originalPaths: async () => { throw new Error('file missing') } })
  await assert.rejects(missing.handler({ trusted: true }, request()), /file missing/)
  const invalidPath = fixture({ originalPaths: async () => ['relative.csv'] })
  await assert.rejects(invalidPath.handler({ trusted: true }, request()), /PATH_UNAVAILABLE/)
})

test('bounded cache evicts old entries', async () => {
  const { handler, calls } = fixture({ cacheLimit: 2 })
  for (const id of ['a', 'b', 'c', 'a']) await handler({ trusted: true }, request(id))
  assert.equal(calls.length, 4)
})
