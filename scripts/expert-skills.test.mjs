import assert from 'node:assert/strict'
import test from 'node:test'
import { assertImagePromptSkills, assertSkillRuntime, buildImageSkillContext, buildRequiredSkillContext, normalizeExpertSkillIds, requiredSkillIds } from '../renderer/src/lib/agent/required-skills.ts'

test('expert skills remain required when the user does not mention a skill', () => {
  assert.deepEqual(requiredSkillIds({ expertSkillIds: ['photo-critique'] }), ['photo-critique'])
  assert.deepEqual(requiredSkillIds({
    expertSkillIds: ['photo-critique'], selectedSkillIds: ['photo-critique', 'caption-writer'],
  }), ['photo-critique', 'caption-writer'])
})

test('an explicitly disabled required skill stops the turn', () => {
  assert.throws(() => requiredSkillIds({
    expertSkillIds: ['zine-editor'], disabledSkillIds: ['zine-editor'],
  }), /已禁用必需 Skill：zine-editor/)
  assert.throws(() => requiredSkillIds({
    selectedSkillIds: ['caption-writer'], extensionsEnabled: false,
  }), /请启用扩展/)
  assert.deepEqual(requiredSkillIds({ disabledSkillIds: ['zine-editor'], extensionsEnabled: false }), [])
})

test('malformed expert dependencies are rejected instead of silently discarded', () => {
  for (const value of [null, 'photo-critique', [''], [123]]) {
    assert.throws(() => normalizeExpertSkillIds(value), /非空字符串列表/)
  }
})

test('the exact loaded instructions and reference index reach the model context', () => {
  const result = buildRequiredSkillContext([{
    skill: { id: 'photo-critique', name: '摄影评审' },
    content: 'Only critique details visible in the actual image.',
    references: ['references/film-looks.md'],
  }])
  assert.match(result, /Only critique details visible in the actual image\./)
  assert.match(result, /skillId: photo-critique/)
  assert.match(result, /references\/film-looks.md/)
  assert.equal(buildRequiredSkillContext([]), '')
})

test('prompt-only image preparation cannot claim to execute an operational skill', () => {
  assert.throws(() => assertImagePromptSkills([{
    skill: { name: '影集编辑' }, manifest: { schemaVersion: 1, requiredTools: ['zine_submit_operations'] },
  }]), /生图提示词模式不能执行工具/)
  assert.doesNotThrow(() => assertImagePromptSkills([{
    skill: { name: '提示词设计' }, manifest: { schemaVersion: 1, requiredTools: [] },
  }]))
})

test('image prompt preparation includes reference contents without a tool loop', async () => {
  const reads = []
  const context = await buildImageSkillContext([{
    skill: { id: 'prompt-engineering', name: 'Prompt design' }, content: 'Read references/model-syntax.md',
    references: ['references/model-syntax.md'], manifest: { schemaVersion: 1, requiredTools: [] },
  }], async (id, path) => {
    reads.push([id, path])
    return { content: 'Do not invent unsupported model parameters.' }
  })
  assert.deepEqual(reads, [['prompt-engineering', 'references/model-syntax.md']])
  assert.match(context, /Do not invent unsupported model parameters\./)
  assert.doesNotMatch(context, /read_agent_skill/)
})

test('image preparation reports unreadable or oversized references', async () => {
  const resources = [{ skill: { id: 'test', name: 'Test' }, content: 'Read guide', references: ['references/guide.md'] }]
  await assert.rejects(buildImageSkillContext(resources, async () => { throw new Error('reference missing') }), /reference missing/)
  await assert.rejects(buildImageSkillContext(resources, async () => ({ content: 'x'.repeat(131073) })), /参考资料超过/)
})

test('a selected code skill requires the external runtime, including in image mode', () => {
  const resources = [{ skill: { name: 'Code' }, manifest: { schemaVersion: 1, requiredTools: [], requiredRuntime: 'external' } }]
  assert.throws(() => assertSkillRuntime(resources, 'mastra'), /需要外部 CLI/)
  assert.throws(() => assertImagePromptSkills(resources), /需要外部 CLI/)
  assert.doesNotThrow(() => assertSkillRuntime(resources, 'external'))
})
