const path = require('node:path')

function createFileIconHandler({ isTrusted, getSnapshot, originalPaths, getFileIcon, cacheLimit = 512 }) {
  const cache = new Map()
  const waiting = []
  let running = 0

  async function read(request) {
    const before = await getSnapshot()
    if (before.sessionId !== request.sessionId) throw new Error('FILE_ICON_SESSION_CHANGED')
    const paths = await originalPaths([request.assetId])
    if (paths.length !== 1 || typeof paths[0] !== 'string' || !path.isAbsolute(paths[0])) throw new Error('FILE_ICON_PATH_UNAVAILABLE')
    const resolved = await getSnapshot()
    if (resolved.sessionId !== request.sessionId) throw new Error('FILE_ICON_SESSION_CHANGED')
    const icon = await getFileIcon(paths[0], { size: 'normal' })
    if (icon.isEmpty()) throw new Error('FILE_ICON_UNAVAILABLE')
    const after = await getSnapshot()
    if (after.sessionId !== request.sessionId) throw new Error('FILE_ICON_SESSION_CHANGED')
    return icon.toDataURL()
  }

  function pump() {
    while (running < 4 && waiting.length > 0) {
      const task = waiting.shift()
      running++
      read(task.request).then(task.resolve, task.reject).finally(() => { running--; pump() })
    }
  }

  return async (event, request) => {
    if (!isTrusted(event)) throw new Error('untrusted sender')
    if (!request || typeof request.sessionId !== 'string' || !request.sessionId || request.sessionId.length > 128 ||
      typeof request.assetId !== 'string' || !request.assetId || request.assetId.length > 128 ||
      typeof request.version !== 'string' || request.version.length > 2048) throw new Error('FILE_ICON_INVALID_REQUEST')
    const key = JSON.stringify([request.sessionId, request.assetId, request.version])
    if (cache.has(key)) {
      const result = cache.get(key)
      cache.delete(key)
      cache.set(key, result)
      return result
    }
    const result = new Promise((resolve, reject) => waiting.push({ request, resolve, reject }))
    cache.set(key, result)
    while (cache.size > cacheLimit) cache.delete(cache.keys().next().value)
    pump()
    return result
  }
}

module.exports = { createFileIconHandler }
