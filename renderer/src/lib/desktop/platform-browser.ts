import type { Page } from '@/../bindings/mo-gallery-desktop/platformweb/models'

export interface PlatformBookmark {
  id: string
  page: Page
  root: Page
}

export interface PlatformBrowserSnapshot {
  pages: Page[]
  bookmarks: PlatformBookmark[]
  restore: { kind: 'session' | 'closed'; count: number } | null
}

export interface PlatformBrowserOpenResult {
  pages: Page[]
  page: Page
}

export function platformBrowser() {
  const pane = window.__EMULSION__?.pane
  if (!pane) throw new Error('网页收藏和恢复需要 Electron 桌面应用')
  return pane
}
