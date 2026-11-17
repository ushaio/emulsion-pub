// ONNX Runtime 会话管理：YuNet 检测 + SFace 特征。
//
// 与 `lib/face.js` 分开的原因：几何/张量数学要能脱离原生运行时被单测，而这里的所有
// 东西都依赖 `onnxruntime-node`（预编译 N-API 二进制，随包分发）。模型在首次请求时才
// 校验并建会话，失败不缓存（用户补齐模型文件后应当能重试）。
import { ProtocolError, ERROR_CODES } from './protocol.js'
import { ensureModels } from './models.js'
import {
  FACE_ALIGN_SIZE,
  FACE_CHANNEL_COUNT,
  FACE_EMBEDDING_DIM,
  alignFace,
  buildSfaceInput,
  buildYunetInput,
  decodeYunetOutputs,
  parseFaceImage,
  planYunetInput,
} from './face.js'

async function loadRuntime(provided) {
  if (provided) return provided
  const module = await import('onnxruntime-node')
  return module.default ?? module
}

function tensorPayload(tensor, label) {
  if (tensor === undefined || tensor === null) {
    throw new ProtocolError(ERROR_CODES.INFER_FAILED, `${label} produced no output`)
  }
  return { dims: Array.from(tensor.dims), data: tensor.data }
}

function l2Norm(values) {
  let sum = 0
  for (const value of values) sum += value * value
  return Math.sqrt(sum)
}

/**
 * @param {{ modelsDir: string, specs?: object, log?: (message: string) => void,
 *           ort?: object | null, sessionOptions?: object }} options
 */
export async function createFaceEngine({
  modelsDir,
  specs,
  log = () => {},
  ort = null,
  sessionOptions,
} = {}) {
  if (typeof modelsDir !== 'string' || modelsDir === '') {
    throw new ProtocolError(ERROR_CODES.MODEL_MISSING, 'models directory is not configured')
  }
  const runtime = await loadRuntime(ort)
  if (runtime === null || typeof runtime.InferenceSession?.create !== 'function') {
    throw new ProtocolError(ERROR_CODES.INTERNAL, 'onnxruntime-node is not available in this build')
  }

  let pending = null

  async function open() {
    const confirmed = await ensureModels(modelsDir, specs)
    const detector = confirmed.find((model) => model.kind === 'detector')
    const recognizer = confirmed.find((model) => model.kind === 'recognizer')
    if (detector === undefined || recognizer === undefined) {
      throw new ProtocolError(
        ERROR_CODES.MODEL_MISSING,
        'detector and recognizer models are both required',
      )
    }
    const sessions = {
      detector: await runtime.InferenceSession.create(detector.path, sessionOptions),
      recognizer: await runtime.InferenceSession.create(recognizer.path, sessionOptions),
      models: confirmed,
    }
    log(`face engine ready (yunet=${detector.path}, sface=${recognizer.path})`)
    return sessions
  }

  function sessions() {
    if (pending === null) {
      pending = open()
      // 加载失败不能把失败状态永久缓存：用户补齐模型后应当能重试。
      pending.catch(() => {
        pending = null
      })
    }
    return pending
  }

  function firstInput(session, label) {
    const name = session.inputNames[0]
    if (typeof name !== 'string') {
      throw new ProtocolError(ERROR_CODES.INFER_FAILED, `${label} session exposes no input`)
    }
    return name
  }

  async function run(session, inputName, data, dims) {
    const tensor = new runtime.Tensor('float32', data, dims)
    return session.run({ [inputName]: tensor })
  }

  async function detectParsed(parsed, active, options) {
    const plan = planYunetInput(parsed.width, parsed.height)
    const blob = buildYunetInput(parsed.data, parsed.width, parsed.height, plan)
    const session = active.detector
    const results = await run(session, firstInput(session, 'YuNet'), blob, [
      1,
      FACE_CHANNEL_COUNT,
      plan.paddedHeight,
      plan.paddedWidth,
    ])
    const tensors = {}
    for (const name of session.outputNames) {
      if (results[name] !== undefined) {
        tensors[name] = tensorPayload(results[name], name)
      }
    }
    return {
      plan,
      faces: decodeYunetOutputs(tensors, plan, options),
    }
  }

  async function embedParsed(parsed, active, landmarks) {
    const aligned = alignFace(parsed.data, parsed.width, parsed.height, landmarks)
    const session = active.recognizer
    const outputName = session.outputNames[0]
    if (typeof outputName !== 'string') {
      throw new ProtocolError(ERROR_CODES.INFER_FAILED, 'SFace session exposes no output')
    }
    const results = await run(session, firstInput(session, 'SFace'), buildSfaceInput(aligned), [
      1,
      FACE_CHANNEL_COUNT,
      FACE_ALIGN_SIZE,
      FACE_ALIGN_SIZE,
    ])
    const embedding = Array.from(tensorPayload(results[outputName], 'SFace').data)
    if (embedding.length !== FACE_EMBEDDING_DIM) {
      throw new ProtocolError(
        ERROR_CODES.INFER_FAILED,
        `SFace produced ${embedding.length} values, expected ${FACE_EMBEDDING_DIM}`,
      )
    }
    return { embedding, norm: l2Norm(embedding), aligned }
  }

  async function detect(image, options = {}) {
    const parsed = parseFaceImage(image)
    const active = await sessions()
    const { plan, faces } = await detectParsed(parsed, active, options)
    return {
      width: parsed.width,
      height: parsed.height,
      paddedWidth: plan.paddedWidth,
      paddedHeight: plan.paddedHeight,
      faces,
    }
  }

  async function embed(image, landmarks, options = {}) {
    const parsed = parseFaceImage(image)
    const active = await sessions()
    const { embedding, norm, aligned } = await embedParsed(parsed, active, landmarks)
    const result = { embedding, norm }
    // aligned 是 112×112×3 的原始像素：只有调用方明确要（对齐目视核对 / 调试）时才
    // 回传，否则每张脸白背三万个 JSON 数字。
    if (options.includeAligned === true) {
      result.aligned = Array.from(aligned)
    }
    return result
  }

  async function analyze(image, options = {}) {
    const parsed = parseFaceImage(image)
    const active = await sessions()
    const { plan, faces } = await detectParsed(parsed, active, options)
    const withEmbeddings = []
    for (const face of faces) {
      const { embedding, norm } = await embedParsed(parsed, active, face.landmarks)
      withEmbeddings.push({ ...face, embedding, norm })
    }
    return {
      width: parsed.width,
      height: parsed.height,
      paddedWidth: plan.paddedWidth,
      paddedHeight: plan.paddedHeight,
      faces: withEmbeddings,
    }
  }

  return {
    detect,
    embed,
    analyze,
    /** 已确认的模型（含许可/来源），供 `model.ensure` 复用。 */
    models: async () => (await sessions()).models,
    /** 供热重载/测试用：下次调用重新建会话。 */
    reset() {
      pending = null
    },
    /** 释放原生会话，避免 Windows 上进程退出前残留文件句柄。 */
    async dispose() {
      if (pending === null) return
      const active = await pending.catch(() => null)
      pending = null
      if (active === null) return
      for (const session of [active.detector, active.recognizer]) {
        if (typeof session.release === 'function') await session.release()
      }
    },
  }
}
