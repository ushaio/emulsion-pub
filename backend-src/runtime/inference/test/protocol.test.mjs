import assert from 'node:assert/strict'
import test from 'node:test'
import { Buffer } from 'node:buffer'
import {
  ERROR_CODES,
  MAX_RESPONSE_BYTES,
  ProtocolError,
  createLineReader,
  errorResponse,
  okResponse,
  parseRequest,
} from '../lib/protocol.js'

const valid = JSON.stringify({ id: 'r1', method: 'health' })

test('parseRequest 把省略的 params 归一成空对象', () => {
  assert.deepEqual(parseRequest(valid), { id: 'r1', method: 'health', params: {} })
})

test('parseRequest 保留显式参数', () => {
  const line = JSON.stringify({ id: 'r2', method: 'face.analyze', params: { width: 4 } })
  assert.deepEqual(parseRequest(line), { id: 'r2', method: 'face.analyze', params: { width: 4 } })
})

test('parseRequest 拒绝非法 JSON', () => {
  assert.throws(() => parseRequest('{not json'), (error) => {
    assert.ok(error instanceof ProtocolError)
    assert.equal(error.code, ERROR_CODES.BAD_REQUEST)
    return true
  })
})

for (const [name, line] of [
  ['数组', '[]'],
  ['字符串', '"health"'],
  ['数字', '42'],
  ['null', 'null'],
]) {
  test(`parseRequest 拒绝 ${name} 形状的请求`, () => {
    assert.throws(() => parseRequest(line), (error) => error.code === ERROR_CODES.BAD_REQUEST)
  })
}

for (const [name, payload] of [
  ['缺少 id', { method: 'health' }],
  ['id 是空串', { id: '', method: 'health' }],
  ['id 不是字符串', { id: 7, method: 'health' }],
  ['缺少 method', { id: 'r1' }],
  ['method 是空串', { id: 'r1', method: '' }],
  ['params 是数组', { id: 'r1', method: 'health', params: [] }],
  ['params 是字符串', { id: 'r1', method: 'health', params: 'x' }],
]) {
  test(`parseRequest 拒绝 ${name}`, () => {
    assert.throws(() => parseRequest(JSON.stringify(payload)), (error) => {
      assert.equal(error.code, ERROR_CODES.BAD_REQUEST)
      return true
    })
  })
}

test('okResponse 输出单行 JSON 并回显 id', () => {
  const line = okResponse('r9', { ok: 1 })
  assert.equal(line, '{"id":"r9","ok":true,"result":{"ok":1}}\n')
  assert.equal(line.endsWith('\n'), true)
})

test('okResponse 结果超过响应上限时降级为 INTERNAL 错误，不截断', () => {
  const line = okResponse('r10', { blob: 'x'.repeat(MAX_RESPONSE_BYTES + 1) })
  const parsed = JSON.parse(line)
  assert.equal(parsed.id, 'r10')
  assert.equal(parsed.ok, false)
  assert.equal(parsed.error.code, ERROR_CODES.INTERNAL)
  assert.match(parsed.error.message, /exceeds/)
})

test('okResponse 遇到不可序列化结果时降级为 INTERNAL 错误', () => {
  const circular = {}
  circular.self = circular
  const parsed = JSON.parse(okResponse('r11', circular))
  assert.equal(parsed.ok, false)
  assert.equal(parsed.error.code, ERROR_CODES.INTERNAL)
})

test('errorResponse 在 id 未知时给 null', () => {
  const parsed = JSON.parse(errorResponse(undefined, ERROR_CODES.BAD_REQUEST, 'bad'))
  assert.deepEqual(parsed, { id: null, ok: false, error: { code: 'BAD_REQUEST', message: 'bad' } })
})

test('errorResponse 把非字符串 message 转成字符串', () => {
  const parsed = JSON.parse(errorResponse('r1', ERROR_CODES.INTERNAL, 42))
  assert.equal(parsed.error.message, '42')
})

test('line reader 跨分片拼接半行', () => {
  const reader = createLineReader()
  const head = '{"id":"a",'
  const first = reader.push(Buffer.from(head))
  assert.deepEqual(first, { lines: [], failures: [] })
  assert.equal(reader.pendingBytes, Buffer.byteLength(head))
  const second = reader.push(Buffer.from('"method":"health"}\n'))
  assert.deepEqual(second.lines, ['{"id":"a","method":"health"}'])
  assert.equal(reader.pendingBytes, 0)
})

test('line reader 只交出以换行结尾的行，尾随残片留在缓冲里', () => {
  const reader = createLineReader()
  const { lines } = reader.push(Buffer.from('one\ntwo\nthree'))
  assert.deepEqual(lines, ['one', 'two'])
  assert.equal(reader.pendingBytes, 'three'.length)
})

test('line reader 容忍 CRLF 与空行', () => {
  const reader = createLineReader()
  const { lines } = reader.push(Buffer.from('\r\n{"id":"a"}\r\n\r\n'))
  assert.deepEqual(lines, ['{"id":"a"}'])
})

test('line reader 对超长行报一次错、丢弃到换行，后续请求不受影响', () => {
  const reader = createLineReader({ maxLineBytes: 16 })
  const first = reader.push(Buffer.from('x'.repeat(40)))
  assert.equal(first.lines.length, 0)
  assert.deepEqual(first.failures.map((failure) => failure.reason), ['too_long'])
  const second = reader.push(Buffer.from('y'.repeat(10)))
  assert.deepEqual(second, { lines: [], failures: [] })

  // 换行之后才是新的一条请求；它必须能正常读出来，不能连坐。
  const third = reader.push(Buffer.from('\n{"id":"b"}\n'))
  assert.deepEqual(third.lines, ['{"id":"b"}'])
  assert.deepEqual(third.failures, [])
})

test('line reader 对同一分片内带换行的超长行只丢那一行', () => {
  const reader = createLineReader({ maxLineBytes: 16 })
  const { lines, failures } = reader.push(Buffer.from(`${'z'.repeat(30)}\nkeep\n`))
  assert.deepEqual(lines, ['keep'])
  assert.equal(failures.length, 1)
})
