'use client'

/**
 * 平台网页版内嵌面板（Windows 原生子 WebView2）。
 *
 * 这里只是一个占位 div：真正的网页由 Go 侧 platformweb 在它上面盖一个原生子窗口。
 * 组件负责把占位区域的 viewport 矩形（CSS px + dpr）传给 Go，并在平台切换/卸载时 attach/detach。
 */
import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { usePlatformWebViews } from '@/store/platform-webviews'
import {
  AttachPlatformWebView,
  DetachPlatformWebView,
  PlatformWebState,
  SetPlatformWebViewVisible,
  UpdatePlatformWebViewBounds,
} from '@/../bindings/mo-gallery-desktop/app'

interface PlatformWebPaneProps {
  /** 内嵌网页实例键：平台级用 slug，账号级用 平台#账号ID（各账号独立 profile）。 */
  instanceKey: string
}

export function PlatformWebPane({ instanceKey }: PlatformWebPaneProps) {
  const areaRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    let attached = false
    let disposed = false
    let raf = 0

    const sync = () => {
      const el = areaRef.current
      if (!el || disposed) return
      const rect = el.getBoundingClientRect()
      if (rect.width < 2 || rect.height < 2) return
      const dpr = window.devicePixelRatio || 1
      const x = Math.round(rect.left)
      const y = Math.round(rect.top)
      const w = Math.round(rect.width)
      const h = Math.round(rect.height)
      if (!attached) {
        attached = true
        const request = usePlatformWebViews.getState().beginAttach(instanceKey)
        void AttachPlatformWebView(instanceKey, x, y, w, h, dpr).then(async () => {
          // Attach 只启动原生异步创建；State 可读取后才标记页面已打开。
          const deadline = Date.now() + 20_000
          while (Date.now() < deadline) {
            if (usePlatformWebViews.getState().pending[instanceKey] !== request) return
            try {
              const state = await PlatformWebState(instanceKey)
              if (state) {
                usePlatformWebViews.getState().finishAttach(instanceKey, request, true)
                return
              }
            } catch {
              // 环境 / 控制器仍在初始化；关窗会撤销 pending，使下一轮退出。
            }
            await new Promise((resolve) => window.setTimeout(resolve, 400))
          }
          usePlatformWebViews.getState().finishAttach(instanceKey, request, false)
        }).catch((cause) => {
          usePlatformWebViews.getState().finishAttach(instanceKey, request, false)
          const message = cause instanceof Error ? cause.message : String(cause)
          toast.error(`内嵌网页初始化失败：${message}`)
        })
      } else {
        void UpdatePlatformWebViewBounds(instanceKey, x, y, w, h, dpr).catch(() => undefined)
      }
    }
    const schedule = () => {
      if (raf) cancelAnimationFrame(raf)
      raf = requestAnimationFrame(sync)
    }

    const observer = new ResizeObserver(schedule)
    if (areaRef.current) observer.observe(areaRef.current)
    window.addEventListener('resize', schedule)
    document.addEventListener('scroll', schedule, true)
    const timer = window.setInterval(schedule, 400)
    schedule()

    return () => {
      disposed = true
      if (raf) cancelAnimationFrame(raf)
      window.clearInterval(timer)
      observer.disconnect()
      window.removeEventListener('resize', schedule)
      document.removeEventListener('scroll', schedule, true)
      // 只隐藏，不销毁：切到别的平台 / 账号再切回来时页面还在原处（多个账号可以同时保持打开）。
      // 真正关闭只有工具条上的 ×（显式调 ClosePlatformWebView）。
      void DetachPlatformWebView(instanceKey).catch(() => undefined)
    }
  }, [instanceKey])

  // 原生子 WebView2 是独立原生表面，会盖住同一窗口里的 HTML 弹窗。只要有 Dialog/AlertDialog
  // 打开的，就临时隐藏内嵌网页；全部关闭后恢复。用 MutationObserver 监听 portal 的挂载/卸载。
  useEffect(() => {
    let visible = true
    let raf = 0
    const compute = () => {
      const modalOpen =
        document.querySelector('[data-slot="dialog-content"], [data-slot="alert-dialog-content"]') !== null
      const want = !modalOpen
      if (want === visible) return
      visible = want
      void SetPlatformWebViewVisible(instanceKey, want).catch(() => undefined)
    }
    const schedule = () => {
      if (raf) cancelAnimationFrame(raf)
      raf = requestAnimationFrame(compute)
    }
    const observer = new MutationObserver(schedule)
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-state'] })
    compute()
    return () => {
      if (raf) cancelAnimationFrame(raf)
      observer.disconnect()
    }
  }, [instanceKey])

  return <div ref={areaRef} className="min-h-0 w-full flex-1 bg-white" />
}
