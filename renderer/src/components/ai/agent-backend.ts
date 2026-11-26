import type { ComponentType, CSSProperties } from 'react'
import { Bot, SquareTerminal } from 'lucide-react'
import { ClaudeIcon, MastraIcon, OpenCodeIcon } from '@/components/icons/AgentBackendIcons'
import { OpenAIIcon } from '@/components/icons/ProviderIcons'

/**
 * Agent 后端 / 外部 CLI 的图标：三处共用一份 —— 设置页的 Agent 列表 / 详情页头 /
 * 面板标题、输入区底栏那枚 Agent chip、Agent 浮层里的每一行。
 *
 * Mastra 与各家 CLI 一律用官方标志（图形见 `components/icons/AgentBackendIcons.tsx`）：
 * Mastra 的方标、Claude 的星芒、Codex 用 OpenAI 的结、opencode 的方框。认不出的
 * 后端才落回 lucide —— 旧数据（空 backend）用 `Bot`，外部 CLI 但没说清是哪家时用
 * `SquareTerminal`。
 */

export type AgentBackendGlyph = ComponentType<{
  size?: number | string
  strokeWidth?: number | string
  className?: string
  style?: CSSProperties
}>

export function agentBackendIcon(backend?: string, externalKind?: string): AgentBackendGlyph {
  if (backend === 'mastra') return MastraIcon
  if (backend === 'external') {
    if (externalKind === 'claude-code') return ClaudeIcon
    if (externalKind === 'codex') return OpenAIIcon
    if (externalKind === 'opencode') return OpenCodeIcon
    return SquareTerminal
  }
  return Bot
}
