'use client'

/**
 * 原生浮层面板注册表。
 *
 * 这里把「可以在独立原生窗口里渲染的 React 面板」登记到 native-popup 的注册表。必须由
 * 主窗口与弹层窗口的 bundle 都执行到 —— 在 main.tsx 顶层 import 一次即可（两个窗口共用
 * 同一份模块图，注册一次两边都可见）。
 *
 * 面板在**独立窗口**里渲染，拿不到主窗口的 React Context 树；需要 store 的直接用 zustand
 * store（持久化 + storage 事件已跨窗口同步），需要 Auth 上下文的由 main.tsx 的弹层分支补
 * Provider（见 #/__native_popup__ 的包装）。不要在面板里依赖 useNavigate（弹层窗口没有
 * 真实路由）——需要导航请走跨窗口 IPC。
 */
import { UserPreferencesPanel } from '@/components/layout/UserPreferencesMenu'
import { registerNativePopupPanel } from '@/lib/desktop/native-popup'

registerNativePopupPanel('user-preferences', function UserPreferencesNativePanel({ close }) {
  return <UserPreferencesPanel onClose={close} className="w-[272px]" />
})
