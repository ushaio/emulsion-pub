'use client'

/**
 * 原生浮层宿主：由独立原生窗口加载 `#/__native_popup__` 时渲染。
 *
 * 它只做三件事：
 *  1. 向主进程拉取本窗口的 spec（菜单 / 面板）；
 *  2. 渲染内容，量好尺寸后上报（主进程据此 setBounds + show，实现「窗口随内容大小」）；
 *  3. 处理 Esc / 点选 / 关闭，把结果回传，让打开方的 Promise 结算。
 *
 * 为什么必须独立窗口：内嵌平台网页是 WebContentsView（原生合成层），DOM 的 z-index/portal
 * 永远压不过它。独立原生窗口作为 mainWindow 的 owned window，由 OS 合成器保证浮在网页之上。
 */
import { ScrollArea } from '@/components/ui/scroll-area'
import { Fragment, useCallback, useEffect, useRef, useState } from 'react'

import { ThemeAppearance } from '@/contexts/ThemeContext'
import { cn } from '@/lib/utils'
import {
  getNativePopupPanel,
  nativePopupBridge,
  type NativeMenuPopupSpec,
  type NativePanelPopupSpec,
  type NativePopupHostSpec,
} from '@/lib/desktop/native-popup'

export function NativePopupHost() {
  const [spec, setSpec] = useState<NativePopupHostSpec | null>(null)
  const [failed, setFailed] = useState(false)

  // 拉取 spec。
  useEffect(() => {
    const bridge = nativePopupBridge()
    if (!bridge) {
      setFailed(true)
      return
    }
    let alive = true
    bridge
      .getSpec()
      .then((s) => {
        if (!alive) return
        if (s) setSpec(s)
        else setFailed(true)
      })
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
    }
  }, [])

  // 透明宿主：html/body/#root 全透明，让圆角/阴影外的像素真正透出桌面或下方窗口。
  useEffect(() => {
    const html = document.documentElement
    const body = document.body
    const root = document.getElementById('root')
    const prev = {
      htmlBg: html.style.background,
      bodyBg: body.style.background,
      bodyOverflow: body.style.overflow,
      bodyMargin: body.style.margin,
      rootDisplay: root?.style.display ?? '',
      rootHeight: root?.style.height ?? '',
    }
    html.style.background = 'transparent'
    body.style.background = 'transparent'
    body.style.overflow = 'hidden'
    body.style.margin = '0'
    if (root) {
      root.style.display = 'inline-block'
      root.style.height = 'auto'
    }
    return () => {
      html.style.background = prev.htmlBg
      body.style.background = prev.bodyBg
      body.style.overflow = prev.bodyOverflow
      body.style.margin = prev.bodyMargin
      if (root) {
        root.style.display = prev.rootDisplay
        root.style.height = prev.rootHeight
      }
    }
  }, [])

  const close = useCallback(() => nativePopupBridge()?.close(), [])
  const select = useCallback((value: string) => nativePopupBridge()?.select(value), [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        close()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close])

  const measureRef = useSizeReporter(Boolean(spec))

  if (failed || !spec) return null

  return (
    <div ref={measureRef} className="native-popup-root inline-block align-top">
      <ThemeAppearance />
      {spec.kind === 'menu' ? (
        <NativeMenu spec={spec as NativeMenuPopupSpec} onSelect={select} />
      ) : (
        <NativePanelHost spec={spec as NativePanelPopupSpec} onClose={close} />
      )}
    </div>
  )
}

/** 观察内容尺寸并上报主进程（每次变化都重新定位/改窗口大小）。 */
function useSizeReporter(ready: boolean) {
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || !ready) return
    const send = () => {
      const rect = el.getBoundingClientRect()
      const width = Math.ceil(rect.width)
      const height = Math.ceil(rect.height)
      if (width > 0 && height > 0) nativePopupBridge()?.size({ width, height })
    }
    const observer = new ResizeObserver(send)
    observer.observe(el)
    // 字体/样式加载后尺寸可能再变，补两拍。
    const t1 = window.setTimeout(send, 16)
    const t2 = window.setTimeout(send, 120)
    return () => {
      observer.disconnect()
      window.clearTimeout(t1)
      window.clearTimeout(t2)
    }
  }, [ready])
  return ref
}

function NativeMenu({ spec, onSelect }: { spec: NativeMenuPopupSpec; onSelect: (id: string) => void }) {
  const enabledIndexes = spec.items.map((item, index) => ({ item, index })).filter((x) => !x.item.disabled).map((x) => x.index)
  const [active, setActive] = useState<number>(enabledIndexes[0] ?? -1)
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])

  useEffect(() => {
    if (active >= 0) itemRefs.current[active]?.focus()
  }, [active])

  const move = useCallback(
    (delta: number) => {
      if (enabledIndexes.length === 0) return
      const pos = enabledIndexes.indexOf(active)
      const nextPos = pos < 0 ? (delta > 0 ? 0 : enabledIndexes.length - 1) : (pos + delta + enabledIndexes.length) % enabledIndexes.length
      setActive(enabledIndexes[nextPos])
    },
    [active, enabledIndexes],
  )

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        move(1)
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        move(-1)
      } else if (e.key === 'Home') {
        e.preventDefault()
        if (enabledIndexes.length) setActive(enabledIndexes[0])
      } else if (e.key === 'End') {
        e.preventDefault()
        if (enabledIndexes.length) setActive(enabledIndexes[enabledIndexes.length - 1])
      } else if (e.key === 'Enter' || e.key === ' ') {
        const item = spec.items[active]
        if (item && !item.disabled) {
          e.preventDefault()
          onSelect(item.id)
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, enabledIndexes, move, onSelect, spec.items])

  return (
    <ScrollArea
      role="menu"
      aria-orientation="vertical"
      style={{ minWidth: spec.minWidth ? `${spec.minWidth}px` : undefined, maxHeight: spec.maxHeight ? `${spec.maxHeight}px` : undefined }}
      className="cn-menu-translucent overflow-x-hidden rounded-lg border border-border/70 bg-popover text-popover-foreground shadow-xl shadow-black/20 ring-1 ring-foreground/10" contentClassName="p-1"
    >
      {spec.items.map((item, index) => (
        <Fragment key={item.id}>
          {item.separatorBefore && index > 0 ? <div role="separator" className="my-1 h-px bg-border" /> : null}
          <button
            ref={(el) => {
              itemRefs.current[index] = el
            }}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            tabIndex={item.disabled ? -1 : 0}
            onMouseEnter={() => !item.disabled && setActive(index)}
            onClick={() => !item.disabled && onSelect(item.id)}
            className={cn(
              'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-hidden select-none disabled:pointer-events-none disabled:opacity-50',
              item.danger
                ? 'text-destructive focus:bg-destructive/10 focus:text-destructive'
                : 'text-popover-foreground focus:bg-accent focus:text-accent-foreground',
            )}
          >
            {item.label}
          </button>
        </Fragment>
      ))}
    </ScrollArea>
  )
}

function NativePanelHost({ spec, onClose }: { spec: NativePanelPopupSpec; onClose: () => void }) {
  const Component = getNativePopupPanel(spec.componentId)
  if (!Component) {
    return (
      <div className="rounded-lg border border-border bg-popover p-3 text-sm text-muted-foreground shadow-xl">
        未注册的原生浮层面板：{spec.componentId}
      </div>
    )
  }
  return <Component spec={spec} close={onClose} />
}
