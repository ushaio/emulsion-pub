/**
 * 运营账号 —— 内容运营要发布/互动到的**社媒平台账号清单**。
 *
 * 这里不是「设置 · 账户」的另一份实现：那边管凭据与站点身份（站点连接、Linux DO、
 * 微信公众号授权），回答「我是谁、能不能用这个站点」；这一页是运营的**投放对象**，
 * 回答「这篇内容要发到哪几个号」。同一个公众号会同时出现在两处，但语义不同——那边
 * 管授权，这边管清单。
 *
 * 页面不写标题与说明：菜单项已经把它叫什么说清楚了，正文直接是清单。这是刻意的减法，
 * 上一个版本用三张说明卡（身份 / 额度 / 这一页管什么）把一页纸填满，实际要做的只是
 * 「加一个号、改一个号、删一个号」。
 *
 * 两种录入方式来自数据本身：`manual` 是手填，`oauth` 表示这条记录来自平台授权。
 * 桌面端**不持有任何平台登录态**——凭据属于服务端与平台，这里只记「绑定过它」这件事。
 *
 * 「怎么接」由平台自己声明（Go 侧 `opsPlatforms` 的 `authKind` / `authHint`），界面照单显示，
 * 不在前端再写一份平台知识：微信系是**服务端后台授权**（凭据在站点后台录入），
 * 微博 / B站 / 抖音 / Instagram / Threads / X 是**开放平台 OAuth**（回调尚未接入，选项置灰并引用
 * 各自的说明），小红书 / 知乎没有可用的发布通道、只能手动登记。
 * 这一页不跳系统设置：授权状态与凭据都不在桌面端的设置里，跳过去只会让人以为那里能改。
 */
import { ScrollArea } from '@/components/ui/scroll-area'
import { Activity, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { useSearchParams } from 'react-router-dom'
import { Columns3, Download, Ellipsis, Eye, EyeOff, LayoutGrid, Loader2, LogOut, PanelLeftClose, PanelLeftOpen, PanelTop, Pencil, Plus, RefreshCw, Search, ShieldCheck, Trash2, X } from 'lucide-react'
import { Browser, Events } from '@wailsio/runtime'
import { toast } from 'sonner'

import { PublishAssistantPanel } from '@/components/publish-assistant/PublishAssistantPanel'
import { SimpleDeleteDialog } from '@/components/admin/SimpleDeleteDialog'
import { PageHeader } from '@/components/layout/PageHeader'
import { PlatformWebPane } from '@/components/wechat-web/PlatformWebPane'
import { PlatformWebToolbar } from '@/components/wechat-web/PlatformWebToolbar'
import { PlatformBrowserActions, PlatformBookmarkButton } from '@/components/wechat-web/PlatformBrowserActions'
import type { PlatformBrowserOpenResult } from '@/lib/desktop/platform-browser'
import type { PlatformCaptureStatus } from '@/lib/desktop/electron-transport'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { socialAccountName, type OpsAccountLoginStatus } from '@/lib/social/accounts'
import { PlatformAccountDialogContent } from '@/components/platform-login/PlatformAccountDialog'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group'
import { PLATFORM_ACCENT, PlatformMark } from '@/components/ui/PlatformMark'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { SelectDropdown } from '@/components/ui/SelectDropdown'
import { Skeleton } from '@/components/ui/skeleton'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { LibraryToolbar } from '@/components/ui/library/LibraryToolbar'
import { LibraryViewToggle } from '@/components/ui/library/LibraryViewToggle'
import { MuuriGrid } from '@/components/ui/MuuriGrid'
import { usePortalTarget } from '@/hooks/usePortalTarget'
import { usePreferences } from '@/store/preferences'
import { usePlatformWebViews } from '@/store/platform-webviews'
import { t as translate } from '@/lib/i18n'
import { Field, inputClass, inputStyle } from '@/pages/settings/shared'
import {
  BeginOpsAccountAuth,
  CheckOpsAccountLogins,
  ClosePlatformWebView,
  DeleteOpsAccount,
  GetOpsAccountAuthStatus,
  GetOpsAccountRedirectURI,
  ListOpsAccounts,
  ListOpsPlatforms,
  ListPlatformWebPages,
  LogoutPlatformAccount,
  RefreshAccountInfo,
  SaveOpsAccount,
  VerifyOpsAccountProfile,
} from '@/../bindings/mo-gallery-desktop/app'
import { OpsPlatformAccount, type OpsPlatformDescriptor } from '@/types/service-models'
import { isSilentLoginFailure, usePlatformLogin } from '@/store/platform-login'
import { ListWeChatWebAccounts, type wechatWebStatus } from '@/lib/wechat-web'
import './ops-account-page.css'

type Account = OpsPlatformAccount
type PlatformDescriptor = OpsPlatformDescriptor

function AccountText({ value, masked, label }: { value: string; masked: boolean; label: string }) {
  return (
    <span className="ops-account-text" data-masked={masked} role={masked ? 'img' : undefined} aria-label={masked ? label : undefined}>
      <span aria-hidden={masked}>{value}</span>
    </span>
  )
}

/** 每个平台对应的网页版首页；右侧内容区直接嵌入它，复用应用 WebView 里的登录态。 */
const PLATFORM_WEB_URL: Record<string, string> = {
  wechat_mp: 'https://mp.weixin.qq.com/',
  xiaohongshu: 'https://www.xiaohongshu.com/',
  weibo: 'https://weibo.com/',
  bilibili: 'https://member.bilibili.com/',
  douyin: 'https://creator.douyin.com/',
  zhihu: 'https://www.zhihu.com/creator',
  shipinhao: 'https://channels.weixin.qq.com/',
  instagram: 'https://www.instagram.com/',
  threads: 'https://www.threads.net/',
  x: 'https://x.com/',
}

/**
 * 暂时不开放「新增账号」的平台 → 给用户看的原因。
 *
 * 与 Go 侧 `platformAddDisabled`（app_platform_web.go）保持一致，这里是同一份语义的第二处落点：
 * 前端负责把入口置灰并给出解释，Go 侧负责在 `OpenPlatformWindow` 里兜底拦截。
 *
 * ⚠ 注意语义只是「不能再加新号」：这些平台**已有账号**照常可用——左栏仍列出、
 * 点开仍能看内嵌网页（`PLATFORM_WEB_URL` 不变）、「信息更新 / 退出账号」也不受影响。
 * Meta 系（Instagram / Threads）与 X 的自动化风控过严（接口常返回 checkpoint_required），
 * 先关掉新增入口；将来风控放宽或改走官方 OAuth 后删掉对应条目即可恢复。
 */
const PLATFORM_ADD_DISABLED: Record<string, string> = {
  instagram: 'Instagram（Meta）风控过严，暂不支持新增账号',
  threads: 'Threads（Meta）风控过严，暂不支持新增账号',
  x: 'X 风控过严，暂不支持新增账号',
}

function addBlockedReason(slug?: string): string {
  if (!slug) return ''
  return PLATFORM_ADD_DISABLED[slug] ?? ''
}

/** 后端已经找不到这条账号记录（例如登录误建的占位账号在别处被清理，界面还残留一行）。 */
function isAccountMissingError(cause: unknown): boolean {
  const message = cause instanceof Error ? cause.message : String(cause ?? '')
  return /账号不存在|not\s*found|does not exist|no such account/i.test(message)
}

/**
 * 删除账号记录：后端已没有这条时视为「已删除」，不再把「账号不存在」抛给用户。
 * 这样残留条目点「删除 / 退出」能正常清掉，而不是卡在一条删不掉的报错上。
 */
async function deleteAccountRecord(id: string): Promise<void> {
  try {
    await DeleteOpsAccount(id)
  } catch (cause) {
    if (!isAccountMissingError(cause)) throw cause
  }
}

/** 该平台是否已实现「应用内登录接入」：有网页版入口且未被暂时禁用新增。 */
function platformSupportsLogin(slug?: string): boolean {
  if (!slug) return false
  return Boolean(PLATFORM_WEB_URL[slug]) && !addBlockedReason(slug)
}

type EntryKind = 'login' | 'manual' | 'oauth'

/**
 * 账号实际的接入方式：
 * - oauth：走平台 OAuth（当前只有 X）；
 * - login：平台支持登录接入，且这条记录来自登录（显式 login，或旧数据里已带 handle 的登录账号）；
 * - manual：手工登记，仅存资料、没有登录态，不能用信息更新 / 自动发布。
 */
function accountEntryKind(account: { platform?: string; bindMethod?: string; handle?: string } | null | undefined): EntryKind {
  if (!account) return 'manual'
  if (account.bindMethod === 'oauth') return 'oauth'
  if (platformSupportsLogin(account.platform) && (account.bindMethod === 'login' || Boolean(account.handle))) return 'login'
  return 'manual'
}

/** 只有「公开客户端 OAuth」这一档能在本机完成授权；其余两档置灰并引用平台自己的原因。 */
function canAuthorize(platform: PlatformDescriptor | null): boolean {
  return platform?.authKind === 'pkce'
}

/** X 的 Client ID 不是秘密，记在本机，省得每次重授权都翻一遍开发者后台。 */
const X_CLIENT_ID_KEY = 'mo-gallery:ops:x-client-id'

/** 左侧平台栏折叠状态记在本机：折叠成图标轨后，下次进来保持同一布局。 */
const PLATFORM_RAIL_COLLAPSED_KEY = 'mo-gallery:ops:platform-rail-collapsed'

/** Go 侧没答上来时的兜底显示（真实值由 GetOpsAccountRedirectURI 提供，两边必须一致）。 */
const OpsAuthRedirectFallback = 'http://127.0.0.1:8787/callback'

interface DraftState {
  id: string
  platform: string
  displayName: string
  customName: string
  group: string
  handle: string
  profileUrl: string
  avatarUrl: string
  note: string
  bindMethod: string
}

const EMPTY_DRAFT: DraftState = {
  id: '',
  platform: 'wechat_mp',
  displayName: '',
  customName: '',
  group: '',
  handle: '',
  profileUrl: '',
  avatarUrl: '',
  note: '',
  bindMethod: 'manual',
}

function draftFromAccount(account: Account): DraftState {
  return {
    id: account.id ?? '',
    platform: account.platform ?? 'other',
    displayName: account.displayName ?? '',
    customName: account.customName ?? '',
    group: account.group ?? '',
    handle: account.handle ?? '',
    profileUrl: account.profileUrl ?? '',
    avatarUrl: account.avatarUrl ?? '',
    note: account.note ?? '',
    bindMethod: account.bindMethod ?? 'manual',
  }
}

export function OpsAccountPage() {
  const customNameId = useId()
  const language = usePreferences((state) => state.language)
  const openWebKeys = usePlatformWebViews((state) => state.openKeys)
  const webPages = usePlatformWebViews((state) => state.pages)
  const isZh = language === 'zh'

  const [accounts, setAccounts] = useState<Account[]>([])
  const [platforms, setPlatforms] = useState<PlatformDescriptor[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  // 平台矩阵当前选中的平台；默认落在公众号（最常用、且能直接看到登录态）。
  const [selectedPlatform, setSelectedPlatform] = useState('all')
  // 「全部平台」的两种视图：columns = 按平台分栏（一平台一列，栏内竖排），
  // grid = 按平台分组、组内用宫格（与具体平台视图同一套宫格）。
  const [allViewMode, setAllViewMode] = useState<'columns' | 'grid'>('columns')
  // 左侧「社媒平台」栏折叠成图标轨：只留平台图标，悬停气泡补平台名与账号数。
  const [platformRailCollapsed, setPlatformRailCollapsed] = useState(() => {
    try {
      return localStorage.getItem(PLATFORM_RAIL_COLLAPSED_KEY) === '1'
    } catch {
      return false
    }
  })
  const togglePlatformRail = useCallback(() => {
    setPlatformRailCollapsed((prev) => {
      const next = !prev
      try {
        localStorage.setItem(PLATFORM_RAIL_COLLAPSED_KEY, next ? '1' : '0')
      } catch {
        // 存不了也不影响本次会话的折叠切换
      }
      return next
    })
  }, [])
  // 搜索框只挂在「全部平台」工具条上，因此这个关键字也只影响那一栏的列表。
  const [accountQuery, setAccountQuery] = useState('')
  const [accountsMasked, setAccountsMasked] = useState(false)
  const accountDisplayName = useCallback((account: Account | null) => accountsMasked
    ? (isZh ? '已打码账号' : 'Masked account')
    : socialAccountName(account, isZh ? '未命名账号' : 'Untitled'), [accountsMasked, isZh])
  const renderAccountName = (account: Account) => (
    <AccountText value={socialAccountName(account, isZh ? '未命名账号' : 'Untitled')} masked={accountsMasked} label={isZh ? '已打码账号' : 'Masked account'} />
  )
  // 二级选中：平台下某个具体账号。为 null 表示「平台级」（看整个平台的网页后台），
  // 选中账号则进该账号自己的实例——各账号独立 WebView2 profile，登录态互不串。
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null)
  const [selectedPageKey, setSelectedPageKey] = useState<string | null>(null)
  // 公众号账号的登录态（按账号ID）。公众号与其它平台同构：账号记录就是 OpsPlatformAccount，
  // 这里只额外叠一层「会话是否可用于发布」的展示。
  const [wechatStatuses, setWechatStatuses] = useState<Record<string, wechatWebStatus>>({})

  // 「检测登录状态」的结果（按账号 ID）。用一次性检测写入，不做轮询。
  const [loginStatuses, setLoginStatuses] = useState<Record<string, OpsAccountLoginStatus>>({})
  const [checkingLogins, setCheckingLogins] = useState(false)
  /** 平台网页诊断捕获（Electron 主进程 webContents.debugger，仅本机落盘）。 */
  const [captureStatus, setCaptureStatus] = useState<PlatformCaptureStatus | null>(null)
  const [captureBusy, setCaptureBusy] = useState(false)
  const [loginDialogOpen, setLoginDialogOpen] = useState(false)

  const [draft, setDraft] = useState<DraftState | null>(null)
  // 登录 / OAuth 账号的编辑弹窗（复用登录成功后的确认弹窗样式），与新建 / 手动登记的 draft 弹窗分开。
  const [editAccount, setEditAccount] = useState<Account | null>(null)
  const [saving, setSaving] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<Account | null>(null)
  const [pendingLogout, setPendingLogout] = useState<Account | null>(null)

  // 授权：clientId 记在本机；auth 是当前这一次回环授权的结果。
  const [clientId, setClientId] = useState(() => {
    try {
      return localStorage.getItem(X_CLIENT_ID_KEY) ?? ''
    } catch {
      return ''
    }
  })
  const [auth, setAuth] = useState<{ state: string; status: string; message: string } | null>(null)
  const [authBusy, setAuthBusy] = useState(false)
  // 主页校验的现场结果：不落到保存流程里，只是给用户一个「这个号是真的」的判断依据。
  const [probe, setProbe] = useState<{ kind: 'idle' | 'busy' | 'ok' | 'fail'; text: string }>({
    kind: 'idle',
    text: '',
  })
  const pollTimerRef = useRef<number | null>(null)
  // 回环回调地址由 Go 侧单一来源给出：界面上要显示它，用户得先去平台后台登记这一条。
  const [redirectUri, setRedirectUri] = useState(OpsAuthRedirectFallback)

  const platformName = useMemo(() => {
    const map = new Map<string, string>()
    for (const platform of platforms) map.set(platform.slug, platform.name)
    return map
  }, [platforms])

  // 每个平台已登记的账号数（公众号与其它平台一样，按 OpsPlatformAccount 记录统计）。
  const accountCountByPlatform = useMemo(() => {
    const map = new Map<string, number>()
    for (const account of accounts) {
      const slug = account.platform ?? 'other'
      map.set(slug, (map.get(slug) ?? 0) + 1)
    }
    return map
  }, [accounts])

  const visibleAccounts = useMemo(
    () => (selectedPlatform === 'all' ? accounts : accounts.filter((account) => (account.platform ?? 'other') === selectedPlatform)),
    [accounts, selectedPlatform],
  )

  // 内容区按平台分栏：一个平台一栏，栏内竖排该平台的账号。
  // 栏序跟随 Go 侧返回的平台目录（稳定）；目录里没有的历史平台排在末尾、照样成栏；
  // 筛选到单个平台时恒定显示那一栏（哪怕还没有账号，也要保留「添加」入口）。
  // 搜索只过滤「全部平台」那一份列表：匹配账号名 / handle / 平台名（大小写不敏感）。
  const filteredAccounts = useMemo(() => {
    const keyword = accountQuery.trim().toLowerCase()
    if (!keyword) return visibleAccounts
    return visibleAccounts.filter((account) =>
      [account.customName, account.displayName, account.handle, platformName.get(account.platform ?? 'other')]
        .some((field) => (field ?? '').toLowerCase().includes(keyword)),
    )
  }, [accountQuery, platformName, visibleAccounts])

  // 内容区分栏 / 分组都以过滤后的列表为准，搜索时不会残留不匹配的栏。
  const accountGroups = useMemo(() => {
    const bySlug = new Map<string, Account[]>()
    for (const account of filteredAccounts) {
      const slug = account.platform ?? 'other'
      const list = bySlug.get(slug)
      if (list) list.push(account)
      else bySlug.set(slug, [account])
    }
    const known = platforms.map((platform) => platform.slug ?? 'other')
    const slugs = selectedPlatform === 'all'
      ? [...known.filter((slug) => bySlug.has(slug)), ...[...bySlug.keys()].filter((slug) => !known.includes(slug))]
      : [selectedPlatform]
    return slugs.map((slug) => ({
      slug,
      name: platformName.get(slug) ?? slug,
      accounts: bySlug.get(slug) ?? [],
    }))
  }, [platformName, platforms, selectedPlatform, filteredAccounts])

  const selectedPlatformName = selectedPlatform === 'all'
    ? (isZh ? '全部平台' : 'All platforms')
    : (platformName.get(selectedPlatform) ?? selectedPlatform)

  // 当前选中的具体账号（二级）；只在本平台的账号里找，避免切换平台后残留上一平台的选中。
  const selectedAccount = useMemo(
    () => (selectedAccountId ? accounts.find((a) => a.id === selectedAccountId && (a.platform ?? 'other') === selectedPlatform) ?? null : null),
    [accounts, selectedAccountId, selectedPlatform],
  )

  // 内嵌网页实例键：平台级用 slug，账号级用 `平台#账号ID`（Go 侧据此隔离 user-data folder）。
  // 网页后台只在「选中某个账号」时打开：每个账号（含公众号）各自独立 profile。
  const isWebViewOpen = Boolean(selectedAccount && PLATFORM_WEB_URL[selectedPlatform])
  const accountWebKey = selectedAccount ? `${selectedPlatform}#${selectedAccount.id}` : ''
  const childPage = selectedPageKey ? webPages.find((page) => page.key === selectedPageKey && page.accountKey === accountWebKey) : undefined
  const webInstanceKey = childPage?.key ?? accountWebKey
  const selectedWebKeyRef = useRef(webInstanceKey)
  selectedWebKeyRef.current = webInstanceKey

  // 多页签堆叠：所有已打开账号/子页都保持挂载（<webview>），只有当前页签可见；切回来不丢状态。
  const urlForPaneKey = useCallback((key: string) => {
    const page = webPages.find((p) => p.key === key)
    if (page?.url) return page.url
    const base = key.includes('#') ? key.slice(0, key.indexOf('#')) : key
    return PLATFORM_WEB_URL[base] ?? ''
  }, [webPages])

  const paneKeys = useMemo(() => {
    const set = new Set<string>()
    for (const k of openWebKeys) set.add(k)
    if (webInstanceKey) set.add(webInstanceKey)
    // 排序固定顺序：避免每秒轮询导致 openKeys 顺序变化 → DOM 重排 → <webview> 被搬动重载。
    return [...set].filter((k) => Boolean(urlForPaneKey(k))).sort()
  }, [openWebKeys, webInstanceKey, urlForPaneKey])
  const openedAccounts = openWebKeys
    .filter((key) => !key.includes('/page-'))
    .flatMap((key) => {
      const account = accounts.find((item) => `${item.platform ?? 'other'}#${item.id}` === key)
      return account ? [{ key, account }] : []
    })
    // 顺序跟左侧账号列表一致，避免每次轮询拿到的页签顺序不同导致列表来回跳。
    .sort((a, b) => accounts.indexOf(a.account) - accounts.indexOf(b.account))

  const accountNames = useMemo(() => new Map(accounts.map(account => [`${account.platform}#${account.id}`, accountDisplayName(account)])), [accounts, accountDisplayName])
  const openSavedWeb = (result: PlatformBrowserOpenResult) => {
    usePlatformWebViews.getState().setPages(result.pages)
    const separator = result.page.accountKey.indexOf('#')
    setSelectedPlatform(result.page.accountKey.slice(0, separator))
    setSelectedAccountId(result.page.accountKey.slice(separator + 1))
    setSelectedPageKey(result.page.key === result.page.accountKey ? null : result.page.key)
  }

  const selectAfterPageClosed = useCallback((key: string) => {
    const activeKey = selectedWebKeyRef.current
    if (activeKey !== key && !activeKey.startsWith(`${key}/page-`)) return
    setSelectedPageKey(null)
    if (key.includes('/page-')) return
    const rootKeys = usePlatformWebViews.getState().pages.filter((page) => !page.parentKey).map((page) => page.key)
    const index = rootKeys.indexOf(key)
    const next = index >= 0 ? rootKeys[index + 1] ?? rootKeys[index - 1] : undefined
    if (next) {
      const separator = next.indexOf('#')
      setSelectedPlatform(next.slice(0, separator))
      setSelectedAccountId(next.slice(separator + 1))
    } else {
      setSelectedAccountId(null)
    }
  }, [])

  const closeAccountWeb = async (key: string) => {
    try {
      await ClosePlatformWebView(key)
      selectAfterPageClosed(key)
      usePlatformWebViews.getState().markClosed(key)
      const pages = await ListPlatformWebPages()
      usePlatformWebViews.getState().setPages(pages ?? [])
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : String(cause))
    }
  }

  // 地址栏搬到**窗口标题栏**中间那一格：槽位由 DesktopTitleBar 恒定渲染，页面只负责投进去。
  // 这样它像浏览器一样长在窗框上（水平居中），内容区也不再被多占一行。
  const platformToolbarSlot = usePortalTarget('[data-title-bar-center-slot]', isWebViewOpen)

  // 当前平台下已登记的账号（左侧平台名下的二级项）。

  const load = useCallback(async () => {
    setError('')
    try {
      const [nextPlatforms, nextAccounts] = await Promise.all([ListOpsPlatforms(), ListOpsAccounts()])
      setPlatforms(nextPlatforms ?? [])
      setAccounts(nextAccounts ?? [])
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  // 原生层是新页签与关闭的权威来源；列表轮询同时更新页面标题和前端刷新后的状态。
  useEffect(() => {
    let disposed = false
    let inFlight = false
    let generation = 0
    const refresh = async (createdKey?: string) => {
      if (inFlight && !createdKey) return
      inFlight = true
      const request = ++generation
      try {
        const pages = await ListPlatformWebPages()
        if (disposed || request !== generation) return
        usePlatformWebViews.getState().setPages(pages ?? [])
        if (createdKey) {
          const page = pages?.find((item) => item.key === createdKey)
          if (page) {
            const separator = page.accountKey.indexOf('#')
            if (separator < 1) return
            setSelectedPlatform(page.accountKey.slice(0, separator))
            setSelectedAccountId(page.accountKey.slice(separator + 1))
            setSelectedPageKey(page.key)
          }
        }
      } catch { /* 非原生预览无绑定；保留已有状态。 */ }
      finally { if (request === generation) inFlight = false }
    }
    const off = Events.On('platform-web:pages-changed', (event) => {
      const change = event.data as { kind?: string; key?: string; message?: string } | undefined
      if (change?.kind === 'error') toast.error(change.message || '网页页签打开失败')
      if (change?.kind === 'closed' && change.key) selectAfterPageClosed(change.key)
      void refresh(change?.kind === 'created' ? change.key : undefined)
    })
    void refresh()
    const timer = window.setInterval(() => void refresh(), 1000)
    return () => { disposed = true; off(); window.clearInterval(timer) }
  }, [selectAfterPageClosed])

  // 内嵌 webview 里 window.open / target=_blank 打开的新标签：主进程已让 Go 登记子页签，
  // 这里刷新列表并切到该页签（子页签会挂在账号下、按 accountKey/page-* 渲染新的 webview）。
  useEffect(() => {
    const bridge = (window as unknown as { __EMULSION__?: { pane?: { onOpenNewTab?: (cb: (p: { page?: { key: string; accountKey: string } }) => void) => () => void } } }).__EMULSION__
    if (!bridge?.pane?.onOpenNewTab) return
    const off = bridge.pane.onOpenNewTab((payload) => {
      const page = payload?.page
      if (!page?.key) return
      void ListPlatformWebPages()
        .then((pages) => usePlatformWebViews.getState().setPages(pages ?? []))
        .catch(() => undefined)
      const accountKey = String(page.accountKey || '')
      const sep = accountKey.indexOf('#')
      if (sep > 0) {
        setSelectedPlatform(accountKey.slice(0, sep))
        setSelectedAccountId(accountKey.slice(sep + 1))
      }
      setSelectedPageKey(page.key)
    })
    return off
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // 深链进某个账号：发布助手的「打开后台 / 去后台确认」跳到 `?account=<id>`，
  // 这里选中它之后立刻把参数消费掉（replace），刷新 / 返回都不会反复进入同一账号。
  const [searchParams, setSearchParams] = useSearchParams()
  useEffect(() => {
    const target = searchParams.get('account')
    if (!target) return
    const targetAccount = accounts.find((item) => item.id === target)
    if (!targetAccount) return
    setSelectedPlatform(targetAccount.platform ?? 'other')
    setSelectedAccountId(targetAccount.id)
    setSelectedPageKey(null)
    const next = new URLSearchParams(searchParams)
    next.delete('account')
    setSearchParams(next, { replace: true })
  }, [accounts, searchParams, setSearchParams])

  // 公众号登录窗口登录并确认创建后，Go 侧回写账号并 emit 该事件，这里刷新列表。
  useEffect(() => {
    const off = Events.On('ops:accounts-changed', () => {
      void load()
    })
    return () => off()
  }, [load])

  // 公众号账号的会话状态（按账号ID）。公众号登录窗口与其它平台共用同一条链路，
  // 登录并确认创建后 Go 侧写入会话并 emit `ops:accounts-changed`，这里只负责把状态取回来展示。
  const refreshWechatStatuses = useCallback(async () => {
    try {
      const list = await ListWeChatWebAccounts()
      const next: Record<string, wechatWebStatus> = {}
      for (const status of list ?? []) {
        if (status?.accountId) next[status.accountId] = status
      }
      setWechatStatuses(next)
    } catch {
      /* 桥未就绪时静默，保持上次状态 */
    }
  }, [])

  useEffect(() => {
    void refreshWechatStatuses()
    const timer = window.setInterval(() => void refreshWechatStatuses(), 4000)
    return () => window.clearInterval(timer)
  }, [refreshWechatStatuses])

  // 诊断捕获状态由主进程维护；开始/停止/达到大小上限都会广播一次。
  useEffect(() => {
    const api = window.__EMULSION__?.platformCapture
    if (!api) return
    let cancelled = false
    void api.status().then((status) => {
      if (!cancelled) setCaptureStatus(status)
    }).catch(() => {})
    const off = Events.On('platform-web:capture', (event) => {
      const status = event.data as PlatformCaptureStatus | undefined
      if (status) setCaptureStatus(status)
    })
    return () => {
      cancelled = true
      off()
    }
  }, [])

  const exportWebCapture = useCallback(async () => {
    const api = window.__EMULSION__?.platformCapture
    if (!api) return
    try {
      const result = await api.export()
      if (result?.path) {
        toast.success(isZh ? '诊断日志已导出' : 'Diagnostics exported', {
          description: isZh ? `${result.path}\n可直接交给 AI 分析。` : `${result.path}\nReady to share with AI.`,
        })
      }
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : String(cause))
    }
  }, [isZh])

  const toggleWebCapture = useCallback(async (on: boolean) => {
    const api = window.__EMULSION__?.platformCapture
    if (!api || captureBusy) return
    setCaptureBusy(true)
    try {
      const status = on ? await api.start() : await api.stop()
      setCaptureStatus(status)
      if (on) {
        toast.success(isZh ? '已开始网页诊断捕获' : 'Web diagnostics capture started', {
          description: isZh
            ? '仅记录在本机（已脱敏、截断）。操作完成后停止并导出，交给 AI 分析。'
            : 'Recorded on this device only (redacted and truncated). Stop and export when done.',
        })
      } else {
        toast.success(isZh ? '已停止网页诊断捕获' : 'Web diagnostics capture stopped', {
          description: status.lastFile,
          action: status.lastFile ? {
            label: isZh ? '导出' : 'Export',
            onClick: () => void exportWebCapture(),
          } : undefined,
        })
      }
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setCaptureBusy(false)
    }
  }, [captureBusy, exportWebCapture, isZh])

  // 一键检测所有平台账号的登录态：Go 侧逐账号读取其持久化分区的登录 cookie 判定，不开窗口。
  // 先显示检测动画，检测结束（且动画至少可见一小段）后再切换到结果弹窗。
  const checkAccountLogins = useCallback(async () => {
    setCheckingLogins(true)
    const startedAt = Date.now()
    try {
      const list = await CheckOpsAccountLogins()
      const next: Record<string, OpsAccountLoginStatus> = {}
      for (const status of list ?? []) {
        if (status?.accountId) next[status.accountId] = status as OpsAccountLoginStatus
      }
      const elapsed = Date.now() - startedAt
      if (elapsed < 700) await new Promise((resolve) => setTimeout(resolve, 700 - elapsed))
      setLoginStatuses(next)
      setCheckingLogins(false)
      setLoginDialogOpen(true)
    } catch (err) {
      setCheckingLogins(false)
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }, [])

  useEffect(() => {
    void GetOpsAccountRedirectURI()
      .then((value) => {
        if (value) setRedirectUri(value)
      })
      .catch(() => undefined)
  }, [])

  const openCreate = (platform?: string) => {
    setProbe({ kind: 'idle', text: '' })
    setAuth(null)
    const nextPlatform = platform ?? EMPTY_DRAFT.platform
    setDraft({
      ...EMPTY_DRAFT,
      platform: nextPlatform,
      // 支持登录接入的平台默认走「登录接入」；否则只能是手动登记。
      bindMethod: platformSupportsLogin(nextPlatform) ? 'login' : 'manual',
    })
  }
  const openEdit = (account: Account) => {
    setProbe({ kind: 'idle', text: '' })
    setAuth(null)
    // 登录 / OAuth 账号的昵称、ID、头像由平台决定：编辑时复用登录成功后的确认弹窗
    // （只读展示平台资料 + 可改自定义名称 / 分组 / 备注）。手动登记账号没有平台资料，
    // 仍走原有表单维护名称 / ID / 主页 / 头像。
    if (accountEntryKind(account) !== 'manual') {
      setEditAccount(account)
      return
    }
    setDraft(draftFromAccount(account))
  }

  // 「退出账号」：清空该账号的登录态（销毁内嵌实例 + 删 profile 目录 + 公众号会话），
  // 然后把账号记录一并移除。账号本来就是「登录并确认后才创建」的，留着一条没有登录态的记录
  // 只会变成列表里的垃圾条目；要再用这个号，重新「添加账号」登录一次即可。
  const handleLogoutAccount = async (account: Account) => {
    try {
      try {
        await LogoutPlatformAccount(account.platform ?? 'other', account.id ?? '')
      } catch {
        /* 清登录态失败不阻断移除记录：记录本身可能是已失效的残留 */
      }
      usePlatformWebViews.getState().markClosed(`${account.platform ?? 'other'}#${account.id}`)
      await deleteAccountRecord(account.id ?? '')
      toast.success(isZh ? '已退出并移除该账号' : 'Signed out and removed')
      if (selectedAccountId === account.id) setSelectedAccountId(null)
      await load()
      await refreshWechatStatuses()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  // 「信息更新」：读取当前已打开网页里的账号信息，回写客户端显示。
  const handleRefreshInfo = async (account: Account) => {
    if (accountEntryKind(account) === 'manual') {
      toast.error(isZh ? '手动登记的账号没有登录态，无法信息更新' : 'Manual entry has no session; refresh is unavailable')
      return
    }
    try {
      const updated = await RefreshAccountInfo(account.platform ?? 'other', account.id ?? '')
      toast.success(isZh ? `已更新账号信息${updated?.displayName ? '：' + updated.displayName : ''}` : 'Account info updated')
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  // 「添加账号」对所有有网页版的平台（含公众号）走同一条链路：开该账号独立 profile 的应用内登录窗口，
  // 登录并确认后才由 Go 侧创建账号记录 —— 同平台再加一个号也不会串 cookie。
  const handleAddForPlatform = async (platform?: string) => {
    const slug = platform ?? (selectedPlatform === 'all' ? undefined : selectedPlatform)
    if (!slug) {
      openCreate(undefined)
      return
    }
    // 暂时禁用新增的平台：直接给出原因，别让用户点开登录窗口后才发现不行。
    const blocked = addBlockedReason(slug)
    if (blocked) {
      toast.error(blocked)
      return
    }
    if (PLATFORM_WEB_URL[slug]) {
      try {
        setSelectedAccountId(null)
        // 统一登录弹窗：任何入口（这里是左栏 / 页头的「添加账号」）都走同一个会话。
        const bound = await usePlatformLogin.getState().start(slug)
        toast.success(
          isZh
            ? `已绑定 ${bound.name || platformName.get(slug) || slug}`
            : `Bound ${bound.name || platformName.get(slug) || slug}`,
        )
        await load()
      } catch (err) {
        // 用户自己关掉弹窗（或关掉登录网页）属于正常取消，不该再挨一条红字。
        if (!isSilentLoginFailure(err)) toast.error(err instanceof Error ? err.message : String(err))
      }
      return
    }
    // 无网页版入口的平台：仍以手动登记建一个账号槽位。
    try {
      const pname = platformName.get(slug) ?? slug
      const saved = await SaveOpsAccount(
        OpsPlatformAccount.createFrom({
          id: '',
          platform: slug,
          displayName: `${pname}${isZh ? '账号' : ' account'}`,
          handle: '',
          profileUrl: '',
          note: '',
          bindMethod: 'manual',
        }),
      )
      if (!saved?.id) throw new Error(isZh ? '创建账号失败' : 'Create failed')
      await load()
      setSelectedAccountId(saved.id)
      toast.success(isZh ? '已新建账号，请在右侧网页登录' : 'Account created — sign in on the right')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  const activePlatform = useMemo(
    () => platforms.find((platform) => platform.slug === draft?.platform) ?? null,
    [platforms, draft?.platform],
  )
  const oauthAvailable = canAuthorize(activePlatform)
  // 授权模式下账号由回调写入，页脚的「保存」不该可用——否则会存下一条没有凭据的空壳。
  const isOauthDraft = draft?.bindMethod === 'oauth' && oauthAvailable
  const isWechatDraft = draft?.platform === 'wechat_mp'
  const isLoginDraft = draft?.bindMethod === 'login' && platformSupportsLogin(draft?.platform)
  // 编辑已有账号时：登录接入 / OAuth 的昵称与 ID 由平台决定，不允许手改；手动登记仍可编辑。
  const identityLocked = Boolean(draft?.id) && accountEntryKind(draft) !== 'manual'
  const canSave = Boolean(
    draft &&
      draft.platform &&
      (isOauthDraft
        ? Boolean(draft.id)
        : isLoginDraft && !draft.id
          ? true
          : isWechatDraft || draft.displayName.trim()),
  )

  /** 轮询回环授权结果。成功时账号已由 Go 侧写入，这里只负责刷新与收尾。 */
  useEffect(() => {
    if (!auth || auth.status !== 'pending') return
    let cancelled = false
    const tick = async () => {
      try {
        const status = await GetOpsAccountAuthStatus(auth.state)
        if (cancelled || !status) return
        if (status.status === 'success') {
          setAuth({ state: auth.state, status: 'success', message: '' })
          setAuthBusy(false)
          toast.success(isZh ? '已连接，令牌已加密保存在本机' : 'Connected — token stored encrypted locally')
          setDraft(null)
          await load()
        } else if (status.status === 'failed') {
          setAuth({ state: auth.state, status: 'failed', message: status.message ?? '' })
          setAuthBusy(false)
        }
      } catch {
        /* 单次轮询失败不当作授权失败：回调完成的那一刻 Go 那边可能刚好在写盘。 */
      }
    }
    void tick()
    pollTimerRef.current = window.setInterval(() => void tick(), 1500)
    return () => {
      cancelled = true
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current)
        pollTimerRef.current = null
      }
    }
  }, [auth, isZh, load])

  const handleAuthorize = async () => {
    if (!oauthAvailable || authBusy) return
    const id = clientId.trim()
    if (!id) {
      toast.error(isZh ? '先填 X 开发者应用的 OAuth 2.0 Client ID' : 'Enter the X app client ID first')
      return
    }
    try {
      localStorage.setItem(X_CLIENT_ID_KEY, id)
    } catch {
      /* 隐私模式下写不进也不影响本次授权。 */
    }
    setAuthBusy(true)
    setAuth({ state: '', status: 'pending', message: '' })
    try {
      const started = await BeginOpsAccountAuth('x', id)
      if (!started?.authUrl || !started.state) throw new Error(isZh ? '授权地址为空' : 'Empty authorize URL')
      setAuth({ state: started.state, status: 'pending', message: '' })
      // 用系统浏览器而不是应用内 WebView：登录态不该混进应用自己的会话，地址栏可见也更可信。
      void Browser.OpenURL(started.authUrl)
    } catch (err) {
      setAuthBusy(false)
      setAuth({ state: '', status: 'failed', message: err instanceof Error ? err.message : String(err) })
    }
  }

  const handleProbe = async () => {
    const target = (draft?.profileUrl ?? '').trim()
    if (!target || probe.kind === 'busy') return
    setProbe({ kind: 'busy', text: isZh ? '正在校验…' : 'Checking…' })
    try {
      const result = await VerifyOpsAccountProfile(target)
      if (result?.reachable) {
        setProbe({
          kind: 'ok',
          text: result.title ? `${isZh ? '可访问' : 'Reachable'} · ${result.title}` : isZh ? '可访问' : 'Reachable',
        })
      } else {
        setProbe({
          kind: 'fail',
          text: result?.error || (isZh ? '未能验证（平台可能拦截了探测请求）' : 'Could not verify'),
        })
      }
    } catch (err) {
      setProbe({ kind: 'fail', text: err instanceof Error ? err.message : String(err) })
    }
  }

  const handleSave = async () => {
    if (!draft || !canSave || saving) return
    setSaving(true)
    try {
      // 新建「登录接入」账号：不预先保存空壳，直接开登录窗口，登录确认后才由 Go 侧创建账号。
      // 「手动登记」不走这里——它只保存一条资料记录，不建立登录态。
      if (!draft.id && isLoginDraft) {
        const plat = draft.platform
        setDraft(null)
        try {
          // 走统一登录弹窗：账号只在登录并确认后由 Go 侧创建，取消不会留下空账号。
          const bound = await usePlatformLogin.getState().start(plat)
          toast.success(
            isZh
              ? `已绑定 ${bound.name || platformName.get(plat) || plat}`
              : `Bound ${bound.name || platformName.get(plat) || plat}`,
          )
          await load()
        } catch (err) {
          // 用户自己关掉弹窗（或关掉登录网页）属于正常取消，不该再挨一条红字。
          if (!isSilentLoginFailure(err)) toast.error(err instanceof Error ? err.message : String(err))
        }
        return
      }
      const saved = await SaveOpsAccount(
        OpsPlatformAccount.createFrom({
          id: draft.id,
          platform: draft.platform,
          displayName: draft.displayName,
          customName: draft.customName,
          group: draft.group,
          handle: draft.handle,
          profileUrl: draft.profileUrl,
          avatarUrl: draft.avatarUrl,
          note: draft.note,
          bindMethod: draft.bindMethod,
        }),
      )
      if (!saved) throw new Error(isZh ? '保存失败' : 'Save failed')
      toast.success(draft.id ? (isZh ? '已更新账号' : 'Account updated') : isZh ? '已添加账号' : 'Account added')
      setDraft(null)
      await load()
      if (draft.platform === 'wechat_mp') {
        await refreshWechatStatuses()
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    if (!pendingDelete?.id) return
    try {
      // 删除账号记录时顺带清掉该账号在本机的独立 profile（登录态），避免残留目录/登录。
      if (pendingDelete.platform) {
        try {
          await LogoutPlatformAccount(pendingDelete.platform, pendingDelete.id)
          usePlatformWebViews.getState().markClosed(`${pendingDelete.platform}#${pendingDelete.id}`)
        } catch {
          /* 清理失败不阻断删除 */
        }
      }
      await deleteAccountRecord(pendingDelete.id)
      usePlatformWebViews.getState().markClosed(`${pendingDelete.platform ?? 'other'}#${pendingDelete.id}`)
      if (selectedAccountId === pendingDelete.id) setSelectedAccountId(null)
      toast.success(isZh ? '已删除账号' : 'Account removed')
      setPendingDelete(null)
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  /**
   * 打开账号的网页后台。必须**同时把左栏切到它所属的平台**：
   * `selectedAccount` 只在「当前平台」的账号里找，停在「全部平台」时永远找不到，
   * 于是从宫格 / 分栏里点「进入后台」会像按钮没反应（只在具体平台视图下有效）。
   * 返回是否真的打开了网页（没有网页版入口的平台返回 false，由调用方转去编辑弹层）。
   */
  const openAccountWeb = (account: Account): boolean => {
    const platform = account.platform ?? 'other'
    if (!PLATFORM_WEB_URL[platform]) return false
    setSelectedPlatform(platform)
    setSelectedAccountId(account.id)
    setSelectedPageKey(null)
    return true
  }

  const loginStatusMeta = (status?: OpsAccountLoginStatus) => {
    if (!status) return null
    switch (status.status) {
      case 'logged_in':
        return { dot: 'bg-emerald-500', label: isZh ? '已登录' : 'Signed in' }
      case 'logged_out':
        return { dot: 'bg-rose-500', label: isZh ? '未登录' : 'Signed out' }
      case 'no_login':
        return { dot: 'bg-muted-foreground/40', label: isZh ? '仅登记' : 'Manual' }
      default:
        return { dot: 'bg-amber-500', label: isZh ? '未知' : 'Unknown' }
    }
  }

  const renderLoginDot = (account: Account, className = '') => {
    const status = loginStatuses[account.id]
    const meta = loginStatusMeta(status)
    if (!meta) return null
    return (
      <span
        className={`inline-block size-2 shrink-0 rounded-full ${meta.dot} ${className}`}
        title={!accountsMasked && status?.message ? `${meta.label} · ${status.message}` : meta.label}
        aria-label={meta.label}
      />
    )
  }

  const renderAccountCard = (account: Account, layout: 'row' | 'tile') => {
    const tile = layout === 'tile'
    const name = accountDisplayName(account)
    const menuLabel = isZh ? `${name}的更多操作` : `More actions for ${name}`
    return (
      <div key={account.id} className="relative flex min-w-0 items-center rounded-lg border border-border/60 bg-card transition-colors hover:border-border focus-within:border-ring">
        <Button type="button" variant="ghost" size="none" title={name}
          className={`min-w-0 flex-1 gap-2 ${tile ? 'flex-col self-stretch px-3 py-4' : 'justify-start px-2.5 py-2 text-left'}`}
          onClick={() => { if (!openAccountWeb(account)) openEdit(account) }}>
          <span className={`flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted ${tile ? 'size-10' : 'size-8'}`}>
            {account.avatarUrl
              ? <img src={account.avatarUrl} alt="" referrerPolicy="no-referrer" className="size-full object-cover" />
              : <PlatformMark platform={account.platform ?? 'other'} size={tile ? 20 : 16} />}
          </span>
          <span className={`min-w-0 ${tile ? 'w-full text-center' : 'flex-1'}`}>
            <span className={`flex items-center gap-1.5 text-ui-sm font-medium ${tile ? 'justify-center' : ''}`}>
              {renderLoginDot(account)}<span className="truncate">{renderAccountName(account)}</span>
            </span>
            {account.handle && account.handle !== socialAccountName(account) && <span className="block truncate text-label font-normal text-muted-foreground"><AccountText value={account.handle} masked={accountsMasked} label={isZh ? '已打码账号 ID' : 'Masked account ID'} /></span>}
          </span>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-xs" aria-label={menuLabel} title={menuLabel}
              className={`text-muted-foreground ${tile ? 'absolute top-1 right-1' : 'mr-1'}`}><Ellipsis /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => openEdit(account)}><Pencil />{isZh ? '编辑' : 'Edit'}</DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={() => setPendingDelete(account)}><Trash2 />{isZh ? '删除' : 'Delete'}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    )
  }

  /** 宫格首块的「添加账号」卡；带上该平台的禁用原因（R15）。 */
  const renderAddTile = (slug: string) => (
    <button
      key={`add-${slug}`}
      type="button"
      onClick={() => handleAddForPlatform(slug)}
      disabled={Boolean(addBlockedReason(slug))}
      title={addBlockedReason(slug) || undefined}
      className="flex w-full flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-border/70 p-2.5 text-muted-foreground/80 transition-colors hover:border-border hover:bg-accent/40 hover:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-border/70 disabled:hover:bg-transparent disabled:hover:text-muted-foreground/80"
    >
      <span className="flex size-12 items-center justify-center rounded-full border border-dashed border-border/70">
        <Plus className="size-5" />
      </span>
      <span className="text-label">{isZh ? '添加账号' : 'Add account'}</span>
    </button>
  )

  // 「账号管理 / 发布助手」是同一页的两个页签：tab 落在 URL 上（`?tab=publish`），
  // 侧栏与旧路由 `/publish-assistant` 都靠它跳进来，刷新也不会丢。
  const activeTab: 'accounts' | 'publish' =
    searchParams.get('tab') === 'publish' ? 'publish' : 'accounts'
  const switchTab = (next: 'accounts' | 'publish') => {
    const params = new URLSearchParams(searchParams)
    if (next === 'publish') {
      params.set('tab', 'publish')
      // 账号深链是给「账号管理」里的内嵌网页用的，切到发布助手时不必留着。
      params.delete('account')
    } else {
      params.delete('tab')
    }
    setSearchParams(params, { replace: true })
  }
  const tabSwitcher = (
    <SegmentedTabs
      size="sm"
      fill={false}
      value={activeTab}
      options={[
        { value: 'accounts', label: isZh ? '账号管理' : 'Accounts' },
        { value: 'publish', label: isZh ? '发布助手' : 'Publish' },
      ]}
      onChange={switchTab}
      ariaLabel={isZh ? '社媒平台视图' : 'Social platform view'}
    />
  )

  const captureMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant={captureStatus?.active ? 'secondary' : 'outline'}
          className="relative"
          aria-label={isZh ? '更多' : 'More'}
          title={isZh ? '更多' : 'More'}
        >
          <Ellipsis />
          {captureStatus?.active ? (
            <span className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-destructive" aria-hidden />
          ) : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-64">
        <DropdownMenuLabel>{isZh ? '诊断' : 'Diagnostics'}</DropdownMenuLabel>
        <DropdownMenuCheckboxItem
          checked={captureStatus?.active === true}
          disabled={captureBusy || !window.__EMULSION__?.platformCapture}
          onCheckedChange={(value) => void toggleWebCapture(value === true)}
        >
          {isZh ? '网页诊断捕获' : 'Web diagnostics capture'}
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={captureStatus?.active === true || !captureStatus?.lastFile || captureBusy}
          onSelect={() => void exportWebCapture()}
        >
          <Download />
          {isZh ? '导出网页诊断日志' : 'Export web diagnostics'}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )

  const headerActions = (
    <>
    <Button
      type="button"
      size="sm"
      variant="outline"
      onClick={() => void checkAccountLogins()}
      disabled={checkingLogins}
      title={isZh ? '检测各平台账号的登录状态（不打开窗口）' : 'Check sign-in status of each platform account (no window opened)'}
    >
      {checkingLogins ? <Loader2 className="animate-spin" /> : <ShieldCheck />}
      <span>{isZh ? '检测登录状态' : 'Check sign-in'}</span>
    </Button>
    <Button
      type="button"
      size="sm"
      variant={accountsMasked ? 'secondary' : 'outline'}
      aria-pressed={accountsMasked}
      onClick={() => setAccountsMasked(value => !value)}
      title={accountsMasked
        ? (isZh ? '恢复账号名称和账号 ID 显示' : 'Show account names and IDs')
        : (isZh ? '对账号名称和账号 ID 显示马赛克' : 'Mask account names and IDs with a mosaic')}
    >
      {accountsMasked ? <Eye /> : <EyeOff />}
      <span>{accountsMasked ? (isZh ? '取消打码' : 'Show accounts') : (isZh ? '账号打码' : 'Mask accounts')}</span>
    </Button>
    {captureMenu}
    </>
  )

  const railToggle = (
    <Button
      type="button"
      size="icon-xs"
      variant="ghost"
      onClick={togglePlatformRail}
      className="text-muted-foreground"
      aria-pressed={platformRailCollapsed}
      aria-label={platformRailCollapsed
        ? (isZh ? '展开平台栏' : 'Expand platform list')
        : (isZh ? '折叠平台栏' : 'Collapse platform list')}
      title={platformRailCollapsed
        ? (isZh ? '展开平台栏' : 'Expand platform list')
        : (isZh ? '折叠平台栏' : 'Collapse platform list')}
    >
      {platformRailCollapsed ? <PanelLeftOpen className="size-[13px]" /> : <PanelLeftClose className="size-[13px]" />}
    </Button>
  )

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background text-foreground">
      {/* 页头不再挂「添加账号」：分栏后每个平台表头右侧自带 + 按钮，页头那颗是重复入口。 */}
      <PageHeader title={isZh ? '社媒平台' : 'Social platforms'} actions={activeTab === 'accounts' ? headerActions : captureMenu}>
        {tabSwitcher}
        {activeTab === 'accounts' ? railToggle : null}
      </PageHeader>

      <Activity mode={activeTab === 'accounts' ? 'visible' : 'hidden'}>
      <div className="flex min-h-0 flex-1">
        {/* 左栏：平台，纵向排列。折叠后收成图标轨，平台名与账号数由悬停气泡补上。 */}
        <aside className={`flex min-h-0 shrink-0 flex-col border-r border-border/70 transition-[width] duration-200 ${platformRailCollapsed ? 'w-14' : 'w-52'}`}>
          <TooltipProvider delayDuration={200}>
          <ScrollArea className="min-h-0 flex-1" contentClassName={platformRailCollapsed ? 'flex flex-col items-center gap-1 px-1.5 py-2' : 'py-2'}>
          {platformRailCollapsed ? (
            <>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={isZh ? `全部平台 · ${accounts.length} 个账号` : `All platforms · ${accounts.length} accounts`}
                    aria-pressed={selectedPlatform === 'all'}
                    onClick={() => {
                      setSelectedPlatform('all')
                      setSelectedAccountId(null)
                      setSelectedPageKey(null)
                    }}
                    className={`flex size-9 items-center justify-center rounded-md transition-colors ${selectedPlatform === 'all' ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'}`}
                  >
                    <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"><LayoutGrid size={14} aria-hidden /></span>
                  </button>
                </TooltipTrigger>
                <TooltipContent side="right" sideOffset={8}>
                  <span className="font-medium">{isZh ? '全部平台' : 'All platforms'}</span>
                  <span className="text-muted-foreground tabular-nums">{isZh ? `${accounts.length} 个账号` : `${accounts.length} accounts`}</span>
                </TooltipContent>
              </Tooltip>
              {platforms.map((platform) => {
                const slug = platform.slug ?? 'other'
                const count = accountCountByPlatform.get(slug) ?? 0
                const selected = selectedPlatform === slug
                return (
                  <Tooltip key={slug}>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label={`${platform.name} · ${isZh ? `${count} 个账号` : `${count} accounts`}`}
                        aria-pressed={selected}
                        onClick={() => {
                          setSelectedPlatform(slug)
                          setSelectedAccountId(null)
                          setSelectedPageKey(null)
                        }}
                        className={`flex size-9 items-center justify-center rounded-md transition-colors ${selected ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'}`}
                      >
                        <span className={`flex size-6 shrink-0 items-center justify-center rounded-md ${PLATFORM_ACCENT[slug] ?? PLATFORM_ACCENT.other} ${count === 0 ? 'opacity-60' : ''}`}>
                          <PlatformMark platform={slug} size={14} />
                        </span>
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="right" sideOffset={8}>
                      <span className={`font-medium ${count === 0 ? 'opacity-70' : ''}`}>{platform.name}</span>
                      <span className="text-muted-foreground tabular-nums">{isZh ? `${count} 个账号` : `${count} account${count === 1 ? '' : 's'}`}</span>
                    </TooltipContent>
                  </Tooltip>
                )
              })}
            </>
          ) : (
          <>
          <button
            type="button"
            onClick={() => {
              setSelectedPlatform('all')
              setSelectedAccountId(null)
              setSelectedPageKey(null)
            }}
            className={`mx-2 mb-1 flex w-[calc(100%-1rem)] items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left transition-colors ${selectedPlatform === 'all' ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'}`}
          >
            <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"><LayoutGrid size={14} aria-hidden /></span>
            <span className="min-w-0 flex-1 truncate text-sm font-medium">{isZh ? '全部平台' : 'All platforms'}</span>
            <span className="shrink-0 text-xs">{accounts.length}</span>
          </button>
          {platforms.map((platform) => {
            const slug = platform.slug ?? 'other'
            const count = accountCountByPlatform.get(slug) ?? 0
            const selected = selectedPlatform === slug
            // 平台展开时显示二级项：先是「添加账号」，再是已添加的账号（公众号与其它平台一致）。
            const expanded = selected
            const nested = expanded ? accounts.filter((a) => (a.platform ?? 'other') === slug) : []
            return (
              <div key={slug} className="mb-0.5">
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => {
                    setSelectedPlatform(slug)
                    setSelectedAccountId(null)
                    setSelectedPageKey(null)
                  }}
                  className={`mx-2 flex w-[calc(100%-1rem)] items-center gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors ${selected ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'}`}
                >
                  {/* 0 个账号的平台降权：空平台连成一片时不该比有内容的平台更抢眼。 */}
                  <span className={`flex size-6 shrink-0 items-center justify-center rounded-md ${PLATFORM_ACCENT[slug] ?? PLATFORM_ACCENT.other} ${count === 0 ? 'opacity-60' : ''}`}>
                    <PlatformMark platform={slug} size={14} />
                  </span>
                  <span className={`min-w-0 flex-1 truncate text-sm ${count === 0 ? 'opacity-60' : ''}`}>{platform.name}</span>
                  <span className={`shrink-0 text-label-sm tabular-nums ${count === 0 ? 'opacity-40' : 'opacity-70'}`}>{count}</span>
                </button>

                {/* 二级项：展开后先「添加账号」，再列已添加的账号 */}
                {expanded ? (
                  <div className="mt-0.5 ml-5 space-y-0.5 border-l border-border/60 pl-1">
                    <button
                      type="button"
                      onClick={() => handleAddForPlatform(slug)}
                      disabled={Boolean(addBlockedReason(slug))}
                      title={addBlockedReason(slug) || undefined}
                      className="flex w-full items-center gap-1.5 rounded-md py-1.5 pl-2 pr-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
                    >
                      <Plus className="size-3" />
                      <span>{isZh ? '添加账号' : 'Add account'}</span>
                    </button>
                    {nested.map((account) => {
                      const active = selected && selectedAccountId === account.id
                      // 公众号额外显示「会话可用于发布」的状态点，其它平台就是普通的已连接标记。
                      const sessionBound = Boolean(wechatStatuses[account.id]?.bound)
                      return (
                        <button
                          key={account.id}
                          type="button"
                          onClick={() => { if (!openAccountWeb(account)) openEdit(account) }}
                          title={accountDisplayName(account)}
                          className={`flex w-full items-center gap-1.5 rounded-md py-1.5 pl-2 pr-2 text-left text-xs transition-colors ${active ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'}`}
                        >
                          {account.avatarUrl ? (
                            <img src={account.avatarUrl} alt="" referrerPolicy="no-referrer" className="size-4 shrink-0 rounded-full object-cover" />
                          ) : (
                            <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-muted text-[9px] font-medium text-muted-foreground">
                              {socialAccountName(account, '?').slice(0, 1)}
                            </span>
                          )}
                          <span className="min-w-0 flex-1 truncate">{renderAccountName(account)}</span>
                          {loginStatuses[account.id] ? renderLoginDot(account) : account.connected || sessionBound ? (
                            <ShieldCheck className="size-3 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
                          ) : null}
                        </button>
                      )
                    })}
                  </div>
                ) : null}
              </div>
            )
          })}
          </>
          )}
          </ScrollArea>
          {platformRailCollapsed ? (
            openedAccounts.length === 0 ? null : (
              <section className="flex max-h-[45%] shrink-0 flex-col items-center border-t border-border/70 py-2" aria-label={isZh ? '已打开的网页' : 'Open pages'}>
                <ScrollArea className="min-h-0" contentClassName="flex flex-col items-center gap-1 px-1.5">
                  {openedAccounts.map(({ key, account }) => {
                    const active = webInstanceKey === key
                    const name = accountDisplayName(account)
                    const platformLabel = platformName.get(account.platform ?? 'other') ?? account.platform
                    return (
                      <Tooltip key={key}>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            onClick={() => openAccountWeb(account)}
                            aria-current={active ? 'page' : undefined}
                            aria-label={isZh ? `切换到 ${name}` : `Switch to ${name}`}
                            className={`flex size-9 items-center justify-center rounded-md transition-colors ${active ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'}`}
                          >
                            {account.avatarUrl ? (
                              <img src={account.avatarUrl} alt="" referrerPolicy="no-referrer" className="size-5 shrink-0 rounded-full object-cover" />
                            ) : (
                              <PlatformMark platform={account.platform ?? 'other'} size={16} />
                            )}
                          </button>
                        </TooltipTrigger>
                        <TooltipContent side="right" sideOffset={8}>
                          <span className="text-muted-foreground">{platformLabel}</span>
                          <span className="font-medium">{renderAccountName(account)}</span>
                        </TooltipContent>
                      </Tooltip>
                    )
                  })}
                </ScrollArea>
              </section>
            )
          ) : (
          <section className="flex max-h-[45%] shrink-0 flex-col border-t border-border/70 py-2" aria-label={isZh ? '已打开的网页' : 'Open pages'}>
            <div className="mb-1 flex items-center gap-1 px-3 text-muted-foreground">
              <h2 className="flex min-w-0 flex-1 items-center gap-2 text-label font-medium">
                <PanelTop size={14} aria-hidden />
                <span>{isZh ? '已打开' : 'Open pages'}</span>
                <span className="tabular-nums">{openedAccounts.length}</span>
              </h2>
              <PlatformBrowserActions isZh={isZh} accountNames={accountNames} onOpen={openSavedWeb} />
            </div>
            <ScrollArea className="min-h-0" contentClassName="px-2">
              {openedAccounts.length === 0 ? (
                <p className="px-2 py-1.5 text-label-sm text-muted-foreground">{isZh ? '暂无打开的网页' : 'No open pages'}</p>
              ) : openedAccounts.map(({ key, account }) => {
                const active = webInstanceKey === key
                const name = accountDisplayName(account)
                return (
                  <div key={key}>
                  <div className={`mb-0.5 flex items-center gap-0.5 rounded-md ${active ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/50'}`}>
                    <Button type="button" variant="unstyled" size="none"
                      onClick={() => openAccountWeb(account)}
                      aria-current={active ? 'page' : undefined}
                      aria-label={isZh ? `切换到 ${name}` : `Switch to ${name}`}
                      title={`${platformName.get(account.platform ?? 'other') ?? account.platform} · ${name}`}
                      className="min-w-0 flex-1 justify-start gap-2 rounded-md px-2 py-2 text-ui-sm font-normal">
                      <PlatformMark platform={account.platform ?? 'other'} size={14} />
                      <span className="min-w-0 truncate">{renderAccountName(account)}</span>
                    </Button>
                    <PlatformBookmarkButton instanceKey={key} isZh={isZh} />
                    <Button type="button" variant="ghost" size="icon-xs"
                      aria-label={isZh ? `关闭 ${name} 网页` : `Close ${name} page`}
                      title={isZh ? '关闭网页' : 'Close page'}
                      onClick={() => void closeAccountWeb(key)}>
                      <X aria-hidden />
                    </Button>
                  </div>
                  {webPages.filter((page) => page.accountKey === key && page.key !== key).map((page) => (
                    <div key={page.key} className={`ml-4 mb-0.5 flex items-center gap-0.5 rounded-md border-l border-border/60 ${webInstanceKey === page.key ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/50'}`}>
                      <Button type="button" variant="unstyled" size="none"
                        aria-label={isZh ? `切换到页签 ${page.title}` : `Switch to tab ${page.title}`}
                        aria-current={webInstanceKey === page.key ? 'page' : undefined}
                        title={page.url}
                        className="min-w-0 flex-1 justify-start gap-1.5 px-2 py-1.5 text-label font-normal"
                        onClick={() => { setSelectedPlatform(account.platform ?? 'other'); setSelectedAccountId(account.id); setSelectedPageKey(page.key) }}>
                        <PanelTop size={14} aria-hidden />
                        <span className="min-w-0 truncate">{page.title || (isZh ? '新标签页' : 'New tab')}</span>
                      </Button>
                      <PlatformBookmarkButton instanceKey={page.key} isZh={isZh} />
                      <Button type="button" variant="ghost" size="icon-xs"
                        aria-label={isZh ? `关闭页签 ${page.title}` : `Close tab ${page.title}`}
                        onClick={() => void closeAccountWeb(page.key)}><X aria-hidden /></Button>
                    </div>
                  ))}
                  </div>
                )
              })}
            </ScrollArea>
          </section>
          )}
          </TooltipProvider>
        </aside>

        {/* 右栏：选中平台的内容。内嵌网页打开时，它的地址栏在窗口标题栏中间（见上方 portal），
            这里只剩网页本身。 */}
        <main className="flex min-w-0 flex-1 flex-col">
          <Activity mode={isWebViewOpen ? 'visible' : 'hidden'}>
              {platformToolbarSlot && createPortal(
                /* 工具条投进**窗口标题栏**中间那一格（`DesktopTitleBar` 的
                   `[data-title-bar-center-slot]`）：像浏览器一样长在窗框上，内容区因此不再被
                   地址栏占掉一行。宽度与居中由标题栏那一格说了算，这里只给两端附加控件。
                   下面两颗动作在标题栏里一律收到图标档（文字留在 title / aria-label），
                   否则一条 640px 的横条被占掉一半，地址栏就没法看了。 */
                <PlatformWebToolbar
                  instanceKey={webInstanceKey}
                  leading={
                    <>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label={isZh ? '关闭' : 'Close'}
                        title={isZh ? '关闭网页' : 'Close page'}
                        onClick={() => void closeAccountWeb(webInstanceKey)}
                      >
                        <X className="size-4" />
                      </Button>
                      {/* 左侧只留「平台 logo + 账号名」：平台名在同一行重复出现没有信息量，
                          降级成 title，鼠标悬停仍可确认是哪个平台。宽度收在 132px 内：长名字
                          截断，而不是把地址栏挤没。 */}
                      <span
                        className="flex min-w-0 max-w-[132px] items-center gap-1.5 text-xs text-muted-foreground"
                        title={selectedPlatformName}
                      >
                        <PlatformMark platform={selectedPlatform} size={14} className="shrink-0" />
                        <span className="truncate">
                          {selectedAccount
                            ? renderAccountName(selectedAccount)
                            : selectedPlatformName}
                        </span>
                      </span>
                    </>
                  }
                  trailing={
                    selectedAccount ? (
                      <>
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          className="text-muted-foreground"
                          disabled={accountEntryKind(selectedAccount) === 'manual'}
                          title={
                            accountEntryKind(selectedAccount) === 'manual'
                              ? isZh
                                ? '手动登记的账号没有登录态，无法信息更新'
                                : 'Manual entry has no session; refresh unavailable'
                              : isZh
                                ? '信息更新'
                                : 'Refresh info'
                          }
                          aria-label={isZh ? '信息更新' : 'Refresh info'}
                          onClick={() => void handleRefreshInfo(selectedAccount)}
                        >
                          <RefreshCw className="size-4" />
                        </Button>
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          className="text-muted-foreground"
                          title={isZh ? '退出账号' : 'Sign out'}
                          aria-label={isZh ? '退出账号' : 'Sign out'}
                          onClick={() => setPendingLogout(selectedAccount)}
                        >
                          <LogOut className="size-4" />
                        </Button>
                      </>
                    ) : null
                  }
                />,
                platformToolbarSlot,
              )}
              <div className="relative min-h-0 flex-1">
                {paneKeys.map((key) => (
                  <PlatformWebPane
                    key={key}
                    instanceKey={key}
                    url={urlForPaneKey(key)}
                    active={key === webInstanceKey}
                  />
                ))}
              </div>
          </Activity>
          <Activity mode={isWebViewOpen ? 'hidden' : 'visible'}>
            {/* 工具条是内容区自己的表头行（不参与滚动、也不吃滚动区的内边距）：
                只有「全部平台」有搜索与视图切换，具体平台视图不加。 */}
            {selectedPlatform === 'all' ? (
              <LibraryToolbar>
                  <InputGroup className="min-w-32 max-w-64 flex-1">
                    <InputGroupAddon>
                      <Search />
                    </InputGroupAddon>
                    <InputGroupInput
                      type="text"
                      aria-label={isZh ? '搜索账号或平台' : 'Search accounts or platforms'}
                      value={accountQuery}
                      onChange={(e) => setAccountQuery(e.target.value)}
                      placeholder={isZh ? '搜索账号、平台…' : 'Search accounts…'}
                    />
                    {accountQuery ? (
                      <InputGroupAddon align="inline-end">
                        <InputGroupButton
                          size="icon-xs"
                          aria-label={isZh ? '清除搜索' : 'Clear search'}
                          onClick={() => setAccountQuery('')}
                        >
                          <X />
                        </InputGroupButton>
                      </InputGroupAddon>
                    ) : null}
                  </InputGroup>
                  <div className="min-w-0 flex-1" />
                  <span className="shrink-0 truncate text-label-sm text-muted-foreground">
                    {accountQuery.trim()
                      ? (isZh ? `匹配 ${filteredAccounts.length} 个` : `${filteredAccounts.length} matched`)
                      : (isZh
                          ? `${accounts.length} 个账号 · ${accountGroups.length} 个平台`
                          : `${accounts.length} accounts · ${accountGroups.length} platforms`)}
                  </span>
                  <LibraryViewToggle
                    value={allViewMode}
                    onChange={(value) => { if (value === 'columns' || value === 'grid') setAllViewMode(value) }}
                    options={[
                      { value: 'columns', icon: Columns3, title: isZh ? '分栏视图' : 'Column view' },
                      { value: 'grid', icon: LayoutGrid, title: isZh ? '宫格视图' : 'Grid view' },
                    ]}
                  />
              </LibraryToolbar>
            ) : null}
            <ScrollArea className="flex-1" contentClassName="px-6 pb-8 pt-4">
              {loading ? (
                <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] items-start gap-4">
                  {[0, 1, 2, 3, 4].map((i) => (
                    <Skeleton key={i} className="h-24 rounded-lg" />
                  ))}
                </div>
              ) : error ? (
                <p className="text-xs text-destructive">{error}</p>
              ) : selectedPlatform !== 'all' ? (
                /* 具体平台：保持原来的宫格（每块一个账号 + 首块「添加账号」）。
                   按平台分栏只在「全部平台」下有意义，单平台视图不需要再分一次栏。 */
                <MuuriGrid minItemWidth={120}>
                  {[renderAddTile(selectedPlatform), ...visibleAccounts.map((account) => renderAccountCard(account, 'tile'))]}
                </MuuriGrid>
              ) : accountGroups.length === 0 && accountQuery.trim() ? (
                <Empty className="py-12">
                  <EmptyHeader>
                    <EmptyMedia variant="icon"><Search /></EmptyMedia>
                    <EmptyTitle>{isZh ? '没有匹配的账号' : 'No matching accounts'}</EmptyTitle>
                  </EmptyHeader>
                  <EmptyContent><Button variant="outline" size="sm" onClick={() => setAccountQuery('')}>{isZh ? '清除搜索' : 'Clear search'}</Button></EmptyContent>
                </Empty>
              ) : accountGroups.length === 0 ? (
                <Empty className="py-12">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <Plus />
                    </EmptyMedia>
                    <EmptyTitle>{isZh ? '还没有账号' : 'No accounts yet'}</EmptyTitle>
                    <EmptyDescription>
                      {isZh ? '这一栏还没有要投放的账号，先添加一个。' : 'Nothing to publish to here yet — add an account.'}
                    </EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => handleAddForPlatform(selectedPlatform === 'all' ? undefined : selectedPlatform)}
                    >
                      <Plus />
                      <span>{isZh ? '添加账号' : 'Add account'}</span>
                    </Button>
                  </EmptyContent>
                </Empty>
              ) : allViewMode === 'grid' ? (
                <div className="space-y-6">
                  {accountGroups.map((group) => (
                    <section key={group.slug} className="min-w-0">
                      <header className="mb-3 flex items-center gap-2 border-b border-border/60 pb-2">
                        <span
                          className={`flex size-6 shrink-0 items-center justify-center rounded-md ${PLATFORM_ACCENT[group.slug] ?? PLATFORM_ACCENT.other}`}
                        >
                          <PlatformMark platform={group.slug} size={14} />
                        </span>
                        <span className="min-w-0 flex-1 truncate text-ui font-medium">{group.name}</span>
                        <span className="shrink-0 text-label-sm tabular-nums text-muted-foreground">{group.accounts.length}</span>
                      </header>
                      <MuuriGrid minItemWidth={120} gap={12}>
                        {[...group.accounts.map((account) => renderAccountCard(account, 'tile')), renderAddTile(group.slug)]}
                      </MuuriGrid>
                    </section>
                  ))}
                </div>
              ) : (
                <MuuriGrid minItemWidth={220}>
                  {accountGroups.map((group) => (
                    <section key={group.slug} className="min-w-0">
                      {/* 分栏表头：平台色标 + 平台名 + 这一栏的账号数 + 右侧「添加账号」。
                          「添加」放栏头而不是栏尾/页头：分栏后每栏各有自己的添加入口，页头那颗是重复的。
                          栏与栏之间只用间距分隔，不加边框。 */}
                      <header className="mb-2 flex items-center gap-2 border-b border-border/60 px-0.5 pb-1.5">
                        <span
                          className={`flex size-6 shrink-0 items-center justify-center rounded-md ${PLATFORM_ACCENT[group.slug] ?? PLATFORM_ACCENT.other}`}
                        >
                          <PlatformMark platform={group.slug} size={14} />
                        </span>
                        <span className="min-w-0 flex-1 truncate text-ui font-medium">{group.name}</span>
                        <span className="shrink-0 text-label-sm tabular-nums text-muted-foreground">{group.accounts.length}</span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          className="shrink-0 text-muted-foreground"
                          onClick={() => handleAddForPlatform(group.slug)}
                          disabled={Boolean(addBlockedReason(group.slug))}
                          title={addBlockedReason(group.slug) || (isZh ? '添加账号' : 'Add account')}
                          aria-label={isZh ? '添加账号' : 'Add account'}
                        >
                          <Plus />
                        </Button>
                      </header>
                      <div className="flex flex-col gap-2">
                        {group.accounts.map((account) => renderAccountCard(account, 'row'))}
                      </div>
                    </section>
                  ))}
                </MuuriGrid>
              )}
            </ScrollArea>
          </Activity>
        </main>
      </div>

      <Dialog open={checkingLogins}>
        <DialogContent
          className="sm:max-w-sm"
          showCloseButton={false}
          onInteractOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => event.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle className="text-center">{isZh ? '正在检测登录状态…' : 'Checking sign-in status…'}</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col items-center gap-3 py-4 text-center">
            <span className="flex size-14 items-center justify-center rounded-full bg-primary/10">
              <Loader2 className="size-8 animate-spin text-primary" aria-hidden />
            </span>
            <p className="text-label text-muted-foreground">
              {isZh ? '正在逐个读取各平台账号的本机登录态（不打开窗口）' : "Reading each account's local session (no window opened)"}
            </p>
            <span className="flex items-center gap-1.5" aria-hidden>
              {[0, 1, 2].map((i) => (
                <span key={i} className="size-1.5 animate-pulse rounded-full bg-primary/70" style={{ animationDelay: `${i * 150}ms` }} />
              ))}
            </span>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={loginDialogOpen} onOpenChange={setLoginDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{isZh ? '登录状态检测结果' : 'Sign-in status'}</DialogTitle>
          </DialogHeader>
          <ScrollArea className="max-h-[60vh]" contentClassName="space-y-2 pr-1">
            {accounts.length === 0 ? (
              <p className="text-sm text-muted-foreground">{isZh ? '还没有账号。' : 'No accounts yet.'}</p>
            ) : (
              accounts.map((account) => {
                const status = loginStatuses[account.id]
                const meta = loginStatusMeta(status)
                return (
                  <div key={account.id} className="flex items-center gap-2 rounded-md border border-border/60 px-3 py-2">
                    <span className={`flex size-7 shrink-0 items-center justify-center rounded-md ${PLATFORM_ACCENT[account.platform ?? 'other'] ?? PLATFORM_ACCENT.other}`}>
                      <PlatformMark platform={account.platform ?? 'other'} size={14} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-ui-sm">{renderAccountName(account)}</div>
                      <div className="truncate text-label text-muted-foreground">{platformName.get(account.platform ?? 'other') ?? account.platform}</div>
                    </div>
                    <span
                      className={`flex shrink-0 items-center gap-1.5 text-label ${status?.status === 'logged_in' ? 'text-emerald-600 dark:text-emerald-400' : status?.status === 'logged_out' ? 'text-rose-600 dark:text-rose-400' : 'text-muted-foreground'}`}
                      title={accountsMasked ? undefined : status?.message || undefined}
                    >
                      <span className={`size-2 rounded-full ${meta?.dot ?? 'bg-muted-foreground/40'}`} />
                      {meta?.label ?? (isZh ? '未检测' : 'Not checked')}
                    </span>
                  </div>
                )
              })
            )}
          </ScrollArea>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={() => setLoginDialogOpen(false)}>
              {isZh ? '关闭' : 'Close'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 编辑平台账号（登录 / OAuth）：复用登录成功后的确认弹窗，不再单独画一套大表单。
          平台识别到的头像 / 昵称 / 账号 ID 只读展示，只改 Emulsion 自己的自定义名称、分组与备注。 */}
      <Dialog open={editAccount !== null} onOpenChange={(open) => (open ? undefined : setEditAccount(null))}>
        {editAccount ? (
          <PlatformAccountDialogContent
            platform={editAccount.platform ?? 'other'}
            platformName={platformName.get(editAccount.platform ?? 'other') ?? editAccount.platform ?? ''}
            mode="edit"
            formKey={editAccount.id ?? ''}
            avatarUrl={editAccount.avatarUrl ?? ''}
            name={editAccount.displayName ?? ''}
            handle={editAccount.handle ?? ''}
            initialValues={{
              customName: editAccount.customName ?? '',
              group: editAccount.group ?? '',
              note: editAccount.note ?? '',
            }}
            onCancel={() => setEditAccount(null)}
            onSubmit={async (values) => {
              const saved = await SaveOpsAccount(
                OpsPlatformAccount.createFrom({
                  id: editAccount.id,
                  platform: editAccount.platform,
                  displayName: editAccount.displayName,
                  customName: values.customName,
                  handle: editAccount.handle,
                  profileUrl: editAccount.profileUrl,
                  avatarUrl: editAccount.avatarUrl,
                  bindMethod: editAccount.bindMethod,
                  group: values.group,
                  note: values.note,
                }),
              )
              if (!saved) throw new Error(isZh ? '保存失败' : 'Save failed')
              toast.success(isZh ? '已更新账号' : 'Account updated')
              setEditAccount(null)
              await load()
            }}
          />
        ) : null}
      </Dialog>

      <Dialog open={draft !== null} onOpenChange={(open) => (open ? undefined : setDraft(null))}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{draft?.id ? (isZh ? '编辑账号' : 'Edit account') : isZh ? '添加账号' : 'Add account'}</DialogTitle>
          </DialogHeader>

          {draft && (
            <div className="space-y-3">
              <Field label={isZh ? '平台' : 'Platform'}>
                {/* 平台选择复用桌面端统一的 SelectDropdown（Popover + 勾选列表），
                    不用 Radix Select：这两套下拉在仓库里并存，但桌面端密集面板一律走
                    SelectDropdown，它的触发器高度与 inputClass 对齐。 */}
                <SelectDropdown
                  value={draft.platform}
                  options={platforms.map((platform) => ({
                    value: platform.slug ?? '',
                    label: platform.name ?? '',
                    // 每个选项前带平台标记：十来个平台只看名字容易读串（微博 / 知乎 / 视频号）。
                    icon: <PlatformMark platform={platform.slug ?? 'other'} size={14} />,
                  }))}
                  onChange={(value) => {
                    const nextPlatform = typeof value === 'string' ? value : (value[0] ?? '')
                    const descriptor = platforms.find((platform) => platform.slug === nextPlatform) ?? null
                    // 换平台时把绑定方式收敛到该平台支持的范围：X → OAuth；支持登录接入 → 登录接入；
                    // 其余 → 手动登记。避免留下保存不了的组合。
                    setDraft({
                      ...draft,
                      platform: nextPlatform,
                      bindMethod: canAuthorize(descriptor)
                        ? 'oauth'
                        : platformSupportsLogin(nextPlatform)
                          ? 'login'
                          : 'manual',
                    })
                  }}
                  placeholder={isZh ? '选择平台' : 'Pick a platform'}
                  ariaLabel={isZh ? '平台' : 'Platform'}
                  disabled={Boolean(draft.id)}
                />
              </Field>

              {draft.id ? (
                // 编辑已有账号：接入方式固定，不再展示可切换的 tab；昵称/ID 由平台决定（只读）。
                <div className="rounded-lg border border-border p-3 text-caption leading-relaxed text-muted-foreground">
                  {isZh ? '接入方式：' : 'Entry method: '}
                  <span className="font-medium text-foreground">
                    {accountEntryKind(draft) === 'login'
                      ? isZh
                        ? '登录接入'
                        : 'Sign-in'
                      : accountEntryKind(draft) === 'oauth'
                        ? 'OAuth'
                        : isZh
                          ? '手动登记'
                          : 'Manual'}
                  </span>
                  {' — '}
                  {accountEntryKind(draft) === 'manual'
                    ? isZh
                      ? '手动登记仅保存资料，不使用信息更新 / 自动发布等能力。'
                      : 'Manual entries are records only; auto refresh / publish are unavailable.'
                    : isZh
                      ? '账号名称与 ID 由平台决定，此处只读；可修改下方自定义名称、分组、备注等。'
                      : 'Name and ID come from the platform and are read-only; edit the custom name / group / notes below.'}
                </div>
              ) : isWechatDraft ? (
                <div className="rounded-lg border border-border p-3 text-caption leading-relaxed text-muted-foreground">
                  {isZh
                    ? '公众号通过应用内登录窗口扫码登录，昵称 / 账号ID / 头像自动获取，无需手动填写。点「保存」即打开登录窗口，登录并确认账号信息后才会添加账号。'
                    : 'WeChat: sign in via the in-app login window; nickname / account ID / avatar are captured automatically. Saving opens the window; the account is added only after sign-in.'}
                </div>
              ) : oauthAvailable ? (
                <Field label={isZh ? '录入方式' : 'Entry method'}>
                  <SegmentedTabs
                    value={draft.bindMethod === 'oauth' ? 'oauth' : 'manual'}
                    options={[
                      { value: 'oauth', label: isZh ? 'OAuth 授权' : 'OAuth' },
                      { value: 'manual', label: isZh ? '手动登记' : 'Manual' },
                    ]}
                    onChange={(value) => setDraft({ ...draft, bindMethod: value })}
                    size="sm"
                    semantic="radio"
                    ariaLabel={isZh ? '录入方式' : 'Entry method'}
                  />
                  {activePlatform?.authHint && (
                    <p className="mt-1.5 text-caption leading-relaxed text-muted-foreground">{activePlatform.authHint}</p>
                  )}
                </Field>
              ) : platformSupportsLogin(draft.platform) ? (
                <Field label={isZh ? '录入方式' : 'Entry method'}>
                  <SegmentedTabs
                    value={draft.bindMethod === 'login' ? 'login' : 'manual'}
                    options={[
                      { value: 'login', label: isZh ? '登录接入' : 'Sign in' },
                      { value: 'manual', label: isZh ? '手动登记' : 'Manual' },
                    ]}
                    onChange={(value) => setDraft({ ...draft, bindMethod: value })}
                    size="sm"
                    semantic="radio"
                    ariaLabel={isZh ? '录入方式' : 'Entry method'}
                  />
                  <p className="mt-1.5 text-caption leading-relaxed text-muted-foreground">
                    {draft.bindMethod === 'login'
                      ? isZh
                        ? '通过应用内登录窗口登录，昵称 / ID / 头像自动获取，可使用信息更新与自动发布。'
                        : 'Sign in via the in-app window; name / ID / avatar are auto-filled and refresh & publish are available.'
                      : isZh
                        ? '手动登记仅保存资料，不建立登录态，无法使用信息更新 / 自动发布；需要这些能力请选「登录接入」。'
                        : 'Manual entries save info only (no session); refresh / auto-publish are unavailable. Choose "Sign in" for those.'}
                  </p>
                </Field>
              ) : (
                <Field label={isZh ? '录入方式' : 'Entry method'}>
                  <p className="text-caption leading-relaxed text-muted-foreground">
                    {isZh ? '该平台暂不支持应用内登录接入，只能手动登记（仅保存资料）。' : 'Sign-in is not available for this platform; manual entry only (info saved, no session).'}
                  </p>
                </Field>
              )}

              {draft.id && (
                <div className="space-y-1.5">
                  <Label htmlFor={customNameId} className="text-label font-medium text-muted-foreground">
                    {isZh ? '自定义名称（可选）' : 'Custom name (optional)'}
                  </Label>
                  <Input id={customNameId} value={draft.customName}
                    onChange={(event) => setDraft({ ...draft, customName: event.target.value })}
                    className={inputClass} style={inputStyle}
                    placeholder={draft.displayName || (isZh ? '使用社媒账号名称' : 'Use the social account name')}
                    aria-describedby={`${customNameId}-hint`} />
                  <p id={`${customNameId}-hint`} className="text-label-sm leading-relaxed text-muted-foreground">
                    {isZh ? '仅在 Emulsion 中显示，留空则使用社媒账号名称。' : 'Shown only in Emulsion. Leave empty to use the social account name.'}
                  </p>
                </div>
              )}

              {isOauthDraft && (
                <div className="space-y-3 rounded-lg border border-border p-3">
                  <Field label="OAuth Client ID">
                    <Input
                      value={clientId}
                      onChange={(event) => setClientId(event.target.value)}
                      className={inputClass}
                      style={inputStyle}
                      placeholder={isZh ? 'X 开发者后台 → OAuth 2.0 Client ID' : 'X developer portal → OAuth 2.0 Client ID'}
                    />
                  </Field>
                  <p className="text-caption leading-relaxed text-muted-foreground">
                    {isZh ? '回调地址填 ' : 'Callback URL: '}
                    <span className="font-mono text-foreground">{redirectUri}</span>
                    {isZh ? '，应用类型选「公开客户端 / Native App」。' : ' · app type: public / native client.'}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" size="sm" onClick={() => void handleAuthorize()} disabled={authBusy}>
                      <ShieldCheck />
                      <span>
                        {authBusy
                          ? isZh
                            ? '等待浏览器完成…'
                            : 'Waiting for browser…'
                          : isZh
                            ? '在浏览器中授权'
                            : 'Authorize in browser'}
                      </span>
                    </Button>
                    {auth?.status === 'failed' && (
                      <span className="min-w-0 break-words text-caption text-destructive">{auth.message}</span>
                    )}
                    {auth?.status === 'success' && (
                      <span className="text-caption text-muted-foreground">{isZh ? '已连接' : 'Connected'}</span>
                    )}
                  </div>
                </div>
              )}

              {!isOauthDraft && (
                <>
                <fieldset disabled={isWechatDraft} className="space-y-3">

              <Field label={isZh ? '社媒账号名称' : 'Social account name'}>
                <Input
                  value={draft.displayName}
                  onChange={(event) => setDraft({ ...draft, displayName: event.target.value })}
                  className={inputClass}
                  style={inputStyle}
                  disabled={identityLocked}
                  placeholder={isZh ? '社媒平台上的账号名称' : 'Account name on the social platform'}
                />
                {identityLocked && (
                  <p className="mt-1.5 text-caption leading-relaxed text-muted-foreground">
                    {isZh ? '由平台登录自动获取，不可修改。' : 'Captured from the platform sign-in; read-only.'}
                  </p>
                )}
              </Field>

              <div className="grid grid-cols-2 gap-3">
                <Field label={isZh ? '账号 ID（可选）' : 'Handle (optional)'}>
                  <Input
                    value={draft.handle}
                    onChange={(event) => setDraft({ ...draft, handle: event.target.value })}
                    className={inputClass}
                    style={inputStyle}
                    disabled={identityLocked}
                    placeholder={activePlatform?.idHint || (isZh ? '账号 ID' : 'Handle')}
                  />
                </Field>
                <Field label={isZh ? '主页链接（可选）' : 'Profile URL (optional)'}>
                  <div className="flex items-center gap-2">
                    <Input
                      value={draft.profileUrl}
                      onChange={(event) => {
                        setProbe({ kind: 'idle', text: '' })
                        setDraft({ ...draft, profileUrl: event.target.value })
                      }}
                      className={inputClass}
                      style={inputStyle}
                      placeholder={activePlatform?.urlHint || 'https://'}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="shrink-0"
                      disabled={!draft.profileUrl.trim() || probe.kind === 'busy'}
                      onClick={() => void handleProbe()}
                    >
                      {isZh ? '校验' : 'Check'}
                    </Button>
                  </div>
                  {probe.kind !== 'idle' && (
                    <p
                      className={`mt-1.5 break-words text-caption leading-relaxed ${
                        probe.kind === 'fail' ? 'text-destructive' : 'text-muted-foreground'
                      }`}
                    >
                      {probe.text}
                    </p>
                  )}
                </Field>
              </div>

              <Field label={isZh ? '头像链接（可选）' : 'Avatar URL (optional)'}>
                <div className="flex items-center gap-2">
                  <Input
                    value={draft.avatarUrl}
                    onChange={(event) => setDraft({ ...draft, avatarUrl: event.target.value })}
                    className={inputClass}
                    style={inputStyle}
                    placeholder="https://"
                  />
                  {draft.avatarUrl.trim() ? (
                    <img src={draft.avatarUrl} alt="" referrerPolicy="no-referrer" className="size-8 shrink-0 rounded-full object-cover" />
                  ) : null}
                </div>
              </Field>

                </fieldset>
              <div className="grid grid-cols-2 gap-3">
                <Field label={isZh ? '分组（可选）' : 'Group (optional)'}>
                  <Input
                    value={draft.group}
                    onChange={(event) => setDraft({ ...draft, group: event.target.value })}
                    className={inputClass}
                    style={inputStyle}
                    placeholder={isZh ? '如：品牌号 / 矩阵号' : 'e.g. Brand / Matrix'}
                  />
                </Field>
                <Field label={isZh ? '备注（可选）' : 'Note (optional)'}>
                  <Input
                    value={draft.note}
                    onChange={(event) => setDraft({ ...draft, note: event.target.value })}
                    className={inputClass}
                    style={inputStyle}
                    placeholder={isZh ? '定位、内容方向、负责人' : 'Positioning, content angle, owner'}
                  />
                </Field>
              </div>
                </>
              )}
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={() => setDraft(null)} disabled={saving}>
              {isZh ? '取消' : 'Cancel'}
            </Button>
            {(!isOauthDraft || Boolean(draft?.id)) && (
              <Button type="button" size="sm" onClick={() => void handleSave()} disabled={!canSave || saving}>
                {isZh ? '保存' : 'Save'}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <SimpleDeleteDialog
        isOpen={pendingDelete !== null}
        title={isZh ? '删除账号' : 'Delete account'}
        message={
          isZh
            ? `将从清单中移除「${accountDisplayName(pendingDelete)}」，不影响该平台上已发布的内容。`
            : `Removes "${accountDisplayName(pendingDelete)}" from the list. Published content stays untouched.`
        }
        confirmLabel={isZh ? '删除' : 'Delete'}
        cancelLabel={isZh ? '取消' : 'Cancel'}
        onConfirm={() => void handleDelete()}
        onCancel={() => setPendingDelete(null)}
        t={(key) => translate(key, language)}
      />

      <SimpleDeleteDialog
        isOpen={pendingLogout !== null}
        title={isZh ? '退出账号' : 'Sign out'}
        message={
          isZh
            ? `将退出「${accountDisplayName(pendingLogout)}」，清空本机登录态并把该账号从列表中移除。之后要用请重新添加账号并登录。`
            : `Sign out of "${accountDisplayName(pendingLogout)}", clear its local session and remove it from the list. Add it again to sign in later.`
        }
        confirmLabel={isZh ? '退出' : 'Sign out'}
        cancelLabel={isZh ? '取消' : 'Cancel'}
        onConfirm={() => {
          const target = pendingLogout
          setPendingLogout(null)
          if (target) void handleLogoutAccount(target)
        }}
        onCancel={() => setPendingLogout(null)}
        t={(key) => translate(key, language)}
      />
      </Activity>
      <Activity mode={activeTab === 'publish' ? 'visible' : 'hidden'}>
        <PublishAssistantPanel />
      </Activity>
    </div>
  )
}
