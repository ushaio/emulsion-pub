/**
 * 选题库：把一次运营的成果从「一张表」变成「可以往下推进的选题」。
 *
 * 两件事必须说清楚，否则这一页会撒谎：
 *  1. 选题的状态（待做/在写/已完成）只存在本机 localStorage，没有云端同步，
 *     换台机器就没了 —— 所以页面上明写「仅本机」。
 *  2. 选题来自「分析 + 精选」，不是模型自由发挥。没有分析就没有卡片，
 *     此时给的是操作引导而不是空白网格。
 */
import { ScrollArea } from '@/components/ui/scroll-area'
import { useMemo, useState } from 'react'
import { ArrowLeft, Copy, Download, FileText, Sparkles } from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { MarkdownView } from '@/components/ui/MarkdownView'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { Spinner } from '@/components/ui/spinner'
import { angleLabel, heatLabel } from '@/lib/ops/analyze'
import { cn } from '@/lib/utils'

import { copyText, downloadText, safeFilename } from './io'
import { AngleChip, HeatBlocks, SectionLabel, WorthMeter } from './parts'
import type { DraftItem, TopicStatus } from './types'
import { topicKey, type OpsWorkspace } from './useOpsWorkspace'

/**
 * 单条选题的 Markdown 片段。
 *
 * 「开始写」这一步还没有跨页传参的通道（编辑器那边没有接运营任务的入口），
 * 所以先给一条能直接粘进编辑器的原料：标题、出处、要点与三项结论。
 * 不复制整篇简报——用户要的通常是其中一条。
 */
function topicMarkdown(item: DraftItem): string {
  const parts = [`## ${item.title || '(无标题)'}`]
  if (item.summary.trim()) parts.push('', item.summary.trim())
  if (item.url) parts.push('', `原文：${item.url}`)

  const metrics = [
    item.analysis?.worth != null ? `值得做 ${Math.round(item.analysis.worth * 100)}%` : '',
    angleLabel(item.analysis?.angle ?? '') ? `角度 ${angleLabel(item.analysis?.angle ?? '')}` : '',
    heatLabel(item.analysis?.heat ?? null) ? `热度 ${heatLabel(item.analysis?.heat ?? null)}` : '',
  ].filter(Boolean)
  if (metrics.length > 0) parts.push('', metrics.join(' · '))

  return parts.join('\n')
}

const STATUS_OPTIONS: { value: TopicStatus; label: string }[] = [
  { value: 'todo', label: '待做' },
  { value: 'writing', label: '在写' },
  { value: 'done', label: '已完成' },
]

type StatusFilter = 'all' | TopicStatus

export function TopicsTab({ workspace }: { workspace: OpsWorkspace }) {
  const { shortlist, topicStatus, setStatus, brief, briefModel, runTitle, stage, busy, setTab, distill, resetDraft } =
    workspace
  const [filter, setFilter] = useState<StatusFilter>('all')

  const counts = useMemo(() => {
    const result: Record<TopicStatus, number> = { todo: 0, writing: 0, done: 0 }
    for (const item of shortlist) {
      const status = topicStatus[topicKey(item)] ?? 'todo'
      result[status] += 1
    }
    return result
  }, [shortlist, topicStatus])

  const visible = useMemo(() => {
    if (filter === 'all') return shortlist
    return shortlist.filter((item) => (topicStatus[topicKey(item)] ?? 'todo') === filter)
  }, [filter, shortlist, topicStatus])

  const handleCopy = async () => {
    const ok = await copyText(brief)
    if (ok) toast.success('简报已复制为 Markdown')
    else toast.error('复制失败：剪贴板不可用，试试「下载」')
  }

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-2"
          style={{ borderColor: 'var(--border)' }}
        >
          <div className="flex items-center gap-2">
            <SectionLabel>本次精选</SectionLabel>
            <span className="text-[10px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
              {shortlist.length} 条 · 待做 {counts.todo} · 在写 {counts.writing} · 完成 {counts.done}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <SegmentedTabs
              value={filter}
              options={[
                { value: 'all', label: '全部' },
                ...STATUS_OPTIONS.map((option) => ({ value: option.value, label: option.label })),
              ]}
              onChange={setFilter}
              size="sm"
              semantic="radio"
              fill={false}
              ariaLabel="按状态筛选选题"
            />
            <Button variant="ghost" size="icon-xs" title="回到热点雷达" aria-label="回到热点雷达" onClick={() => setTab('radar')}>
              <ArrowLeft size={12} />
            </Button>
          </div>
        </div>

        <ScrollArea className="min-h-0 flex-1" contentClassName="p-3" orientation="both">
          {shortlist.length === 0 ? (
            <div className="flex h-full min-h-52 flex-col items-center justify-center gap-2 p-8 text-center">
              <Sparkles size={18} style={{ color: 'var(--muted-foreground)' }} />
              <p className="text-xs font-medium">还没有可推进的选题</p>
              <p className="max-w-sm text-[11px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
                选题来自「值得做 × 热度」的精选结果。先到热点雷达采集并分析，这里会自动出现卡片。
              </p>
              <div className="mt-1 flex gap-1.5">
                <Button variant="outline" size="sm" onClick={() => setTab('radar')}>
                  去热点雷达
                </Button>
                {runTitle ? (
                  <Button variant="ghost" size="sm" onClick={resetDraft}>
                    新建任务
                  </Button>
                ) : null}
              </div>
            </div>
          ) : visible.length === 0 ? (
            <div className="flex h-full min-h-40 flex-col items-center justify-center gap-2 p-6 text-center">
              <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                这个状态下还没有选题。
              </p>
              <Button variant="outline" size="sm" onClick={() => setFilter('all')}>
                看全部
              </Button>
            </div>
          ) : (
            <div className="grid gap-1.5 xl:grid-cols-2">
              {visible.map((item, index) => {
                const key = topicKey(item)
                const status = topicStatus[key] ?? 'todo'
                return (
                  <article
                    key={`${key}-${index}`}
                    className="flex flex-col rounded-lg border px-3 py-2.5"
                    style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}
                  >
                    <div className="flex items-start gap-1.5">
                      <span className="mt-0.5 text-[10px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
                        {String(index + 1).padStart(2, '0')}
                      </span>
                      <h3 className="min-w-0 flex-1 text-[12.5px] font-semibold leading-snug line-clamp-2">
                        {item.title || '(无标题)'}
                      </h3>
                      {item.platform ? (
                        <Badge variant="outline" className="mt-0.5 h-4 shrink-0 rounded-sm px-1.5 text-[9.5px] font-normal">
                          {item.platform}
                        </Badge>
                      ) : null}
                    </div>

                    {item.summary ? (
                      <p
                        className="mt-1 line-clamp-2 text-[11px] leading-relaxed"
                        style={{ color: 'var(--muted-foreground)' }}
                      >
                        {item.summary}
                      </p>
                    ) : null}

                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                      <WorthMeter worth={item.analysis?.worth ?? null} />
                      <AngleChip angle={item.analysis?.angle ?? ''} />
                      <HeatBlocks heat={item.analysis?.heat ?? null} />
                    </div>

                    <div className="mt-2 flex items-center justify-between gap-2 border-t pt-2" style={{ borderColor: 'var(--border)' }}>
                      <SegmentedTabs
                        value={status}
                        options={STATUS_OPTIONS}
                        onChange={(next) => setStatus(key, next)}
                        size="sm"
                        semantic="radio"
                        fill={false}
                        ariaLabel="选题状态"
                      />
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          title="复制这条选题的要点（Markdown）"
                          aria-label="复制这条选题的要点"
                          onClick={async () => {
                            const ok = await copyText(topicMarkdown(item))
                            if (ok) toast.success('选题要点已复制')
                            else toast.error('复制失败：剪贴板不可用')
                          }}
                        >
                          <Copy size={11} />
                        </Button>
                        {item.url ? (
                          <a
                            href={item.url}
                            target="_blank"
                            rel="noreferrer"
                            className="shrink-0 text-[10px] hover:underline"
                            style={{ color: 'var(--muted-foreground)' }}
                          >
                            原文 ↗
                          </a>
                        ) : null}
                      </div>
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </ScrollArea>

        <div
          className="shrink-0 border-t px-4 py-1.5 text-[10px]"
          style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}
        >
          选题状态只记录在本机，换设备或清缓存后不会保留；素材与简报本身也存在本机。
        </div>
      </div>

      {/* 简报 */}
      <aside
        className="flex w-[22rem] shrink-0 flex-col overflow-hidden border-l bg-card xl:w-[26rem]"
        style={{ borderColor: 'var(--border)' }}
        aria-label="选题简报"
      >
        <div
          className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2"
          style={{ borderColor: 'var(--border)' }}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <FileText size={12} style={{ color: 'var(--muted-foreground)' }} />
              <span className="text-[11px] font-semibold">选题简报</span>
              {briefModel ? (
                <span className="truncate text-[9.5px]" style={{ color: 'var(--muted-foreground)' }}>
                  {briefModel}
                </span>
              ) : null}
            </div>
            {runTitle ? (
              <p className="mt-0.5 truncate text-[9.5px]" style={{ color: 'var(--muted-foreground)' }}>
                {runTitle}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              variant="ghost"
              size="icon-xs"
              title="复制 Markdown"
              aria-label="复制 Markdown"
              disabled={!brief}
              onClick={() => void handleCopy()}
            >
              <Copy size={12} />
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              title="下载 .md"
              aria-label="下载 .md"
              disabled={!brief}
              onClick={() => downloadText(safeFilename(runTitle || '选题简报'), brief)}
            >
              <Download size={12} />
            </Button>
          </div>
        </div>

        <ScrollArea className="min-h-0 flex-1" contentClassName="px-4 py-3" orientation="both">
          {brief ? (
            <MarkdownView className="text-xs">{brief}</MarkdownView>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
              <FileText size={16} style={{ color: 'var(--muted-foreground)' }} />
              <p className="text-[11px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
                还没有简报。简报会把精选的 {shortlist.length || 0} 条素材合并同类项，
                写成能直接照着开工的选题（含核心观点与内容结构）。
              </p>
              <Button
                variant="outline"
                size="sm"
                disabled={busy || shortlist.length === 0}
                onClick={() => void distill()}
              >
                {stage === 'distilling' ? <Spinner className="size-[13px]" /> : <Sparkles size={13} />}
                生成简报
              </Button>
            </div>
          )}
        </ScrollArea>

        {brief ? (
          <div
            className={cn('flex shrink-0 items-center gap-1.5 border-t px-3 py-2')}
            style={{ borderColor: 'var(--border)' }}
          >
            <Button variant="outline" size="sm" className="flex-1" disabled={busy} onClick={() => void distill()}>
              {stage === 'distilling' ? <Spinner className="size-[13px]" /> : <Sparkles size={13} />}
              重新生成
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setTab('radar')}>
              回到雷达
            </Button>
          </div>
        ) : null}
      </aside>
    </div>
  )
}
