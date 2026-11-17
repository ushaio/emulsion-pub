import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ERROR_CODES, PROTOCOL_VERSION } from '../lib/protocol.js'
import { SERVICE_NAME, createRuntime } from '../lib/runtime.js'

async function makeTempDir() {
  return await mkdtemp(join(tmpdir(), 'emulsion-inference-runtime-'))
}

function call(line, options) {
  return createRuntime(options).processLine(line)
}

test('createRuntime 缺少 modelsDir 直接抛错（这是启动期的编程错误，不是请求错误）', () => {
  assert.throws(() => createRuntime({}), /modelsDir is required/)
})

test('health 报告服务身份、平台与协议版本', async () => {
  const dir = await makeTempDir()
  const response = JSON.parse(await call(JSON.stringify({ id: 'h1', method: 'health' }), { modelsDir: dir }))
  assert.equal(response.id, 'h1')
  assert.equal(response.ok, true)
  assert.equal(response.result.name, SERVICE_NAME)
  assert.equal(response.result.protocol, PROTOCOL_VERSION)
  assert.equal(response.result.node, process.version)
  assert.equal(response.result.platform, process.platform)
  assert.equal(response.result.arch, process.arch)
  assert.equal(response.result.modelsDir, dir)
  assert.deepEqual(
    response.result.models.map((model) => model.id),
    ['yunet', 'sface'],
  )
  assert.equal(response.result.models[0].present, false)
})

test('health 反映模型文件是否就位（只查在不在，不校验哈希）', async () => {
  const dir = await makeTempDir()
  await writeFile(join(dir, 'face_detection_yunet_2026may.onnx'), 'placeholder')
  const response = JSON.parse(await call(JSON.stringify({ id: 'h2', method: 'health' }), { modelsDir: dir }))
  const yunet = response.result.models.find((model) => model.id === 'yunet')
  const sface = response.result.models.find((model) => model.id === 'sface')
  assert.equal(yunet.present, true)
  assert.equal(sface.present, false)
})

test('model.ensure 在模型缺失时返回 MODEL_MISSING 并回显 id', async () => {
  const dir = await makeTempDir()
  const response = JSON.parse(await call(JSON.stringify({ id: 'e1', method: 'model.ensure' }), { modelsDir: dir }))
  assert.equal(response.id, 'e1')
  assert.equal(response.ok, false)
  assert.equal(response.error.code, ERROR_CODES.MODEL_MISSING)
})

test('未知方法是 UNSUPPORTED 且不抛异常', async () => {
  const dir = await makeTempDir()
  const response = JSON.parse(await call(JSON.stringify({ id: 'u1', method: 'face.dance' }), { modelsDir: dir }))
  assert.equal(response.ok, false)
  assert.equal(response.error.code, ERROR_CODES.UNSUPPORTED)
  assert.match(response.error.message, /unknown method: face\.dance/)
})

/** 假引擎：真实引擎要拉起 111MB 原生 ONNX Runtime，业务分发不该依赖它。 */
function fakeEngine(overrides = {}) {
  const calls = []
  return {
    calls,
    create: async () => ({
      detect: async (image, options) => {
        calls.push({ method: 'detect', image, options })
        return { width: image.width, height: image.height, faces: [{ score: 0.99, x: 1, y: 2, width: 3, height: 4, landmarks: [] }] }
      },
      embed: async (image, landmarks, options) => {
        calls.push({ method: 'embed', image, landmarks, options })
        return { embedding: [1, 0], norm: 1 }
      },
      analyze: async (image, options) => {
        calls.push({ method: 'analyze', image, options })
        return { faces: [{ score: 0.9, embedding: [1, 0] }] }
      },
      dispose: async () => {
        calls.push({ method: 'dispose' })
      },
      ...overrides,
    }),
  }
}

const IMAGE = { width: 2, height: 1, data: 'AAAA' }

test('face.detect 把像素与检测参数透传给引擎', async () => {
  const dir = await makeTempDir()
  const fake = fakeEngine()
  const runtime = createRuntime({ modelsDir: dir, createEngine: fake.create })
  const response = JSON.parse(
    await runtime.processLine(JSON.stringify({ id: 'd1', method: 'face.detect', params: { image: IMAGE } })),
  )
  assert.equal(response.ok, true)
  assert.equal(response.result.faces.length, 1)
  assert.deepEqual(fake.calls[0], {
    method: 'detect',
    image: IMAGE,
    options: { scoreThreshold: undefined, nmsThreshold: undefined, topK: undefined },
  })
})

test('face.detect 透传显式阈值，越界值在 BAD_REQUEST 处止步（不建引擎）', async () => {
  const dir = await makeTempDir()
  const fake = fakeEngine()
  const runtime = createRuntime({ modelsDir: dir, createEngine: fake.create })
  const tuned = JSON.parse(
    await runtime.processLine(
      JSON.stringify({ id: 'd2', method: 'face.detect', params: { image: IMAGE, scoreThreshold: 0.5, nmsThreshold: 0.4, topK: 10 } }),
    ),
  )
  assert.equal(tuned.ok, true)
  assert.deepEqual(fake.calls[0].options, { scoreThreshold: 0.5, nmsThreshold: 0.4, topK: 10 })

  const callsBefore = fake.calls.length
  for (const params of [
    { image: IMAGE, scoreThreshold: 1.5 },
    { image: IMAGE, nmsThreshold: -0.1 },
    { image: IMAGE, topK: 1.5 },
    { image: IMAGE, scoreThreshold: 'high' },
  ]) {
    const response = JSON.parse(await runtime.processLine(JSON.stringify({ id: 'd3', method: 'face.detect', params })))
    assert.equal(response.error.code, ERROR_CODES.BAD_REQUEST)
  }
  assert.equal(fake.calls.length, callsBefore)
})

test('face.embed 透传 landmarks，face.analyze 走同一引擎实例', async () => {
  const dir = await makeTempDir()
  const fake = fakeEngine()
  const runtime = createRuntime({ modelsDir: dir, createEngine: fake.create })
  const landmarks = [[1, 1], [2, 2], [3, 3], [4, 4], [5, 5]]
  const embedded = JSON.parse(
    await runtime.processLine(JSON.stringify({ id: 'e2', method: 'face.embed', params: { image: IMAGE, landmarks } })),
  )
  assert.equal(embedded.ok, true)
  assert.deepEqual(fake.calls[0].landmarks, landmarks)
  // 对齐后的像素默认不回传：三万个数字没人要。
  assert.deepEqual(fake.calls[0].options, { includeAligned: false })

  const withAligned = JSON.parse(
    await runtime.processLine(
      JSON.stringify({ id: 'e3', method: 'face.embed', params: { image: IMAGE, landmarks, includeAligned: true } }),
    ),
  )
  assert.equal(withAligned.ok, true)
  assert.deepEqual(fake.calls[1].options, { includeAligned: true })

  await runtime.processLine(JSON.stringify({ id: 'a1', method: 'face.analyze', params: { image: IMAGE } }))
  assert.equal(fake.calls[2].method, 'analyze')
  assert.equal(fake.calls.filter((entry) => entry.method === 'dispose').length, 0)
})

test('params 不是对象时报 BAD_REQUEST；引擎建失败不永久缓存', async () => {
  const dir = await makeTempDir()
  for (const params of ['yes', 42, [1]]) {
    const response = JSON.parse(await call(JSON.stringify({ id: 'p1', method: 'face.detect', params }), { modelsDir: dir }))
    assert.equal(response.error.code, ERROR_CODES.BAD_REQUEST)
  }

  let attempts = 0
  const runtime = createRuntime({
    modelsDir: dir,
    createEngine: async () => {
      attempts += 1
      if (attempts === 1) throw new Error('models missing')
      return { detect: async () => ({ faces: [] }), embed: async () => ({}), analyze: async () => ({ faces: [] }) }
    },
  })
  const first = JSON.parse(await runtime.processLine(JSON.stringify({ id: 'f1', method: 'face.detect', params: { image: IMAGE } })))
  assert.equal(first.error.code, ERROR_CODES.INTERNAL)
  const second = JSON.parse(await runtime.processLine(JSON.stringify({ id: 'f2', method: 'face.detect', params: { image: IMAGE } })))
  assert.equal(second.ok, true)
  assert.equal(attempts, 2)
})

test('dispose 释放已建的引擎，未建过则什么都不做', async () => {
  const dir = await makeTempDir()
  const fake = fakeEngine()
  const runtime = createRuntime({ modelsDir: dir, createEngine: fake.create })
  await runtime.dispose()
  assert.deepEqual(fake.calls, [])
  await runtime.processLine(JSON.stringify({ id: 'd4', method: 'face.detect', params: { image: IMAGE } }))
  await runtime.dispose()
  assert.equal(fake.calls.at(-1).method, 'dispose')
})

test('畸形输入返回 BAD_REQUEST 且 id 为 null', async () => {
  const dir = await makeTempDir()
  for (const line of ['{oops', '[]', '{"method":"health"}', '{"id":"","method":"health"}', '']) {
    const response = JSON.parse(await call(line, { modelsDir: dir }))
    assert.equal(response.id, null)
    assert.equal(response.ok, false)
    assert.equal(response.error.code, ERROR_CODES.BAD_REQUEST)
  }
})

test('单条请求失败不影响后续请求（sidecar 不退出）', async () => {
  const dir = await makeTempDir()
  const runtime = createRuntime({ modelsDir: dir })
  const bad = JSON.parse(await runtime.processLine('{oops'))
  const good = JSON.parse(await runtime.processLine(JSON.stringify({ id: 'ok', method: 'health' })))
  assert.equal(bad.ok, false)
  assert.equal(good.ok, true)
})

test('失败会写 stderr 日志（protocol 流之外可观测）', async () => {
  const dir = await makeTempDir()
  const messages = []
  await call('{oops', { modelsDir: dir, log: (message) => messages.push(message) })
  await call(JSON.stringify({ id: 'x', method: 'face.dance' }), {
    modelsDir: dir,
    log: (message) => messages.push(message),
  })
  assert.equal(messages.length, 2)
  assert.match(messages[0], /rejected request/)
  assert.match(messages[1], /face\.dance failed/)
})

test('model.specs 在模型文件缺失时也答得出来，且不加载原生运行时', async () => {
  const dir = await makeTempDir()
  let engines = 0
  const response = JSON.parse(
    await call(JSON.stringify({ id: 's1', method: 'model.specs' }), {
      modelsDir: dir,
      createEngine: () => {
        engines += 1
        throw new Error('engine must not be created')
      },
    }),
  )
  assert.equal(response.ok, true)
  assert.deepEqual(
    response.result.models.map((model) => model.id),
    ['yunet', 'sface'],
  )
  assert.match(response.result.models[0].sha256, /^[0-9a-f]{64}$/)
  assert.equal(engines, 0)
})
