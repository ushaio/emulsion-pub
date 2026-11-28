import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveAssistantRoute } from '../renderer/src/lib/ai-assistant/chat/routing.ts'

const catalog = {
  defaultModel: 'provider:gemini',
  defaultImageModel: 'provider:image-b',
  models: [
    { id: 'provider:deepseek', capabilities: ['chat'], vision: false },
    { id: 'provider:gemini', capabilities: ['chat'], vision: true },
    { id: 'provider:image-a', capabilities: ['image'] },
    { id: 'provider:image-b', capabilities: ['image'] },
  ],
}

test('selected chat model wins over catalog defaults, attachments and Agent changes', () => {
  for (const backend of ['mastra', 'external']) {
    for (const hasImages of [false, true]) {
      const result = resolveAssistantRoute({ agent: { backend }, catalog, hasImages, manualModel: 'provider:deepseek' })
      assert.equal(result.outputModel, 'provider:deepseek')
      assert.equal(result.valid, true)
    }
  }
})

test('empty or unavailable explicit selection never switches to a default model', () => {
  for (const manualModel of ['', '  ', 'provider:removed', 'provider:image-a']) {
    const result = resolveAssistantRoute({ agent: { backend: 'mastra' }, catalog, manualModel, hasImages: true })
    assert.equal(result.valid, false)
    assert.equal(result.outputModel, manualModel.trim())
  }
  assert.equal(resolveAssistantRoute({ agent: { backend: 'external' }, manualModel: '' }).valid, false)
})

test('image selection is independent of the configured image default', () => {
  const result = resolveAssistantRoute({ catalog, manualModel: 'provider:image-a', imageMode: true })
  assert.equal(result.outputModel, 'provider:image-a')
  assert.equal(result.valid, true)
})

test('CLI model identifiers survive routing without becoming the external placeholder', () => {
  const result = resolveAssistantRoute({ agent: { backend: 'external' }, manualModel: 'cli/model-choice' })
  assert.equal(result.outputModel, 'cli/model-choice')
  assert.equal(result.valid, true)
  assert.equal(resolveAssistantRoute({ agent: { backend: 'external' }, manualModel: 'cli/model-choice', imageMode: true }).valid, false)
})
