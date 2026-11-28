import { ScrollArea } from '@/components/ui/scroll-area'
import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import { BookMarked, ChevronDown, ChevronUp, Copy, Files, Images, Plus, Trash2 } from 'lucide-react'

import { ResizeHandle, usePanelWidth } from '@/components/ui/ResizeHandle'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { t } from '@/lib/i18n'
import { zineEditorCopy } from '@/lib/zine/editor/copy'
import { getSpreadPageNumbers, getTotalPageCount, hasCoverSpread, isCoverSpread } from '@/lib/zine/pdf/print'
import { usePreferences } from '@/store/preferences'
import { useZineStore } from '@/store/zine'

import { PageThumb } from './PageThumb'
import { PhotoTray } from './PhotoTray'

const STRIP_MIN_WIDTH = 140
const STRIP_MAX_WIDTH = 320
const STRIP_DEFAULT_WIDTH = 176

interface RailActionProps {
  label: string
  onClick: () => void
  disabled?: boolean
  children: ReactNode
}

// 缩略图上的浮层小操作：Nova ghost + icon-xs，覆盖层色改用主题 token（foreground/background 反转）
function RailAction({ label, onClick, disabled, children }: RailActionProps) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation()
        onClick()
      }}
      className="size-5 rounded bg-foreground/65 text-background hover:bg-foreground/85 hover:text-background disabled:opacity-40"
    >
      {children}
    </Button>
  )
}

export type ZineRailView = 'pages' | 'assets'

export function PageStrip({ activeView, onViewChange: setActiveView }: { activeView: ZineRailView; onViewChange: (view: ZineRailView) => void }) {
  const { language } = usePreferences()
  const copy = zineEditorCopy(language)
  const storedWidth = usePreferences((state) => state.zineStripWidth)
  const setStripWidth = usePreferences((state) => state.setZineStripWidth)
  const project = useZineStore((state) => state.project)
  const activeSpreadId = useZineStore((state) => state.activeSpreadId)
  const setActiveSpread = useZineStore((state) => state.setActiveSpread)
  const addSpread = useZineStore((state) => state.addSpread)
  const addCoverSpread = useZineStore((state) => state.addCoverSpread)
  const moveSpread = useZineStore((state) => state.moveSpread)
  const removeSpread = useZineStore((state) => state.removeSpread)
  const duplicateSpread = useZineStore((state) => state.duplicateSpread)
  const aiTaskId = useZineStore((state) => state.aiTaskId)
  const activeItemRef = useRef<HTMLDivElement | null>(null)
  // 拖动中用本地宽度，松手才写入持久化 store，避免拖动时高频写 localStorage
  const resize = usePanelWidth({ stored: storedWidth, commit: setStripWidth, min: STRIP_MIN_WIDTH, max: STRIP_MAX_WIDTH })
  const stripWidth = resize.width
  const editingDisabled = Boolean(aiTaskId)

  useEffect(() => {
    activeItemRef.current?.scrollIntoView({ block: 'nearest' })
  }, [activeSpreadId, activeView])

  if (!project) return null

  const coverExists = hasCoverSpread(project)
  const contentCount = project.spreads.filter((spread) => !isCoverSpread(spread)).length
  const firstContentIndex = project.spreads.findIndex((spread) => !isCoverSpread(spread))

  return (
    <aside data-zine-editor-control className="relative flex shrink-0 flex-col border-r bg-card" style={{ width: `${stripWidth}px`, borderColor: 'var(--border)' }}>
      <div className="border-b p-2" style={{ borderColor: 'var(--border)' }}>
        <ToggleGroup
          type="single"
          size="sm"
          spacing={0}
          value={activeView}
          onValueChange={(value) => {
            if (value) setActiveView(value as ZineRailView)
          }}
          aria-label={copy.railViews}
          className="grid w-full grid-cols-2 rounded-md bg-muted p-0.5 text-[11px]"
        >
          {/* 图层已移到右侧属性面板底部：它与选中元素的属性是同一件事，放在那里才不用来回看。 */}
          {([
            { view: 'pages', label: t('admin.zine_pages', language), icon: Files },
            { view: 'assets', label: t('admin.zine_assets', language), icon: Images },
          ] as const).map(({ view, label, icon: Icon }) => (
            <ToggleGroupItem
              key={view}
              value={view}
              title={label}
              aria-label={label}
              className="h-7 min-w-0 justify-center gap-1 px-0 text-[11px] data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-sm"
            >
              <Icon size={13} className="shrink-0" aria-hidden="true" />
              {stripWidth >= STRIP_DEFAULT_WIDTH && <span className="truncate">{label}</span>}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>

      {activeView === 'pages' ? (
        <>
          <div className="flex items-baseline justify-between px-4 pb-1 pt-3">
            <span className="text-[11px] font-semibold uppercase tracking-widest" style={{ color: 'var(--muted-foreground)' }}>
              {t('admin.zine_pages', language)}
            </span>
            <span className="text-[11px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
              {t('admin.zine_page_total', language, { count: getTotalPageCount(project) })}
            </span>
          </div>

          <ScrollArea className="min-h-0 flex-1" contentClassName="space-y-2 p-3">
        {!coverExists && (
          <Button
            type="button"
            variant="outline"
            onClick={addCoverSpread}
            disabled={editingDisabled}
            className="h-auto w-full gap-1.5 border-dashed py-2 text-[11px] font-medium text-muted-foreground hover:border-primary hover:text-primary disabled:opacity-35"
          >
            <BookMarked size={13} className="size-3.5" />
            {t('admin.zine_add_cover', language)}
          </Button>
        )}

        {project.spreads.map((spread, index) => {
          const active = spread.id === activeSpreadId
          const isCover = isCoverSpread(spread)
          const pageNumbers = getSpreadPageNumbers(project, index)
          const label =
            pageNumbers === 'cover'
              ? `${t('admin.zine_back_cover', language)} · ${t('admin.zine_front_cover', language)}`
              : `P${pageNumbers.left} · P${pageNumbers.right}`
          const canDelete = isCover || contentCount > 1

          return (
            <div key={spread.id} ref={active ? activeItemRef : undefined} className="group relative">
              {/* 页面缩略图卡：需整块填满栅格并承载画布预览，保留原生 button，只做主题 token 化 */}
              <button
                type="button"
                title={label}
                aria-label={label}
                disabled={editingDisabled}
                onClick={() => setActiveSpread(spread.id)}
                aria-current={active ? 'true' : undefined}
                className="block w-full rounded-lg border p-1.5 text-left outline-none transition focus-visible:ring-2 focus-visible:ring-ring"
                style={{
                  borderColor: active ? 'var(--primary)' : 'transparent',
                  backgroundColor: active ? 'var(--accent)' : 'transparent',
                  boxShadow: active ? '0 0 0 1px var(--primary)' : undefined,
                }}
              >
                <PageThumb project={project} spread={spread} fluid />
                <span
                  className="mt-1.5 block text-center text-[11px] tabular-nums"
                  style={{ color: active ? 'var(--foreground)' : 'var(--muted-foreground)', fontWeight: active ? 600 : 400 }}
                >
                  {label}
                </span>
              </button>

              <div className={`absolute right-2.5 top-2.5 flex gap-0.5 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 ${active ? 'opacity-100' : 'opacity-0'}`}>
                {!isCover && (
                  <>
                    <RailAction label={t('admin.zine_move_up', language)} onClick={() => moveSpread(spread.id, -1)} disabled={editingDisabled || index <= firstContentIndex}>
                      <ChevronUp className="size-3" />
                    </RailAction>
                    <RailAction
                      label={t('admin.zine_move_down', language)}
                      onClick={() => moveSpread(spread.id, 1)}
                      disabled={editingDisabled || index === project.spreads.length - 1}
                    >
                      <ChevronDown className="size-3" />
                    </RailAction>
                    <RailAction label={copy.duplicateSpread} onClick={() => duplicateSpread(spread.id)} disabled={editingDisabled}>
                      <Copy className="size-3" />
                    </RailAction>
                  </>
                )}
                {canDelete && (
                  <RailAction label={t('admin.zine_delete_spread', language)} onClick={() => removeSpread(spread.id)} disabled={editingDisabled}>
                    <Trash2 className="size-3" />
                  </RailAction>
                )}
              </div>
            </div>
          )
        })}

        <Button
          type="button"
          variant="outline"
          onClick={() => addSpread()}
          disabled={editingDisabled}
          className="h-auto w-full flex-col gap-1 border-dashed py-3.5 text-[11px] font-medium text-muted-foreground hover:border-primary hover:text-primary disabled:opacity-35"
        >
          <Plus size={14} className="size-3.5" />
          {t('admin.zine_add_spread', language)}
        </Button>
          </ScrollArea>
        </>
      ) : (
        <PhotoTray />
      )}

      {/* 右缘拖拽手柄：拖动调宽 · 双击复位 · 方向键微调 */}
      <ResizeHandle
        edge="right"
        label={t('admin.zine_resize_pages', language)}
        min={STRIP_MIN_WIDTH}
        max={STRIP_MAX_WIDTH}
        defaultWidth={STRIP_DEFAULT_WIDTH}
        {...resize}
      />
    </aside>
  )
}
