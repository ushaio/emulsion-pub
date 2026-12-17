// RunRequest 校验。纯函数，无 I/O，可直接单测。
//
// 与旧协议（stdin 一行 JSON）保持逐字段兼容：传输从管道换成了 HTTP body，
// 但 Go 侧写出来的形状不变，所以这里的校验规则、默认值、错误文案都沿用原实现。
// 唯一新增的是 workspace（可选，绝对路径）：常驻进程的 cwd 固定，工作目录只能
// 跟着每一轮走。
import { Buffer } from 'node:buffer'

/** 协议版本；字段语义变化必须递增，Go 侧同样写死 1。 */
export const PROTOCOL_VERSION = 1

/** baseURL 必须指向本机回环：请求由 Go 代理转发并注入密钥，本服务不持有密钥。 */
export const LOOPBACK_PREFIX = 'http://127.0.0.1:'

/**
 * 单轮请求体上限。畸形输入不能把常驻进程的内存吃满，但也不能比 Go 允许的
 * 请求更严：最多 8 张、单张 ≤10 MB、合计 ≤20 MB 原始字节，base64 后约 27 MB，
 * 再加 JSON 开销留到 32 MiB。图片是否允许、上限多少仍由 Go 单方裁决。
 */
export const MAX_REQUEST_BYTES = 32 * 1024 * 1024

/** 单轮附图上限，与 Go 侧上限一致（本服务只做形状把关）。 */
export const MAX_IMAGES = 8

/** 图片 mediaType 必须带 `image/` 前缀（Go 侧另有 isAllowedImageMime 白名单）。 */
export const IMAGE_MEDIA_TYPE_PREFIX = 'image/'

/** base64（StdEncoding）形状判定：拒绝非法字符与空白，容忍省略 `=` 填充。 */
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/

/** 未给出 maxSteps 时的步数上限，与 external CLI 后端的默认值一致。 */
export const DEFAULT_MAX_STEPS = 12

/** instructions 为空时的兜底身份提示。 */
export const DEFAULT_INSTRUCTIONS =
  '你是 Emulsion Desktop 内置的图片库助手，用简体中文回答，必要时调用工具获取真实数据。'

export const COMMUNICATION_INSTRUCTIONS = `执行需要多步操作的任务时，先用一两句话说明接下来要做什么，再调用工具。取得实质发现、调整方向或遇到阻碍时，用面向用户的简短正文说明进展和下一步，然后继续执行；不要把这些说明只放在思考中，也不要逐个工具播报或重复计划。
工具返回后检查结果，完成已授权且必要的后续步骤；在权限、信息或能力不足时说明具体阻碍，不虚构执行或成功。结束前核验结果，最终答复说明完成了什么、核验依据和未完成部分。
简单问题直接回答，不强制规划、工具调用或进度说明。用户要求只输出正文、代码或特定格式时遵守该格式。`

const REASONING_EFFORTS = new Set(['low', 'medium', 'high'])

export interface ImagePart {
  mediaType: string
  data: string
}

export interface MCPServerConfig {
  name: string
  command: string
  args: string[]
  env: Record<string, string>
  tools: string[]
}

export interface RunRequest {
  version: number
  baseURL: string
  model: string
  instructions: string
  task: string
  workspace: string
  maxSteps: number
  temperature?: number
  reasoningEffort?: 'low' | 'medium' | 'high'
  images: ImagePart[]
  mcpServers: MCPServerConfig[]
  requiredTools: string[]
}

/** 带可读文案的协议/参数异常；message 会原样作为 error 事件的文本。 */
export class ProtocolError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProtocolError'
  }
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function describe(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

/** 校验一条 RunRequest，返回归一化后的对象（补默认值、丢弃未知字段）。 */
export function validateRunRequest(value: unknown): RunRequest {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProtocolError(`request must be a JSON object, got ${describe(value)}`)
  }
  const request = value as Record<string, unknown>
  if (request.version !== PROTOCOL_VERSION) {
    throw new ProtocolError(
      `request.version must be ${PROTOCOL_VERSION}, got ${JSON.stringify(request.version ?? null)}`,
    )
  }
  if (typeof request.baseURL !== 'string' || !request.baseURL.startsWith(LOOPBACK_PREFIX)) {
    throw new ProtocolError(`request.baseURL must start with ${LOOPBACK_PREFIX}`)
  }
  if (!nonEmptyString(request.model)) throw new ProtocolError('request.model must be a non-empty string')
  if (!nonEmptyString(request.task)) throw new ProtocolError('request.task must be a non-empty string')

  const instructions = request.instructions === undefined || request.instructions === null ? '' : request.instructions
  if (typeof instructions !== 'string') {
    throw new ProtocolError('request.instructions must be a string when present')
  }

  const workspace = request.workspace === undefined || request.workspace === null ? '' : request.workspace
  if (typeof workspace !== 'string') throw new ProtocolError('request.workspace must be a string when present')
  if (workspace !== '' && !workspace.startsWith('/') && !/^[A-Za-z]:[/\\]/.test(workspace)) {
    throw new ProtocolError('request.workspace must be an absolute path when present')
  }

  let maxSteps = DEFAULT_MAX_STEPS
  if (request.maxSteps !== undefined && request.maxSteps !== null) {
    if (!Number.isInteger(request.maxSteps) || (request.maxSteps as number) < 1) {
      throw new ProtocolError('request.maxSteps must be a positive integer when present')
    }
    maxSteps = request.maxSteps as number
  }

  let temperature: number | undefined
  if (request.temperature !== undefined && request.temperature !== null) {
    const value = request.temperature
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 2) {
      throw new ProtocolError('request.temperature must be a number between 0 and 2 when present')
    }
    temperature = value
  }

  let reasoningEffort: RunRequest['reasoningEffort']
  if (request.reasoningEffort !== undefined && request.reasoningEffort !== null) {
    const value = request.reasoningEffort
    if (typeof value !== 'string' || !REASONING_EFFORTS.has(value)) {
      throw new ProtocolError('request.reasoningEffort must be one of low|medium|high when present')
    }
    reasoningEffort = value as RunRequest['reasoningEffort']
  }

  return {
    version: PROTOCOL_VERSION,
    baseURL: request.baseURL,
    model: request.model,
    instructions,
    task: request.task,
    workspace,
    maxSteps,
    temperature,
    reasoningEffort,
    images: validateImages(request.images),
    mcpServers: validateMCPServers(request.mcpServers),
    requiredTools: validateRequiredTools(request.requiredTools),
  }
}

function validateRequiredTools(value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some(name => !nonEmptyString(name) || /\s/.test(name))) {
    throw new ProtocolError('request.requiredTools must be an array of non-empty tool names without whitespace')
  }
  return [...new Set(value as string[])]
}

/** images：可省略；若有则为数组，≤ MAX_IMAGES 项，每项 {mediaType, data(base64)}。 */
export function validateImages(value: unknown): ImagePart[] {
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
    const part = image as Record<string, unknown>
    if (typeof part.mediaType !== 'string' || !part.mediaType.startsWith(IMAGE_MEDIA_TYPE_PREFIX)) {
      throw new ProtocolError(`${at}.mediaType must be a string starting with ${IMAGE_MEDIA_TYPE_PREFIX}`)
    }
    if (!isBase64(part.data)) {
      throw new ProtocolError(`${at}.data must be a non-empty base64 string`)
    }
    return { mediaType: part.mediaType, data: part.data as string }
  })
}

/** 非空 base64 形状判定（不带 `data:` 前缀，不允许换行/空白）。 */
function isBase64(value: unknown): boolean {
  if (typeof value !== 'string' || value.length === 0) return false
  if (value.length % 4 === 1) return false
  return BASE64_PATTERN.test(value)
}

/** mcpServers：数组（可省略），每项 {name, command, args[], env{}, tools[]}，name 不得重复。 */
export function validateMCPServers(value: unknown): MCPServerConfig[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new ProtocolError(`request.mcpServers must be an array, got ${describe(value)}`)
  const seen = new Set<string>()
  return value.map((server, index) => {
    const at = `request.mcpServers[${index}]`
    if (server === null || typeof server !== 'object' || Array.isArray(server)) {
      throw new ProtocolError(`${at} must be an object`)
    }
    const entry = server as Record<string, unknown>
    if (!nonEmptyString(entry.name)) throw new ProtocolError(`${at}.name must be a non-empty string`)
    const name = entry.name
    if (seen.has(name)) throw new ProtocolError(`${at}.name "${name}" is duplicated`)
    seen.add(name)
    if (!nonEmptyString(entry.command)) throw new ProtocolError(`${at}.command must be a non-empty string`)

    const args = entry.args === undefined || entry.args === null ? [] : entry.args
    if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) {
      throw new ProtocolError(`${at}.args must be an array of strings`)
    }
    const env = entry.env === undefined || entry.env === null ? {} : entry.env
    if (env === null || typeof env !== 'object' || Array.isArray(env)) {
      throw new ProtocolError(`${at}.env must be an object of strings`)
    }
    const envOut: Record<string, string> = {}
    for (const [key, envValue] of Object.entries(env as Record<string, unknown>)) {
      if (typeof envValue !== 'string') throw new ProtocolError(`${at}.env.${key} must be a string`)
      envOut[key] = envValue
    }
    const tools = entry.tools === undefined || entry.tools === null ? [] : entry.tools
    if (!Array.isArray(tools) || tools.some((tool) => !nonEmptyString(tool))) {
      throw new ProtocolError(`${at}.tools must be an array of non-empty strings`)
    }
    return {
      name,
      command: entry.command,
      args: [...(args as string[])],
      env: envOut,
      tools: [...(tools as string[])],
    }
  })
}

/** 解析 HTTP body：JSON 语法错误与形状错误都归为可读的 ProtocolError。 */
export function parseRunRequest(body: string): RunRequest {
  if (typeof body !== 'string' || body.trim().length === 0) throw new ProtocolError('request body is empty')
  if (Buffer.byteLength(body, 'utf8') > MAX_REQUEST_BYTES) {
    throw new ProtocolError(`request body exceeds ${MAX_REQUEST_BYTES} bytes`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    throw new ProtocolError('request is not valid JSON')
  }
  return validateRunRequest(parsed)
}
