// 内嵌平台网页的诊断捕获：通过 webContents.debugger 监听 Network / Runtime / Log / Page，
// 只在本机写 JSONL，默认关闭。请求体和响应体统一脱敏、截断；图片/视频/二维码不落盘。
//
// 与 Go 侧平台调试桥共用同一个 debugger 实例：这里只加事件监听与 enable 域，
// 不 detach，也不影响 Go 的 sendCommand。

const fs = require('node:fs')
const path = require('node:path')
const { app, dialog } = require('electron')

const MAX_CAPTURE_BYTES = 20 * 1024 * 1024
const MAX_RESPONSE_BODY = 32 * 1024
const MAX_REQUEST_BODY = 16 * 1024
const MAX_CONSOLE_TEXT = 8 * 1024
const MAX_POST_DATA = 32 * 1024
const MAX_BODY_SOURCE = 4 * 1024 * 1024

const SECRET_KEY = /(^|[-_.])(access_?token|refresh_?token|token|ticket|pass_?ticket|session_?id|slave_?sid|slave_?user|uin|wxuin|sid|key|auth|authorization|cookie|csrf|xsrf|sign|signature|secret|password|fakeid|__biz|x-s|x-t|x-s-common)([-_.]|$)/i
const SECRET_TEXT = /\b(access_token|refresh_token|token|ticket|pass_ticket|sessionid|slave_sid|slave_user|uin|wxuin|key|sign|signature|cookie|authorization|password|secret|fakeid|__biz)\b\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,;&}]+)/gi
const IMAGE_DATA = /data:image\/[^\s"']+/gi
const COOKIE_TEXT = /(?:set-cookie|cookie)\s*:\s*[^\r\n]+/gi
const BEARER = /Bearer\s+[^\s,"'}]+/gi

let active = false
let startedAt = 0
let file = ''
let stream = null
let bytes = 0
let eventCount = 0
let last = null
let targetSeq = 0
let onStatusChange = () => {}

/** webContents.id → { key, kind, platform, label, wc } */
const targets = new Map()
/** webContents.id → { wc, key, label, listener } */
const attached = new Map()
const unavailable = new Set()

function captureDir() {
  return path.join(app.getPath('userData'), 'data', 'logs', 'platform-web')
}

function stamp() {
  const d = new Date()
  const p = (v) => String(v).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

function platformOfKey(key) {
  const text = String(key || '')
  const hash = text.indexOf('#')
  const slash = text.indexOf('/')
  const end = [hash, slash].filter((i) => i >= 0).sort((a, b) => a - b)[0]
  return end > 0 ? text.slice(0, end) : (text || 'platform')
}

function truncate(value, limit) {
  const text = String(value ?? '')
  return text.length > limit ? `${text.slice(0, limit)}…[truncated]` : text
}

function isSecretKey(key) {
  return SECRET_KEY.test(String(key || ''))
}

function redactText(value, limit = MAX_CONSOLE_TEXT) {
  let text = String(value ?? '')
  text = text.replace(IMAGE_DATA, '[image]')
  text = text.replace(COOKIE_TEXT, 'Cookie: [redacted]')
  text = text.replace(BEARER, 'Bearer [redacted]')
  text = text.replace(SECRET_TEXT, (match, key) => `${key}=[redacted]`)
  return truncate(text, limit)
}

function redactUrl(raw) {
  try {
    const url = new URL(String(raw))
    for (const key of [...url.searchParams.keys()]) {
      if (isSecretKey(key)) url.searchParams.set(key, '[redacted]')
    }
    return url.toString()
  } catch {
    return redactText(raw, 2048)
  }
}

function redactHeaders(headers) {
  const out = {}
  for (const [key, value] of Object.entries(headers || {})) {
    out[key] = isSecretKey(key) ? '[redacted]' : truncate(redactText(value, 1024), 1024)
  }
  return out
}

function redactJson(value, depth = 0) {
  if (depth > 8) return '[depth]'
  if (Array.isArray(value)) return value.map((item) => redactJson(item, depth + 1))
  if (value && typeof value === 'object') {
    const out = {}
    for (const [key, item] of Object.entries(value)) {
      out[key] = isSecretKey(key) ? '[redacted]' : redactJson(item, depth + 1)
    }
    return out
  }
  if (typeof value === 'string') return redactText(value, 4096)
  return value
}

function redactBody(text, mimeType) {
  const mime = String(mimeType || '').toLowerCase()
  const raw = String(text ?? '')
  if (/json/.test(mime)) {
    try {
      return JSON.stringify(redactJson(JSON.parse(raw)))
    } catch {}
  }
  if (/x-www-form-urlencoded/.test(mime)) {
    try {
      const params = new URLSearchParams(raw)
      for (const key of [...params.keys()]) {
        if (isSecretKey(key)) params.set(key, '[redacted]')
      }
      return params.toString()
    } catch {}
  }
  return redactText(raw, MAX_RESPONSE_BODY)
}

function bodyMime(mimeType) {
  const mime = String(mimeType || '').toLowerCase()
  return /json|text\/(plain|html|xml)|application\/(xml|x-www-form-urlencoded)/.test(mime) &&
    !/javascript|css|event-stream/.test(mime)
}

function notify() {
  try {
    onStatusChange(status())
  } catch {}
}

function status() {
  return {
    active,
    startedAt: startedAt || undefined,
    file: file || undefined,
    bytes,
    events: eventCount,
    lastFile: last && last.file,
    lastBytes: last && last.bytes,
    lastEvents: last && last.events,
    lastReason: last && last.reason,
  }
}

function write(event) {
  if (!stream) return
  const line = `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`
  const size = Buffer.byteLength(line)
  if (bytes + size > MAX_CAPTURE_BYTES) {
    stream.write(`${JSON.stringify({ at: new Date().toISOString(), type: 'capture.truncated', bytes })}\n`)
    stop('size-limit')
    return
  }
  stream.write(line)
  bytes += size
  eventCount += 1
}

function track(key, wc, kind = 'pane') {
  if (!wc || wc.isDestroyed()) return
  const id = wc.id
  if (!targets.has(id)) {
    targetSeq += 1
    targets.set(id, {
      key: String(key || ''),
      kind,
      platform: platformOfKey(key),
      label: `t${targetSeq}`,
      wc,
    })
    wc.once('destroyed', () => {
      targets.delete(id)
      detach(attached.get(id))
    })
  }
  if (active) attach(id)
}

function send(entry, method, params) {
  return entry.wc.debugger.sendCommand(method, params || {}).catch(() => null)
}

function attach(id) {
  if (!active) return
  const target = targets.get(id)
  if (!target || attached.has(id) || unavailable.has(id) || target.wc.isDestroyed()) return
  try {
    if (!target.wc.debugger.isAttached()) target.wc.debugger.attach('1.3')
  } catch {
    unavailable.add(id)
    write({ type: 'target.unavailable', target: target.label, platform: target.platform, kind: target.kind, reason: 'debugger-attach-failed' })
    return
  }
  const entry = { wc: target.wc, key: target.key, label: target.label, listener: null }
  entry.listener = (_event, method, params) => { void handle(entry, target, method, params) }
  target.wc.debugger.on('message', entry.listener)
  attached.set(id, entry)
  write({
    type: 'target.attach',
    target: target.label,
    platform: target.platform,
    kind: target.kind,
    url: safeUrl(target.wc.getURL()),
  })
  void send(entry, 'Network.enable', {
    maxTotalBufferSize: 16 * 1024 * 1024,
    maxResourceBufferSize: 4 * 1024 * 1024,
    maxPostDataSize: MAX_POST_DATA,
  })
  void send(entry, 'Runtime.enable')
  void send(entry, 'Log.enable')
  void send(entry, 'Page.enable')
}

function detach(entry) {
  if (!entry) return
  const id = entry.wc.id
  attached.delete(id)
  try {
    if (!entry.wc.isDestroyed()) entry.wc.debugger.removeListener('message', entry.listener)
    if (!entry.wc.isDestroyed()) {
      void send(entry, 'Network.disable')
      void send(entry, 'Runtime.disable')
      void send(entry, 'Log.disable')
      void send(entry, 'Page.disable')
    }
  } catch {}
}

function safeUrl(raw) {
  try {
    const url = new URL(String(raw))
    url.username = ''
    url.password = ''
    return redactUrl(url.toString())
  } catch {
    return redactText(raw, 2048)
  }
}

function requestInfo(params) {
  const request = params.request || {}
  return {
    url: safeUrl(request.url),
    method: request.method || 'GET',
    resourceType: params.type || '',
    headers: redactHeaders(request.headers),
    postData: request.postData
      ? truncate(redactBody(request.postData, request.headers && request.headers['Content-Type']), MAX_REQUEST_BODY)
      : undefined,
  }
}

async function responseBody(entry, requestId, mimeType, encodedLength) {
  if (!bodyMime(mimeType) || encodedLength > MAX_BODY_SOURCE) return null
  const raw = await send(entry, 'Network.getResponseBody', { requestId })
  if (!raw) return null
  const text = raw.base64Encoded
    ? Buffer.from(String(raw.body || ''), 'base64').toString('utf8')
    : String(raw.body || '')
  return truncate(redactBody(text, mimeType), MAX_RESPONSE_BODY)
}

async function handle(entry, target, method, params) {
  if (!active) return
  try {
    switch (method) {
      case 'Network.requestWillBeSent': {
        if (!/^https?:/i.test(String(params.request && params.request.url))) return
        write({
          type: 'network.request',
          target: target.label,
          requestId: params.requestId,
          frameId: params.frameId,
          ...requestInfo(params),
        })
        return
      }
      case 'Network.responseReceived': {
        const response = params.response || {}
        if (!/^https?:/i.test(String(response.url))) return
        entry.responses = entry.responses || new Map()
        entry.responses.set(params.requestId, response)
        write({
          type: 'network.response',
          target: target.label,
          requestId: params.requestId,
          status: response.status,
          mimeType: response.mimeType || '',
          fromCache: response.fromDiskCache === true || response.fromServiceWorker === true,
          headers: redactHeaders(response.headers),
        })
        return
      }
      case 'Network.loadingFinished': {
        const response = entry.responses && entry.responses.get(params.requestId)
        if (!response) return
        entry.responses.delete(params.requestId)
        const body = await responseBody(entry, params.requestId, response.mimeType, params.encodedDataLength || 0)
        if (body !== null) {
          write({ type: 'network.body', target: target.label, requestId: params.requestId, mimeType: response.mimeType || '', body })
        }
        return
      }
      case 'Network.loadingFailed': {
        if (entry.responses) entry.responses.delete(params.requestId)
        write({
          type: 'network.failed',
          target: target.label,
          requestId: params.requestId,
          errorText: redactText(params.errorText || '', 1024),
          canceled: params.canceled === true,
        })
        return
      }
      case 'Runtime.consoleAPICalled': {
        const text = (params.args || []).map(remoteText).join(' ')
        write({
          type: 'console',
          target: target.label,
          level: params.type || 'log',
          text: truncate(redactText(text), MAX_CONSOLE_TEXT),
          url: params.stackTrace && params.stackTrace.callFrames && params.stackTrace.callFrames[0]
            ? safeUrl(params.stackTrace.callFrames[0].url)
            : undefined,
        })
        return
      }
      case 'Runtime.exceptionThrown': {
        const details = params.exceptionDetails || {}
        const exception = details.exception || {}
        write({
          type: 'exception',
          target: target.label,
          text: truncate(redactText(details.text || exception.description || ''), MAX_CONSOLE_TEXT),
          url: safeUrl(details.url || ''),
          line: details.lineNumber,
        })
        return
      }
      case 'Log.entryAdded': {
        const entryData = params.entry || {}
        write({
          type: 'log',
          target: target.label,
          level: entryData.level || 'info',
          source: entryData.source || '',
          text: truncate(redactText(entryData.text || ''), MAX_CONSOLE_TEXT),
          url: safeUrl(entryData.url || ''),
        })
        return
      }
      case 'Page.frameNavigated': {
        const frame = params.frame || {}
        if (frame.parentId) return
        write({
          type: 'navigate',
          target: target.label,
          url: safeUrl(frame.url || ''),
          name: frame.name || '',
        })
        return
      }
      case 'Page.navigatedWithinDocument': {
        write({ type: 'navigate.in-page', target: target.label, url: safeUrl(params.url || '') })
        return
      }
      default:
        return
    }
  } catch (error) {
    write({ type: 'capture.error', target: target.label, method, message: redactText(error && error.message, 1024) })
  }
}

function remoteText(arg) {
  if (!arg) return ''
  if (arg.type === 'string') return arg.value ?? ''
  if ('value' in arg) return String(arg.value)
  if (arg.description) return arg.description
  if (arg.preview) return arg.preview.description || JSON.stringify(arg.preview)
  return arg.type || ''
}

function start() {
  if (active) return status()
  fs.mkdirSync(captureDir(), { recursive: true })
  startedAt = Date.now()
  file = path.join(captureDir(), `platform-web-${stamp()}-${Math.random().toString(36).slice(2, 6)}.jsonl`)
  stream = fs.createWriteStream(file, { flags: 'a' })
  active = true
  bytes = 0
  eventCount = 0
  last = null
  unavailable.clear()
  write({
    type: 'capture.start',
    appVersion: app.getVersion(),
    platform: process.platform,
    startedAt: new Date(startedAt).toISOString(),
    targets: [...targets.values()].map((target) => ({
      target: target.label,
      platform: target.platform,
      kind: target.kind,
      url: safeUrl(target.wc.getURL()),
    })),
  })
  for (const id of targets.keys()) attach(id)
  notify()
  return status()
}

function stop(reason = 'manual') {
  if (!active) return status()
  const stoppedAt = Date.now()
  if (stream) {
    try {
      stream.write(`${JSON.stringify({
        at: new Date(stoppedAt).toISOString(),
        type: 'capture.stop',
        reason,
        durationMs: stoppedAt - startedAt,
        bytes,
        events: eventCount,
      })}\n`)
    } catch {}
  }
  active = false
  for (const entry of [...attached.values()]) detach(entry)
  if (stream) {
    try { stream.end() } catch {}
  }
  last = { file, bytes, events: eventCount, reason, startedAt, stoppedAt }
  stream = null
  notify()
  return status()
}

async function exportLast() {
  const source = (last && last.file) || (active ? file : '')
  if (!source || !fs.existsSync(source)) {
    throw new Error('还没有可导出的诊断日志，请先开始并停止一次捕获')
  }
  if (active) throw new Error('请先停止捕获再导出')
  const result = await dialog.showSaveDialog({
    title: '导出网页诊断日志',
    defaultPath: path.join(app.getPath('downloads'), `emulsion-platform-web-${stamp()}.jsonl`),
    filters: [{ name: 'JSON Lines', extensions: ['jsonl'] }],
  })
  if (result.canceled || !result.filePath) return null
  fs.copyFileSync(source, result.filePath)
  return { path: result.filePath }
}

function configure(options) {
  onStatusChange = (options && options.onStatusChange) || (() => {})
}

module.exports = { configure, track, start, stop, status, exportLast }
