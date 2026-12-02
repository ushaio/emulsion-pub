import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const require = createRequire(new URL('../renderer/package.json', import.meta.url))
const ts = require('typescript')
const source = await readFile(new URL('../renderer/src/lib/ui/observe-layout-size.ts', import.meta.url), 'utf8')

function fixture() {
  const instances = []
  let committing = false
  let commits = 0
  class ResizeObserver {
    targets = new Set()
    constructor(callback) { this.deliver = callback; instances.push(this) }
    observe(target) { this.targets.add(target) }
    unobserve(target) { this.targets.delete(target) }
    disconnect() { this.targets.clear() }
  }
  const module = { exports: {} }
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, {
    module, exports: module.exports, ResizeObserver,
    require: () => ({ flushSync: fn => { commits++; committing = true; try { fn() } finally { committing = false } } }),
  })
  return { observe: module.exports.observeLayoutSize, instances, isCommitting: () => committing, commits: () => commits }
}

test('all resized regions deliver their geometry inside one synchronous commit', () => {
  const f = fixture(), a = {}, b = {}, seen = []
  const stopA = f.observe(a, entry => { assert.ok(f.isCommitting()); seen.push(entry.contentRect.width) })
  const stopB = f.observe(b, entry => { assert.ok(f.isCommitting()); seen.push(entry.contentRect.width) })
  assert.equal(f.instances.length, 1)
  f.instances[0].deliver([{ target: a, contentRect: { width: 500 } }, { target: b, contentRect: { width: 800 } }])
  assert.deepEqual(seen, [500, 800])
  assert.equal(f.commits(), 1)
  stopA(); stopB()
  assert.equal(f.instances[0].targets.size, 0)
})

test('closing one subscriber preserves the other; hiding and restoring reconnects cleanly', () => {
  const f = fixture(), node = {}, seen = []
  const stopA = f.observe(node, () => seen.push('a'))
  const stopB = f.observe(node, () => seen.push('b'))
  stopA()
  f.instances[0].deliver([{ target: node }])
  assert.deepEqual(seen, ['b'])
  stopB()
  f.instances[0].deliver([{ target: node }])
  assert.deepEqual(seen, ['b'])
  const stopRestored = f.observe(node, () => seen.push('restored'))
  assert.equal(f.instances.length, 2)
  f.instances[1].deliver([{ target: node }])
  assert.deepEqual(seen, ['b', 'restored'])
  stopRestored()
})
