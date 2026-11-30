import { GetAiConfig } from '@/lib/api/editor-ai-bridge'
import { resolveAgentRoleModel } from '@/lib/api/editor-ai-local'
import { normalizeAiConfig } from '@/pages/settings/ai/config'
import { aiScene, configuredAiScene, sceneModelProblem, type AiSceneId } from './scenes'

export async function loadAiScene(id: AiSceneId) {
  return configuredAiScene(normalizeAiConfig(await GetAiConfig()), id)
}

export async function resolveAiScene(id: AiSceneId) {
  const config = normalizeAiConfig(await GetAiConfig())
  const draft = configuredAiScene(config, id)
  const model = draft.model || await resolveAgentRoleModel(undefined, aiScene(id).role)
  const problem = sceneModelProblem(config, id, model)
  if (problem) throw new Error(`「${aiScene(id).label}」没有适用的默认模型，请在场景配置中选择：${problem}`)
  return { ...draft, model }
}
