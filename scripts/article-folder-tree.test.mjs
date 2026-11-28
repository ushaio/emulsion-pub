import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'

const values = new Map()
globalThis.localStorage = {
  getItem: key => values.get(key) ?? null,
  setItem: (key, value) => values.set(key, value),
  removeItem: key => values.delete(key),
}
globalThis.window = { localStorage: globalThis.localStorage }
const { useLocalArticleFolders: store } = await import('../renderer/src/store/local-article-folders.ts')
beforeEach(() => store.setState({ folders: [], assignments: {} }))

test('folder names are unique among siblings and may repeat under different parents', () => {
  const root = store.getState().createFolder('旅行')
  const second = store.getState().createFolder('生活')
  assert.ok(root && second)
  assert.ok(store.getState().createFolder('夏天', root))
  assert.equal(store.getState().createFolder(' 夏天 ', root), null)
  assert.ok(store.getState().createFolder('夏天', second))
  assert.equal(store.getState().createFolder('   '), null)
  assert.equal(store.getState().createFolder('子文件夹', 'missing'), null)
})

test('moving folders keeps descendants and article assignments, and rejects cycles', () => {
  const root = store.getState().createFolder('旅行')
  const child = store.getState().createFolder('夏天', root)
  const leaf = store.getState().createFolder('海边', child)
  const target = store.getState().createFolder('日记')
  store.getState().assignDraft('article', leaf)
  const before = store.getState()
  assert.equal(store.getState().moveFolder(root, leaf), false)
  assert.equal(store.getState().moveFolder(root, root), false)
  assert.equal(store.getState().moveFolder(root, 'missing'), false)
  assert.equal(store.getState(), before)
  assert.equal(store.getState().moveFolder(child, target), true)
  assert.equal(store.getState().folders.find(f => f.id === child).parentId, target)
  assert.equal(store.getState().folders.find(f => f.id === leaf).parentId, child)
  assert.equal(store.getState().assignments.article, leaf)
})

test('rename and move reject a duplicate sibling name without changing the tree', () => {
  const a = store.getState().createFolder('A')
  const b = store.getState().createFolder('B')
  const child = store.getState().createFolder('A', b)
  assert.equal(store.getState().renameFolder(b, 'A'), false)
  assert.equal(store.getState().moveFolder(child), false)
  assert.equal(store.getState().folders.find(f => f.id === child).parentId, b)
  assert.equal(store.getState().renameFolder(a, 'C'), true)
  assert.equal(store.getState().moveFolder(child), true)
})

test('deleting a folder promotes child folders and articles without losing contents', () => {
  const parent = store.getState().createFolder('旅行')
  const folder = store.getState().createFolder('夏天', parent)
  const child = store.getState().createFolder('海边', folder)
  store.getState().assignDraft('direct', folder)
  store.getState().assignDraft('nested', child)
  assert.equal(store.getState().deleteFolder(folder), true)
  assert.equal(store.getState().folders.find(f => f.id === child).parentId, parent)
  assert.equal(store.getState().assignments.direct, parent)
  assert.equal(store.getState().assignments.nested, child)
  assert.equal(store.getState().deleteFolder(parent), true)
  assert.equal(store.getState().folders.find(f => f.id === child).parentId, undefined)
  assert.equal(store.getState().assignments.direct, undefined)
  assert.equal(store.getState().assignments.nested, child)
})

test('deletion does not silently create duplicate siblings; invalid article targets are rejected', () => {
  const parent = store.getState().createFolder('旅行')
  store.getState().createFolder('夏天')
  store.getState().createFolder('夏天', parent)
  const before = store.getState()
  assert.equal(store.getState().deleteFolder(parent), false)
  assert.equal(store.getState().assignDraft('article', 'missing'), false)
  assert.equal(store.getState(), before)
})

test('hierarchy and article placement survive persistence and rehydration', async () => {
  const parent = store.getState().createFolder('旅行')
  const child = store.getState().createFolder('海边', parent)
  store.getState().assignDraft('article', child)
  const saved = values.get('mo-gallery:local-article-folders')
  store.setState({ folders: [], assignments: {} })
  values.set('mo-gallery:local-article-folders', saved)
  await store.persist.rehydrate()
  assert.equal(store.getState().folders.find(f => f.id === child).parentId, parent)
  assert.equal(store.getState().assignments.article, child)
})
