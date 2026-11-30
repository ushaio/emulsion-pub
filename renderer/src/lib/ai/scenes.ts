import { AI_PROMPTS, resolveAiPromptText } from './prompts'
import type { AiConfig, AiProviderConfig } from '@/pages/settings/ai/config'

export const AI_SCENES = [
  { id: 'asset_tags', group: '资源库', label: '资源标签', summary: '识别画面，生成标签建议', role: 'vision', handoff: false, result: '输出 JSON 字符串数组，最多保留 8 个标签。' },
  { id: 'asset_description', group: '资源库', label: '资源描述', summary: '为图片写一段简短描述', role: 'vision', handoff: false, result: '输出纯文本，最终描述最多保留 50 个字。' },
  { id: 'editor_polish', group: '写作', label: '编辑器润色', summary: '润色选中文字，保留原意', role: 'text', handoff: false, result: '保留 Markdown 结构，结果经差异对照确认后替换。' },
  { id: 'essay_one_click', group: '写作', label: '一键成文', summary: '根据所选照片直接成文', role: 'vision', handoff: true, result: '携带所选照片进入 AI 对话，直接生成完整文章。' },
  { id: 'essay_interview', group: '写作', label: '采访成文', summary: '先聊照片，再逐步成文', role: 'vision', handoff: true, result: '携带所选照片进入 AI 对话，通过问答逐步完成文章。' },
] as const

export type AiScene = typeof AI_SCENES[number]
export type AiSceneId = AiScene['id']
export interface AiSceneDraft { model: string; prompt: string }
export type AiSceneDrafts = Record<AiSceneId, AiSceneDraft>

export function aiScene(id: AiSceneId): AiScene {
  return AI_SCENES.find(scene => scene.id === id)!
}

export function aiScenePrompt(id: AiSceneId) {
  return AI_PROMPTS.find(prompt => prompt.id === id)!
}

export function sceneDefaultLabel(scene: AiScene): string {
  return scene.handoff ? '跟随 AI 对话' : scene.role === 'vision' ? '自动选择视觉模型' : '使用默认文本模型'
}

export function splitSceneModel(id: string): [string, string] {
  const split = id.indexOf(':')
  return split < 0 ? [id, ''] : [id.slice(0, split), id.slice(split + 1)]
}

export function sceneProviderModels(provider: AiProviderConfig, scene: AiScene): string[] {
  return provider.models.filter(model => model.trim()
    && (scene.role !== 'vision' || provider.vision_models.includes(model))
    && (scene.role !== 'text' || !provider.image_models.includes(model))
    && (!scene.handoff || provider.tool_models.includes(model)))
}

export function sceneModelProblem(config: AiConfig, id: AiSceneId, model: string): string | null {
  if (!model) return null
  const [providerId, name] = splitSceneModel(model)
  const provider = config.providers[providerId]
  if (!provider) return `提供商「${providerId}」已不存在，请重新选择。`
  if (provider.disabled) return `提供商「${providerId}」已停用，请启用或重新选择。`
  if (!name) return '请选择这个场景使用的模型。'
  if (!provider.models.includes(name)) return `模型「${name}」已不存在，请重新选择。`
  const scene = aiScene(id)
  if (scene.role === 'vision' && !provider.vision_models.includes(name)) return '此场景需要支持视觉理解的模型。'
  if (scene.role === 'text' && provider.image_models.includes(name)) return '文字润色需要文本模型，请勿选择图片生成模型。'
  if (scene.handoff && !provider.tool_models.includes(name)) return '成文场景需要支持工具调用的模型，以读取照片信息。'
  return null
}

export function sceneDrafts(config: AiConfig): AiSceneDrafts {
  return Object.fromEntries(AI_SCENES.map(scene => [scene.id, {
    model: config.scene_models[scene.id] ?? '',
    prompt: resolveAiPromptText(config.prompts, scene.id),
  }])) as AiSceneDrafts
}

export function sameSceneDraft(a: AiSceneDraft, b: AiSceneDraft): boolean {
  return a.model === b.model && a.prompt.trim() === b.prompt.trim()
}

export function mergeSceneDrafts(latest: AiConfig, baseline: AiConfig, drafts: AiSceneDrafts): AiConfig {
  const previous = sceneDrafts(baseline)
  const current = sceneDrafts(latest)
  const next = { ...latest, scene_models: { ...latest.scene_models }, prompts: { ...latest.prompts } }
  for (const scene of AI_SCENES) {
    const draft = drafts[scene.id]
    if (sameSceneDraft(draft, previous[scene.id])) continue
    if (!sameSceneDraft(current[scene.id], previous[scene.id]) && !sameSceneDraft(current[scene.id], draft)) {
      throw new Error(`「${scene.label}」已在其他窗口修改，请重新载入后再编辑。`)
    }
    const problem = sceneModelProblem(latest, scene.id, draft.model)
    if (problem) throw new Error(`${scene.label}：${problem}`)
    if (!draft.prompt.trim()) throw new Error(`${scene.label}：提示词不能为空，可以恢复内置提示词。`)
    if (draft.model) next.scene_models[scene.id] = draft.model
    else delete next.scene_models[scene.id]
    if (draft.prompt.trim() === aiScenePrompt(scene.id).defaultText.trim()) delete next.prompts[scene.id]
    else next.prompts[scene.id] = draft.prompt.trim()
  }
  return next
}

export function configuredAiScene(config: AiConfig, id: AiSceneId): AiSceneDraft {
  const draft = sceneDrafts(config)[id]
  const problem = sceneModelProblem(config, id, draft.model)
  if (problem) throw new Error(`请在「设置 → AI → 场景配置 → ${aiScene(id).label}」调整模型：${problem}`)
  return draft
}
