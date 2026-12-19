import { ScrollArea } from '@/components/ui/scroll-area'
import { useState, useRef, useEffect, useCallback } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import {
  Settings, LogOut, ChevronUp, ChevronDown, MessageSquare, Plus, SquareArrowOutUpRight, EyeOff,
} from 'lucide-react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/ContextMenu'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useAuth } from '@/contexts/AuthContext'
import { useOfficialAuth } from '@/contexts/OfficialAuthContext'
import {
  usePreferences,
  useDesktopMenu,
  FIXED_DESKTOP_MENUS,
  type DesktopMenuKey,
} from '@/store/preferences'
import { useCloudService } from '@/store/cloud-service'
import { t } from '@/lib/i18n'
import { sidebarPopoverZClass, topLayerZClass } from '@/lib/ui/overlay-layers'
import { DESKTOP_NAV_GROUPS as navGroups, type NavGroup, type NavItem } from '@/lib/ui/desktop-menu'
import { MoCloudQuotaWidget } from './MoCloudQuotaWidget'
import {
  UserAvatar,
  UserPreferencesPanel,
  useUserMenuLabel,
  useUserMenuPopover,
} from './UserPreferencesMenu'
import { OpenMenuWindow } from '@/../bindings/mo-gallery-desktop/app'
import { Button } from '@/components/ui/button'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { useAiConversationBridge } from '@/hooks/useAiConversationBridge'
import { useAiConversationSidebar } from '@/store/ai-conversation-sidebar'
import { GetEditorAiConversationPage } from '@/lib/api/editor-ai-bridge'
import { CONVERSATION_PAGE_SIZE, SCOPE_ID } from '@/lib/ai-assistant/chat/constants'
import { SidebarConversations } from './SidebarConversations'
import './Sidebar.css'

/**
 * MO云 模式下隐藏的自部署专属入口（产品决策）：友链管理/存储整理虽有云分派或
 * 本机能力，但按站点导航定位保持隐藏。
 *
 * 该过滤对所有登录态生效——只挂在「未登录白名单」上会让已登录自部署
 * 会话的用户在 MO 模式仍看到全部菜单。
 */
const MO_CLOUD_HIDDEN_PATHS: ReadonlySet<string> = new Set(['/friends', '/storage'])

/** MO云 模式下即使没有自部署站点会话也必须可见的入口（概览只依赖官方账号）。 */
const MO_CLOUD_ALWAYS_VISIBLE_PATHS: ReadonlySet<string> = new Set(['/home'])

// 主窗口内的页面集合（含设置页之外的所有侧栏目的地）。AdminLayout 据此决定哪些页面
// 用 <Activity> 缓存；`/settings` 不在其中：它是齿轮按钮的目的地，与旧「独立设置窗口」
// 一致地每次重新挂载，不参与菜单缓存。
export const SIDEBAR_PAGE_PATHS: ReadonlySet<string> = new Set(
  navGroups.flatMap((group) => group.items.map(({ path }) => path)),
)

/**
 * 菜单页的子路由归到它所属的菜单项（如 /library/folder/xxx → /library），用于判断
 * 「这个菜单是不是已经被独立窗口接走」；不是菜单页（如 /settings）返回 null。
 */
export function sidebarMenuKey(pathname: string): string | null {
  if (SIDEBAR_PAGE_PATHS.has(pathname)) return pathname
  let match: string | null = null
  for (const path of SIDEBAR_PAGE_PATHS) {
    if (pathname.startsWith(`${path}/`) && (!match || path.length > match.length)) match = path
  }
  return match
}

/**
 * 菜单项对应的 i18n key：独立窗口的提示要按**当前语言**显示菜单名（窗口标题是打开时
 * 定下的，语言切过之后会旧）。
 */
export function sidebarMenuLabelKey(pathname: string): string | null {
  const menuKey = sidebarMenuKey(pathname)
  if (!menuKey) return null
  for (const group of navGroups) {
    for (const item of group.items) {
      if (item.path === menuKey) return item.key
    }
  }
  return null
}

/**
 * 侧栏可见性上下文：站点会话、云服务、官方账号，以及「设置 · 菜单栏」关掉的入口。
 */
export interface NavVisibility {
  isAuthenticated: boolean
  moCloud: boolean
  /** 官方账号是否在线。只在**未连站点会话**时影响可见性（MO云 的概览）。 */
  hasOfficialUser: boolean
  hiddenMenus: readonly DesktopMenuKey[]
}

/**
 * 单个导航项当前是否显示。判定按顺序叠加三层：
 *
 *  1. 未登录白名单——本地资源库 / 设计台 / AI 助手 / 文章创作（草稿是本地的）不依赖
 *     站点会话，未连站点时照常可见；MO云 的概览只依赖官方账号。灵感页（含其中的
 *     智能体广场页签）同样不依赖站点会话——作品流只是空态预留，广场读写的是本机 AiConfig。
 *  2. 「设置 · 菜单栏」里被关掉的入口——与 MO云 的隐藏项同层。固定入口（资源库 /
 *     AI 助手 / 灵感，见 FIXED_DESKTOP_MENUS）不在 hidden 里，所以这一层对它们不起作用。
 *  3. MO云 的站点专属隐藏项（友链管理 / 存储整理）。
 */
function isNavItemVisible(item: NavItem, visibility: NavVisibility): boolean {
  const { isAuthenticated, moCloud, hasOfficialUser, hiddenMenus } = visibility

  // 「运营」一步都离不开官方账号：采集与决策要拿官方会话换官网转发，
  // 简报要本地模型。没有官方登录时进去只会满页报错，因此先挡掉入口——
  // 这条判断在站点会话之外，自部署与 MO云 一致。
  if (item.path === '/ops' && !hasOfficialUser) return false

  if (!isAuthenticated) {
    const allowedByGuestList = item.path === '/library'
      || item.path === '/design'
      || item.path === '/ai-assistant'
      || item.path === '/inspiration'
      // MO云 的概览只依赖官方账号，没有自部署站点会话时也要给出入口。
      || (moCloud && hasOfficialUser && MO_CLOUD_ALWAYS_VISIBLE_PATHS.has(item.path))
      || item.path === '/photo-journal'
      // 运营账号是最该在「没有官方登录」时出现的入口：进去就是登录与额度。
      || item.path === '/accounts'
    if (!allowedByGuestList) return false
  }

  if (hiddenMenus.includes(item.menu)) return false
  if (moCloud && MO_CLOUD_HIDDEN_PATHS.has(item.path)) return false
  return true
}

/** 侧栏实际渲染出来的分组（保持同一顺序，空分组丢弃）。 */
function visibleNavGroupsFor(visibility: NavVisibility): NavGroup[] {
  return navGroups
    .map((group) => ({ ...group, items: group.items.filter((item) => isNavItemVisible(item, visibility)) }))
    .filter((group) => group.items.length > 0)
}

/** 当前身份 / 云服务 / 菜单显隐共同决定的「侧栏实际可见分组」。 */
export function useVisibleMenuGroups(): NavGroup[] {
  const { isAuthenticated } = useAuth()
  const { user: officialUser } = useOfficialAuth()
  const cloudService = useCloudService((state) => state.service)
  const hiddenMenus = useDesktopMenu((state) => state.hidden)

  return visibleNavGroupsFor({
    isAuthenticated,
    moCloud: cloudService === 'mo',
    hasOfficialUser: !!officialUser,
    hiddenMenus,
  })
}

/**
 * 「设置 · 菜单栏」里指定的默认落点；没设置、或那个入口当前不可见时返回 `null`。
 *
 * 只回答「用户显式选过的那个菜单在哪」，不负责兜底——调用方按自己的语义决定
 * 没选 / 选中的入口消失后落到哪里（见 `App.tsx` 的 `LandingRoute`）。
 */
export function usePreferredLandingPath(): string | null {
  const defaultMenu = useDesktopMenu((state) => state.defaultMenu)
  const groups = useVisibleMenuGroups()
  if (!defaultMenu) return null
  const item = groups.flatMap((group) => group.items).find((entry) => entry.menu === defaultMenu)
  return item?.path ?? null
}

/**
 * 默认落点：侧栏从上到下**第一个还看得见的入口**。
 *
 * 向导结束、未知路径、设置页兜底都读它（登录完成已固定进连接站点页，不再由菜单顺序决定）。
 * 可隐藏的入口都能在「设置 · 菜单栏」里关掉，所以这些地方不该再把人送回一个侧栏里
 * 根本没有的页面；固定入口（FIXED_DESKTOP_MENUS）永远看得见，正常情况下这里总拿得到值，
 * 真拿不到时回 `fallback`。
 *
 * 未连站点会话时直接回 `fallback`：那时的落点由调用方按自己的语义决定（本地资源库 /
 * 连接页是两回事，不该由菜单顺序来猜）。
 */
export function useFirstVisibleMenuPath(fallback = '/home'): string {
  const { isAuthenticated } = useAuth()
  const first = useVisibleMenuGroups()[0]?.items[0]

  if (!isAuthenticated) return fallback
  return first?.path ?? fallback
}

export function Sidebar() {
  const { isAuthenticated } = useAuth()
  const { user: officialUser, logout: officialLogout } = useOfficialAuth()
  const { language, sidebarCollapsed } = usePreferences()
  const cloudService = useCloudService((state) => state.service)
  // 「设置 · 菜单栏」里被关掉的入口（持久化偏好）。
  const hiddenMenus = useDesktopMenu((state) => state.hidden)
  const setMenuHidden = useDesktopMenu((state) => state.setMenuHidden)
  const location = useLocation()
  const navigate = useNavigate()
  const bridge = useAiConversationBridge()

  const [quotaOpen, setQuotaOpen] = useState(false)
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false)
  // 「应用」分组的展开 / 收起：默认展开，收起后把空间让给对话列表。
  const [appsOpen, setAppsOpen] = useState(true)
  // 折叠态下点击「对话」图标弹出的会话浮层。
  const [convoPopoverOpen, setConvoPopoverOpen] = useState(false)
  const lastMenuLocationsRef = useRef(new Map<string, string>())
  // 头像浮窗的开合规则与按钮文案都读共用实现：独立窗口标题栏用的也是同一个头像按钮，
  // 两处不该各写一份后走形。
  const userMenu = useUserMenuPopover()
  const userMenuLabel = useUserMenuLabel()

  // 点菜单项时回到「这个菜单上次停在哪」：不限于菜单根路径，编辑器这类子路由
  // （/design/zine/editor/:id）也要记住，否则从编辑器切去别的菜单再点回来，
  // 会退回列表页、把正在编辑的项目关掉。
  const currentMenuKey = sidebarMenuKey(location.pathname)
  if (currentMenuKey) {
    lastMenuLocationsRef.current.set(
      currentMenuKey,
      location.pathname + location.search + location.hash,
    )
  }

  const getMenuDestination = (path: string) => lastMenuLocationsRef.current.get(path) ?? path

  // 齿轮按钮跳主窗口内的设置页；当前就在设置页时给它一个选中态。
  const settingsActive = location.pathname === '/settings'
  const openSettings = () => navigate('/settings')

  // 左下角退出的是官方账号登录；站点连接由标题栏 logo 管理。
  const handleLogoutConfirm = () => {
    setShowLogoutConfirm(false)
    void officialLogout()
    navigate('/login', { replace: true })
  }

  // 两个浮窗都从侧栏底部向上展开，同时打开会叠在一起：任一打开时关掉另一个。
  // <webview> 让网页回到 DOM 里，DOM 浮层（含这个浮窗）天然浮在网页之上，因此这里用回
  // 普通 DOM 浮窗即可，不再需要把浮层做成独立原生窗口。
  const toggleUserMenu = useCallback(() => {
    userMenu.toggle()
    setQuotaOpen(false)
  }, [userMenu.toggle])

  const handleQuotaOpenChange = useCallback((next: boolean) => {
    setQuotaOpen(next)
    if (next) {
      userMenu.close()
    }
  }, [userMenu.close])

  useEffect(() => {
    if (sidebarCollapsed) {
      userMenu.close()
      setQuotaOpen(false)
    } else {
      setConvoPopoverOpen(false)
    }
  }, [sidebarCollapsed, userMenu.close])

  // AI 对话页还没挂载过（例如启动落点是别的菜单）时，侧栏自己拉一次首页会话，
  // 让「对话」区块不显示空列表；页面挂载后会用自己的状态接管这份快照。
  const sidebarReady = useAiConversationSidebar((state) => state.ready)
  useEffect(() => {
    if (sidebarReady) return
    let cancelled = false
    void GetEditorAiConversationPage(SCOPE_ID, 0, CONVERSATION_PAGE_SIZE)
      .then((page) => {
        if (cancelled) return
        const current = useAiConversationSidebar.getState()
        if (current.ready) return
        current.hydrateConversations(page.items ?? [], Boolean(page.hasMore))
      })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [sidebarReady])

  // 可见性规则收在文件上方的 `isNavItemVisible` / `visibleNavGroupsFor`：侧栏渲染与默认
  // 落点（`useFirstVisibleMenuPath`）读的是同一份判定，别再在组件里各写一套。
  const moCloud = cloudService === 'mo'
  const visibleNavGroups = visibleNavGroupsFor({
    isAuthenticated,
    moCloud,
    hasOfficialUser: !!officialUser,
    hiddenMenus,
  })

  // AI 对话是主页面：不再作为一条独立菜单出现（通过「新建对话」/ 会话列表 / 标题栏进入），
  // 其余入口按原分组拆成「工作台」（第一组：概览、资源库）与「应用」（其余分组拍平）。
  const workspaceGroup = visibleNavGroups.find((group) => group.items.some((item) => item.menu === 'library' || item.menu === 'home'))
  const workspaceItems = (workspaceGroup?.items ?? []).filter((item) => item.menu !== 'ai-assistant')
  const appItems = visibleNavGroups
    .filter((group) => group !== workspaceGroup)
    .flatMap((group) => group.items)
    .filter((item) => item.menu !== 'ai-assistant')

  const newChatLabel = t('admin.sidebar_new_conversation', language)

  return (
    <aside
      className="desktop-sidebar flex h-full shrink-0 flex-col select-none"
      data-library-resize-source=""
      onDragStartCapture={(event) => event.preventDefault()}
      style={{
        width: sidebarCollapsed ? 'var(--sidebar-collapsed-width)' : 'var(--sidebar-width)',
        backgroundColor: 'var(--sidebar)',
        transition: 'width 220ms linear',
      }}
    >


      <TooltipProvider delayDuration={200}>
      {/* 新建对话：侧栏最上方的主操作 */}
      {sidebarCollapsed ? (
        <div className="desktop-sidebar-rail-new">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="icon"
                onClick={bridge.newConversation}
                className="desktop-sidebar-rail-new-btn"
                aria-label={newChatLabel}
              >
                <Plus size={16} />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right" sideOffset={8}>{newChatLabel}</TooltipContent>
          </Tooltip>
        </div>
      ) : (
        <div className="desktop-sidebar-new-wrap">
          <Button
            type="button"
            onClick={bridge.newConversation}
            className="desktop-sidebar-new-btn"
          >
            <Plus size={15} />
            <span>{newChatLabel}</span>
          </Button>
        </div>
      )}

      {/* 导航：工作台 + 可折叠的应用分组。样式弱化，不抢对话列表的注意力。 */}
      {(() => {
        const renderNavItem = ({ path, icon: Icon, key, menu }: NavItem) => {
          // 固定入口（资源库 / AI 助手 / 灵感）不给「隐藏菜单」——与设置页里
          // 置灰的开关保持同一份判定（FIXED_DESKTOP_MENUS）。
          const isFixed = FIXED_DESKTOP_MENUS.includes(menu)
          const label = t(key, language)
          // 导航项本体。收起态只显示图标，靠外层 Tooltip 补一个气泡；展开态文字就在
          // 旁边，不需要再弹提示。`aria-label` 在收起时补上，读屏与原生提示语义一致。
          const navLink = (
            <NavLink
              to={getMenuDestination(path)}
              draggable={false}
              aria-label={sidebarCollapsed ? label : undefined}
              className={({ isActive }) =>
                `desktop-sidebar-nav-item${isActive ? ' is-active' : ''}${sidebarCollapsed ? ' is-collapsed' : ''}`
              }
            >
              <Icon size={16} aria-hidden="true" />
              {!sidebarCollapsed && <span className="desktop-sidebar-nav-text">{label}</span>}
            </NavLink>
          )
          return (
            <ContextMenu key={path}>
              {/* 触发器不能 asChild 挂到 NavLink 上：Radix 的 Trigger 总会塞一个
                  style={{ WebkitTouchCallout: 'none' }}，而 Slot 合并 style 的规则是
                  { ...槽位值, ...子元素值 } —— NavLink 的 style 是个函数，被展开后
                  整份函数就没了，选中项的底色和两项的文字色（--accent /
                  --muted-foreground）会一起丢掉。所以让 Trigger 自己渲染一个
                  display:contents 的壳：不生成盒子，布局与改之前完全一致，
                  NavLink 的 className 函数原样保留。 */}
              <ContextMenuTrigger style={{ display: 'contents' }}>
                {sidebarCollapsed ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <div>{navLink}</div>
                    </TooltipTrigger>
                    <TooltipContent side="right" sideOffset={8}>{label}</TooltipContent>
                  </Tooltip>
                ) : navLink}
              </ContextMenuTrigger>
              {/* 右键菜单：左侧导航不再挂 hover 图标，「在新窗口打开」与「隐藏菜单」
                  都收进右键菜单。在新窗口打开由 Go 侧 app_menu_window.go 处理（同一路由
                  再点只聚焦已有的那个窗口）；隐藏写的是 useDesktopMenu 的持久化 hidden
                  列表，与「设置 · 菜单栏」是同一份偏好，去那里可以重新显示。
                  固定入口在设置页是置灰项，这里同样不给点。 */}
              <ContextMenuContent>
                <ContextMenuItem
                  onSelect={() => {
                    void OpenMenuWindow(getMenuDestination(path), t(key, language)).catch(() => undefined)
                  }}
                >
                  <SquareArrowOutUpRight size={14} />
                  {t('common.open_in_new_window', language)}
                </ContextMenuItem>
                <ContextMenuItem
                  disabled={isFixed}
                  onSelect={() => {
                    if (!isFixed) setMenuHidden(menu, true)
                  }}
                >
                  <EyeOff size={14} />
                  {t('common.hide_menu', language)}
                  {isFixed && (
                    <span className="ml-auto shrink-0 text-[10px] opacity-70">
                      {t('common.hide_menu_fixed', language)}
                    </span>
                  )}
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          )
        }

        if (sidebarCollapsed) {
          return (
            <ScrollArea className="flex-1 overflow-x-hidden" contentClassName="px-2 py-1">
              {workspaceItems.map(renderNavItem)}
              {appItems.length > 0 && (
                <div className="desktop-sidebar-rail-divider" />
              )}
              {appItems.map(renderNavItem)}
            </ScrollArea>
          )
        }

        return (
          <ScrollArea className="desktop-sidebar-nav overflow-x-hidden" contentClassName="px-2 pb-2" as="nav">
            {workspaceGroup && workspaceItems.length > 0 && (
              <div className="desktop-sidebar-group">
                <div className="desktop-sidebar-section-label">{t(workspaceGroup.titleKey, language)}</div>
                {workspaceItems.map(renderNavItem)}
              </div>
            )}
            {appItems.length > 0 && (
              <div className="desktop-sidebar-group">
                <button
                  type="button"
                  className="desktop-sidebar-apps-toggle"
                  aria-expanded={appsOpen}
                  onClick={() => setAppsOpen((open) => !open)}
                >
                  <span>{t('admin.sidebar_apps', language)}</span>
                  <ChevronDown size={13} aria-hidden="true" />
                </button>
                {appsOpen && appItems.map(renderNavItem)}
              </div>
            )}
          </ScrollArea>
        )
      })()}

      {/* 折叠态：对话图标 + 浮层（复用同一份会话列表） */}
      {sidebarCollapsed && (
        <div className="flex shrink-0 justify-center pb-1">
          <Popover open={convoPopoverOpen} onOpenChange={setConvoPopoverOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                className="desktop-sidebar-rail-btn"
                aria-label={t('admin.ai_conversations', language)}
                title={t('admin.ai_conversations', language)}
              >
                <MessageSquare size={17} />
              </button>
            </PopoverTrigger>
            <PopoverContent
              side="right"
              align="end"
              sideOffset={10}
              className="w-[300px] gap-0 overflow-hidden rounded-[14px] p-0"
            >
              <SidebarConversations
                className="h-[440px] max-h-[70vh]"
                onNavigate={() => setConvoPopoverOpen(false)}
              />
            </PopoverContent>
          </Popover>
        </div>
      )}

      {/* 对话列表：侧栏下半部分的主力区域 */}
      {!sidebarCollapsed && (
        <div className="desktop-sidebar-convos">
          <SidebarConversations />
        </div>
      )}

      {/* 官方账号与云服务/外观/语言浮窗（站点连接由标题栏 logo 管理）：内容与独立窗口
          标题栏上的头像按钮共用同一份实现，见 UserPreferencesMenu.tsx。 */}
      <div
        ref={userMenu.rootRef}
        className={`relative py-3 ${sidebarCollapsed ? 'px-1.5' : 'px-2'}`}
      >
        {userMenu.open && (
          <UserPreferencesPanel
            onClose={userMenu.close}
            className={`absolute ${sidebarPopoverZClass} mb-2 ${
              sidebarCollapsed
                ? 'bottom-0 left-full ml-2 w-[272px]'
                : 'bottom-full left-2 w-[272px]'
            }`}
          />
        )}

        {/* MO云空间容量：仅 MO云 模式 + 官方账号已登录时出现（组件内部自判）。 */}
        <MoCloudQuotaWidget
          collapsed={sidebarCollapsed}
          open={quotaOpen}
          onOpenChange={handleQuotaOpenChange}
        />

        {sidebarCollapsed ? (
          <div className="flex flex-col items-center gap-1.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  onClick={toggleUserMenu}
                  className="transition-all hover:bg-transparent hover:opacity-90 hover:scale-105 focus-visible:ring-1"
                  aria-label={`${t('admin.official_account', language)}: ${
                    officialUser?.username || t('admin.official_account', language)
                  }`}
                  aria-expanded={userMenu.open}
                  aria-haspopup="dialog"
                >
                  <UserAvatar size={32} />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right" sideOffset={8}>{`${userMenuLabel} (${t('admin.cloud_service', language)})`}</TooltipContent>
            </Tooltip>
            <div className="flex items-center gap-0.5">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    onClick={openSettings}
                    aria-label={t('admin.config', language)}
                    aria-current={settingsActive ? 'page' : undefined}
                    style={{
                      color: settingsActive ? 'var(--foreground)' : 'var(--muted-foreground)',
                      backgroundColor: settingsActive ? 'var(--accent)' : 'transparent',
                    }}
                  >
                    <Settings className="size-[14px]" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="right" sideOffset={8}>{t('admin.config', language)}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    onClick={() => setShowLogoutConfirm(true)}
                    style={{ color: 'var(--muted-foreground)' }}
                    aria-label={t('admin.official_logout', language)}
                  >
                    <LogOut className="size-[14px]" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="right" sideOffset={8}>{t('admin.official_logout', language)}</TooltipContent>
              </Tooltip>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={toggleUserMenu}
              className="group h-auto min-w-0 flex-1 justify-start gap-2 rounded-lg px-2 py-1.5 text-left font-normal hover:bg-secondary/70 focus-visible:ring-1"
              title={userMenuLabel}
              aria-label={`${t('admin.official_account', language)}: ${
                officialUser?.username || t('admin.official_account', language)
              }`}
              aria-expanded={userMenu.open}
              aria-haspopup="dialog"
            >
              <UserAvatar size={28} />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-xs font-medium" style={{ color: 'var(--foreground)' }}>
                  {officialUser?.username || t('admin.official_account', language)}
                </span>
              </div>
              <ChevronUp
                className="size-3 shrink-0 text-muted-foreground/60 transition-transform duration-200 group-hover:text-foreground"
                style={{
                  transform: userMenu.open ? 'rotate(180deg)' : 'rotate(0deg)',
                }}
              />
            </Button>

            <div className="flex shrink-0 items-center gap-0.5">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={openSettings}
                title={t('admin.config', language)}
                aria-label={t('admin.config', language)}
                aria-current={settingsActive ? 'page' : undefined}
                style={{
                  color: settingsActive ? 'var(--foreground)' : 'var(--muted-foreground)',
                  backgroundColor: settingsActive ? 'var(--accent)' : 'transparent',
                }}
              >
                <Settings className="size-[15px]" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={() => setShowLogoutConfirm(true)}
                style={{ color: 'var(--muted-foreground)' }}
                title={t('admin.official_logout', language)}
                aria-label={t('admin.official_logout', language)}
              >
                <LogOut className="size-[15px]" />
              </Button>
            </div>
          </div>
        )}
      </div>

      </TooltipProvider>

      {/* 退出确认：AlertDialog 自带 portal 到 body（遮罩因此落在根层叠上下文，不会被侧栏
          position:relative + z-index:0 的上下文夹住），Escape / 焦点陷阱也由它接管。
          层级取顶层档：退出确认必须始终可见，不能被 AI 侧栏浮层（z-[140]）这类高 z
          非模态浮层、或任何后续新增的弹窗盖住。 */}
      <AlertDialog open={showLogoutConfirm} onOpenChange={setShowLogoutConfirm}>
        <AlertDialogContent className={`desktop-dialog-surface sm:max-w-sm ${topLayerZClass}`}>
          <AlertDialogHeader icon={LogOut}>
            <AlertDialogTitle style={{ color: 'var(--popover-foreground)' }}>
              {t('admin.logout_confirm_title', language)}
            </AlertDialogTitle>
            <AlertDialogDescription style={{ color: 'var(--muted-foreground)' }}>
              {t('admin.official_logout_confirm', language)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel size="sm" className="text-xs">{t('common.cancel', language)}</AlertDialogCancel>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              onClick={handleLogoutConfirm}
              className="text-xs"
            >
              {t('admin.official_logout', language)}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </aside>
  )
}