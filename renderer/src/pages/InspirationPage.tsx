/**
 * 灵感 —— 订阅的影像动态，与可用的智能体。
 *
 * 这一页在 0.8.x 里曾经有八个页签：全部灵感 / 去拍 / 去调 / 去排 / 去感受 /
 * 已收藏 / 外部灵感流 / 智能体广场。其中六个背后的内容是写死的八张演示卡
 * （`INSPIRATION_ITEMS` + `DAILY_PROMPTS`），动作按钮只是裸跳 `/design` 或
 * `/photo-journal`，不带任何参数；收藏存的是这些假卡片的 id。只有订阅流（真联网
 * 抓 RSS/Atom）与智能体广场（真读写本机 AiConfig）是活的。
 *
 * 那次改版把六个演示页签、每日约定卡、底部 roadmap strip 全部删掉，理由是同一条：
 * **一个点了没反应、内容又改不了的区块，比没有这个区块更伤可信度**。想法由
 * `IdeaForge` 从真实条目里提炼，带出处、可点回原文——它替代了原先那批演示卡
 * 许诺过、却从未兑现的东西。
 *
 * 两个页签的语义是「内容源不同」：订阅流是外部输入，广场是本地角色选配。收藏与
 * 未读是**同一批条目的不同视角**，所以它们是订阅流内部的筛选，不是页签。
 */
import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  Bookmark,
  BookmarkCheck,
  Check,
  ExternalLink,
  LayoutGrid,
  List,
  LayoutTemplate,
  Plus,
  RefreshCw,
  Rss,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { Browser } from '@wailsio/runtime'
import { toast } from 'sonner'

import { PageHeader } from '@/components/layout/PageHeader'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { AgentPlazaPanel } from '@/features/agents/AgentPlazaPanel'
import { IdeaForge } from '@/features/inspiration/IdeaForge'
import { FadeIn } from '@/lib/ui/motion-presets'
import { cn } from '@/lib/utils'
import { usePreferences } from '@/store/preferences'
import {
  ListInspirationFeedItems,
  ListInspirationSubscriptions,
  MarkInspirationFeedItemRead,
  RefreshInspirationFeeds,
  SetInspirationFeedItemBookmark,
  SubscribeInspirationFeed,
  UnsubscribeInspirationFeed,
} from '@/../bindings/mo-gallery-desktop/app'

interface FeedSubscription {
  id: string
  url: string
  title: string
  siteUrl?: string
  description?: string
  lastFetched?: string
  lastError?: string
}

interface FeedItem {
  id: string
  feedId: string
  feedTitle: string
  title: string
  url: string
  summary?: string
  author?: string
  publishedAt?: string
  imageUrl?: string
  sourceSiteUrl?: string
  read: boolean
  bookmarked: boolean
}

/** 页签 id。`agents` 必须留着：`/agents` 旧地址与编辑器自动化都跳到 `?tab=agents`。 */
export type InspirationTab = 'feeds' | 'agents'

/** 订阅流的筛选视角。同一批条目的三种看法，不是三个内容库。 */
type FeedFilter = 'latest' | 'unread' | 'saved'

/**
 * 允许加但没默认订阅的源。
 *
 * 出厂种子（kosmofoto / emulsive）写在 Go 侧且只写一次，这里只是「还可以加这些」。
 * 三个地址都实测过：35mmc 要 6.7s，明显慢于另两个，所以留在推荐里而不进种子。
 */
const FEATURED_SOURCES = [
  {
    title: 'Kosmo Foto',
    url: 'https://kosmofoto.com/feed/',
    desc: '胶片相机评测与暗房手记',
    descEn: 'Film photography & darkroom notes',
  },
  { title: '35mmc', url: 'https://www.35mmc.com/feed/', desc: '街头摄影与经典镜头实战', descEn: 'Street photography & classic glass' },
  {
    title: 'EMULSIVE',
    url: 'https://emulsive.org/feed',
    desc: '全球胶片创作者社区与小志',
    descEn: 'Global film community & photo essays',
  },
]

/** URL 里的 tab 只认 agents，其余（含旧的 all/make/edit/… ）一律回落到订阅流。 */
function readTab(value: string | null): InspirationTab {
  return value === 'agents' ? 'agents' : 'feeds'
}

export function InspirationPage() {
  const { language } = usePreferences()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const isZh = language === 'zh'

  const [activeTab, setActiveTab] = useState<InspirationTab>(() => readTab(searchParams.get('tab')))

  // 页面已挂着时又从外部导航进来（旧 /agents 跳转、编辑器自动化），useState 初值
  // 不会重算，所以每次 URL 变化都再对齐一次。
  useEffect(() => {
    const next = readTab(searchParams.get('tab'))
    setActiveTab((current) => (current === next ? current : next))
  }, [searchParams])

  const selectTab = (value: string) => {
    const next: InspirationTab = value === 'agents' ? 'agents' : 'feeds'
    setActiveTab(next)
    setSearchParams(
      (prev) => {
        const params = new URLSearchParams(prev)
        // 订阅流是默认页签，不进 URL，地址保持干净。
        if (next === 'feeds') params.delete('tab')
        else params.set('tab', next)
        return params
      },
      { replace: true },
    )
  }

  const [filter, setFilter] = useState<FeedFilter>('latest')
  const [searchQuery, setSearchQuery] = useState('')
  const [viewMode, setViewMode] = useState<'grid' | 'compact'>('grid')

  const [subscriptions, setSubscriptions] = useState<FeedSubscription[]>([])
  const [feedItems, setFeedItems] = useState<FeedItem[]>([])
  const [feedURL, setFeedURL] = useState('')
  const [feedBusy, setFeedBusy] = useState(false)
  const [feedError, setFeedError] = useState('')
  const [showFeedManager, setShowFeedManager] = useState(false)

  /**
   * 先出缓存再联网：启动时读一次本地条目（断网也有内容），随后再静默刷新。
   * 直接把两个请求串起来会让首屏空等一轮外网——两个境外源慢起来是十几秒。
   */
  useEffect(() => {
    let cancelled = false
    const boot = async () => {
      try {
        const [subs, cached] = await Promise.all([ListInspirationSubscriptions(), ListInspirationFeedItems()])
        if (cancelled) return
        setSubscriptions((subs ?? []) as FeedSubscription[])
        setFeedItems((cached ?? []) as FeedItem[])
        if ((cached ?? []).length > 0) return
        setFeedBusy(true)
        const fetched = await RefreshInspirationFeeds(false)
        if (cancelled) return
        setFeedItems((fetched ?? []) as FeedItem[])
      } catch (err) {
        if (cancelled) return
        setFeedError(err instanceof Error ? err.message : String(err))
      } finally {
        if (!cancelled) setFeedBusy(false)
      }
    }
    void boot()
    return () => {
      cancelled = true
    }
  }, [])

  /** force=true 才真的打外网；false 走 Go 侧 15 分钟缓存。 */
  const refreshFeedItems = async (force: boolean) => {
    setFeedBusy(true)
    setFeedError('')
    try {
      const [subs, items] = await Promise.all([ListInspirationSubscriptions(), RefreshInspirationFeeds(force)])
      setSubscriptions((subs ?? []) as FeedSubscription[])
      setFeedItems((items ?? []) as FeedItem[])
    } catch (err) {
      setFeedError(err instanceof Error ? err.message : String(err))
    } finally {
      setFeedBusy(false)
    }
  }

  const handleSubscribe = async (urlToSubscribe?: string) => {
    const target = (urlToSubscribe || feedURL).trim()
    if (!target) return
    setFeedBusy(true)
    setFeedError('')
    try {
      await SubscribeInspirationFeed(target)
      setFeedURL('')
      toast.success(isZh ? '订阅源添加成功' : 'Subscribed to inspiration source')
      await refreshFeedItems(true)
    } catch (err) {
      // 订阅失败是一次性的动作结果，交给 toast 说；页内 Alert 只留给「整个订阅列表
      // 拉不到」这种需要重试的加载失败，否则同一句话会出现两遍。
      const msg = err instanceof Error ? err.message : String(err)
      toast.error(isZh ? `订阅失败: ${msg}` : `Failed to subscribe: ${msg}`)
      setFeedBusy(false)
    }
  }

  const handleUnsubscribe = async (id: string, title: string) => {
    setFeedBusy(true)
    try {
      await UnsubscribeInspirationFeed(id)
      toast.success(isZh ? `已取消订阅「${title}」` : `Unsubscribed from ${title}`)
      await refreshFeedItems(false)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      toast.error(isZh ? `退订失败: ${msg}` : `Unsubscribe failed: ${msg}`)
      setFeedBusy(false)
    }
  }

  /**
   * 收藏走 Go 侧落盘（不是 localStorage）：条目本身存在那边，状态跟条目一起存才
   * 不会在刷新后错位。乐观更新，失败回滚。
   */
  const toggleBookmark = async (item: FeedItem) => {
    const next = !item.bookmarked
    setFeedItems((prev) => prev.map((entry) => (entry.id === item.id ? { ...entry, bookmarked: next } : entry)))
    try {
      await SetInspirationFeedItemBookmark(item.id, next)
      toast.success(
        next
          ? isZh
            ? '已收藏，此条不会被清理'
            : 'Saved — this entry will not be pruned'
          : isZh
            ? '已取消收藏'
            : 'Removed from saved',
      )
    } catch (err) {
      setFeedItems((prev) => prev.map((entry) => (entry.id === item.id ? { ...entry, bookmarked: !next } : entry)))
      const msg = err instanceof Error ? err.message : String(err)
      toast.error(isZh ? `收藏失败: ${msg}` : `Bookmark failed: ${msg}`)
    }
  }

  /** 打开原文时顺手标已读。写盘失败不打扰用户——这只是个标记。 */
  const openItem = (item: FeedItem) => {
    void Browser.OpenURL(item.url)
    if (item.read) return
    setFeedItems((prev) => prev.map((entry) => (entry.id === item.id ? { ...entry, read: true } : entry)))
    void MarkInspirationFeedItemRead(item.id, true).catch(() => undefined)
  }

  const counts = useMemo(() => {
    let unread = 0
    let saved = 0
    for (const item of feedItems) {
      if (!item.read) unread += 1
      if (item.bookmarked) saved += 1
    }
    return { unread, saved }
  }, [feedItems])

  const filteredFeedItems = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()
    return feedItems.filter((item) => {
      if (filter === 'unread' && item.read) return false
      if (filter === 'saved' && !item.bookmarked) return false
      if (!query) return true
      return (
        item.title.toLowerCase().includes(query) ||
        (item.summary ?? '').toLowerCase().includes(query) ||
        (item.feedTitle ?? '').toLowerCase().includes(query) ||
        (item.author ?? '').toLowerCase().includes(query)
      )
    })
  }, [feedItems, filter, searchQuery])

  const formatDate = (value?: string) => {
    if (!value) return ''
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return ''
    return date.toLocaleDateString(isZh ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric' })
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background text-foreground">
      <PageHeader
        title={isZh ? '灵感' : 'Inspiration'}
        actions={
          activeTab === 'agents' ? (
            <Button type="button" size="sm" onClick={() => navigate('/ai-assistant')}>
              <Sparkles />
              <span>{isZh ? '去 AI 对话' : 'Open AI chat'}</span>
            </Button>
          ) : (
            <Button type="button" size="sm" variant="outline" onClick={() => navigate('/design')}>
              <LayoutTemplate />
              <span>{isZh ? 'Zine 工作台' : 'Zine studio'}</span>
            </Button>
          )
        }
      />

      <main
        className="custom-scrollbar flex-1 overflow-y-auto px-6 py-6 lg:px-8"
        style={{ scrollbarGutter: 'stable' }}
      >
        <div className="mx-auto max-w-7xl space-y-6">
          <Tabs value={activeTab} onValueChange={selectTab} className="gap-0">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <TabsList>
                <TabsTrigger value="feeds">
                  <span>{isZh ? '订阅流' : 'Feeds'}</span>
                  {feedItems.length > 0 && (
                    <span className="rounded-sm bg-foreground/10 px-1 text-caption leading-4 text-muted-foreground tabular-nums">
                      {feedItems.length}
                    </span>
                  )}
                </TabsTrigger>
                <TabsTrigger value="agents">
                  <span>{isZh ? '专家广场' : 'Experts'}</span>
                </TabsTrigger>
              </TabsList>

              {activeTab === 'feeds' && (
                <div className="flex items-center gap-2">
                  <InputGroup className="w-40 sm:w-52">
                    <InputGroupAddon>
                      <Search />
                    </InputGroupAddon>
                    <InputGroupInput
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={isZh ? '搜索标题、来源…' : 'Filter entries…'}
                    />
                    {searchQuery && (
                      <InputGroupAddon align="inline-end">
                        <InputGroupButton
                          size="icon-xs"
                          aria-label={isZh ? '清除搜索' : 'Clear search'}
                          onClick={() => setSearchQuery('')}
                        >
                          <X />
                        </InputGroupButton>
                      </InputGroupAddon>
                    )}
                  </InputGroup>

                  <ToggleGroup
                    type="single"
                    variant="outline"
                    size="sm"
                    spacing={0}
                    value={viewMode}
                    onValueChange={(value) => {
                      if (value) setViewMode(value as 'grid' | 'compact')
                    }}
                    aria-label={isZh ? '视图切换' : 'View mode'}
                  >
                    <ToggleGroupItem value="grid" title={isZh ? '网格视图' : 'Grid view'} aria-label={isZh ? '网格视图' : 'Grid view'}>
                      <LayoutGrid />
                    </ToggleGroupItem>
                    <ToggleGroupItem value="compact" title={isZh ? '清单视图' : 'List view'} aria-label={isZh ? '清单视图' : 'List view'}>
                      <List />
                    </ToggleGroupItem>
                  </ToggleGroup>
                </div>
              )}
            </div>

            <TabsContent value="feeds" className="mt-6 space-y-6">
              {/* 提炼区块在源之上：想法是这批条目的产物，摆在这里因果关系才看得见。 */}
              <IdeaForge items={feedItems} isZh={isZh} />

              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-sm">
                    <Rss className="text-amber-500" />
                    <span>{isZh ? '订阅源' : 'Feed sources'}</span>
                  </CardTitle>
                  <CardDescription className="text-xs leading-normal">
                    {isZh
                      ? '输入任何摄影博客、独立期刊或 MO Gallery 画廊地址，在本地接收更新。'
                      : 'Subscribe to photography notes, indie publications, or other MO Gallery sites.'}
                  </CardDescription>
                  <CardAction>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setShowFeedManager(!showFeedManager)}
                      >
                        {showFeedManager
                          ? isZh
                            ? '收起管理'
                            : 'Close'
                          : isZh
                            ? `管理源 (${subscriptions.length})`
                            : `Sources (${subscriptions.length})`}
                      </Button>
                      <Button type="button" size="sm" onClick={() => void refreshFeedItems(true)} disabled={feedBusy}>
                        <RefreshCw className={feedBusy ? 'animate-spin' : ''} />
                        <span>{feedBusy ? (isZh ? '正在同步…' : 'Syncing…') : isZh ? '立即刷新' : 'Refresh'}</span>
                      </Button>
                    </div>
                  </CardAction>
                </CardHeader>

                <CardContent className="space-y-3">
                  <form
                    onSubmit={(e) => {
                      e.preventDefault()
                      void handleSubscribe()
                    }}
                  >
                    <InputGroup className="h-9">
                      <InputGroupAddon>
                        <Rss />
                      </InputGroupAddon>
                      <InputGroupInput
                        type="url"
                        value={feedURL}
                        onChange={(e) => setFeedURL(e.target.value)}
                        placeholder={isZh ? '例如 https://example.com/feed.xml 或站点首页 URL' : 'e.g. https://site.com/feed.xml'}
                      />
                      <InputGroupAddon align="inline-end">
                        <InputGroupButton type="submit" variant="default" size="xs" disabled={feedBusy || !feedURL.trim()}>
                          <Plus />
                          <span>{isZh ? '添加订阅' : 'Subscribe'}</span>
                        </InputGroupButton>
                      </InputGroupAddon>
                    </InputGroup>
                  </form>

                  {feedError && (
                    <Alert variant="destructive">
                      <AlertTitle>{isZh ? '订阅源拉取失败' : 'Could not load feeds'}</AlertTitle>
                      <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-ui-sm">
                        <span className="min-w-0 break-words">{feedError}</span>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={feedBusy}
                          onClick={() => void refreshFeedItems(true)}
                        >
                          <RefreshCw className={feedBusy ? 'animate-spin' : ''} />
                          <span>{isZh ? '重试' : 'Retry'}</span>
                        </Button>
                      </AlertDescription>
                    </Alert>
                  )}

                  {showFeedManager && (
                    <div className="space-y-4 pt-1">
                      <Separator />

                      <div className="space-y-2">
                        <p className="text-ui-micro font-medium text-muted-foreground">
                          {isZh ? '当前订阅的来源清单' : 'Subscribed feed sources'}
                        </p>

                        {subscriptions.length === 0 ? (
                          <p className="py-2 text-xs text-muted-foreground">
                            {isZh ? '暂无订阅源。可以在上方输入地址添加，或从下方推荐中挑选。' : 'No feeds subscribed yet.'}
                          </p>
                        ) : (
                          <div className="divide-y divide-border overflow-hidden rounded-lg border border-border">
                            {subscriptions.map((sub) => (
                              <div key={sub.id} className="flex items-center justify-between gap-3 px-3 py-2">
                                <div className="min-w-0">
                                  <div className="truncate text-xs font-medium text-foreground">{sub.title || sub.url}</div>
                                  <div className="truncate text-ui-micro text-muted-foreground">{sub.url}</div>
                                  {sub.lastError && (
                                    <div className="mt-0.5 text-ui-micro text-destructive">{sub.lastError}</div>
                                  )}
                                </div>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  onClick={() => handleUnsubscribe(sub.id, sub.title || sub.url)}
                                  title={isZh ? '取消订阅此源' : 'Unsubscribe'}
                                >
                                  <Trash2 />
                                  <span>{isZh ? '退订' : 'Unsubscribe'}</span>
                                </Button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <Separator />

                      <div className="space-y-2">
                        <p className="text-ui-micro font-medium text-muted-foreground">
                          {isZh ? '还可以加这些源' : 'More sources to add'}
                        </p>
                        <div className="grid gap-2 sm:grid-cols-3">
                          {FEATURED_SOURCES.map((rec) => {
                            const isSubscribed = subscriptions.some((s) => s.url === rec.url)
                            return (
                              <Card key={rec.url} size="sm" className="gap-2">
                                <CardHeader>
                                  <CardTitle className="text-xs">{rec.title}</CardTitle>
                                  <CardDescription className="text-ui-micro leading-snug">
                                    {isZh ? rec.desc : rec.descEn}
                                  </CardDescription>
                                </CardHeader>
                                <CardContent className="flex items-center justify-between gap-2">
                                  <span className="max-w-[110px] truncate text-caption text-muted-foreground">{rec.url}</span>
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant={isSubscribed ? 'ghost' : 'secondary'}
                                    disabled={feedBusy || isSubscribed}
                                    onClick={() => void handleSubscribe(rec.url)}
                                  >
                                    {isSubscribed ? (
                                      <>
                                        <Check />
                                        <span>{isZh ? '已订阅' : 'Subscribed'}</span>
                                      </>
                                    ) : (
                                      <>
                                        <Plus />
                                        <span>{isZh ? '订阅' : 'Add'}</span>
                                      </>
                                    )}
                                  </Button>
                                </CardContent>
                              </Card>
                            )
                          })}
                        </div>
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* 筛选是「同一批条目的三种视角」，所以是 chips 而不是页签。 */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <ToggleGroup
                  type="single"
                  variant="outline"
                  size="sm"
                  spacing={0}
                  value={filter}
                  onValueChange={(value) => {
                    if (value) setFilter(value as FeedFilter)
                  }}
                  aria-label={isZh ? '筛选' : 'Filter'}
                >
                  <ToggleGroupItem value="latest" className="px-3 text-xs">
                    {isZh ? '最新' : 'Latest'}
                  </ToggleGroupItem>
                  <ToggleGroupItem value="unread" className="px-3 text-xs">
                    {isZh ? `未读 ${counts.unread}` : `Unread ${counts.unread}`}
                  </ToggleGroupItem>
                  <ToggleGroupItem value="saved" className="px-3 text-xs">
                    {isZh ? `收藏 ${counts.saved}` : `Saved ${counts.saved}`}
                  </ToggleGroupItem>
                </ToggleGroup>

                <span className="text-caption text-muted-foreground">
                  {isZh
                    ? `本地缓存 ${feedItems.length} 条 · 收藏不参与清理`
                    : `${feedItems.length} cached locally · saved entries are never pruned`}
                </span>
              </div>

              {feedBusy && feedItems.length === 0 ? (
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {[0, 1, 2].map((i) => (
                    <Skeleton key={i} className="h-44 rounded-xl" />
                  ))}
                </div>
              ) : filteredFeedItems.length === 0 ? (
                <Empty className="border border-dashed border-border py-14">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      {filter === 'saved' ? <Bookmark /> : <Rss />}
                    </EmptyMedia>
                    <EmptyTitle>
                      {feedItems.length === 0
                        ? isZh
                          ? '还没有条目'
                          : 'No entries yet'
                        : filter === 'saved'
                          ? isZh
                            ? '还没有收藏的条目'
                            : 'Nothing saved yet'
                          : filter === 'unread'
                            ? isZh
                              ? '全部读过了'
                              : 'All caught up'
                            : isZh
                              ? '没有匹配的条目'
                              : 'No matching entries'}
                    </EmptyTitle>
                    <EmptyDescription className="text-xs">
                      {feedItems.length === 0
                        ? isZh
                          ? '点击「立即刷新」拉取订阅内容；离线时这里会显示本地缓存。'
                          : 'Hit Refresh to pull entries; cached items show up when offline.'
                        : isZh
                          ? '换个筛选条件或清空搜索词。'
                          : 'Try another filter or clear the search.'}
                    </EmptyDescription>
                  </EmptyHeader>
                  {feedItems.length === 0 && subscriptions.length > 0 && (
                    <EmptyContent>
                      <Button type="button" variant="outline" size="sm" disabled={feedBusy} onClick={() => void refreshFeedItems(true)}>
                        <RefreshCw className={feedBusy ? 'animate-spin' : ''} />
                        <span>{isZh ? '立即刷新' : 'Refresh now'}</span>
                      </Button>
                    </EmptyContent>
                  )}
                </Empty>
              ) : viewMode === 'grid' ? (
                <FadeIn
                  key={`grid-${filter}-${searchQuery}`}
                  className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
                >
                  {filteredFeedItems.map((item) => (
                    <Card
                      key={item.id}
                      className={cn(
                        'group gap-3 transition-shadow hover:ring-foreground/20',
                        item.read ? '' : 'ring-1 ring-amber-500/20',
                      )}
                    >
                      {item.imageUrl && (
                        <img
                          src={item.imageUrl}
                          alt=""
                          className="aspect-video w-full object-cover"
                          loading="lazy"
                        />
                      )}
                      <CardHeader>
                        <div className="flex items-center justify-between gap-2 text-ui-micro text-muted-foreground">
                          <span className="flex min-w-0 items-center gap-1.5">
                            {!item.read && (
                              <span className="size-1.5 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
                            )}
                            <span className="max-w-[180px] truncate">{item.feedTitle}</span>
                          </span>
                          <span className="flex shrink-0 items-center gap-1">
                            {formatDate(item.publishedAt) && (
                              <time dateTime={item.publishedAt} className="tabular-nums">
                                {formatDate(item.publishedAt)}
                              </time>
                            )}
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              className="text-muted-foreground"
                              aria-pressed={item.bookmarked}
                              title={item.bookmarked ? (isZh ? '取消收藏' : 'Remove from saved') : isZh ? '收藏（不会被清理）' : 'Save'}
                              aria-label={item.bookmarked ? (isZh ? '取消收藏' : 'Remove from saved') : isZh ? '收藏' : 'Save'}
                              onClick={() => void toggleBookmark(item)}
                            >
                              {item.bookmarked ? <BookmarkCheck className="text-amber-500" /> : <Bookmark />}
                            </Button>
                          </span>
                        </div>
                        <CardTitle className="line-clamp-2 font-serif text-base font-normal">{item.title}</CardTitle>
                        {item.summary && (
                          <CardDescription className="line-clamp-2 text-xs leading-relaxed">{item.summary}</CardDescription>
                        )}
                      </CardHeader>
                      <CardContent className="mt-auto flex items-center justify-between gap-2 text-xs">
                        {item.author ? (
                          <span className="truncate text-ui-micro text-muted-foreground">by {item.author}</span>
                        ) : (
                          <span />
                        )}
                        <Button
                          type="button"
                          variant="link"
                          size="sm"
                          className="h-auto gap-1 px-0 text-xs font-medium text-foreground"
                          onClick={() => openItem(item)}
                        >
                          <span>{isZh ? '阅读原文' : 'Read entry'}</span>
                          <ExternalLink />
                        </Button>
                      </CardContent>
                    </Card>
                  ))}
                </FadeIn>
              ) : (
                <div className="divide-y divide-border overflow-hidden rounded-xl border border-border">
                  {filteredFeedItems.map((item) => (
                    <div key={item.id} className="flex items-center gap-3 px-3 py-2.5 hover:bg-muted/30">
                      {!item.read && <span className="size-1.5 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />}
                      <button
                        type="button"
                        className="min-w-0 flex-1 text-left"
                        onClick={() => openItem(item)}
                      >
                        <div className="truncate text-sm text-foreground">{item.title}</div>
                        <div className="truncate text-ui-micro text-muted-foreground">
                          {[item.feedTitle, formatDate(item.publishedAt)].filter(Boolean).join(' · ')}
                        </div>
                      </button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        className="shrink-0 text-muted-foreground"
                        aria-pressed={item.bookmarked}
                        aria-label={item.bookmarked ? (isZh ? '取消收藏' : 'Remove from saved') : isZh ? '收藏' : 'Save'}
                        onClick={() => void toggleBookmark(item)}
                      >
                        {item.bookmarked ? <BookmarkCheck className="text-amber-500" /> : <Bookmark />}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </TabsContent>

            <TabsContent value="agents" className="mt-6">
              {/* 智能体广场：面板自带上手步骤、分类、搜索与视图切换，这里只负责承载。 */}
              <AgentPlazaPanel />
            </TabsContent>
          </Tabs>
        </div>
      </main>
    </div>
  )
}
