// RunRequest 校验 + Event 构造的单元测试（HTTP 传输版：校验对象从「一行文本」
// 变成「body 文本」，规则与文案保持不变）。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DEFAULT_MAX_STEPS,
  MAX_IMAGES,
  MAX_REQUEST_BYTES,
  ProtocolError,
  parseRunRequest,
  validateRunRequest,
} from '../dist/protocol/run-request.js'
import {
  errorEvent,
  isTerminal,
  messageChunk,
  messageFinal,
  stopEvent,
  thoughtChunk,
  toolCall,
  toolCallUpdate,
  usageEvent,
} from '../dist/protocol/event.js'

const BASE = { version: 1, baseURL: 'http://127.0.0.1:52009/v1', model: 'provider:model', task: 'hi' }

// 1×1 像素的真实 PNG 字节（base64，无 data: 前缀）。JPEG_BASE64 只是同形状的合法
// base64 字节：协议层只校验 base64 形状，不解析图像内容。
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='
const JPEG_BASE64 = 'ZW11bHNpb24taW1hZ2UtZml4dHVyZQ=='

function rejects(value, pattern) {
  assert.throws(() => validateRunRequest(value), (cause) => {
    assert.ok(cause instanceof ProtocolError, `expected ProtocolError, got ${cause?.name}`)
    assert.match(cause.message, pattern)
    return true
  })
}

test('accepts a minimal request and applies defaults', () => {
  const request = validateRunRequest(BASE)
  assert.deepEqual(request, {
    version: 1,
    baseURL: 'http://127.0.0.1:52009/v1',
    model: 'provider:model',
    instructions: '',
    task: 'hi',
    workspace: '',
    maxSteps: DEFAULT_MAX_STEPS,
    temperature: undefined,
    reasoningEffort: undefined,
    images: [],
    mcpServers: [],
    requiredTools: [],
  })
})

test('keeps optional fields and normalizes mcpServers', () => {
  const request = validateRunRequest({
    ...BASE,
    instructions: 'you are emulsion',
    maxSteps: 5,
    temperature: 0.7,
    reasoningEffort: 'high',
    mcpServers: [{ name: 'emulsion-desktop', command: 'C:\\app\\emulsion.exe', args: ['--desktop-mcp'], env: { A: '1' }, tools: ['page_read_context'] }],
  })
  assert.equal(request.maxSteps, 5)
  assert.equal(request.temperature, 0.7)
  assert.equal(request.reasoningEffort, 'high')
  assert.deepEqual(request.mcpServers, [
    { name: 'emulsion-desktop', command: 'C:\\app\\emulsion.exe', args: ['--desktop-mcp'], env: { A: '1' }, tools: ['page_read_context'] },
  ])
})

test('accepts an absolute workspace and rejects relative ones', () => {
  assert.equal(validateRunRequest({ ...BASE, workspace: 'D:\\work\\articles' }).workspace, 'D:\\work\\articles')
  assert.equal(validateRunRequest({ ...BASE, workspace: '/Users/me/articles' }).workspace, '/Users/me/articles')
  rejects({ ...BASE, workspace: 'relative/path' }, /workspace must be an absolute path/)
  rejects({ ...BASE, workspace: 42 }, /workspace must be a string/)
})

test('rejects a wrong protocol version', () => rejects({ ...BASE, version: 2 }, /request\.version must be 1/))

test('keeps required tool names and rejects malformed requirements', () => {
  assert.deepEqual(validateRunRequest({ ...BASE, requiredTools: ['photos_context', 'photos_context'] }).requiredTools, ['photos_context'])
  for (const requiredTools of [null, 'photos_context', [''], [' photos_context'], [42]]) {
    rejects({ ...BASE, requiredTools }, /requiredTools must be an array/)
  }
})
test('rejects a non-loopback baseURL', () => {
  rejects({ ...BASE, baseURL: 'https://api.example.com/v1' }, /baseURL must start with http:\/\/127\.0\.0\.1:/)
  rejects({ ...BASE, baseURL: 'http://localhost:1234/v1' }, /baseURL must start with/)
  rejects({ ...BASE, baseURL: undefined }, /baseURL must start with/)
})
test('rejects a blank task', () => {
  rejects({ ...BASE, task: '' }, /task must be a non-empty string/)
  rejects({ ...BASE, task: '   ' }, /task must be a non-empty string/)
  rejects({ ...BASE, task: 42 }, /task must be a non-empty string/)
})
test('rejects a blank model', () => rejects({ ...BASE, model: '' }, /model must be a non-empty string/))
test('rejects invalid maxSteps / temperature / reasoningEffort', () => {
  rejects({ ...BASE, maxSteps: 0 }, /maxSteps must be a positive integer/)
  rejects({ ...BASE, maxSteps: 2.5 }, /maxSteps must be a positive integer/)
  rejects({ ...BASE, temperature: 3 }, /temperature must be a number between 0 and 2/)
  rejects({ ...BASE, temperature: '0.5' }, /temperature must be a number between 0 and 2/)
  rejects({ ...BASE, reasoningEffort: 'max' }, /reasoningEffort must be one of low\|medium\|high/)
})
test('rejects malformed mcpServers', () => {
  rejects({ ...BASE, mcpServers: {} }, /mcpServers must be an array/)
  rejects({ ...BASE, mcpServers: [{ command: 'x' }] }, /mcpServers\[0\]\.name must be a non-empty string/)
  rejects({ ...BASE, mcpServers: [{ name: 'a', command: '' }] }, /mcpServers\[0\]\.command must be a non-empty string/)
  rejects({ ...BASE, mcpServers: [{ name: 'a', command: 'x', args: [1] }] }, /mcpServers\[0\]\.args must be an array of strings/)
  rejects({ ...BASE, mcpServers: [{ name: 'a', command: 'x', env: { K: 1 } }] }, /mcpServers\[0\]\.env\.K must be a string/)
  rejects({ ...BASE, mcpServers: [{ name: 'a', command: 'x', tools: [''] }] }, /mcpServers\[0\]\.tools must be an array of non-empty strings/)
  rejects(
    { ...BASE, mcpServers: [{ name: 'a', command: 'x' }, { name: 'a', command: 'y' }] },
    /mcpServers\[1\]\.name "a" is duplicated/,
  )
})

test('accepts images and normalizes them', () => {
  const request = validateRunRequest({
    ...BASE,
    images: [
      { mediaType: 'image/jpeg', data: JPEG_BASE64 },
      { mediaType: 'image/png', data: PNG_BASE64, extra: 'dropped' },
    ],
  })
  assert.deepEqual(request.images, [
    { mediaType: 'image/jpeg', data: JPEG_BASE64 },
    { mediaType: 'image/png', data: PNG_BASE64 },
  ])
  // 省略与 null 都视为无图片。
  assert.deepEqual(validateRunRequest({ ...BASE, images: null }).images, [])
  assert.deepEqual(validateRunRequest({ ...BASE, images: [] }).images, [])
  // 8 张仍合法（上限由 Go 决定，这里只卡数量），无填充 base64 也接受。
  const eight = Array.from({ length: MAX_IMAGES }, () => ({ mediaType: 'image/png', data: '/9j/4A' }))
  assert.equal(validateRunRequest({ ...BASE, images: eight }).images.length, MAX_IMAGES)
})

test('rejects malformed images', () => {
  rejects({ ...BASE, images: {} }, /images must be an array/)
  rejects({ ...BASE, images: ['x'] }, /images\[0\] must be an object/)
  rejects({ ...BASE, images: [{ mediaType: 'image/jpeg' }] }, /images\[0\]\.data must be a non-empty base64 string/)
  rejects({ ...BASE, images: [{ mediaType: 'image/jpeg', data: '' }] }, /images\[0\]\.data must be a non-empty base64 string/)
  rejects({ ...BASE, images: [{ mediaType: 'image/jpeg', data: 'not base64!' }] }, /images\[0\]\.data must be a non-empty base64 string/)
  rejects({ ...BASE, images: [{ mediaType: 'image/jpeg', data: 'data:image/png;base64,AAAA' }] }, /images\[0\]\.data must be a non-empty base64 string/)
  rejects({ ...BASE, images: [{ mediaType: 'image/jpeg', data: 'AAAA\nBBBB' }] }, /images\[0\]\.data must be a non-empty base64 string/)
  rejects({ ...BASE, images: [{ data: JPEG_BASE64 }] }, /images\[0\]\.mediaType must be a string starting with image\//)
  rejects({ ...BASE, images: [{ mediaType: 'text/plain', data: JPEG_BASE64 }] }, /mediaType must be a string starting with image\//)
  rejects({ ...BASE, images: [{ mediaType: 'image/jpeg', data: 42 }] }, /images\[0\]\.data must be a non-empty base64 string/)
  const tooMany = Array.from({ length: MAX_IMAGES + 1 }, () => ({ mediaType: 'image/png', data: PNG_BASE64 }))
  rejects({ ...BASE, images: tooMany }, /images must contain at most 8 items, got 9/)
})

test('parseRunRequest parses a JSON body and reports syntax errors as ProtocolError', () => {
  assert.equal(parseRunRequest(JSON.stringify(BASE)).task, 'hi')
  assert.throws(() => parseRunRequest('{'), /request is not valid JSON/)
  assert.throws(() => parseRunRequest('   '), /request body is empty/)
  assert.throws(() => parseRunRequest(`{"version":1,"pad":"${'x'.repeat(MAX_REQUEST_BYTES)}"}`), /exceeds/)
})

test('event builders use the Go Event json tags', () => {
  assert.deepEqual(messageChunk('a', 'm1'), { kind: 'message_chunk', messageId: 'm1', text: 'a' })
  assert.deepEqual(thoughtChunk('think'), { kind: 'thought_chunk', text: 'think' })
  assert.deepEqual(toolCall({ toolCallId: 'c1', toolTitle: 'page_read_context', toolInput: { id: 1 } }), {
    kind: 'tool_call',
    toolCallId: 'c1',
    toolTitle: 'page_read_context',
    toolKind: 'mcp',
    toolStatus: 'in_progress',
    toolInput: { id: 1 },
  })
  assert.deepEqual(toolCallUpdate({ toolCallId: 'c1', toolTitle: 'page_read_context', toolStatus: 'completed', toolOutput: 'ok' }), {
    kind: 'tool_call_update',
    toolCallId: 'c1',
    toolTitle: 'page_read_context',
    toolKind: 'mcp',
    toolStatus: 'completed',
    toolOutput: 'ok',
  })
  assert.deepEqual(usageEvent({ inputTokens: 1, outputTokens: 2, reasoningTokens: 3, cacheReadTokens: 4 }), {
    kind: 'usage',
    usage: { inputTokens: 1, outputTokens: 2, reasoningTokens: 3, cacheReadTokens: 4 },
  })
  assert.deepEqual(messageFinal('all', 'm1'), { kind: 'message_final', messageId: 'm1', text: 'all' })
  assert.deepEqual(stopEvent('completed'), { kind: 'stop', stopReason: 'completed' })
  assert.deepEqual(errorEvent(new Error('boom').message), { kind: 'error', error: 'boom' })
})

test('isTerminal only accepts stop and error', () => {
  assert.equal(isTerminal(stopEvent('completed')), true)
  assert.equal(isTerminal(errorEvent('boom')), true)
  assert.equal(isTerminal(messageChunk('hi', 'm1')), false)
  assert.equal(isTerminal(usageEvent({})), false)
})
