import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(new URL('../renderer/package.json', import.meta.url))
const { build } = createRequire(require.resolve('vite'))('esbuild')
async function bundle(contents, plugins = []) {
  const result = await build({ stdin: { contents, resolveDir: root, loader: 'ts' }, bundle: true, write: false, platform: 'node', format: 'esm', alias: { '@': path.join(root, 'renderer/src') }, plugins })
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)
}
const scene = await bundle(`export * from './renderer/src/lib/ai/scenes'; export * from './renderer/src/pages/settings/ai/config'; export * from './renderer/src/pages/settings/ai/mutations'; export * from './renderer/src/lib/ai-assistant/chat/handoff'`)
const config = () => scene.normalizeAiConfig({ providers: {
  studio: { base_url: 'http://example.invalid/v1', api_key: 'fixture', models: ['vision:large', 'text', 'paint'], vision_models: ['vision:large'], tool_models: ['vision:large'], image_models: ['paint'] },
  other: { models: ['eyes'], vision_models: ['eyes'] },
}, default_model: 'studio:text' })

test('provider bindings survive normalization and unrelated model settings saves', () => {
  const saved = config()
  saved.scene_models = { asset_tags: 'studio:vision:large', asset_description: 'missing:model' }
  saved.prompts.asset_tags = '只输出 JSON 数组'
  assert.deepEqual(scene.buildAiConfigPayload(scene.normalizeAiConfig(saved)).scene_models, saved.scene_models)
  const renamed = scene.renameProvider(saved, 'studio', 'renamed')
  assert.equal(renamed.scene_models.asset_tags, 'renamed:vision:large')
  assert.equal(scene.restoreSceneModelsAfterProviderDiscard(renamed, saved).asset_tags, 'renamed:vision:large')
  const modelEdit = scene.renameModel(saved, 'studio', 0, 'new')
  assert.equal(scene.restoreSceneModelsAfterProviderDiscard(modelEdit, saved).asset_tags, 'studio:vision:large')
  assert.equal(scene.renameModel(renamed, 'renamed', 0, 'new').scene_models.asset_tags, 'renamed:new')
  assert.equal(scene.removeProvider(saved, 'studio').scene_models.asset_tags, 'studio:vision:large')
})

test('explicit bindings reject removed, disabled and incompatible models without substitution', () => {
  const saved = config()
  for (const model of ['missing:model', 'studio:deleted', 'studio:', 'studio:text']) {
    saved.scene_models.asset_tags = model
    assert.throws(() => scene.configuredAiScene(saved, 'asset_tags'), /场景配置/)
  }
  saved.scene_models.asset_tags = 'studio:vision:large'
  saved.providers.studio.disabled = true
  assert.throws(() => scene.configuredAiScene(saved, 'asset_tags'), /停用/)
  assert.match(scene.sceneModelProblem(saved, 'essay_one_click', 'other:eyes'), /工具调用/)
  assert.match(scene.sceneModelProblem(config(), 'editor_polish', 'studio:paint'), /文本模型/)
  assert.deepEqual(scene.sceneProviderModels(config().providers.studio, scene.aiScene('asset_tags')), ['vision:large'])
})

test('saving changed scenes preserves other scenes and newly changed provider secrets', () => {
  const baseline = config()
  const drafts = scene.sceneDrafts(baseline)
  drafts.asset_tags = { model: 'studio:vision:large', prompt: '  输出三个中文标签的 JSON 数组  ' }
  const latest = structuredClone(baseline)
  latest.providers.studio.api_key = 'new-key'
  latest.prompts.editor_polish = '保留句子节奏'
  const merged = scene.mergeSceneDrafts(latest, baseline, drafts)
  assert.equal(merged.providers.studio.api_key, 'new-key')
  assert.equal(merged.prompts.editor_polish, '保留句子节奏')
  assert.equal(merged.prompts.asset_tags, '输出三个中文标签的 JSON 数组')
  assert.equal(merged.scene_models.asset_tags, 'studio:vision:large')
  assert.equal(baseline.scene_models.asset_tags, undefined)
})

test('concurrent scene edits, deleted models and blank prompts block save', () => {
  const baseline = config()
  const drafts = scene.sceneDrafts(baseline)
  drafts.asset_tags = { model: 'studio:vision:large', prompt: '输出三个中文标签' }
  const latest = structuredClone(baseline)
  latest.prompts.asset_tags = '其他窗口的修改'
  assert.throws(() => scene.mergeSceneDrafts(latest, baseline, drafts), /其他窗口/)
  latest.prompts = {}
  latest.providers.studio.disabled = true
  assert.throws(() => scene.mergeSceneDrafts(latest, baseline, drafts), /停用/)
  drafts.asset_tags.prompt = ' '
  assert.throws(() => scene.mergeSceneDrafts(baseline, baseline, drafts), /不能为空/)
})

test('restoring built-in instructions removes only that override and binding', () => {
  const baseline = config()
  baseline.scene_models.asset_tags = 'studio:vision:large'
  baseline.prompts.asset_tags = '自定义'
  baseline.prompts.asset_description = '另一场景'
  const drafts = scene.sceneDrafts(baseline)
  drafts.asset_tags = { model: '', prompt: scene.aiScenePrompt('asset_tags').defaultText }
  const saved = scene.mergeSceneDrafts(baseline, baseline, drafts)
  assert.equal(saved.prompts.asset_tags, undefined)
  assert.equal(saved.scene_models.asset_tags, undefined)
  assert.equal(saved.prompts.asset_description, '另一场景')
})

test('essay handoff carries the exact provider model and cleanup consumes it', () => {
  const url = scene.buildWorkbenchHandoffUrl({ prompt: '写文章', model: 'studio:vision:large', agent: 'mo', images: ['https://example.invalid/image.jpg'] })
  const params = new URLSearchParams(url.split('?')[1])
  assert.equal(params.get('model'), 'studio:vision:large')
  assert.equal(params.get('agent'), 'mo')
  scene.HANDOFF_PARAMS.forEach(key => params.delete(key))
  assert.equal(params.size, 0)
})

const runtime = await bundle(`export * from './renderer/src/features/library/local/ai-tags'; export * from './renderer/src/features/library/local/ai-describe'; export * from './renderer/src/lib/editor/milkdown-ai'`, [{
  name: 'isolated-ai', setup(build) {
    build.onResolve({ filter: /^(?:@mo-gallery\/ai-agent|@\/lib\/api\/editor-ai-(?:bridge|local)|@\/lib\/ai-assistant\/chat\/image-data)$/ }, args => ({ path: args.path, namespace: 'fixture' }))
    build.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: `
      export async function GetAiConfig() { return globalThis.sceneFixture.config }
      export async function getLocalEndpoint() { return 'http://example.invalid' }
      export async function resolveAgentRoleModel(_model, role) { return role === 'vision' ? 'other:eyes' : 'studio:text' }
      export async function fetchImageAsDataUrl() { return 'data:image/jpeg;base64,fixture' }
      export async function generateEditorAiText(request) { globalThis.sceneFixture.requests.push(request); return request.messages[0].text === '标签指令' ? '["海边","日落"]' : '海边的日落' }
      export async function streamEditorAiText(request) { globalThis.sceneFixture.requests.push(request); request.onChunk('润色结果') }
    ` }))
  },
}])

test('tags, description and streaming polish use independent saved models and instructions', async () => {
  const saved = config()
  saved.scene_models = { asset_tags: 'studio:vision:large', asset_description: 'other:eyes', editor_polish: 'studio:text' }
  saved.prompts = { asset_tags: '标签指令', asset_description: '描述指令', editor_polish: '润色指令' }
  globalThis.sceneFixture = { config: saved, requests: [] }
  assert.deepEqual(await runtime.generateAssetTags({ previewUrl: '/photo' }), ['海边', '日落'])
  await runtime.generateAssetDescription({ previewUrl: '/photo' })
  for await (const chunk of runtime.createMilkdownAiProvider()({ document: '正文', selection: '正文', instruction: '润色' }, new AbortController().signal)) assert.equal(chunk, '润色结果')
  assert.deepEqual(globalThis.sceneFixture.requests.map(request => [request.model, request.messages[0].text]), [
    ['studio:vision:large', '标签指令'], ['other:eyes', '描述指令'], ['studio:text', '润色指令'],
  ])
  saved.providers.studio.disabled = true
  await assert.rejects(runtime.generateAssetTags({ previewUrl: '/photo' }), /停用/)
  assert.equal(globalThis.sceneFixture.requests.length, 3)
  delete saved.scene_models.asset_description
  await runtime.generateAssetDescription({ previewUrl: '/photo' })
  assert.equal(globalThis.sceneFixture.requests.at(-1).model, 'other:eyes')
})
