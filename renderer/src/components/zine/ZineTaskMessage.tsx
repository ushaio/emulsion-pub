import { useState } from 'react'
import { readEditorAiTaskMessageMetadata, type EditorAiCompletedTaskMetadata } from '@mo-gallery/ai-agent'
import { toast } from 'sonner'
import { updateLocalEditorAiTaskState } from '@/lib/api/editor-ai-local'
import type { EditorAiMessageDto } from '@/lib/api/types'
import { getZineTaskHost } from '@/lib/zine/ai/task-registry'
import { useZineStore } from '@/store/zine'
import { ZineAiChangeSetCard } from './ZineAiChangeSetCard'

export function ZineTaskMessage({ message, language }: { message: EditorAiMessageDto; language: 'zh' | 'en' }) {
  const task = readEditorAiTaskMessageMetadata(message.metadata)?.task
  if (task?.capability !== 'zine' || task.status !== 'completed') return null
  return <TaskCard task={task} messageId={message.id} language={language} />
}

function TaskCard({ task, messageId, language }: { task: EditorAiCompletedTaskMetadata; messageId: string; language: 'zh' | 'en' }) {
  useZineStore(state => state.project)
  const aiTaskId = useZineStore(state => state.aiTaskId)
  const editingSlotId = useZineStore(state => state.editingSlotId)
  const [saving, setSaving] = useState(false)
  const host = getZineTaskHost(task.taskId)
  const history = host?.getTaskHistoryState(task.taskId) ?? null
  const locked = saving || Boolean(aiTaskId || editingSlotId)
  const change = async (state: 'undone' | 'redone') => {
    if (!host || locked) return
    const changed = state === 'undone' ? host.undoTask(task.taskId) : host.redoTask(task.taskId)
    if (!changed) return
    setSaving(true)
    try {
      await updateLocalEditorAiTaskState(messageId, state)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }
  return <ZineAiChangeSetCard task={task} language={language}
    history={history && { ...history, canUndo: history.canUndo && !locked, canRedo: history.canRedo && !locked }}
    onUndo={() => void change('undone')} onRedo={() => void change('redone')} />
}
