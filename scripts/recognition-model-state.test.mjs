import assert from 'node:assert/strict'
import test from 'node:test'
import { recognitionModelState } from '../renderer/src/features/library/local/people/recognition-model-state.ts'

test('unsupported and unavailable plugins require plugin management, never model download', () => {
  for (const [errorCode, expected] of [['UNSUPPORTED', 'plugin-update'], ['INFERENCE_UNAVAILABLE', 'plugin-unavailable']]) {
    assert.deepEqual(recognitionModelState({ state: 'failed', errorCode }, false, false), { state: expected, action: 'plugins' })
  }
})

test('missing models and interrupted downloads expose the corresponding download action', () => {
  assert.deepEqual(recognitionModelState({ state: 'idle' }, false, false), { state: 'missing', action: 'download' })
  assert.deepEqual(recognitionModelState({ state: 'failed', errorCode: 'MODEL_MISSING' }, false, false), { state: 'missing', action: 'download' })
  for (const errorCode of ['MODEL_DOWNLOAD_FAILED', 'MODEL_HASH_MISMATCH']) {
    assert.deepEqual(recognitionModelState({ state: 'failed', errorCode }, false, false), { state: 'download-failed', action: 'download' })
  }
})

test('unknown failures only offer a new check instead of assuming a download will fix them', () => {
  assert.deepEqual(recognitionModelState({ state: 'failed', errorCode: 'INTERNAL' }, false, false), { state: 'check-failed', action: 'check' })
  assert.deepEqual(recognitionModelState({ state: 'unrecognized' }, false, false), { state: 'check-failed', action: 'check' })
  assert.deepEqual(recognitionModelState(null, false, false, 'RPC unavailable'), { state: 'check-failed', action: 'check' })
})

test('a new check or download hides stale failure actions until it finishes', () => {
  const failed = { state: 'failed', errorCode: 'UNSUPPORTED' }
  assert.deepEqual(recognitionModelState(failed, true, false), { state: 'checking', action: null })
  assert.deepEqual(recognitionModelState(failed, false, true), { state: 'downloading', action: null })
  assert.deepEqual(recognitionModelState({ state: 'checking' }, false, true), { state: 'verifying', action: null })
})

test('ready models expose recognition rather than setup actions', () => {
  assert.deepEqual(recognitionModelState({ state: 'ready' }, false, false), { state: 'ready', action: null })
})
