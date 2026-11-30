import { buildZineComposeMessages, editorAiMessageMetadataSchema, type ZineComposeResult } from '@mo-gallery/ai-agent'

export interface ComposeMessage {
  type: 'design_assistant_command'
  command: 'quick-compose'
  version: 1
  projectId: string
  stage: 'materials' | 'result' | 'preview' | 'applied' | 'undone'
  assetIds: string[]
  brief: string
  result?: ZineComposeResult
  proposalId?: string
}

export const COMPOSE_MESSAGE_MAX_BYTES = 256 * 1024
const keys = new Set(['type', 'command', 'version', 'projectId', 'stage', 'assetIds', 'brief', 'result', 'proposalId'])

/** Inert history only. Reading metadata never grants permission to edit. */
export function readComposeMessage(value: unknown): ComposeMessage | null {
  try {
    const clone = editorAiMessageMetadataSchema.parse(value)
    const encoded = JSON.stringify(clone)
    if (!encoded || new TextEncoder().encode(encoded).length > COMPOSE_MESSAGE_MAX_BYTES) return null
    // Images and transport URLs must never be embedded in command metadata, even inside model prose.
    if (/(?:data\s*:|blob\s*:|https?:\/\/)/i.test(encoded)) return null
    if (!clone || typeof clone !== 'object' || Array.isArray(clone)) return null
    const item = clone as unknown as ComposeMessage
    if (Object.keys(item).some(key => !keys.has(key))
      || item.type !== 'design_assistant_command' || item.command !== 'quick-compose' || item.version !== 1
      || typeof item.projectId !== 'string' || !item.projectId.trim()
      || !['materials', 'result', 'preview', 'applied', 'undone'].includes(item.stage)
      || typeof item.brief !== 'string' || item.brief.length > 6000
      || !Array.isArray(item.assetIds) || item.assetIds.some(id => typeof id !== 'string' || !/^[^\s\u0000-\u001f\u007f]{1,128}$/u.test(id))
      || new Set(item.assetIds).size !== item.assetIds.length) return null
    if (item.stage === 'materials') {
      if (item.result !== undefined || item.proposalId !== undefined) return null
    } else {
      if (!item.result) return null
      // The shared history validator accepts the adapter's verified review-scope additions,
      // and checks complete/unique material references. No duplicate result schema or prompts.
      buildZineComposeMessages({
        assets: item.assetIds.map(id => ({ id, fileName: id, width: 1, height: 1 })),
        brief: item.brief, language: 'en', history: [{ feedback: '', result: item.result }],
      })
      if (item.stage !== 'result' && !item.proposalId) return null
      if (item.proposalId !== undefined && !item.result.proposals.some(proposal => proposal.id === item.proposalId)) return null
    }
    return item
  } catch { return null }
}

export function persistComposeMessage(message: ComposeMessage) {
  const validated = readComposeMessage(message)
  if (!validated) throw new Error('Invalid or oversized quick-compose message metadata')
  return editorAiMessageMetadataSchema.parse(validated)
}

/** A live capability is memory-only and permanently expires on the first mismatch. */
export function createComposeLease<T>(source: T, conversationId: string, fingerprint: string) {
  let valid = true
  return {
    revoke() { valid = false },
    check(project: T, conversation: string | null, assets: string) {
      valid = valid && source === project && conversationId === conversation && fingerprint === assets
      return valid
    },
  }
}
