// NDJSON 协议编解码。
//
// 约定：stdout 只走协议（一行一个 UTF-8 JSON 对象，`\n` 结尾，不 pretty-print），
// 日志一律走 stderr —— 协议流里混进一行人类可读文本，Go 侧就会把它当成畸形响应。
import { Buffer } from 'node:buffer'

/** 协议版本，Go 侧在 health 结果里核对；字段语义变化必须递增。 */
export const PROTOCOL_VERSION = 1

/** 单行请求上限。超过即判为协议错误：畸形输入不能把 sidecar 的内存吃满。 */
export const MAX_LINE_BYTES = 8 * 1024 * 1024

/** 单条响应上限。超过时回错误而不是截断——被截断的 JSON 比错误更难查。 */
export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024

/**
 * 错误码。前 5 个是 design.md 固定的领域枚举（请求格式正确、业务失败）；
 * 末 2 个是协议层补充：畸形输入/内部异常不属于任何领域码，混用会误导排障。
 */
export const ERROR_CODES = Object.freeze({
  MODEL_MISSING: 'MODEL_MISSING',
  MODEL_HASH_MISMATCH: 'MODEL_HASH_MISMATCH',
  DECODE_FAILED: 'DECODE_FAILED',
  INFER_FAILED: 'INFER_FAILED',
  UNSUPPORTED: 'UNSUPPORTED',
  BAD_REQUEST: 'BAD_REQUEST',
  INTERNAL: 'INTERNAL',
})

/** 带错误码的异常；`code` 必须是 ERROR_CODES 里的值。 */
export class ProtocolError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'ProtocolError'
    this.code = code
  }
}

/** 成功响应。结果不可序列化或超限时降级成错误行，绝不返回半截 JSON。 */
export function okResponse(id, result) {
  let line
  try {
    line = JSON.stringify({ id, ok: true, result }) + '\n'
  } catch (cause) {
    return errorResponse(id, ERROR_CODES.INTERNAL, `response is not serializable: ${cause?.message ?? cause}`)
  }
  if (Buffer.byteLength(line, 'utf8') > MAX_RESPONSE_BYTES) {
    return errorResponse(id, ERROR_CODES.INTERNAL, `response exceeds ${MAX_RESPONSE_BYTES} bytes`)
  }
  return line
}

/** 失败响应。`id` 未知（畸形输入）时给 null，Go 侧据此判定协议级失败。 */
export function errorResponse(id, code, message) {
  return JSON.stringify({ id: id ?? null, ok: false, error: { code, message: String(message ?? '') } }) + '\n'
}

/**
 * 解析一行请求。契约 `{"id","method","params"}`：id 必须是非空字符串（Go 靠它配对），
 * method 必须是非空字符串，params 省略/null 视为 `{}`。
 */
export function parseRequest(line) {
  let parsed
  try {
    parsed = JSON.parse(line)
  } catch {
    throw new ProtocolError(ERROR_CODES.BAD_REQUEST, 'request is not valid JSON')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ProtocolError(ERROR_CODES.BAD_REQUEST, 'request must be a JSON object')
  }
  const { id, method, params } = parsed
  if (typeof id !== 'string' || id.length === 0) {
    throw new ProtocolError(ERROR_CODES.BAD_REQUEST, 'request.id must be a non-empty string')
  }
  if (typeof method !== 'string' || method.length === 0) {
    throw new ProtocolError(ERROR_CODES.BAD_REQUEST, 'request.method must be a non-empty string')
  }
  if (params !== undefined && params !== null && (typeof params !== 'object' || Array.isArray(params))) {
    throw new ProtocolError(ERROR_CODES.BAD_REQUEST, 'request.params must be an object')
  }
  return { id, method, params: params ?? {} }
}

/**
 * 增量行读取器：喂 Buffer 分片，拿回完整行与失败项。
 *
 * 超长行必须显式丢弃到下一个换行，否则残余片段会被当成下一条请求继续解析——
 * 这会让"一行太大"升级成"后面所有请求都错位"。
 */
export function createLineReader({ maxLineBytes = MAX_LINE_BYTES } = {}) {
  let buffer = Buffer.alloc(0)
  let dropping = false

  return {
    push(chunk) {
      const lines = []
      const failures = []
      const incoming = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      buffer = buffer.length === 0 ? incoming : Buffer.concat([buffer, incoming])

      for (;;) {
        const newline = buffer.indexOf(0x0a)
        if (newline < 0) {
          if (!dropping && buffer.length > maxLineBytes) {
            dropping = true
            buffer = Buffer.alloc(0)
            failures.push({ reason: 'too_long', message: `request line exceeds ${maxLineBytes} bytes` })
          }
          break
        }
        const raw = buffer.subarray(0, newline)
        buffer = buffer.subarray(newline + 1)
        if (dropping) {
          // 超长行的尾巴：丢掉后恢复正常读取。
          dropping = false
          continue
        }
        if (raw.length > maxLineBytes) {
          failures.push({ reason: 'too_long', message: `request line exceeds ${maxLineBytes} bytes` })
          continue
        }
        const text = raw.toString('utf8').replace(/\r$/, '')
        if (text.trim().length === 0) continue
        lines.push(text)
      }
      return { lines, failures }
    },
    /** 帧尾滞留字节数；正常只可能是半行（未收到 `\n`）。 */
    get pendingBytes() {
      return buffer.length
    },
  }
}
