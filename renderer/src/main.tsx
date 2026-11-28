import './index.css'
// 副作用导入：给 sonner 的 toast 做全局去重（重复提示只刷新计时，不再叠加）。
import '@/lib/toast'
import React from 'react'
import ReactDOM from 'react-dom/client'
import { HashRouter, MemoryRouter } from 'react-router-dom'
import App from './App'
import SourceFormWindowApp from './SourceFormWindowApp'
import { AuthProvider } from '@/contexts/AuthContext'
import { OfficialAuthProvider } from '@/contexts/OfficialAuthContext'
import { SettingsProvider } from '@/contexts/SettingsContext'
import { LanguageProvider } from '@/contexts/LanguageContext'
import { connectWailsRuntime } from '@/lib/desktop/wails-runtime'
import { refreshMenuWindows, subscribeMenuWindows } from '@/store/menu-windows'
import { NativePopupHost } from '@/components/native-popup/NativePopupHost'
// 副作用导入：把可在原生浮层里渲染的面板注册进注册表（主窗口与弹层窗口都执行）。
import '@/components/native-popup/panels'
import { openNativePopup, nativePopupAvailable } from '@/lib/desktop/native-popup'
// 仅取类型：`import type` 在编译期被抹掉，不会把 agentation 拉进发布产物
import type { AgentationProps } from 'agentation'

// 桌面端不应暴露浏览器的整页刷新快捷键（原生右键菜单已由 main.go 的
// DefaultContextMenuDisabled 禁用，这里再兜住 F5 / Ctrl+R）
window.addEventListener('keydown', (event) => {
  if (
    event.key === 'F5' ||
    ((event.ctrlKey || event.metaKey) && (event.key === 'r' || event.key === 'R'))
  ) {
    event.preventDefault()
  }
})

// 触控板捏合在 Chromium 里以 ctrlKey 的 wheel 事件送达，默认行为是视觉缩放；
// 这里只取消默认行为，画布等自行处理 Ctrl+滚轮缩放的组件仍能收到事件。
// macOS WKWebView 的捏合走 Safari 专有的 gesture 事件。触摸屏见 index.css 的 touch-action。
window.addEventListener(
  'wheel',
  (event) => {
    if (event.ctrlKey) event.preventDefault()
  },
  { passive: false },
)
window.addEventListener('gesturestart', (event) => event.preventDefault())

const root = ReactDOM.createRoot(document.getElementById('root')!)

/**
 * 开发模式专用的视觉反馈工具栏（Agentation）：点选窗口里的元素写批注，复制成结构化
 * markdown 交给 AI agent，代替「左上角那个按钮偏了两像素」这类口头描述。
 *
 * 只在 `import.meta.env.DEV` 下加载——生产构建里 DEV 被替换为 `false`，Rollup 会把整个
 * 三元连同动态 import 一起删掉，这个 devDependency 因此不进发布产物（`agentation`
 * 自身声明了 `sideEffects: false`）。要在**打包后**的客户端里也用，需另加一个显式开关
 * （`import.meta.env.VITE_AGENTATION === '1'`），代价是产物多带约 750 KB、且没有 React
 * dev metadata、只能按 CSS 选择器定位元素。
 *
 * 两个 prop 存在的理由：① `useHashLocation`——本应用是 HashRouter，`location.pathname`
 * 恒为 `/`，不开这个开关时主窗口/来源表单窗口（同源、共用 localStorage）
 * 会把批注和布局状态写进同一组 key；② `enableKeyboardShortcuts={false}`——工具栏的全局
 * 快捷键会与资源库自己的单键快捷键（1–5 打星、6 收藏、Delete）抢按键，点右下角图标
 * 切换也够用。要走 MCP 直连（`npx -y agentation-mcp server`，默认 4747）再加
 * `endpoint="http://localhost:4747"`；不配也能用，纯本地复制粘贴。
 */
const DevAgentation: React.ComponentType<AgentationProps> = import.meta.env.DEV
  ? React.lazy(() => import('agentation').then((mod) => ({ default: mod.Agentation })))
  : () => null

/**
 * 启动不再有全屏 Loading 屏。
 *
 * 首次渲染前仍要等一次桥接判定（`connectWailsRuntime`，本地 IPC；为什么不能同步判定
 * 见 lib/desktop/wails-runtime.ts），但等待期 #root 保持为空——窗口显示自己的背景色
 * （main.go 的 BackgroundColour），不再先出一屏 “Loading…”，刷新时也就没有可见的
 * Loading 页面。
 *
 * 其余首帧依赖已各自去阻塞：官方账号用本地缓存乐观初值（OfficialAuthContext），
 * 站点会话与首次启动向导状态都是本地读（见 App.tsx 的 AppRoutes）。
 * 渲染崩溃由 index.html 的 window.onerror / unhandledrejection 兜底显示错误。
 */
async function bootstrap() {
  try {
    await connectWailsRuntime()
  } catch (error) {
    // 浏览器开发模式没有 Wails 桥接：保持应用可用，各 lib 自行退回浏览器实现。
    console.error('[bootstrap] Desktop runtime connection failed', error)
  }

  // 原生浮层宿主：独立原生窗口加载 `#/__native_popup__`，只渲染弹层内容，不挂完整 App。
  // 它需要 Wails 桥接（面板可能用到 Go 绑定），所以放在 connectWailsRuntime 之后。
  if (window.location.hash.startsWith('#/__native_popup__')) {
    root.render(
      <React.StrictMode>
        {/* 弹层窗口没有主窗口的 Provider 树：把面板依赖的上下文补齐（AuthProvider 内部用
            useNavigate，所以套一层 MemoryRouter）。弹层里不做真实导航，MemoryRouter 足够。 */}
        <MemoryRouter initialEntries={['/']}>
          <LanguageProvider>
            <SettingsProvider>
              <OfficialAuthProvider>
                <AuthProvider>
                  <NativePopupHost />
                </AuthProvider>
              </OfficialAuthProvider>
            </SettingsProvider>
          </LanguageProvider>
        </MemoryRouter>
      </React.StrictMode>,
    )
    return
  }

  // 已被独立窗口接走的菜单要赶在首帧之前问清楚：晚一步的话，那个页面会在主窗口里先
  // 挂上再被换成提示——闪的这一下正是两个窗口同时挂着同一页（见 store/menu-windows.ts）。
  await refreshMenuWindows()
  subscribeMenuWindows()

  // P0 自测入口（仅开发态）：在 DevTools 控制台执行 `__testNativeMenu()`，验证原生浮层能
  // 作为独立窗口弹出并回传选择。真机验收时配合已打开的内嵌平台页，确认它浮在网页之上。
  if (import.meta.env.DEV && nativePopupAvailable()) {
    ;(window as unknown as Record<string, unknown>).__testNativeMenu = async () => {
      const id = await openNativePopup({
        kind: 'menu',
        placement: 'bottom-start',
        minWidth: 200,
        anchor: { x: window.screenX + 160, y: window.screenY + 120, width: 0, height: 0 },
        items: [
          { id: 'copy', label: '复制' },
          { id: 'rename', label: '重命名' },
          { id: 'delete', label: '删除', danger: true, separatorBefore: true },
        ],
      })
      console.log('[__testNativeMenu] selected =', id)
      return id
    }
  }

  // 独立窗口共用同一个 bundle，按 hash 分流到不同的根组件：
  // - /#/source-form/<id>：存储源表单（Go 侧 app_settings_window.go 打开），自带极简外壳；
  // - /#/window/<route>：菜单页的独立窗口（Go 侧 app_menu_window.go 打开），复用完整
  //   App，只是窗口变体不同——关闭按钮只关自己，也不去抢主窗口的关窗守卫与全局自动化订阅。
  // 系统设置不是独立窗口，它是主窗口里的普通页面（路由 /settings）。
  //
  // #/window 前缀在这里还原成真实路由：replaceState 既不新增历史记录也不触发 hashchange，
  // HashRouter 于是直接拿到 /library 这类正常路由，地址栏里也不会留下这一层前缀。
  let hash = window.location.hash
  const isSecondaryWindow = hash.startsWith('#/window/')
  if (isSecondaryWindow) {
    hash = `#${hash.slice('#/window'.length)}`
    window.history.replaceState(null, '', hash)
  }

  root.render(
    <React.StrictMode>
      <HashRouter>
        {hash.startsWith('#/source-form/')
          ? <SourceFormWindowApp />
          : <App variant={isSecondaryWindow ? 'secondary' : 'main'} />}
        <React.Suspense fallback={null}>
          <DevAgentation
            appName="Emulsion Desktop"
            useHashLocation
            enableKeyboardShortcuts={false}
          />
        </React.Suspense>
      </HashRouter>
    </React.StrictMode>,
  )
}

void bootstrap()
