import { useMemo, useState } from 'react'
import { CalendarDays, Check, ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'

const MONTH_VALUES = Array.from({ length: 12 }, (_, index) => String(index + 1).padStart(2, '0'))

function monthName(month: string): string {
  return new Date(2000, Number(month) - 1, 1).toLocaleDateString([], { month: 'short' })
}

function rangeLabel(value: string, t: (key: string) => string): string {
  if (value === 'all') return t('admin.writing_timeline.all_months')
  return new Date(`${value}-01T12:00:00`).toLocaleDateString([], { year: 'numeric', month: 'long' })
}

/** 时间范围：月份以日历网格呈现，点选即筛，不再用逐月下拉列表。 */
export function WritingMonthPicker({ value, months, onChange, t }: {
  /** `all` 或 `yyyy-MM`。 */
  value: string
  /** 有写作记录的月份（含当前选中项，即使它此刻没有记录）。 */
  months: string[]
  onChange: (value: string) => void
  t: (key: string) => string
}) {
  const available = useMemo(() => new Set(months), [months])
  const years = useMemo(() => {
    const result = new Set(months.map(item => Number(item.slice(0, 4))))
    if (result.size === 0) result.add(new Date().getFullYear())
    return [...result].sort((a, b) => a - b)
  }, [months])
  const fallbackYear = value === 'all'
    ? Number((months[0] ?? `${new Date().getFullYear()}-01`).slice(0, 4))
    : Number(value.slice(0, 4))
  const [open, setOpen] = useState(false)
  const [year, setYear] = useState(fallbackYear)
  const yearIndex = years.indexOf(year)
  const previousYear = yearIndex > 0 ? years[yearIndex - 1] : null
  const nextYear = yearIndex >= 0 && yearIndex < years.length - 1 ? years[yearIndex + 1] : null

  return <Popover open={open} onOpenChange={next => { if (next) setYear(fallbackYear); setOpen(next) }}>
    <PopoverTrigger asChild>
      <Button variant="ghost" size="sm" className="h-7 gap-1.5 px-2 text-xs font-normal text-muted-foreground" aria-label={t('admin.writing_timeline.month')}>
        <CalendarDays />
        <span className="truncate">{rangeLabel(value, t)}</span>
      </Button>
    </PopoverTrigger>
    <PopoverContent align="start" className="w-56 p-2">
      <div className="flex items-center justify-between">
        <Button variant="ghost" size="icon-xs" disabled={previousYear === null} onClick={() => { if (previousYear !== null) setYear(previousYear) }} aria-label={t('admin.writing_timeline.prev_year')}>
          <ChevronLeft />
        </Button>
        <span className="text-xs font-medium tabular-nums">{year}</span>
        <Button variant="ghost" size="icon-xs" disabled={nextYear === null} onClick={() => { if (nextYear !== null) setYear(nextYear) }} aria-label={t('admin.writing_timeline.next_year')}>
          <ChevronRight />
        </Button>
      </div>
      <div className="mt-1 grid grid-cols-4 gap-1">
        {MONTH_VALUES.map(item => {
          const key = `${year}-${item}`
          const active = value === key
          return <Button
            key={key}
            type="button"
            variant={active ? 'secondary' : 'ghost'}
            size="sm"
            disabled={!available.has(key)}
            aria-pressed={active}
            onClick={() => { onChange(key); setOpen(false) }}
            className="h-7 px-0 text-xs"
          >{monthName(item)}</Button>
        })}
      </div>
      <Separator />
      <Button
        variant={value === 'all' ? 'secondary' : 'ghost'}
        size="sm"
        aria-pressed={value === 'all'}
        onClick={() => { onChange('all'); setOpen(false) }}
        className="w-full justify-start px-2 text-xs"
      >
        {value === 'all' ? <Check /> : <CalendarDays />}
        {t('admin.writing_timeline.all_months')}
      </Button>
    </PopoverContent>
  </Popover>
}
