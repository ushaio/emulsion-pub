import { create } from 'zustand'
import type { Page } from '@/../bindings/mo-gallery-desktop/platformweb/models'

/**
 * 原生页签列表的 UI 镜像，不持久化到磁盘。ListPlatformWebPages 是完整清单的权威，
 * 事件通知后回源、轮询同步标题。切换只隐藏实例；关闭、退出和删除移除。
 * attach 用序号避免旧请求的完成覆盖后续关闭 / 重新打开的状态。
 */
interface PlatformWebViewsState {
  pages: Page[]
  setPages: (pages: Page[]) => void
  /** Electron：把 <webview> 的真实标题回写到页签列表（不必等 Go 轮询）。 */
  setPageTitle: (key: string, title: string) => void
  openKeys: string[]
  pending: Record<string, number>
  nextRequest: number
  beginAttach: (key: string) => number
  finishAttach: (key: string, request: number, success: boolean) => void
  markClosed: (key: string) => void
}

export const usePlatformWebViews = create<PlatformWebViewsState>((set) => ({
  pages: [],
  setPages: (pages) => set({ pages, openKeys: pages.filter((page) => page.ready).map((page) => page.key) }),
  setPageTitle: (key, title) => set((state) => {
    const next = String(title || '').trim()
    if (!next) return state
    const index = state.pages.findIndex((page) => page.key === key)
    if (index < 0) return state
    const current = state.pages[index]
    if (current.title === next) return state
    const pages = state.pages.slice()
    pages[index] = { ...current, title: next } as Page
    return { pages }
  }),
  openKeys: [],
  pending: {},
  nextRequest: 0,
  beginAttach: (key) => {
    let request = 0
    set((state) => {
      request = state.nextRequest + 1
      return { nextRequest: request, pending: { ...state.pending, [key]: request } }
    })
    return request
  },
  finishAttach: (key, request, success) => set((state) => {
    if (state.pending[key] !== request) return state
    const pending = { ...state.pending }
    delete pending[key]
    const openKeys = success
      ? state.openKeys.includes(key) ? state.openKeys : [...state.openKeys, key]
      : state.openKeys.filter((item) => item !== key)
    return { pending, openKeys }
  }),
  markClosed: (key) => set((state) => {
    const pending = { ...state.pending }
    const closed = new Set([key, ...state.pages.filter((page) => page.accountKey === key).map((page) => page.key)])
    for (const item of closed) delete pending[item]
    return { pending, openKeys: state.openKeys.filter((item) => !closed.has(item)), pages: state.pages.filter((page) => !closed.has(page.key)) }
  }),
}))
