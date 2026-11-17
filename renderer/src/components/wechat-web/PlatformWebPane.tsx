'use client'

/**
 * 平台网页版内嵌面板 —— 用 DOM 里的 `<webview partition=...>` 渲染。
 *
 * 为什么从 WebContentsView 换成 <webview>：
 *   WebContentsView 是主进程的原生合成层、不在 DOM 里，永远画在 HTML 之上 —— 于是应用自己
 *   的下拉/弹窗/Popover/Toast 全被网页盖住（z-index 无效）。`<webview>` 是 DOM 元素
 *   （out-of-process iframe），HTML 浮层可以正常浮在它上面；同时它支持 `partition`，每个账号
 *   一个持久分区，多账号登录态隔离与旧实现完全一致（分区名不变，登录态直接复用）。
 *
 * 这里只负责渲染；导航/地址由工具条通过 webview-registry 直接读元素方法。Go 侧的
 * AttachPlatformWebView 仍调用，只为把页签登记进「已打开网页」列表与登录检测，原生表面不再创建
 * （见 electron/main.cjs 的 pane 处理已改为 no-op）。
 */
import React, { useCallback, useEffect } from 'react'

import { AttachPlatformWebView, DetachPlatformWebView } from '@/../bindings/mo-gallery-desktop/app'
import { registerWebview, webviewPartition, type WebviewElement } from '@/lib/desktop/webview-registry'

interface PlatformWebPaneProps {
  /** 内嵌网页实例键：账号级 `平台#账号ID`，子页签 `平台#账号ID/page-xxx`。 */
  instanceKey: string
  /** 网页地址（来自 PLATFORM_WEB_URL 或页签 url）。 */
  url: string
  /** 同账号多页签堆叠时，只有当前页签可见；不可见也保持挂载，切回来不丢状态。 */
  active?: boolean
}

export function PlatformWebPane({ instanceKey, url, active = true }: PlatformWebPaneProps) {
  // 子页签（平台#账号/page-*）由 Go 的 RegisterPlatformChildPage 登记；不能再 Attach，
  // 否则 electronPaneAttach 会把它的 URL 覆盖成平台首页。
  const isChildPage = instanceKey.includes('/page-')

  // 记账：让 Go 侧维护「已打开网页」列表与登录检测；原生表面由 main.cjs no-op 掉。
  useEffect(() => {
    if (!instanceKey) return
    if (!isChildPage) {
      void AttachPlatformWebView(instanceKey, 0, 0, 0, 0, 1).catch(() => undefined)
    }
    return () => {
      registerWebview(instanceKey, null)
      if (!isChildPage) void DetachPlatformWebView(instanceKey).catch(() => undefined)
    }
  }, [instanceKey, isChildPage])

  const setRef = useCallback(
    (el: WebviewElement | null) => {
      registerWebview(instanceKey, el)
      if (!el) return
      // dom-ready 后登记 webContents.id → 账号根键，主进程据此把 window.open 的新标签归到账号下。
      const register = () => {
        try {
          const id = el.getWebContentsId ? el.getWebContentsId() : undefined
          const bridge = (window as unknown as { __EMULSION__?: { pane?: { registerGuest?: (id: number, key: string) => void } } }).__EMULSION__
          if (id != null && bridge?.pane?.registerGuest) bridge.pane.registerGuest(id, instanceKey.split('/')[0])
        } catch {}
      }
      el.addEventListener('dom-ready', register, { once: true })
    },
    [instanceKey],
  )

  return (
    <div className="absolute inset-0" style={{ display: active ? 'block' : 'none' }}>
      {url
        ? React.createElement('webview', {
            // partition 必须排在 src 之前：分区要在导航开始前就确定，否则首帧会落到默认会话。
            partition: webviewPartition(instanceKey),
            src: url,
            ref: setRef,
            allowpopups: true,
            className: 'h-full w-full border-0',
            style: { display: 'flex', width: '100%', height: '100%' },
          } as unknown as Record<string, unknown>)
        : null}
    </div>
  )
}
