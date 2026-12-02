import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const require = createRequire(new URL('../renderer/package.json', import.meta.url))
const ts = require('typescript')
const source = ts.createSourceFile('workbench.tsx', await readFile(new URL('../renderer/src/features/library/local/workbench/LocalLibraryWorkbench.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const component = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'LocalLibraryWorkbench')
const declarations = component.body.statements.filter(ts.isVariableStatement).flatMap(node => [...node.declarationList.declarations])

function loadCallback(name, context) {
  const declaration = declarations.find(node => node.name.getText(source) === name)
  assert.ok(declaration, `missing callback ${name}`)
  const code = ts.transpile(`(${declaration.initializer.getText(source)})`, { target: ts.ScriptTarget.ESNext })
  return vm.runInNewContext(code, { useCallback: callback => callback, ...context })
}

for (const name of ['refreshSnapshot', 'reloadFolders']) {
  for (const nextSession of ['A', 'B', null]) {
    test(`${name} only applies responses to the requesting session (${nextSession})`, async () => {
      const response = Promise.withResolvers()
      const applied = []
      const undoSessionRef = { current: 'A' }
      const callback = loadCallback(name, {
        undoSessionRef, snapshot: { sessionId: 'A' },
        localLibraryApi: { snapshot: () => response.promise, listFolders: () => response.promise },
        onSnapshot: value => applied.push(value), setFolders: value => applied.push(value),
      })
      const pending = callback()
      undoSessionRef.current = nextSession
      response.resolve(name === 'refreshSnapshot' ? { sessionId: 'A' } : [{ relativePath: 'only-in-A' }])
      await pending
      assert.equal(applied.length, nextSession === 'A' ? 1 : 0)
    })
  }
}

test('a delayed folder load failure is silent after switching libraries', async () => {
  const response = Promise.withResolvers()
  const messages = []
  const undoSessionRef = { current: 'A' }
  const callback = loadCallback('reloadFolders', {
    undoSessionRef, snapshot: { sessionId: 'A' }, localLibraryApi: { listFolders: () => response.promise },
    setFolders: () => {}, toast: { error: message => messages.push(message) }, parseLocalLibraryError: error => error,
  })
  const pending = callback()
  undoSessionRef.current = 'B'
  response.reject(new Error('A is closed'))
  await pending
  assert.deepEqual(messages, [])
})

test('a rename failure cannot toast or release the next library busy state', async () => {
  const response = Promise.withResolvers()
  const messages = [], busy = []
  const undoSessionRef = { current: 'A' }
  const callback = loadCallback('renameAsset', {
    undoSessionRef, snapshot: { sessionId: 'A' }, assetFileOperation: { mode: 'rename', asset: { id: 'asset-a' } },
    localLibraryApi: { renameAsset: () => response.promise },
    setAssetFileOperationBusy: value => busy.push(value),
    toast: { error: message => messages.push(message) }, parseLocalLibraryError: error => error,
  })
  const pending = callback('renamed.jpg')
  undoSessionRef.current = 'B'
  response.reject(new Error('A is closed'))
  await pending
  assert.deepEqual(messages, [])
  assert.deepEqual(busy, [true])
})

test('a failed old folder plan cannot clear a plan in the next library', async () => {
  const response = Promise.withResolvers()
  const plans = []
  const undoSessionRef = { current: 'A' }
  const callback = loadCallback('organizeFolder', {
    undoSessionRef, snapshot: { sessionId: 'A' },
    organizeFolderTarget: { mode: 'move', target: { relativePath: 'source' } },
    performFolderMove: () => response.promise, setFolderMovePlan: value => plans.push(value),
  })
  const pending = callback('target', 'source')
  undoSessionRef.current = 'B'
  response.resolve(false)
  await pending
  assert.deepEqual(plans, [])
})
