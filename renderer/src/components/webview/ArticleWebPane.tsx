'use client'

import { useEffect, useRef } from 'react'

import { embeddedUserAgent } from '@/lib/desktop/embedded-user-agent'
import { webviewPartition, type WebviewElement } from '@/lib/desktop/webview-registry'
import { cn } from '@/lib/utils'

/**
 * 只读文章网页视图：用 DOM 里的 `<webview>` 打开文章链接，效果等同浏览器访问。
 *
 * 微信文章图片是按来源站校验的，在应用里直接 `<img src>` 外链图片会被拦掉（显示空白）；
 * 打开真实文章页则由微信自己发图，所以公众号条目一律用这个视图看。
 *
 * `instanceKey` 决定持久分区（`persist:platform-<key>`），与平台网页共用登录态/缓存。
 */
export function ArticleWebPane({
  url,
  instanceKey,
  className,
  onReady,
}: {
  url: string
  instanceKey: string
  className?: string
  /** dom-ready 后回传 guest 的 webContents.id：主进程按它提取正文、导出 PDF。 */
  onReady?: (webContentsId: number) => void
}) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  // 回调走 ref：父组件每次渲染都传新函数，进 effect 依赖会让 webview 反复重建。
  const onReadyRef = useRef(onReady)
  useEffect(() => {
    onReadyRef.current = onReady
  })

  useEffect(() => {
    const container = containerRef.current
    if (!container || !url) return
    const el = document.createElement('webview') as WebviewElement
    el.setAttribute('partition', webviewPartition(instanceKey))
    // 浏览器 UA：默认 Electron UA 会被微信文章页判成异常环境（见 embedded-user-agent.ts）。
    el.setAttribute('useragent', embeddedUserAgent())
    el.setAttribute('src', url)
    el.setAttribute('style', 'display:flex;width:100%;height:100%;border:0;background:#fff')
    container.appendChild(el)
    el.addEventListener(
      'dom-ready',
      () => {
        const id = el.getWebContentsId ? el.getWebContentsId() : undefined
        if (id != null) onReadyRef.current?.(id)
      },
      { once: true },
    )
    return () => {
      try {
        el.remove()
      } catch {}
    }
  }, [url, instanceKey])

  return <div ref={containerRef} className={cn('size-full bg-white', className)} />
}
