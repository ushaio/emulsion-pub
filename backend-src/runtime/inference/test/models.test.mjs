import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { beforeEach } from 'node:test'
import { ERROR_CODES, ProtocolError } from '../lib/protocol.js'
import {
  MODEL_MANIFEST_FILE,
  ensureModels,
  hashFile,
  inspectModels,
  modelSpecs,
  readManifest,
  resetVerifiedCache,
} from '../lib/models.js'

async function makeTempDir() {
  return await mkdtemp(join(tmpdir(), 'emulsion-inference-test-'))
}

/** 伪造一份小模型的规格，用来免下载地验证"体积+哈希"两级门。 */
function fakeSpec(body, overrides = {}) {
  return {
    fake: {
      id: 'fake',
      kind: 'detector',
      version: 'test',
      file: 'fake.onnx',
      sha256: createHash('sha256').update(body).digest('hex'),
      sizeBytes: Buffer.byteLength(body),
      license: 'MIT',
      licenseUrl: 'https://example.invalid/license',
      source: 'https://example.invalid/model',
      ...overrides,
    },
  }
}

beforeEach(() => {
  resetVerifiedCache()
})

test('inspectModels 对空目录报全部缺失', async () => {
  const dir = await makeTempDir()
  const models = await inspectModels(dir)
  assert.deepEqual(
    models.map((model) => [model.id, model.present]),
    [
      ['yunet', false],
      ['sface', false],
    ],
  )
  assert.equal(models[0].expectedSizeBytes, 229738)
})

test('inspectModels 只报体积，不做哈希（伪造任意内容也算 present）', async () => {
  const dir = await makeTempDir()
  await writeFile(join(dir, 'face_detection_yunet_2026may.onnx'), 'not a model')
  const [yunet] = await inspectModels(dir)
  assert.equal(yunet.present, true)
  assert.equal(yunet.sizeBytes, Buffer.byteLength('not a model'))
})

test('ensureModels 在模型缺失时抛 MODEL_MISSING', async () => {
  const dir = await makeTempDir()
  await assert.rejects(ensureModels(dir), (error) => {
    assert.ok(error instanceof ProtocolError)
    assert.equal(error.code, ERROR_CODES.MODEL_MISSING)
    assert.match(error.message, /yunet/)
    return true
  })
})

test('ensureModels 在体积不符时抛 MODEL_HASH_MISMATCH，且不做哈希', async () => {
  const dir = await makeTempDir()
  await writeFile(join(dir, 'fake.onnx'), 'short')
  await assert.rejects(ensureModels(dir, fakeSpec('a much longer body')), (error) => {
    assert.equal(error.code, ERROR_CODES.MODEL_HASH_MISMATCH)
    assert.match(error.message, /bytes, expected/)
    return true
  })
})

test('ensureModels 在体积相同但内容不同时抛 MODEL_HASH_MISMATCH', async () => {
  const dir = await makeTempDir()
  await writeFile(join(dir, 'fake.onnx'), 'bbbbbbbb')
  await assert.rejects(ensureModels(dir, fakeSpec('aaaaaaaa')), (error) => {
    assert.equal(error.code, ERROR_CODES.MODEL_HASH_MISMATCH)
    assert.match(error.message, /sha256 is/)
    return true
  })
})

test('ensureModels 通过后返回许可与来源，供库内 face_models 落库', async () => {
  const dir = await makeTempDir()
  await writeFile(join(dir, 'fake.onnx'), 'model-body')
  const [model] = await ensureModels(dir, fakeSpec('model-body'))
  assert.equal(model.id, 'fake')
  assert.equal(model.sha256, createHash('sha256').update('model-body').digest('hex'))
  assert.equal(model.license, 'MIT')
  assert.equal(model.path, join(dir, 'fake.onnx'))
})

test('ensureModels 重复调用复用哈希缓存且结果一致', async () => {
  const dir = await makeTempDir()
  const specs = fakeSpec('model-body')
  await writeFile(join(dir, 'fake.onnx'), 'model-body')
  const [first] = await ensureModels(dir, specs)
  const [again] = await ensureModels(dir, specs)
  assert.deepEqual(again, first)
})

test('ensureModels 缓存不掩盖内容替换：同体积改写后仍被拒', async () => {
  const dir = await makeTempDir()
  const path = join(dir, 'fake.onnx')
  await writeFile(path, 'aaaaaaaa')
  await ensureModels(dir, fakeSpec('aaaaaaaa'))
  await writeFile(path, 'bbbbbbbb') // 体积不变，只有 mtime 变
  await assert.rejects(ensureModels(dir, fakeSpec('aaaaaaaa')), (error) => {
    assert.equal(error.code, ERROR_CODES.MODEL_HASH_MISMATCH)
    return true
  })
})

test('readManifest 对缺失/损坏/非对象内容都返回 null', async () => {
  const dir = await makeTempDir()
  assert.equal(await readManifest(dir), null)
  await writeFile(join(dir, MODEL_MANIFEST_FILE), '{oops')
  assert.equal(await readManifest(dir), null)
  await writeFile(join(dir, MODEL_MANIFEST_FILE), '[1,2]')
  assert.equal(await readManifest(dir), null)
})

test('readManifest 读出合法清单', async () => {
  const dir = await makeTempDir()
  await writeFile(join(dir, MODEL_MANIFEST_FILE), JSON.stringify({ version: 1, models: {} }))
  assert.deepEqual(await readManifest(dir), { version: 1, models: {} })
})

test('hashFile 与 crypto 的一次性哈希一致', async () => {
  const dir = await makeTempDir()
  const path = join(dir, 'blob.bin')
  await writeFile(path, 'abcdefgh')
  assert.equal(await hashFile(path), createHash('sha256').update('abcdefgh').digest('hex'))
})

test('modelSpecs 只报声明，不做任何文件系统探测', () => {
  const specs = modelSpecs(fakeSpec('body'))
  assert.deepEqual(specs, [
    {
      id: 'fake',
      kind: 'detector',
      version: 'test',
      file: 'fake.onnx',
      sha256: createHash('sha256').update('body').digest('hex'),
      sizeBytes: 4,
      license: 'MIT',
      licenseUrl: 'https://example.invalid/license',
      source: 'https://example.invalid/model',
    },
  ])
  // present/path 是 ensureModels/inspectModels 的产物，规格清单里不该出现。
  assert.equal('present' in specs[0], false)
  assert.equal('path' in specs[0], false)
})

test('modelSpecs 对不存在的目录也返回真实清单（Go 侧下载器据此决定拉什么）', () => {
  const specs = modelSpecs()
  assert.deepEqual(
    specs.map((spec) => spec.id),
    ['yunet', 'sface'],
  )
  for (const spec of specs) {
    assert.match(spec.sha256, /^[0-9a-f]{64}$/)
    assert.ok(spec.sizeBytes > 0)
    assert.ok(spec.source.startsWith('https://'))
    assert.ok(spec.licenseUrl.startsWith('https://'))
    assert.ok(spec.license.length > 0)
  }
  const yunet = specs.find((spec) => spec.id === 'yunet')
  assert.equal(yunet.file, 'face_detection_yunet_2026may.onnx')
  assert.equal(yunet.sizeBytes, 229738)
  const sface = specs.find((spec) => spec.id === 'sface')
  assert.equal(sface.file, 'face_recognition_sface_2021dec.onnx')
  assert.equal(sface.sizeBytes, 38696353)
})
