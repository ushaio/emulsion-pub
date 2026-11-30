import assert from 'node:assert/strict'
import { test } from 'node:test'
import { selectLibraryItem } from '../renderer/src/lib/library/selection.ts'

test('single click replaces selection; Ctrl toggles and establishes an anchor', () => {
  const ids = ['a', 'b', 'c', 'd', 'e']
  const single = selectLibraryItem(ids, ['c', 'd'], 'c', 'a')
  assert.deepEqual(single, { selectedIds: ['a'], anchorId: 'a' })
  const added = selectLibraryItem(ids, single.selectedIds, single.anchorId, 'd', { toggle: true })
  assert.deepEqual(added, { selectedIds: ['a', 'd'], anchorId: 'd' })
  assert.deepEqual(selectLibraryItem(ids, added.selectedIds, added.anchorId, 'a', { toggle: true }), { selectedIds: ['d'], anchorId: 'a' })
})

test('Shift extends and contracts a range without moving its anchor', () => {
  const ids = ['a', 'b', 'c', 'd', 'e']
  const extended = selectLibraryItem(ids, ['b'], 'b', 'e', { range: true })
  assert.deepEqual(extended, { selectedIds: ['b', 'c', 'd', 'e'], anchorId: 'b' })
  assert.deepEqual(selectLibraryItem(ids, extended.selectedIds, extended.anchorId, 'c', { range: true }), { selectedIds: ['b', 'c'], anchorId: 'b' })
  assert.deepEqual(selectLibraryItem(ids, ['d'], 'd', 'b', { range: true }), { selectedIds: ['b', 'c', 'd'], anchorId: 'd' })
})

test('Ctrl+Shift adds a range and locked items stay outside selectable order', () => {
  const ids = ['a', 'c', 'd', 'e']
  assert.deepEqual(selectLibraryItem(ids, ['e', 'a'], 'a', 'd', { toggle: true, range: true }), { selectedIds: ['e', 'a', 'c', 'd'], anchorId: 'a' })
  assert.deepEqual(selectLibraryItem(ids, ['a'], 'a', 'locked'), { selectedIds: ['a'], anchorId: 'a' })
  assert.deepEqual(selectLibraryItem(ids, [], null, 'c', { range: true }), { selectedIds: ['c'], anchorId: 'c' })
  assert.deepEqual(selectLibraryItem(ids, ['a'], 'removed', 'c', { range: true }), { selectedIds: ['c'], anchorId: 'c' })
})
