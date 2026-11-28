import { ScrollArea } from '@/components/ui/scroll-area'
import { useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Skeleton } from './Skeleton'
import { HoverTip } from '@/components/ui/HoverTip'
import { Button } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import type { Locale } from '@/lib/i18n'
import { buildWorkbenchHandoffUrl } from '@/lib/ai-assistant/chat/handoff'

const DAY_MS = 86_400_000
const LEVEL_COLORS = [
  'bg-[#ebedf0] [.dark_&]:bg-[#202520]',
  'bg-[#9be9a8] [.dark_&]:bg-[#0e4429]',
  'bg-[#40c463] [.dark_&]:bg-[#006d32]',
  'bg-[#30a14e] [.dark_&]:bg-[#26a641]',
  'bg-[#216e39] [.dark_&]:bg-[#39d353]',
]
/** Nova 的 ghost 按钮自带 `hover:bg-muted`，会让热力格在悬停时丢掉填充色；
 *  这里补一份同色 hover 规则（同名 utility 由 tailwind-merge 顶掉默认值）。 */
const LEVEL_HOVER_COLORS = [
  'hover:bg-[#ebedf0] [.dark_&]:hover:bg-[#202520]',
  'hover:bg-[#9be9a8] [.dark_&]:hover:bg-[#0e4429]',
  'hover:bg-[#40c463] [.dark_&]:hover:bg-[#006d32]',
  'hover:bg-[#30a14e] [.dark_&]:hover:bg-[#26a641]',
  'hover:bg-[#216e39] [.dark_&]:hover:bg-[#39d353]',
]

interface HomePhotoActivityProps {
  /** 活动图年份（由首页的年份选择决定）。 */
  year: number
  /** 逐日上传数；undefined 表示尚未加载。 */
  dailyPhotos?: Array<{ date: string; count: number }>
  loading: boolean
  language: Locale
}

export function HomePhotoActivity({ year, dailyPhotos, loading, language }: HomePhotoActivityProps) {
  const navigate = useNavigate()
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const [focusedDay, setFocusedDay] = useState<number | null>(null)
  const today = new Date().toISOString().slice(0, 10)
  const ready = !loading && Array.isArray(dailyPhotos)
  const locale = language === 'zh' ? 'zh-CN' : 'en-US'

  const calendar = useMemo(() => {
    const start = Date.UTC(year, 0, 1)
    const dayCount = (Date.UTC(year + 1, 0, 1) - start) / DAY_MS
    const offset = new Date(start).getUTCDay()
    const counts = new Map(dailyPhotos?.map(day => [day.date, day.count]) ?? [])
    const days = Array.from({ length: dayCount }, (_, index) => {
      const date = new Date(start + index * DAY_MS)
      const key = date.toISOString().slice(0, 10)
      return { date, key, count: counts.get(key) ?? 0 }
    })
    return {
      days,
      offset,
      weeks: Math.ceil((offset + dayCount) / 7),
      peak: Math.max(0, ...days.map(day => day.count)),
      activeDays: days.filter(day => day.count > 0).length,
      total: days.reduce((sum, day) => sum + day.count, 0),
    }
  }, [dailyPhotos, year])

  const lastAvailableDay = calendar.days.reduce((last, day, index) => day.key <= today ? index : last, -1)
  const tabStop = Math.min(focusedDay ?? lastAvailableDay, lastAvailableDay)
  const columns = `repeat(${calendar.weeks}, minmax(0, 1fr))`
  const monthFormatter = new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' })
  const dateFormatter = new Intl.DateTimeFormat(locale, {
    year: 'numeric', month: 'long', day: 'numeric', weekday: 'short', timeZone: 'UTC',
  })

  return (
    <div aria-busy={loading} className="min-w-0 border-y border-border py-4">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
        <div className="flex items-baseline gap-2.5">
          {loading ? <Skeleton className="h-7 w-16" /> : (
            <span className="font-mono text-2xl font-semibold leading-none tabular-nums text-foreground">
              {calendar.total.toLocaleString(locale)}
            </span>
          )}
          <span className="text-xs text-muted-foreground">{t('admin.home_year_uploads', language)}</span>
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-[11px] text-muted-foreground">
          <span>{t('admin.home_year_active_days', language)} <b className="ml-1 font-mono font-medium tabular-nums text-foreground">{ready ? calendar.activeDays : '--'}</b></span>
          <span>{t('admin.home_year_peak', language)} <b className="ml-1 font-mono font-medium tabular-nums text-foreground">{ready ? calendar.peak.toLocaleString(locale) : '--'}</b></span>
        </div>
      </div>

      <ScrollArea className="" contentClassName="pb-1" orientation="horizontal">
        <div className="min-w-[640px]">
          <div className="mb-2 ml-8 grid gap-[3px] text-[10px] leading-4 text-muted-foreground" style={{ gridTemplateColumns: columns }} aria-hidden="true">
            {Array.from({ length: 12 }, (_, month) => {
              const date = new Date(Date.UTC(year, month, 1))
              const dayIndex = (date.getTime() - Date.UTC(year, 0, 1)) / DAY_MS
              return (
                <span key={month} className="whitespace-nowrap" style={{ gridColumn: `${Math.floor((calendar.offset + dayIndex) / 7) + 1} / span 3` }}>
                  {monthFormatter.format(date)}
                </span>
              )
            })}
          </div>
          <div className="flex gap-2">
            <div className="grid w-6 shrink-0 grid-rows-7 gap-[3px] text-[9px] leading-none text-muted-foreground" aria-hidden="true">
              {Array.from({ length: 7 }, (_, weekday) => (
                <span key={weekday} className="flex items-center">
                  {weekday % 2 === 1 && (language === 'zh'
                    ? ['日', '一', '二', '三', '四', '五', '六'][weekday]
                    : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][weekday])}
                </span>
              ))}
            </div>
            <div
              role="group"
              aria-label={t('admin.home_year_calendar', language, { year })}
              className={cn('grid min-w-0 flex-1 grid-flow-col grid-rows-7 gap-[3px]', loading && 'motion-safe:animate-pulse')}
              style={{ gridTemplateColumns: columns }}
            >
              {Array.from({ length: calendar.weeks * 7 }, (_, cellIndex) => {
                const dayIndex = cellIndex - calendar.offset
                const day = calendar.days[dayIndex]
                if (!day) return <span key={cellIndex} className="aspect-square" />
                const future = day.key > today
                const level = day.count > 0 ? Math.max(1, Math.ceil((day.count / Math.max(1, calendar.peak)) * 4)) : 0
                const label = `${dateFormatter.format(day.date)} · ${t('admin.home_year_day_count', language, { n: day.count })}`
                if (!ready || future) return (
                  <span key={cellIndex} className={cn('aspect-square rounded-[3px]', LEVEL_COLORS[0], future && 'opacity-35')} />
                )
                return (
                  <HoverTip key={cellIndex} content={label} maxWidth={240} tipClassName="text-center">
                    {/* 热力气泡：整块填满栅格单元，并自管 roving tabindex 与方向键导航
                        （ref 数组 + tabIndex 由本组件持有），外观交给 LEVEL_COLORS */}
                    <Button
                      ref={element => { buttons.current[dayIndex] = element }}
                      type="button"
                      variant="ghost"
                      tabIndex={dayIndex === tabStop ? 0 : -1}
                      aria-label={label}
                      aria-disabled={day.count === 0}
                      aria-current={day.key === today ? 'date' : undefined}
                      className={cn(
                        'aspect-square h-auto w-full min-w-0 rounded-[3px] border-0 p-0 ring-inset ring-foreground/10 transition-shadow hover:ring-2 hover:ring-foreground/50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring',
                        LEVEL_COLORS[level],
                        LEVEL_HOVER_COLORS[level],
                        day.count > 0 ? 'cursor-pointer' : 'cursor-default',
                        day.key === today && 'ring-1 ring-foreground/50',
                      )}
                      onFocus={() => setFocusedDay(dayIndex)}
                      onKeyDown={event => {
                        const nextDay = {
                          ArrowLeft: dayIndex - 7, ArrowRight: dayIndex + 7,
                          ArrowUp: dayIndex - 1, ArrowDown: dayIndex + 1,
                          Home: 0, End: lastAvailableDay,
                        }[event.key]
                        if (nextDay === undefined) return
                        event.preventDefault()
                        buttons.current[Math.max(0, Math.min(lastAvailableDay, nextDay))]?.focus()
                      }}
                      onClick={() => {
                        if (day.count <= 0) return
                        const query = language === 'zh'
                          ? `请分析上传统计：${day.key}（UTC）上传了 ${day.count} 张照片。仅提供了当日上传数，未提供照片，不得分析画面或推断拍摄内容；请说明统计局限并建议整理计划。`
                          : `Analyze upload statistics: ${day.count} photos uploaded on ${day.key} (UTC). Only the daily count is provided, not photos. Do not analyze imagery or infer photo contents; explain statistical limitations and suggest an organization plan.`
                        navigate(buildWorkbenchHandoffUrl({ prompt: query }))
                      }}
                    />
                  </HoverTip>
                )
              })}
            </div>
          </div>
        </div>
      </ScrollArea>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-5 gap-y-2 text-[10px] text-muted-foreground">
        <span className="min-w-0">
          {!loading && !ready
            ? t('admin.home_year_unavailable', language)
            : ready && calendar.activeDays === 0
              ? t('admin.home_year_empty', language)
              : t('admin.home_year_date_basis', language)}
        </span>
        <div className="flex shrink-0 items-center gap-1" aria-hidden="true">
          <span className="mr-1">{t('admin.home_year_less', language)}</span>
          {LEVEL_COLORS.map(color => <span key={color} className={cn('size-2.5 rounded-[2px]', color)} />)}
          <span className="ml-1">{t('admin.home_year_more', language)}</span>
        </div>
      </div>
    </div>
  )
}
