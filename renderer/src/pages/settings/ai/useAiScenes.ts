import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { GetAiConfig, UpdateAiConfig } from '@/../bindings/mo-gallery-desktop/app'
import { AIConfig } from '@/../bindings/mo-gallery-desktop/config/models'
import { broadcastDataRevision } from '@/lib/cache/data-revision'
import { useAiConfigStore } from '@/store/ai-config'
import { AI_SCENES, mergeSceneDrafts, sameSceneDraft, sceneDrafts, type AiSceneDraft, type AiSceneDrafts, type AiSceneId } from '@/lib/ai/scenes'
import { normalizeAiConfig, type AiConfig } from './config'
import { getErrorMessage } from '../shared'

export function useAiScenes() {
  const [baseline, setBaseline] = useState<AiConfig | null>(null)
  const [drafts, setDrafts] = useState<AiSceneDrafts | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [loadVersion, setLoadVersion] = useState(0)

  useEffect(() => {
    let active = true
    setLoading(true)
    setFailed(false)
    void GetAiConfig().then(raw => {
      if (!active) return
      const config = normalizeAiConfig(raw)
      setBaseline(config)
      setDrafts(sceneDrafts(config))
    }).catch(error => {
      if (!active) return
      setFailed(true)
      toast.error(`无法读取场景配置：${getErrorMessage(error)}`)
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [loadVersion])

  const saved = baseline ? sceneDrafts(baseline) : null
  const dirtyIds = saved && drafts
    ? AI_SCENES.filter(scene => !sameSceneDraft(saved[scene.id], drafts[scene.id])).map(scene => scene.id)
    : []
  const update = useCallback((id: AiSceneId, patch: Partial<AiSceneDraft>) => {
    setDrafts(previous => previous ? { ...previous, [id]: { ...previous[id], ...patch } } : previous)
  }, [])

  const save = async () => {
    if (!baseline || !drafts || saving || dirtyIds.length === 0) return
    setSaving(true)
    try {
      const latest = normalizeAiConfig(await GetAiConfig())
      const payload = mergeSceneDrafts(latest, baseline, drafts)
      await UpdateAiConfig(AIConfig.createFrom(payload))
      const persisted = normalizeAiConfig(await GetAiConfig())
      const readback = sceneDrafts(persisted)
      if (dirtyIds.some(id => !sameSceneDraft(readback[id], drafts[id]))) {
        throw new Error('保存后的配置与修改不一致，请确认后端已更新后重试。')
      }
      setBaseline(persisted)
      setDrafts(readback)
      broadcastDataRevision('ai-config')
      useAiConfigStore.getState().applySaved(persisted)
      toast.success(`已保存 ${dirtyIds.length} 个场景`)
    } catch (error) {
      toast.error(`保存失败：${getErrorMessage(error)}`)
    } finally {
      setSaving(false)
    }
  }

  return { baseline, drafts, saved, dirtyIds, loading, failed, saving, update, save, reload: () => setLoadVersion(value => value + 1) }
}
