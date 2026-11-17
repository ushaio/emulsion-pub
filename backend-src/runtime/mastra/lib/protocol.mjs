// RunRequest 校验 + Event 构造。纯函数，无 I/O，可直接单测。
//
// 协议契约见 .trellis/tasks/10-28-desktop-mastra-agent/design.md 第 2 节：
// stdin 一行 RunRequest JSON，stdout 每行一个与 Go `agent_runtime.Event` 同构的事件。
// 这里只做形状校验与事件拼装，任何不满足契约的输入都必须变成可读错误，
// 因为 sidecar 的 stderr 才是日志通道，stdout 里混一行非 JSON 就会让 Go 判定畸形响应。
import { Buffer } from 'node:buffer'

/** 协议版本；字段语义变化必须递增，Go 侧写死 1。 */
export const PROTOCOL_VERSION = 1

/** baseURL 必须指向本机回环：请求由 Go 代理转发并注入密钥，sidecar 不持有密钥。 */
export const LOOPBACK_PREFIX = 'http://127.0.0.1:'

/**
 * RunRequest 单行上限。畸形输入不能把 sidecar 的内存吃满，但也不能比 Go 允许的
 * 请求更严：design.md §4.1 允许最多 8 张、单张 ≤10 MB、合计 ≤20 MB 原始字节，
 * base64 后约 27 MB（20 MB × 4/3）再加 JSON 开销，所以留到 32 MiB。
 * 图片是否允许、上限多少由 Go 单方裁决，sidecar 只按 §2 校验形状。
 */
export const MAX_REQUEST_BYTES = 32 * 1024 * 1024

/** 单轮附图上限，与 design.md §4.1 的 Go 侧上限一致（sidecar 只做形状把关）。 */
export const MAX_IMAGES = 8

/** 图片 mediaType 必须带 `image/` 前缀（Go 侧另有 isAllowedImageMime 白名单）。 */
export const IMAGE_MEDIA_TYPE_PREFIX = 'image/'

/**
 * base64（StdEncoding）形状判定：Go 用 base64.StdEncoding 编码，这里拒绝非法字符
 * 与空白，同时容忍省略 `=` 填充的等价写法（长度 %4 == 1 一定非法）。
 */
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/

/** 未给出 maxSteps 时的步数上限，与 dsh/external 后端的默认值一致。 */
export const DEFAULT_MAX_STEPS = 12

/** instructions 为空时的兜底身份提示。 */
export const DEFAULT_INSTRUCTIONS = '你是 Emulsion Desktop 内置的图片库助手，用简体中文回答，必要时调用工具获取真实数据。'

const REASONING_EFFORTS = new Set(['low', 'medium', 'high'])

/** 带错误码的协议/参数异常；message 会原样作为 error 事件的文本。 */
export class ProtocolError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ProtocolError'
  }
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function describe(value) {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

/**
 * 校验一条 RunRequest。
 * 返回归一化后的请求对象（补默认值、丢弃未知字段），不合法一律抛 ProtocolError。
 */
export function validateRunRequest(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProtocolError(`request must be a JSON object, got ${describe(value)}`)
  }
  if (value.version !== PROTOCOL_VERSION) {
    throw new ProtocolError(`request.version must be ${PROTOCOL_VERSION}, got ${JSON.stringify(value.version ?? null)}`)
  }
  if (typeof value.baseURL !== 'string' || !value.baseURL.startsWith(LOOPBACK_PREFIX)) {
    throw new ProtocolError(`request.baseURL must start with ${LOOPBACK_PREFIX}`)
  }
  if (!nonEmptyString(value.model)) throw new ProtocolError('request.model must be a non-empty string')
  if (!nonEmptyString(value.task)) throw new ProtocolError('request.task must be a non-empty string')

  const instructions = value.instructions === undefined || value.instructions === null ? '' : value.instructions
  if (typeof instructions !== 'string') throw new ProtocolError('request.instructions must be a string when present')

  let maxSteps = DEFAULT_MAX_STEPS
  if (value.maxSteps !== undefined && value.maxSteps !== null) {
    if (!Number.isInteger(value.maxSteps) || value.maxSteps < 1) {
      throw new ProtocolError('request.maxSteps must be a positive integer when present')
    }
    maxSteps = value.maxSteps
  }

  let temperature
  if (value.temperature !== undefined && value.temperature !== null) {
    if (typeof value.temperature !== 'number' || !Number.isFinite(value.temperature) || value.temperature < 0 || value.temperature > 2) {
      throw new ProtocolError('request.temperature must be a number between 0 and 2 when present')
    }
    temperature = value.temperature
  }

  let reasoningEffort
  if (value.reasoningEffort !== undefined && value.reasoningEffort !== null) {
    if (typeof value.reasoningEffort !== 'string' || !REASONING_EFFORTS.has(value.reasoningEffort)) {
      throw new ProtocolError('request.reasoningEffort must be one of low|medium|high when present')
    }
    reasoningEffort = value.reasoningEffort
  }

  return {
    version: PROTOCOL_VERSION,
    baseURL: value.baseURL,
    model: value.model,
    instructions,
    task: value.task,
    maxSteps,
    temperature,
    reasoningEffort,
    images: validateImages(value.images),
    mcpServers: validateMCPServers(value.mcpServers),
  }
}

/**
 * images（design.md §2 / §4.1）：可省略；若有则为数组，≤ MAX_IMAGES 项，
 * 每项 {mediaType: 'image/…', data: base64（不带 data: 前缀）}。
 * 是否允许图片、单张/合计体积上限都由 Go 决定，这里只拒绝形状不合法的请求。
 */
export function validateImages(value) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new ProtocolError(`request.images must be an array, got ${describe(value)}`)
  if (value.length > MAX_IMAGES) {
    throw new ProtocolError(`request.images must contain at most ${MAX_IMAGES} items, got ${value.length}`)
  }
  return value.map((image, index) => {
    const at = `request.images[${index}]`
    if (image === null || typeof image !== 'object' || Array.isArray(image)) {
      throw new ProtocolError(`${at} must be an object`)
    }
    if (typeof image.mediaType !== 'string' || !image.mediaType.startsWith(IMAGE_MEDIA_TYPE_PREFIX)) {
      throw new ProtocolError(`${at}.mediaType must be a string starting with ${IMAGE_MEDIA_TYPE_PREFIX}`)
    }
    if (!isBase64(image.data)) {
      throw new ProtocolError(`${at}.data must be a non-empty base64 string`)
    }
    return { mediaType: image.mediaType, data: image.data }
  })
}

/** 非空 base64 形状判定（不带 `data:` 前缀，不允许换行/空白）。 */
function isBase64(value) {
  if (typeof value !== 'string' || value.length === 0) return false
  if (value.length % 4 === 1) return false
  return BASE64_PATTERN.test(value)
}

/** mcpServers：数组（可省略），每项 {name, command, args[], env{}, tools[]}，name 不得重复。 */
export function validateMCPServers(value) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new ProtocolError(`request.mcpServers must be an array, got ${describe(value)}`)
  const seen = new Set()
  return value.map((server, index) => {
    const at = `request.mcpServers[${index}]`
    if (server === null || typeof server !== 'object' || Array.isArray(server)) {
      throw new ProtocolError(`${at} must be an object`)
    }
    if (!nonEmptyString(server.name)) throw new ProtocolError(`${at}.name must be a non-empty string`)
    if (seen.has(server.name)) throw new ProtocolError(`${at}.name "${server.name}" is duplicated`)
    seen.add(server.name)
    if (!nonEmptyString(server.command)) throw new ProtocolError(`${at}.command must be a non-empty string`)

    const args = server.args === undefined || server.args === null ? [] : server.args
    if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) {
      throw new ProtocolError(`${at}.args must be an array of strings`)
    }
    const env = server.env === undefined || server.env === null ? {} : server.env
    if (env === null || typeof env !== 'object' || Array.isArray(env)) {
      throw new ProtocolError(`${at}.env must be an object of strings`)
    }
    for (const [key, envValue] of Object.entries(env)) {
      if (typeof envValue !== 'string') throw new ProtocolError(`${at}.env.${key} must be a string`)
    }
    const tools = server.tools === undefined || server.tools === null ? [] : server.tools
    if (!Array.isArray(tools) || tools.some((tool) => !nonEmptyString(tool))) {
      throw new ProtocolError(`${at}.tools must be an array of non-empty strings`)
    }
    return { name: server.name, command: server.command, args: [...args], env: { ...env }, tools: [...tools] }
  })
}

/** 解析一行 RunRequest：JSON 语法错误与形状错误都归为可读的 ProtocolError。 */
export function parseRunRequest(line) {
  if (typeof line !== 'string' || line.trim().length === 0) throw new ProtocolError('request line is empty')
  if (Buffer.byteLength(line, 'utf8') > MAX_REQUEST_BYTES) {
    throw new ProtocolError(`request line exceeds ${MAX_REQUEST_BYTES} bytes`)
  }
  let parsed
  try {
    parsed = JSON.parse(line)
  } catch {
    throw new ProtocolError('request is not valid JSON')
  }
  return validateRunRequest(parsed)
}

// ---- Event 构造：字段名与 services/agent_runtime/runtime.go 的 json tag 一一对应 ----

/** 正文增量。 */
export function messageChunk(text) {
  return { kind: 'message_chunk', text: String(text ?? '') }
}

/** 推理过程增量。 */
export function thoughtChunk(text) {
  return { kind: 'thought_chunk', text: String(text ?? '') }
}

/** 工具调用开始：MCP 工具一律 toolKind=mcp、toolStatus=in_progress。 */
export function toolCall({ toolCallId, toolTitle, toolInput }) {
  return {
    kind: 'tool_call',
    toolCallId: String(toolCallId ?? ''),
    toolTitle: String(toolTitle ?? ''),
    toolKind: 'mcp',
    toolStatus: 'in_progress',
    toolInput,
  }
}

/** 工具调用结束：completed / failed 共用一条，toolOutput 在失败时放错误文本。 */
export function toolCallUpdate({ toolCallId, toolTitle, toolStatus, toolOutput }) {
  return {
    kind: 'tool_call_update',
    toolCallId: String(toolCallId ?? ''),
    toolTitle: String(toolTitle ?? ''),
    toolKind: 'mcp',
    toolStatus,
    toolOutput,
  }
}

/** 用量：Go 侧 Usage 结构的字段名（omitempty 的整型）。 */
export function usageEvent({ inputTokens = 0, outputTokens = 0, reasoningTokens = 0, cacheReadTokens = 0 }) {
  return { kind: 'usage', usage: { inputTokens, outputTokens, reasoningTokens, cacheReadTokens } }
}

/** 全文收尾：渲染层用它校正增量拼接结果。 */
export function messageFinal(text) {
  return { kind: 'message_final', text: String(text ?? '') }
}

/** 终止：completed / cancelled。 */
export function stopEvent(stopReason) {
  return { kind: 'stop', stopReason }
}

/** 可读错误文本。 */
export function errorEvent(message) {
  return { kind: 'error', error: String(message ?? '') }
}

/** 事件 → 一行 NDJSON（不 pretty-print，行尾 `\n`）。 */
export function serializeEvent(event) {
  return `${JSON.stringify(event)}\n`
}

/** 把任意异常压成一行可读文本；Error 取 message，其余取 String()。 */
export function describeError(value) {
  if (value === null || value === undefined) return 'unknown error'
  if (typeof value === 'string') return value
  if (value instanceof Error) return value.message || value.name
  if (typeof value === 'object' && typeof value.message === 'string') return value.message
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}
