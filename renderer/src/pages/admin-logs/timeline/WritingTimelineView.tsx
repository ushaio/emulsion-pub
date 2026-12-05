import { useEffect, useMemo, useRef, useState } from 'react'
import { History, LoaderCircle, RefreshCw, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { ArticleActionsMenuItems } from '@/pages/admin-logs/shared/ArticleActionsMenu'
import { DraftArticleHoverPreview, type DraftArticleHoverPreviewHandle } from '@/pages/admin-logs/drafts/DraftArticleHoverPreview'
import { WritingMonthPicker } from './WritingMonthPicker'
import { buildWritingTimeline, type WritingTimelineDocument, type WritingTimelineEntry } from './writing-timeline'
import './writing-timeline.css'

export function WritingTimelineView({ documents, loading, selectedDraftId, onOpenArticle, onRefresh, t }: {
  documents: WritingTimelineDocument[]
  loading: boolean
  selectedDraftId: string | null
  onOpenArticle: (key: string) => void
  onRefresh: () => void
  t: (key: string) => string
}) {
  const [query, setQuery] = useState('')
  const [month, setMonth] = useState('all')
  /** 时间线的分段粒度：按月分段或按年分段。 */
  const [scale, setScale] = useState<'month' | 'year'>('month')
  const [limit, setLimit] = useState(60)
  const viewport = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const previewRef = useRef<DraftArticleHoverPreviewHandle | null>(null)
  const entries = useMemo(() => buildWritingTimeline(documents), [documents])
  const months = useMemo(() => [...new Set([
    ...entries.filter(entry => entry.createdAt !== null).map(entry => entry.day.slice(0, 7)),
    ...(month === 'all' ? [] : [month]),
  ])].sort((a, b) => b.localeCompare(a)), [entries, month])
  const filtered = useMemo(() => {
    const search = query.trim().toLocaleLowerCase()
    return entries.filter(entry => (month === 'all' || entry.day.startsWith(month)) && (!search || entry.document.title.toLocaleLowerCase().includes(search)))
  }, [entries, month, query])
  const groups = useMemo(() => {
    const result: { key: string; date: number | null; items: WritingTimelineEntry[] }[] = []
    for (const entry of filtered.slice(0, limit)) {
      const key = entry.createdAt === null
        ? 'unknown'
        : scale === 'year' ? entry.day.slice(0, 4) : entry.day.slice(0, 7)
      const last = result[result.length - 1]
      if (last?.key === key) last.items.push(entry)
      else result.push({ key, date: entry.createdAt, items: [entry] })
    }
    return result
  }, [filtered, limit, scale])
  const articleCount = new Set(filtered.map(entry => entry.document.key)).size
  const dayCount = new Set(filtered.filter(entry => entry.createdAt !== null).map(entry => entry.day)).size
  const summary = t('admin.writing_timeline.summary').replace('{articles}', String(articleCount)).replace('{days}', String(dayCount))
  const resetList = () => { setLimit(60); viewport.current?.scrollTo({ top: 0 }) }
  const groupLabel = (date: number) => scale === 'year'
    ? new Date(date).toLocaleDateString([], { year: 'numeric' })
    : new Date(date).toLocaleDateString([], { year: 'numeric', month: 'long' })
  const entryStamp = (at: number) => scale === 'year'
    ? new Date(at).toLocaleDateString([], { month: 'short' })
    : new Date(at).toLocaleDateString([], { month: 'numeric', day: 'numeric' })
  // 悬浮预览卡与「文章」视图同一份：标题、封面、保存时间、照片数与发布状态。
  const previewArticle = (entry: WritingTimelineEntry) => ({
    key: entry.document.key,
    title: entry.document.title,
    savedAt: entry.document.savedAt,
    photoCount: entry.document.photoCount,
    coverUrl: entry.document.coverUrl,
    coverStyle: entry.document.coverStyle,
    status: entry.document.status,
    onOpen: () => onOpenArticle(entry.document.key),
  })

  useEffect(() => {
    previewRef.current?.close()
  }, [documents, query, month, limit, scale])

  return <div ref={rootRef} className="writing-timeline flex min-h-0 flex-1 flex-col">
    <header className="writing-timeline-toolbar">
      <div className="writing-timeline-filters">
        <div className="relative min-w-0 flex-1">
          <Search size={14} aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input value={query} onChange={event => { setQuery(event.target.value); resetList() }} placeholder={t('admin.writing_timeline.search')} aria-label={t('admin.writing_timeline.search')} className="h-8 pl-8 pr-7 text-xs" />
          {query && <Button variant="ghost" size="icon-xs" className="absolute right-0.5 top-1 size-6" aria-label={t('admin.clear_filters')} onClick={() => { setQuery(''); resetList() }}><X /></Button>}
        </div>
        <Button variant="ghost" size="icon" onClick={onRefresh} disabled={loading} aria-label={t('common.refresh')}><RefreshCw className={loading ? 'animate-spin' : ''} /></Button>
      </div>
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <WritingMonthPicker value={month} months={months} onChange={value => { setMonth(value); resetList() }} t={t} />
          <SegmentedTabs
            value={scale}
            onChange={value => { setScale(value); resetList() }}
            size="sm"
            semantic="radio"
            fill={false}
            className="h-7"
            ariaLabel={t('admin.writing_timeline.scale')}
            options={[
              { value: 'month' as const, label: t('admin.writing_timeline.scale_month') },
              { value: 'year' as const, label: t('admin.writing_timeline.scale_year') },
            ]}
          />
        </div>
        <span className="shrink-0 text-xs text-muted-foreground">{t('admin.writing_timeline.article_count').replace('{count}', String(articleCount))}</span>
      </div>
    </header>
    <p role="status" className="sr-only">{summary}</p>
    <ScrollArea viewportRef={viewport} className="min-h-0 flex-1" contentClassName="writing-timeline-content" aria-busy={loading}>
      {loading && entries.length === 0 ? <div role="status" className="flex justify-center gap-2 py-16 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin" />{t('common.loading')}</div> : groups.length === 0 ? (
        <div className="flex flex-col items-center px-4 py-20 text-center">
          <History className="mb-4 size-7 text-muted-foreground" />
          <h3 className="text-sm font-medium">{t(query || month !== 'all' ? 'admin.writing_timeline.no_matches' : 'admin.writing_timeline.empty')}</h3>
          <p className="mt-2 max-w-sm text-xs leading-relaxed text-muted-foreground">{t(query || month !== 'all' ? 'admin.writing_timeline.filter_hint' : 'admin.writing_timeline.empty_hint')}</p>
          {(query || month !== 'all') && <Button variant="outline" size="sm" className="mt-4" onClick={() => { setQuery(''); setMonth('all'); resetList() }}>{t('admin.clear_filters')}</Button>}
        </div>
      ) : <>
        {groups.map(group => <section key={group.key} className="writing-timeline-day" aria-label={group.date === null ? t('admin.writing_timeline.unknown_date') : groupLabel(group.date)}>
          <header className="writing-timeline-day-header">
            <h3 className="text-xs font-medium">{group.date === null ? t('admin.writing_timeline.unknown_date') : <time dateTime={group.key}>{groupLabel(group.date)}</time>}</h3>
          </header>
          <ol>
            {group.items.map(entry => {
              return <li key={entry.id} className="writing-timeline-entry" data-timeline-entry={entry.id}>
                <div className="writing-timeline-time">
                  {entry.createdAt === null ? <span className="text-xs text-muted-foreground">—</span> : <time dateTime={new Date(entry.createdAt).toISOString()} className="text-xs font-medium tabular-nums">{entryStamp(entry.createdAt)}</time>}
                </div>
                <div className="writing-timeline-axis" aria-hidden="true"><span /></div>
                <ContextMenu>
                  <ContextMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="none"
                      onClick={() => onOpenArticle(entry.document.key)}
                      onPointerEnter={event => {
                        if (event.pointerType === 'touch') return
                        previewRef.current?.enter(previewArticle(entry), event.currentTarget)
                      }}
                      onPointerMove={event => previewRef.current?.move(event.currentTarget)}
                      onPointerLeave={() => previewRef.current?.leave()}
                      onFocus={event => {
                        if (event.currentTarget.matches(':focus-visible')) previewRef.current?.enter(previewArticle(entry), event.currentTarget, true)
                      }}
                      onBlur={() => previewRef.current?.leave()}
                      onKeyDown={event => {
                        if (event.key === 'Tab' && !event.shiftKey && previewRef.current?.focusTitle(event.currentTarget)) event.preventDefault()
                      }}
                      className="writing-timeline-article group"
                      aria-current={selectedDraftId === entry.document.key ? 'page' : undefined}
                      data-active={selectedDraftId === entry.document.key}
                      title={entry.document.title}
                      aria-label={`${t('admin.writing_timeline.open')}: ${entry.document.title}`}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="line-clamp-2 break-words text-xs font-medium leading-5">{entry.document.title}</span>
                        <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-normal text-muted-foreground">
                          <span>{t(entry.document.kind === 'story' ? 'nav.story' : 'admin.blog')}</span>
                          <span>{t('admin.writing_timeline.created')}</span>
                        </span>
                      </span>
                    </Button>
                  </ContextMenuTrigger>
                  <ContextMenuContent className="w-52">
                    <ArticleActionsMenuItems
                      article={{ ...entry.document, openable: true, onOpen: () => onOpenArticle(entry.document.key) }}
                      dropdown={false}
                      t={t}
                    />
                  </ContextMenuContent>
                </ContextMenu>
              </li>
            })}
          </ol>
        </section>)}
        {filtered.length > limit && <div className="py-4 text-center"><Button variant="outline" size="sm" onClick={() => setLimit(value => value + 60)}>{t('admin.writing_timeline.more')}</Button></div>}
        <p className="writing-timeline-note text-xs leading-relaxed text-muted-foreground">{t('admin.writing_timeline.note')}</p>
      </>}
    </ScrollArea>
    <DraftArticleHoverPreview ref={previewRef} sidebarRef={rootRef} t={t} />
  </div>
}
