import assert from 'node:assert/strict'
import { test } from 'node:test'
import { registerZineAgentConversation, zineAgentRequest } from '../renderer/src/lib/zine/ai/agent-conversation.ts'

const target = requestId => ({ requestId, projectId: 'project-a', spreadId: 'spread-a', assertCurrent() {}, release() {} })

test('MCP changes belong to their exact request until it finishes', () => {
  const request = target('request-a')
  const release = registerZineAgentConversation('floating-conversation', request)
  try {
    assert.deepEqual(zineAgentRequest('request-a'), { conversationId: 'floating-conversation', target: request })
    assert.throws(() => zineAgentRequest(), /身份缺失/)
    assert.throws(() => zineAgentRequest('unknown'), /失效/)
  } finally { release() }
  assert.throws(() => zineAgentRequest('request-a'), /失效/)
})

test('concurrent requests retain their own conversation and target', () => {
  const firstTarget = target('first')
  const secondTarget = target('second')
  const first = registerZineAgentConversation('first-conversation', firstTarget)
  const second = registerZineAgentConversation('second-conversation', secondTarget)
  try {
    assert.deepEqual(zineAgentRequest('first'), { conversationId: 'first-conversation', target: firstTarget })
    assert.deepEqual(zineAgentRequest('second'), { conversationId: 'second-conversation', target: secondTarget })
    second()
    second()
    assert.throws(() => zineAgentRequest('second'), /失效/)
    assert.equal(zineAgentRequest('first').conversationId, 'first-conversation')
  } finally { first(); second() }
})

test('requests in the same conversation cannot overwrite each other', () => {
  const firstTarget = target('first')
  const secondTarget = target('second')
  const first = registerZineAgentConversation('same-conversation', firstTarget)
  const second = registerZineAgentConversation('same-conversation', secondTarget)
  try {
    assert.throws(() => registerZineAgentConversation('other', firstTarget), /重复/)
    first()
    assert.throws(() => zineAgentRequest('first'), /失效/)
    assert.equal(zineAgentRequest('second').target, secondTarget)
  } finally { first(); second() }
})
