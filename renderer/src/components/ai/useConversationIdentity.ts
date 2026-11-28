import { useMemo } from 'react'
import { useAuth } from '@/contexts/AuthContext'
import { useOfficialAuth } from '@/contexts/OfficialAuthContext'
import { normalizeAgentBackend, type AiAgentBackend } from '@/pages/settings/ai/config'

type MessageAgent = { backend: AiAgentBackend; external_kind?: string | null; name?: string | null }

export function useConversationIdentity(
  pinnedAgent: { backend?: string; external_kind?: string | null; name?: string | null } | undefined,
  agentKind: string | null | undefined,
) {
  const { user: officialUser } = useOfficialAuth()
  const { user: siteUser } = useAuth()
  const userName = (officialUser?.username || siteUser?.username || '').trim()
  const agent = useMemo<MessageAgent | undefined>(() => {
    if (pinnedAgent) {
      return { backend: normalizeAgentBackend(pinnedAgent.backend ?? ''), external_kind: pinnedAgent.external_kind ?? null, name: pinnedAgent.name }
    }
    if (!agentKind) return undefined
    if (agentKind === 'claude-code') return { backend: 'external', external_kind: agentKind, name: 'Claude Code' }
    if (agentKind === 'codex') return { backend: 'external', external_kind: agentKind, name: 'Codex' }
    if (agentKind === 'opencode') return { backend: 'external', external_kind: agentKind, name: 'opencode' }
    return { backend: 'mastra', external_kind: null, name: 'Mastra' }
  }, [pinnedAgent, agentKind])
  return { agent, userName }
}
