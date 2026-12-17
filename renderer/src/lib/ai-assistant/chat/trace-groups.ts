import type { EditorAiTraceBlock } from '@mo-gallery/ai-agent'

export function groupAssistantTrace(blocks: EditorAiTraceBlock[]): EditorAiTraceBlock[][] {
  const groups: EditorAiTraceBlock[][] = []
  for (const block of blocks) {
    const previous = groups.at(-1)
    if (block.type === 'tool' && previous?.[0].type === 'tool') previous.push(block)
    else groups.push([block])
  }
  return groups
}
