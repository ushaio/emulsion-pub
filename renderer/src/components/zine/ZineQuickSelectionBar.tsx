import { Crop, Image as ImageIcon, Maximize2, Minimize2, RotateCcw, Type as TypeIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { t } from '@/lib/i18n'
import { createDefaultImageTransform } from '@/lib/zine/editor/crop-session'
import { getSlotPageSide } from '@/lib/zine/layout/geometry'
import { getProjectSpreadSize } from '@/lib/zine/layout/page-sizes'
import { getProjectBleedMm, isCoverSpread } from '@/lib/zine/pdf/print'
import type { ImageSlot } from '@/lib/zine/types'
import { usePreferences } from '@/store/preferences'
import { useZineStore } from '@/store/zine'

/**
 * 快捷模式的轻量选中工具条：图片做「完整显示 / 铺满页面 / 重置裁切」，
 * 文字直接改内容（封面标题）。精细缩放仍可双击进原有裁切模式。
 */
export function ZineQuickSelectionBar() {
  const language = usePreferences((state) => state.language)
  const project = useZineStore((state) => state.project)
  const activeSpreadId = useZineStore((state) => state.activeSpreadId)
  const selectedSlotId = useZineStore((state) => state.selectedSlotId)
  const editingSlotId = useZineStore((state) => state.editingSlotId)
  const aiTaskId = useZineStore((state) => state.aiTaskId)
  const updateSlot = useZineStore((state) => state.updateSlot)
  const editSlot = useZineStore((state) => state.editSlot)

  const spread = project?.spreads.find((item) => item.id === activeSpreadId)
  const slot = spread?.slots.find((item) => item.id === selectedSlotId)

  if (!project || !spread || !slot) return null
  if (slot.kind === 'image' && editingSlotId === slot.id) return null

  // 嵌套函数不继承外层守卫的收窄，先固定成局部常量再进闭包。
  const currentSpread = spread
  const currentSlot = slot

  const { pageW, pageH } = getProjectSpreadSize(project)
  const bleed = getProjectBleedMm(project)
  const isImage = currentSlot.kind === 'image'
  const asset = isImage ? project.assets.find((item) => item.id === currentSlot.assetId) : undefined
  const isCoverTitle = !isImage && isCoverSpread(currentSpread) && currentSlot.page === 'right'
  const locked = Boolean(currentSlot.locked)
  const disabled = Boolean(aiTaskId) || locked

  function fitImage() {
    if (currentSlot.kind !== 'image' || !asset || asset.width <= 0 || asset.height <= 0) return
    const scale = Math.min(currentSlot.w / asset.width, currentSlot.h / asset.height)
    const w = Math.max(1, asset.width * scale)
    const h = Math.max(1, asset.height * scale)
    const x = currentSlot.x + (currentSlot.w - w) / 2
    const y = currentSlot.y + (currentSlot.h - h) / 2
    updateSlot(currentSpread.id, currentSlot.id, {
      x,
      y,
      w,
      h,
      page: getSlotPageSide({ ...currentSlot, x, y, w, h }, pageW),
      imageTransform: createDefaultImageTransform(),
    } satisfies Partial<ImageSlot>)
  }

  function fillPage() {
    if (currentSlot.kind !== 'image') return
    const side = currentSlot.page
    updateSlot(currentSpread.id, currentSlot.id, {
      x: side === 'right' ? pageW - bleed : -bleed,
      y: -bleed,
      w: pageW + bleed * 2,
      h: pageH + bleed * 2,
      page: side,
      imageTransform: createDefaultImageTransform(),
    } satisfies Partial<ImageSlot>)
  }

  return (
    <div
      data-zine-editor-control
      className="absolute bottom-14 left-1/2 z-20 flex w-max max-w-[calc(100%_-_24px)] -translate-x-1/2 flex-wrap items-center justify-center gap-1 rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-lg"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <span className="flex shrink-0 items-center gap-1.5 pl-2 pr-1 text-label-sm font-medium text-muted-foreground">
        {isImage ? <ImageIcon size={14} /> : <TypeIcon size={14} />}
        {isImage
          ? t('admin.zine_slot_image', language)
          : t(isCoverTitle ? 'admin.zine_quick_title' : 'admin.zine_slot_text', language)}
      </span>

      <div className="mx-0.5 h-4 w-px shrink-0 bg-border" />

      {isImage ? (
        <>
          {asset ? (
            <>
              <Button type="button" variant="ghost" size="sm" className="h-7 shrink-0 gap-1.5 rounded-full px-2 text-label-sm" disabled={disabled} onClick={fitImage} title={t('admin.zine_quick_fit', language)}>
                <Minimize2 size={14} />
                {t('admin.zine_quick_fit', language)}
              </Button>
              <Button type="button" variant="ghost" size="sm" className="h-7 shrink-0 gap-1.5 rounded-full px-2 text-label-sm" disabled={disabled} onClick={fillPage} title={t('admin.zine_quick_fill', language)}>
                <Maximize2 size={14} />
                {t('admin.zine_quick_fill', language)}
              </Button>
              <Button type="button" variant="ghost" size="sm" className="h-7 shrink-0 gap-1.5 rounded-full px-2 text-label-sm" disabled={disabled} onClick={() => editSlot(currentSlot.id)} title={t('admin.zine_quick_crop', language)}>
                <Crop size={14} />
                {t('admin.zine_quick_crop', language)}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="size-7 shrink-0 rounded-full"
                disabled={disabled}
                onClick={() => updateSlot(currentSpread.id, currentSlot.id, { imageTransform: createDefaultImageTransform() } satisfies Partial<ImageSlot>)}
                title={t('admin.zine_quick_reset_crop', language)}
                aria-label={t('admin.zine_quick_reset_crop', language)}
              >
                <RotateCcw size={14} />
              </Button>
            </>
          ) : (
            <span className="px-2 text-label-sm text-muted-foreground">{t('admin.zine_quick_empty_slot_hint', language)}</span>
          )}
          <span className="hidden px-2 text-label-sm text-muted-foreground lg:inline">{t('admin.zine_quick_replace_hint', language)}</span>
        </>
      ) : (
        <Input
          key={`${currentSlot.id}:${currentSlot.content}`}
          defaultValue={currentSlot.content}
          aria-label={t(isCoverTitle ? 'admin.zine_quick_title' : 'admin.zine_slot_text', language)}
          placeholder={t('admin.zine_quick_title_hint', language)}
          className="h-7 w-56 shrink-0 px-2 text-xs"
          disabled={disabled}
          onBlur={(event) => {
            if (event.target.value !== currentSlot.content) updateSlot(currentSpread.id, currentSlot.id, { content: event.target.value })
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Escape') event.currentTarget.value = currentSlot.content
            if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur()
          }}
        />
      )}
    </div>
  )
}
