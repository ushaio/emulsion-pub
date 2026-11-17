import { useState } from 'react'
import { BookOpen, Eye, Grid2X2, LayoutTemplate, Maximize } from 'lucide-react'
import { toast } from 'sonner'

import { SimpleDeleteDialog } from '@/components/admin/SimpleDeleteDialog'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { t } from '@/lib/i18n'
import { isCoverSpread } from '@/lib/zine/pdf/print'
import {
  QUICK_BOOK_TEMPLATE_PREFIX,
  QUICK_LAYOUT_TEMPLATE_PREFIX,
  getQuickSpreadLayout,
  getSpreadPhotoAssets,
  ZINE_QUICK_SPREAD_LAYOUTS,
} from '@/lib/zine/project/templates'
import type { ZineQuickSpreadLayout } from '@/lib/zine/types'
import { usePreferences } from '@/store/preferences'
import { useZineStore } from '@/store/zine'

const LAYOUT_ICONS: Record<ZineQuickSpreadLayout, typeof BookOpen> = {
  pair: BookOpen,
  hero: LayoutTemplate,
  full: Maximize,
  grid: Grid2X2,
}

interface ZineQuickCanvasBarProps {
  pageLabel: string
  preview: boolean
  onTogglePreview: () => void
}

/**
 * 快捷模式的画布顶栏：当前页版式 + 预览。版式切换只作用于当前跨页，
 * 属于「重排」，因此统一走 AlertDialog 确认，并由 store 记录撤销点。
 */
export function ZineQuickCanvasBar({ pageLabel, preview, onTogglePreview }: ZineQuickCanvasBarProps) {
  const language = usePreferences((state) => state.language)
  const project = useZineStore((state) => state.project)
  const activeSpreadId = useZineStore((state) => state.activeSpreadId)
  const aiTaskId = useZineStore((state) => state.aiTaskId)
  const editingSlotId = useZineStore((state) => state.editingSlotId)
  const applyQuickSpreadLayout = useZineStore((state) => state.applyQuickSpreadLayout)
  const [pending, setPending] = useState<{ layout: ZineQuickSpreadLayout; spreadId: string; projectId: string } | null>(null)

  const spread = project?.spreads.find((item) => item.id === activeSpreadId)
  const isCover = spread ? isCoverSpread(spread) : false
  const currentLayout = spread ? getQuickSpreadLayout(spread) : 'pair'
  // 只有快捷模板页知道自己当前对应哪种版式；专业页面不假选中，点任意版式都能触发替换。
  const isQuickTemplate = Boolean(spread && (spread.templateId.startsWith(QUICK_BOOK_TEMPLATE_PREFIX) || spread.templateId.startsWith(QUICK_LAYOUT_TEMPLATE_PREFIX)))
  const photoCount = spread && project ? getSpreadPhotoAssets(spread, project.assets).length : 0

  function applyLayout() {
    if (!pending || !project || project.id !== pending.projectId) { setPending(null); return }
    const applied = applyQuickSpreadLayout(pending.spreadId, pending.layout)
    setPending(null)
    if (applied) toast.success(t('admin.zine_quick_layout_success', language))
    else toast.error(t('admin.zine_quick_compose_failed', language))
  }

  return (
    <div
      className="flex h-10 shrink-0 items-center gap-2 border-b border-border bg-card px-3"
      role="toolbar"
      aria-label={t('admin.zine_quick_layout', language)}
    >
      <span className="shrink-0 text-label-sm tabular-nums text-muted-foreground">{pageLabel}</span>

      {!isCover && spread ? (
        <>
          <span className="h-4 w-px shrink-0 bg-border" aria-hidden="true" />
          <span className="hidden shrink-0 text-label-sm text-muted-foreground sm:inline">{t('admin.zine_quick_layout', language)}</span>
          <ToggleGroup
            type="single"
            size="sm"
            spacing={0}
            value={isQuickTemplate ? currentLayout : ''}
            disabled={Boolean(aiTaskId) || Boolean(editingSlotId) || photoCount === 0 || spread.slots.some((slot) => slot.locked)}
            onValueChange={(value) => {
              if (!value) return
              // 快捷模板页点已选中的版式不重复重排；专业页面没有选中态，任意版式都可触发。
              if (isQuickTemplate && value === currentLayout) return
              if (project) setPending({ layout: value as ZineQuickSpreadLayout, spreadId: spread.id, projectId: project.id })
            }}
            aria-label={t('admin.zine_quick_layout', language)}
            className="rounded-md bg-muted p-0.5"
          >
            {ZINE_QUICK_SPREAD_LAYOUTS.map((layout) => {
              const Icon = LAYOUT_ICONS[layout.id]
              const label = t(layout.labelKey, language)
              return (
                <ToggleGroupItem
                  key={layout.id}
                  value={layout.id}
                  title={photoCount > layout.capacity ? t('admin.zine_quick_layout_capacity', language, { count: layout.capacity }) : label}
                  disabled={photoCount > layout.capacity}
                  aria-label={label}
                  className="h-6 min-w-0 gap-1 px-1.5 text-label-sm data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-sm md:px-2"
                >
                  <Icon size={14} className="shrink-0" aria-hidden="true" />
                  <span className="hidden md:inline">{label}</span>
                </ToggleGroupItem>
              )
            })}
          </ToggleGroup>
        </>
      ) : null}

      <div className="flex-1" />

      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={preview ? 'h-7 gap-1.5 bg-accent px-2 text-xs text-foreground' : 'h-7 gap-1.5 px-2 text-xs text-muted-foreground'}
        title={t('admin.zine_preview', language)}
        aria-pressed={preview}
        onClick={onTogglePreview}
      >
        <Eye size={14} />
        {t('admin.zine_preview', language)}
      </Button>

      <SimpleDeleteDialog
        isOpen={pending !== null}
        title={t('admin.zine_quick_layout_confirm_title', language)}
        message={t('admin.zine_quick_layout_confirm', language)}
        confirmLabel={t('admin.zine_quick_layout', language)}
        cancelLabel={t('common.cancel', language)}
        confirmVariant="primary"
        confirmIcon="refresh"
        onConfirm={applyLayout}
        onCancel={() => setPending(null)}
        t={(key) => t(key, language)}
      />
    </div>
  )
}
