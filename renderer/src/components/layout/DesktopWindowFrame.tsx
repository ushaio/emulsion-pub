import { ScrollArea } from '@/components/ui/scroll-area'
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { toast } from 'sonner'
import { Copy, Globe, Minus, PanelLeftClose, PanelLeftOpen, Square, Unplug, X } from 'lucide-react'
import { Browser, Window } from '@wailsio/runtime'
import {DisconnectSite} from '@/../bindings/mo-gallery-desktop/app'
import { t } from '@/lib/i18n'
import { usePreferences } from '@/store/preferences'
import { useAuth } from '@/contexts/AuthContext'
import { WebConnectPanel } from '@/components/auth/WebConnectPanel'
import { PlatformLoginDialog } from '@/components/platform-login/PlatformLoginDialog'
import { WeChatPublishDialog } from '@/components/wechat-publish/WeChatPublishDialog'
import { PlatformCaptureController } from '@/components/wechat-web/PlatformCaptureController'
import { MoCloudNotificationWidget } from './MoCloudNotificationWidget'
import { useDesktopSiteIdentity, usePersonalSiteUrl } from './useDesktopSiteIdentity'
import { useCloudService } from '@/store/cloud-service'
import { useConnectSiteDialog } from '@/store/connect-site-dialog'
import { ThemeAppearance } from '@/contexts/ThemeContext'
import { requestAppClose } from '@/lib/desktop/app-close-guard'
import { isMacOSRuntime } from '@/lib/desktop/wails-runtime'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useOfficialAuth } from '@/contexts/OfficialAuthContext'
import {
  UserAvatar,
  UserPreferencesPanel,
  useUserMenuLabel,
  useUserMenuPopover,
} from './UserPreferencesMenu'

function hasAdminSidebar(pathname: string) {
  return (
    pathname !== '/login' &&
    pathname !== '/setup' &&
    pathname !== '/connect' &&
    // 存储源表单是独立的窄窗口，标题栏用下面的简单模式（无站点菜单、无侧栏联动）。
    !pathname.startsWith('/source-form/')
  )
}

/**
 * main = 主窗口：标题栏的关闭按钮退出整个应用（沿用 v2 以来“关闭即退出”的行为）。
 * plugins = 独立工具窗口（存储源表单）：关闭只关掉该窗口本身，主窗口继续运行。
 * secondary = 菜单页的独立窗口（Go 侧 app_menu_window.go 打开，如资源库；见 main.tsx
 *   的 #/window 前缀）：外壳与主窗口完全一致（同样的侧栏、标题栏与路由），只有
 *   关闭行为与全局副作用的挂载范围不同——关掉它不影响主窗口，也不抢主窗口的关窗
 *   守卫、编辑器自动化与 MCP 订阅。
 */
export type WindowFrameVariant = 'main' | 'plugins' | 'secondary'

/**
 * 窗口变体的传递通道：窗口之下的一切（尤其是 AdminLayout 里的侧栏）都要知道自己在
 * 哪种窗口里——菜单页的独立窗口不渲染侧栏。走 context 而不是逐层传 prop，是因为中间
 * 隔着整棵路由树。
 */
const WindowFrameVariantContext = createContext<WindowFrameVariant>('main')

/** 当前窗口的变体；不在 DesktopWindowFrame 之下时按主窗口处理。 */
export function useWindowFrameVariant(): WindowFrameVariant {
  return useContext(WindowFrameVariantContext)
}

function DesktopTitleBar({ variant = 'main' }: { variant?: WindowFrameVariant }) {
  const location = useLocation()
  // 独立窗口（secondary）里没有侧栏，所以标题栏左侧也不再让出侧栏宽度、不挂折叠按钮，
  // 改在应用名右侧放一颗头像按钮（与侧栏左下角那颗共用实现，见 UserPreferencesMenu）。
  const showSidebar = hasAdminSidebar(location.pathname) && variant === 'main'
  // macOS 上窗口左侧是原生的红黄绿（见 main.go 的 Mac 字段与 usesCustomWindowFrame）：
  // 前端不再自绘那三个按钮，并把标题栏左侧让给交通灯（让位宽度在 index.css 的
  // :root[data-platform='darwin'] 里）。平台在启动握手时就写进了 <html data-platform>，
  // 所以这里读到的值与 CSS 一致，不会先画错再纠正。
  const isMac = isMacOSRuntime()
  // 「使用引导」图标在标题栏里的槽位只服务本地资源库（由工作台 portal 投放）。资源库页被
  // AdminLayout 的 <Activity> 缓存留在树里：离开 /library 后工作台仍在、enabled 不会翻转，
  // 而 portal 到 hidden 子树之外的内容不会被 display:none 连坐 —— 因此这里按当前路由把槽位
  // 藏起来。槽位始终是同一个 DOM 节点，回来时工作台手上的 portal 目标依然有效。
  const showLibrarySlot = location.pathname === '/library'
  const { language, sidebarCollapsed, setSidebarCollapsed } = usePreferences()
  const userMenu = useUserMenuPopover()
  const userMenuLabel = useUserMenuLabel()
  const { user: officialUser } = useOfficialAuth()
  // 站点连接状态变化后重新拉取配置，保持跳转地址同步。
  const { isAuthenticated: siteConnected, logout: siteLogout } = useAuth()
  const { siteTitle, siteUrl } = useDesktopSiteIdentity(siteConnected)
  // MO云 模式下「站点」是官网个人主页 /user/{username}：logo 跳转与菜单指向它。
  const cloudService = useCloudService((state) => state.service)
  const personalSiteUrl = usePersonalSiteUrl()
  const moConnected = cloudService === 'mo' && !!personalSiteUrl
  const [isMaximised, setIsMaximised] = useState(false)
  const [isFocused, setIsFocused] = useState(true)
  const [siteMenuOpen, setSiteMenuOpen] = useState(false)
  // 弹窗开关在 store 里：标题栏、侧栏云服务开关、站点专属页解释页共用同一个实例。
  // 这里只取「打开」，弹窗本体挂在 DesktopWindowFrame 的 ConnectSiteDialog。
  const openConnectDialog = useConnectSiteDialog((state) => state.openDialog)
  const [notificationOpen, setNotificationOpen] = useState(false)

  const syncMaximisedState = () => {
    void Window.IsMaximised().then(setIsMaximised).catch(() => undefined)
  }

  useEffect(() => {
    syncMaximisedState()
    const handleFocus = () => setIsFocused(true)
    const handleBlur = () => setIsFocused(false)
    window.addEventListener('focus', handleFocus)
    window.addEventListener('blur', handleBlur)
    return () => {
      window.removeEventListener('focus', handleFocus)
      window.removeEventListener('blur', handleBlur)
    }
  }, [])

  const toggleMaximise = () => {
    Window.ToggleMaximise()
    window.setTimeout(syncMaximisedState, 80)
  }

  useEffect(() => {
    if (!siteMenuOpen) return
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node
      // 站点菜单和连接弹窗都属于 logo 交互区，点击其外部时收起菜单。
      if (!(target instanceof Element) || !target.closest('[data-site-menu-root]')) {
        setSiteMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [siteMenuOpen])

  // 已连接站点（自部署连接或 MO云 官方账号）：logo 弹出「跳转站点」菜单；
  // 未连接：弹出连接站点弹窗。
  const handleLogoClick = () => {
    if (siteConnected || moConnected) {
      setSiteMenuOpen((open) => !open)
    } else {
      openConnectDialog()
    }
  }

  const handleJumpSite = () => {
    setSiteMenuOpen(false)
    const url = personalSiteUrl || siteUrl
    if (url) Browser.OpenURL(url)
  }

  const handleDisconnectSite = async () => {
    setSiteMenuOpen(false)
    await DisconnectSite().catch(() => undefined)
    siteLogout()
    toast.success(t('admin.disconnect_site', language))
  }

  const collapseLabel = t(sidebarCollapsed ? 'admin.expand_sidebar' : 'admin.collapse_sidebar', language)
  const minimizeLabel = t('admin.window_minimize', language)
  const maximizeLabel = t(isMaximised ? 'admin.window_restore' : 'admin.window_maximize', language)
  const closeLabel = t('admin.window_close', language)
  const jumpUrl = personalSiteUrl || siteUrl
  const logoLabel = siteConnected || moConnected
    ? (jumpUrl ? t('admin.open_site', language, { url: jumpUrl }) : undefined)
    : t('admin.connect_site', language)

  return (
    <header
      className={`desktop-title-bar window-drag-region relative z-10 flex h-9 shrink-0 select-none items-center${isFocused ? '' : ' is-unfocused'}`}
      style={{ backgroundColor: 'var(--card)', color: 'var(--muted-foreground)' }}
      onDoubleClick={toggleMaximise}
    >

      {showSidebar ? (
        <div
          data-site-menu-root
          className="desktop-title-bar-leading relative flex h-full shrink-0 items-center"
          style={{
            width: sidebarCollapsed ? 'var(--sidebar-collapsed-width)' : 'var(--sidebar-width)',
            transition: 'width 220ms linear',
          }}
        >
          <div
            className={`window-no-drag flex h-full w-full min-w-0 items-center ${sidebarCollapsed ? 'justify-center px-2' : 'gap-2.5 px-4'}`}
          >
            {/* logo 位固定只占 24px：默认是 logo，悬浮（或键盘聚焦）时 logo 让位给
                折叠 / 展开侧栏的按钮 —— 按钮就浮在 logo 的位置上，不再挂在侧栏边界的
                `-right-3` 上（原先那半颗探出侧栏的圆按钮已去掉）。
                隐藏 logo 只认悬浮与 `:focus-visible`，不能用 `group-focus-within` 或
                `group-focus-visible`：前者在鼠标点完按钮后焦点仍留在按钮上，logo 会一直
                不出现（得切走窗口失焦才恢复）；后者要求 group 元素自身聚焦，而聚焦的是
                里面的按钮。用 `group-has-[:focus-visible]` 才能命中「内部按钮键盘聚焦」。
                按钮自身带不透明的卡片底色，键盘聚焦时也盖住 logo。 */}
            <div className="group/logo relative flex size-6 shrink-0 items-center justify-center">
              <img
                src="/logo.png"
                alt=""
                aria-hidden="true"
                className="desktop-chrome-identity size-6 shrink-0 object-contain group-hover/logo:invisible group-has-[:focus-visible]/logo:invisible"
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
                className="absolute inset-0 rounded-md bg-[var(--card)] opacity-0 transition-opacity duration-150 group-hover/logo:opacity-100 focus-visible:opacity-100"
                style={{ color: 'var(--muted-foreground)' }}
                title={collapseLabel}
                aria-label={collapseLabel}
                aria-pressed={sidebarCollapsed}
                onDoubleClick={(event) => event.stopPropagation()}
              >
                {sidebarCollapsed ? <PanelLeftOpen className="size-[13px]" /> : <PanelLeftClose className="size-[13px]" />}
              </Button>
            </div>
            {!sidebarCollapsed && (
              <Button
                type="button"
                variant="ghost"
                onClick={handleLogoClick}
                title={logoLabel}
                className="desktop-chrome-identity flex h-full min-w-0 flex-1 items-center justify-start rounded-none px-0 text-left transition-opacity hover:bg-transparent hover:opacity-75"
                style={{ backgroundColor: 'transparent', color: 'var(--foreground)' }}
                onDoubleClick={(event) => event.stopPropagation()}
              >
                <span className="truncate font-serif text-xs font-bold uppercase tracking-widest">
                  {siteTitle}
                </span>
              </Button>
            )}
          </div>
          {siteMenuOpen && (
            <div
              role="menu"
              className={`window-no-drag absolute top-full z-50 mt-1 w-56 overflow-hidden rounded-md border shadow-lg ${sidebarCollapsed ? 'left-2' : 'left-3'}`}
              style={{ backgroundColor: 'var(--popover)', borderColor: 'var(--border)' }}
            >
              {jumpUrl && (
                <div
                  className="truncate border-b px-3 py-2 text-[11px]"
                  style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}
                >
                  {jumpUrl}
                </div>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                role="menuitem"
                disabled={!jumpUrl}
                onClick={handleJumpSite}
                className="h-auto w-full justify-start gap-2 rounded-none px-3 py-2 text-xs font-normal transition-colors hover:bg-transparent hover:opacity-80 disabled:cursor-default disabled:opacity-50"
                style={{ color: 'var(--popover-foreground)' }}
              >
                <Globe className="size-3.5" />
                <span className="flex-1 text-left">{t('admin.goto_site', language)}</span>
              </Button>
              {/* 「断开站点连接」只在真连着自部署站点时给出：MO云 模式下站点可能仍然连着
                  （用户只是把云端入口切到了 MO云），那时同样要能断开。官方账号的退出
                  在侧栏左下角，与站点连接无关。 */}
              {siteConnected && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  role="menuitem"
                  onClick={() => void handleDisconnectSite()}
                  className="h-auto w-full justify-start gap-2 rounded-none px-3 py-2 text-xs font-normal transition-colors hover:bg-transparent hover:opacity-80"
                  style={{ color: 'var(--destructive)' }}
                >
                  <Unplug className="size-3.5" />
                  <span className="flex-1 text-left">{t('admin.disconnect_site', language)}</span>
                </Button>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="desktop-title-bar-leading desktop-chrome-identity flex min-w-0 items-center gap-2.5 px-3">
          <img
            src="/logo.png"
            alt=""
            aria-hidden="true"
            className="size-6 shrink-0 object-contain"
          />
          <span className="truncate font-serif text-xs font-bold uppercase tracking-widest" style={{ color: 'var(--foreground)' }}>
            {siteTitle}
          </span>
          {/* 独立窗口没有侧栏，头像挪到标题栏里应用名的右侧；点击弹出的仍是侧栏那颗
              头像的浮窗（云服务 / 外观 / 语言），内容与开合行为共用同一份实现。 */}
          {variant === 'secondary' && (
            <div data-user-menu-root ref={userMenu.rootRef} className="relative flex items-center">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={userMenu.toggle}
                className="window-no-drag rounded-full transition-transform hover:bg-transparent hover:scale-105 focus-visible:ring-1"
                title={userMenuLabel}
                aria-label={`${t('admin.official_account', language)}: ${
                  officialUser?.username || t('admin.official_account', language)
                }`}
                aria-expanded={userMenu.open}
                aria-haspopup="dialog"
                onDoubleClick={(event) => event.stopPropagation()}
              >
                <UserAvatar size={24} />
              </Button>
              {userMenu.open && (
                <UserPreferencesPanel
                  onClose={userMenu.close}
                  className="window-no-drag absolute left-0 top-full z-50 mt-1 w-[272px]"
                />
              )}
            </div>
          )}
        </div>
      )}

      {/* 中间：拖拽区 + 窗口级工具条槽位（两者叠在同一格里）。
          `flex-1` 仍用于把窗口按钮压到右边；槽位由页面 portal 投放 —— 目前是「社媒平台」
          页内嵌网页的地址栏（`PlatformWebToolbar`），放在这里才像浏览器：控件长在窗框上，
          水平居中，内容区因此少占一行。槽位恒定存在（没有投放内容时不画任何东西），
          `w-[min(640px,100%)]` 给只读地址栏一个稳定宽度（它是 flex-1，宽度不定会随 URL
          抖动），窄窗口时退让给两侧。拖拽由子组件自己 `window-no-drag` 跳出，这一格仍是
          拖拽区。 */}
      <div className="flex min-w-0 flex-1 items-center justify-center px-2">
        <div
          data-title-bar-center-slot=""
          className="flex h-full w-[min(640px,100%)] min-w-0 items-center"
        />
      </div>

      <div
        className="window-no-drag flex h-full shrink-0"
        onDoubleClick={(event) => event.stopPropagation()}
      >
        {/* 本地资源库工作台把「使用引导」图标 portal 到这里：仅图标，最小化按钮左侧。
            槽位恒定存在（空 div 宽 0），是否投放由工作台自判——它只在资源库页的「本地」
            标签页可见时才投放；不在资源库页时按路由隐藏（见 showLibrarySlot）。 */}
        <div
          data-library-title-bar-slot=""
          className="flex h-full shrink-0 items-center"
          style={showLibrarySlot ? undefined : { display: 'none' }}
        />
        {/* 资源库页把「选项」图标（打开资源库设置弹窗，内容即系统设置「资源库」分组）
            portal 到这里，紧挨「使用引导」。槽位恒定存在（空 div 宽 0）、只在资源库页
            参与布局（showLibrarySlot）；入口属于资源库页本身，与当前来源标签页无关，
            云端 / MO云 / 本地 / 微信哪一页在显示都会投放。 */}
        <div
          data-library-options-title-bar-slot=""
          className="flex h-full shrink-0 items-center"
          style={showLibrarySlot ? undefined : { display: 'none' }}
        />
        {/* 通知：接收官网（MO云）的云活动消息，放在最小化按钮左侧（组件内部自判可见性）。 */}
        {showSidebar && (
          <MoCloudNotificationWidget open={notificationOpen} onOpenChange={setNotificationOpen} />
        )}
        {/* macOS：这三颗按钮由原生红黄绿接管（见 main.go 的 Mac 字段），这里不渲染 ——
            否则会和系统按钮叠在同一块位置上。Windows 照旧自绘。 */}
        {!isMac && (
          <>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => Window.Minimise()}
              className="desktop-caption-button h-full w-[46px] rounded-none hover:bg-transparent"
              title={minimizeLabel}
              aria-label={minimizeLabel}
            >
              <Minus className="size-2.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={toggleMaximise}
              className="desktop-caption-button h-full w-[46px] rounded-none hover:bg-transparent"
              title={maximizeLabel}
              aria-label={maximizeLabel}
            >
              {isMaximised ? <Copy className="size-2.5" /> : <Square className="size-2.5" />}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => (variant === 'main' ? requestAppClose() : Window.Close())}
              className="desktop-caption-button desktop-caption-close h-full w-[46px] rounded-none hover:bg-transparent"
              title={closeLabel}
              aria-label={closeLabel}
            >
              <X className="size-2.5" />
            </Button>
          </>
        )}
      </div>
    </header>
  )
}

/**
 * 「连接站点」弹窗。**必须**挂在标题栏之外：Dialog 的 portal 只搬 DOM、不搬 React 树，
 * 合成事件仍沿 React 树冒泡 —— 之前它在 `<header onDoubleClick={toggleMaximise}>` 里，
 * 双击弹窗输入框（全选服务器地址、双击密码框）会冒到标题栏触发最大化/还原，
 * 窗口尺寸突变随之激起整窗闪帧。
 */
function ConnectSiteDialog() {
  const open = useConnectSiteDialog((state) => state.open)
  const layerZ = useConnectSiteDialog((state) => state.layerZ)
  const close = useConnectSiteDialog((state) => state.closeDialog)
  const { language } = usePreferences()

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close() }}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="desktop-dialog-surface sm:max-w-sm gap-0 overflow-hidden p-0"
        /* 从发布抽屉等高一层浮层里打开时，按调用方给的层级整体压上去，别被抽屉盖住。 */
        layerZ={layerZ ?? undefined}
        overlayStyle={layerZ === null ? undefined : { zIndex: layerZ - 1 }}
      >
        <div className="flex items-center justify-between px-5 pt-5 pb-3">
          <DialogTitle style={{ color: 'var(--popover-foreground)' }}>
            {t('admin.connect_site', language)}
          </DialogTitle>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => close()}
            className="text-muted-foreground"
            aria-label={t('common.cancel', language)}
          >
            <X className="size-3.5" />
          </Button>
        </div>
        <ScrollArea className="max-h-[70vh]" contentClassName="p-5">
          <WebConnectPanel
            onConnected={() => {
              close()
              toast.success(t('admin.connect_success', language))
            }}
          />
        </ScrollArea>
      </DialogContent>
    </Dialog>
  )
}

export function DesktopWindowFrame({
  children,
  variant = 'main',
}: {
  children: ReactNode
  variant?: WindowFrameVariant
}) {
  return (
    <div className="integrated-window-frame flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground">
      <ThemeAppearance />
      <DesktopTitleBar variant={variant} />
      <ConnectSiteDialog />
      <PlatformLoginDialog />
      <WeChatPublishDialog />
      {variant === 'main' && <PlatformCaptureController />}
      <WindowFrameVariantContext.Provider value={variant}>
        <div className="desktop-window-body relative z-0 min-h-0 flex-1 overflow-hidden">{children}</div>
      </WindowFrameVariantContext.Provider>
    </div>
  )
}
