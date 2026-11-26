// HTTP 服务测试：直接调 app.fetch，不真的监听端口——测的是鉴权、SSE 帧、
// 终止事件兜底与取消，而不是操作系统套接字。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApp } from '../dist/server.js'

const TOKEN = 'test-token-0123456789abcdef'

const silentLog = () => {}

function buildApp(runTurn, overrides = {}) {
  return createApp(
    {
      version: 'test',
      startedAt: Date.now(),
      log: silentLog,
      maxConcurrentRuns: 2,
      runTurn,
      resetTools: async () => {},
      ...overrides,
    },
    TOKEN,
  )
}

function call(app, path, { method = 'POST', body, token = TOKEN } = {}) {
  const headers = {}
  if (token) headers.authorization = `Bearer ${token}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  // Hono 4.13 的 app.fetch 只认 Request 实例（传字符串会在 getPath 里炸）。
  return app.fetch(new Request(`http://127.0.0.1${path}`, { method, headers, body }))
}

/** 把 SSE 响应体拆成事件数组；忽略心跳与其他字段。 */
async function readEvents(response) {
  const text = await response.text()
  return text
    .split('\n\n')
    .map((block) => block.split('\n').find((line) => line.startsWith('data: ')))
    .filter(Boolean)
    .map((line) => JSON.parse(line.slice('data: '.length)))
}

const VALID_REQUEST = { version: 1, baseURL: 'http://127.0.0.1:52009/v1', model: 'provider:model', task: 'hi' }

test('rejects requests without the bearer token', async () => {
  const { app } = buildApp(async function* () {})
  const response = await call(app, '/health', { method: 'GET', token: '' })
  assert.equal(response.status, 401)
})

test('rejects a malformed RunRequest with 400 and a readable error', async () => {
  const { app } = buildApp(async function* () {})
  const response = await call(app, '/run', { body: JSON.stringify({ ...VALID_REQUEST, version: 2 }) })
  assert.equal(response.status, 400)
  const payload = await response.json()
  assert.match(payload.error, /request\.version must be 1/)
})

test('streams events as SSE and sets X-Run-Id', async () => {
  const { app } = buildApp(async function* () {
    yield { kind: 'message_chunk', text: '第一段' }
    yield { kind: 'message_final', text: '第一段' }
    yield { kind: 'stop', stopReason: 'completed' }
  })
  const response = await call(app, '/run', { body: JSON.stringify(VALID_REQUEST) })
  assert.equal(response.status, 200)
  assert.ok((response.headers.get('x-run-id') ?? '').length > 0)
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/)
  const events = await readEvents(response)
  assert.deepEqual(events.map((event) => event.kind), ['message_chunk', 'message_final', 'stop'])
})

test('appends an error event when the runner never settles', async () => {
  const { app } = buildApp(async function* () {
    yield { kind: 'message_chunk', text: '半截回答' }
  })
  const events = await readEvents(await call(app, '/run', { body: JSON.stringify(VALID_REQUEST) }))
  assert.deepEqual(events.map((event) => event.kind), ['message_chunk', 'error'])
  assert.match(events.at(-1).error, /without a terminal event/)
})

test('turns a thrown runner error into an error event', async () => {
  const { app } = buildApp(async function* () {
    throw new Error('模型不可达')
  })
  const events = await readEvents(await call(app, '/run', { body: JSON.stringify(VALID_REQUEST) }))
  assert.equal(events.at(-1).kind, 'error')
  assert.equal(events.at(-1).error, '模型不可达')
})

test('cancel aborts the run and emits stop(cancelled)', async () => {
  const { app, registry } = buildApp(async function* (_request, { signal }) {
    yield { kind: 'message_chunk', text: '开始' }
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
    yield { kind: 'stop', stopReason: 'cancelled' }
  })

  const response = await call(app, '/run', { body: JSON.stringify(VALID_REQUEST) })
  const runId = response.headers.get('x-run-id')
  assert.ok(runId)

  const events = []
  const body = response.body
  const reader = body.getReader()
  // 先读到第一条正文，确认流已经建立，再发取消。
  const decoder = new TextDecoder()
  while (events.length === 0) {
    const { value, done } = await reader.read()
    if (done) break
    const frames = decoder
      .decode(value, { stream: true })
      .split('\n\n')
      .map((block) => block.split('\n').find((line) => line.startsWith('data: ')))
      .filter(Boolean)
    for (const frame of frames) events.push(JSON.parse(frame.slice('data: '.length)))
  }

  const cancelled = await call(app, '/cancel', { body: JSON.stringify({ runId }) })
  assert.equal(cancelled.status, 200)
  assert.equal((await cancelled.json()).cancelled, true)

  // 把剩余的流读完：取消后必须还有一条 stop(cancelled) 收尾。
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    const frames = decoder
      .decode(value, { stream: true })
      .split('\n\n')
      .map((block) => block.split('\n').find((line) => line.startsWith('data: ')))
      .filter(Boolean)
    for (const frame of frames) events.push(JSON.parse(frame.slice('data: '.length)))
  }
  assert.equal(events.at(-1).kind, 'stop')
  assert.equal(events.at(-1).stopReason, 'cancelled')
  assert.equal(registry.size, 0)
})

test('cancel is idempotent for unknown run ids', async () => {
  const { app } = buildApp(async function* () {})
  const response = await call(app, '/cancel', { body: JSON.stringify({ runId: 'missing' }) })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).cancelled, false)
})

test('rejects concurrent runs beyond the limit with 429', async () => {
  const { app } = buildApp(
    async function* (_request, { signal }) {
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
      yield { kind: 'stop', stopReason: 'cancelled' }
    },
    { maxConcurrentRuns: 1 },
  )
  const first = await call(app, '/run', { body: JSON.stringify(VALID_REQUEST) })
  const runId = first.headers.get('x-run-id')
  const second = await call(app, '/run', { body: JSON.stringify(VALID_REQUEST) })
  assert.equal(second.status, 429)
  await call(app, '/cancel', { body: JSON.stringify({ runId }) })
  for await (const _chunk of first.body) {
    // 读完让响应收尾，避免悬挂的 reader 影响后续用例。
  }
})

test('mcp reload pokes resetTools', async () => {
  let reloaded = 0
  const { app } = buildApp(async function* () {}, { resetTools: async () => void (reloaded += 1) })
  const response = await call(app, '/mcp/reload')
  assert.equal(response.status, 200)
  assert.equal(reloaded, 1)
})

test('health reports uptime and run count', async () => {
  const { app } = buildApp(async function* () {})
  const payload = await (await call(app, '/health', { method: 'GET' })).json()
  assert.equal(payload.ok, true)
  assert.equal(payload.version, 'test')
  assert.equal(payload.runs, 0)
  assert.ok(payload.uptimeMs >= 0)
})
