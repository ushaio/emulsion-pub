import { create } from 'zustand'

/**
 * 「连接站点」弹窗的开关状态。
 *
 * 弹窗本体由标题栏（`DesktopWindowFrame` 的 `DesktopTitleBar`）渲染 —— 那里是它原本的
 * 家（点标题栏 logo 且未连接站点时弹出）。把开关提升到这里，是为了让**任何**需要引导
 * 用户连接站点的地方都能就地打开它，而不是 `navigate('/connect')` 把用户从当前上下文
 * 里拽走：侧栏云服务开关点「自部署」、以及 MO云 下访问自部署专属页面时的解释页。
 *
 * 单实例：全应用只有标题栏那一处按 `open` 渲染弹窗，多个调用点共享同一个开关。
 */
interface ConnectSiteDialogState {
  open: boolean
  openDialog: () => void
  closeDialog: () => void
}

export const useConnectSiteDialog = create<ConnectSiteDialogState>((set) => ({
  open: false,
  openDialog: () => set({ open: true }),
  closeDialog: () => set({ open: false }),
}))
