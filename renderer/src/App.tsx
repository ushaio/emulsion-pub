import { Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { createPortal } from 'react-dom'
import { Toaster } from 'sonner'
import { AuthProvider, useAuth } from '@/contexts/AuthContext'
import { OfficialAuthProvider, useOfficialAuth } from '@/contexts/OfficialAuthContext'
import { SettingsProvider } from '@/contexts/SettingsContext'
import { LanguageProvider } from '@/contexts/LanguageContext'
import { UploadQueueProvider } from '@/contexts/UploadQueueContext'
import { DownloadQueueProvider } from '@/contexts/DownloadQueueContext'
import { UploadProgressPopup } from '@/components/admin/UploadProgressPopup'
import { DownloadProgressPopup } from '@/components/admin/DownloadProgressPopup'
import { AppCloseGuard } from '@/components/layout/AppCloseGuard'
import { FloatingAiBall } from '@/components/ai/FloatingAiBall'
import { StartupUpdateNotifier } from '@/components/layout/StartupUpdateNotifier'
import { AdminLayout } from '@/components/layout/AdminLayout'
import { DesktopWindowFrame, type WindowFrameVariant } from '@/components/layout/DesktopWindowFrame'
import { LoginPage } from '@/pages/LoginPage'
import { ConnectPage } from '@/pages/ConnectPage'
import { ResourceLibrary } from '@/features/library/ResourceLibrary'
import { UploadPage } from '@/pages/UploadPage'
import { PhotoJournalPage } from '@/pages/PhotoJournalPage'
import { DesignStudioPage } from '@/pages/DesignStudioPage'
import { CanvasEditorPage } from '@/pages/design-canvas/CanvasEditorPage'
import { ZineEditorPage } from '@/pages/zine/ZineEditorPage'
import { AiAssistantPage } from '@/pages/AiAssistantPage'
import { OpsPage } from '@/pages/OpsPage'
import { OpsAccountPage } from '@/pages/OpsAccountPage'
import { AiImagePage } from '@/pages/AiImagePage'
import { InspirationPage } from '@/pages/InspirationPage'
import { StoragePage } from '@/pages/StoragePage'
import { FriendsPage } from '@/pages/FriendsPage'
import { HomePage } from '@/pages/HomePage'
import { SettingsPage } from '@/pages/SettingsPage'
import { CloudServiceSiteOnlyNotice } from '@/components/layout/CloudServiceSiteOnlyNotice'
import { CLOUD_SERVICE_FALLBACK_PATH, SITE_ONLY_PATHS, useCloudService, useCloudServiceAvailability } from '@/store/cloud-service'
import { useFirstVisibleMenuPath } from '@/components/layout/Sidebar'
import { useEffect, useState, type ReactNode } from 'react'
import {GetSetupState} from '@/../bindings/mo-gallery-desktop/app'
import { SetupPage, type SetupState } from '@/pages/SetupPage'
import { initializeEditorAutomation, registerAutomationLocation, registerAutomationNavigator } from '@/lib/editor/automation'
import { initializeEditorMcpBridge } from '@/lib/editor/mcp-bridge'
import { initializePageMcpBridge } from '@/lib/ai-assistant/page/mcp-bridge'
import { initializeZineMcpBridge } from '@/lib/zine/ai/mcp-bridge'

function AuthenticatedRoute({ children }: { children: ReactNode }) {
  const { isAuthenticated } = useAuth()

  if (!isAuthenticated) {
    return <Navigate to="/connect" replace />
  }

  return <>{children}</>
}

/**
 * 默认落点：`/`、未知路径、以及向导状态还没读回来时的兜底。
 *
 * 落点由「云服务 + 站点会话 + 侧栏可见菜单」共同决定，前两者都是启动时从 Go 侧异步
 * 读回的（站点会话还要等 Go 侧 SetAuth 那一次）。所以这里必须等它们判定完再跳——
 * 否则首帧会把已登录的站点用户当成未登录，落到本地资源库而不是菜单页。
 * 等待期间渲染空（都是本地读，通常只差一两帧），不再渲染整屏 Loading。
 */
function LandingRoute() {
  const { isAuthenticated, isReady } = useAuth()
  const cloudReady = useCloudService((state) => state.ready)
  const cloudService = useCloudService((state) => state.service)
  // 侧栏从上到下第一个还看得见的入口：可能不是首页（首页能在「设置 · 菜单栏」里关掉）。
  const defaultMenuPath = useFirstVisibleMenuPath()

  if (!isReady || !cloudReady) return null

  // MO云 模式下默认落点不再是站点首页概览（那里是自部署站点的数据），
  // 而是资源库的云空间。
  if (cloudService === 'mo') return <Navigate to={CLOUD_SERVICE_FALLBACK_PATH} replace />
  if (!isAuthenticated) return <Navigate to="/library?source=local" replace />
  return <Navigate to={defaultMenuPath} replace />
}

/**
 * `/login`（官方账号登录后与退出登录都会经过的地方）的落点：固定进连接站点页。
 * 不再落菜单页——首页是用户能在「设置 · 菜单栏」里收起的入口，收起后
 * `HomeRoute` 仍会照常渲染它（MO云 模式下没有站点会话门禁），登录后看见
 * 「已经隐藏的首页」就是这么来的。站点是否已连接交给连接页自己呈现
 * （已连接时它就是「进入应用」）。
 */
function LoginRedirect() {
  const { isReady } = useAuth()
  const cloudReady = useCloudService((state) => state.ready)

  if (!isReady || !cloudReady) return null
  return <Navigate to="/connect" replace />
}

function SiteOnlyRoute({ path, children }: { path: string; children: ReactNode }) {
  const cloudService = useCloudService((state) => state.service)

  // 与侧栏共用同一份站点专属清单（store/cloud-service.ts）：导航里收起的入口，
  // 直接敲地址进来时也要落到同样的解释页，而不是悄悄连回自部署站点。
  if (cloudService === 'mo' && SITE_ONLY_PATHS.has(path)) {
    return <CloudServiceSiteOnlyNotice />
  }

  return <>{children}</>
}

/**
 * 上传入口两朵云共用同一个页面（UploadPage）：界面、上传设置与持久化偏好只有一份，
 * 「链路」在页面内按云服务分派——自部署走 Go 上传队列（站点/插件，需要站点会话），
 * MO云 走前端直传官网（见 lib/upload/mo-cloud.ts）。因此 MO 模式不套站点登录门禁。
 */
function UploadRoute() {
  const cloudService = useCloudService((state) => state.service)

  if (cloudService === 'mo') {
    return <UploadPage />
  }

  return (
    <AuthenticatedRoute>
      <UploadPage />
    </AuthenticatedRoute>
  )
}

/**
 * 概览入口按云服务分流：页面组件统一为 HomePage（对齐自部署设计），
 * 数据差异收敛在云服务分派层（lib/api/desktop-library 的 GetOverview——
 * self 走站点代理、MO 走官网 /api/site/overview 折算）。MO 模式不要求
 * 站点登录，故不包 AuthenticatedRoute。
 */
function HomeRoute() {
  const cloudService = useCloudService((state) => state.service)

  if (cloudService === 'mo') {
    return <HomePage />
  }

  return (
    <AuthenticatedRoute>
      <HomePage />
    </AuthenticatedRoute>
  )
}

/**
 * 友链管理按云服务分流：数据入口是云服务分派层（lib/api/desktop-library），
 * 自部署走站点代理、MO云 走官网 /api/site/friends，页面组件共用。
 */
function FriendsRoute() {
  const cloudService = useCloudService((state) => state.service)

  if (cloudService === 'mo') {
    return <FriendsPage />
  }

  return (
    <AuthenticatedRoute>
      <FriendsPage />
    </AuthenticatedRoute>
  )
}

/**
 * AI 生图按云服务分流：生成入口在云服务分派层（GenerateAiImage）——自部署走
 * 本地 editor-ai 服务（需要站点会话维持现有门禁），MO云 走官网
 * /api/ai/image-generations（产物入云图库，只需官方账号，不要求站点登录）。
 */
function AiImageRoute() {
  const cloudService = useCloudService((state) => state.service)

  if (cloudService === 'mo') {
    return <AiImagePage />
  }

  return (
    <AuthenticatedRoute>
      <AiImagePage />
    </AuthenticatedRoute>
  )
}

/**
 * registerAutomation 只有主窗口为真：自动化导航与「当前在哪个菜单」都是**应用级**的
 * 单例通道（Go 侧只保存一份导航器与一份当前位置），第二个窗口也注册就会把主窗口顶掉。
 */
function AppRoutes({ registerAutomation = true }: { registerAutomation?: boolean }) {
  const { isAuthenticated: isOfficialAuthed } = useOfficialAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const [setupState, setSetupState] = useState<SetupState | null>(null)

  // 云服务取值存在 Go 配置里，启动时读回一次；读不到就按自部署站点放行。
  useEffect(() => {
    void useCloudService.getState().hydrate()
  }, [])

  // 两朵云的登录态 → 有效云服务（判定规则见 store/cloud-service.ts）。挂在这里：
  // AppRoutes 位于官方账号门禁之内，两个 AuthContext 都已就位；全应用只挂这一次。
  useCloudServiceAvailability()

  // 远端文章**不再自动拉取**：连接站点 / MO 云只建立登录态，入库一律由「文章创作」
  // 页头的手动「拉取远端」按钮触发（见 pages/PhotoJournalPage.tsx 的 handlePull）。

  // 自动化导航就是普通路由跳转：`/settings` 也是主窗口内的页面。独立窗口不注册这两条，
  // 否则两个窗口会互相覆盖 Go 侧那一份导航器与当前位置。
  useEffect(() => {
    if (!registerAutomation) return
    return registerAutomationNavigator((path) => {
      navigate(path)
    })
  }, [navigate, registerAutomation])
  useEffect(() => {
    if (!registerAutomation) return
    return registerAutomationLocation(() => ({
      path: `${location.pathname}${location.search}`,
      menu: location.pathname.replace(/^\//, '') || 'home',
      search: location.search,
    }))
  }, [location.pathname, location.search, registerAutomation])

  useEffect(() => {
    let active = true
    void GetSetupState()
      .then((state) => {
        if (active) {
          setSetupState(state as unknown as SetupState)
        }
      })
      .catch(() => {
        // Browser development mode has no Wails bridge; keep the normal app usable.
        if (active) {
          setSetupState({ completed: true, api: {} as SetupState['api'] })
        }
      })
    return () => { active = false }
  }, [location.pathname])

  // 启动门禁已移除：不再为「会话 / 配置就绪」渲染整屏 Loading（刷新时
  // 那一屏毫无必要，也会把官网校验的网络往返变成可见停顿）。三个来源各自负责
  // 首帧——官方账号用本地缓存乐观初值（见 OfficialAuthContext），站点会话由
  // GetSiteSession 读本地配置（不联网，AuthContext 也是乐观放行），首次启动
  // 向导状态同样是本地读，未回来时先按「已完成」放行，读到未完成再跳 /setup。
  const setupCompleted = setupState ? setupState.completed : true

  // 第一道门禁：必须登录官方账号才能使用桌面客户端
  if (!isOfficialAuthed) {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    )
  }

  // 第二道门禁：首次启动向导（官方登录后进入；第二步连接站点可跳过）
  if (!setupCompleted && location.pathname !== '/setup') {
    return <Navigate to="/setup" replace />
  }

  return (
    <Routes>
      <Route path="/setup" element={
        setupState ? (
          <SetupPage
            initialState={setupState}
            onComplete={(state) => {
              setSetupState(state)
            }}
          />
        ) : (
          // 向导状态还没读回来（本地读，通常只差一两帧）：先走默认落点。
          <LandingRoute />
        )
      } />
      <Route path="/login" element={<LoginRedirect />} />
      <Route path="/connect" element={<ConnectPage />} />
      <Route path="/" element={<AdminLayout />}>
        <Route index element={<LandingRoute />} />
        <Route path="home" element={<HomeRoute />} />
        <Route path="overview" element={<Navigate to="/home" replace />} />
        <Route path="library" element={<ResourceLibrary />} />
        <Route path="photos" element={<AuthenticatedRoute><Navigate to="/library?source=cloud" replace /></AuthenticatedRoute>} />
        <Route path="local-library" element={<Navigate to="/library?source=local" replace />} />
        <Route path="albums" element={<AuthenticatedRoute><Navigate to="/library?source=cloud&view=albums" replace /></AuthenticatedRoute>} />
        <Route path="film-rolls" element={<AuthenticatedRoute><Navigate to="/library?source=cloud&view=film-rolls" replace /></AuthenticatedRoute>} />
        <Route path="upload" element={<UploadRoute />} />
        {/* 照片日志离线可用（草稿为本地文章），仅叙事/博客子页签依赖云端 */}
      <Route path="photo-journal" element={<PhotoJournalPage />} />
        {/* 发布助手已并入「社媒平台」的第二个页签；旧的独立入口保留跳转，老书签 / 菜单窗口仍可用。 */}
        <Route path="publish-assistant" element={<Navigate to="/accounts?tab=publish" replace />} />
        <Route path="design" element={<DesignStudioPage />} />
        <Route path="design/new" element={<Navigate to="/design" replace />} />
        <Route path="design/canvas/editor/:projectId" element={<CanvasEditorPage />} />
        <Route path="design/canvas" element={<Navigate to="/design" replace />} />
        <Route path="design/zine" element={<Navigate to="/design" replace />} />
        <Route path="design/zine/editor/:projectId" element={<ZineEditorPage />} />
        <Route path="zine" element={<Navigate to="/design" replace />} />
        <Route path="zine/editor/:projectId" element={<ZineEditorPage />} />
        {/* The desktop AI assistant is backed by local Wails services and its
            editor-ai.db store, so it remains available without a connected site. */}
        <Route path="ai-assistant" element={<AiAssistantPage />} />
        {/* 运营：采集/分析/提炼/蒸馏都走官方账号（桌面端 → 官网 → 微服务），
            不依赖自部署站点会话，因此不套站点登录门禁。 */}
        <Route path="ops" element={<OpsPage />} />
        {/* 运营账号：运营依赖的那一个官方账号与额度。与「设置 · 账户」（站点连接、
            第三方绑定）不是一回事，见 pages/OpsAccountPage.tsx 顶部说明。 */}
        <Route path="accounts" element={<OpsAccountPage />} />
        <Route path="design/ai-image" element={<AiImageRoute />} />
        <Route path="inspiration" element={<InspirationPage />} />
        {/* 智能体广场已并进灵感工坊，作为它的一个页签（页面内 `/inspiration?tab=agents`）。
            旧路径保留为跳转：菜单窗口的历史地址、编辑器自动化导航、用户手输/书签都可能还指着 /agents。 */}
        <Route path="agents" element={<Navigate to="/inspiration?tab=agents" replace />} />
        <Route path="storage" element={<SiteOnlyRoute path="/storage"><AuthenticatedRoute><StoragePage /></AuthenticatedRoute></SiteOnlyRoute>} />
        <Route path="friends" element={<FriendsRoute />} />
        {/* 系统设置是主窗口内的普通页面（侧栏齿轮 / 首页建议卡片 / 自动化导航都落到这里），
            不再开独立窗口。有离线标签，因此不套站点登录门禁。 */}
        <Route path="settings" element={<SettingsPage />} />
      </Route>
      <Route path="*" element={<LandingRoute />} />
    </Routes>
  )
}

/**
 * variant 由 main.tsx 按窗口来源决定（主窗口 / 菜单页独立窗口，后者见 app_menu_window.go）。
 * 四个全局副作用只在主窗口挂载，因为它们都建立在**应用级**的单例通道上，而 Wails 事件是
 * 广播的：initializeEditorAutomation 订阅 emulsion:automation:command、
 * initializeZineMcpBridge 与 initializePageMcpBridge 分别订阅 zine / 桌面 MCP 请求事件，
 * 它们若在第二个窗口再订阅一次，同一条
 * 命令会被应答两遍；AppCloseGuard 则通过 Go 侧的全局标志与主窗口握手（见 lib/desktop/app-close-guard.ts）。
 */
export default function App({ variant = 'main' }: { variant?: WindowFrameVariant } = {}) {
  const isMainWindow = variant === 'main'

  useEffect(() => {
    if (!isMainWindow) return
    return initializeEditorAutomation()
  }, [isMainWindow])
  // zine 场景的 MCP 桥：外部 CLI Agent 的工具调用落到这里执行（见 lib/zine/ai/mcp-bridge.ts）。
  useEffect(() => {
    if (!isMainWindow) return
    return initializeZineMcpBridge()
  }, [isMainWindow])
  // 桌面场景的 MCP 桥：外部 CLI Agent 想知道用户正开着哪一页时落到这里
  // （见 lib/ai-assistant/page/mcp-bridge.ts）。
  useEffect(() => {
    if (!isMainWindow) return
    return initializePageMcpBridge()
  }, [isMainWindow])
  // editor 场景的 MCP 桥：外部 CLI Agent 直接驱动 TipTap 编辑器（状态 / 选区 /
  // 工具栏 / 按键 / 草稿库）时落到这里（见 lib/editor/mcp-bridge.ts）。
  useEffect(() => {
    if (!isMainWindow) return
    return initializeEditorMcpBridge()
  }, [isMainWindow])

  return (
    <LanguageProvider>
      <SettingsProvider>
        {/* 认证 Provider 包住 DesktopWindowFrame，标题栏 logo 需要读取站点连接状态 */}
        <OfficialAuthProvider>
          <AuthProvider>
            <DesktopWindowFrame variant={variant}>
              <UploadQueueProvider>
                <DownloadQueueProvider>
                  {/* toaster 必须 portal 到 body：它原本挂在 DesktopWindowFrame 的
                      `.desktop-window-body`（relative z-0）里，那是层叠上下文 —— sonner 自带的
                      z-index: 999999999 只在该上下文内部生效，对外等于 z-0，于是任何 portal 到
                      body 的弹窗（Radix Dialog，z-50 起）都会盖住 toast。portal 出去后它和弹窗
                      同层比较，按 z-index 正常压在全部浮层之上（见 lib/ui/overlay-layers.ts）。 */}
                  {createPortal(
                    <Toaster
                      position="top-right"
                      className="desktop-toaster"
                      closeButton
                      duration={4000}
                      gap={8}
                      visibleToasts={3}
                      expand={false}
                      // 标题栏高 2.25rem（见 DesktopWindowFrame 的 h-9），toast 从它下面 20px 起。
                      offset={{ top: 56 }}
                      toastOptions={{ classNames: { toast: 'desktop-toast' } }}
                    />,
                    document.body,
                  )}
                  <AppRoutes registerAutomation={isMainWindow} />
                  {/* 进入应用自动检查更新：发现新版本用带「下载更新」按钮的 toast 提示。
                      只在主窗口挂载，避免第二个窗口重复弹提示。 */}
                  {isMainWindow && <StartupUpdateNotifier />}
                  <UploadProgressPopup />
                  <DownloadProgressPopup />
                  {/* 关窗守卫：把没落盘的正文先写进文件，再问用户是否退出应用。只在主窗口挂载——
                      它通过与主窗口握手来判断「用户是不是真的要走」，第二个窗口不该参与。 */}
                  {isMainWindow && <AppCloseGuard />}
                  {/* AI 悬浮球：挂在 App 上的常驻浮层，只在把上下文交给 AI 的页面（照片日志
                      的文章编辑、运营工作台）显示自己。挂载点刻意不放页面里——那些页面被
                      AdminLayout 的 <Activity> 缓存，portal 的显隐不归它管。收起浮窗不卸载
                      宿主，正在跑的回答不会被掐断。 */}
                  {isMainWindow && <FloatingAiBall />}
                </DownloadQueueProvider>
              </UploadQueueProvider>
            </DesktopWindowFrame>
          </AuthProvider>
        </OfficialAuthProvider>
      </SettingsProvider>
    </LanguageProvider>
  )
}
