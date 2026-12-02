import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(new URL('../renderer/package.json', import.meta.url))
const { build } = createRequire(require.resolve('vite'))('esbuild')
const { createStore } = require('zustand/vanilla')
const ts = require('typescript')
const localApiSource = ts.createSourceFile('editor-ai-local.ts', await readFile(path.join(root, 'renderer/src/lib/api/editor-ai-local.ts'), 'utf8'), ts.ScriptTarget.Latest, true)
const generationEntry = localApiSource.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'streamStoryAiGenerate').getText(localApiSource)
const fixture = {
  store: createStore(() => ({})),
  capture: async () => ({}),
  messages: [],
  generate: async () => {},
}
let subscriptions = 0
const subscribe = fixture.store.subscribe
fixture.store.subscribe = listener => {
  subscriptions += 1
  const stop = subscribe(listener)
  let active = true
  return () => {
    if (active) { active = false; subscriptions -= 1 }
    stop()
  }
}
globalThis.__zineRequestFixture = fixture
const result = await build({
  stdin: { contents: `
    export * from './renderer/src/lib/ai-assistant/tools/zine'
    export * from './renderer/src/lib/zine/ai/agent-conversation'
    export * from './renderer/src/lib/zine/ai/mcp-tools'
    export * from './renderer/src/lib/zine/ai/task-registry'
    export * from './renderer/src/lib/zine/ai/request-target'
    export * from './renderer/src/lib/zine/ai/direct-edit-host'
    export * from './renderer/src/lib/agent-tools/registry'
    import './renderer/src/lib/agent-tools/executors/zine'
    import { captureZineAgentTarget } from './renderer/src/lib/zine/ai/request-target'
    import { registerZineAgentConversation } from './renderer/src/lib/zine/ai/agent-conversation'
    const streamStoryAiGenerateForTarget = (...args) => globalThis.__zineRequestFixture.generate(...args)
    export ${generationEntry}
  `, resolveDir: root, loader: 'ts' },
  bundle: true, write: false, platform: 'node', format: 'esm',
  alias: { '@': path.join(root, 'renderer/src'), '@mo-gallery/ai-agent': path.join(root, 'packages/ai-agent/src/index.ts') },
  plugins: [{ name: 'zine-boundaries', setup(builder) {
    builder.onResolve({ filter: /(?:store\/zine|render\/spread-raster|api\/editor-ai-local)$/ }, args => ({ path: args.path, namespace: 'fixture' }))
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: args.path.endsWith('store/zine')
      ? 'export const useZineStore = globalThis.__zineRequestFixture.store'
      : args.path.endsWith('spread-raster')
        ? 'export const captureZineSpreadVisualContext = (...args) => globalThis.__zineRequestFixture.capture(...args)'
        : `export async function appendLocalEditorAiMessage(conversationId, input) {
            const message = { id: 'change-set', ...input }
            globalThis.__zineRequestFixture.messages.push({ conversationId, message })
            return message
          }`, loader: 'ts' }))
  } }],
})
const api = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)
const targets = []
const toolsForRequest = () => {
  const target = api.captureZineAgentTarget()
  targets.push(target)
  return api.buildZineTools('conversation-a', target)
}
afterEach(() => {
  for (const target of targets.splice(0)) target.release()
  assert.equal(subscriptions, 0)
})

const project = id => ({
  id, title: id, pageSize: 'a5', pageOrientation: 'portrait', geometryVersion: 2,
  createdBy: 'fixture', createdAt: 1, updatedAt: 1, assets: [],
  spreads: ['spread-a', 'spread-b'].map(id => ({ id, templateId: 'blank', role: 'content', slots: [{
    id: 'text', kind: 'text', page: 'left', x: 10, y: 10, w: 50, h: 20, rotation: 0, zIndex: 0,
    content: 'Original', align: 'left', fontSize: 12, lineHeight: 1.5, color: '#000000', fontFamily: 'sans-serif',
  }] })),
})
function open(id = 'A', spreadId = 'spread-a') {
  fixture.store.setState({ project: id ? project(id) : null, activeSpreadId: id ? spreadId : null, undoStack: [], redoStack: [], aiTaskId: null })
}
function reset() {
  fixture.messages = []
  fixture.capture = async () => ({})
  fixture.store.setState({
    lockAiTask: taskId => { fixture.store.setState({ aiTaskId: taskId }); return true },
    unlockAiTask: taskId => {
      if (fixture.store.getState().aiTaskId !== taskId) return false
      fixture.store.setState({ aiTaskId: null }); return true
    },
    applyAiSpread: (taskId, projectId, spread) => {
      const state = fixture.store.getState()
      if (state.project?.id !== projectId || state.aiTaskId !== taskId) return false
      fixture.store.setState({ project: { ...state.project, spreads: state.project.spreads.map(item => item.id === spread.id ? spread : item) }, undoStack: [...state.undoStack, state.project.spreads] })
      return true
    },
    save: async () => true,
    undo: () => {
      const state = fixture.store.getState()
      fixture.store.setState({ project: { ...state.project, spreads: state.undoStack.at(-1) }, undoStack: state.undoStack.slice(0, -1), redoStack: [...state.redoStack, state.project.spreads] })
    },
  })
  open()
}
const batch = revision => ({ baseRevision: revision, summary: ['Update text'], operations: [{ operationId: 'edit-text', type: 'set_slot_attrs', spreadId: 'spread-a', slotId: 'text', attrs: { content: 'Changed' } }] })
const read = tools => tools.zine_read_spread.execute({})
const submit = (tools, revision) => tools.zine_submit_operations.execute(batch(revision))

test('a request cannot read a project opened after its tools were created', async () => {
  reset()
  const tools = toolsForRequest()
  open('B')
  assert.match((await read(tools)).error, /切换|失效|changed/i)
  assert.equal(fixture.store.getState().project.spreads[0].slots[0].content, 'Original')
})

test('leaving and returning to the same project or spread never revives a request', async () => {
  for (const switchTarget of [() => open('B'), () => open('A', 'spread-b')]) {
    reset()
    const tools = toolsForRequest()
    const snapshot = await read(tools)
    assert.equal(snapshot.projectId, 'A')
    switchTarget()
    open('A')
    assert.match((await submit(tools, snapshot.revision)).error, /切换|失效|changed/i)
    assert.equal(fixture.store.getState().project.spreads[0].slots[0].content, 'Original')
    assert.equal(fixture.messages.length, 0)
  }
})

test('switching during snapshot capture rejects the result', async () => {
  reset()
  let finish
  fixture.capture = () => new Promise(resolve => { finish = resolve })
  const tools = toolsForRequest()
  const reading = read(tools)
  open('B')
  open('A')
  finish({})
  assert.match((await reading).error, /切换|失效|changed/i)
})

test('a request started without a project cannot adopt a later opened project', async () => {
  reset()
  open(null)
  const tools = toolsForRequest()
  open('A')
  assert.match((await read(tools)).error, /没有|失效|切换/)
})

test('an unchanged request commits to its project and records the change in its conversation', async () => {
  reset()
  const tools = toolsForRequest()
  const snapshot = await read(tools)
  const result = await submit(tools, snapshot.revision)
  assert.equal(result.applied, true, JSON.stringify(result))
  assert.equal(fixture.store.getState().project.spreads[0].slots[0].content, 'Changed')
  assert.equal(fixture.messages[0].conversationId, 'conversation-a')
  const target = targets.at(-1)
  target.release()
  const taskId = fixture.messages[0].message.metadata.task.taskId
  assert.equal(api.getZineTaskHost(taskId).undoTask(taskId), true)
  assert.equal(fixture.store.getState().project.spreads[0].slots[0].content, 'Original')
})

test('switching after simulation rejects the commit even after returning to the original project', async () => {
  reset()
  const target = api.captureZineAgentTarget()
  targets.push(target)
  const host = api.createZineDirectEditHost('A', 'spread-a', target.assertCurrent)
  const snapshot = await host.captureSnapshot()
  const submission = batch(snapshot.revision)
  const simulation = await host.simulate(snapshot, submission.operations)
  open('B')
  open('A')
  await assert.rejects(host.commit({ ...submission, taskId: 'pending-task', capability: 'zine', target: { documentId: 'A', spreadId: 'spread-a' } }, simulation), /切换|失效/)
  assert.equal(fixture.store.getState().project.spreads[0].slots[0].content, 'Original')
})

test('aborting or releasing a request invalidates in-flight reads and removes its subscription', async () => {
  for (const end of ['abort', 'release']) {
    reset()
    const controller = new AbortController()
    const target = api.captureZineAgentTarget(controller.signal)
    targets.push(target)
    let finish
    fixture.capture = () => new Promise(resolve => { finish = resolve })
    const tools = api.buildZineTools('conversation-a', target)
    const reading = read(tools)
    if (end === 'abort') controller.abort()
    else target.release()
    assert.equal(subscriptions, 0)
    finish({})
    assert.match((await reading).error, /失效/)
    assert.match((await read(tools)).error, /失效/)
  }
})

test('external agent reads and writes use the registered request, including before its first read', async () => {
  reset()
  const target = api.captureZineAgentTarget()
  targets.push(target)
  const release = api.registerZineAgentConversation('external-conversation', target)
  const run = async (tool, args = {}) => JSON.parse(await api.resolveAgentToolExecutor(tool).run({ id: 'tool-call', requestId: target.requestId, tool, arguments: args, scene: 'zine' }))
  try {
    open('B')
    open('A')
    assert.equal((await run('zine_read_spread')).ok, false)
    const currentTools = toolsForRequest()
    const current = await read(currentTools)
    assert.equal((await run('zine_submit_operations', batch(current.revision))).ok, false)
    assert.equal(fixture.messages.length, 0)
  } finally { release() }
})

test('an external request can commit without foreground chat ownership', async () => {
  reset()
  const target = api.captureZineAgentTarget()
  targets.push(target)
  const release = api.registerZineAgentConversation('external-conversation', target)
  const run = async (tool, args = {}) => JSON.parse(await api.resolveAgentToolExecutor(tool).run({ id: 'tool-call', requestId: target.requestId, tool, arguments: args, scene: 'zine' }))
  try {
    const readResult = await run('zine_read_spread')
    const result = await run('zine_submit_operations', batch(readResult.result.revision))
    assert.equal(result.ok, true)
    assert.equal(result.result.applied, true)
    assert.equal(fixture.messages[0].conversationId, 'external-conversation')
  } finally { release() }
  await assert.rejects(run('zine_read_spread'), /请求.*失效/)
})

test('generation entry binds before preparation and releases on both success and early failure', async () => {
  for (const fail of [false, true]) {
    reset()
    let begin
    let finish
    let requestId
    const entered = new Promise(resolve => { begin = resolve })
    const prepared = new Promise(resolve => { finish = resolve })
    fixture.generate = async input => {
      requestId = input.zineTarget.requestId
      assert.equal(api.zineAgentRequest(input.zineTarget.requestId).conversationId, 'entry-conversation')
      begin()
      await prepared
      const result = await read(api.buildZineTools(input.conversationId, input.zineTarget))
      assert.match(result.error, /切换|失效/)
      if (fail) throw new Error('preparation failed')
    }
    const generation = api.streamStoryAiGenerate('', { conversationId: 'entry-conversation' }, {})
    await entered
    open('B')
    open('A')
    finish()
    if (fail) await assert.rejects(generation, /preparation failed/)
    else await generation
    assert.throws(() => api.zineAgentRequest(requestId), /请求.*失效/)
    assert.equal(subscriptions, 0)
  }
})

test('abort rejects the first tool read while keeping ownership until the cancelled run settles', async () => {
  reset()
  const controller = new AbortController()
  let finish
  const pending = new Promise(resolve => { finish = resolve })
  fixture.generate = async input => {
    await pending
    const result = await read(api.buildZineTools(input.conversationId, input.zineTarget))
    assert.match(result.error, /失效/)
  }
  const target = api.captureZineAgentTarget()
  const generation = api.streamStoryAiGenerate('', { conversationId: 'cancelled-conversation', zineTarget: target }, { signal: controller.signal })
  controller.abort()
  assert.equal(subscriptions, 0)
  assert.equal(api.zineAgentRequest(target.requestId).conversationId, 'cancelled-conversation')
  assert.throws(api.zineAgentRequest(target.requestId).target.assertCurrent, /失效/)
  finish()
  await generation
  assert.throws(() => api.zineAgentRequest(target.requestId), /请求.*失效/)
})

test('a queued MCP write from a cancelled request cannot adopt the next request', async () => {
  reset()
  const controller = new AbortController()
  let finishOld
  fixture.generate = async () => new Promise(resolve => { finishOld = resolve })
  const target = api.captureZineAgentTarget()
  const oldRun = api.streamStoryAiGenerate('', { conversationId: 'old-conversation', zineTarget: target }, { signal: controller.signal })
  const oldRequest = api.zineAgentRequest(target.requestId)
  const snapshot = await read(api.buildZineTools(oldRequest.conversationId, oldRequest.target))
  const queuedCall = { id: 'queued-old-call', requestId: oldRequest.target.requestId, tool: 'zine_submit_operations', arguments: batch(snapshot.revision), scene: 'zine' }
  controller.abort()
  finishOld()
  await oldRun
  open('B')
  open('A')
  let finishNext
  fixture.generate = async () => new Promise(resolve => { finishNext = resolve })
  const nextRun = api.streamStoryAiGenerate('', { conversationId: 'next-conversation' }, {})
  try {
    await assert.rejects(api.resolveAgentToolExecutor(queuedCall.tool).run(queuedCall), /请求|失效/)
    assert.equal(fixture.store.getState().project.spreads[0].slots[0].content, 'Original')
    assert.equal(fixture.messages.length, 0)
  } finally {
    finishNext()
    await nextRun
  }
})

test('concurrent MCP requests keep distinct targets and conversation ownership', async () => {
  reset()
  const firstTarget = api.captureZineAgentTarget()
  targets.push(firstTarget)
  const releaseFirst = api.registerZineAgentConversation('first-conversation', firstTarget)
  open('B')
  const secondTarget = api.captureZineAgentTarget()
  targets.push(secondTarget)
  const releaseSecond = api.registerZineAgentConversation('second-conversation', secondTarget)
  const run = async (requestId, tool, args = {}) => JSON.parse(await api.resolveAgentToolExecutor(tool).run({ id: 'call', requestId, tool, arguments: args, scene: 'zine' }))
  try {
    assert.equal((await run(firstTarget.requestId, 'zine_read_spread')).ok, false)
    await assert.rejects(run(undefined, 'zine_read_spread'), /身份缺失/)
    const snapshot = await run(secondTarget.requestId, 'zine_read_spread')
    assert.equal(snapshot.result.projectId, 'B')
    releaseFirst()
    assert.equal((await run(secondTarget.requestId, 'zine_submit_operations', batch(snapshot.result.revision))).result.applied, true)
    assert.equal(fixture.messages[0].conversationId, 'second-conversation')
    assert.equal(fixture.store.getState().project.id, 'B')
  } finally { releaseFirst(); releaseSecond() }
})
