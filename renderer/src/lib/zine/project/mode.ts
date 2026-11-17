import type { ZineEditorMode, ZineProject, ZineQuickBookStyle } from '@/lib/zine/types'

/**
 * 旧作品没有 `mode` 字段：一律按专业模式打开，避免历史版式被快捷界面覆盖。
 * 只有新建项目才会显式写入 `quick`（模板创建会写入 `pro`）。
 */
export function getProjectMode(project: Pick<ZineProject, 'mode'> | null | undefined): ZineEditorMode {
  return project?.mode === 'quick' ? 'quick' : 'pro'
}

export function getQuickBookStyle(project: Pick<ZineProject, 'quickStyle'> | null | undefined): ZineQuickBookStyle {
  const style = project?.quickStyle
  return style === 'journey' || style === 'bleed' ? style : 'airy'
}
