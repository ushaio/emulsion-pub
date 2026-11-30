import type { EditorAiCompletedTaskMetadata } from '@mo-gallery/ai-agent'

import { t } from '@/lib/i18n'
import { Button } from '@/components/ui/button'
import type { ZineAiTaskHistoryState } from '@/lib/zine/ai/direct-edit-host'
import './zine-assistant.css'

interface ZineAiChangeSetCardProps {
  task: EditorAiCompletedTaskMetadata
  history: ZineAiTaskHistoryState | null
  language: Parameters<typeof t>[1]
  onUndo: () => void
  onRedo: () => void
}

function formatValue(value: unknown) {
  if (typeof value === 'string') return value
  if (value === undefined) return ''
  const serialized = JSON.stringify(value)
  if (!serialized) return String(value)
  return serialized.length > 500 ? `${serialized.slice(0, 500)}...` : serialized
}

export function ZineAiChangeSetCard({
  task,
  history,
  language,
  onUndo,
  onRedo,
}: ZineAiChangeSetCardProps) {
  const { changeSet } = task
  const state = history?.state ?? changeSet.state

  return (
    <details className="zine-assistant-changes" data-ai-task-id={task.taskId}>
      <summary>
        <span>{t('admin.zine_ai_changes', language)} · {changeSet.entries.length}</span>
        <span>{t(`admin.zine_ai_${state}`, language)}</span>
      </summary>

      <div>
        {changeSet.entries.map((entry, index) => (
          <div key={`${entry.operation}-${entry.targetId}-${index}`} className="zine-assistant-change">
            <div className="zine-assistant-change__label">{entry.targetLabel}</div>
            <div className="zine-assistant-change__value is-before">{formatValue(entry.before)}</div>
            <div className="zine-assistant-change__value is-after">{formatValue(entry.after)}</div>
          </div>
        ))}
      </div>

      {changeSet.warnings.length > 0 ? (
        <div className="zine-assistant-change">
          {changeSet.warnings.map((warning, index) => (
            <div key={`${warning.code}-${index}`} className="zine-assistant-change__value is-before">{warning.message}</div>
          ))}
        </div>
      ) : null}

      <div className="zine-assistant-change flex gap-2 pb-0">
        <Button type="button" variant="outline" size="xs" disabled={!history?.canUndo} onClick={onUndo} className="min-w-0 flex-1">
          {t('admin.zine_ai_undo', language)}
        </Button>
        <Button type="button" variant="outline" size="xs" disabled={!history?.canRedo} onClick={onRedo} className="min-w-0 flex-1">
          {t('admin.zine_ai_redo', language)}
        </Button>
      </div>
    </details>
  )
}
