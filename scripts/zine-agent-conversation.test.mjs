import assert from 'node:assert/strict'
import { test } from 'node:test'
import { registerZineAgentConversation, zineAgentConversationId } from '../renderer/src/lib/zine/ai/agent-conversation.ts'

test('MCP changes belong to the running conversation until it finishes', () => {
  assert.throws(zineAgentConversationId, /没有运行中的/)
  const release = registerZineAgentConversation('floating-conversation')
  try {
    assert.equal(zineAgentConversationId(), 'floating-conversation')
  } finally {
    release()
  }
  assert.throws(zineAgentConversationId, /没有运行中的/)
})

test('concurrent conversations reject ambiguous writes instead of choosing a foreground chat', () => {
  const first = registerZineAgentConversation('first-conversation')
  const second = registerZineAgentConversation('second-conversation')
  try {
    assert.throws(zineAgentConversationId, /多个 AI 会话/)
    second()
    assert.equal(zineAgentConversationId(), 'first-conversation')
    second()
    assert.equal(zineAgentConversationId(), 'first-conversation')
  } finally {
    first()
    second()
  }
  assert.throws(zineAgentConversationId, /没有运行中的/)
})

test('overlapping registrations in one conversation retain ownership until the last completes', () => {
  const first = registerZineAgentConversation('same-conversation')
  const second = registerZineAgentConversation('same-conversation')
  try {
    first()
    assert.equal(zineAgentConversationId(), 'same-conversation')
  } finally {
    first()
    second()
  }
  assert.throws(zineAgentConversationId, /没有运行中的/)
})
