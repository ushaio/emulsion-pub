import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useZineComposeCommand } from '@/components/zine/useZineComposeCommand'
import type { ConversationRuntime } from '@/components/ai/useConversationRuntime'
import type { AiChatCapability } from '@/lib/ai-assistant/chat/capability'
import type { ComposerInputHandle } from '@/lib/ai-assistant/chat/composer-editable'
import {
  getDesignAssistantCommandSuggestions,
  getDesignAssistantCommandText,
  parseDesignAssistantCommand,
} from '@/lib/design-assistant/commands'
import { subscribeZineExternalChangeSets } from './task-registry'
import { useZineStore } from '@/store/zine'

export function useZineChatFeatures({ enabled, runtime, language, instruction, setInstruction, inputRef, disabled, modelId }: {
  enabled: boolean
  runtime: ConversationRuntime
  language: 'zh' | 'en'
  instruction: string
  setInstruction: (text: string) => void
  inputRef: RefObject<ComposerInputHandle | null>
  disabled: boolean
  modelId: string
}) {
  const project = useZineStore(state => state.project)
  const aiTaskId = useZineStore(state => state.aiTaskId)
  const editingSlotId = useZineStore(state => state.editingSlotId)
  const [slashDismissed, setSlashDismissed] = useState(false)
  const [slashIndex, setSlashIndex] = useState(0)
  const [preparing, setPreparing] = useState(false)
  const [pending, setPending] = useState<{ conversationId: string; projectId: string; brief: string } | null>(null)
  const preparingRef = useRef(false)
  const commandSequence = useRef(0)
  const locked = enabled && Boolean(aiTaskId || editingSlotId)
  const compose = useZineComposeCommand({
    project: enabled ? project : null,
    conversationId: runtime.activeConversationId,
    language,
    modelId,
    messages: runtime.messages,
    setMessages: action => {
      const id = runtime.activeConversationId
      if (id) runtime.updateMessages(id, previous => typeof action === 'function' ? action(previous) : action)
    },
    instruction,
    onInstructionChange: setInstruction,
    disabled: disabled || locked || !enabled,
    onConversationUsed: runtime.markConversationUsed,
  })

  useEffect(() => subscribeZineExternalChangeSets(({ conversationId, message }) => {
    runtime.updateMessages(conversationId, current => current.some(item => item.id === message.id) ? current : [...current, message])
  }), [runtime.updateMessages])

  useEffect(() => {
    if (!pending) return
    if (!enabled || project?.id !== pending.projectId) {
      setPending(null)
      setPreparing(false)
      preparingRef.current = false
      return
    }
    if (runtime.activeConversationId !== pending.conversationId || runtime.loadingConversation) return
    setPending(null)
    void compose.start(pending.brief).finally(() => {
      setPreparing(false)
      preparingRef.current = false
    })
  }, [pending, enabled, project?.id, runtime.activeConversationId, runtime.loadingConversation, compose])

  const parsed = enabled ? parseDesignAssistantCommand(instruction, 'zine') : { kind: 'text' as const }
  const suggestions = enabled && !slashDismissed ? getDesignAssistantCommandSuggestions(instruction, 'zine') : []

  const handlePrompt = async (prompt: string): Promise<boolean> => {
    if (!enabled) return false
    const command = parseDesignAssistantCommand(prompt, 'zine')
    if (command.kind === 'text' && !compose.active) return false
    if (disabled || locked || compose.busy || preparingRef.current) return true
    setSlashDismissed(true)
    if (command.kind === 'exit') {
      compose.end()
      setInstruction('')
    } else if (command.kind === 'unknown') {
      toast.error(language === 'zh' ? `未找到命令 ${command.token}，输入 / 查看设计命令。` : `Unknown command ${command.token}. Type / for design commands.`)
    } else if (command.kind === 'command') {
      if (!project) {
        toast.error(language === 'zh' ? '请先打开影集作品。' : 'Open a zine project first.')
        return true
      }
      preparingRef.current = true
      setPreparing(true)
      const sequence = ++commandSequence.current
      try {
        const id = await runtime.ensureConversationForSend(prompt.slice(0, 40))
        if (sequence !== commandSequence.current) return true
        if (!id) throw new Error(language === 'zh' ? '创建会话失败，请重试。' : 'Could not create the conversation. Retry.')
        setPending({ conversationId: id, projectId: project.id, brief: command.argument })
      } catch (error) {
        preparingRef.current = false
        setPreparing(false)
        toast.error(error instanceof Error ? error.message : String(error))
      }
    } else {
      await compose.send(prompt)
    }
    return true
  }

  const onChange = useCallback((text: string) => {
    setInstruction(text)
    setSlashDismissed(false)
    setSlashIndex(0)
  }, [setInstruction])
  const composer: Partial<AiChatCapability['composer']> = {
    onChange,
    commands: suggestions.map(command => ({ id: command.id, text: getDesignAssistantCommandText(command, language), description: command.description[language] })),
    commandsOpen: suggestions.length > 0 && !disabled && !locked && !compose.busy && !preparing,
    commandIndex: slashIndex,
    onCommandIndexChange: setSlashIndex,
    onCommandSelect: command => {
      const found = suggestions.find(item => item.id === command.id)
      if (!found) return
      setInstruction(`${getDesignAssistantCommandText(found, language)} `)
      setSlashDismissed(true)
      inputRef.current?.focus({ preventScroll: true })
    },
    onCommandDismiss: () => setSlashDismissed(true),
    onCommandEnterCommit: parsed.kind === 'command',
  }

  return {
    busy: compose.busy || preparing,
    locked,
    handlesInput: enabled && (parsed.kind !== 'text' || compose.active),
    handlePrompt,
    stop: () => {
      commandSequence.current += 1
      preparingRef.current = false
      setPreparing(false)
      setPending(null)
      compose.cancel()
    },
    renderMessage: compose.renderMessage,
    composer,
    notice: compose.active ? (
      <div className="flex items-center justify-between gap-2 px-3 pb-2 text-xs text-muted-foreground">
        <span>{language === 'zh' ? '快速成刊讨论中' : 'Discussing quick composition'}</span>
        <Button type="button" variant="ghost" size="xs" onClick={compose.end}>{language === 'zh' ? '退出讨论' : 'Leave discussion'}</Button>
      </div>
    ) : null,
    footer: <>
      {compose.renderProcess()}
      {compose.error && <p role="alert" className="ai-message__error mt-2">{compose.error}</p>}
    </>,
  }
}
