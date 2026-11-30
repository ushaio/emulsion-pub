import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyLibraryViewAction, buildLibraryViewHint, libraryViewAssets, readLibraryView, registerLibraryPageHost } from '../renderer/src/lib/ai-assistant/page/library-view.ts'

const asset = id => ({ id, availability: 'active' })
const makeView = () => ({
  viewId: 'first-view', library: { sessionId: 'session-a', libraryId: 'library-a', name: 'Current library', rootPath: 'D:/photos' },
  panel: 'assets', query: { folder: 'trip', formats: ['jpg'], favoritesOnly: true }, pending: false, loading: false,
  total: 500, assets: [asset('prefetched-above'), asset('visible-a'), asset('visible-b'), asset('prefetched-below')],
  visibleIds: ['visible-a', 'visible-b'], selectedIds: ['prefetched-above', 'visible-b'],
  focusedAsset: asset('visible-a'), previewAsset: asset('preview'), collections: [{ id: 'collection-a', name: 'Trip' }],
})

test('viewport, selection, focused item and complete query remain distinct', () => {
  const view = makeView()
  assert.deepEqual(libraryViewAssets(view, 'visible').map(item => item.id), ['visible-a', 'visible-b'])
  assert.deepEqual(libraryViewAssets(view, 'selected').map(item => item.id), ['prefetched-above', 'visible-b'])
  assert.deepEqual(libraryViewAssets(view, 'focused').map(item => item.id), ['visible-a'])
  assert.deepEqual(libraryViewAssets(view, 'preview').map(item => item.id), ['preview'])
  assert.equal(libraryViewAssets(view, 'query').length, 4)
  assert.deepEqual(libraryViewAssets({ ...view, visibleIds: [] }, 'visible'), [])
})

test('pending queries and covering panels cannot expose old grid content', () => {
  assert.throws(() => libraryViewAssets({ ...makeView(), pending: true }, 'visible'), /尚未就绪/)
  for (const panel of ['people', 'nearDuplicates']) assert.throws(() => libraryViewAssets({ ...makeView(), panel }, 'visible'), /背后/)
})

test('page actions reject a changed library, stale assets and foreign collections', () => {
  let view = makeView()
  const actions = []
  const cleanup = registerLibraryPageHost({ read: () => view, apply: action => actions.push(action) })
  try {
    assert.equal(applyLibraryViewAction(view.viewId, { action: 'organize', assetIds: ['visible-a', 'visible-b'] }).requiresUserEdit, true)
    assert.equal(actions.length, 1)
    assert.throws(() => applyLibraryViewAction(view.viewId, { action: 'select', assetIds: ['other-library-photo'] }), /不在当前/)
    assert.throws(() => applyLibraryViewAction(view.viewId, { action: 'collection', collectionId: 'foreign' }), /不属于/)
    view = { ...view, viewId: 'second-view', library: { ...view.library, sessionId: 'session-b' } }
    assert.throws(() => applyLibraryViewAction('first-view', { action: 'select', assetIds: ['visible-a'] }), /已变化/)
    assert.equal(actions.length, 1)
  } finally { cleanup() }
  assert.equal(readLibraryView(), null)
  assert.throws(() => applyLibraryViewAction('second-view', { action: 'scope', scope: 'all' }), /没有打开/)
})

test('hidden page cannot supply cached state and old cleanup cannot remove a new host', () => {
  const old = registerLibraryPageHost({ read: makeView, apply: () => {} })
  let visible = true
  const current = registerLibraryPageHost({ read: () => visible ? makeView() : null, apply: () => {} })
  old()
  assert.equal(readLibraryView().viewId, 'first-view')
  assert.match(buildLibraryViewHint(), /visible-a/)
  visible = false
  assert.equal(readLibraryView(), null)
  assert.doesNotMatch(buildLibraryViewHint(), /visible-a/)
  current()
})
