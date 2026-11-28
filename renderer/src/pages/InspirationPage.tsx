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
import { ScrollArea } from '@/components/ui/scroll-area'
import { Activity, useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  Bookmark,
  BookmarkCheck,
  Check,
  Download,
  ExternalLink,
  LayoutGrid,
  List,
  Loader2,
  Plus,
  RefreshCw,
  Rss,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { Browser } from '@wailsio/runtime'
import { AnimatePresence, motion } from 'motion/react'
import { toast } from 'sonner'

import { PageHeader } from '@/components/layout/PageHeader'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Empty,
  EmptyContent,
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
import { Skeleton } from '@/components/ui/skeleton'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { PlatformMark } from '@/components/ui/PlatformMark'
import { ArticleWebPane } from '@/components/webview/ArticleWebPane'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { AgentPlazaPanel } from '@/features/agents/AgentPlazaPanel'
import { IdeaForge } from '@/features/inspiration/IdeaForge'
import { exportArticlePdf, readArticleDocument } from '@/lib/desktop/article-document'
import { FadeIn, useDrawerPane } from '@/lib/ui/motion-presets'
import { cn } from '@/lib/utils'
import { usePreferences } from '@/store/preferences'
import {
  ListInspirationFeedItems,
  ListInspirationSubscriptions,
  MarkInspirationFeedItemRead,
  RefreshInspirationFeeds,
  RefreshInspirationSource,
  SearchWechatAccounts,
  SetInspirationFeedItemBookmark,
  SubscribeInspirationFeed,
  SubscribeWechatAccount,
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
  kind?: string
  fakeId?: string
  avatarUrl?: string
}

interface WechatAccountResult {
  fakeId: string
  nickName: string
  avatarUrl?: string
  signature?: string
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
  feedKind?: string
  read: boolean
  bookmarked: boolean
}

/** 右侧文章预览栏的宽度：布局与显隐动画共用，避免两处各写一个 420。 */
const PANE_WIDTH = 420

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
  /** 来源列选中的订阅 id；null 表示「全部」。条目靠 feedId 归属到订阅。 */
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null)
  /** 右栏正在用网页视图查看的条目（公众号与 RSS 都走这里）。 */
  const [viewingItem, setViewingItem] = useState<FeedItem | null>(null)
  /** 右栏网页视图 guest 的 webContents.id：正文提取与导出 PDF 都按它定位那个页面。 */
  const [paneGuestId, setPaneGuestId] = useState<number | null>(null)
  /** 每次自增就让网页视图换一个实例重载；也兼作「命中验证页后重试」的入口。 */
  const [paneReloadToken, setPaneReloadToken] = useState(0)
  const [paneReloading, setPaneReloading] = useState(false)
  const [sourcePullBusy, setSourcePullBusy] = useState(false)
  const [exportingPdf, setExportingPdf] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [viewMode, setViewMode] = useState<'grid' | 'compact'>('grid')

  const [subscriptions, setSubscriptions] = useState<FeedSubscription[]>([])
  const [feedItems, setFeedItems] = useState<FeedItem[]>([])
  const [feedURL, setFeedURL] = useState('')
  const [feedBusy, setFeedBusy] = useState(false)
  const [feedError, setFeedError] = useState('')
  const [sourceDialogOpen, setSourceDialogOpen] = useState(false)
  const [wechatQuery, setWechatQuery] = useState('')
  const [wechatResults, setWechatResults] = useState<WechatAccountResult[]>([])
  const [wechatSearching, setWechatSearching] = useState(false)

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
      const subs = await ListInspirationSubscriptions()
      setSubscriptions((subs ?? []) as FeedSubscription[])
    } catch {
      // 订阅列表读取失败不阻断下面的拉取
    }
    try {
      const items = await RefreshInspirationFeeds(force)
      const list = (items ?? []) as FeedItem[]
      setFeedItems(list)
      const subs = await ListInspirationSubscriptions()
      setSubscriptions((subs ?? []) as FeedSubscription[])
      if (force) {
        const wechat = list.filter((item) => item.feedKind === 'wechat').length
        toast.success(
          isZh
            ? `已刷新，共 ${list.length} 条${wechat > 0 ? `（公众号 ${wechat} 条）` : ''}`
            : `Refreshed, ${list.length} entries`,
        )
      }
    } catch (err) {
      setFeedError(err instanceof Error ? err.message : String(err))
      try {
        const subs = await ListInspirationSubscriptions()
        setSubscriptions((subs ?? []) as FeedSubscription[])
      } catch {
        // ignore
      }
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
      setSubscriptions((await ListInspirationSubscriptions() ?? []) as FeedSubscription[])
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
      // 退掉的正是当前选中的来源：回到「全部」，别把界面停在一条已经消失的来源上。
      if (selectedSourceId === id) setSelectedSourceId(null)
      await refreshFeedItems(false)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      toast.error(isZh ? `退订失败: ${msg}` : `Unsubscribe failed: ${msg}`)
      setFeedBusy(false)
    }
  }

  const searchWechatAccounts = async () => {
    const query = wechatQuery.trim()
    if (!query) return
    setWechatSearching(true)
    try {
      const list = await SearchWechatAccounts(query)
      setWechatResults((list ?? []) as WechatAccountResult[])
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      toast.error(isZh ? `搜索公众号失败: ${msg}` : `Search failed: ${msg}`)
    } finally {
      setWechatSearching(false)
    }
  }

  const subscribeWechatAccount = async (account: WechatAccountResult) => {
    try {
      await SubscribeWechatAccount(account.fakeId, account.nickName, account.avatarUrl ?? '')
      setSubscriptions((await ListInspirationSubscriptions() ?? []) as FeedSubscription[])
      toast.success(isZh ? `已订阅公众号「${account.nickName}」` : `Subscribed to ${account.nickName}`)
      await refreshFeedItems(true)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      toast.error(isZh ? `订阅公众号失败: ${msg}` : `Subscribe failed: ${msg}`)
    }
  }

  /** 列表与右侧网页视图是同一批条目的两个视角，收藏状态写一次、两边一起变。 */
  const applyBookmark = (id: string, bookmarked: boolean) => {
    setFeedItems((prev) => prev.map((entry) => (entry.id === id ? { ...entry, bookmarked } : entry)))
    setViewingItem((current) => (current && current.id === id ? { ...current, bookmarked } : current))
  }

  /**
   * 收藏走 Go 侧落盘（不是 localStorage）：条目本身存在那边，状态跟条目一起存才
   * 不会在刷新后错位。乐观更新，失败回滚。
   */
  const toggleBookmark = async (item: FeedItem) => {
    const next = !item.bookmarked
    applyBookmark(item.id, next)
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
      applyBookmark(item.id, !next)
      const msg = err instanceof Error ? err.message : String(err)
      toast.error(isZh ? `收藏失败: ${msg}` : `Bookmark failed: ${msg}`)
    }
  }

  /**
   * 打开原文：公众号与 RSS 都进右栏网页视图，不再调系统浏览器——右栏有导出、收藏，
   * 阅读位置也留在应用里。顺手标已读（写盘失败不打扰用户，这只是个标记）。
   */
  const openItem = (item: FeedItem) => {
    // 换文章就换了 guest，旧的 webContents.id 立刻作废，等新页面 dom-ready 再登记。
    setPaneGuestId(null)
    setPaneReloading(true)
    setViewingItem(item)
    if (item.read) return
    setFeedItems((prev) => prev.map((entry) => (entry.id === item.id ? { ...entry, read: true } : entry)))
    void MarkInspirationFeedItemRead(item.id, true).catch(() => undefined)
  }

  /** 右栏网页视图的 guest 就绪：登记 webContents.id，并结束「加载中」状态。 */
  const handlePaneReady = (webContentsId: number) => {
    setPaneGuestId(webContentsId)
    setPaneReloading(false)
  }

  /** 重新加载右栏这一页：换一个实例（新的 guest），命中验证页时也用它重试。 */
  const reloadPane = () => {
    setPaneGuestId(null)
    setPaneReloading(true)
    setPaneReloadToken((token) => token + 1)
  }

  const closeViewingItem = () => {
    setViewingItem(null)
    setPaneGuestId(null)
    setPaneReloading(false)
  }

  /**
   * 导出当前文章为 PDF。先用文章文档取标题（同一份文档将来喂给 AI 提炼），
   * 再让主进程把懒加载图催到位后 printToPDF 打印真实渲染结果。
   */
  const handleExportPdf = async () => {
    if (paneGuestId == null || !viewingItem) return
    setExportingPdf(true)
    try {
      const doc = await readArticleDocument(paneGuestId)
      const exported = await exportArticlePdf(paneGuestId, doc.title || viewingItem.title)
      if (!exported) return
      const missing = exported.imageTotal - exported.imageLoaded
      if (missing > 0) {
        toast.warning(
          isZh
            ? `已导出，但有 ${missing} 张图片未加载成功：${exported.filePath}`
            : `Exported, but ${missing} image(s) failed to load: ${exported.filePath}`,
        )
      } else {
        toast.success(isZh ? `已导出：${exported.filePath}` : `Exported: ${exported.filePath}`)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      toast.error(isZh ? `导出失败: ${msg}` : `Export failed: ${msg}`)
    } finally {
      setExportingPdf(false)
    }
  }

  /** 只拉当前选中的这一个来源：全量刷新慢，也更容易撞公众号接口的频率限制。 */
  const pullSelectedSource = async () => {
    if (!selectedSourceId) return
    setSourcePullBusy(true)
    try {
      const items = await RefreshInspirationSource(selectedSourceId)
      setFeedItems((items ?? []) as FeedItem[])
      const sub = subscriptions.find((entry) => entry.id === selectedSourceId)
      toast.success(isZh ? `已拉取「${sub?.title ?? ''}」` : `Pulled ${sub?.title ?? ''}`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      toast.error(isZh ? `拉取失败: ${msg}` : `Pull failed: ${msg}`)
    } finally {
      setSourcePullBusy(false)
    }
  }

  /** 来源列只做「按来源看」这一件事；未读/收藏/搜索是同一批条目的视角，继续留在列表上方。 */
  const sourceItems = useMemo(
    () => (selectedSourceId ? feedItems.filter((item) => item.feedId === selectedSourceId) : feedItems),
    [feedItems, selectedSourceId],
  )

  const counts = useMemo(() => {
    let unread = 0
    let saved = 0
    for (const item of sourceItems) {
      if (!item.read) unread += 1
      if (item.bookmarked) saved += 1
    }
    return { unread, saved }
  }, [sourceItems])

  /** 来源列每行的未读数（按全部条目统计，不受当前筛选影响）。 */
  const unreadBySource = useMemo(() => {
    const map = new Map<string, number>()
    for (const item of feedItems) {
      if (item.read) continue
      map.set(item.feedId, (map.get(item.feedId) ?? 0) + 1)
    }
    return map
  }, [feedItems])

  /** 全部未读：来源列「全部文章」那一行用，不能跟着选中来源变。 */
  const totalUnread = feedItems.reduce((count, item) => (item.read ? count : count + 1), 0)

  const filteredFeedItems = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()
    return sourceItems.filter((item) => {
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
  }, [sourceItems, filter, searchQuery])

  const formatDate = (value?: string) => {
    if (!value) return ''
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return ''
    // 公众号这类源里常有几年前的旧文，只给「几月几日」会看成今年的，跨年时补上年份。
    const sameYear = date.getFullYear() === new Date().getFullYear()
    return date.toLocaleDateString(
      isZh ? 'zh-CN' : 'en-US',
      sameYear ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' },
    )
  }

  const rssSubs = subscriptions.filter((s) => s.kind !== 'wechat' && s.kind !== 'xiaohongshu')
  const wechatSubs = subscriptions.filter((s) => s.kind === 'wechat')
  const xhsSubs = subscriptions.filter((s) => s.kind === 'xiaohongshu')

  /**
   * 卡片网格列数。来源列固定占 232px，右栏再占 420px，所以不能只看视口宽度：
   * 右栏开着时列表只剩六百多像素，硬排三列每张卡片不到 200px。
   */
  const gridCols = viewingItem ? 'sm:grid-cols-2' : 'sm:grid-cols-2 xl:grid-cols-3'

  /** 右栏网页视图的显隐动效（宽度抽屉，配合下面的 AnimatePresence）。 */
  const paneMotion = useDrawerPane(PANE_WIDTH)

  /** 来源列的分组；空组不渲染，小红书接入后会自动多一组。 */
  const sourceGroups = [
    { key: 'wechat', label: isZh ? '公众号' : 'WeChat', subs: wechatSubs },
    { key: 'rss', label: 'RSS', subs: rssSubs },
    { key: 'xiaohongshu', label: isZh ? '小红书' : 'Xiaohongshu', subs: xhsSubs },
  ].filter((group) => group.subs.length > 0)

  const renderSubs = (list: FeedSubscription[]) =>
    list.length === 0 ? (
      <p className="text-xs text-muted-foreground">{isZh ? '暂无订阅。' : 'No subscriptions yet.'}</p>
    ) : (
      <div className="divide-y divide-border overflow-hidden rounded-lg border border-border">
        {list.map((sub) => (
          <div key={sub.id} className="flex items-center justify-between gap-3 px-3 py-2">
            <div className="flex min-w-0 items-center gap-2">
              {sub.kind === 'wechat' ? (
                sub.avatarUrl ? (
                  <img src={sub.avatarUrl} alt="" className="size-6 rounded-full object-cover" referrerPolicy="no-referrer" />
                ) : (
                  <PlatformMark platform="wechat_mp" size={16} />
                )
              ) : (
                <Rss className="size-4 shrink-0 text-amber-500" />
              )}
              <div className="min-w-0">
                <div className="truncate text-xs font-medium text-foreground">{sub.title || sub.url}</div>
                <div className="truncate text-ui-micro text-muted-foreground">
                  {sub.kind === 'wechat' ? (isZh ? '公众号' : 'WeChat account') : sub.url}
                </div>
                {sub.lastError ? <div className="mt-0.5 text-ui-micro text-destructive">{sub.lastError}</div> : null}
              </div>
            </div>
            <Button type="button" variant="ghost" size="xs" onClick={() => handleUnsubscribe(sub.id, sub.title || sub.url)} title={isZh ? '取消订阅此源' : 'Unsubscribe'}>
              <Trash2 /><span>{isZh ? '退订' : 'Unsubscribe'}</span>
            </Button>
          </div>
        ))}
      </div>
    )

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
          ) : undefined
        }
      />

      {/* 内容区本身不滚动，左右两栏各自撑满整块高度：右栏是网页视图，从页头下方
          一直到底；左栏顶部是页签与筛选工具条，下方列表自己滚动。
          内边距放在滚动内容里而不是页面外壳上，滚动条才能落在窗口最右侧，内容仍居中。 */}
      <main className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 w-full flex-1 items-stretch">
          <Tabs value={activeTab} onValueChange={selectTab} className="min-h-0 min-w-0 flex-1 gap-0">
            <div className="shrink-0 px-6 pt-6 lg:px-8">
              <div className="flex w-full flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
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
                    <Button type="button" size="sm" variant="outline" className="gap-1.5" onClick={() => setSourceDialogOpen(true)}>
                      <Rss />
                      <span>{isZh ? `来源 ${subscriptions.length}` : `Sources ${subscriptions.length}`}</span>
                    </Button>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      aria-label={isZh ? '刷新' : 'Refresh'}
                      title={isZh ? '刷新' : 'Refresh'}
                      disabled={feedBusy}
                      onClick={() => void refreshFeedItems(true)}
                    >
                      <RefreshCw className={feedBusy ? 'animate-spin' : ''} />
                    </Button>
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
            </div>

            <TabsContent value="feeds" className="flex min-h-0 flex-1">
              {/* 来源列：按公众号 / RSS 分组列出订阅，点一行只看该来源的文章。
                  条目与订阅靠 feedId 对应（Go 侧写入时 feedId = 订阅 id）。
                  右栏打开时只在 xl 以上同时保留来源列——更窄的宽度让给文章本体。 */}
              <nav
                className={cn(
                  'w-[232px] shrink-0 flex-col border-r border-border',
                  viewingItem ? 'hidden xl:flex' : 'hidden md:flex',
                )}
                aria-label={isZh ? '来源' : 'Sources'}
              >
                <div className="flex shrink-0 items-baseline justify-between gap-2 px-6 pb-2 pt-6">
                  <span className="text-ui-micro font-medium text-muted-foreground">{isZh ? '来源' : 'Sources'}</span>
                  <span className="text-ui-micro text-muted-foreground tabular-nums">{subscriptions.length}</span>
                </div>
                <ScrollArea className="min-h-0 flex-1" contentClassName="px-3 pb-6">
                  <button
                    type="button"
                    onClick={() => setSelectedSourceId(null)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-xs',
                      selectedSourceId === null
                        ? 'bg-muted font-medium text-foreground'
                        : 'text-muted-foreground hover:bg-muted/40',
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">{isZh ? '全部文章' : 'All entries'}</span>
                    {totalUnread > 0 && (
                      <span className="shrink-0 rounded-sm bg-foreground/10 px-1 text-ui-micro tabular-nums text-muted-foreground">
                        {totalUnread}
                      </span>
                    )}
                  </button>

                  {sourceGroups.map((group) => (
                    <div key={group.key} className="mt-3">
                      <div className="px-3 pb-1 text-ui-micro font-medium text-muted-foreground">{group.label}</div>
                      {group.subs.map((sub) => {
                        const unread = unreadBySource.get(sub.id) ?? 0
                        const active = selectedSourceId === sub.id
                        return (
                          <button
                            key={sub.id}
                            type="button"
                            title={sub.title || sub.url}
                            onClick={() => setSelectedSourceId(sub.id)}
                            className={cn(
                              'flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-xs',
                              active ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:bg-muted/40',
                            )}
                          >
                            {sub.avatarUrl ? (
                              <img
                                src={sub.avatarUrl}
                                alt=""
                                className="size-4 shrink-0 rounded-full object-cover"
                                referrerPolicy="no-referrer"
                              />
                            ) : sub.kind === 'wechat' ? (
                              <PlatformMark platform="wechat_mp" size={14} />
                            ) : (
                              <Rss className="size-3.5 shrink-0" />
                            )}
                            <span className="min-w-0 flex-1 truncate">{sub.title || sub.url}</span>
                            {unread > 0 && (
                              <span className="shrink-0 rounded-sm bg-foreground/10 px-1 text-ui-micro tabular-nums text-muted-foreground">
                                {unread}
                              </span>
                            )}
                          </button>
                        )
                      })}
                    </div>
                  ))}
                </ScrollArea>
              </nav>

              <ScrollArea className="min-h-0 flex-1">
                <div className="space-y-6 px-6 py-6 lg:px-8">

                  {/* 提炼区块在源之上：想法是这批条目的产物，摆在这里因果关系才看得见。
                      输入跟着来源列走——选中某个来源时，提炼的也是这个来源的文章。 */}
                  <IdeaForge items={sourceItems} isZh={isZh} />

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

                    <div className="flex items-center gap-3">
                      <span className="text-caption text-muted-foreground">
                        {isZh
                          ? `本地缓存 ${sourceItems.length} 条 · 收藏不参与清理`
                          : `${sourceItems.length} cached locally · saved entries are never pruned`}
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={!selectedSourceId || sourcePullBusy}
                        title={
                          selectedSourceId
                            ? isZh
                              ? '只拉取左侧选中的这个来源'
                              : 'Pull only the source selected on the left'
                            : isZh
                              ? '先在左侧选择一个来源'
                              : 'Pick a source on the left first'
                        }
                        onClick={() => void pullSelectedSource()}
                      >
                        <RefreshCw className={sourcePullBusy ? 'animate-spin' : ''} />
                        <span>{isZh ? '拉取' : 'Pull'}</span>
                      </Button>
                    </div>
                  </div>

                  {feedBusy && feedItems.length === 0 ? (
                    <div className={cn('grid gap-4', gridCols)}>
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
                          {filter === 'saved'
                            ? isZh
                              ? '还没有收藏的条目'
                              : 'Nothing saved yet'
                            : filter === 'unread'
                              ? isZh
                                ? '全部读过了'
                                : 'All caught up'
                              : sourceItems.length === 0
                                ? selectedSourceId
                                  ? isZh
                                    ? '这个来源还没有条目'
                                    : 'This source has no entries yet'
                                  : isZh
                                    ? '还没有条目'
                                    : 'No entries yet'
                                : isZh
                                  ? '没有匹配的条目'
                                  : 'No matching entries'}
                        </EmptyTitle>
                      </EmptyHeader>
                      {sourceItems.length === 0 && subscriptions.length > 0 && (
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
                      className={cn('grid gap-4', gridCols)}
                    >
                      {filteredFeedItems.map((item) => (
                        <Card
                          key={item.id}
                          onClick={() => openItem(item)}
                          className={cn(
                            'group cursor-pointer gap-3 transition-shadow hover:ring-foreground/20',
                            item.read ? '' : 'ring-1 ring-amber-500/20',
                          )}
                        >
                          {item.imageUrl && item.feedKind !== 'wechat' && (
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
                                {item.feedKind === 'wechat' ? <PlatformMark platform="wechat_mp" size={12} /> : null}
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
                                  onClick={(event) => {
                                    event.stopPropagation()
                                    void toggleBookmark(item)
                                  }}
                                >
                                  {item.bookmarked ? <BookmarkCheck className="text-amber-500" /> : <Bookmark />}
                                </Button>
                              </span>
                            </div>
                            <CardTitle className="font-serif text-base font-normal">
                              {/* 整卡可点负责鼠标；键盘与读屏走这个真按钮，避免 role="button" 把收藏按钮压平。 */}
                              <button
                                type="button"
                                className="line-clamp-2 text-left"
                                onClick={(event) => {
                                  event.stopPropagation()
                                  openItem(item)
                                }}
                              >
                                {item.title}
                              </button>
                            </CardTitle>
                            {item.summary && (
                              <CardDescription className="line-clamp-2 text-xs leading-relaxed">{item.summary}</CardDescription>
                            )}
                          </CardHeader>
                          {item.author && (
                            <CardContent className="mt-auto flex items-center gap-2 text-xs">
                              <span className="truncate text-ui-micro text-muted-foreground">by {item.author}</span>
                            </CardContent>
                          )}
                        </Card>
                      ))}
                    </FadeIn>
                  ) : (
                    <div className="divide-y divide-border overflow-hidden rounded-xl border border-border">
                      {filteredFeedItems.map((item) => (
                        <div key={item.id} className="flex items-center gap-3 px-3 py-2.5 hover:bg-muted/30">
                          <button
                            type="button"
                            className="min-w-0 flex-1 text-left"
                            onClick={() => openItem(item)}
                          >
                            <div className="flex items-center gap-1.5">
                              <span className="min-w-0 truncate text-sm text-foreground">{item.title}</span>
                              {!item.read && <span className="size-1.5 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />}
                            </div>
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
                </div>
              </ScrollArea>
            </TabsContent>

            <TabsContent scrollable value="agents" className="min-h-0 flex-1">
              <div className="mx-auto w-full max-w-7xl px-6 py-6 lg:px-8">
                {/* 智能体广场：面板自带上手步骤、分类、搜索与视图切换，这里只负责承载。 */}
                <AgentPlazaPanel />
              </div>
            </TabsContent>
          </Tabs>

          {/* 公众号文章网页视图：贴边的右侧栏，展开/收起走宽度抽屉动画（见 useDrawerPane）。
              内层固定 PANE_WIDTH：动画期间内容被裁切，而不是一路被挤变形。 */}
          <Activity mode={activeTab === 'feeds' ? 'visible' : 'hidden'}>
          <AnimatePresence initial={false}>
            {viewingItem ? (
              <motion.aside
                key="article-pane"
                {...paneMotion}
                className="hidden shrink-0 flex-col overflow-hidden border-l border-border bg-background lg:flex"
              >
                <div className="flex h-full flex-col" style={{ width: PANE_WIDTH }}>
                  <div className="flex min-h-12 shrink-0 items-center gap-2 border-b border-border px-4 py-2">
                    {viewingItem.feedKind === 'wechat' ? (
                      <PlatformMark platform="wechat_mp" size={16} />
                    ) : (
                      <Rss className="size-4 shrink-0 text-muted-foreground" />
                    )}
                    <span className="min-w-0 flex-1 truncate text-ui font-medium" title={viewingItem.title}>
                      {viewingItem.title}
                    </span>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      className="text-muted-foreground"
                      disabled={paneReloading}
                      aria-label={isZh ? '重新加载' : 'Reload'}
                      title={isZh ? '重新加载（命中微信验证页时用它重试）' : 'Reload (also retries a WeChat verification page)'}
                      onClick={reloadPane}
                    >
                      <RefreshCw className={paneReloading ? 'animate-spin' : ''} />
                    </Button>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      className="text-muted-foreground"
                      disabled={paneGuestId == null || exportingPdf}
                      aria-label={isZh ? '导出为 PDF' : 'Export as PDF'}
                      title={isZh ? '导出为 PDF' : 'Export as PDF'}
                      onClick={() => void handleExportPdf()}
                    >
                      {exportingPdf ? <Loader2 className="animate-spin" /> : <Download />}
                    </Button>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      className="text-muted-foreground"
                      aria-label={isZh ? '在浏览器中打开' : 'Open in browser'}
                      title={isZh ? '在浏览器中打开' : 'Open in browser'}
                      onClick={() => void Browser.OpenURL(viewingItem.url)}
                    >
                      <ExternalLink />
                    </Button>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      className="text-muted-foreground"
                      aria-pressed={viewingItem.bookmarked}
                      aria-label={viewingItem.bookmarked ? (isZh ? '取消收藏' : 'Remove from saved') : isZh ? '收藏' : 'Save'}
                      title={viewingItem.bookmarked ? (isZh ? '取消收藏' : 'Remove from saved') : isZh ? '收藏（不会被清理）' : 'Save'}
                      onClick={() => void toggleBookmark(viewingItem)}
                    >
                      {viewingItem.bookmarked ? <BookmarkCheck className="text-amber-500" /> : <Bookmark />}
                    </Button>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      aria-label={isZh ? '关闭预览' : 'Close preview'}
                      title={isZh ? '关闭预览' : 'Close preview'}
                      onClick={closeViewingItem}
                    >
                      <X />
                    </Button>
                  </div>
                  <div className="min-h-0 flex-1">
                    <ArticleWebPane
                      key={`${viewingItem.id}:${paneReloadToken}`}
                      url={viewingItem.url}
                      instanceKey={viewingItem.feedKind === 'wechat' ? 'wechat_mp' : 'rss'}
                      onReady={handlePaneReady}
                    />
                  </div>
                </div>
              </motion.aside>
            ) : null}
          </AnimatePresence>
          </Activity>

          <Dialog open={sourceDialogOpen} onOpenChange={setSourceDialogOpen}>
            <DialogContent className="sm:max-w-2xl max-h-[85vh] grid-rows-[auto_minmax(0,1fr)]">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <Rss className="size-4 text-muted-foreground" aria-hidden />
                  {isZh ? '订阅源' : 'Feed sources'}
                </DialogTitle>
                <DialogDescription>
                  {isZh ? '按来源分类管理：RSS、微信公众号、小红书。' : 'Manage sources by type: RSS, WeChat and Xiaohongshu.'}
                </DialogDescription>
              </DialogHeader>

              <Tabs defaultValue="rss" className="flex min-h-0 flex-col gap-3">
                <TabsList className="self-start">
                  <TabsTrigger value="rss">{isZh ? 'RSS 订阅' : 'RSS'}</TabsTrigger>
                  <TabsTrigger value="wechat">{isZh ? '微信公众号' : 'WeChat'}</TabsTrigger>
                  <TabsTrigger value="xiaohongshu">{isZh ? '小红书' : 'Xiaohongshu'}</TabsTrigger>
                </TabsList>

                <TabsContent scrollable value="rss" className="min-h-0 pr-1" scrollContentClassName="space-y-4">
                  <section className="space-y-2">
                    <p className="text-ui-micro font-medium text-muted-foreground">{isZh ? '添加 RSS / Atom 源' : 'Add RSS / Atom feed'}</p>
                    <form onSubmit={(e) => { e.preventDefault(); void handleSubscribe() }}>
                      <InputGroup className="h-9">
                        <InputGroupAddon><Rss /></InputGroupAddon>
                        <InputGroupInput type="url" value={feedURL} onChange={(e) => setFeedURL(e.target.value)} placeholder={isZh ? '例如 https://example.com/feed.xml 或站点首页 URL' : 'e.g. https://site.com/feed.xml'} />
                        <InputGroupAddon align="inline-end">
                          <InputGroupButton type="submit" variant="default" size="xs" disabled={feedBusy || !feedURL.trim()}>
                            <Plus /><span>{isZh ? '添加订阅' : 'Subscribe'}</span>
                          </InputGroupButton>
                        </InputGroupAddon>
                      </InputGroup>
                    </form>
                  </section>
                  <section className="space-y-2">
                    <p className="text-ui-micro font-medium text-muted-foreground">{isZh ? `当前 RSS 订阅（${rssSubs.length}）` : `RSS subscriptions (${rssSubs.length})`}</p>
                    {renderSubs(rssSubs)}
                  </section>
                  <section className="space-y-2">
                    <p className="text-ui-micro font-medium text-muted-foreground">{isZh ? '还可以加这些源' : 'More sources to add'}</p>
                    <div className="grid gap-2 sm:grid-cols-3">
                      {FEATURED_SOURCES.map((rec) => {
                        const isSubscribed = rssSubs.some((s) => s.url === rec.url)
                        return (
                          <Card key={rec.url} size="sm" className="gap-2">
                            <CardHeader>
                              <CardTitle className="text-xs">{rec.title}</CardTitle>
                              <CardDescription className="text-ui-micro leading-snug">{isZh ? rec.desc : rec.descEn}</CardDescription>
                            </CardHeader>
                            <CardContent className="flex items-center justify-between gap-2">
                              <span className="max-w-[110px] truncate text-caption text-muted-foreground">{rec.url}</span>
                              <Button type="button" size="xs" variant={isSubscribed ? 'ghost' : 'secondary'} disabled={feedBusy || isSubscribed} onClick={() => void handleSubscribe(rec.url)}>
                                {isSubscribed ? <><Check /><span>{isZh ? '已订阅' : 'Subscribed'}</span></> : <><Plus /><span>{isZh ? '订阅' : 'Add'}</span></>}
                              </Button>
                            </CardContent>
                          </Card>
                        )
                      })}
                    </div>
                  </section>
                </TabsContent>

                <TabsContent scrollable value="wechat" className="min-h-0 pr-1" scrollContentClassName="space-y-4">
                  <section className="space-y-2">
                    <p className="text-ui-micro font-medium text-muted-foreground">{isZh ? '订阅公众号' : 'Subscribe to a WeChat account'}</p>
                    <form onSubmit={(e) => { e.preventDefault(); void searchWechatAccounts() }} className="flex items-center gap-2">
                      <InputGroup className="h-9 flex-1">
                        <InputGroupAddon><Search /></InputGroupAddon>
                        <InputGroupInput value={wechatQuery} onChange={(e) => setWechatQuery(e.target.value)} placeholder={isZh ? '输入公众号名称搜索…' : 'Search official accounts…'} />
                      </InputGroup>
                      <Button type="submit" size="sm" disabled={wechatSearching || !wechatQuery.trim()}>
                        {wechatSearching ? <Loader2 className="animate-spin" /> : <Search />}
                        {isZh ? '搜索' : 'Search'}
                      </Button>
                    </form>
                    {wechatResults.length > 0 ? (
                      <div className="divide-y divide-border overflow-hidden rounded-lg border border-border">
                        {wechatResults.map((acc) => {
                          const subscribed = wechatSubs.some((s) => s.fakeId === acc.fakeId)
                          return (
                            <div key={acc.fakeId} className="flex items-center gap-3 px-3 py-2">
                              {acc.avatarUrl ? (
                                <img src={acc.avatarUrl} alt="" className="size-8 rounded-full object-cover" referrerPolicy="no-referrer" />
                              ) : (
                                <span className="flex size-8 items-center justify-center rounded-full bg-muted text-muted-foreground">
                                  <PlatformMark platform="wechat_mp" size={16} />
                                </span>
                              )}
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-xs font-medium text-foreground">{acc.nickName || acc.fakeId}</div>
                                {acc.signature ? <div className="truncate text-ui-micro text-muted-foreground">{acc.signature}</div> : null}
                              </div>
                              <Button type="button" size="xs" variant={subscribed ? 'ghost' : 'secondary'} disabled={subscribed} onClick={() => void subscribeWechatAccount(acc)}>
                                {subscribed ? <><Check /><span>{isZh ? '已订阅' : 'Subscribed'}</span></> : <><Plus /><span>{isZh ? '订阅' : 'Add'}</span></>}
                              </Button>
                            </div>
                          )
                        })}
                      </div>
                    ) : null}
                  </section>
                  <section className="space-y-2">
                    <p className="text-ui-micro font-medium text-muted-foreground">{isZh ? `当前公众号订阅（${wechatSubs.length}）` : `WeChat subscriptions (${wechatSubs.length})`}</p>
                    {renderSubs(wechatSubs)}
                  </section>
                </TabsContent>

                <TabsContent scrollable value="xiaohongshu" className="min-h-0 pr-1">
                  <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border py-14 text-center">
                    <PlatformMark platform="xiaohongshu" size={28} />
                    <div className="space-y-1">
                      <p className="text-sm font-medium">{isZh ? '小红书订阅暂未开放' : 'Xiaohongshu subscriptions coming soon'}</p>
                      <p className="text-xs text-muted-foreground">{isZh ? '这里先作为来源分类占位，功能后续接入。' : 'Placeholder for this source type; coming later.'}</p>
                    </div>
                  </div>
                </TabsContent>
              </Tabs>
            </DialogContent>
          </Dialog>
        </div>
      </main>
    </div>
  )
}
