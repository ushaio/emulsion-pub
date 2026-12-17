// Mastra fullStream chunk → Event 的映射测试（payload 形状取自 @mastra/core@1.79.0 实测输出）。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mapChunk, normalizeUsage, stripServerPrefix } from '../dist/protocol/stream-map.js'

const servers = ['emulsion-desktop', 'emulsion']

test('text-delta becomes a message_chunk', () => {
  assert.deepEqual(mapChunk({ type: 'text-delta', payload: { id: 't1', text: 'hello' } }), [{ kind: 'message_chunk', messageId: 't1', text: 'hello' }])
  assert.deepEqual(mapChunk({ type: 'text-delta', payload: { id: 't1', text: '' } }), [])
})

test('reasoning-delta becomes a thought_chunk', () => {
  assert.deepEqual(mapChunk({ type: 'reasoning-delta', payload: { id: 'r1', text: 'thinking' } }), [{ kind: 'thought_chunk', text: 'thinking' }])
})

test('tool-call becomes an in_progress mcp tool_call with the server prefix stripped', () => {
  const [event] = mapChunk({ type: 'tool-call', payload: { toolCallId: 'call-1', toolName: 'emulsion-desktop_page_read_context', args: { pageId: 'p1' } } }, { serverNames: servers })
  assert.deepEqual(event, {
    kind: 'tool_call',
    toolCallId: 'call-1',
    toolTitle: 'page_read_context',
    toolKind: 'mcp',
    toolStatus: 'in_progress',
    toolInput: { pageId: 'p1' },
  })
})

test('tool-result becomes a completed tool_call_update, carrying args when present', () => {
  const [event] = mapChunk(
    { type: 'tool-result', payload: { toolCallId: 'call-1', toolName: 'emulsion-desktop_page_read_context', args: { pageId: 'p1' }, result: { images: 2 } } },
    { serverNames: servers },
  )
  assert.deepEqual(event, {
    kind: 'tool_call_update',
    toolCallId: 'call-1',
    toolTitle: 'page_read_context',
    toolKind: 'mcp',
    toolStatus: 'completed',
    toolOutput: { images: 2 },
    toolInput: { pageId: 'p1' },
  })
})

test('tool-result without args leaves toolInput off the event', () => {
  const [event] = mapChunk(
    { type: 'tool-result', payload: { toolCallId: 'call-1', toolName: 'emulsion-desktop_page_read_context', result: { images: 2 } } },
    { serverNames: servers },
  )
  assert.equal('toolInput' in event, false)
})

test('tool-error becomes a failed tool_call_update carrying the error text', () => {
  const [event] = mapChunk({ type: 'tool-error', payload: { toolCallId: 'call-2', toolName: 'emulsion_zine_read', error: new Error('tool blew up') } }, { serverNames: servers })
  assert.equal(event.kind, 'tool_call_update')
  assert.equal(event.toolStatus, 'failed')
  assert.equal(event.toolOutput, 'tool blew up')
  assert.equal(event.toolTitle, 'zine_read')
})

test('tool-output-denied is reported as failed', () => {
  const [event] = mapChunk({ type: 'tool-output-denied', payload: { toolCallId: 'c', toolName: 'emulsion_x' } }, { serverNames: servers })
  assert.equal(event.toolStatus, 'failed')
  assert.equal(event.toolTitle, 'x')
})

test('finish becomes a usage event with the Go Usage field names', () => {
  const [event] = mapChunk({
    type: 'finish',
    payload: {
      output: { usage: { inputTokens: 32, outputTokens: 10, totalTokens: 42, reasoningTokens: 2, cachedInputTokens: 3 } },
      stepResult: { reason: 'stop' },
    },
  })
  assert.deepEqual(event, { kind: 'usage', usage: { inputTokens: 32, outputTokens: 10, reasoningTokens: 2, cacheReadTokens: 3 } })
})

test('error chunk becomes an error event', () => {
  assert.deepEqual(mapChunk({ type: 'error', payload: { error: new Error('boom') } }), [{ kind: 'error', error: 'boom' }])
})

test('structural chunks are dropped', () => {
  for (const type of ['start', 'step-start', 'text-start', 'text-end', 'reasoning-start', 'reasoning-end', 'step-finish', 'abort', 'raw', 'unknown']) {
    assert.deepEqual(mapChunk({ type, payload: {} }), [], `unexpected events for ${type}`)
  }
})

test('stripServerPrefix prefers the longest matching server name', () => {
  assert.equal(stripServerPrefix('emulsion-desktop_page_read_context', servers), 'page_read_context')
  assert.equal(stripServerPrefix('emulsion_zine_read', servers), 'zine_read')
  assert.equal(stripServerPrefix('other_tool', servers), 'other_tool')
  assert.equal(stripServerPrefix('emulsion_', servers), 'emulsion_')
  assert.equal(stripServerPrefix(undefined, servers), '')
})

test('normalizeUsage tolerates missing and nested fields', () => {
  assert.deepEqual(normalizeUsage(undefined), { inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cacheReadTokens: 0 })
  assert.deepEqual(normalizeUsage({ inputTokens: 5, outputTokens: 6 }), { inputTokens: 5, outputTokens: 6, reasoningTokens: 0, cacheReadTokens: 0 })
  assert.deepEqual(
    normalizeUsage({ inputTokens: 5, outputTokens: 6, outputTokenDetails: { reasoningTokens: 2 }, inputTokenDetails: { cacheReadTokens: 4 } }),
    { inputTokens: 5, outputTokens: 6, reasoningTokens: 2, cacheReadTokens: 4 },
  )
})
