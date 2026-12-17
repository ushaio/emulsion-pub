import assert from 'node:assert/strict'
import { consumeAgentStream } from '../src/lib/api/agent-stream'
import { reduceEditorAiTrace, type EditorAiTraceBlock } from '@mo-gallery/ai-agent'

async function consume(events: object[]) {
  let blocks: EditorAiTraceBlock[] = []
  const content = await consumeAgentStream(new Response(events.map(event => JSON.stringify(event)).join('\n')), {
    onChunk() {}, onContent() {}, onUsage() {},
    onEvent(event) { blocks = reduceEditorAiTrace(blocks, event) },
  })
  return { content, blocks }
}

const result = await consume([
  { kind: 'message_chunk', messageId: 'a', text: '先检查。' },
  { kind: 'tool_call', toolCallId: 'read', toolTitle: 'read_photo' },
  { kind: 'tool_call_update', toolCallId: 'read', toolTitle: 'read_photo', toolStatus: 'completed', toolOutput: { count: 3 } },
  { kind: 'message_chunk', messageId: 'b', text: '找到了三张，继续核对。' },
  { kind: 'message_chunk', messageId: 'c', text: '完成' },
  { kind: 'message_chunk', messageId: 'c', text: '。' },
  { kind: 'message_final', messageId: 'c', text: '已核对完成。' },
  { kind: 'stop', stopReason: 'completed' },
])
assert.equal(result.content, '已核对完成。')
assert.deepEqual(result.blocks.map(block => block.type === 'text' ? [block.text, block.phase] : block.type), [
  ['先检查。', undefined], 'tool', ['找到了三张，继续核对。', undefined], ['已核对完成。', 'final'],
])
const finalOnly = await consume([{ kind: 'message_final', text: '直接答复' }, { kind: 'stop', stopReason: 'completed' }])
assert.equal(finalOnly.blocks.length, 1)
assert.equal(finalOnly.blocks[0].type, 'text')
assert.equal(finalOnly.content, '直接答复')
await assert.rejects(consume([{ kind: 'message_chunk', messageId: 'a', text: '尚未完成' }, { kind: 'stop', stopReason: 'cancelled' }]), { name: 'AbortError' })
await assert.rejects(consume([{ kind: 'error', error: '模型不可达' }]), /模型不可达/)
console.log('PASS agent stream: distinct adjacent messages, final correction, final-only, cancellation and failure')
