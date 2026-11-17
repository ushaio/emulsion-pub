// main.mjs 的进程级契约：stdin 一行 RunRequest，stdout 只有事件行，退出码表达成败。
// 快乐路径用一个本机假 OpenAI 兼容 SSE 服务（loopback，无外网）。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const MAIN = fileURLToPath(new URL('../main.mjs', import.meta.url))

/** 1×1 像素的真实 PNG 字节（base64，无 data: 前缀）。 */
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='
/**
 * 1×1 像素的真实 GIF 字节。必须是真图：@mastra/core 会用图片签名校验 inline base64，
 * 认不出签名的图会被换成 "[Attachment unavailable: …]" 文本（实测），
 * 那样这条断言就测不到 image_url 了。
 */
const GIF_BASE64 = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
function runCli(input) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MAIN], { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
    child.stdin.end(input)
  })
}

function parseEvents(stdout) {
  return stdout
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line))
}

test('reports invalid JSON on stdin as an error event and exits 1', async () => {
  const { code, stdout } = await runCli('{not json')
  const events = parseEvents(stdout)
  assert.equal(code, 1)
  assert.equal(events.length, 1)
  assert.equal(events[0].kind, 'error')
  assert.match(events[0].error, /not valid JSON/)
})

test('reports a missing RunRequest as an error event and exits 1', async () => {
  const { code, stdout } = await runCli('')
  const events = parseEvents(stdout)
  assert.equal(code, 1)
  assert.deepEqual(events[0], { kind: 'error', error: 'RunRequest is missing on stdin' })
})

test('rejects a non-loopback baseURL without touching the network', async () => {
  const request = { version: 1, baseURL: 'https://api.example.com/v1', model: 'p:m', task: 'hi', mcpServers: [] }
  const { code, stdout } = await runCli(JSON.stringify(request))
  const events = parseEvents(stdout)
  assert.equal(code, 1)
  assert.equal(events.length, 1)
  assert.equal(events[0].kind, 'error')
  assert.match(events[0].error, /baseURL must start with http:\/\/127\.0\.0\.1:/)
})

/**
 * 假 OpenAI 兼容端点：记录最后一次请求体，按 deltas 回 SSE。
 * 只监听 127.0.0.1，不连外网。
 */
async function startFakeEndpoint(deltas) {
  const state = { body: null }
  const server = createServer((request, response) => {
    if (request.method !== 'POST' || !request.url.endsWith('/chat/completions')) {
      response.writeHead(404).end()
      return
    }
    const chunks = []
    request.on('data', (chunk) => chunks.push(chunk))
    request.on('end', () => {
      state.body = Buffer.concat(chunks).toString('utf8')
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
      const chunk = (delta, extra = {}) => `data: ${JSON.stringify({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: 'p:m', choices: [{ index: 0, delta, finish_reason: null }], ...extra })}\n\n`
      deltas.forEach((text, index) => response.write(chunk(index === 0 ? { role: 'assistant', content: text } : { content: text })))
      response.write(
        `data: ${JSON.stringify({
          id: 'chatcmpl-1',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'p:m',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
        })}\n\n`,
      )
      response.write('data: [DONE]\n\n')
      response.end()
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: server.address().port,
    get body() {
      return state.body
    },
    readBody: () => JSON.parse(state.body ?? '{}'),
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

test('streams a full turn from a loopback OpenAI-compatible endpoint', async () => {
  const endpoint = await startFakeEndpoint(['hello ', 'world'])
  try {
    const request = { version: 1, baseURL: `http://127.0.0.1:${endpoint.port}/v1`, model: 'p:m', task: 'hi', mcpServers: [] }
    const { code, stdout, stderr } = await runCli(JSON.stringify(request))
    const events = parseEvents(stdout)
    assert.equal(code, 0, `stderr: ${stderr}`)
    assert.deepEqual(
      events.filter((event) => event.kind === 'message_chunk').map((event) => event.text),
      ['hello ', 'world'],
    )
    const usage = events.find((event) => event.kind === 'usage')
    assert.equal(usage.usage.inputTokens, 5)
    assert.equal(usage.usage.outputTokens, 2)
    assert.deepEqual(events.at(-2), { kind: 'message_final', text: 'hello world' })
    assert.deepEqual(events.at(-1), { kind: 'stop', stopReason: 'completed' })
    // 无图片时 user content 仍是纯字符串（与旧行为一致）。
    assert.equal(endpoint.readBody().messages.at(-1).content, 'hi')
  } finally {
    await endpoint.close()
  }
})

test('sends images to the proxy as OpenAI-compatible image_url data URLs', async () => {
  const endpoint = await startFakeEndpoint(['我看到了'])
  try {
    const request = {
      version: 1,
      baseURL: `http://127.0.0.1:${endpoint.port}/v1`,
      model: 'p:m',
      task: '描述这张图',
      images: [
        { mediaType: 'image/png', data: PNG_BASE64 },
        { mediaType: 'image/gif', data: GIF_BASE64 },
      ],
      mcpServers: [],
    }
    const { code, stdout, stderr } = await runCli(JSON.stringify(request))
    assert.equal(code, 0, `stderr: ${stderr}`)
    assert.deepEqual(
      parseEvents(stdout).filter((event) => event.kind === 'message_chunk').map((event) => event.text),
      ['我看到了'],
    )

    // 关键断言：模型真正收到的 HTTP 请求体里图片是 OpenAI 兼容的 image_url data URL，
    // 不是某个只在我们进程内存在的中间结构。
    const body = endpoint.readBody()
    const user = body.messages.find((message) => message.role === 'user')
    assert.ok(Array.isArray(user.content), 'user content should be multipart')
    assert.deepEqual(user.content[0], { type: 'text', text: '描述这张图' })
    const imageParts = user.content.filter((part) => part.type === 'image_url')
    assert.equal(imageParts.length, 2)
    assert.deepEqual(imageParts[0].image_url, { url: `data:image/png;base64,${PNG_BASE64}` })
    assert.deepEqual(imageParts[1].image_url, { url: `data:image/gif;base64,${GIF_BASE64}` })
    // 原始请求体里必须是 data: 前缀的 URL（而不是裸 base64 或本地路径）。
    assert.ok(endpoint.body.includes('"image_url"'))
    assert.ok(endpoint.body.includes('"url":"data:image/png;base64,'))
    assert.ok(!endpoint.body.includes('Attachment unavailable'))
  } finally {
    await endpoint.close()
  }
})

test('an unreachable loopback endpoint ends in an error event and exit 1', { timeout: 60000 }, async () => {
  const request = { version: 1, baseURL: 'http://127.0.0.1:1/v1', model: 'p:m', task: 'hi', mcpServers: [] }
  const { code, stdout } = await runCli(JSON.stringify(request))
  const events = parseEvents(stdout)
  assert.equal(code, 1)
  assert.equal(events[0].kind, 'error')
  assert.ok(events.every((event) => event.kind !== 'stop'))
})
