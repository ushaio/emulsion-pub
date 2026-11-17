// 方法分发。main.js 只负责 stdin/stdout 的收发，所有业务都在这里，
// 这样单测可以直接 processLine()，不必起子进程。
import { ERROR_CODES, ProtocolError, errorResponse, okResponse, parseRequest, PROTOCOL_VERSION } from './protocol.js'
import { FACE_MODEL_SPECS, ensureModels, inspectModels, modelSpecs, readManifest } from './models.js'
import { createFaceEngine } from './face-engine.js'

export const SERVICE_NAME = 'emulsion-inference'
export const SERVICE_VERSION = '0.1.0'

export const METHODS = Object.freeze(['health', 'model.specs', 'model.ensure', 'face.detect', 'face.embed', 'face.analyze'])

function requireNumber(value, name, { min, max, integer = false } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ProtocolError(ERROR_CODES.BAD_REQUEST, `${name} must be a finite number`)
  }
  if (integer && !Number.isInteger(value)) {
    throw new ProtocolError(ERROR_CODES.BAD_REQUEST, `${name} must be an integer`)
  }
  if (min !== undefined && value < min) {
    throw new ProtocolError(ERROR_CODES.BAD_REQUEST, `${name} must be >= ${min}`)
  }
  if (max !== undefined && value > max) {
    throw new ProtocolError(ERROR_CODES.BAD_REQUEST, `${name} must be <= ${max}`)
  }
  return value
}

/** 未给的值交回给引擎自己的默认值；给了但越界就拒绝，不静默夹取。 */
function optionalNumber(value, name, limits) {
  if (value === undefined || value === null) return undefined
  return requireNumber(value, name, limits)
}

/** 把请求里的可选检测参数翻成引擎选项。 */
function detectionOptions(params) {
  return {
    scoreThreshold: optionalNumber(params.scoreThreshold, 'scoreThreshold', { min: 0, max: 1 }),
    nmsThreshold: optionalNumber(params.nmsThreshold, 'nmsThreshold', { min: 0, max: 1 }),
    topK: optionalNumber(params.topK, 'topK', { min: 1, integer: true }),
  }
}

/**
 * @param {{ modelsDir: string, log?: (message: string) => void, specs?: object,
 *           createEngine?: typeof createFaceEngine }} options
 *   `createEngine` 只为了单测能注入假引擎：真实引擎要拉起 111MB 的原生 ONNX Runtime。
 */
export function createRuntime({
  modelsDir,
  log = () => {},
  specs = FACE_MODEL_SPECS,
  createEngine = createFaceEngine,
} = {}) {
  if (typeof modelsDir !== 'string' || modelsDir.length === 0) {
    throw new Error('modelsDir is required')
  }

  // health 会被周期性调用（Go 侧探活），所以只报"在不在/多大"，不重算哈希。
  async function health() {
    return {
      name: SERVICE_NAME,
      version: SERVICE_VERSION,
      protocol: PROTOCOL_VERSION,
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      pid: process.pid,
      modelsDir,
      models: await inspectModels(modelsDir, specs),
    }
  }

  // model.ensure 做完整校验（体积 + sha256），是启动索引前的硬门。
  async function ensure() {
    const models = await ensureModels(modelsDir, specs)
    const manifest = await readManifest(modelsDir)
    return {
      models,
      manifestFound: manifest !== null,
      manifest: manifest === null ? null : manifest,
    }
  }

  // model.specs 只报"该有什么"（文件名/体积/sha256/许可/下载源），不要求文件已经存在，
  // 供主进程的下载器决定该拉什么；它同样不加载原生运行时。
  function specList() {
    return { models: modelSpecs(specs) }
  }

  // 引擎懒建：只有真的来了 face.* 请求才拉原生运行时，health/ensure 保持轻量。
  // 建失败不缓存（用户补齐模型后应当能重试）。
  let enginePromise = null
  function engine() {
    if (enginePromise === null) {
      enginePromise = Promise.resolve(createEngine({ modelsDir, specs, log }))
      enginePromise.catch(() => {
        enginePromise = null
      })
    }
    return enginePromise
  }

  // 参数先校验再建引擎：参数写错了不该付出拉原生运行时的代价。
  async function detect(params) {
    const options = detectionOptions(params)
    return await (await engine()).detect(params.image, options)
  }

  async function embed(params) {
    return await (await engine()).embed(params.image, params.landmarks, {
      includeAligned: params.includeAligned === true,
    })
  }

  async function analyze(params) {
    const options = detectionOptions(params)
    return await (await engine()).analyze(params.image, options)
  }

  function requireParams(request) {
    const params = request.params
    if (params === undefined || params === null) {
      return {}
    }
    if (typeof params !== 'object' || Array.isArray(params)) {
      throw new ProtocolError(ERROR_CODES.BAD_REQUEST, 'params must be an object')
    }
    return params
  }

  async function handleRequest(request) {
    switch (request.method) {
      case 'health':
        return await health()
      case 'model.specs':
        return specList()
      case 'model.ensure':
        return await ensure()
      case 'face.detect':
        return await detect(requireParams(request))
      case 'face.embed':
        return await embed(requireParams(request))
      case 'face.analyze':
        return await analyze(requireParams(request))
      default:
        throw new ProtocolError(ERROR_CODES.UNSUPPORTED, `unknown method: ${request.method}`)
    }
  }

  /** 一行进、一行出；任何异常都变成错误响应，绝不让 sidecar 因单条请求退出。 */
  async function processLine(line) {
    let request
    try {
      request = parseRequest(line)
    } catch (cause) {
      log(`rejected request: ${cause?.message ?? cause}`)
      return errorResponse(null, cause instanceof ProtocolError ? cause.code : ERROR_CODES.INTERNAL, cause?.message ?? cause)
    }
    try {
      return okResponse(request.id, await handleRequest(request))
    } catch (cause) {
      log(`${request.method} failed: ${cause?.message ?? cause}`)
      return errorResponse(
        request.id,
        cause instanceof ProtocolError ? cause.code : ERROR_CODES.INTERNAL,
        cause?.message ?? cause,
      )
    }
  }

  return {
    processLine,
    handleRequest,
    health,
    ensure,
    /** 释放原生会话（进程退出前由 main.js 调，避免 Windows 上留句柄）。 */
    async dispose() {
      if (enginePromise === null) return
      const active = await enginePromise.catch(() => null)
      enginePromise = null
      if (active !== null && typeof active.dispose === 'function') await active.dispose()
    },
  }
}
