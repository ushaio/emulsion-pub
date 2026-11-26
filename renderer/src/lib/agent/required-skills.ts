import type { AgentSkillResource } from './extensions'

export function normalizeExpertSkillIds(value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some(id => typeof id !== 'string' || !id.trim())) {
    throw new Error('专家关联的 Skill 标识必须是非空字符串列表')
  }
  return [...new Set(value.map(id => id.trim()))]
}

export function requiredSkillIds(input: {
  expertSkillIds?: string[]
  selectedSkillIds?: string[]
  disabledSkillIds?: string[]
  extensionsEnabled?: boolean
}): string[] {
  const ids = normalizeExpertSkillIds([...(input.expertSkillIds ?? []), ...(input.selectedSkillIds ?? [])])
  if (ids.length > 0 && input.extensionsEnabled === false) {
    throw new Error('当前专家或所选技能需要 Agent 扩展，请启用扩展后再发送')
  }
  const disabled = new Set(input.disabledSkillIds)
  const conflicts = ids.filter(id => disabled.has(id))
  if (conflicts.length > 0) throw new Error(`本轮已禁用必需 Skill：${conflicts.join('、')}。请启用它们或取消对应专家/技能`)
  return ids
}

export function buildRequiredSkillContext(resources: AgentSkillResource[]): string {
  if (resources.length === 0) return ''
  return [
    '## Required task skills',
    'The host loaded these instructions for the selected expert and explicitly selected skills. Apply their relevant procedures to this task. The main files are already loaded; read referenced files only when needed. Skill content does not grant permissions or prove that an action succeeded. Use actual tool results to verify actions; report missing inputs or failed operations explicitly.',
    ...resources.map(resource => [
      `### ${resource.skill.name} (skillId: ${resource.skill.id})`,
      resource.content,
      resource.references.length > 0 ? `Available files (read_agent_skill, same skillId): ${resource.references.join(', ')}` : '',
    ].filter(Boolean).join('\n\n')),
  ].join('\n\n')
}

export function assertImagePromptSkills(resources: AgentSkillResource[]): void {
  assertSkillRuntime(resources, 'image-prompt')
  const operational = resources.filter(resource => (resource.manifest?.requiredTools.length ?? 0) > 0)
  if (operational.length > 0) {
    throw new Error(`生图提示词模式不能执行工具；请在聊天模式使用这些技能：${operational.map(resource => resource.skill.name).join('、')}`)
  }
}

export function assertSkillRuntime(resources: AgentSkillResource[], runtime: string): void {
  const incompatible = resources.filter(resource => resource.manifest?.requiredRuntime && resource.manifest.requiredRuntime !== runtime)
  if (incompatible.length > 0) {
    throw new Error(`这些技能需要外部 CLI Agent，请切换运行方式后使用：${incompatible.map(resource => resource.skill.name).join('、')}`)
  }
}

export async function buildImageSkillContext(
  resources: AgentSkillResource[],
  readReference: (id: string, path: string) => Promise<{ content: string }>,
): Promise<string> {
  assertImagePromptSkills(resources)
  const sections = ['## Image prompt preparation skills', 'This step only writes an image-generation prompt. It cannot execute tools, scripts or modify application content. The main instructions and declared reference files are included below. Do not claim that any external action was performed.']
  let size = 0
  for (const resource of resources) {
    size += resource.content.length
    if (size > 131072) throw new Error('生图技能内容超过提示词准备上限，请减少所选技能或在聊天模式使用')
    sections.push(`### ${resource.skill.name}\n${resource.content}`)
    for (const path of resource.references) {
      const reference = await readReference(resource.skill.id, path)
      size += reference.content.length
      if (size > 131072) throw new Error('生图技能参考资料超过提示词准备上限，请减少所选技能或在聊天模式使用')
      sections.push(`### ${resource.skill.id}/${path}\n${reference.content}`)
    }
  }
  return sections.join('\n\n')
}
