import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { runTurn } from '../dist/agents/run-agent.js'
import { validateRunRequest } from '../dist/protocol/run-request.js'
import { mapChunk } from '../dist/protocol/stream-map.js'
import { fileURLToPath } from 'node:url'
import { resetPool } from '../dist/mcp/client.js'

after(() => resetPool(() => {}))

test('message IDs survive the runtime protocol', () => {
  assert.deepEqual(mapChunk({ type: 'text-delta', payload: { id: 'reply-2', text: 'done' } }), [{ kind: 'message_chunk', messageId: 'reply-2', text: 'done' }])
})

test('tool steps retain narration but only the final step becomes the answer', async () => {
  let calls = 0
  const model = {
    specificationVersion: 'v2', provider: 'fixture', modelId: 'fixture', supportedUrls: {},
    async doStream() {
      calls++
      const first = calls === 1
      return { stream: new ReadableStream({ start(controller) {
        controller.enqueue({ type: 'stream-start', warnings: [] })
        controller.enqueue({ type: 'text-start', id: 'text-0' })
        controller.enqueue({ type: 'text-delta', id: 'text-0', delta: first ? '先检查。' : '已经核验。' })
        controller.enqueue({ type: 'text-end', id: 'text-0' })
        if (first) controller.enqueue({ type: 'tool-call', toolCallId: 'echo-1', toolName: 'fixture_echo', input: JSON.stringify({ text: 'check' }) })
        controller.enqueue({ type: 'finish', finishReason: first ? 'tool-calls' : 'stop', usage: { inputTokens: 2, outputTokens: 2, totalTokens: 4 } })
        controller.close()
      } }) }
    },
  }
  const request = validateRunRequest({
    version: 1, baseURL: 'http://127.0.0.1:1/v1', model: 'fixture', task: 'check',
    mcpServers: [{ name: 'fixture', command: process.execPath, args: [fileURLToPath(new URL('./fixtures/fake-mcp-server.mjs', import.meta.url))], tools: ['echo'], env: {} }],
  })
  const events = []
  for await (const event of runTurn(request, { signal: new AbortController().signal, log() {}, model })) events.push(event)
  assert.equal(events.at(-1).stopReason, 'completed', JSON.stringify(events))
  const texts = events.filter(event => event.kind === 'message_chunk')
  assert.deepEqual(texts.map(event => event.text), ['先检查。', '已经核验。'])
  assert.notEqual(texts[0].messageId, texts[1].messageId)
  assert.deepEqual(events.find(event => event.kind === 'message_final'), { kind: 'message_final', messageId: texts[1].messageId, text: '已经核验。' })
})

test('built-in agent supplements custom identity with progress and verification rules', async () => {
  let system = ''
  const model = {
    specificationVersion: 'v2', provider: 'fixture', modelId: 'fixture', supportedUrls: {},
    async doStream(options) {
      system = options.prompt.filter(message => message.role === 'system').map(message => message.content).join('\n')
      return { stream: new ReadableStream({ start(controller) {
        controller.enqueue({ type: 'stream-start', warnings: [] })
        controller.enqueue({ type: 'text-start', id: 'reply' })
        controller.enqueue({ type: 'text-delta', id: 'reply', delta: '完成。' })
        controller.enqueue({ type: 'text-end', id: 'reply' })
        controller.enqueue({ type: 'finish', finishReason: 'stop', usage: { inputTokens: 2, outputTokens: 2, totalTokens: 4 } })
        controller.close()
      } }) }
    },
  }
  const request = validateRunRequest({ version: 1, baseURL: 'http://127.0.0.1:1/v1', model: 'fixture', task: 'hi', instructions: '你是策展助手', mcpServers: [] })
  const events = []
  for await (const event of runTurn(request, { signal: new AbortController().signal, log() {}, model })) events.push(event)
  assert.match(system, /你是策展助手/)
  assert.match(system, /进展/)
  assert.match(system, /核验/)
  assert.match(system, /简单问题/)
  assert.equal(events.at(-1).stopReason, 'completed')
  const final = events.find(event => event.kind === 'message_final')
  assert.equal(final.text, '完成。')
  assert.ok(final.messageId)
  assert.ok(events.some(event => event.kind === 'message_chunk' && event.messageId === final.messageId))
})

test('truncated generation keeps progress without declaring completion', async () => {
  const model = {
    specificationVersion: 'v2', provider: 'fixture', modelId: 'fixture', supportedUrls: {},
    async doStream() {
      return { stream: new ReadableStream({ start(controller) {
        controller.enqueue({ type: 'stream-start', warnings: [] })
        controller.enqueue({ type: 'text-start', id: 'partial' })
        controller.enqueue({ type: 'text-delta', id: 'partial', delta: '还在核对。' })
        controller.enqueue({ type: 'text-end', id: 'partial' })
        controller.enqueue({ type: 'finish', finishReason: 'length', usage: { inputTokens: 2, outputTokens: 2, totalTokens: 4 } })
        controller.close()
      } }) }
    },
  }
  const request = validateRunRequest({ version: 1, baseURL: 'http://127.0.0.1:1/v1', model: 'fixture', task: 'hi', mcpServers: [] })
  const events = []
  for await (const event of runTurn(request, { signal: new AbortController().signal, log() {}, model })) events.push(event)
  assert.equal(events.at(-1).kind, 'error')
  assert.equal(events.some(event => event.kind === 'message_final'), false)
  assert.equal(events.find(event => event.kind === 'message_chunk').text, '还在核对。')
})
