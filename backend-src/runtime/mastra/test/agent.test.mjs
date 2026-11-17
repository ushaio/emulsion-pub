// Agent 装配的端到端测试：用脚本化的 mock LanguageModelV4 驱动真实 Mastra Agent，
// 再用 test/fixtures/fake-mcp-server.mjs 起一个真 stdio MCP server，全程不连外网。
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { buildStreamInput, isAbortError, selectTools, streamEvents } from '../lib/agent.mjs'
import { validateRunRequest } from '../lib/protocol.mjs'

const MCP_FIXTURE = fileURLToPath(new URL('./fixtures/fake-mcp-server.mjs', import.meta.url))

/** 1×1 像素的真实 PNG 字节（base64，无 data: 前缀）。 */
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='
/** 1×1 像素的真实 GIF 字节：Mastra 会用图片签名校验 inline base64，非真图会被替换成文本占位。 */
const GIF_BASE64 = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

/**
 * 脚本化的 LanguageModelV4：第 n 次 doStream 返回 steps[n]（越界则重复最后一步）。
 * 形状与 @ai-sdk/provider 4.x 的 LanguageModelV4StreamPart 一致。
 */
function scriptedModel(steps) {
  let call = 0
  return {
    specificationVersion: 'v4',
    provider: 'emulsion-test',
    modelId: 'mock',
    supportedUrls: {},
    async doGenerate() {
      throw new Error('doGenerate is not used by agent.stream()')
    },
    async doStream() {
      const parts = steps[Math.min(call, steps.length - 1)]
      call += 1
      return {
        stream: new ReadableStream({
          start(controller) {
            for (const part of parts) controller.enqueue(part)
            controller.close()
          },
        }),
        request: { body: '{}' },
        response: {},
      }
    },
  }
}

const textStep = (text) => [
  { type: 'stream-start', warnings: [] },
  { type: 'text-start', id: 't1' },
  { type: 'text-delta', id: 't1', delta: text },
  { type: 'text-end', id: 't1' },
  {
    type: 'finish',
    finishReason: 'stop',
    usage: { inputTokens: { total: 11, noCache: 11, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 7, text: 7, reasoning: 0 } },
  },
]

async function collect(request, options) {
  const events = []
  for await (const event of streamEvents(request, options)) events.push(event)
  return events
}

test('streamEvents maps a text-only turn to events and usage', async () => {
  const request = validateRunRequest({ version: 1, baseURL: 'http://127.0.0.1:1/v1', model: 'provider:model', task: 'hi', instructions: 'be brief' })
  const events = await collect(request, { model: scriptedModel([textStep('hello world')]) })

  assert.deepEqual(
    events.filter((event) => event.kind === 'message_chunk').map((event) => event.text),
    ['hello world'],
  )
  const usage = events.at(-1)
  assert.equal(usage.kind, 'usage')
  assert.deepEqual(usage.usage, { inputTokens: 11, outputTokens: 7, reasoningTokens: 0, cacheReadTokens: 0 })
})

test('streamEvents maps reasoning deltas to thought chunks', async () => {
  const request = validateRunRequest({ version: 1, baseURL: 'http://127.0.0.1:1/v1', model: 'provider:model', task: 'hi' })
  const steps = [
    [
      { type: 'stream-start', warnings: [] },
      { type: 'reasoning-delta', id: 'r1', delta: 'why' },
      ...textStep('done'),
    ],
  ]
  const events = await collect(request, { model: scriptedModel(steps) })
  assert.deepEqual(
    events.filter((event) => event.kind === 'thought_chunk').map((event) => event.text),
    ['why'],
  )
})

test('streamEvents runs a real MCP tool through a whitelist', async () => {
  const request = validateRunRequest({
    version: 1,
    baseURL: 'http://127.0.0.1:1/v1',
    model: 'provider:model',
    task: 'echo hi',
    maxSteps: 3,
    mcpServers: [{ name: 'fake', command: process.execPath, args: [MCP_FIXTURE], tools: ['echo'] }],
  })
  const steps = [
    [
      { type: 'stream-start', warnings: [] },
      { type: 'tool-call', toolCallId: 'call-1', toolName: 'fake_echo', input: JSON.stringify({ text: 'hi' }) },
      { type: 'finish', finishReason: 'tool-calls', usage: { inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 2, text: 0, reasoning: 0 } } },
    ],
    textStep('finished'),
  ]
  const events = await collect(request, { model: scriptedModel(steps) })

  const call = events.find((event) => event.kind === 'tool_call')
  assert.deepEqual(call, {
    kind: 'tool_call',
    toolCallId: 'call-1',
    toolTitle: 'echo',
    toolKind: 'mcp',
    toolStatus: 'in_progress',
    toolInput: { text: 'hi' },
  })

  const update = events.find((event) => event.kind === 'tool_call_update')
  assert.equal(update.toolCallId, 'call-1')
  assert.equal(update.toolTitle, 'echo')
  assert.equal(update.toolStatus, 'completed')
  assert.match(JSON.stringify(update.toolOutput), /echo:hi/)

  assert.deepEqual(
    events.filter((event) => event.kind === 'message_chunk').map((event) => event.text),
    ['finished'],
  )
})

test('selectTools keeps only whitelisted tools of known servers', () => {
  const tools = { fake_echo: { id: 'a' }, fake_secret: { id: 'b' }, other_echo: { id: 'c' } }
  const selected = selectTools(tools, [{ name: 'fake', tools: ['echo'] }])
  assert.deepEqual(Object.keys(selected), ['fake_echo'])
  assert.deepEqual(selectTools(tools, [{ name: 'fake', tools: [] }]), {})
  assert.deepEqual(selectTools(undefined, [{ name: 'fake', tools: ['echo'] }]), {})
})

test('an aborted signal does not yield engine errors', async () => {
  const request = validateRunRequest({ version: 1, baseURL: 'http://127.0.0.1:1/v1', model: 'provider:model', task: 'hi' })
  const controller = new AbortController()
  controller.abort()
  let events = []
  try {
    events = await collect(request, { model: scriptedModel([textStep('should not stream')]), signal: controller.signal })
  } catch (cause) {
    // 取消时 Mastra 可能抛 AbortError，也可能正常结束；两种都算符合预期。
    assert.equal(isAbortError(cause), true, `unexpected error: ${cause?.message ?? cause}`)
    return
  }
  assert.deepEqual(
    events.filter((event) => event.kind === 'error'),
    [],
  )
})

test('temperature and reasoningEffort reach the model call', async () => {
  const request = validateRunRequest({
    version: 1,
    baseURL: 'http://127.0.0.1:1/v1',
    model: 'provider:model',
    task: 'hi',
    temperature: 0.3,
    reasoningEffort: 'high',
  })
  const seen = []
  const base = scriptedModel([textStep('ok')])
  const model = {
    ...base,
    async doStream(options) {
      seen.push(options)
      return base.doStream(options)
    },
  }
  await collect(request, { model })
  assert.equal(seen.length, 1)
  // @mastra/core 1.79 把 modelSettings.temperature 透传到 AI SDK 的 call options
  // （顶层的 temperature 选项会被静默忽略，所以这里锁住真正的通路）。
  assert.equal(seen[0].temperature, 0.3)
  assert.equal(seen[0].providerOptions?.emulsion?.reasoningEffort, 'high')
})

test('buildStreamInput keeps a plain string without images and builds parts with images', () => {
  const plain = validateRunRequest({ version: 1, baseURL: 'http://127.0.0.1:1/v1', model: 'p:m', task: 'hi' })
  assert.equal(buildStreamInput(plain), 'hi')

  const withImages = validateRunRequest({
    version: 1,
    baseURL: 'http://127.0.0.1:1/v1',
    model: 'p:m',
    task: '描述这张图',
    images: [{ mediaType: 'image/png', data: PNG_BASE64 }],
  })
  assert.deepEqual(buildStreamInput(withImages), {
    role: 'user',
    content: [
      { type: 'text', text: '描述这张图' },
      { type: 'image', image: PNG_BASE64, mediaType: 'image/png' },
    ],
  })
})

test('streamEvents feeds image parts to the model prompt', async () => {
  const request = validateRunRequest({
    version: 1,
    baseURL: 'http://127.0.0.1:1/v1',
    model: 'provider:model',
    task: '描述这张图',
    images: [
      { mediaType: 'image/png', data: PNG_BASE64 },
      { mediaType: 'image/gif', data: GIF_BASE64 },
    ],
  })
  const seen = []
  const base = scriptedModel([textStep('我看到了')])
  const model = {
    ...base,
    async doStream(options) {
      seen.push(options)
      return base.doStream(options)
    },
  }
  const events = await collect(request, { model })
  assert.equal(seen.length, 1)

  // Mastra 把 AI SDK v5 的 image part 转成 provider v4 的 file part；
  // 只要 base64 与本轮 task 都在 prompt 里，模型就真的看到了图。
  const prompt = seen[0].prompt
  const userMessage = prompt.find((message) => message.role === 'user')
  assert.ok(userMessage, 'prompt has no user message')
  assert.ok(Array.isArray(userMessage.content), 'user content should be multipart when images are present')

  const textPart = userMessage.content.find((part) => part.type === 'text')
  assert.equal(textPart.text, '描述这张图')

  const imageParts = userMessage.content.filter((part) => part.type !== 'text')
  assert.equal(imageParts.length, 2)
  assert.deepEqual(
    imageParts.map((part) => part.mediaType),
    ['image/png', 'image/gif'],
  )
  // Mastra 把 inline base64 放进 provider v4 的 file part：{ data: { type: 'data', data } }。
  assert.deepEqual(
    imageParts.map((part) => part.data),
    [
      { type: 'data', data: PNG_BASE64 },
      { type: 'data', data: GIF_BASE64 },
    ],
  )

  assert.deepEqual(
    events.filter((event) => event.kind === 'message_chunk').map((event) => event.text),
    ['我看到了'],
  )
})

test('isAbortError recognizes abort shapes', () => {
  assert.equal(isAbortError(Object.assign(new Error('aborted'), { name: 'AbortError' })), true)
  assert.equal(isAbortError(new Error('This operation was aborted')), true)
  assert.equal(isAbortError(new Error('boom')), false)
  assert.equal(isAbortError(undefined), false)
})
