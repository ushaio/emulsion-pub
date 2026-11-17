import { useState } from 'react'
import { Check, Folder, FolderInput, Heart, Minus, Plus, Star, Tag as TagIcon, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { BatchAssetOrganizationUpdate, LocalCollection, LocalTag } from '@/features/library/local/types'
import type { LocalLibraryCopy } from '@/features/library/local/copy'
import { LibraryDetailsSection as Section } from '@/components/ui/library/index'

interface Props {
  selectedCount: number
  tags: LocalTag[]
  collections: LocalCollection[]
  copy: LocalLibraryCopy
  busy: boolean
  canMove: boolean
  onClear: () => void
  onMove: () => void
  onUpdate: (update: Omit<BatchAssetOrganizationUpdate, 'assetIds'>) => void
  floating?: boolean
}

const COLOR_SWATCHES: Array<{ value: string; bg: string; label: string; nameKey?: 'red' | 'yellow' | 'green' | 'blue' | 'purple' }> = [
  { value: 'red', bg: '#EF4444', label: 'Red', nameKey: 'red' },
  { value: 'orange', bg: '#F97316', label: 'Orange' },
  { value: 'yellow', bg: '#EAB308', label: 'Yellow', nameKey: 'yellow' },
  { value: 'green', bg: '#22C55E', label: 'Green', nameKey: 'green' },
  { value: 'blue', bg: '#3B82F6', label: 'Blue', nameKey: 'blue' },
  { value: 'purple', bg: '#A855F7', label: 'Purple', nameKey: 'purple' },
]

function BatchRow({
  icon: Icon, label, addLabel, removeLabel, onAdd, onRemove, disabled, dotColor,
}: {
  icon: typeof TagIcon
  label: string
  addLabel: string
  removeLabel: string
  onAdd: () => void
  onRemove: () => void
  disabled?: boolean
  dotColor?: string
}) {
  return (
    <div
      className="group flex items-center gap-2 rounded-md px-2 py-1.5 text-[11px] transition-colors hover:bg-secondary"
    >
      <span className="flex w-3.5 shrink-0 items-center justify-center">
        {dotColor
          ? <span className="size-2 rounded-full" style={{ backgroundColor: dotColor }} />
          : <Icon size={11} style={{ color: 'var(--muted-foreground)' }} />}
      </span>
      <span className="min-w-0 flex-1 truncate" style={{ color: 'var(--foreground)' }}>{label}</span>
      <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
        <Button
          variant="ghost"
          size="icon-xs"
          disabled={disabled}
          title={addLabel}
          aria-label={`${addLabel}: ${label}`}
          onClick={onAdd}
          className="size-5 text-primary hover:bg-primary/10"
        >
          <Plus size={11} />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          disabled={disabled}
          title={removeLabel}
          aria-label={`${removeLabel}: ${label}`}
          onClick={onRemove}
          className="size-5 text-destructive hover:bg-destructive/10"
        >
          <Minus size={11} />
        </Button>
      </div>
    </div>
  )
}

export function LocalAssetBatchDetails({ selectedCount, tags, collections, copy, busy, canMove, onClear, onMove, onUpdate, floating = false }: Props) {
  const [classificationOpen, setClassificationOpen] = useState(true)
  const [organizationOpen, setOrganizationOpen] = useState(true)
  const [hoverRating, setHoverRating] = useState(0)

  return (
    <aside
      className={floating
        ? 'custom-scrollbar absolute bottom-14 right-3 z-40 flex max-h-[min(680px,calc(100%-7rem))] w-[320px] flex-col overflow-y-auto rounded-xl border bg-background shadow-xl'
        : 'custom-scrollbar hidden h-full w-[320px] shrink-0 flex-col overflow-y-auto border-l bg-background xl:flex'}
      style={{ borderColor: 'var(--border)', scrollbarGutter: 'stable' }}
      data-local-library-guide="batch-details"
    >
      {/* ── 头部：批量整理 + 已选数量 + 清除 ── */}
      <div className="flex items-center gap-2.5 px-4 py-4">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold" style={{ color: 'var(--foreground)' }}>{copy.batchEdit}</h2>
          <p className="mt-0.5 text-[11px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
            {selectedCount} {copy.selectedItems}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={onClear}
          title={copy.clearSelection}
          className="shrink-0 text-muted-foreground"
        >
          <X size={14} />
        </Button>
      </div>

      {/* ── 标记（应用到全部选中） ── */}
      <Section
        label={`${copy.rating} / ${copy.color} / ${copy.favorite}`}
        icon={Star}
        open={classificationOpen}
        onToggle={() => setClassificationOpen((v) => !v)}
      >
        <div className="space-y-3.5">
          {/* 评分：hover 预览，点击应用到所有选中 */}
          <div>
            <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em]" style={{ color: 'var(--muted-foreground)' }}>
              {copy.rating}
            </p>
            <div className="flex items-center gap-0.5" role="group" aria-label={copy.rating}>
              {[1, 2, 3, 4, 5].map((value) => {
                const isActive = value <= hoverRating
                return (
                  <Button
                    key={value}
                    variant="ghost"
                    size="icon-xs"
                    disabled={busy}
                    title={`${copy.rating}: ${value}`}
                    aria-label={`${copy.rating}: ${value}`}
                    onMouseEnter={() => setHoverRating(value)}
                    onMouseLeave={() => setHoverRating(0)}
                    onClick={() => onUpdate({ rating: value })}
                    className="size-5 rounded p-0 hover:scale-110 hover:bg-transparent"
                  >
                    <Star
                      size={15}
                      fill={isActive ? 'currentColor' : 'none'}
                      strokeWidth={isActive ? 2 : 1.6}
                      style={{ color: isActive ? '#F59E0B' : 'var(--muted-foreground)', transition: 'all 0.12s ease' }}
                    />
                  </Button>
                )
              })}
            </div>
          </div>

          {/* 颜色标记 */}
          <div>
            <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em]" style={{ color: 'var(--muted-foreground)' }}>
              {copy.color}
            </p>
            <div className="flex items-center gap-1.5" role="group" aria-label={copy.color}>
              {COLOR_SWATCHES.map((swatch) => {
                const name = swatch.nameKey ? copy[swatch.nameKey] : swatch.label
                return (
                  <Button
                    key={swatch.value}
                    variant="ghost"
                    size="icon-xs"
                    disabled={busy}
                    title={`${copy.color}: ${name}`}
                    aria-label={`${copy.color}: ${name}`}
                    onClick={() => onUpdate({ colorLabel: swatch.value })}
                    className="size-5 rounded-full p-0 hover:scale-110 hover:bg-transparent"
                    style={{
                      backgroundColor: swatch.bg,
                      boxShadow: '0 0 0 1px color-mix(in srgb, var(--foreground) 12%, transparent)',
                    }}
                  />
                )
              })}
              <Button
                variant="ghost"
                size="icon-xs"
                disabled={busy}
                title={copy.noColor}
                aria-label={copy.noColor}
                onClick={() => onUpdate({ colorLabel: '' })}
                className="size-5 rounded-full border p-0 text-muted-foreground hover:scale-110 hover:bg-transparent"
                style={{ borderColor: 'var(--border)' }}
              >
                <X size={9} />
              </Button>
            </div>
          </div>

          {/* 收藏 */}
          <div className="grid grid-cols-2 gap-2">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => onUpdate({ isFavorite: true })}
              className="gap-1.5 text-[11px] font-medium"
            >
              <Heart size={12} fill="currentColor" style={{ color: '#EF4444' }} />
              {copy.markFavorite}
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => onUpdate({ isFavorite: false })}
              className="gap-1.5 text-[11px] font-medium text-muted-foreground"
            >
              <Heart size={12} />
              {copy.unmarkFavorite}
            </Button>
          </div>
        </div>
      </Section>

      {/* ── 标签与集合（+ 添加 / − 移除） ── */}
      <Section
        label={`${copy.tags} / ${copy.collections}`}
        icon={TagIcon}
        open={organizationOpen}
        onToggle={() => setOrganizationOpen((v) => !v)}
      >
        <div className="space-y-3">
          {tags.length === 0 && collections.length === 0 && (
            <p className="text-[10px] italic" style={{ color: 'var(--muted-foreground)' }}>
              {copy.noTags} · {copy.noCollections}
            </p>
          )}
          {tags.length > 0 && (
            <div>
              <p className="mb-1 text-[10px] font-semibold uppercase tracking-[0.14em]" style={{ color: 'var(--muted-foreground)' }}>
                {copy.tags}
              </p>
              <div className="custom-scrollbar max-h-44 space-y-0.5 overflow-y-auto">
                {tags.map((tag) => (
                  <BatchRow
                    key={tag.id}
                    icon={TagIcon}
                    label={tag.name}
                    addLabel={copy.add}
                    removeLabel={copy.remove}
                    dotColor={tag.color || undefined}
                    disabled={busy}
                    onAdd={() => onUpdate({ addTagIds: [tag.id] })}
                    onRemove={() => onUpdate({ removeTagIds: [tag.id] })}
                  />
                ))}
              </div>
            </div>
          )}
          {collections.length > 0 && (
            <div>
              <p className="mb-1 text-[10px] font-semibold uppercase tracking-[0.14em]" style={{ color: 'var(--muted-foreground)' }}>
                {copy.collections}
              </p>
              <div className="custom-scrollbar max-h-44 space-y-0.5 overflow-y-auto">
                {collections.map((collection) => (
                  <BatchRow
                    key={collection.id}
                    icon={Folder}
                    label={collection.name}
                    addLabel={copy.add}
                    removeLabel={copy.remove}
                    disabled={busy}
                    onAdd={() => onUpdate({ addCollectionIds: [collection.id] })}
                    onRemove={() => onUpdate({ removeCollectionIds: [collection.id] })}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      </Section>

      {/* ── 操作区 ── */}
      <div className="mt-auto space-y-2 px-4 pb-4 pt-4">
        <Button
          onClick={onMove}
          disabled={busy || !canMove}
          className="w-full gap-2 text-xs font-semibold"
        >
          <FolderInput size={13} />
          {copy.moveAssetsToFolder}
        </Button>
        {busy && (
          <p className="flex items-center justify-center gap-1.5 text-[9px]" style={{ color: 'var(--muted-foreground)' }}>
            <Check size={9} className="animate-pulse" />
            {copy.autoSaving}
          </p>
        )}
      </div>
    </aside>
  )
}
