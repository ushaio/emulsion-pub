'use client'

/**
 * 平台网页版内嵌面板 —— 用 DOM 里的 `<webview partition=...>` 渲染。
 *
 * 为什么从 WebContentsView 换成 <webview>：
 *   WebContentsView 是主进程的原生合成层、不在 DOM 里，永远画在 HTML 之上 —— 于是应用自己的
 *   下拉/弹窗/Popover/Toast 全被网页盖住（z-index 无效）。`<webview>` 是 DOM 元素
 *   （out-of-process iframe），HTML 浮层可以正常浮在它上面；同时它支持 `partition`，每个账号
 *   一个持久分区，多账号登录态隔离与旧实现完全一致（分区名不变，登录态直接复用）。
 *
 * 为什么命令式创建 webview：
 *   父页面每秒轮询页签列表会重渲染。如果让 React 托管 `<webview>`，每次重渲染都会去协调
 *   `src`/`partition` 等属性，稍有不一致就会让 guest 重新加载（表现为「页面时不时刷新」）。
 *   所以这里只在挂载时用 document.createElement 创建一次并 append，之后 React 再渲染也碰不到它，
 *   彻底避免重渲染导致的重载。
 */
import React, { useEffect, useRef } from 'react'

import { AttachPlatformWebView, DetachPlatformWebView, SetPlatformPageTitle } from '@/../bindings/mo-gallery-desktop/app'
import { embeddedUserAgent } from '@/lib/desktop/embedded-user-agent'
import { registerWebview, webviewPartition, type WebviewElement } from '@/lib/desktop/webview-registry'
import { usePlatformWebViews } from '@/store/platform-webviews'

interface PlatformWebPaneProps {
  /** 内嵌网页实例键：账号级 `平台#账号ID`，子页签 `平台#账号ID/page-xxx`。 */
  instanceKey: string
  /** 网页地址（来自 PLATFORM_WEB_URL 或页签 url）。只在创建时使用一次。 */
  url: string
  /** 同账号多页签堆叠时，只有当前页签可见；不可见也保持挂载，切回来不丢状态。 */
  active?: boolean
}

export const PlatformWebPane = React.memo(function PlatformWebPane({ instanceKey, url, active = true }: PlatformWebPaneProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const createdRef = useRef<WebviewElement | null>(null)
  const isChildPage = instanceKey.includes('/page-')

  // 只创建一次：命令式 append <webview>，之后父组件怎么重渲染都不碰它，避免重载。
  useEffect(() => {
    const container = containerRef.current
    if (!container || createdRef.current || !url) return
    const el = document.createElement('webview') as WebviewElement
    // 属性必须在插入 DOM 前设好；partition 尤其要在 src 之前，否则首帧会落到默认会话。
    el.setAttribute('partition', webviewPartition(instanceKey))
    // 同一账号分区里的所有内嵌页共用一条浏览器 UA（理由见 embedded-user-agent.ts）。
    el.setAttribute('useragent', embeddedUserAgent())
    el.setAttribute('src', url)
    el.setAttribute('allowpopups', 'true')
    el.setAttribute('style', 'display:flex;width:100%;height:100%;border:0')
    container.appendChild(el)
    createdRef.current = el
    registerWebview(instanceKey, el)
    // dom-ready 后登记 webContents.id → 账号根键，主进程据此把 window.open 的新标签归到账号下。
    el.addEventListener(
      'dom-ready',
      () => {
        try {
          const id = el.getWebContentsId ? el.getWebContentsId() : undefined
          const bridge = (window as unknown as { __EMULSION__?: { pane?: { registerGuest?: (id: number, key: string) => void } } }).__EMULSION__
          if (id != null && bridge?.pane?.registerGuest) bridge.pane.registerGuest(id, instanceKey.split('/')[0])
        } catch {}
      },
      { once: true },
    )
    // 网页标题变化 → 回写页签列表（本地即时 + 防抖同步到 Go，供轮询与下次启动恢复）。
    let titleTimer = 0
    const onTitle = (event: Event) => {
      const title = String((event as Event & { title?: string }).title || '').trim()
      if (!title) return
      usePlatformWebViews.getState().setPageTitle(instanceKey, title)
      if (titleTimer) window.clearTimeout(titleTimer)
      titleTimer = window.setTimeout(() => {
        void SetPlatformPageTitle(instanceKey, title).catch(() => undefined)
      }, 300)
    }
    el.addEventListener('page-title-updated', onTitle)
    return () => {
      registerWebview(instanceKey, null)
      if (titleTimer) window.clearTimeout(titleTimer)
      el.removeEventListener('page-title-updated', onTitle)
      try {
        el.remove()
      } catch {}
      createdRef.current = null
    }
  }, [instanceKey, url])

  // 记账：让 Go 侧维护「已打开网页」列表与登录检测；原生表面由 main.cjs no-op 掉。
  // 子页签（平台#账号/page-*）由 Go 的 RegisterPlatformChildPage 登记，不能再 Attach，
  // 否则 electronPaneAttach 会把它的 URL 覆盖成平台首页。
  useEffect(() => {
    if (!instanceKey) return
    if (!isChildPage) {
      void AttachPlatformWebView(instanceKey, 0, 0, 0, 0, 1).catch(() => undefined)
    }
    return () => {
      if (!isChildPage) void DetachPlatformWebView(instanceKey).catch(() => undefined)
    }
  }, [instanceKey, isChildPage])

  return <div ref={containerRef} className="absolute inset-0" style={{ display: active ? 'block' : 'none' }} />
})
