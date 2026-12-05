/**
 * 照片日志页 —— 叙事 + 博客 + 本地三个子页签。
 * 数据/交互逻辑与 web 后台 logs/page.tsx 一致（直接调用 @/lib/api 与 @/lib/db/client-db）；
 * 本地页签与叙事页签同构：左栏文档列表 + 右侧内容区（未选中时为空状态），
 * 文档来自本地 SQLite/IndexedDB，未连接站点也可创作。
 */
'use client'

import { ArticleOpeningState } from '@/pages/admin-logs/shared/ArticleOpeningState'
import { ImmersiveFrame } from '@/pages/admin-logs/shared/ImmersiveFrame'
import { useLocalArticleOpening } from '@/pages/admin-logs/shared/useLocalArticleOpening'

import * as App from '@/../bindings/mo-gallery-desktop/app'
import { toArticlePhoto } from '@/lib/api/desktop-library'
import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { toast } from 'sonner'
import { useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '@/contexts/AuthContext'
import { useOfficialAuth } from '@/contexts/OfficialAuthContext'
import { useCloudService } from '@/store/cloud-service'
import { GetAllPhotos } from '@/lib/api/desktop-library'
import { useLanguage } from '@/contexts/LanguageContext'
import { useSettingsNav } from '@/store/preferences'
import { useConnectSiteDialog } from '@/store/connect-site-dialog'
import { useAdmin, AdminLogsProvider } from '@/pages/admin-logs/layout'
import { type PhotoDto } from '@/lib/api'
import { StoriesTab } from '@/pages/admin-logs/StoriesTab'
import { BlogTab } from '@/pages/admin-logs/BlogTab'
import { CollapsibleListPane, LIST_PANE_COLLAPSED_KEY } from '@/pages/admin-logs/shared/CollapsibleListPane'
import { DraftListView, type LocalStoryDraft } from '@/pages/admin-logs/drafts/DraftListView'
import { PageHeader } from '@/components/layout/PageHeader'
import { useDesktopSiteIdentity } from '@/components/layout/useDesktopSiteIdentity'
import { Button } from '@/components/ui/button'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
import { useDataRevision } from '@/hooks/useDataRevision'
import {
  getAllDraftsFromDB,
  type BlogDraftData,
  type StoryEditorDraftData,
} from '@/lib/db/client-db'
import { PublishDialog } from '@/components/article-sync/PublishDialog'
import { DiffModal } from '@/components/article-sync/DiffModal'
import { SyncStatusBar } from '@/components/article-sync/SyncStatusBar'
import { ArticleDeleteDialog, type ArticleDeleteOption } from '@/components/article-sync/ArticleDeleteDialog'
import { useArticleSync } from '@/store/article-sync'
import {
  QUICK_STORY_KEY,
  deleteArticle,
  publishKindForKey,
  remoteRefsList,
  remoteRefsOf,
  type ArticleDeleteScope,
  type ConflictItem,
  type ConflictResolution,
  type RemoteTarget,
} from '@/lib/article-sync/index'
import {
  BookOpen,
  FileArchive,
  Plus,
  Send,
} from 'lucide-react'
import { BoardTab, type BoardDraftOption } from '@/pages/admin-logs/board/BoardTab'
import { ArticleSidebar } from '@/pages/admin-logs/shared/ArticleSidebar'
import { getDraftStoryCover } from '@/pages/admin-logs/drafts/draft-cover'
import { deriveStatus } from '@/pages/admin-logs/shared/draft-status'
import { publishedArticleLinks } from '@/lib/article-sync/public-links'
import type { WritingTimelineDocument } from '@/pages/admin-logs/timeline/writing-timeline'

type JournalSubTab = 'blog' | 'stories' | 'drafts' | 'board'

function JournalSubTabNav({
  activeSubTab,
  onTabClick,
  totalDrafts,
  connected,
  t,
}: {
  activeSubTab: JournalSubTab
  onTabClick: (tab: JournalSubTab) => void
  totalDrafts: number
  connected: boolean
  t: (key: string) => string
}) {
  // 博客页签暂时收起：博客编辑器仍在（本地草稿里已有的博客文章照样能打开），
  // 只是不再从这里进入远端博客列表。
  const remoteOptions = connected
    ? [
      { value: 'stories' as const, icon: BookOpen, label: t('nav.story'), title: t('admin.double_click_refresh') },
    ]
    : []
  return (
    <SegmentedTabs
      size="sm"
      ariaLabel={t('admin.logs')}
      // 页头里按内容宽排：fill 会把页签拉到整行宽，把标题和新建按钮挤开。
      className="min-w-0 shrink-0"
      fill={false}
      value={activeSubTab === 'board' ? 'drafts' : activeSubTab}
      onChange={onTabClick}
      options={[
        ...remoteOptions,
        {
          value: 'drafts' as const,
          icon: FileArchive,
          label: t('admin.local'),
          title: t('admin.double_click_refresh'),
          trailing: (active: boolean) => totalDrafts > 0 ? (
            <span
              className="rounded-full px-1.5 py-0.5 text-[9px] leading-none"
              style={{
                backgroundColor: active ? 'var(--primary)' : 'var(--accent)',
                color: active ? 'var(--primary-foreground)' : 'var(--accent-foreground)',
              }}
            >
              {totalDrafts}
            </span>
          ) : null,
        },
      ]}
    />
  )
}

export function PhotoJournalPage() {
  return (
    <AdminLogsProvider>
      <PhotoJournalContent />
    </AdminLogsProvider>
  )
}

function PhotoJournalContent() {
  const { t } = useLanguage()
  const { token, isAuthenticated } = useAuth()
  const { user: officialUser, baseUrl: officialBaseUrl } = useOfficialAuth()
  const { siteBaseUrl } = useDesktopSiteIdentity(isAuthenticated)
  const publicSites = useMemo(() => ({
    site: siteBaseUrl,
    mo: officialBaseUrl && officialUser?.username
      ? `${officialBaseUrl.replace(/\/+$/, '')}/user/${encodeURIComponent(officialUser.username)}`
      : '',
  }), [siteBaseUrl, officialBaseUrl, officialUser?.username])
  const cloudService = useCloudService((state) => state.service)
  // R13：MO云 模式下叙事/博客写官网站点文章服务（CloudArticle），官方账号
  // 在线即视为已连接；自部署模式仍以站点会话为准。
  const siteConnected = (isAuthenticated && cloudService !== 'mo') || (cloudService === 'mo' && !!officialUser)
  // 发布目标可用性（本地优先，R3）：两朵云各自的登录态独立判定，未连接的目标
  // 不出现在发布弹窗里（点下去必然失败，不如不出）。
  const canPublishSite = isAuthenticated
  const canPublishMo = !!officialUser
  const availableTargets: RemoteTarget[] = useMemo(() => {
    const targets: RemoteTarget[] = []
    if (canPublishSite) targets.push('site')
    if (canPublishMo) targets.push('mo')
    return targets
  }, [canPublishMo, canPublishSite])
  const runPull = useArticleSync((state) => state.runPull)
  const pulling = useArticleSync((state) => state.pulling)
  const pullProgress = useArticleSync((state) => state.progress)
  const conflicts = useArticleSync((state) => state.conflicts)
  const surfacePublishConflict = useArticleSync((state) => state.surfacePublishConflict)
  const dropConflictsForKey = useArticleSync((state) => state.dropConflictsForKey)
  const resolveConflict = useArticleSync((state) => state.resolveConflict)
  const articleSyncRevision = useDataRevision('article-sync')
  // 本地 tab 的行内冲突标识：来自 article-sync store 的待裁决队列。
  const conflictKeys = useMemo(() => conflicts.map((item) => item.key), [conflicts])
  const conflictKeySet = useMemo(() => new Set(conflictKeys), [conflictKeys])
  // 发布弹窗：显式目标 + 可见性（R6）。
  const [publishKey, setPublishKey] = useState<string | null>(null)
  // 公众号发布弹窗（P1-a：应用内登录 + 发到草稿箱）。
  // 冲突处理：有冲突就直接摊开「云端 vs 本地」的渲染差异，中间不再套一层列表面板，
  // 裁决按钮全部在 diff 底部那一栏。允许点 X 关掉（顶部仍留指示），新增冲突会重新弹出
  // （显示数 > 已忽略数）。
  const [dismissedConflictCount, setDismissedConflictCount] = useState(0)
  const conflictPanelOpen = conflicts.length > dismissedConflictCount
  // 从哪篇文章点进来的：队列里有它就先显示它，否则按队列顺序取第一条。
  const [conflictFocusKey, setConflictFocusKey] = useState<string | null>(null)
  const [resolvingConflict, setResolvingConflict] = useState(false)
  const activeConflict = useMemo(() => {
    if (!conflictPanelOpen || conflicts.length === 0) return null
    if (conflictFocusKey) {
      const focused = conflicts.find((item) => item.key === conflictFocusKey)
      if (focused) return focused
    }
    return conflicts[0]
  }, [conflictFocusKey, conflictPanelOpen, conflicts])
  // 拉取进度、上次拉取时间与冲突入口都在左栏底部的 SyncStatusBar 里（本地页签）。
  // StoriesTab/BlogTab 以 token 作为「已连接」门控；MO云 用官方账号在线的
  // 哨兵值代替（真实凭证在官网会话里，不经过这个 prop）。
  const siteSessionToken = cloudService === 'mo' ? (officialUser ? 'mo-session' : token) : token
  const { settings } = useAdmin()
  const location = useLocation()
  const automationRequest = useMemo(() => {
    const params = new URLSearchParams(location.search)
    const documentId = params.get('automationDocument')?.trim() || ''
    const documentKind = params.get('automationKind')
    const source: 'draft' | 'database' = params.get('automationSource') === 'database' ? 'database' : 'draft'
    return documentId && (documentKind === 'story' || documentKind === 'blog')
      ? { documentId, documentKind, source }
      : null
  }, [location.search])
  // 「云端资源库 → 照片右键 → 信息 → 本机文章」交接：带草稿键直接落到对应编辑器
  const localDraftKey = useMemo(() => {
    const params = new URLSearchParams(location.search)
    return params.get('localDraftKey')?.trim() || ''
  }, [location.search])
  // 首页照片流「写叙事」交接：带选中照片直接进入新建叙事
  const newStoryPhotoIds = useMemo(() => {
    const params = new URLSearchParams(location.search)
    return (params.get('newStoryPhotos') ?? '').split(',').map(id => id.trim()).filter(Boolean)
  }, [location.search])
  const [photos, setPhotos] = useState<PhotoDto[]>([])

  // 本地优先（R4）：「本地」页签是唯一编辑入口，默认落在它上面；
  // 叙事/博客页签已降级为远端只读浏览，不再作为首屏编辑入口。
  const [activeSubTab, setActiveSubTab] = useState<JournalSubTab>('drafts')
  const [sidebarView, setSidebarView] = useState<'articles' | 'timeline'>('articles')
  const writingRevision = useDataRevision(...(sidebarView === 'timeline' ? ['writing-history'] as const : []))

  // 草稿编辑态：从草稿列表进入叙事/博客编辑器时保持草稿页签与左栏列表不变，
  // 右侧由对应的编辑器容器显示（StoriesTab/BlogTab 以 hideListPane 隐藏其自带列表栏）
  const [draftEditKind, setDraftEditKind] = useState<'story' | 'blog' | null>(null)
  const articleOpening = useLocalArticleOpening(t('admin.board_card_link_missing'))

  // 断连站点时回到草稿页签（叙事/博客列表是云端内容）；编辑中的内容有防抖自动落盘兜底
  const wasAuthenticatedRef = useRef(siteConnected)
  useEffect(() => {
    if (wasAuthenticatedRef.current && !siteConnected) {
      setActiveSubTab('drafts')
    }
    wasAuthenticatedRef.current = siteConnected
  }, [siteConnected])

  useEffect(() => {
    if (automationRequest) setActiveSubTab(automationRequest.documentKind === 'blog' ? 'blog' : 'stories')
  }, [automationRequest])

  const [storyDraft, setStoryDraft] = useState<LocalStoryDraft | null>(null)
  const [blogDrafts, setBlogDrafts] = useState<BlogDraftData[]>([])
  const [storyEditorDrafts, setStoryEditorDrafts] = useState<StoryEditorDraftData[]>([])
  // 叙事编辑草稿的本地封面预览（待上传图片 object URL，随 loadDrafts 统一 revoke）
  const [storyEditorCovers, setStoryEditorCovers] = useState<Record<string, string>>({})
  const [loadingDrafts, setLoadingDrafts] = useState(false)
  /**
   * 草稿列表的请求序号。
   *
   * 列表重载的触发点现在有好几处（进入页签、关闭编辑器、打开某篇、保存成功），
   * 连在一起时两次读取会并发，而它们谁先回来并不确定 —— 慢的那次若后落地，
   * 就会把更旧的快照写回 state，列表又停在保存前。只认最后一次发起的结果。
   */
  const draftsRequestIdRef = useRef(0)
  /** 本地文章清单是否已经成功读过一次：只有首屏那次需要点亮「加载中」。 */
  const draftsLoadedRef = useRef(false)

  // 左栏选中的本地文档（仅用于行高亮；内容由对应编辑器持有）
  const [selectedDraftId, setSelectedDraftId] = useState<string | null>(null)

  const [editFromDraft, setEditFromDraft] = useState<StoryEditorDraftData | null>(null)
  const [editBlogFromDraft, setEditBlogFromDraft] = useState<BlogDraftData | null>(null)

  const [deleteDialog, setDeleteDialog] = useState<{
    isOpen: boolean
    type: 'story' | 'blog' | 'storyEditor'
    id?: string
  }>({ isOpen: false, type: 'story' })

  const photosRevision = useDataRevision('photos')

  const lastClickRef = useRef<{ tab: string; time: number }>({ tab: '', time: 0 })
  const [storiesRefreshKey, setStoriesRefreshKey] = useState(0)
  const [blogRefreshKey, setBlogRefreshKey] = useState(0)
  const [storiesCreateRequestKey, setStoriesCreateRequestKey] = useState(0)
  const [blogCreateRequestKey, setBlogCreateRequestKey] = useState(0)

  // 左栏列表折叠状态（叙事/博客共用，跨页面保留）。
  // 这里存的是**用户意图**；真正驱动渲染的是下面 draftsPaneCollapsed —— 折叠只在右侧真的
  // 打开了文章时才成立，否则右侧空态 + 左栏一条 56px 窄栏，屏幕上等于什么都没有。
  const [listPaneStoredCollapsed, setListPaneStoredCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem(LIST_PANE_COLLAPSED_KEY) === 'true'
    } catch {
      return false
    }
  })

  const setListPaneCollapsed = useCallback((next: boolean) => {
    setListPaneStoredCollapsed(next)
    try {
      window.localStorage.setItem(LIST_PANE_COLLAPSED_KEY, String(next))
    } catch {
      // ignore quota / privacy mode errors
    }
  }, [])

  const toggleListPane = useCallback(() => {
    setListPaneCollapsed(!listPaneStoredCollapsed)
  }, [listPaneStoredCollapsed, setListPaneCollapsed])

  // 本地页签里右侧有内容的唯一条件就是「从草稿进入了编辑器」（draftEditKind 非空；
  // 从草稿编辑时叙事/博客编辑器会以 hideListPane 藏起自己那栏，可见的左栏就是这一块）。
  const draftsEditorOpen = draftEditKind !== null
  const draftsPaneCollapsed = listPaneStoredCollapsed && draftsEditorOpen

  // 没有打开文章时把残留的折叠状态清掉：存储里可能留着上次「编辑时收起」的值
  // （编辑中收起 → 点页签 / 直接关掉应用），不清的话下次打开一篇文章又会自动收起，
  // 看起来就像刚展开的列表自己没了。只在「本地」页签做 —— 叙事/博客页签内部的编辑态
  // 归各自组件管（它们退出编辑时已经自己展开过一次）。
  useEffect(() => {
    if (activeSubTab !== 'drafts' || draftsEditorOpen || !listPaneStoredCollapsed) return
    setListPaneCollapsed(false)
  }, [activeSubTab, draftsEditorOpen, listPaneStoredCollapsed, setListPaneCollapsed])

  const notify = useCallback((message: string, type?: 'success' | 'error' | 'info') => {
    if (type === 'error') toast.error(message)
    else if (type === 'success') toast.success(message)
    else toast.message(message)
  }, [])

  // 在系统文件管理器里定位这篇文章的目录（文件夹是正文与素材的唯一真相）
  const revealInFolder = useCallback(async (key: string) => {
    try {
      await App.OpenArticleFolder(key)
    } catch (error) {
      notify(error instanceof Error && error.message ? error.message : t('common.error'), 'error')
    }
  }, [notify, t])

  // 文章存在哪：跳到主窗口的设置页并切到「本地 → 文章」标签（存放位置设置就在那个标签里）
  const navigate = useNavigate()
  const setSettingsTab = useSettingsNav((state) => state.setTab)
  const openStorageSettings = useCallback(() => {
    setSettingsTab('local-articles')
    navigate('/settings')
  }, [navigate, setSettingsTab])
  // 没有任何发布目标时的「去连接」：就地打开全局「连接站点」弹窗（标题栏渲染的那一个），
  // 不把用户从文章页拽走；MO 云账号登录在该弹窗之外，见汇报说明。
  const openConnectDialog = useConnectSiteDialog((state) => state.openDialog)

  // 博客插入照片与本地文章封面（云端图库照片，未连接站点时跳过）需要全部照片。
  // 「本地」页签同样要载入：叙事草稿的封面存的是 `coverPhotoId`（云端照片 id），
  // 图库没载入就解析不出封面图，列表那格会显示成「没有封面」。
  // `siteConnected` 必须进依赖：首屏渲染时登录态可能还没就绪（false），随后才变 true，
  // 只靠页签/修订号的话依赖没变、这里就不会再跑，图库会一直空着。
  useCachedPageEffect(() => {
    if (!siteConnected || (activeSubTab !== 'blog' && activeSubTab !== 'drafts')) return
    ;(async () => {
      try {
        const data = await GetAllPhotos()
        setPhotos((data || []).map(toArticlePhoto))
      } catch (err) {
        console.error('Failed to load photos:', err)
      }
    })()
  }, [activeSubTab, photosRevision, siteConnected])

  // 本地文档封面预览 URL 缓存：仅当来源图片变化时才重建，
  // 这样刷新列表（如退出编辑器后的静默刷新）不会让封面重新加载闪烁。
  const coverCacheRef = useRef<Map<string, { key: string; url: string }>>(new Map())

  const cachedCoverUrl = useCallback((cacheId: string, key: string, file: File): string => {
    const cache = coverCacheRef.current
    const cached = cache.get(cacheId)
    if (cached && cached.key === key) return cached.url
    if (cached) URL.revokeObjectURL(cached.url)
    const url = URL.createObjectURL(file)
    cache.set(cacheId, { key, url })
    return url
  }, [])

  const releaseUnusedCovers = useCallback((liveIds: Set<string>) => {
    const cache = coverCacheRef.current
    for (const [id, entry] of Array.from(cache.entries())) {
      if (!liveIds.has(id)) {
        URL.revokeObjectURL(entry.url)
        cache.delete(id)
      }
    }
  }, [])

  useEffect(() => () => {
    releaseUnusedCovers(new Set())
  }, [releaseUnusedCovers])

  /** 读取本地文档；silent 用于退出编辑器等场景（不显示 loading，避免列表闪烁） */
  const loadDrafts = useCallback(async (options?: { silent?: boolean }) => {
    const requestId = ++draftsRequestIdRef.current
    if (!options?.silent) setLoadingDrafts(true)

    try {
      const { storyDraft: rawStoryDraft, blogDrafts, storyEditorDrafts } = await getAllDraftsFromDB()
      // 期间又发起了新的加载：这次的结果已经过期，直接丢掉（见 draftsRequestIdRef）
      if (requestId !== draftsRequestIdRef.current) return
      draftsLoadedRef.current = true
      const liveCoverIds = new Set<string>()

      if (rawStoryDraft) {
        const rawFiles = rawStoryDraft.files ?? []
        const filesWithPreviews = rawFiles.map((f, index) => {
          // 本地文件来源的字节落在文章文件夹里，草稿里只剩指针（storedName），
          // 因此没有 File 可做 blob 预览 —— 直接用指针算出的 `/__articles/...`
          // 当封面图（跨重启有效），不再要求 `f.file` 存在。
          if (index !== 0) return { id: f.id, file: f.file, preview: '' }
          if (!(f.file instanceof File)) return { id: f.id, file: f.file, preview: f.previewUrl ?? '' }
          const cacheId = `quick_story_draft:${f.id}`
          liveCoverIds.add(cacheId)
          try {
            return { id: f.id, file: f.file, preview: cachedCoverUrl(cacheId, `${f.id}|${rawFiles.length}`, f.file) }
          } catch (e) {
            console.error('Failed to create object URL:', e)
            return { id: f.id, file: f.file, preview: '' }
          }
        })

        setStoryDraft({
          ...rawStoryDraft,
          files: filesWithPreviews,
        })
      } else {
        setStoryDraft(null)
      }

      setBlogDrafts(blogDrafts)
      setStoryEditorDrafts(storyEditorDrafts)

      // 叙事编辑草稿：为待上传封面图（pendingCoverId 优先，否则首图）创建本地预览
      const covers: Record<string, string> = {}
      for (const draft of storyEditorDrafts) {
        const coverEntry = draft.files?.find((file) => file.id === draft.pendingCoverId) ?? draft.files?.[0]
        if (!coverEntry) continue
        // 本地文件来源（字节已在文章文件夹里）没有 File：直接用指针 URL 当封面
        if (!(coverEntry.file instanceof File)) {
          if (coverEntry.previewUrl) covers[draft.id] = coverEntry.previewUrl
          continue
        }
        const cacheId = `storyEditor:${draft.id}`
        liveCoverIds.add(cacheId)
        try {
          // 封面裁剪在渲染时由 coverStyle 实时计算，缓存 key 只需识别"来源图片是否变了"
          const key = `${draft.pendingCoverId ?? ''}|${coverEntry.id}|${draft.files?.length ?? 0}`
          covers[draft.id] = cachedCoverUrl(cacheId, key, coverEntry.file)
        } catch (e) {
          console.error('Failed to create object URL:', e)
        }
      }
      releaseUnusedCovers(liveCoverIds)
      setStoryEditorCovers(covers)
    } catch (err) {
      console.error('Failed to load drafts:', err)
      notify(t('common.error'), 'error')
    } finally {
      // loading 只由**最新一次请求**收尾；被顶替的旧请求不再动它（那块界面已归新请求管）。
      // silent 只决定「开始时不显示 loading」，收尾一样要由最新请求清掉 ——
      // 否则「在途的非静默加载被紧接着发起的静默刷新顶替」时两边都不清 loading，
      // 列表会一直停在「加载中...」。删除 / 发布这类写操作正好会走到这个顺序：
      // 写操作先失效 article-sync 触发一次非静默重载，处理器随后自己再发一次静默刷新。
      if (requestId === draftsRequestIdRef.current) setLoadingDrafts(false)
    }
  }, [cachedCoverUrl, notify, releaseUnusedCovers, t])

  useCachedPageEffect(() => {
    // 看板也要这份清单：卡片「关联本地文章」的候选项就是它，读完即用，不必等用户切回本地页签。
    // 左栏的文章列表在进看板、从看板点开文章这些切换里始终露在外面，只有首屏真正没数据时
    // 才需要「加载中」；之后的刷新一律静默，列表原地更新，不再因为切视图闪一下。
    if (activeSubTab === 'drafts' || activeSubTab === 'board') {
      void loadDrafts({ silent: draftsLoadedRef.current })
    }
  }, [activeSubTab, loadDrafts, articleSyncRevision])

  useCachedPageEffect(() => {
    if (sidebarView === 'timeline') void loadDrafts({ silent: true })
  }, [loadDrafts, sidebarView, writingRevision])

  // 远端拉取**只在用户点左栏底部同步状态栏的拉取按钮时发生**（见 handlePull），进入「本地」页签
  // 不自动拉取：拉取会覆盖本地正文 / 落盘图片字节，属于用户可感知的副作用，必须手动触发。

  /**
   * 删除目标：把弹窗里的 `type + id` 解析成「本地键 + 标题 + 已有远端引用」。
   *
   * 远端引用必须从**列表里那一份草稿**读取（`remoteRefs`），删除范围据此决定：
   * 没有远端引用时只可能是「删本地」，有引用才提供云端 / 两边。
   */
  const deleteTarget = useMemo(() => {
    if (!deleteDialog.isOpen) return null
    if (deleteDialog.type === 'story') {
      return {
        key: QUICK_STORY_KEY,
        title: (storyDraft?.title ?? '').trim(),
        refs: remoteRefsList(storyDraft),
      }
    }
    if (deleteDialog.type === 'storyEditor') {
      const id = deleteDialog.id ?? ''
      const draft = storyEditorDrafts.find((item) => item.id === id || item.id === `story_editor_${id}`) ?? null
      return {
        key: draft?.id ?? (id.startsWith('story_editor_') ? id : `story_editor_${id}`),
        title: (draft?.title ?? '').trim(),
        refs: remoteRefsList(draft),
      }
    }
    const id = deleteDialog.id ?? ''
    const draft = blogDrafts.find(
      (item) => (item.blogId ?? '') === id || item.id === id || item.id === `blog_draft_${id}`,
    ) ?? null
    return {
      key: draft?.id ?? (id.startsWith('blog_draft_') ? id : `blog_draft_${id || 'new'}`),
      title: (draft?.title ?? '').trim(),
      refs: remoteRefsList(draft),
    }
  }, [blogDrafts, deleteDialog, storyDraft, storyEditorDrafts])

  const deleteOptions = useMemo<ArticleDeleteOption[]>(() => {
    if (!deleteTarget) return []
    if (deleteTarget.refs.length === 0) {
      return [
        {
          scope: 'local',
          label: t('admin.articleSync.delete_scope_local_only'),
          hint: t('admin.articleSync.delete_scope_local_only_hint'),
        },
      ]
    }
    return [
      {
        scope: 'both',
        label: t('admin.articleSync.delete_scope_both'),
        hint: t('admin.articleSync.delete_scope_both_hint'),
      },
      {
        scope: 'local',
        label: t('admin.articleSync.delete_scope_local'),
        hint: t('admin.articleSync.delete_scope_local_hint'),
      },
      {
        scope: 'cloud',
        label: t('admin.articleSync.delete_scope_cloud'),
        hint: t('admin.articleSync.delete_scope_cloud_hint'),
      },
    ]
  }, [deleteTarget, t])

  /** 删除后按存储实际状态重算列表（静默，不闪烁） */
  async function confirmDelete(scope: ArticleDeleteScope) {
    const target = deleteTarget
    if (!target) {
      setDeleteDialog({ isOpen: false, type: 'story' })
      return
    }
    try {
      const outcome = await deleteArticle(target.key, target.refs, scope)
      if (selectedDraftId === target.key) setSelectedDraftId(null)
      // 文章没了，还挂在冲突队列里的裁决项也就没有意义了
      dropConflictsForKey(target.key)
      await loadDrafts({ silent: true })
      if (outcome.remoteFailed.length > 0) {
        notify(t('admin.articleSync.delete_partial_failed'), 'error')
      } else {
        notify(t('admin.articleSync.delete_done'))
      }
    } catch (err) {
      console.error('Failed to delete article:', err)
      notify(t('common.error'), 'error')
    } finally {
      setDeleteDialog({ isOpen: false, type: 'story' })
    }
  }

  /** 这篇本地文章还有未裁决的冲突吗（article-sync 队列按 key 记）。 */
  const hasConflictFor = (key: string) => conflicts.some((item) => item.key === key)
  const openConflictPanel = (key?: string) => {
    setDismissedConflictCount(0)
    setConflictFocusKey(key ?? null)
  }

  async function openLocalArticle(key: string, kind: 'story' | 'blog', title?: string, skipConflictGate = false) {
    if (!skipConflictGate && hasConflictFor(key)) {
      openConflictPanel(key)
      return
    }
    setActiveSubTab('drafts')
    setSelectedDraftId(key)
    setDraftEditKind(kind)
    setEditFromDraft(null)
    setEditBlogFromDraft(null)
    const result = await articleOpening.open(key, kind, title)
    if (!result?.draft) return
    if (result.kind === 'story') setEditFromDraft(result.draft)
    else setEditBlogFromDraft(result.draft)
    void loadDrafts({ silent: true })
  }

  async function handleEditStoryFromDraft(draft: StoryEditorDraftData, options?: { skipConflictGate?: boolean }) {
    await openLocalArticle(draft.id, 'story', draft.title, options?.skipConflictGate)
  }

  async function handleEditBlogFromDraft(draft: BlogDraftData, options?: { skipConflictGate?: boolean }) {
    await openLocalArticle(draft.id, 'blog', draft.title, options?.skipConflictGate)
  }

  /**
   * 冲突面板里的「继续编辑」：面板侧已经以本地为准（keepLocal，基线推到当前远端版本），
   * 这里只负责把文章打开。必须用 skipConflictGate 绕过上面的门禁 —— 同一帧里 `conflicts`
   * 还是旧的，不放行就会自己把自己拦回去。
   */
  async function handleContinueEditing(key: string) {
    // 同一篇文章可能同时挂着 site / mo 两条冲突（各自独立比对）：一并按「本地为准」处理，
    // 否则点完继续编辑、徽标还在，下次打开又被拦一次。用 store 的当前值而不是这一帧的
    // `conflicts`，避免把面板刚裁决掉的那条再写一遍。
    for (const item of useArticleSync.getState().conflicts.filter((entry) => entry.key === key)) {
      try {
        await resolveConflict(item, 'keepLocal')
      } catch {
        // 单条失败不阻塞打开；失败的仍留在队列里，下次打开会再问一次。
      }
    }
    const storyItem = storyEditorDrafts.find((item) => item.id === key)
    if (storyItem) {
      await handleEditStoryFromDraft(storyItem, { skipConflictGate: true })
      return
    }
    const blogItem = blogDrafts.find((item) => item.id === key)
    if (blogItem) await handleEditBlogFromDraft(blogItem, { skipConflictGate: true })
  }

  /**
   * diff 弹窗底部按钮的裁决入口。队列里还有别的冲突时就切下一条（store 里这条已移除，
   * 重新聚焦到下一条），全部处理完弹窗自然关闭。
   */
  async function handleResolveConflict(item: ConflictItem, resolution: ConflictResolution) {
    setResolvingConflict(true)
    try {
      await resolveConflict(item, resolution)
      notify(
        resolution === 'saveAsCopy' ? t('admin.articleSync.copy_created') : t('admin.articleSync.resolve_success'),
        'success',
      )
      setConflictFocusKey(null)
    } catch (error) {
      console.error('Resolve conflict failed:', error)
      notify(t('common.error'), 'error')
    } finally {
      setResolvingConflict(false)
    }
  }

  /** diff 弹窗里的「继续编辑」：按本地为准消掉该文章的全部冲突，再把编辑器打开。 */
  async function handleDiffContinueEditing() {
    const item = activeConflict
    if (!item) return
    setResolvingConflict(true)
    try {
      // 先按本地为准推基线（handleContinueEditing 会补掉同一 key 的其余目标）。
      await resolveConflict(item, 'keepLocal')
      notify(t('admin.articleSync.resolve_success'), 'success')
    } catch (error) {
      console.error('Resolve conflict failed:', error)
      notify(t('common.error'), 'error')
      setResolvingConflict(false)
      return
    }
    setResolvingConflict(false)
    setConflictFocusKey(null)
    await handleContinueEditing(item.key)
  }

  /**
   * 从「云端资源库 → 照片右键 → 信息」跳进来的本机文章：按 URL 上的草稿键重读磁盘，
   * 落到「本地」页签并直接进入对应编辑器（叙事草稿 / 博客草稿由键前缀区分）。
   *
   * 只消费一次：记下已处理的键，否则用户手动切到别的草稿后，effect 会再次把人拽回去。
   * 缺失或读取失败由共用打开状态显示重试。
   */
  const consumedLocalDraftKeyRef = useRef('')
  useEffect(() => {
    if (!localDraftKey || consumedLocalDraftKeyRef.current === localDraftKey) return
    consumedLocalDraftKeyRef.current = localDraftKey
    if (localDraftKey.startsWith('blog_draft_')) void openLocalArticle(localDraftKey, 'blog')
    else if (localDraftKey.startsWith('story_editor_')) void openLocalArticle(localDraftKey, 'story')
  }, [localDraftKey])

  // 打开显式发布弹窗（R6）；编辑中的内容由各编辑器在发布前落盘（见 BlogTab/StoriesTab）。
  const handleOpenPublish = useCallback((key: string) => {
    setPublishKey(key)
  }, [])

  // 发布时命中冲突门禁：把远端较新版并入冲突队列并打开冲突面板，绝不静默覆盖。
  const handlePublishConflict = useCallback((key: string, target: RemoteTarget) => {
    void surfacePublishConflict(key, target)
  }, [surfacePublishConflict])

  // 手动拉取（R5）：点页头云图标时按当前已有连接做一次增量拉取。
  const handlePull = useCallback(() => {
    if (canPublishSite) void runPull('site')
    if (canPublishMo) void runPull('mo')
  }, [canPublishMo, canPublishSite, runPull])

  const totalDrafts = useMemo(() => {
    let count = blogDrafts.length + storyEditorDrafts.length
    if (storyDraft) count++
    return count
  }, [storyDraft, blogDrafts, storyEditorDrafts])

  const cdnDomain = settings?.cdn_domain

  // 时间线的悬浮预览与右键菜单都与「文章」视图同源：动作与预览数据在这里按草稿补齐，
  // 文件夹归类由菜单自己读同一个 store。
  const timelineDocuments = useMemo<WritingTimelineDocument[]>(() => [
    ...storyEditorDrafts.map(draft => ({
      key: draft.id,
      title: draft.title.trim() || t('story.untitled'),
      kind: 'story' as const,
      createdAt: draft.createdAt,
      savedAt: draft.savedAt,
      photoCount: (draft.photoIds?.length || 0) + (draft.files?.length || 0),
      ...getDraftStoryCover(draft, storyEditorCovers, photos, cdnDomain),
      status: deriveStatus(draft, remoteRefsOf(draft), conflictKeySet.has(draft.id), t).label,
      ...(publishKindForKey(draft.id) ? { onPublish: () => handleOpenPublish(draft.id) } : {}),
      publicLinks: publishedArticleLinks(remoteRefsOf(draft), publicSites),
      onDelete: () => setDeleteDialog({ isOpen: true, type: 'storyEditor', id: draft.id }),
      onRevealInFolder: () => void revealInFolder(draft.id),
    })),
    ...blogDrafts.map(draft => ({
      key: draft.id,
      title: draft.title.trim() || t('story.untitled'),
      kind: 'blog' as const,
      createdAt: draft.createdAt,
      savedAt: draft.savedAt,
      photoCount: (draft.photoIds?.length ?? 0) + (draft.files?.length ?? 0),
      status: deriveStatus(draft, remoteRefsOf(draft), conflictKeySet.has(draft.id), t).label,
      ...(publishKindForKey(draft.id) ? { onPublish: () => handleOpenPublish(draft.id) } : {}),
      publicLinks: publishedArticleLinks(remoteRefsOf(draft), publicSites),
      onDelete: () => setDeleteDialog({ isOpen: true, type: 'blog', id: draft.blogId }),
      onRevealInFolder: () => void revealInFolder(draft.id),
    })),
  ], [storyEditorDrafts, blogDrafts, t, publicSites, handleOpenPublish, revealInFolder, storyEditorCovers, photos, cdnDomain, conflictKeySet])

  /**
   * 看板卡片「关联本地文章」的候选项。
   *
   * 只列**能在编辑器里打开**的两种本地文章：叙事编辑草稿（`story_editor_*`）与博客草稿
   * （`blog_draft_*`）。上传向导留下的快速叙事稿（`quick_story_draft`）不进这份清单 ——
   * 它按设计不能在编辑器打开（只能发布或删除），挂到卡片上点开会是一扇死门。
   */
  const boardDrafts = useMemo<BoardDraftOption[]>(() => {
    const storyOptions: BoardDraftOption[] = storyEditorDrafts.map((draft) => ({
      key: draft.id,
      title: (draft.title ?? '').trim() || t('story.untitled'),
    }))
    const blogOptions: BoardDraftOption[] = blogDrafts.map((draft) => ({
      key: draft.id,
      title: (draft.title ?? '').trim() || t('story.untitled'),
    }))
    return [...storyOptions, ...blogOptions]
  }, [blogDrafts, storyEditorDrafts, t])

  /**
   * 从看板或时间线打开本地文章：与左栏点击同一条路径（含冲突门禁），
   * 只是键来自卡片而不是列表行，所以要按前缀重读一次磁盘。
   */
  function handleOpenLocalDraft(key: string) {
    if (key.startsWith('blog_draft_')) void openLocalArticle(key, 'blog')
    else if (key.startsWith('story_editor_')) void openLocalArticle(key, 'story')
  }

  function handleTabClick(tab: JournalSubTab) {
    articleOpening.cancel()
    setEditFromDraft(null)
    setEditBlogFromDraft(null)
    const now = Date.now()
    if (lastClickRef.current.tab === tab && now - lastClickRef.current.time < 300) {
      if (tab === 'drafts') {
        loadDrafts()
      } else if (tab === 'stories') {
        setStoriesRefreshKey((k) => k + 1)
      } else if (tab === 'blog') {
        setBlogRefreshKey((k) => k + 1)
      }
    }
    lastClickRef.current = { tab, time: now }
    // 切换页签即退出草稿编辑态（编辑器保持挂载，内容已自动落盘）
    setDraftEditKind(null)
    setSelectedDraftId(null)
    setActiveSubTab(tab)
  }

  function handleCreateArticle(kind?: 'stories' | 'blog') {
    articleOpening.cancel()
    setEditFromDraft(null)
    setEditBlogFromDraft(null)
    // 本地优先（R4）：新建一律进入「本地」页签的编辑器（本地文章是唯一编辑源）。
    // 远端页签只读浏览，不再承载新建。
    const target = kind ?? (activeSubTab === 'blog' ? 'blog' : 'stories')
    setActiveSubTab('drafts')
    setSelectedDraftId(null)
    setDraftEditKind(target === 'blog' ? 'blog' : 'story')
    if (target === 'stories') {
      setStoriesCreateRequestKey((key) => key + 1)
    } else {
      setBlogCreateRequestKey((key) => key + 1)
    }
  }


  const subTabNav = (
    <JournalSubTabNav
      activeSubTab={activeSubTab}
      onTabClick={handleTabClick}
      totalDrafts={totalDrafts}
      connected={siteConnected}
      t={t}
    />
  )

  /**
   * 编辑器显式保存成功后让左栏跟上磁盘（静默，不闪 loading）。
   * 自动保存不走这里：每 2 秒重载一次整张草稿列表既没必要，用户也看不见。
   */
  const handleDraftSaved = useCallback(() => {
    void loadDrafts({ silent: true })
  }, [loadDrafts])

  // 未连接站点时也可从本地页签新建文档（本地文档即草稿）；
  // 退出编辑时静默刷新列表（保持左栏不动，避免整表 loading 造成的闪烁）
  const handleEditorClosed = useCallback(() => {
    articleOpening.cancel()
    if (draftEditKind) {
      setDraftEditKind(null)
      setSelectedDraftId(null)
      void loadDrafts({ silent: true })
    } else if (!siteConnected) {
      setActiveSubTab('drafts')
    }
  }, [draftEditKind, siteConnected, loadDrafts, articleOpening.cancel])

  return (
    <div className="relative flex h-full flex-col overflow-hidden">
      {/* 桌面端页头 */}
      <div className="shrink-0" data-article-page-header="">
        <PageHeader
          title={t('admin.logs')}
          actions={
            // 本地优先（R4）：新建入口恒定可用，且一律落到「本地」页签的编辑器。
            <div className="flex items-center gap-2">
              {/* 发布助手是真正执行发布的地方；挂载到哪个账号已经细化到每篇文章的
                  右键菜单里（见 DraftListView 的「挂载到平台」）。 */}
              <Button variant="outline" size="sm" className="gap-1.5" onClick={() => navigate('/accounts?tab=publish')}>
                <Send />
                <span>前往发布助手</span>
              </Button>
              {/* 新建：博客入口收起后只剩叙事一种，下拉就没有意义了，直接一枚按钮。 */}
              <Button variant="default" size="sm" className="gap-1.5" onClick={() => handleCreateArticle('stories')}>
                <Plus />
                <span>{t('ui.create_story')}</span>
              </Button>
            </div>
          }
        >
          {/* 子页签贴着标题排：它们描述的是「这一页在看什么」，属于页头而不是左栏面板头。
              与资源库「标题 + 云端/本地」同一套排布。 */}
          {subTabNav}
        </PageHeader>
      </div>

      {/* 子页签内容（导航在页头，与标题同一行）。
          本地页签与叙事/博客同构：左栏文档列表 + 右侧内容区；编辑时左栏保持列表，
          右侧由对应编辑器容器显示（hideListPane 隐藏其自带列表栏）。 */}
      <ImmersiveFrame>
        {activeSubTab === 'drafts' || activeSubTab === 'board' ? (
          <CollapsibleListPane
            collapsed={draftsPaneCollapsed}
            onToggle={toggleListPane}
            t={t}
            showCollapsedRail={!draftEditKind}
          >
            <ArticleSidebar
              view={sidebarView}
              onViewChange={setSidebarView}
              documents={timelineDocuments}
              loading={loadingDrafts}
              selectedDraftId={selectedDraftId}
              onOpenArticle={handleOpenLocalDraft}
              onRefresh={() => void loadDrafts()}
              boardActive={activeSubTab === 'board'}
              onOpenBoard={() => handleTabClick('board')}
              onOpenStorageSettings={openStorageSettings}
              footer={
                <SyncStatusBar
                  availableTargets={availableTargets}
                  onPull={handlePull}
                  onOpenConflicts={() => setDismissedConflictCount(0)}
                  onConnect={openConnectDialog}
                  t={t}
                />
              }
              t={t}
            >
              <DraftListView
                storyDraft={storyDraft}
                storyEditorDrafts={storyEditorDrafts}
                blogDrafts={blogDrafts}
                storyEditorCovers={storyEditorCovers}
                photos={photos}
                cdnDomain={cdnDomain}
                loading={loadingDrafts}
                selectedDraftId={selectedDraftId}
                boardActive={activeSubTab === 'board'}
                timelineActive={sidebarView === 'timeline'}
                onOpenStoryEditor={handleEditStoryFromDraft}
                onOpenBlog={handleEditBlogFromDraft}
                onDeleteStoryDraft={() => setDeleteDialog({ isOpen: true, type: 'story' })}
                onDeleteStoryEditorDraft={(id) => setDeleteDialog({ isOpen: true, type: 'storyEditor', id })}
                onDeleteBlogDraft={(blogId) => setDeleteDialog({ isOpen: true, type: 'blog', id: blogId })}
                onRevealInFolder={(key) => void revealInFolder(key)}
                onCreateStory={() => handleCreateArticle('stories')}
                onCreateBlog={() => handleCreateArticle('blog')}
                onPublish={handleOpenPublish}
                publicSites={publicSites}
                conflictKeys={conflictKeys}
                t={t}
              />
              </ArticleSidebar>
          </CollapsibleListPane>
        ) : null}
        {activeSubTab === 'board' ? (
          <main className="flex min-w-0 flex-1 flex-col overflow-hidden px-6 pb-4 pt-3">
            <BoardTab t={t} drafts={boardDrafts} onOpenDraft={handleOpenLocalDraft} />
          </main>
        ) : null}
        {activeSubTab === 'drafts' && !draftEditKind ? (
          <main className="min-w-0 flex-1 bg-background" aria-label={t('admin.select_local_hint')} />
        ) : null}
        {/* 博客编辑器容器：博客页签，或从草稿进入博客编辑 */}
        <div className={activeSubTab === 'blog' || draftEditKind === 'blog' ? 'relative h-full min-w-0 flex-1' : 'hidden'}>
          <div className={articleOpening.opening?.kind === 'blog' ? 'invisible h-full' : 'h-full'} inert={articleOpening.opening?.kind === 'blog'}>
          <BlogTab
            photos={photos}
            settings={settings}
            t={t}
            notify={notify}
            refreshKey={blogRefreshKey}
            createRequestKey={blogCreateRequestKey}
            editBlogFromDraft={editBlogFromDraft}
            editBlogId={automationRequest?.documentKind === 'blog' ? automationRequest.documentId : undefined}
            editSource={automationRequest?.source}
            onDraftConsumed={() => { if (editBlogFromDraft) articleOpening.finish(editBlogFromDraft.id); setEditBlogFromDraft(null) }}
            onDraftSaved={handleDraftSaved}
            onEditorClosed={handleEditorClosed}
            listPaneCollapsed={listPaneStoredCollapsed}
            onToggleListPane={toggleListPane}
            active={activeSubTab === 'blog' || draftEditKind === 'blog'}
            hideListPane={draftEditKind === 'blog'}
            readOnly={activeSubTab === 'blog'}
            onPublish={handleOpenPublish}
          />
          </div>
          {articleOpening.opening?.kind === 'blog' && <ArticleOpeningState {...articleOpening.opening} t={t}
            className="absolute inset-0 z-50" onRetry={() => { const request = articleOpening.opening; if (request) void openLocalArticle(request.key, request.kind, request.title) }} />}
        </div>
        {/* 叙事编辑器容器：叙事页签，或从草稿进入叙事编辑 */}
        <div className={activeSubTab === 'stories' || draftEditKind === 'story' ? 'relative h-full min-w-0 flex-1' : 'hidden'}>
          <div className={articleOpening.opening?.kind === 'story' ? 'invisible h-full' : 'h-full'} inert={articleOpening.opening?.kind === 'story'}>
          <StoriesTab
            token={siteSessionToken}
            t={t}
            notify={notify}
            editFromDraft={editFromDraft}
            editStoryId={automationRequest?.documentKind === 'story' ? automationRequest.documentId : undefined}
            editSource={automationRequest?.source}
            onDraftConsumed={() => { if (editFromDraft) articleOpening.finish(editFromDraft.id); setEditFromDraft(null) }}
            onDraftSaved={handleDraftSaved}
            onEditorClosed={handleEditorClosed}
            newStoryPhotoIds={newStoryPhotoIds.length > 0 ? newStoryPhotoIds : undefined}
            refreshKey={storiesRefreshKey}
            createRequestKey={storiesCreateRequestKey}
            listPaneCollapsed={listPaneStoredCollapsed}
            onToggleListPane={toggleListPane}
            active={activeSubTab === 'stories' || draftEditKind === 'story'}
            hideListPane={draftEditKind === 'story'}
            readOnly={activeSubTab === 'stories'}
            onPublish={handleOpenPublish}
          />
          </div>
          {articleOpening.opening?.kind === 'story' && <ArticleOpeningState {...articleOpening.opening} t={t}
            className="absolute inset-0 z-50" onRetry={() => { const request = articleOpening.opening; if (request) void openLocalArticle(request.key, request.kind, request.title) }} />}
        </div>
      </ImmersiveFrame>

      <ArticleDeleteDialog
        isOpen={deleteDialog.isOpen}
        title={t('admin.articleSync.delete_title')}
        articleTitle={deleteTarget?.title ?? ''}
        message={t('admin.articleSync.delete_hint')}
        options={deleteOptions}
        defaultScope={deleteTarget && deleteTarget.refs.length > 0 ? 'both' : 'local'}
        confirmLabel={t('admin.articleSync.delete_confirm')}
        cancelLabel={t('common.cancel')}
        pendingLabel={t('admin.articleSync.delete_pending')}
        onConfirm={confirmDelete}
        onCancel={() => setDeleteDialog({ isOpen: false, type: 'story' })}
        t={t}
      />

      {/* 发布确认弹窗：一次决定目标 + 可见性（R6）。 */}
      <PublishDialog
        isOpen={!!publishKey}
        draftKey={publishKey}
        availableTargets={availableTargets}
        onClose={() => setPublishKey(null)}
        onConflict={handlePublishConflict}
        onOpenConnect={openConnectDialog}
        t={t}
      />

      {/* 冲突处理：直接摊开「云端 vs 本地」的渲染差异，裁决按钮就在弹窗底部（不再有列表面板）。 */}
      <DiffModal
        isOpen={!!activeConflict}
        conflict={activeConflict}
        onClose={() => {
          setDismissedConflictCount(conflicts.length)
          setConflictFocusKey(null)
        }}
        onResolve={(resolution) => {
          if (activeConflict) void handleResolveConflict(activeConflict, resolution)
        }}
        onContinueEditing={() => void handleDiffContinueEditing()}
        resolving={resolvingConflict}
        t={t}
      />
    </div>
  )
}
