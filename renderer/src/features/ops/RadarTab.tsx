/**
 * 热点雷达：采集 → 分析 → 精选 → 蒸馏的主战场。
 *
 * 与原页面的区别不只是「好看一点」：
 *  - 采集参数、流程状态、结果浏览分成三块，用户能看出自己卡在哪一步；
 *  - 结果从一张五列表格变成卡片，分析结论（值得做/角度/热度）有了图形；
 *  - 加了筛选、排序、搜索、批量选中 —— 20 条素材里挑 3 条，靠肉眼扫表格是奢侈；
 *  - 上游的账号画像与用量有了落地位置（原先完全没显示，等于白花那份 token）；
 *  - 每条素材可以展开看 signals 原始字段，判断「它凭什么给你这条」。
 */
import { ScrollArea } from '@/components/ui/scroll-area'
import { useMemo, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  CheckSquare,
  ExternalLink,
  Filter,
  Layers,
  Link2,
  Search,
  Sparkles,
  Square,
  Table2,
  Wand2,
  X,
} from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { MarkdownView } from '@/components/ui/MarkdownView'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { SelectDropdown } from '@/components/ui/SelectDropdown'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { OPS_SELECT_MIN_WORTH, isWorthSelected } from '@/lib/ops/analyze'
import { OPS_COVER_KEY, OPS_IMAGES_KEY, OPS_MANUAL_SOURCE_KEY } from '@/lib/ops/extract'

import { formatCount, formatDay, formatWhen, plainSummary } from './format'
import { AngleChip, HeatBlocks, SectionLabel, StepRail, WorthMeter, type StepState } from './parts'
import type { DraftItem, RadarSort, RadarView } from './types'
import { DEFAULT_LIMIT, MAX_KEYWORDS, type OpsWorkspace } from './useOpsWorkspace'

const SORTS: { value: RadarSort; label: string; hint: string }[] = [
  { value: 'source', label: '原始顺序', hint: '服务端返回的名次，用来核对采集质量' },
  { value: 'worth', label: '值得做', hint: '按分析概率从高到低' },
  { value: 'heat', label: '热度', hint: '按当前讨论热度从高到低' },
  { value: 'recent', label: '时间', hint: '按发布时间从新到旧' },
]

/** 手动添加的条目没有服务端原始分（score 恒为 0），别把它渲染成「原始分 0」。 */
function isManualItem(item: DraftItem): boolean {
  return item.signals?.[OPS_MANUAL_SOURCE_KEY] === '手动添加'
}

/** signals 的值可能是嵌套对象，直接丢给 React 会渲染成 [object Object]。 */
function signalValue(value: unknown): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/**
 * 从 signals 里取封面图与配图。
 *
 * 图片存在 signals 的 JSON 里（见 `lib/ops/extract.ts` 的 `OPS_COVER_KEY` /
 * `OPS_IMAGES_KEY`），不是数据库列 —— 运营库加列要迁移，而配图是「有就展示、
 * 没有就退回纯文字」的附加信息，不值得为它动表结构。
 */
function itemImages(item: DraftItem): { cover: string; images: string[] } {
  const cover = item.signals?.[OPS_COVER_KEY]
  const images = item.signals?.[OPS_IMAGES_KEY]
  return {
    cover: typeof cover === 'string' ? cover : '',
    images: Array.isArray(images) ? images.filter((value): value is string => typeof value === 'string') : [],
  }
}

/**
 * 摘要里的外链图会带 referrer 过去，很多站点会据此返回 403 防盗链占位图。
 * 统一压成 no-referrer / lazy，既省流量也避免显示成红叉。
 */
function ThumbImage({ src, alt, className }: { src: string; alt: string; className?: string }) {
  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      referrerPolicy="no-referrer"
      className={cn('rounded-md border object-cover', className)}
      style={{ borderColor: 'var(--border)' }}
    />
  )
}

function sortValue(item: DraftItem, sort: RadarSort): number {
  switch (sort) {
    case 'worth':
      return item.analysis?.worth ?? -1
    case 'heat':
      return item.analysis?.heat ?? -1
    case 'recent': {
      const time = new Date(item.publishedAt).getTime()
      return Number.isNaN(time) ? -1 : time
    }
    default:
      return 0
  }
}

export function RadarTab({ workspace }: { workspace: OpsWorkspace }) {
  const {
    items,
    keywords,
    keywordInput,
    setKeywordInput,
    profile,
    setProfile,
    limit,
    setLimit,
    stage,
    busy,
    progress,
    notes,
    insight,
    shortlist,
    analyzedCount,
    selectedCount,
    recommendedCount,
    collect,
    addManualLink,
    analyze,
    distill,
    toggleSelected,
    setSelection,
    setTab,
  } = workspace

  const [query, setQuery] = useState('')
  const [platforms, setPlatforms] = useState<string[]>([])
  const [sort, setSort] = useState<RadarSort>('source')
  const [view, setView] = useState<RadarView>('cards')
  const [onlyRecommended, setOnlyRecommended] = useState(false)
  const [detailIndex, setDetailIndex] = useState<number | null>(null)
  const [profileOpen, setProfileOpen] = useState(!profile)
  const [insightOpen, setInsightOpen] = useState(false)
  const [manualOpen, setManualOpen] = useState(false)
  const [manualURL, setManualURL] = useState('')

  const platformOptions = useMemo(() => {
    const seen = new Map<string, number>()
    for (const item of items) {
      if (!item.platform) continue
      seen.set(item.platform, (seen.get(item.platform) ?? 0) + 1)
    }
    return Array.from(seen.entries())
      .sort((left, right) => right[1] - left[1])
      .map(([value, count]) => ({ value, label: value, suffix: `${count}` }))
  }, [items])

  /** 筛选后的可见集合，保留原始下标 —— 勾选、详情、排序都要靠它回指 items。 */
  const visible = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    const rows = items
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => {
        if (onlyRecommended && !isWorthSelected(item.analysis?.worth ?? null)) return false
        if (platforms.length > 0 && !platforms.includes(item.platform)) return false
        if (keyword) {
          const haystack = `${item.title} ${item.summary} ${item.platform}`.toLowerCase()
          if (!haystack.includes(keyword)) return false
        }
        return true
      })
    if (sort === 'source') return rows
    return rows.sort((left, right) => sortValue(right.item, sort) - sortValue(left.item, sort))
  }, [items, onlyRecommended, platforms, query, sort])

  const detailItem = detailIndex !== null ? items[detailIndex] ?? null : null

  const steps: StepState[] = [
    {
      key: 'collect',
      label: '采集',
      state: stage === 'collecting' ? 'active' : items.length > 0 ? 'done' : 'idle',
      hint: items.length > 0 ? `本次 ${items.length} 条` : '填关键词后点「采集」',
    },
    {
      key: 'analyze',
      label: '分析',
      state: stage === 'analyzing' ? 'active' : analyzedCount > 0 ? 'done' : 'idle',
      hint: analyzedCount > 0 ? `已分析 ${analyzedCount} 条` : '交给决策服务打分',
    },
    {
      key: 'shortlist',
      label: '精选',
      state: shortlist.length > 0 ? 'done' : 'idle',
      hint: shortlist.length > 0 ? `精选 ${shortlist.length} 条` : '按值得做 × 热度自动排',
    },
    {
      key: 'brief',
      label: '简报',
      state: stage === 'distilling' ? 'active' : workspace.brief ? 'done' : 'idle',
      hint: workspace.brief ? '已生成，见「选题库」' : '用本机模型写成简报',
    },
  ]

  const stepForward = () => {
    if (detailIndex === null) return
    const position = visible.findIndex((row) => row.index === detailIndex)
    const next = visible[position + 1]
    if (next) setDetailIndex(next.index)
  }

  const stepBack = () => {
    if (detailIndex === null) return
    const position = visible.findIndex((row) => row.index === detailIndex)
    const previous = visible[position - 1]
    if (previous) setDetailIndex(previous.index)
  }

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* 采集参数 */}
        <section className="shrink-0 space-y-2 border-b px-4 py-3" style={{ borderColor: 'var(--border)' }}>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              className="min-w-56 flex-1"
              placeholder={`关键词，逗号分隔，最多 ${MAX_KEYWORDS} 个`}
              value={keywordInput}
              onChange={(event) => setKeywordInput(event.target.value)}
              disabled={busy}
              onKeyDown={(event) => {
                // 回车即采集：这是页面上最常做的一件事，不该逼人去找按钮。
                if (event.key === 'Enter' && !busy) void collect()
              }}
            />
            <div className="flex shrink-0 items-center gap-1">
              <Input
                className="w-14 text-center tabular-nums"
                type="number"
                min={1}
                max={20}
                value={limit}
                onChange={(event) => setLimit(Number(event.target.value) || DEFAULT_LIMIT)}
                disabled={busy}
                title="采集条数（1–20）"
                aria-label="采集条数"
              />
              <span className="text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
                条
              </span>
            </div>
            <Button
              variant="default"
              size="sm"
              disabled={busy || keywords.length === 0}
              onClick={() => void collect()}
            >
              {stage === 'collecting' ? <Spinner className="size-[13px]" /> : null}
              采集
            </Button>
            {/* 手动添加与「采集」并排：两者都是「往这批素材里加东西」，用户脑子里
                是同一件事，分开摆只会让人以为要去别的页签。 */}
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => setManualOpen(true)}
              title="粘贴一条链接，抓正文让本机模型读成素材"
            >
              {stage === 'adding' ? <Spinner className="size-[13px]" /> : <Link2 size={13} />}
              链接
            </Button>
          </div>

          <div className="flex flex-wrap items-start gap-2">
            {keywords.length > 0 ? (
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
                {keywords.map((keyword) => (
                  <Badge key={keyword} variant="secondary" className="h-5 rounded-sm px-1.5 text-[10px] font-normal">
                    {keyword}
                  </Badge>
                ))}
                {keywords.length >= MAX_KEYWORDS ? (
                  <span className="text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
                    已达上限 {MAX_KEYWORDS} 个
                  </span>
                ) : null}
              </div>
            ) : (
              <span className="min-w-0 flex-1 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                用 1–5 个关键词描述你想追的方向，越具体越好。
              </span>
            )}
            <Button
              variant="ghost"
              size="xs"
              className="h-5 shrink-0 px-1.5 text-[10px]"
              onClick={() => setProfileOpen((open) => !open)}
            >
              {profileOpen ? '收起账号定位' : profile.trim() ? '账号定位已填写' : '填写账号定位'}
            </Button>
          </div>

          {profileOpen ? (
            <Textarea
              className="min-h-14 text-[11.5px]"
              placeholder="账号定位与受众：写给谁看、你能提供什么、不做什么。分析时当成判定标准，越具体越准。"
              value={profile}
              onChange={(event) => setProfile(event.target.value)}
              disabled={busy}
            />
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <StepRail steps={steps} />
            <div className="flex items-center gap-1.5">
              <Button
                variant="outline"
                size="sm"
                disabled={busy || items.length === 0}
                onClick={() => void analyze()}
                title={`分析全部 ${items.length} 条素材`}
              >
                {stage === 'analyzing' ? <Spinner className="size-[13px]" /> : <Wand2 size={13} />}
                {progress ? `分析 ${progress.done}/${progress.total}` : '分析'}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={busy || shortlist.length === 0}
                onClick={() => void distill()}
                title={`把精选 ${shortlist.length} 条写成选题简报`}
              >
                {stage === 'distilling' ? <Spinner className="size-[13px]" /> : <Sparkles size={13} />}
                蒸馏简报
              </Button>
              {workspace.brief ? (
                <Button variant="ghost" size="sm" onClick={() => setTab('topics')}>
                  看简报
                  <ArrowRight size={12} />
                </Button>
              ) : null}
            </div>
          </div>

          {notes.length > 0 ? (
            <ul className="space-y-0.5">
              {notes.map((note) => (
                <li key={note} className="text-[10.5px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
                  · {note}
                </li>
              ))}
            </ul>
          ) : null}

          {insight ? (
            <Collapsible open={insightOpen} onOpenChange={setInsightOpen}>
              <div
                className="rounded-md border px-2.5 py-1.5"
                style={{ borderColor: 'var(--border)', backgroundColor: 'color-mix(in srgb, var(--muted) 40%, transparent)' }}
              >
                <CollapsibleTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    className="flex h-auto w-full items-center gap-1.5 rounded-md px-0 py-0 text-left font-normal hover:bg-transparent"
                  >
                    <Filter size={10} style={{ color: 'var(--muted-foreground)' }} />
                    <span className="min-w-0 flex-1 truncate text-[10.5px]" style={{ color: 'var(--muted-foreground)' }}>
                      本次口径：
                      {insight.profile?.identity || '未返回账号画像'}
                      {insight.profile?.queries?.length ? ` · 检索式 ${insight.profile.queries.length} 条` : ''}
                      {insight.usage ? ` · 剩余额度 ${formatCount(insight.usage.quotaRemaining)}` : ''}
                    </span>
                    {insight.cached ? (
                      <span className="shrink-0 text-[9px]" style={{ color: 'var(--muted-foreground)' }}>
                        缓存
                      </span>
                    ) : null}
                    {insight.degraded.length > 0 ? (
                      <span className="shrink-0 text-[9px]" style={{ color: 'var(--destructive)' }}>
                        {insight.degraded.length} 项降级
                      </span>
                    ) : null}
                    <span className="shrink-0 text-[9px]" style={{ color: 'var(--muted-foreground)' }}>
                      {insightOpen ? '收起' : '详情'}
                    </span>
                  </Button>
                </CollapsibleTrigger>

                <CollapsibleContent>
                  <div className="mt-2 grid gap-2 text-[10.5px] sm:grid-cols-2">
                    <InsightField label="账号画像" value={insight.profile?.identity} />
                    <InsightField label="受众" value={insight.profile?.audience} />
                    <InsightField label="主题" value={insight.profile?.topics?.join('、')} />
                    <InsightField label="检索式" value={insight.profile?.queries?.join('、')} />
                    <InsightField
                      label="本次消耗"
                      value={
                        insight.usage
                          ? `入 ${formatCount(insight.usage.tokensIn)} / 出 ${formatCount(insight.usage.tokensOut)} tokens，剩 ${formatCount(insight.usage.quotaRemaining)} 额度`
                          : '未返回'
                      }
                    />
                    <InsightField label="请求号" value={insight.requestId || '未返回'} mono />
                    {insight.degraded.length > 0 ? (
                      <InsightField label="降级项" value={insight.degraded.join('、')} />
                    ) : null}
                  </div>
                </CollapsibleContent>
              </div>
            </Collapsible>
          ) : null}
        </section>

        {/* 结果工具条 */}
        <div
          className="flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2"
          style={{ borderColor: 'var(--border)' }}
        >
          <div className="relative w-40 shrink-0">
            <Search
              size={11}
              className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2"
              style={{ color: 'var(--muted-foreground)' }}
            />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="筛选标题/摘要"
              className="h-7 pl-6 text-[11px]"
            />
          </div>

          <div className="w-36 shrink-0">
            <SelectDropdown
              value={platforms}
              options={platformOptions.map((option) => ({
                value: option.value,
                label: option.label,
                meta: option.suffix,
              }))}
              onChange={(next) => setPlatforms(Array.isArray(next) ? next : [next])}
              multiple
              size="sm"
              placeholder="全部平台"
              ariaLabel="按平台筛选"
            />
          </div>

          <SegmentedTabs
            value={sort}
            options={SORTS.map((option) => ({ value: option.value, label: option.label, title: option.hint }))}
            onChange={setSort}
            size="sm"
            semantic="radio"
            fill={false}
            ariaLabel="排序方式"
          />

          <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-[11px]">
            <Checkbox
              checked={onlyRecommended}
              onCheckedChange={(checked) => setOnlyRecommended(checked === true)}
              aria-label="只看推荐"
            />
            只看推荐
            <span className="tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
              {recommendedCount}
            </span>
          </label>

          <div className="ml-auto flex items-center gap-1">
            <span className="mr-1 text-[10px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
              {visible.length}/{items.length} 条 · 已选 {selectedCount}
            </span>
            <Button
              variant="ghost"
              size="icon-xs"
              title="选中所见"
              aria-label="选中所见"
              disabled={visible.length === 0}
              onClick={() => setSelection(visible.map((row) => row.index), true)}
            >
              <CheckSquare size={12} />
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              title="清空选择"
              aria-label="清空选择"
              disabled={selectedCount === 0}
              onClick={() => setSelection(items.map((_item, index) => index), false)}
            >
              <Square size={12} />
            </Button>
            <Button
              variant={view === 'cards' ? 'secondary' : 'ghost'}
              size="icon-xs"
              title="卡片视图"
              aria-label="卡片视图"
              onClick={() => setView('cards')}
            >
              <Layers size={12} />
            </Button>
            <Button
              variant={view === 'table' ? 'secondary' : 'ghost'}
              size="icon-xs"
              title="表格视图"
              aria-label="表格视图"
              onClick={() => setView('table')}
            >
              <Table2 size={12} />
            </Button>
          </div>
        </div>

        {/* 结果 */}
        <ScrollArea className="min-h-0 flex-1" orientation="both">
          {items.length === 0 ? (
            <EmptyRadar onManualAdd={() => setManualOpen(true)} />
          ) : visible.length === 0 ? (
            <div className="flex h-full min-h-40 flex-col items-center justify-center gap-2 p-6 text-center">
              <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                当前筛选下没有素材。
              </p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setQuery('')
                  setPlatforms([])
                  setOnlyRecommended(false)
                }}
              >
                清空筛选
              </Button>
            </div>
          ) : view === 'cards' ? (
            <div className="space-y-1.5 p-3">
              {visible.map(({ item, index }) => (
                <SignalCard
                  key={`${item.url}-${index}`}
                  item={item}
                  active={detailIndex === index}
                  onToggle={() => toggleSelected(index)}
                  onOpen={() => setDetailIndex(index)}
                />
              ))}
            </div>
          ) : (
            <SignalTable
              rows={visible}
              detailIndex={detailIndex}
              onToggle={toggleSelected}
              onOpen={setDetailIndex}
            />
          )}
        </ScrollArea>
      </div>

      {/* 详情侧栏 */}
      {detailItem && detailIndex !== null ? (
        <ItemDetail
          item={detailItem}
          onClose={() => setDetailIndex(null)}
          onPrev={stepBack}
          onNext={stepForward}
          canPrev={visible.findIndex((row) => row.index === detailIndex) > 0}
          canNext={
            visible.findIndex((row) => row.index === detailIndex) >= 0
            && visible.findIndex((row) => row.index === detailIndex) < visible.length - 1
          }
          onToggle={() => toggleSelected(detailIndex)}
        />
      ) : null}

      <ManualLinkDialog
        open={manualOpen}
        value={manualURL}
        pending={stage === 'adding'}
        onChange={setManualURL}
        onOpenChange={(open) => {
          // 抓取/抽取进行中不允许关：模型调用已经发出去了，关掉弹层会让用户以为
          // 取消了，其实那条素材还会在几秒后出现在列表里。
          if (!open && stage === 'adding') return
          setManualOpen(open)
          if (!open) setManualURL('')
        }}
        onSubmit={async () => {
          const added = await addManualLink(manualURL)
          if (added) {
            setManualOpen(false)
            setManualURL('')
          }
        }}
      />
    </div>
  )
}

/**
 * 手动添加链接。
 *
 * 只收一个链接：平台、标题、摘要全部由「抓下来的正文 + 本机模型」决定。让用户
 * 顺手填标题看起来更可控，实际是把「AI 读得对不对」这件事藏起来了——留空让他
 * 直接看结果，不对就再点一次，比对着一个半自动填好的表单猜哪里错了要快。
 */
function ManualLinkDialog({
  open,
  value,
  pending,
  onChange,
  onOpenChange,
  onSubmit,
}: {
  open: boolean
  value: string
  pending: boolean
  onChange: (value: string) => void
  onOpenChange: (open: boolean) => void
  onSubmit: () => void | Promise<void>
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>从链接添加素材</DialogTitle>
          <DialogDescription>
            抓取这篇的正文，让本机模型读出标题与摘要，加进当前这批素材。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          <label className="block">
            <span className="mb-1 block text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
              链接
            </span>
            <Input
              value={value}
              onChange={(event) => onChange(event.target.value)}
              placeholder="https://…"
              autoFocus
              disabled={pending}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !pending) void onSubmit()
              }}
            />
          </label>
          <p className="text-[10.5px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
            直接粘「标题 + 链接」也行，会自动挑出里面的网址。需要登录或纯图片的页面抓不到正文。
          </p>
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button disabled={pending || !value.trim()} onClick={() => void onSubmit()}>
            {pending ? <Spinner className="size-[13px]" /> : <Link2 size={13} />}
            {pending ? '读取中' : '读取正文'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function InsightField({ label, value, mono }: { label: string; value?: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <div className="text-[9px] uppercase tracking-wide" style={{ color: 'var(--muted-foreground)' }}>
        {label}
      </div>
      <div className={cn('break-words', mono && 'font-mono text-[10px]')}>{value || '—'}</div>
    </div>
  )
}

function EmptyRadar({ onManualAdd }: { onManualAdd: () => void }) {
  return (
    <div className="flex h-full min-h-52 flex-col items-center justify-center gap-2 p-8 text-center">
      <span
        className="flex size-9 items-center justify-center rounded-full"
        style={{ backgroundColor: 'color-mix(in srgb, var(--muted) 60%, transparent)' }}
      >
        <Search size={15} style={{ color: 'var(--muted-foreground)' }} />
      </span>
      <p className="text-xs font-medium">还没有素材</p>
      <p className="max-w-sm text-[11px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
        在上面填 1–5 个关键词，点「采集」。采回来先看原始顺序，再做「分析」——
        决策服务会给每条一个值得做的概率、切入角度与热度。
      </p>
      {/* 空状态是最需要「另一条路」的地方：还没有账号配置或额度时，手动添加是唯一
          能开始的入口，只写在上面那行小字里等于没写。 */}
      <Button variant="outline" size="sm" className="mt-1" onClick={onManualAdd}>
        <Link2 size={13} />
        从链接添加
      </Button>
    </div>
  )
}

function SignalCard({
  item,
  active,
  onToggle,
  onOpen,
}: {
  item: DraftItem
  active: boolean
  onToggle: () => void
  onOpen: () => void
}) {
  const { cover } = itemImages(item)

  return (
    <article
      className={cn(
        'group flex gap-2.5 rounded-lg border px-3 py-2.5 transition-colors',
        active ? '' : 'hover:bg-muted/40',
      )}
      style={{
        borderColor: active ? 'color-mix(in srgb, var(--primary) 35%, var(--border))' : 'var(--border)',
        // 勾选态在左缘加一道实线：批量筛选时一眼看出「哪几条会被带走」，
        // 比只看勾选框更省力（卡片满屏时 checkbox 容易被摘要淹掉）。
        borderLeftWidth: item.selected ? 2 : 1,
        borderLeftColor: item.selected ? 'var(--primary)' : 'var(--border)',
        backgroundColor: active ? 'color-mix(in srgb, var(--accent) 70%, var(--card))' : 'var(--card)',
      }}
    >
      <div className="pt-0.5">
        <Checkbox checked={item.selected} onCheckedChange={() => onToggle()} aria-label="选中这条素材" />
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          {item.platform ? (
            <Badge variant="outline" className="h-4 shrink-0 rounded-sm px-1.5 text-[9.5px] font-normal">
              {item.platform}
            </Badge>
          ) : null}
          {item.publishedAt ? (
            <span className="shrink-0 text-[10px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
              {formatDay(item.publishedAt)}
            </span>
          ) : null}
          <span className="shrink-0 text-[10px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
            {isManualItem(item)
              ? '手动添加'
              : `原始分 ${item.score.toFixed(item.score % 1 === 0 ? 0 : 2)}`}
          </span>
        </div>

        <div className={cn('mt-1 flex gap-2', cover ? 'items-start' : '')}>
          {cover ? (
            <ThumbImage
              src={cover}
              alt={item.title || '封面图'}
              className="h-11 w-16 shrink-0"
            />
          ) : null}
          <div className="min-w-0 flex-1">
            <Button
              type="button"
              variant="ghost"
              onClick={onOpen}
              className="block h-auto w-full justify-start whitespace-normal px-0 py-0 text-left text-[12.5px] font-medium leading-snug hover:bg-transparent hover:underline"
            >
              {item.title || '(无标题)'}
            </Button>

            {item.summary ? (
              <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
                {plainSummary(item.summary, 220)}
              </p>
            ) : null}
          </div>
        </div>

        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
          <WorthMeter worth={item.analysis?.worth ?? null} />
          <AngleChip angle={item.analysis?.angle ?? ''} />
          <HeatBlocks heat={item.analysis?.heat ?? null} />
        </div>
      </div>

      <div className="flex shrink-0 flex-col items-end justify-between">
        {item.url ? (
          <a
            href={item.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-[10px] hover:underline"
            style={{ color: 'var(--muted-foreground)' }}
            title="打开原文"
          >
            <ExternalLink size={10} />
          </a>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          onClick={onOpen}
          className="h-auto px-0 py-0 text-[10px] font-normal opacity-0 transition-opacity group-hover:opacity-100 hover:bg-transparent"
          style={{ color: 'var(--muted-foreground)' }}
        >
          详情
        </Button>
      </div>
    </article>
  )
}

function SignalTable({
  rows,
  detailIndex,
  onToggle,
  onOpen,
}: {
  rows: { item: DraftItem; index: number }[]
  detailIndex: number | null
  onToggle: (index: number) => void
  onOpen: (index: number) => void
}) {
  const coverFor = (item: DraftItem) => itemImages(item).cover
  return (
    <table className="w-full border-collapse text-xs">
      <thead className="sticky top-0 z-10" style={{ backgroundColor: 'var(--card)' }}>
        <tr style={{ color: 'var(--muted-foreground)' }}>
          <th className="w-8 px-3 py-2 text-left font-normal">选</th>
          <th className="px-2 py-2 text-left font-normal">素材</th>
          <th className="w-28 px-2 py-2 text-left font-normal">值得做</th>
          <th className="w-16 px-2 py-2 text-left font-normal">角度</th>
          <th className="w-28 px-2 py-2 text-left font-normal">热度</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ item, index }) => (
          <tr
            key={`${item.url}-${index}`}
            className="cursor-pointer hover:bg-muted/40"
            style={{
              borderTop: '1px solid var(--border)',
              backgroundColor: detailIndex === index ? 'var(--accent)' : undefined,
            }}
            onClick={() => onOpen(index)}
          >
            <td className="px-3 py-2 align-top" onClick={(event) => event.stopPropagation()}>
              <Checkbox
                checked={item.selected}
                onCheckedChange={() => onToggle(index)}
                aria-label="选中这条素材"
              />
            </td>
            <td className="px-2 py-2 align-top">
              <div className="flex items-start gap-2">
                {coverFor(item) ? (
                  <ThumbImage src={coverFor(item)} alt={item.title || '封面图'} className="h-8 w-12 shrink-0" />
                ) : null}
                <div className="min-w-0">
                  <div className="font-medium">{item.title || '(无标题)'}</div>
                  <div className="mt-0.5" style={{ color: 'var(--muted-foreground)' }}>
                    {plainSummary(item.summary, 90)}
                  </div>
                </div>
              </div>
              <div className="mt-1 flex items-center gap-2 text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
                {item.platform ? <span>{item.platform}</span> : null}
                {item.url ? <span>原文 ↗</span> : null}
              </div>
            </td>
            <td className="px-2 py-2 align-top">
              <WorthMeter worth={item.analysis?.worth ?? null} />
            </td>
            <td className="px-2 py-2 align-top">
              <AngleChip angle={item.analysis?.angle ?? ''} />
            </td>
            <td className="px-2 py-2 align-top">
              <HeatBlocks heat={item.analysis?.heat ?? null} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function ItemDetail({
  item,
  onClose,
  onPrev,
  onNext,
  canPrev,
  canNext,
  onToggle,
}: {
  item: DraftItem
  onClose: () => void
  onPrev: () => void
  onNext: () => void
  canPrev: boolean
  canNext: boolean
  onToggle: () => void
}) {
  const signals = Object.entries(item.signals ?? {})
  const { cover, images } = itemImages(item)
  const gallery = images.filter((src) => src !== cover)

  return (
    <aside
      className="flex w-80 shrink-0 flex-col overflow-hidden border-l bg-card"
      style={{ borderColor: 'var(--border)' }}
      aria-label="素材详情"
    >
      <div
        className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2"
        style={{ borderColor: 'var(--border)' }}
      >
        <SectionLabel>素材详情</SectionLabel>
        <div className="flex items-center gap-0.5">
          <Button variant="ghost" size="icon-xs" disabled={!canPrev} onClick={onPrev} aria-label="上一条">
            <ArrowLeft size={12} />
          </Button>
          <Button variant="ghost" size="icon-xs" disabled={!canNext} onClick={onNext} aria-label="下一条">
            <ArrowRight size={12} />
          </Button>
          <Button variant="ghost" size="icon-xs" onClick={onClose} aria-label="关闭详情">
            <X size={12} />
          </Button>
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1" contentClassName="space-y-3 px-3 py-3" orientation="both">
        <div>
          <div className="flex flex-wrap items-center gap-1.5">
            {item.platform ? (
              <Badge variant="outline" className="h-4 rounded-sm px-1.5 text-[9.5px] font-normal">
                {item.platform}
              </Badge>
            ) : null}
            {item.publishedAt ? (
              <span className="text-[10px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
                {formatWhen(item.publishedAt)}
              </span>
            ) : null}
          </div>
          <h3 className="mt-1.5 text-[13px] font-semibold leading-snug">{item.title || '(无标题)'}</h3>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-md border px-2 py-1.5" style={{ borderColor: 'var(--border)' }}>
            <div className="text-[9px]" style={{ color: 'var(--muted-foreground)' }}>
              值得做（门槛 {Math.round(OPS_SELECT_MIN_WORTH * 100)}%）
            </div>
            <div className="mt-1">
              <WorthMeter worth={item.analysis?.worth ?? null} />
            </div>
          </div>
          <div className="rounded-md border px-2 py-1.5" style={{ borderColor: 'var(--border)' }}>
            <div className="text-[9px]" style={{ color: 'var(--muted-foreground)' }}>
              切入角度
            </div>
            <div className="mt-1">
              <AngleChip angle={item.analysis?.angle ?? ''} />
            </div>
          </div>
          <div className="col-span-2 rounded-md border px-2 py-1.5" style={{ borderColor: 'var(--border)' }}>
            <div className="text-[9px]" style={{ color: 'var(--muted-foreground)' }}>
              热度
            </div>
            <div className="mt-1">
              <HeatBlocks heat={item.analysis?.heat ?? null} />
            </div>
          </div>
        </div>

        {cover ? (
          <div>
            <SectionLabel>封面</SectionLabel>
            <a href={cover} target="_blank" rel="noreferrer" className="mt-1 block">
              <ThumbImage src={cover} alt={item.title || '封面图'} className="max-h-44 w-full object-cover" />
            </a>
          </div>
        ) : null}

        {item.summary ? (
          <div>
            <SectionLabel>摘要</SectionLabel>
            {/*
              摘要按 Markdown 渲染：模型被要求用小标题/列表/加粗写关键结论，
              当纯文本画出来就是一屏星号与连字符 —— 这正是「没有排版」的观感来源。
              白名单由 `.ai-markdown` 的样式兜住，见 src/index.css。
            */}
            <MarkdownView className="mt-1 text-[11px] leading-relaxed">{item.summary}</MarkdownView>
          </div>
        ) : null}

        {gallery.length > 0 ? (
          <div>
            <SectionLabel>配图</SectionLabel>
            <div className="mt-1 grid grid-cols-2 gap-1.5">
              {gallery.map((src) => (
                <a key={src} href={src} target="_blank" rel="noreferrer" className="block">
                  <ThumbImage src={src} alt="正文配图" className="h-20 w-full" />
                </a>
              ))}
            </div>
          </div>
        ) : null}

        {signals.length > 0 ? (
          <div>
            <SectionLabel>上游信号</SectionLabel>
            <dl className="mt-1 space-y-1">
              {signals.map(([key, value]) => (
                <div key={key} className="grid grid-cols-[88px_minmax(0,1fr)] gap-2 text-[10.5px]">
                  <dt className="truncate font-mono" style={{ color: 'var(--muted-foreground)' }} title={key}>
                    {key}
                  </dt>
                  <dd className="break-words">{signalValue(value)}</dd>
                </div>
              ))}
            </dl>
          </div>
        ) : null}
      </ScrollArea>

      <div
        className="flex shrink-0 items-center gap-1.5 border-t px-3 py-2"
        style={{ borderColor: 'var(--border)' }}
      >
        <Button variant="outline" size="sm" className="flex-1" onClick={onToggle}>
          {item.selected ? '取消选中' : '选中这条'}
        </Button>
        {item.url ? (
          <a
            href={item.url}
            target="_blank"
            rel="noreferrer"
            className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'gap-1')}
          >
            <ExternalLink size={12} />
            原文
          </a>
        ) : null}
      </div>
    </aside>
  )
}
