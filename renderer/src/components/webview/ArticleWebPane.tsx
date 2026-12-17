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
  const createdRef = useRef<{ element: WebviewElement; url: string; instanceKey: string } | null>(null)
  // 回调走 ref：父组件每次渲染都传新函数，进 effect 依赖会让 webview 反复重建。
  const onReadyRef = useRef(onReady)
  useEffect(() => {
    onReadyRef.current = onReady
  })

  useEffect(() => {
    const container = containerRef.current
    if (!container || !url) return
    if (createdRef.current && (createdRef.current.url !== url || createdRef.current.instanceKey !== instanceKey)) {
      createdRef.current.element.remove()
      createdRef.current = null
    }
    if (!createdRef.current) {
      const element = document.createElement('webview') as WebviewElement
      element.setAttribute('partition', webviewPartition(instanceKey))
      element.setAttribute('useragent', embeddedUserAgent())
      element.setAttribute('src', url)
      element.setAttribute('style', 'display:flex;width:100%;height:100%;border:0;background:#fff')
      container.appendChild(element)
      createdRef.current = { element, url, instanceKey }
    }
    const el = createdRef.current.element
    const onDomReady = () => {
      try {
        const id = el.getWebContentsId ? el.getWebContentsId() : undefined
        if (id != null) {
          window.__EMULSION__?.platformCapture?.trackGuest?.(id, instanceKey, 'article')
          onReadyRef.current?.(id)
        }
      } catch {}
    }
    el.addEventListener('dom-ready', onDomReady)
    onDomReady()
    return () => {
      el.removeEventListener('dom-ready', onDomReady)
    }
  }, [url, instanceKey])

  return <div ref={containerRef} className={cn('size-full bg-white', className)} />
}
