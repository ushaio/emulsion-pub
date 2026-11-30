import { useEffect, useId, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { Check, ChevronDown, Info, X } from 'lucide-react'
import { HexColorPicker } from 'react-colorful'
import { isPaletteColor, PALETTE_TOLERANCE_MIN, PALETTE_TOLERANCE_MAX, PALETTE_TOLERANCE_DEFAULT, type PaletteFilter } from '@mo-gallery/image-pipeline/colors'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Slider } from '@/components/ui/slider'
import { HoverTip } from '@/components/ui/HoverTip'
import { cn } from '@/lib/utils'
import './library-palette-filter.css'

const PRESETS = [
  ['#ef4444', '红色', 'Red'], ['#f59e0b', '橙色', 'Orange'],
  ['#facc15', '黄色', 'Yellow'], ['#4ade80', '绿色', 'Green'],
  ['#22d3ee', '青色', 'Cyan'], ['#3b82f6', '蓝色', 'Blue'],
  ['#8b5cf6', '紫色', 'Purple'], ['#ec4899', '粉色', 'Pink'],
  ['#ffffff', '白色', 'White'], ['#171717', '黑色', 'Black'],
] as const

export function LibraryPaletteFilter({ value, onChange, language }: {
  value?: PaletteFilter
  onChange: (value: PaletteFilter | undefined) => void
  language: string
}) {
  const [open, setOpen] = useState(false)
  const [color, setColor] = useState('#22b8cf')
  const [hex, setHex] = useState('#22b8cf')
  const [tolerance, setTolerance] = useState(PALETTE_TOLERANCE_DEFAULT)
  const inputId = useId()
  const location = useLocation()
  const zh = language === 'zh'
  const label = zh ? '画面颜色' : 'Image color'
  const valid = isPaletteColor(hex)

  useEffect(() => setOpen(false), [location.pathname, location.search])

  const selectColor = (next: string) => {
    setColor(next)
    setHex(next)
  }

  const changeOpen = (next: boolean) => {
    if (next) {
      selectColor(value?.color ?? '#22b8cf')
      setTolerance(value?.tolerance ?? PALETTE_TOLERANCE_DEFAULT)
    }
    setOpen(next)
  }

  return (
    <div className="flex shrink-0 items-center gap-1">
      <Popover open={open} onOpenChange={changeOpen}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" size="sm"
            className={cn('h-8 gap-1.5 rounded-lg border-input bg-input/40 px-2 text-muted-foreground dark:bg-input/30', value && 'border-primary/50 text-foreground')}
            aria-label={value ? `${label}: ${value.color.toUpperCase()}` : label}
            title={label}>
            <span aria-hidden="true" className={cn('library-palette-indicator', !value && 'library-palette-spectrum')}
              style={value ? { background: value.color } : undefined} />
            <ChevronDown aria-hidden="true" className="size-3" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" sideOffset={6} collisionPadding={12} instantClose
          scrollable scrollContentClassName="space-y-2 p-2.5"
          className="library-palette-panel max-h-[var(--radix-popover-content-available-height)] w-72 max-w-[calc(100vw-24px)] rounded-xl p-0" aria-label={label}>
          <form className="flex items-center gap-2" onSubmit={(event) => {
            event.preventDefault()
            if (!valid) return
            onChange({ color: hex.toLowerCase(), tolerance })
            setOpen(false)
          }}>
            <span aria-hidden="true" className="size-7 shrink-0 rounded-md border border-foreground/15 [forced-color-adjust:none]" style={{ backgroundColor: color }} />
            <label htmlFor={inputId} className="sr-only">{zh ? 'HEX 颜色值' : 'HEX color'}</label>
            <Input id={inputId} value={hex.toUpperCase()} spellCheck={false} maxLength={7}
              aria-invalid={!valid} aria-describedby={!valid ? `${inputId}-error` : undefined}
              className="h-7 min-w-0 flex-1 rounded-md bg-transparent font-mono text-xs md:text-xs"
              onChange={(event) => {
                const next = event.target.value
                setHex(next)
                if (isPaletteColor(next)) setColor(next)
              }} />
            <Button type="submit" size="sm" disabled={!valid} className="h-7 rounded-md px-2.5 text-xs">{zh ? '应用' : 'Apply'}</Button>
          </form>
          {!valid && <p id={`${inputId}-error`} className="text-xs text-destructive">{zh ? '请输入 # 和六位十六进制颜色值' : 'Enter # followed by six hexadecimal digits'}</p>}
          <HexColorPicker className="library-palette-picker" color={color} onChange={selectColor} />
          <div className="flex items-center justify-between" role="group" aria-label={zh ? '快捷颜色' : 'Quick colors'}>
            {PRESETS.map(([preset, name, english]) => (
              <Button key={preset} type="button" variant="ghost" size="icon"
                aria-label={zh ? name : english} aria-pressed={color.toLowerCase() === preset}
                title={zh ? name : english}
                className="relative size-6 rounded-full p-0.5 focus-visible:outline-2 focus-visible:outline-offset-2"
                onClick={() => selectColor(preset)}>
                <span className="size-5 rounded-full border border-foreground/15 [forced-color-adjust:none]" style={{ backgroundColor: preset }} />
                {color.toLowerCase() === preset && <Check aria-hidden="true" className="absolute size-3.5 rounded-full bg-background p-0.5 text-foreground" />}
              </Button>
            ))}
          </div>
          <div className="flex items-center gap-2.5 border-t border-border/60 pt-2">
            <HoverTip align="start" content={zh ? '数值越小，颜色匹配越精确；数值越大，匹配范围越宽泛。' : 'Lower values match colors more precisely; higher values include a broader range.'}>
              <Button type="button" variant="ghost" size="none" className="h-6 shrink-0 gap-1 rounded px-0 text-xs font-normal text-muted-foreground">
                <span id={`${inputId}-range-label`}>{zh ? '近似范围' : 'Similarity'}</span>
                <Info aria-hidden="true" className="size-3" />
              </Button>
            </HoverTip>
            <Slider value={[tolerance]} onValueChange={([next]) => setTolerance(next)}
              min={PALETTE_TOLERANCE_MIN} max={PALETTE_TOLERANCE_MAX} step={1}
              aria-label={zh ? '近似范围' : 'Similarity range'} className="library-palette-range min-w-0 flex-1" />
            <span className="w-6 shrink-0 text-right text-xs tabular-nums text-foreground">{tolerance}</span>
          </div>
        </PopoverContent>
      </Popover>
      {value && <Button type="button" variant="ghost" size="icon" className="size-7" aria-label={zh ? '清除颜色筛选' : 'Clear color filter'} onClick={() => onChange(undefined)}>
        <X aria-hidden="true" className="size-3.5" />
      </Button>}
    </div>
  )
}
