import { useCallback } from 'react'
import { useLanguage } from '@/contexts/LanguageContext'
import { useAssistantDock } from '@/lib/ai-assistant/chat/dock'

export function AssistantDock({ enabled = true }: { enabled?: boolean }) {
  const { t } = useLanguage()
  const occupied = useAssistantDock(state => state.occupied)
  const setTarget = useAssistantDock(state => state.setTarget)
  const ref = useCallback((node: HTMLElement | null) => setTarget(enabled ? node : null), [enabled, setTarget])

  return <aside ref={ref} data-ai-dock aria-label={t('admin.ai_ball_title')}
    className="relative h-full min-h-0 min-w-0 shrink-0 border-l border-border bg-background"
    style={{ display: enabled && occupied ? 'block' : 'none', width: 'clamp(320px, 32vw, 440px)', maxWidth: '50%' }} />
}
