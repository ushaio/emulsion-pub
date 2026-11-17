import { useState } from 'react'
import { BookImage, Loader2 } from 'lucide-react'

import { t } from '@/lib/i18n'
import { CUSTOM_SIZE_MAX_MM, CUSTOM_SIZE_MIN_MM, clampCustomSizeMm, getPageSize, PAGE_SIZES } from '@/lib/zine/layout/page-sizes'
import type { ZineCustomSizeMm, ZinePageOrientation, ZinePageSize } from '@/lib/zine/types'
import { usePreferences } from '@/store/preferences'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'

export interface ZineCreateOptions {
  pageSize: ZinePageSize
  pageOrientation: ZinePageOrientation
  customSizeMm?: ZineCustomSizeMm
}

interface ZineCreateDialogProps {
  open: boolean
  creating: boolean
  onCancel: () => void
  onCreate: (options: ZineCreateOptions) => void
}

const SIZE_ORDER: Array<Exclude<ZinePageSize, 'custom'>> = ['a5', 'b5', 'a4', 'letter', 'square']

// 尺寸 / 方向选项都是「按下态」单选，选中态交给 ToggleGroupItem。
// Radix 同时用 data-state 和 aria-pressed 表达按下态，两套变体都写一遍，保证选中样式唯一确定；
// 其余类名只负责把选项还原成原来的方块 / 长条外观。
const PRESSED =
  'aria-pressed:border-primary aria-pressed:bg-accent aria-pressed:ring-1 aria-pressed:ring-primary data-[state=on]:border-primary data-[state=on]:bg-accent data-[state=on]:ring-1 data-[state=on]:ring-primary'

const SIZE_PILL_CLASS =
  `h-auto flex-col items-start justify-center gap-0 rounded-lg border border-border px-2 py-2 text-left font-normal hover:border-primary hover:bg-transparent ${PRESSED}`

const ORIENTATION_PILL_CLASS =
  `h-auto flex-1 rounded-lg border border-border px-3 py-1.5 text-xs font-medium hover:border-primary hover:bg-transparent ${PRESSED}`

export function ZineCreateDialog({ open, creating, onCancel, onCreate }: ZineCreateDialogProps) {
  const { language } = usePreferences()
  const [pageSize, setPageSize] = useState<ZinePageSize>('a5')
  const [orientation, setOrientation] = useState<ZinePageOrientation>('portrait')
  const [customWidth, setCustomWidth] = useState('148')
  const [customHeight, setCustomHeight] = useState('210')

  if (typeof document === 'undefined') return null

  const customSizeMm = clampCustomSizeMm({ width: Number(customWidth) || 0, height: Number(customHeight) || 0 })
  const preview = getPageSize(pageSize, orientation, customSizeMm)

  function handleCreate() {
    if (creating) return
    onCreate({ pageSize, pageOrientation: orientation, ...(pageSize === 'custom' ? { customSizeMm } : {}) })
  }

  // This dialog is rendered through a body portal while the Zine list page is
  // kept alive by React Activity. Unmount immediately when closed so a hidden
  // page cannot leave an exiting portal (Nova/Radix also portals to body) over
  // the editor route.
  if (!open) return null

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !creating) onCancel()
      }}
    >
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="z-[121] w-full sm:max-w-md gap-0 rounded-xl border border-border bg-background p-6"
      >
        <DialogHeader className="mb-5 flex flex-row items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
            <BookImage size={18} className="text-primary" />
          </div>
          <DialogTitle className="font-serif text-lg font-medium tracking-tight">{t('admin.zine_new', language)}</DialogTitle>
        </DialogHeader>

        <p className="mb-2 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
          {t('admin.zine_page_size', language)}
        </p>
        <ToggleGroup
          type="single"
          value={pageSize}
          onValueChange={(next) => {
            // 单选组允许再次点击取消（值变空串），这里保持「必须选中一个」的原行为
            if (next) setPageSize(next as ZinePageSize)
          }}
          className="grid w-full grid-cols-3 gap-2"
        >
          {SIZE_ORDER.map((size) => {
            const def = PAGE_SIZES[size]
            return (
              <ToggleGroupItem key={size} value={size} className={SIZE_PILL_CLASS}>
                <span className="block text-xs font-medium">{def.label}</span>
                <span className="block text-[10px] text-muted-foreground tabular-nums">
                  {def.widthMm}×{def.heightMm}mm
                </span>
              </ToggleGroupItem>
            )
          })}
          <ToggleGroupItem value="custom" className={SIZE_PILL_CLASS}>
            <span className="block text-xs font-medium">{t('admin.zine_size_custom', language)}</span>
            <span className="block text-[10px] text-muted-foreground tabular-nums">
              {customSizeMm.width}×{customSizeMm.height}mm
            </span>
          </ToggleGroupItem>
        </ToggleGroup>

        {pageSize === 'custom' && (
          <div className="mt-3 flex items-center gap-2">
            {(
              [
                { label: t('admin.zine_custom_width', language), value: customWidth, set: setCustomWidth },
                { label: t('admin.zine_custom_height', language), value: customHeight, set: setCustomHeight },
              ] as const
            ).map((field) => (
              <Label key={field.label} className="flex flex-1 items-center gap-2 text-xs font-normal text-muted-foreground">
                {field.label}
                <Input
                  type="number"
                  min={CUSTOM_SIZE_MIN_MM}
                  max={CUSTOM_SIZE_MAX_MM}
                  value={field.value}
                  onChange={(event) => field.set(event.target.value)}
                  className="w-full min-w-0 bg-transparent px-2 py-1.5 text-xs"
                />
              </Label>
            ))}
          </div>
        )}

        <p className="mb-2 mt-4 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
          {t('admin.zine_orientation', language)}
        </p>
        <ToggleGroup
          type="single"
          value={orientation}
          onValueChange={(next) => {
            if (next) setOrientation(next as ZinePageOrientation)
          }}
          className="flex w-full gap-2"
        >
          {(['portrait', 'landscape'] as const).map((value) => (
            <ToggleGroupItem key={value} value={value} className={ORIENTATION_PILL_CLASS}>
              {t(value === 'portrait' ? 'admin.zine_orientation_portrait' : 'admin.zine_orientation_landscape', language)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>

        <p className="mt-3 text-[11px] text-muted-foreground tabular-nums">
          {t('admin.zine_create_preview', language, { width: preview.widthMm, height: preview.heightMm })}
        </p>

        <div className="mt-5 flex gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={onCancel}
            disabled={creating}
            className="flex-1 px-3 py-2 text-xs font-medium"
          >
            {t('common.cancel', language)}
          </Button>
          <Button
            type="button"
            onClick={handleCreate}
            disabled={creating}
            className="flex flex-1 items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold disabled:cursor-wait"
          >
            {creating && <Loader2 size={13} className="animate-spin" />}
            {t('admin.zine_create', language)}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
