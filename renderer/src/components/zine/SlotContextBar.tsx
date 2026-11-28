import { ScrollArea } from '@/components/ui/scroll-area'
import { useState, type ReactNode } from 'react'
import { AlignCenter, AlignLeft, AlignRight, AlignVerticalJustifyCenter, AlignVerticalJustifyEnd, AlignVerticalJustifyStart, Check, ChevronDown, Copy, Crop, Image as ImageIcon, ImageOff, Link, Link2Off, LockKeyhole, Minus, PenLine, Plus, RotateCcw, Star, Trash2, Type as TypeIcon, UnlockKeyhole, type LucideIcon } from 'lucide-react'

import { t } from '@/lib/i18n'
import { createDefaultImageTransform } from '@/lib/zine/editor/crop-session'
import { zineEditorCopy } from '@/lib/zine/editor/copy'
import { FONT_FAMILIES, MAX_FONT_SIZE, MIN_FONT_SIZE, TEXT_COLORS } from '@/lib/zine/editor/palette'
import { useZineSystemFonts } from '@/lib/zine/editor/use-system-fonts'
import type { ImageSlot, TextSlot } from '@/lib/zine/types'
import { usePreferences } from '@/store/preferences'
import { useZineStore } from '@/store/zine'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'


const HORIZONTAL_ALIGNMENTS = [
  { value: 'left', labelKey: 'admin.zine_align_left', icon: AlignLeft },
  { value: 'center', labelKey: 'admin.zine_align_center', icon: AlignCenter },
  { value: 'right', labelKey: 'admin.zine_align_right', icon: AlignRight },
] as const

const VERTICAL_ALIGNMENTS = [
  { value: 'top', labelKey: 'admin.zine_vertical_align_top', icon: AlignVerticalJustifyStart },
  { value: 'center', labelKey: 'admin.zine_vertical_align_center', icon: AlignVerticalJustifyCenter },
  { value: 'bottom', labelKey: 'admin.zine_vertical_align_bottom', icon: AlignVerticalJustifyEnd },
] as const

interface BarButtonProps {
  label: string
  onClick: () => void
  disabled?: boolean
  active?: boolean
  destructive?: boolean
  children: ReactNode
}

// 悬浮操作条上的圆形图标按钮：Nova ghost + icon-sm(h-7) 与原先 h-7 w-7 尺寸一致
function BarButton({ label, onClick, disabled, active, destructive, children }: BarButtonProps) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'shrink-0 rounded-full disabled:opacity-35',
        active ? 'bg-accent text-accent-foreground' : destructive ? 'text-destructive hover:bg-destructive/10 hover:text-destructive' : 'hover:bg-accent',
      )}
    >
      {children}
    </Button>
  )
}

function BarDivider() {
  return <div className="mx-0.5 h-4 w-px shrink-0 bg-border" />
}

interface AlignmentMenuOption {
  value: string
  label: string
  icon: LucideIcon
}

// 对齐菜单改用 Nova DropdownMenu（向上弹出）：点击外部关闭、Escape、方向键与焦点归还都由 Radix 负责，
// 原先手写的 pointerdown 监听、Escape 处理和 onBlur 关闭已删除。
function AlignmentMenu({ label, value, options, disabled, onChange }: { label: string; value: string; options: AlignmentMenuOption[]; disabled?: boolean; onChange: (value: string) => void }) {
  const selected = options.find((option) => option.value === value) ?? options[0]
  const SelectedIcon = selected.icon

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          title={`${label}: ${selected.label}`}
          aria-label={`${label}: ${selected.label}`}
          disabled={disabled}
          className="h-7 min-w-8 shrink-0 justify-center gap-0.5 rounded-full px-1 disabled:opacity-35"
        >
          <SelectedIcon size={14} />
          <ChevronDown size={9} aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="center" sideOffset={8} className="min-w-32" aria-label={label}>
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          {options.map((option) => {
            const Icon = option.icon
            return (
              <DropdownMenuRadioItem key={option.value} value={option.value} className="h-8 gap-2 text-xs">
                <Icon size={14} />
                <span className="flex-1 whitespace-nowrap">{option.label}</span>
                {option.value === value && <Check size={12} />}
              </DropdownMenuRadioItem>
            )
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// 字体菜单保留搜索与收藏：外壳换成 Nova Popover（向上弹出），搜索框换成 Input，
// 行内选择与收藏星标换成 Button，点击外部/Escape 关闭交给 Radix。
function FontMenu({ label, value, options, favoriteFonts, favoriteLabel, unfavoriteLabel, disabled, onChange, onToggleFavorite }: { label: string; value: string; options: Array<{ value: string; label: string }>; favoriteFonts: string[]; favoriteLabel: string; unfavoriteLabel: string; disabled?: boolean; onChange: (value: string) => void; onToggleFavorite: (value: string) => void }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const selected = options.find((option) => option.value === value) ?? { value, label: value }
  const filteredOptions = (query.trim()
    ? options.filter((option) => option.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    : options
  ).sort((left, right) => Number(favoriteFonts.includes(right.value)) - Number(favoriteFonts.includes(left.value)))

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) setQuery('')
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          title={`${label}: ${selected.label}`}
          aria-label={`${label}: ${selected.label}`}
          disabled={disabled}
          className="h-7 min-w-16 shrink-0 gap-1 rounded-full px-2 text-[11px] disabled:opacity-35"
          style={{ fontFamily: value }}
        >
          <span className="max-w-14 truncate">{selected.label}</span>
          <ChevronDown size={9} aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" align="center" sideOffset={8} className="w-56 gap-1 p-1">
        <Input
          autoFocus
          value={query}
          aria-label={label}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={label}
          className="mb-1 h-8 px-2 text-xs"
        />
        <ScrollArea className="max-h-72">
          {filteredOptions.map((option) => {
            const active = option.value === value
            const favorite = favoriteFonts.includes(option.value)
            return (
              <div key={option.value} className={cn('flex h-8 items-center rounded', active && 'bg-accent/70')}>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-pressed={active}
                  onClick={() => {
                    onChange(option.value)
                    setOpen(false)
                  }}
                  className="h-full min-w-0 flex-1 justify-start gap-2 rounded px-2 text-xs"
                  style={{ fontFamily: option.value }}
                >
                  <span className="flex-1 truncate">{option.label}</span>
                  {active && <Check size={12} className="shrink-0" />}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  title={favorite ? unfavoriteLabel : favoriteLabel}
                  aria-label={`${favorite ? unfavoriteLabel : favoriteLabel} ${option.label}`}
                  aria-pressed={favorite}
                  onClick={() => onToggleFavorite(option.value)}
                  className={cn('mr-1 shrink-0', favorite ? 'text-amber-500' : 'text-muted-foreground')}
                >
                  <Star size={13} fill={favorite ? 'currentColor' : 'none'} />
                </Button>
              </div>
            )
          })}
        </ScrollArea>
      </PopoverContent>
    </Popover>
  )
}

export function SlotContextBar() {
  const { language, zineFavoriteFonts, toggleZineFavoriteFont } = usePreferences()
  const copy = zineEditorCopy(language)
  const project = useZineStore((state) => state.project)
  const activeSpreadId = useZineStore((state) => state.activeSpreadId)
  const selectedSlotId = useZineStore((state) => state.selectedSlotId)
  const editingSlotId = useZineStore((state) => state.editingSlotId)
  const aiTaskId = useZineStore((state) => state.aiTaskId)
  const editSlot = useZineStore((state) => state.editSlot)
  const duplicateSlot = useZineStore((state) => state.duplicateSlot)
  const setSlotLocked = useZineStore((state) => state.setSlotLocked)
  const updateSlot = useZineStore((state) => state.updateSlot)
  const removeSlot = useZineStore((state) => state.removeSlot)
  const systemFonts = useZineSystemFonts()

  const spread = project?.spreads.find((item) => item.id === activeSpreadId)
  const slot = spread?.slots.find((item) => item.id === selectedSlotId)

  if (!spread || !slot) return null
  if (slot.kind === 'image' && editingSlotId === slot.id) return null

  const isImage = slot.kind === 'image'
  const locked = Boolean(slot.locked)
  const contentDisabled = Boolean(aiTaskId) || locked
  const fontOptions = Array.from(new Map([
    ...FONT_FAMILIES.map((font) => [font.value, { value: font.value, label: t(font.labelKey, language) }] as const),
    ...systemFonts.map((font) => [font, { value: font, label: font }] as const),
    ...((slot.kind === 'text' && slot.fontFamily && !FONT_FAMILIES.some((font) => font.value === slot.fontFamily) && !systemFonts.includes(slot.fontFamily))
      ? [[slot.fontFamily, { value: slot.fontFamily, label: slot.fontFamily }] as const]
      : []),
  ]).values())

  function patchSlot(patch: Partial<ImageSlot> | Partial<TextSlot>) {
    if (!spread || !slot || contentDisabled) return
    updateSlot(spread.id, slot.id, patch)
  }

  return (
    <div
      data-zine-editor-control
      className="absolute bottom-14 left-1/2 z-20 flex w-max max-w-[calc(100%_-_24px)] -translate-x-1/2 flex-wrap items-center justify-center gap-1 rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-lg"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <span className="flex shrink-0 items-center gap-1.5 pl-2 pr-1 text-[11px] font-medium text-muted-foreground">
        {isImage ? <ImageIcon size={12} /> : <TypeIcon size={12} />}
        {t(isImage ? 'admin.zine_slot_image' : 'admin.zine_slot_text', language)}
      </span>

      <BarDivider />

      <Button
        type="button"
        variant="ghost"
        size="sm"
        title={isImage ? copy.crop : copy.editText}
        disabled={contentDisabled || (slot.kind === 'image' && !slot.assetId)}
        aria-pressed={editingSlotId === slot.id}
        onClick={() => editSlot(slot.id)}
        className={cn('h-7 shrink-0 gap-1.5 rounded-full px-2 text-[11px] disabled:opacity-35', editingSlotId === slot.id && 'bg-accent')}
      >
        {isImage ? <Crop size={13} /> : <PenLine size={13} />}
        {isImage ? copy.crop : copy.editText}
      </Button>

      {isImage ? (
        <>
          <BarButton
            label={t('admin.zine_clear_image', language)}
            onClick={() => patchSlot({ assetId: null } satisfies Partial<ImageSlot>)}
            disabled={contentDisabled || !(slot as ImageSlot).assetId}
          >
            <ImageOff size={14} />
          </BarButton>
          <BarButton
            label={t((slot as ImageSlot).imageFrameBinding === false ? 'admin.zine_bind_image_to_frame' : 'admin.zine_unbind_image_from_frame', language)}
            active={(slot as ImageSlot).imageFrameBinding !== false}
            disabled={contentDisabled}
            onClick={() => patchSlot({ imageFrameBinding: (slot as ImageSlot).imageFrameBinding === false } satisfies Partial<ImageSlot>)}
          >
            {(slot as ImageSlot).imageFrameBinding === false ? <Link2Off size={14} /> : <Link size={14} />}
          </BarButton>
          <BarButton
            label={t('admin.zine_reset_crop', language)}
            onClick={() => patchSlot({ imageTransform: createDefaultImageTransform() } satisfies Partial<ImageSlot>)}
            disabled={
              contentDisabled || ((slot as ImageSlot).imageTransform.scale === 1
              && (slot as ImageSlot).imageTransform.offsetX === 0
              && (slot as ImageSlot).imageTransform.offsetY === 0
              && (slot as ImageSlot).imageTransform.rotation === 0)
            }
          >
            <RotateCcw size={14} />
          </BarButton>
        </>
      ) : (
        <>
          <div className="flex shrink-0 items-center gap-0.5">
            <BarButton
              label={t('admin.zine_font_dec', language)}
              // 先取整再步进：模板按版面算出的字号带小数，直接 ±2 会一路带着尾巴。
              onClick={() => patchSlot({ fontSize: Math.max(MIN_FONT_SIZE, Math.round((slot as TextSlot).fontSize) - 2) } satisfies Partial<TextSlot>)}
              disabled={contentDisabled || (slot as TextSlot).fontSize <= MIN_FONT_SIZE}
            >
              <Minus size={13} />
            </BarButton>
            <span className="w-7 text-center text-[11px] tabular-nums" title={t('admin.zine_font_size', language)}>
              {Math.round((slot as TextSlot).fontSize)}
            </span>
            <BarButton
              label={t('admin.zine_font_inc', language)}
              onClick={() => patchSlot({ fontSize: Math.min(MAX_FONT_SIZE, Math.round((slot as TextSlot).fontSize) + 2) } satisfies Partial<TextSlot>)}
              disabled={contentDisabled || (slot as TextSlot).fontSize >= MAX_FONT_SIZE}
            >
              <Plus size={13} />
            </BarButton>
          </div>

          <BarDivider />

          <FontMenu
            key={`font:${slot.id}`}
            label={t('admin.zine_font_family', language)}
            value={(slot as TextSlot).fontFamily || 'serif'}
            options={fontOptions}
            favoriteFonts={zineFavoriteFonts}
            favoriteLabel={t('admin.zine_font_favorite', language)}
            unfavoriteLabel={t('admin.zine_font_unfavorite', language)}
            disabled={contentDisabled}
            onChange={(fontFamily) => patchSlot({ fontFamily } satisfies Partial<TextSlot>)}
            onToggleFavorite={toggleZineFavoriteFont}
          />

          <BarDivider />

          <AlignmentMenu
            key={`horizontal:${slot.id}`}
            label={t('admin.zine_text_align', language)}
            value={(slot as TextSlot).align}
            disabled={contentDisabled}
            options={HORIZONTAL_ALIGNMENTS.map((alignment) => ({ ...alignment, label: t(alignment.labelKey, language) }))}
            onChange={(align) => patchSlot({ align: align as TextSlot['align'] } satisfies Partial<TextSlot>)}
          />
          <AlignmentMenu
            key={`vertical:${slot.id}`}
            label={t('admin.zine_vertical_align', language)}
            value={(slot as TextSlot).verticalAlign ?? 'top'}
            disabled={contentDisabled}
            options={VERTICAL_ALIGNMENTS.map((alignment) => ({ ...alignment, label: t(alignment.labelKey, language) }))}
            onChange={(verticalAlign) => patchSlot({ verticalAlign: verticalAlign as TextSlot['verticalAlign'] } satisfies Partial<TextSlot>)}
          />

          <BarDivider />

          <div className="flex shrink-0 items-center gap-1 px-1" role="group" aria-label={t('admin.zine_text_color', language)}>
            {TEXT_COLORS.map((color) => {
              const active = (slot as TextSlot).color.toLowerCase() === color.toLowerCase()
              return (
                // 文字色板：色块必须显示原始色值（内联 style 压过主题色类），
                // 外层直接复用 Nova Button，只有焦点环与禁用态走主题变量。
                <Button
                  key={color}
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  title={`${t('admin.zine_text_color', language)} ${color}`}
                  aria-label={`${t('admin.zine_text_color', language)} ${color}`}
                  aria-pressed={active}
                  disabled={contentDisabled}
                  onClick={() => patchSlot({ color } satisfies Partial<TextSlot>)}
                  className="size-4.5 shrink-0 rounded-full border-border transition hover:scale-110 focus-visible:border-border focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-35"
                  style={{
                    backgroundColor: color,
                    boxShadow: active ? '0 0 0 2px var(--popover), 0 0 0 3.5px var(--primary)' : undefined,
                  }}
                />
              )
            })}
          </div>
        </>
      )}

      <BarDivider />

      <BarButton label={copy.duplicate} onClick={() => duplicateSlot(spread.id, slot.id)} disabled={Boolean(aiTaskId)}>
        <Copy size={14} />
      </BarButton>
      <BarButton label={locked ? copy.unlock : copy.lock} onClick={() => setSlotLocked(spread.id, slot.id, !locked)} active={locked} disabled={Boolean(aiTaskId)}>
        {locked ? <LockKeyhole size={14} /> : <UnlockKeyhole size={14} />}
      </BarButton>
      <BarButton label={t('admin.zine_delete_slot', language)} onClick={() => removeSlot(spread.id, slot.id)} disabled={contentDisabled} destructive>
        <Trash2 size={14} />
      </BarButton>
    </div>
  )
}
