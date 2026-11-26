import { create } from 'zustand'
import { platformBrowser, type PlatformBrowserSnapshot } from '@/lib/desktop/platform-browser'

interface PlatformBrowserState {
  snapshot: PlatformBrowserSnapshot
  loaded: boolean
  busy: boolean
  receive: (snapshot: PlatformBrowserSnapshot) => void
  load: () => Promise<void>
  run: <T>(action: () => Promise<T>) => Promise<T>
}

export const usePlatformBrowser = create<PlatformBrowserState>((set, get) => ({
  snapshot: { pages: [], bookmarks: [], restore: null },
  loaded: false,
  busy: false,
  receive: (snapshot) => set({ snapshot, loaded: true }),
  load: async () => get().receive(await platformBrowser().library()),
  run: async (action) => {
    if (get().busy) throw new Error('正在处理网页，请稍候')
    set({ busy: true })
    try { return await action() } finally { set({ busy: false }) }
  },
}))
