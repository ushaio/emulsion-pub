import { ScrollArea } from '@/components/ui/scroll-area'
import { useRef, useState } from 'react'
import {
  AlignCenter, AlignHorizontalJustifyCenter, AlignHorizontalJustifyEnd, AlignHorizontalJustifyStart,
  AlignLeft, AlignRight,
  AlignVerticalJustifyCenter, AlignVerticalJustifyEnd, AlignVerticalJustifyStart,
  ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpToLine, Copy, Image as ImageIcon,
  LockKeyhole, MousePointer2, RotateCcw, Type, UnlockKeyhole,
} from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SelectDropdown } from '@/components/ui/SelectDropdown'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { zineEditorCopy } from '@/lib/zine/editor/copy'
import { createDefaultImageTransform } from '@/lib/zine/editor/crop-session'
import {
  FONT_FAMILIES, MAX_FONT_SIZE, MAX_LINE_HEIGHT, MIN_FONT_SIZE, MIN_LINE_HEIGHT, TEXT_COLORS,
} from '@/lib/zine/editor/palette'
import { useZineSystemFonts } from '@/lib/zine/editor/use-system-fonts'
import { geometryEqual, getSlotPageSide, toSlotGeometry } from '@/lib/zine/layout/geometry'
import { normalizeGestureGeometry } from '@/lib/zine/editor/gesture-session'
import { getProjectSpreadSize } from '@/lib/zine/layout/page-sizes'
import { preserveImageTransformOnFrameResize } from '@/lib/zine/render/slot-render'
import { usePreferences } from '@/store/preferences'
import { useZineStore } from '@/store/zine'

import type { LucideIcon } from 'lucide-react'
import type { SlotGeometry } from '@/lib/zine/layout/geometry'
import type { ImageSlot, TextSlot, ZineTextVerticalAlign } from '@/lib/zine/types'

interface GeometryFieldProps {
  label: string
  shortLabel: string
  value: number
  unit: string
  min?: number
  step?: number
  disabled: boolean
  invalidLabel: string
  onCommit: (value: number) => void
}

function formatGeometryValue(value: number) {
  return String(Number(value.toFixed(3)))
}

function GeometryField({ label, shortLabel, value, unit, min, step = 0.1, disabled, invalidLabel, onCommit }: GeometryFieldProps) {
  const [draft, setDraft] = useState<string | null>(null)
  const [invalid, setInvalid] = useState(false)
  const skipBlurRef = useRef(false)

  return (
    <div className="min-w-0">
      {/* 与 NumberField 一致：标签在框外，框里只留数值与单位。 */}
      <span className="mb-1 block truncate text-[10px] text-muted-foreground" title={label}>{shortLabel}</span>
      <Label
        className={cn(
          'flex h-8 min-w-0 items-center gap-1.5 rounded-md border bg-background px-2 has-[:focus-visible]:border-ring has-[[aria-invalid=true]]:border-destructive',
          invalid ? 'border-destructive' : 'border-border',
          disabled && 'opacity-45',
        )}
        title={invalid ? invalidLabel : `${label} (${unit})`}
      >
        <Input
          type="number"
          inputMode="decimal"
          aria-label={`${label} (${unit})`}
          aria-invalid={invalid || undefined}
          value={draft ?? formatGeometryValue(value)}
          disabled={disabled}
          min={min}
          step={step}
          className="h-6 w-full min-w-0 rounded-none border-0 bg-transparent px-0 text-right text-xs tabular-nums shadow-none focus-visible:ring-0 md:text-xs disabled:cursor-not-allowed"
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => {
            setDraft(event.currentTarget.value)
            setInvalid(false)
          }}
          onBlur={() => {
            if (skipBlurRef.current) {
              skipBlurRef.current = false
              return
            }
            if (draft === null) return
            const nextValue = Number(draft)
            if (!draft.trim() || !Number.isFinite(nextValue * 1000) || (min !== undefined && nextValue < min)) {
              setInvalid(true)
              return
            }
            if (!disabled && nextValue !== value) onCommit(nextValue)
            setDraft(null)
            setInvalid(false)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              event.currentTarget.blur()
            }
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              skipBlurRef.current = true
              setDraft(null)
              setInvalid(false)
              event.currentTarget.blur()
            }
          }}
        />
        <span className="shrink-0 text-[9px] text-muted-foreground">{unit}</span>
      </Label>
      {invalid && <p role="status" className="mt-1 text-[10px] text-destructive">{invalidLabel}</p>}
    </div>
  )
}

/** 属性面板里的数值输入：与几何字段同一套外观，但单位与步进各自独立。 */
function NumberField({ label, value, unit, min, max, step = 1, disabled, invalidLabel, onCommit }: {
  label: string
  value: number
  unit: string
  min?: number
  max?: number
  step?: number
  disabled: boolean
  invalidLabel: string
  onCommit: (value: number) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const [invalid, setInvalid] = useState(false)

  return (
    <div className="min-w-0">
      {/* 标签放在输入框外面：框内只留数值与单位，标签不跟着数字一起被挤窄。 */}
      <span className="mb-1 block truncate text-[10px] text-muted-foreground">{label}</span>
      <Label
        className={cn(
          'flex h-8 min-w-0 items-center gap-1.5 rounded-md border border-border bg-background px-2 has-[:focus-visible]:border-ring has-[[aria-invalid=true]]:border-destructive',
          invalid && 'border-destructive',
          disabled && 'opacity-45',
        )}
        title={invalid ? invalidLabel : `${label} (${unit})`}
      >
        <Input
          type="number"
          inputMode="decimal"
          aria-label={`${label} (${unit})`}
          aria-invalid={invalid || undefined}
          value={draft ?? String(Number(value.toFixed(2)))}
          disabled={disabled}
          min={min}
          max={max}
          step={step}
          className="h-6 min-w-0 flex-1 rounded-none border-0 bg-transparent px-0 text-right text-xs tabular-nums shadow-none focus-visible:ring-0 md:text-xs disabled:cursor-not-allowed"
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => {
            setDraft(event.currentTarget.value)
            setInvalid(false)
          }}
          onBlur={() => {
            if (draft === null) return
            const next = Number(draft)
            const below = min !== undefined && next < min
            const above = max !== undefined && next > max
            if (!draft.trim() || !Number.isFinite(next) || below || above) {
              setInvalid(true)
              return
            }
            if (!disabled && next !== value) onCommit(next)
            setDraft(null)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              event.currentTarget.blur()
            }
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              setDraft(null)
              setInvalid(false)
              event.currentTarget.blur()
            }
          }}
        />
        <span className="shrink-0 text-[9px] text-muted-foreground">{unit}</span>
      </Label>
      {invalid && <p role="status" className="mt-1 text-[10px] text-destructive">{invalidLabel}</p>}
    </div>
  )
}

/** 一组互斥的图标选项（对齐、层级这类枚举参数）。 */
function OptionRow<T extends string>({ label, value, options, disabled, onChange }: {
  label: string
  value: T
  options: Array<{ value: T; label: string; icon: LucideIcon }>
  disabled: boolean
  onChange: (value: T) => void
}) {
  return (
    <div className="min-w-0" role="group" aria-label={label} title={label}>
      <span className="mb-1 block truncate text-[10px] text-muted-foreground">{label}</span>
      <div className="flex items-center gap-1">
        {options.map(({ value: optionValue, label: optionLabel, icon: Icon }) => (
          <Button
            key={optionValue}
            type="button"
            variant={optionValue === value ? 'secondary' : 'outline'}
            title={optionLabel}
            aria-label={optionLabel}
            aria-pressed={optionValue === value}
            disabled={disabled}
            onClick={() => onChange(optionValue)}
            className="h-8 min-w-0 flex-1 disabled:opacity-35"
          >
            <Icon size={14} aria-hidden="true" />
          </Button>
        ))}
      </div>
    </div>
  )
}

/** 文字色板：预设色块 + 系统取色器兜底，颜色不在预设里也能选到。 */
function ColorRow({ label, value, presets, disabled, onChange }: {
  label: string
  value: string
  presets: readonly string[]
  disabled: boolean
  onChange: (value: string) => void
}) {
  const custom = !presets.some((color) => color.toLowerCase() === value.toLowerCase())
  return (
    <div className="min-w-0" role="group" aria-label={label} title={label}>
      <span className="mb-1 block truncate text-[10px] text-muted-foreground">{label}</span>
      <div className="flex items-center gap-1.5">
        {presets.map((color) => {
        const active = color.toLowerCase() === value.toLowerCase()
        return (
          <Button
            key={color}
            type="button"
            variant="ghost"
            size="icon-xs"
            title={`${label} ${color}`}
            aria-label={`${label} ${color}`}
            aria-pressed={active}
            disabled={disabled}
            onClick={() => onChange(color)}
            className="size-5 shrink-0 rounded-full border border-border transition hover:scale-110 disabled:opacity-35"
            style={{
              backgroundColor: color,
              boxShadow: active ? '0 0 0 2px var(--popover), 0 0 0 3.5px var(--primary)' : undefined,
            }}
          />
        )
      })}
      {/* 取色器是系统控件，外观改不了，所以只露一个色块：当前色不在预设里时它就是唯一线索。 */}
      <label
        className="relative size-5 shrink-0 cursor-pointer overflow-hidden rounded-full border border-dashed border-border"
        title={label}
        style={{ background: custom ? value : 'transparent' }}
      >
        <input
          type="color"
          value={value}
          disabled={disabled}
          aria-label={label}
          onChange={(event) => onChange(event.currentTarget.value)}
          className="absolute inset-0 cursor-pointer opacity-0 disabled:cursor-not-allowed"
        />
        {!custom && <span className="pointer-events-none absolute inset-0 grid place-items-center text-[9px] text-muted-foreground">+</span>}
      </label>
      </div>
    </div>
  )
}

function InspectorAction({ label, icon: Icon, disabled, onClick }: { label: string; icon: LucideIcon; disabled: boolean; onClick: () => void }) {
  return (
    <Button
      type="button"
      variant="outline"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="h-8 w-full disabled:opacity-35"
    >
      <Icon size={15} aria-hidden="true" />
    </Button>
  )
}

type PageAlignment = 'left' | 'horizontal-center' | 'right' | 'top' | 'vertical-center' | 'bottom'

export function SlotInspector() {
  const language = usePreferences((state) => state.language)
  const copy = zineEditorCopy(language)
  const project = useZineStore((state) => state.project)
  const activeSpreadId = useZineStore((state) => state.activeSpreadId)
  const selectedSlotId = useZineStore((state) => state.selectedSlotId)
  const editingSlotId = useZineStore((state) => state.editingSlotId)
  const aiTaskId = useZineStore((state) => state.aiTaskId)
  const duplicateSlot = useZineStore((state) => state.duplicateSlot)
  const reorderSlot = useZineStore((state) => state.reorderSlot)
  const setSlotLocked = useZineStore((state) => state.setSlotLocked)
  const updateSlot = useZineStore((state) => state.updateSlot)
  const systemFonts = useZineSystemFonts()
  const spread = project?.spreads.find((item) => item.id === activeSpreadId)
  const slot = spread?.slots.find((item) => item.id === selectedSlotId)

  if (!project || !spread || !slot) {
    return (
      <div data-zine-editor-control className="flex h-full flex-col items-center justify-center gap-2 p-5 text-center text-xs text-muted-foreground">
        <MousePointer2 size={20} strokeWidth={1.5} aria-hidden="true" />
        <p>{copy.selectElement}</p>
      </div>
    )
  }

  const { pageW, pageH } = getProjectSpreadSize(project)
  const pageSide = getSlotPageSide(slot, pageW)
  const pageLabel = pageSide === 'right' ? copy.rightPage : copy.leftPage
  const pageOriginX = pageSide === 'right' ? pageW : 0
  const cropping = slot.kind === 'image' && editingSlotId === slot.id
  const locked = Boolean(slot.locked)
  const controlsDisabled = Boolean(aiTaskId) || cropping
  const geometryDisabled = controlsDisabled || locked
  const orderedSlots = [...spread.slots].sort((left, right) => left.zIndex - right.zIndex)
  const stackIndex = orderedSlots.findIndex((item) => item.id === slot.id)
  const atFront = stackIndex === orderedSlots.length - 1
  const atBack = stackIndex === 0

  function commitGeometry(patch: Partial<SlotGeometry>) {
    const state = useZineStore.getState()
    const currentProject = state.project
    const currentSlot = currentProject?.spreads.find((item) => item.id === spread?.id)?.slots.find((item) => item.id === slot?.id)
    if (!currentProject || !spread || !currentSlot || currentSlot.locked || state.aiTaskId) return
    if (currentSlot.kind === 'image' && state.editingSlotId === currentSlot.id) return

    const initial = toSlotGeometry(currentSlot)
    const geometry = normalizeGestureGeometry({ ...initial, ...patch })
    if (!Object.values(geometry).every(Number.isFinite) || geometryEqual(initial, geometry)) return
    const { pageW: currentPageW } = getProjectSpreadSize(currentProject)
    const page = getSlotPageSide({ ...currentSlot, ...geometry }, currentPageW)
    const asset = currentSlot.kind === 'image' && currentSlot.imageFrameBinding === false
      ? currentProject.assets.find((item) => item.id === currentSlot.assetId)
      : undefined
    const imageTransform = asset && currentSlot.kind === 'image' && (geometry.w !== initial.w || geometry.h !== initial.h)
      ? preserveImageTransformOnFrameResize(initial, geometry, asset.width, asset.height, currentSlot.imageTransform)
      : undefined
    state.updateSlot(spread.id, currentSlot.id, { ...geometry, page, ...(imageTransform ? { imageTransform } : {}) })
  }

  /** 文字排版 / 图片调整这类属性走通用 patch，与悬浮条写的是同一份字段。 */
  function patchSlot(patch: Partial<TextSlot> | Partial<ImageSlot>) {
    // 与 commitGeometry 一样从 store 现读：闭包里捕获的 spread / slot 可能是上一帧的。
    const state = useZineStore.getState()
    const currentSpread = state.project?.spreads.find((item) => item.id === activeSpreadId)
    const currentSlot = currentSpread?.slots.find((item) => item.id === selectedSlotId)
    if (!currentSpread || !currentSlot || currentSlot.locked || state.aiTaskId) return
    if (currentSlot.kind === 'image' && state.editingSlotId === currentSlot.id) return
    updateSlot(currentSpread.id, currentSlot.id, patch)
  }

  const textSlot = slot.kind === 'text' ? slot as TextSlot : null
  const imageSlot = slot.kind === 'image' ? slot as ImageSlot : null
  const fontOptions = Array.from(new Map([
    ...FONT_FAMILIES.map((font) => [font.value, { value: font.value, label: t(font.labelKey, language) }] as const),
    ...systemFonts.map((font) => [font, { value: font, label: font }] as const),
    ...((textSlot?.fontFamily && !FONT_FAMILIES.some((font) => font.value === textSlot.fontFamily) && !systemFonts.includes(textSlot.fontFamily))
      ? [[textSlot.fontFamily, { value: textSlot.fontFamily, label: textSlot.fontFamily }] as const]
      : []),
  ]).values())

  const horizontalAlignOptions = [
    { value: 'left' as const, label: t('admin.zine_align_left', language), icon: AlignLeft },
    { value: 'center' as const, label: t('admin.zine_align_center', language), icon: AlignCenter },
    { value: 'right' as const, label: t('admin.zine_align_right', language), icon: AlignRight },
  ]
  const verticalAlignOptions: Array<{ value: ZineTextVerticalAlign; label: string; icon: LucideIcon }> = [
    { value: 'top', label: t('admin.zine_vertical_align_top', language), icon: AlignVerticalJustifyStart },
    { value: 'center', label: t('admin.zine_vertical_align_center', language), icon: AlignVerticalJustifyCenter },
    { value: 'bottom', label: t('admin.zine_vertical_align_bottom', language), icon: AlignVerticalJustifyEnd },
  ]

  function alignToPage(alignment: PageAlignment) {
    if (!slot) return
    // CSS rotates around the frame center; align its visible bounding edges.
    const angle = slot.rotation * Math.PI / 180
    const boundsW = Math.abs(slot.w * Math.cos(angle)) + Math.abs(slot.h * Math.sin(angle))
    const boundsH = Math.abs(slot.w * Math.sin(angle)) + Math.abs(slot.h * Math.cos(angle))
    switch (alignment) {
      case 'left': commitGeometry({ x: pageOriginX + (boundsW - slot.w) / 2 }); break
      case 'horizontal-center': commitGeometry({ x: pageOriginX + (pageW - slot.w) / 2 }); break
      case 'right': commitGeometry({ x: pageOriginX + pageW - (slot.w + boundsW) / 2 }); break
      case 'top': commitGeometry({ y: (boundsH - slot.h) / 2 }); break
      case 'vertical-center': commitGeometry({ y: (pageH - slot.h) / 2 }); break
      case 'bottom': commitGeometry({ y: pageH - (slot.h + boundsH) / 2 }); break
    }
  }

  const alignmentActions: Array<{ value: PageAlignment; label: string; icon: LucideIcon }> = [
    { value: 'left', label: copy.alignLeft, icon: AlignHorizontalJustifyStart },
    { value: 'horizontal-center', label: copy.alignHorizontalCenter, icon: AlignHorizontalJustifyCenter },
    { value: 'right', label: copy.alignRight, icon: AlignHorizontalJustifyEnd },
    { value: 'top', label: copy.alignTop, icon: AlignVerticalJustifyStart },
    { value: 'vertical-center', label: copy.alignVerticalCenter, icon: AlignVerticalJustifyCenter },
    { value: 'bottom', label: copy.alignBottom, icon: AlignVerticalJustifyEnd },
  ]

  return (
    <ScrollArea data-zine-editor-control className="h-full min-h-0 text-foreground" contentClassName="space-y-4 p-3" onClick={(event) => event.stopPropagation()}>
      <div>
        <div className="flex items-center gap-2">
          {slot.kind === 'image' ? <ImageIcon size={14} /> : <Type size={14} />}
          <span className="flex-1 text-xs font-medium">{slot.kind === 'image' ? copy.image : copy.text}</span>
          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{pageLabel}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            title={locked ? copy.unlock : copy.lock}
            aria-label={locked ? copy.unlock : copy.lock}
            aria-pressed={locked}
            disabled={controlsDisabled}
            onClick={() => setSlotLocked(spread.id, slot.id, !locked)}
            className={cn('disabled:opacity-35', locked ? 'bg-accent text-accent-foreground' : 'text-muted-foreground')}
          >
            {locked ? <LockKeyhole size={14} /> : <UnlockKeyhole size={14} />}
          </Button>
        </div>
        {(locked || cropping) && <p className="mt-2 text-[10px] text-muted-foreground">{locked ? copy.unlockHint : copy.finishCropFirst}</p>}
      </div>

      <section className="space-y-2" aria-label={copy.positionAndSize}>
        <h3 className="text-[11px] font-medium text-muted-foreground">{copy.positionAndSize} · {pageLabel}</h3>
        <div className="grid grid-cols-2 gap-2">
          {([
            { key: 'x', shortLabel: 'X', label: copy.x, value: slot.x - pageOriginX },
            { key: 'y', shortLabel: 'Y', label: copy.y, value: slot.y },
            { key: 'w', shortLabel: 'W', label: copy.width, value: slot.w, min: 5 },
            { key: 'h', shortLabel: 'H', label: copy.height, value: slot.h, min: 5 },
          ] as const).map((field) => (
            <GeometryField
              key={`${slot.id}:${field.key}:${field.value}:${geometryDisabled}`}
              label={field.label}
              shortLabel={field.shortLabel}
              value={field.value}
              unit="mm"
              min={'min' in field ? field.min : undefined}
              disabled={geometryDisabled}
              invalidLabel={'min' in field ? copy.minimumSize : copy.invalidNumber}
              onCommit={(value) => commitGeometry({ [field.key]: field.key === 'x' ? value + pageOriginX : value })}
            />
          ))}
          <GeometryField
            key={`${slot.id}:rotation:${slot.rotation}:${geometryDisabled}`}
            label={copy.rotation}
            shortLabel="R"
            value={slot.rotation}
            unit="°"
            step={1}
            disabled={geometryDisabled}
            invalidLabel={copy.invalidNumber}
            onCommit={(rotation) => commitGeometry({ rotation })}
          />
          <div className="min-w-0">
            {/* 与左侧字段的框外标签同高，按钮才不会比相邻输入框高出一截。 */}
            <span className="mb-1 block truncate text-[10px] text-muted-foreground" aria-hidden="true">&nbsp;</span>
            <Button
              type="button"
              variant="ghost"
              title={copy.resetRotation}
              aria-label={copy.resetRotation}
              disabled={geometryDisabled || slot.rotation === 0}
              onClick={() => commitGeometry({ rotation: 0 })}
              className="h-8 w-full gap-1.5 text-[11px] font-normal text-muted-foreground disabled:opacity-35"
            >
              <RotateCcw size={13} /> 0°
            </Button>
          </div>
        </div>
      </section>

      {textSlot && (
        <section className="space-y-2" aria-label={copy.typography}>
          <h3 className="text-[11px] font-medium text-muted-foreground">{copy.typography}</h3>
          <div className="min-w-0">
            <span className="mb-1 block truncate text-[10px] text-muted-foreground">{copy.fontFamily}</span>
            <SelectDropdown
              value={textSlot.fontFamily}
              options={fontOptions}
              onChange={(value) => patchSlot({ fontFamily: String(value) })}
              disabled={controlsDisabled}
              ariaLabel={copy.fontFamily}
              triggerClassName="h-8 w-full justify-between border border-border bg-background px-2 py-0 text-xs"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <NumberField
              label={copy.fontSize}
              value={textSlot.fontSize}
              unit="pt"
              min={MIN_FONT_SIZE}
              max={MAX_FONT_SIZE}
              disabled={controlsDisabled}
              invalidLabel={`${MIN_FONT_SIZE}–${MAX_FONT_SIZE} pt`}
              onCommit={(fontSize) => patchSlot({ fontSize })}
            />
            <NumberField
              label={copy.lineHeight}
              value={textSlot.lineHeight}
              unit="×"
              min={MIN_LINE_HEIGHT}
              max={MAX_LINE_HEIGHT}
              step={0.05}
              disabled={controlsDisabled}
              invalidLabel={`${MIN_LINE_HEIGHT}–${MAX_LINE_HEIGHT}`}
              onCommit={(lineHeight) => patchSlot({ lineHeight })}
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <OptionRow
              label={copy.horizontalAlign}
              value={textSlot.align}
              options={horizontalAlignOptions}
              disabled={controlsDisabled}
              onChange={(align) => patchSlot({ align })}
            />
            <OptionRow
              label={copy.verticalAlign}
              value={textSlot.verticalAlign ?? 'top'}
              options={verticalAlignOptions}
              disabled={controlsDisabled}
              onChange={(verticalAlign) => patchSlot({ verticalAlign })}
            />
          </div>
          <ColorRow
            label={copy.textColor}
            value={textSlot.color}
            presets={TEXT_COLORS}
            disabled={controlsDisabled}
            onChange={(color) => patchSlot({ color })}
          />
        </section>
      )}

      {imageSlot && (
        <section className="space-y-2" aria-label={copy.imageAdjust}>
          <h3 className="text-[11px] font-medium text-muted-foreground">{copy.imageAdjust}</h3>
          {imageSlot.assetId ? (
            <>
              <div className="grid grid-cols-2 gap-2">
                <NumberField
                  label={copy.imageScale}
                  value={imageSlot.imageTransform.scale}
                  unit="×"
                  min={0.1}
                  max={8}
                  step={0.05}
                  disabled={controlsDisabled}
                  invalidLabel="0.1–8"
                  onCommit={(scale) => patchSlot({ imageTransform: { ...imageSlot.imageTransform, scale } })}
                />
                <NumberField
                  label={copy.imageRotation}
                  value={imageSlot.imageTransform.rotation}
                  unit="°"
                  disabled={controlsDisabled}
                  invalidLabel={copy.invalidNumber}
                  onCommit={(rotation) => patchSlot({ imageTransform: { ...imageSlot.imageTransform, rotation } })}
                />
                <NumberField
                  label={copy.imageOffsetX}
                  value={imageSlot.imageTransform.offsetX}
                  unit="%"
                  step={1}
                  disabled={controlsDisabled}
                  invalidLabel={copy.invalidNumber}
                  onCommit={(offsetX) => patchSlot({ imageTransform: { ...imageSlot.imageTransform, offsetX } })}
                />
                <NumberField
                  label={copy.imageOffsetY}
                  value={imageSlot.imageTransform.offsetY}
                  unit="%"
                  step={1}
                  disabled={controlsDisabled}
                  invalidLabel={copy.invalidNumber}
                  onCommit={(offsetY) => patchSlot({ imageTransform: { ...imageSlot.imageTransform, offsetY } })}
                />
              </div>
              <Button
                type="button"
                variant="ghost"
                title={copy.resetImageTransform}
                aria-label={copy.resetImageTransform}
                disabled={controlsDisabled}
                onClick={() => patchSlot({ imageTransform: createDefaultImageTransform() })}
                className="h-8 w-full gap-1.5 text-[11px] font-normal text-muted-foreground disabled:opacity-35"
              >
                <RotateCcw size={13} /> {copy.resetImageTransform}
              </Button>
            </>
          ) : (
            <p className="text-[10px] text-muted-foreground">{copy.noImage}</p>
          )}
        </section>
      )}

      <section className="space-y-2" aria-label={`${copy.alignPage} · ${pageLabel}`}>
        <h3 className="text-[11px] font-medium text-muted-foreground">{copy.alignPage} · {pageLabel}</h3>
        <div className="grid grid-cols-3 gap-1.5">
          {alignmentActions.map((action) => (
            <InspectorAction key={action.value} label={action.label} icon={action.icon} disabled={geometryDisabled} onClick={() => alignToPage(action.value)} />
          ))}
        </div>
      </section>

      <section className="space-y-2" aria-label={copy.stack}>
        <h3 className="text-[11px] font-medium text-muted-foreground">{copy.stack}</h3>
        <div className="grid grid-cols-4 gap-1.5">
          <InspectorAction label={copy.bringToFront} icon={ArrowUpToLine} disabled={geometryDisabled || atFront} onClick={() => reorderSlot(spread.id, slot.id, 'front')} />
          <InspectorAction label={copy.bringForward} icon={ArrowUp} disabled={geometryDisabled || atFront} onClick={() => reorderSlot(spread.id, slot.id, 'forward')} />
          <InspectorAction label={copy.sendBackward} icon={ArrowDown} disabled={geometryDisabled || atBack} onClick={() => reorderSlot(spread.id, slot.id, 'backward')} />
          <InspectorAction label={copy.sendToBack} icon={ArrowDownToLine} disabled={geometryDisabled || atBack} onClick={() => reorderSlot(spread.id, slot.id, 'back')} />
        </div>
      </section>

      <Button
        type="button"
        variant="outline"
        title={copy.duplicate}
        disabled={controlsDisabled}
        onClick={() => duplicateSlot(spread.id, slot.id)}
        className="h-8 w-full gap-2 text-xs disabled:opacity-35"
      >
        <Copy size={13} />
        {copy.duplicate}
      </Button>
    </ScrollArea>
  )
}
