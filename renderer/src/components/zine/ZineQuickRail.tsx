import { ScrollArea } from '@/components/ui/scroll-area'
import { useEffect, useMemo, useState } from 'react'
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import { restrictToParentElement, restrictToVerticalAxis } from '@dnd-kit/modifiers'
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ArrowRight, BookMarked, Frame, GripVertical, Images, LayoutTemplate, Map, Maximize, Wand2 } from 'lucide-react'
import { toast } from 'sonner'

import { SimpleDeleteDialog } from '@/components/admin/SimpleDeleteDialog'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { getQuickBookStyle } from '@/lib/zine/project/mode'
import { ZINE_QUICK_BOOK_STYLES, isComposableAsset, previewQuickStyle } from '@/lib/zine/project/templates'
import { isCoverSpread } from '@/lib/zine/pdf/print'
import type { Spread, ZineQuickBookStyle } from '@/lib/zine/types'
import { usePreferences } from '@/store/preferences'
import { useZineStore } from '@/store/zine'

import { PageThumb } from './PageThumb'
import { PhotoTray } from './PhotoTray'

const STYLE_ICONS = { airy: Frame, journey: Map, bleed: Maximize } as const

type RailTab = 'photos' | 'layout'

interface SortablePageProps {
  spread: Spread
  index: number
  active: boolean
  label: string
  onSelect: () => void
  disabled: boolean
}

function SortablePage({ spread, index, active, label, onSelect, disabled }: SortablePageProps) {
  const language = usePreferences((state) => state.language)
  const project = useZineStore((state) => state.project)
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: spread.id, disabled })
  if (!project) return null

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={isDragging ? 'opacity-40' : undefined}
    >
      <div className={cn('group relative rounded-lg border p-1.5 transition', active ? 'border-primary bg-accent ring-1 ring-primary' : 'border-transparent')}>
        <Button variant="ghost"
          type="button"
          onClick={onSelect}
          aria-current={active ? 'true' : undefined}
          title={label}
          aria-label={label}
          className="block h-auto w-full whitespace-normal rounded p-0 text-left"
        >
          <PageThumb project={project} spread={spread} fluid />
          <span className={cn('mt-1.5 block text-center text-label-sm tabular-nums', active ? 'font-semibold text-foreground' : 'text-muted-foreground')}>
            {label}
          </span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          title={t('admin.zine_quick_drag_page', language)}
          aria-label={t('admin.zine_quick_drag_page', language)}
          className="absolute right-1 top-1 size-5 cursor-grab rounded bg-background/85 text-muted-foreground shadow-sm active:cursor-grabbing"
          disabled={disabled}
          {...attributes}
          {...listeners}
        >
          <GripVertical size={14} />
        </Button>
        <span className="sr-only">{index + 1}</span>
      </div>
    </div>
  )
}

function PinnedCover({ spread }: { spread: Spread }) {
  const language = usePreferences((state) => state.language)
  const project = useZineStore((state) => state.project)
  const activeSpreadId = useZineStore((state) => state.activeSpreadId)
  const setActiveSpread = useZineStore((state) => state.setActiveSpread)
  if (!project) return null
  const active = spread.id === activeSpreadId
  const label = t('admin.zine_quick_cover', language)

  return (
    <div className={cn('rounded-lg border p-1.5', active ? 'border-primary bg-accent ring-1 ring-primary' : 'border-transparent')}>
      <Button variant="ghost"
        type="button"
        onClick={() => setActiveSpread(spread.id)}
        aria-current={active ? 'true' : undefined}
        title={label}
        aria-label={label}
        className="block h-auto w-full whitespace-normal rounded p-0 text-left"
      >
        <PageThumb project={project} spread={spread} fluid />
      </Button>
      <span className="mt-1.5 flex items-center justify-center gap-1 text-label-sm font-medium text-muted-foreground">
        <BookMarked size={14} aria-hidden="true" />
        {label}
      </span>
    </div>
  )
}

/**
 * 快捷模式侧栏：照片（复用本地 / 图库导入）→ 风格 → 生成影集 → 页面顺序。
 * 页面排序按基线走 dnd-kit，状态只在 onDragEnd 提交一次。
 */
export function ZineQuickRail() {
  const language = usePreferences((state) => state.language)
  const project = useZineStore((state) => state.project)
  const activeSpreadId = useZineStore((state) => state.activeSpreadId)
  const aiTaskId = useZineStore((state) => state.aiTaskId)
  const editingSlotId = useZineStore((state) => state.editingSlotId)
  const setActiveSpread = useZineStore((state) => state.setActiveSpread)
  const applyQuickBook = useZineStore((state) => state.applyQuickBook)
  const setSpreadOrder = useZineStore((state) => state.setSpreadOrder)
  const [tab, setTab] = useState<RailTab>('photos')
  const [style, setStyle] = useState<ZineQuickBookStyle>(() => getQuickBookStyle(project))
  const [confirmProjectId, setConfirmProjectId] = useState<string | null>(null)
  const [dragId, setDragId] = useState<string | null>(null)

  useEffect(() => {
    setStyle(getQuickBookStyle(project))
  }, [project?.id, project?.quickStyle])

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  const previews = useMemo(() => project ? ZINE_QUICK_BOOK_STYLES.map(({ id }) => previewQuickStyle(project, id)) : [], [project?.assets, project?.pageSize, project?.pageOrientation, project?.customSizeMm, project?.bleedMm])

  if (!project) return null

  const covers = project.spreads.filter((spread) => isCoverSpread(spread))
  const contentSpreads = project.spreads.filter((spread) => !isCoverSpread(spread))
  const photoCount = project.assets.filter(isComposableAsset).length
  const hasContent = project.spreads.some((spread) => spread.slots.some((slot) => slot.kind === 'image' ? Boolean(slot.assetId) : Boolean(slot.content.trim())))
  const unavailableCount = project.assets.length - photoCount
  // 裁切 / 编辑槽位期间不重排，避免版式替换打断正在进行的画布手势。
  const disabled = Boolean(aiTaskId) || Boolean(editingSlotId)

  function handleDragStart(event: DragStartEvent) {
    setDragId(String(event.active.id))
  }

  function handleDragEnd(event: DragEndEvent) {
    setDragId(null)
    const { active, over } = event
    if (disabled || !over || active.id === over.id) return

    const oldIndex = contentSpreads.findIndex((spread) => spread.id === String(active.id))
    const newIndex = contentSpreads.findIndex((spread) => spread.id === String(over.id))
    if (oldIndex < 0 || newIndex < 0) return

    const nextContent = arrayMove(contentSpreads, oldIndex, newIndex)
    setSpreadOrder([...covers.map((spread) => spread.id), ...nextContent.map((spread) => spread.id)])
  }

  function handleCompose() {
    setConfirmProjectId(null)
    if (useZineStore.getState().project?.id !== project?.id) return
    try {
      if (!applyQuickBook(style)) {
        toast.error(t('admin.zine_quick_compose_failed', language))
        return
      }
      setTab('layout')
      toast.success(t('admin.zine_quick_compose_success', language, { count: useZineStore.getState().project?.spreads.length ?? 0 }))
    } catch {
      toast.error(t('admin.zine_quick_compose_failed', language))
    }
  }

  const announcements = {
    onDragStart: () => t('admin.zine_quick_dnd_start', language),
    onDragOver: () => t('admin.zine_quick_dnd_over', language),
    onDragEnd: () => t('admin.zine_quick_dnd_end', language),
    onDragCancel: () => t('admin.zine_quick_dnd_cancel', language),
  }
  const dragSpread = dragId ? project.spreads.find((spread) => spread.id === dragId) : undefined

  return (
    <aside data-zine-editor-control className="relative flex w-56 shrink-0 lg:w-72 flex-col border-r border-border bg-card">
      <div className="border-b border-border p-2">
        <ToggleGroup
          type="single"
          size="sm"
          spacing={0}
          value={tab}
          onValueChange={(value) => {
            if (value) setTab(value as RailTab)
          }}
          aria-label={t('admin.zine_quick_steps', language)}
          className="grid w-full grid-cols-2 rounded-md bg-muted p-0.5 text-label-sm"
        >
          <ToggleGroupItem
            value="photos"
            title={t('admin.zine_quick_rail_photos', language)}
            className="h-7 min-w-0 justify-center gap-1 px-0 text-label-sm data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-sm"
          >
            <Images size={14} className="shrink-0" aria-hidden="true" />
            <span className="truncate">{t('admin.zine_quick_rail_photos', language)}</span>
          </ToggleGroupItem>
          <ToggleGroupItem
            value="layout"
            title={t('admin.zine_quick_rail_layout', language)}
            className="h-7 min-w-0 justify-center gap-1 px-0 text-label-sm data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-sm"
          >
            <LayoutTemplate size={14} className="shrink-0" aria-hidden="true" />
            <span className="truncate">{t('admin.zine_quick_rail_layout', language)}</span>
          </ToggleGroupItem>
        </ToggleGroup>
      </div>

      {tab === 'photos' ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <p className="shrink-0 px-3 pt-3 text-label-sm leading-4 text-muted-foreground">{t('admin.zine_quick_photos_hint', language)}</p>
          <PhotoTray />
          <div className="border-t border-border p-3">
            <Button className="w-full gap-2" disabled={photoCount === 0} onClick={() => setTab('layout')}>
              {t('admin.zine_quick_next', language)} <ArrowRight />
            </Button>
          </div>
        </div>
      ) : (
        <ScrollArea className="min-h-0 flex-1" contentClassName="p-3">
          <section aria-label={t('admin.zine_quick_style', language)}>
            <p className="mb-2 text-label-sm font-semibold uppercase tracking-widest text-muted-foreground">{t('admin.zine_quick_style', language)}</p>
            <ToggleGroup
              type="single"
              value={style}
              disabled={disabled}
              onValueChange={(value) => {
                if (value) setStyle(value as ZineQuickBookStyle)
              }}
              className="grid w-full gap-2"
            >
              {ZINE_QUICK_BOOK_STYLES.map(({ id, labelKey, descriptionKey }, index) => {
                const Icon = STYLE_ICONS[id]
                return (
                  <ToggleGroupItem
                    key={id}
                    value={id}
                    className="h-auto w-full flex-col items-start gap-1 rounded-lg border border-border px-3 py-2.5 text-left font-normal hover:border-primary hover:bg-transparent data-[state=on]:border-primary data-[state=on]:bg-accent data-[state=on]:ring-1 data-[state=on]:ring-primary"
                  >
                    <div aria-hidden="true" className="mb-1 w-full overflow-hidden rounded-sm">
                      <PageThumb project={project} spread={previews[index]} fluid />
                    </div>
                    <span className="flex items-center gap-1.5 text-xs font-medium">
                      <Icon size={14} className="shrink-0" aria-hidden="true" />
                      {t(labelKey, language)}
                    </span>
                    <span className="text-label-sm leading-4 text-muted-foreground">{t(descriptionKey, language)}</span>
                  </ToggleGroupItem>
                )
              })}
            </ToggleGroup>
          </section>

          <p className="mt-3 text-label-sm leading-4 text-muted-foreground">{t('admin.zine_quick_compose_hint', language)}</p>
          <Button
            type="button"
            size="sm"
            className="mt-2 w-full gap-1.5 text-xs"
            disabled={disabled || photoCount === 0}
            onClick={() => {
              if (unavailableCount) { toast.error(t('admin.zine_quick_unavailable', language, { count: unavailableCount })); return }
              if (hasContent) setConfirmProjectId(project.id)
              else handleCompose()
            }}
          >
            <Wand2 size={14} />
            {hasContent ? t('admin.zine_quick_recompose', language) : t('admin.zine_quick_compose', language)}
          </Button>
          {photoCount === 0 ? <p className="mt-1.5 text-label-sm text-muted-foreground">{t('admin.zine_quick_compose_need_photos', language)}</p> : null}

          <section aria-label={t('admin.zine_quick_pages', language)} className="mt-5">
            <p className="mb-1 text-label-sm font-semibold uppercase tracking-widest text-muted-foreground">{t('admin.zine_quick_pages', language)}</p>
            <p className="mb-2 text-label-sm leading-4 text-muted-foreground">{t('admin.zine_quick_pages_hint', language)}</p>
            <div className="space-y-2">
              {covers.map((cover) => <PinnedCover key={cover.id} spread={cover} />)}
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                modifiers={[restrictToVerticalAxis, restrictToParentElement]}
                accessibility={{ announcements, screenReaderInstructions: { draggable: t('admin.zine_quick_dnd_instructions', language) } }}
                onDragStart={handleDragStart}
                onDragEnd={handleDragEnd}
                onDragCancel={() => setDragId(null)}
              >
                <SortableContext items={contentSpreads.map((spread) => spread.id)} strategy={verticalListSortingStrategy}>
                  {contentSpreads.map((spread, index) => (
                    <SortablePage
                      key={spread.id}
                      spread={spread}
                      index={index}
                      disabled={disabled}
                      active={spread.id === activeSpreadId}
                      label={`${t('admin.zine_spread_label', language)} ${index + 1}`}
                      onSelect={() => setActiveSpread(spread.id)}
                    />
                  ))}
                </SortableContext>
                <DragOverlay>
                  {dragSpread ? (
                    <div className="w-40 rounded-lg border border-primary bg-card p-1.5 shadow-lg">
                      <PageThumb project={project} spread={dragSpread} fluid />
                    </div>
                  ) : null}
                </DragOverlay>
              </DndContext>
            </div>
          </section>
        </ScrollArea>
      )}

      <SimpleDeleteDialog
        isOpen={confirmProjectId === project.id}
        title={hasContent ? t('admin.zine_quick_compose_confirm_title', language) : t('admin.zine_quick_compose', language)}
        message={hasContent
          ? t('admin.zine_quick_compose_confirm', language)
          : t('admin.zine_quick_compose_confirm_first', language)}
        confirmLabel={hasContent ? t('admin.zine_quick_recompose', language) : t('admin.zine_quick_compose', language)}
        cancelLabel={t('common.cancel', language)}
        confirmVariant="primary"
        confirmIcon="refresh"
        onConfirm={handleCompose}
        onCancel={() => setConfirmProjectId(null)}
        t={(key) => t(key, language)}
      />
    </aside>
  )
}
