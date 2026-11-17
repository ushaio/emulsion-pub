import { PenLine, Wand2 } from 'lucide-react'

import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { t } from '@/lib/i18n'
import { getProjectMode } from '@/lib/zine/project/mode'
import type { ZineEditorMode } from '@/lib/zine/types'
import { usePreferences } from '@/store/preferences'
import { useZineStore } from '@/store/zine'

/**
 * 快捷 / 专业模式切换。切换只写项目的 mode 字段、换掉编辑界面，
 * 不触碰 spreads —— 需要重排时必须显式点「生成影集」并经确认。
 */
export function ZineModeSwitch() {
  const language = usePreferences((state) => state.language)
  const project = useZineStore((state) => state.project)
  const aiTaskId = useZineStore((state) => state.aiTaskId)
  const editingSlotId = useZineStore((state) => state.editingSlotId)
  const setProjectMode = useZineStore((state) => state.setProjectMode)

  if (!project) return null
  const mode = getProjectMode(project)

  const options: Array<{ value: ZineEditorMode; label: string; title: string; icon: typeof Wand2 }> = [
    { value: 'quick', label: t('admin.zine_mode_quick', language), title: t('admin.zine_mode_quick_title', language), icon: Wand2 },
    { value: 'pro', label: t('admin.zine_mode_pro', language), title: t('admin.zine_mode_pro_title', language), icon: PenLine },
  ]

  return (
    <ToggleGroup
      type="single"
      size="sm"
      spacing={0}
      value={mode}
      disabled={Boolean(aiTaskId) || Boolean(editingSlotId)}
      onValueChange={(value) => {
        if (value === 'quick' || value === 'pro') setProjectMode(value)
      }}
      aria-label={t('admin.zine_mode', language)}
      className="h-7 shrink-0 rounded-md bg-muted p-0.5"
    >
      {options.map(({ value, label, title, icon: Icon }) => (
        <ToggleGroupItem
          key={value}
          value={value}
          title={title}
          aria-label={title}
          className="h-6 min-w-0 gap-1 px-2 text-label-sm data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-sm"
        >
          <Icon size={14} aria-hidden="true" />
          <span className="inline">{label}</span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
