/**
 * 内容日历：把精选选题排到具体某一天。
 *
 * 数据落在本地 editor-ai.db 的 `OpsPlan` 表（`services/ops_plan.go`）——排期是
 * 「我打算哪天发」的个人安排，与官网账号数据不是一类东西，没有必要为它加一套
 * 云端接口；也让「关掉网络照样能排」成立。
 *
 * 三条交互是这个页面存在的理由：
 *  1. 从「待排期」里点一条 → 排到当前选中的那天；
 *  2. 把日历上的排期卡拖到另一天 → 直接改期（不必进弹层）；
 *  3. 勾完成 → 那天的那条从实心变成灰线。
 *
 * 刻意不把「写作进度」（选题库的待做/在写/已完成）搬进来：写没写和哪天发是两件事，
 * 合成一个状态迟早会出现「显示已完成、但今天还要发」的矛盾。
 */
import { ScrollArea } from '@/components/ui/scroll-area'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { DragEvent } from 'react'
import {
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Link2,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { getErrorMessage } from '@/lib/session/auth-errors'
import { cn } from '@/lib/utils'
import type { OpsPlanDTO, OpsPlanInput } from '@/types/service-models'

import { formatDay, isSameDay, toDateKey } from './format'
import { AngleChip, WorthMeter } from './parts'
import { desktopPlanStore, type OpsPlanStore } from './plan-store'
import type { DraftItem } from './types'
import type { OpsWorkspace } from './useOpsWorkspace'

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']
const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

/** 弹层里的草稿：新建时没有 id，编辑时带着原 id。 */
interface PlanDraft {
  id?: string
  runId?: string
  title: string
  url?: string
  platform?: string
  planDate: string
  note: string
  done: boolean
}

function monthPrefix(date: Date): string {
  return `${date.getFullYear()}-${`${date.getMonth() + 1}`.padStart(2, '0')}`
}

function weekdayLabel(dateKey: string): string {
  const parsed = new Date(`${dateKey}T00:00:00`)
  return Number.isNaN(parsed.getTime()) ? '' : WEEKDAY_LABELS[parsed.getDay()]
}

function toInput(plan: OpsPlanDTO, patch: Partial<OpsPlanInput> = {}): OpsPlanInput {
  return {
    id: plan.id,
    runId: plan.runId,
    title: plan.title,
    url: plan.url,
    platform: plan.platform,
    planDate: plan.planDate,
    note: plan.note,
    done: plan.done,
    ...patch,
  }
}

export function CalendarTab({
  workspace,
  store = desktopPlanStore,
}: {
  workspace: OpsWorkspace
  /** 默认走本地 editor-ai.db；离线预览会传一个内存实现。 */
  store?: OpsPlanStore
}) {
  const { shortlist, runId, setTab } = workspace
  const today = useMemo(() => new Date(), [])

  const [cursor, setCursor] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1))
  const [selected, setSelected] = useState(() => toDateKey(today))
  const [plans, setPlans] = useState<OpsPlanDTO[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<PlanDraft | null>(null)
  const [saving, setSaving] = useState(false)
  const [dragging, setDragging] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const rows = await store.list()
      setPlans(rows)
      setError('')
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setLoading(false)
    }
  }, [store])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const cells = useMemo(() => {
    const year = cursor.getFullYear()
    const month = cursor.getMonth()
    const first = new Date(year, month, 1)
    // 周一作为一周的第一天：中文运营日历的习惯，周日放最后。
    const offset = (first.getDay() + 6) % 7
    const total = new Date(year, month + 1, 0).getDate()
    const list: (Date | null)[] = []
    for (let index = 0; index < offset; index += 1) list.push(null)
    for (let day = 1; day <= total; day += 1) list.push(new Date(year, month, day))
    while (list.length % 7 !== 0) list.push(null)
    return list
  }, [cursor])

  const byDate = useMemo(() => {
    const map = new Map<string, OpsPlanDTO[]>()
    for (const plan of plans) {
      const bucket = map.get(plan.planDate)
      if (bucket) bucket.push(plan)
      else map.set(plan.planDate, [plan])
    }
    return map
  }, [plans])

  // 6 行的月份每格更矮：硬塞 3 条会把第三条裁掉一半，不如少显示一条并标 +N。
  const maxPerDay = cells.length / 7 >= 6 ? 2 : 3

  const selectedPlans = byDate.get(selected) ?? []

  const monthPlans = useMemo(() => {
    const prefix = monthPrefix(cursor)
    return plans.filter((plan) => plan.planDate.startsWith(prefix))
  }, [cursor, plans])
  const monthDone = monthPlans.filter((plan) => plan.done).length

  /** 已经排过期的选题（按链接认；没有链接的按标题）。用于在待排期列表里做标记。 */
  const scheduledKeys = useMemo(() => {
    const keys = new Set<string>()
    for (const plan of plans) {
      if (plan.url) keys.add(plan.url)
      else keys.add(plan.title)
    }
    return keys
  }, [plans])

  const shiftMonth = (delta: number) => {
    setCursor((current) => new Date(current.getFullYear(), current.getMonth() + delta, 1))
  }

  const openNew = (date: string, seed?: DraftItem) => {
    const parsed = new Date(`${date}T00:00:00`)
    const fallback = Number.isNaN(parsed.getTime()) ? toDateKey(today) : date
    setDraft({
      runId: runId ?? undefined,
      title: seed?.title ?? '',
      url: seed?.url || undefined,
      platform: seed?.platform || undefined,
      planDate: fallback,
      note: '',
      done: false,
    })
  }

  const openEdit = (plan: OpsPlanDTO) => {
    setDraft({
      id: plan.id,
      runId: plan.runId,
      title: plan.title,
      url: plan.url,
      platform: plan.platform,
      planDate: plan.planDate,
      note: plan.note ?? '',
      done: plan.done,
    })
  }

  const save = async () => {
    if (!draft) return
    const title = draft.title.trim()
    if (!title) {
      toast.error('给排期写个标题，日历上才有东西可看')
      return
    }
    // 日期输入被清空时 value 是空串：与其等宿主报「日期不能为空」，不如在这里拦住。
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.planDate)) {
      toast.error('选一个发布日期')
      return
    }
    setSaving(true)
    try {
      await store.save({
        id: draft.id,
        runId: draft.runId,
        title,
        url: draft.url,
        platform: draft.platform,
        planDate: draft.planDate,
        note: draft.note.trim() || undefined,
        done: draft.done,
      })
      await refresh()
      setSelected(draft.planDate)
      setDraft(null)
      toast.success(draft.id ? '排期已更新' : `已排到 ${draft.planDate}`)
    } catch (cause) {
      toast.error(`保存排期失败：${getErrorMessage(cause)}`)
    } finally {
      setSaving(false)
    }
  }

  const remove = async (id: string) => {
    try {
      await store.remove(id)
      await refresh()
      setDraft(null)
      toast.success('排期已删除')
    } catch (cause) {
      toast.error(`删除失败：${getErrorMessage(cause)}`)
    }
  }

  /** 拖动改期：只改日期，其余字段原样回传（备注、完成状态不该因为挪一天就丢）。 */
  const movePlan = async (id: string, date: string) => {
    const plan = plans.find((row) => row.id === id)
    if (!plan || plan.planDate === date) return
    try {
      await store.save(toInput(plan, { planDate: date }))
      await refresh()
      setSelected(date)
      toast.success(`已改到 ${date}`)
    } catch (cause) {
      toast.error(`改期失败：${getErrorMessage(cause)}`)
    }
  }

  const toggleDone = async (plan: OpsPlanDTO) => {
    try {
      await store.save(toInput(plan, { done: !plan.done }))
      await refresh()
    } catch (cause) {
      toast.error(`更新状态失败：${getErrorMessage(cause)}`)
    }
  }

  const dropTo = (event: DragEvent<HTMLDivElement>, date: string) => {
    event.preventDefault()
    const id = event.dataTransfer.getData('text/plain') || dragging
    setDragging(null)
    if (id) void movePlan(id, date)
  }

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-2"
          style={{ borderColor: 'var(--border)' }}
        >
          <div className="flex items-center gap-1.5">
            <CalendarDays size={13} style={{ color: 'var(--muted-foreground)' }} />
            <span className="text-xs font-semibold tabular-nums">
              {cursor.getFullYear()} 年 {cursor.getMonth() + 1} 月
            </span>
            <Button variant="ghost" size="icon-xs" onClick={() => shiftMonth(-1)} aria-label="上个月">
              <ChevronLeft size={12} />
            </Button>
            <Button variant="ghost" size="icon-xs" onClick={() => shiftMonth(1)} aria-label="下个月">
              <ChevronRight size={12} />
            </Button>
            <Button
              variant="ghost"
              size="xs"
              className="h-6 text-[10px]"
              onClick={() => {
                const now = new Date()
                setCursor(new Date(now.getFullYear(), now.getMonth(), 1))
                setSelected(toDateKey(now))
              }}
            >
              今天
            </Button>
            <span className="ml-1 text-[10px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
              本月 {monthPlans.length} 条 · 已发布 {monthDone}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon-xs"
              title="重新读取排期"
              aria-label="重新读取排期"
              onClick={() => void refresh()}
            >
              <RefreshCw size={12} />
            </Button>
            <Button variant="outline" size="sm" onClick={() => openNew(selected)}>
              <Plus size={12} />
              新建排期
            </Button>
          </div>
        </div>

        {error ? (
          <p className="px-4 py-2 text-[11px]" style={{ color: 'var(--destructive)' }}>
            {error}
          </p>
        ) : null}

        <div className="flex min-h-0 flex-1 flex-col p-4">
          <div
            className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}
          >
            <div
              className="grid shrink-0 grid-cols-7 border-b text-center text-[10px] font-medium"
              style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}
            >
              {WEEKDAYS.map((day, index) => (
                <div
                  key={day}
                  className="py-1.5"
                  style={{ borderLeft: index === 0 ? undefined : '1px solid var(--border)' }}
                >
                  周{day}
                </div>
              ))}
            </div>

            {/* 行高按当前月的周数均分容器：5 行与 6 行的月份都填满，不在底部留半屏空白。 */}
            <div
              className="grid min-h-0 flex-1 grid-cols-7"
              style={{ gridTemplateRows: `repeat(${cells.length / 7}, minmax(0, 1fr))` }}
            >
              {cells.map((date, index) => {
                if (!date) {
                  return (
                    <div
                      key={`empty-${index}`}
                      className="min-h-0"
                      style={{
                        borderTop: index >= 7 ? '1px solid var(--border)' : undefined,
                        borderLeft: index % 7 === 0 ? undefined : '1px solid var(--border)',
                        backgroundColor: 'color-mix(in srgb, var(--muted) 35%, transparent)',
                      }}
                    />
                  )
                }
                const key = toDateKey(date)
                const isToday = isSameDay(date, today)
                const isSelected = selected === key
                const dayPlans = byDate.get(key) ?? []
                return (
                  <div
                    key={key}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelected(key)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        setSelected(key)
                      }
                    }}
                    onDragOver={(event) => {
                      event.preventDefault()
                      event.dataTransfer.dropEffect = 'move'
                    }}
                    onDrop={(event) => dropTo(event, key)}
                    className={cn(
                      'min-h-0 cursor-pointer overflow-hidden p-1 text-left transition-colors',
                      dragging ? 'hover:bg-accent' : 'hover:bg-muted/40',
                    )}
                    style={{
                      borderTop: index >= 7 ? '1px solid var(--border)' : undefined,
                      borderLeft: index % 7 === 0 ? undefined : '1px solid var(--border)',
                      backgroundColor: isSelected ? 'var(--accent)' : undefined,
                    }}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className={cn(
                          'flex size-5 items-center justify-center rounded-full text-[10px] tabular-nums',
                          isToday ? 'font-semibold' : '',
                        )}
                        style={
                          isToday
                            ? { backgroundColor: 'var(--primary)', color: 'var(--primary-foreground)' }
                            : { color: 'var(--muted-foreground)' }
                        }
                      >
                        {date.getDate()}
                      </span>
                      {dayPlans.length > 0 ? (
                        <span className="text-[9px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
                          {dayPlans.length}
                        </span>
                      ) : null}
                    </div>

                    <div className="mt-0.5 flex flex-col gap-0.5">
                      {dayPlans.slice(0, maxPerDay).map((plan) => (
                        // 保留原生 button：这里是 HTML5 拖拽源（draggable + onDragStart），
                        // 换成 Button 会让 dragstart 的 dataTransfer 失效。
                        <button
                          key={plan.id}
                          type="button"
                          draggable
                          onDragStart={(event) => {
                            event.dataTransfer.setData('text/plain', plan.id)
                            event.dataTransfer.effectAllowed = 'move'
                            setDragging(plan.id)
                          }}
                          onDragEnd={() => setDragging(null)}
                          onClick={(event) => {
                            // 点卡片是「看这条」，不是「选中这天」：冒泡会把选中态挪走。
                            event.stopPropagation()
                            openEdit(plan)
                          }}
                          className={cn(
                            'w-full truncate rounded-[3px] px-1 py-1 text-left text-[11px] leading-tight',
                            plan.done ? 'line-through opacity-60' : '',
                          )}
                          style={{
                            borderLeft: `2px solid ${plan.done ? 'var(--muted-foreground)' : 'var(--primary)'}`,
                            backgroundColor: plan.done
                              ? 'color-mix(in srgb, var(--muted) 75%, transparent)'
                              : 'color-mix(in srgb, var(--primary) 10%, transparent)',
                          }}
                          title={`${plan.title}${plan.note ? ` · ${plan.note}` : ''}`}
                        >
                          {plan.title}
                        </button>
                      ))}
                      {dayPlans.length > maxPerDay ? (
                        <span className="px-1 text-[9px]" style={{ color: 'var(--muted-foreground)' }}>
                          +{dayPlans.length - maxPerDay} 条
                        </span>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      </div>

      {/* 右栏：选中那天的排期 + 待排期 */}
      <aside
        className="flex w-72 shrink-0 flex-col overflow-hidden border-l bg-card"
        style={{ borderColor: 'var(--border)' }}
        aria-label="排期与待排期选题"
      >
        <div className="shrink-0 border-b px-3 py-2" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold tabular-nums">
              {selected} {weekdayLabel(selected)}
            </span>
            <Button variant="ghost" size="icon-xs" title="在这天新建排期" onClick={() => openNew(selected)}>
              <Plus size={12} />
            </Button>
          </div>
          <span className="text-[9.5px]" style={{ color: 'var(--muted-foreground)' }}>
            {selectedPlans.length > 0
              ? `${selectedPlans.length} 条排期 · 已发布 ${selectedPlans.filter((plan) => plan.done).length}`
              : '这一天还没有排期'}
          </span>
        </div>

        <ScrollArea className="min-h-0 flex-1" orientation="both">
          {loading ? (
            <div className="flex items-center justify-center py-6">
              <Spinner className="size-4" />
            </div>
          ) : null}

          {selectedPlans.map((plan) => (
            <div
              key={plan.id}
              className="group border-b px-3 py-2"
              style={{ borderColor: 'var(--border)' }}
            >
              <div className="flex items-start gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="icon-xs"
                  onClick={() => void toggleDone(plan)}
                  className="mt-0.5 size-4 shrink-0 rounded-[3px] p-0"
                  style={{
                    borderColor: plan.done ? 'var(--primary)' : 'var(--border)',
                    backgroundColor: plan.done ? 'var(--primary)' : 'transparent',
                    color: 'var(--primary-foreground)',
                  }}
                  title={plan.done ? '标记为未发布' : '标记为已发布'}
                  aria-label={plan.done ? '标记为未发布' : '标记为已发布'}
                >
                  {plan.done ? <Check size={10} /> : null}
                </Button>
                <div className="min-w-0 flex-1">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => openEdit(plan)}
                    className={cn(
                      'block h-auto w-full justify-start px-0 py-0 text-left text-[11.5px] font-medium leading-snug hover:bg-transparent',
                      plan.done ? 'line-through opacity-60' : '',
                    )}
                  >
                    {plan.title}
                  </Button>
                  {plan.note ? (
                    <p className="mt-0.5 line-clamp-2 text-[10px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
                      {plan.note}
                    </p>
                  ) : null}
                  <div className="mt-1 flex items-center gap-1.5 text-[9.5px]" style={{ color: 'var(--muted-foreground)' }}>
                    {plan.platform ? <span>{plan.platform}</span> : null}
                    {plan.url ? (
                      <a href={plan.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 hover:underline">
                        <Link2 size={9} />
                        原文
                      </a>
                    ) : null}
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100"
                  title="删除排期"
                  aria-label="删除排期"
                  onClick={() => void remove(plan.id)}
                >
                  <Trash2 size={11} />
                </Button>
              </div>
            </div>
          ))}

          <div className="border-t px-3 pb-1 pt-2" style={{ borderColor: 'var(--border)' }}>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-[0.18em]" style={{ color: 'var(--muted-foreground)' }}>
                待排期
              </span>
              <Badge variant="secondary" className="h-4 rounded-sm px-1.5 text-[9.5px] font-normal tabular-nums">
                {shortlist.length}
              </Badge>
            </div>
          </div>

          {shortlist.length === 0 ? (
            <div className="px-3 py-3">
              <p className="text-[10.5px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
                当前任务还没有精选选题。到热点雷达做一次分析，值得做的条目会出现在这里。
              </p>
              <Button variant="outline" size="sm" className="mt-2" onClick={() => setTab('radar')}>
                去热点雷达
              </Button>
            </div>
          ) : (
            shortlist.map((item, index) => {
              const key = item.url || item.title
              const scheduled = scheduledKeys.has(key)
              return (
                <div
                  key={`${key}-${index}`}
                  className="group border-b px-3 py-2"
                  style={{ borderColor: 'var(--border)' }}
                >
                  <div className="flex items-start gap-1.5">
                    <span className="mt-0.5 text-[9px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="line-clamp-2 text-[11px] font-medium leading-snug">{item.title || '(无标题)'}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                        <WorthMeter worth={item.analysis?.worth ?? null} />
                        <AngleChip angle={item.analysis?.angle ?? ''} />
                        {scheduled ? (
                          <span className="text-[9px]" style={{ color: 'var(--muted-foreground)' }}>
                            已排过
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>
                  <div className="mt-1 flex items-center justify-between">
                    <span className="text-[9px]" style={{ color: 'var(--muted-foreground)' }}>
                      {item.platform || '未标注平台'}
                    </span>
                    <Button
                      variant="ghost"
                      size="xs"
                      className="h-5 px-1.5 text-[10px] opacity-60 group-hover:opacity-100"
                      onClick={() => openNew(selected, item)}
                    >
                      排到 {formatDay(selected)}
                    </Button>
                  </div>
                </div>
              )
            })
          )}
        </ScrollArea>
      </aside>

      <Dialog
        open={draft !== null}
        onOpenChange={(open) => {
          if (!open) setDraft(null)
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{draft?.id ? '编辑排期' : '新建排期'}</DialogTitle>
            <DialogDescription>排期只存在这台电脑上，不上传官网。</DialogDescription>
          </DialogHeader>

          {draft ? (
            <div className="space-y-3">
              <label className="block">
                <span className="mb-1 block text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                  标题
                </span>
                <Input
                  value={draft.title}
                  onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                  placeholder="这条排期要发什么"
                  autoFocus
                />
              </label>

              <label className="block">
                <span className="mb-1 block text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                  日期
                </span>
                <Input
                  type="date"
                  value={draft.planDate}
                  onChange={(event) => setDraft({ ...draft, planDate: event.target.value })}
                />
              </label>

              <label className="block">
                <span className="mb-1 block text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                  备注（可选）
                </span>
                <Textarea
                  className="min-h-16 text-[12px]"
                  value={draft.note}
                  onChange={(event) => setDraft({ ...draft, note: event.target.value })}
                  placeholder="配图、发布平台、要补的素材…"
                />
              </label>

              {draft.url || draft.platform ? (
                <div className="flex items-center gap-2 text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
                  {draft.platform ? <span>{draft.platform}</span> : null}
                  {draft.url ? (
                    <a href={draft.url} target="_blank" rel="noreferrer" className="inline-flex min-w-0 items-center gap-0.5 hover:underline">
                      <Link2 size={9} />
                      <span className="truncate">{draft.url}</span>
                    </a>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          <DialogFooter className="gap-2">
            {draft?.id ? (
              <Button
                variant="ghost"
                className="mr-auto text-destructive"
                disabled={saving}
                onClick={() => draft.id && void remove(draft.id)}
              >
                删除
              </Button>
            ) : null}
            <Button variant="outline" disabled={saving} onClick={() => setDraft(null)}>
              取消
            </Button>
            <Button disabled={saving} onClick={() => void save()}>
              {saving ? <Spinner className="size-[13px]" /> : null}
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
