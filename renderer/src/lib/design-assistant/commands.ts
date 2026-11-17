export interface DesignAssistantCommand {
  id: string
  aliases: readonly string[]
  contexts: readonly string[]
  label: { zh: string; en: string }
  description: { zh: string; en: string }
}

/** UI command discovery only; AI prompts and planning remain in the shared AI package. */
export const designAssistantCommands: readonly DesignAssistantCommand[] = [
  {
    id: 'quick-compose',
    aliases: ['/快速成刊', '/quick-compose', '/成刊'],
    contexts: ['zine'],
    label: { zh: '快速成刊', en: 'Quick compose' },
    description: {
      zh: '先审阅照片，在对话中讨论方向，确认后生成内页。',
      en: 'Review photos, explore directions in chat, then confirm photo pages.',
    },
  },
]

export type DesignAssistantCommandInput =
  | { kind: 'text' }
  | { kind: 'exit' }
  | { kind: 'unknown'; token: string }
  | { kind: 'command'; command: DesignAssistantCommand; argument: string }

export function parseDesignAssistantCommand(input: string, context: string): DesignAssistantCommandInput {
  const trimmed = input.trim()
  if (!trimmed.startsWith('/')) return { kind: 'text' }
  const [token] = trimmed.split(/\s/u)
  if (['/exit', '/退出'].includes(token.toLowerCase())) return { kind: 'exit' }
  const command = designAssistantCommands.find(item => item.contexts.includes(context)
    && item.aliases.some(alias => alias.toLowerCase() === token.toLowerCase()))
  return command
    ? { kind: 'command', command, argument: trimmed.slice(token.length).trim() }
    : { kind: 'unknown', token }
}

export function getDesignAssistantCommandSuggestions(input: string, context: string): DesignAssistantCommand[] {
  const query = input.trimStart().toLowerCase()
  if (!query.startsWith('/') || /\s/u.test(query)) return []
  return designAssistantCommands.filter(command => command.contexts.includes(context)
    && command.aliases.some(alias => alias.toLowerCase().startsWith(query)))
}

export function getDesignAssistantCommandText(command: DesignAssistantCommand, language: 'zh' | 'en'): string {
  return language === 'zh' ? command.aliases[0] : command.aliases[1] ?? command.aliases[0]
}
