import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runTurn } from '../dist/agents/run-agent.js'
import { validateRunRequest } from '../dist/protocol/run-request.js'

test('a missing required tool ends the turn before model execution', async () => {
  let modelCalls = 0
  const request = validateRunRequest({
    version: 1,
    baseURL: 'http://127.0.0.1:1/v1',
    model: 'test:unused',
    task: 'Review this photo',
    requiredTools: ['photos_context'],
    mcpServers: [],
  })
  const events = []
  for await (const event of runTurn(request, {
    signal: new AbortController().signal,
    log() {},
    model: { doStream() { modelCalls++; throw new Error('model must not run') } },
  })) events.push(event)
  assert.equal(modelCalls, 0)
  assert.equal(events.length, 1)
  assert.equal(events[0].kind, 'error')
  assert.match(events[0].error, /photos_context/)
})
