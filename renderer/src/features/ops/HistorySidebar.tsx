/**
 * 左栏：本机历史任务。
 *
 * 保留原位置与原职责（运营成果只存本机 editor-ai.db），但补了三件原先缺的事：
 * 搜索、任务状态标记（有没有简报）、以及底部的任务总量——一份几十条的历史
 * 列表如果只能靠滚动找，等于没有列表。
 */
import { ScrollArea } from '@/components/ui/scroll-area'
import { useMemo, useState } from 'react'
import { FileText, Plus, Search, Trash2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

import { formatWhen } from './format'
import { SectionLabel } from './parts'
import type { OpsWorkspace } from './useOpsWorkspace'

export function HistorySidebar({ workspace }: { workspace: OpsWorkspace }) {
  const [query, setQuery] = useState('')
  const { history, historyError, runId, busy, openRun, deleteRun, resetDraft } = workspace

  const visible = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    if (!keyword) return history
    return history.filter((row) => row.title.toLowerCase().includes(keyword))
  }, [history, query])

  const briefCount = history.filter((row) => row.hasBrief).length

  return (
    <aside
      className="flex w-60 shrink-0 flex-col overflow-hidden border-r bg-card"
      style={{ borderColor: 'var(--border)' }}
      aria-label="历史任务"
    >
      <div className="shrink-0 space-y-2 px-3 pb-2 pt-3">
        <SectionLabel
          action={
            <Button variant="ghost" size="icon-xs" title="新任务（清空当前工作区）" onClick={resetDraft}>
              <Plus size={12} />
            </Button>
          }
        >
          历史任务
        </SectionLabel>
        <div className="relative">
          <Search
            size={11}
            className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2"
            style={{ color: 'var(--muted-foreground)' }}
          />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索任务"
            className="h-7 pl-6 text-[11px]"
          />
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1" contentClassName="pb-2" orientation="both">
        {historyError ? (
          <p className="px-3 py-2 text-[11px]" style={{ color: 'var(--destructive)' }}>
            {historyError}
          </p>
        ) : null}

        {!historyError && visible.length === 0 ? (
          <p className="px-3 py-3 text-[11px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
            {history.length === 0
              ? '还没有历史任务。采集并分析后会自动存到本机。'
              : '没有匹配的任务。'}
          </p>
        ) : null}

        {visible.map((row) => {
          const active = runId === row.id
          return (
            <div
              key={row.id}
              className={cn('group relative flex items-stretch', active ? 'bg-accent' : 'hover:bg-muted/50')}
              style={{ borderBottom: '1px solid var(--border)' }}
            >
              {active ? (
                <span
                  className="absolute inset-y-0 left-0 w-[2px]"
                  style={{ backgroundColor: 'var(--primary)' }}
                />
              ) : null}
              <Button
                type="button"
                variant="ghost"
                onClick={() => void openRun(row.id)}
                disabled={busy}
                className="h-auto min-w-0 flex-1 flex-col items-start gap-0 rounded-none px-3 py-2 text-left font-normal disabled:opacity-60"
                title={`${row.title}\n${formatWhen(row.updatedAt)}`}
              >
                <span className="flex items-center gap-1.5">
                  {row.hasBrief ? (
                    <FileText size={10} className="shrink-0" style={{ color: 'var(--muted-foreground)' }} />
                  ) : null}
                  <span className="truncate text-[11.5px] font-medium">{row.title}</span>
                </span>
                <span className="mt-0.5 block truncate text-[10px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
                  {row.itemCount} 条 · 选 {row.selected} · {formatWhen(row.updatedAt)}
                </span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="mr-1 shrink-0 self-center text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                title="删除这条任务"
                aria-label={`删除任务 ${row.title}`}
                onClick={() => void deleteRun(row.id)}
              >
                <Trash2 className="size-3" />
              </Button>
            </div>
          )
        })}
      </ScrollArea>

      <div
        className="shrink-0 border-t px-3 py-2 text-[10px] tabular-nums"
        style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}
      >
        共 {history.length} 个任务 · {briefCount} 份简报
      </div>
    </aside>
  )
}
