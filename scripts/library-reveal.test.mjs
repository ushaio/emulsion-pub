import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nearestLibraryScrollTop } from '../renderer/src/lib/library/reveal.ts'

test('visible cards do not move; offscreen cards move only enough to reveal them', () => {
  assert.equal(nearestLibraryScrollTop(300, 600, 400, 160, 36), 300)
  assert.equal(nearestLibraryScrollTop(300, 600, 850, 160, 36), 410)
  assert.equal(nearestLibraryScrollTop(300, 600, 310, 160, 36), 274)
  assert.equal(nearestLibraryScrollTop(0, 600, 0, 160, 36), 0)
})

test('oversized portrait cards align to the top without oscillating', () => {
  assert.equal(nearestLibraryScrollTop(0, 600, 2000, 900, 36), 1964)
  assert.equal(nearestLibraryScrollTop(1964, 600, 2000, 900, 36), 1964)
  assert.equal(nearestLibraryScrollTop(2100, 600, 2000, 900, 36), 2100)
})
