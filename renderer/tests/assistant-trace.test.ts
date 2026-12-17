import assert from 'node:assert/strict'
import { groupAssistantTrace } from '../src/lib/ai-assistant/chat/trace-groups'

const groups = groupAssistantTrace([
  { type: 'text', id: 'p1', text: '先检查。' },
  { type: 'tool', id: 't1', name: 'read', status: 'completed' },
  { type: 'tool', id: 't2', name: 'search', status: 'completed' },
  { type: 'text', id: 'p2', text: '还需核对。' },
  { type: 'reasoning', id: 'r1', text: '思考' },
  { type: 'tool', id: 't3', name: 'verify', status: 'completed' },
  { type: 'text', id: 'f', text: '完成。', phase: 'final' },
])
assert.deepEqual(groups.map(group => group.map(block => block.id)), [['p1'], ['t1', 't2'], ['p2'], ['r1'], ['t3'], ['f']])
console.log('PASS trace grouping: only adjacent tools collapse, narration and reasoning retain chronology')
