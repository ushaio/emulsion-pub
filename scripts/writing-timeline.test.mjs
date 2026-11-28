import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildWritingTimeline } from '../renderer/src/pages/admin-logs/timeline/writing-timeline.ts'

process.env.TZ = 'Asia/Shanghai'
const doc = (key, createdAt, extra = {}) => ({ key, title: key, kind: 'story', createdAt, ...extra })

test('orders each article once by creation descending, regardless of modification or repeated saves', () => {
  const documents = [
    doc('older', '2026-11-25T10:00:00+08:00', { savedAt: Date.now(), writingHistory: Array.from({length:10},(_,i)=>({id:i,kind:'saved',at:Date.now()})) }),
    doc('newest', '2026-11-27T08:00:00+08:00', { savedAt: 1 }),
    doc('middle', '2026-11-26T22:00:00+08:00'),
  ]
  const before = JSON.stringify(documents)
  const rows = buildWritingTimeline(documents)
  assert.deepEqual(rows.map(row => row.id), ['newest', 'middle', 'older'])
  assert.equal(rows.length, 3)
  assert.equal(JSON.stringify(documents), before)
})

test('missing or invalid creation times remain visible at the end, never replaced with save timestamps', () => {
  const rows = buildWritingTimeline([doc('missing', undefined, {savedAt:Date.now()}), doc('invalid','bad'), doc('known','2026-10-01T10:00:00+08:00')])
  assert.equal(rows[0].id, 'known')
  assert.ok(rows.slice(1).every(row => row.day === 'unknown' && row.createdAt === null))
})

test('groups creation dates in local calendar days including timezone boundaries', () => {
  const rows = buildWritingTimeline([doc('a','2026-11-26T16:05:00Z'), doc('b','2026-11-26T15:55:00Z')])
  assert.deepEqual(rows.map(row => row.day), ['2026-11-27','2026-11-26'])
})

test('equal creation times use stable article keys rather than the incoming order', () => {
  const a=doc('a','2026-11-27T08:00:00+08:00'), b=doc('b','2026-11-27T08:00:00+08:00')
  assert.deepEqual(buildWritingTimeline([b,a]).map(row=>row.id), ['a','b'])
  assert.deepEqual(buildWritingTimeline([a,b]).map(row=>row.id), ['a','b'])
})

test('blogs and stories share one timeline; empty input is empty', () => {
  assert.deepEqual(buildWritingTimeline([doc('story','2026-11-26T10:00:00Z'),doc('blog','2026-11-27T10:00:00Z',{kind:'blog'})]).map(row=>row.id), ['blog','story'])
  assert.deepEqual(buildWritingTimeline([]), [])
})