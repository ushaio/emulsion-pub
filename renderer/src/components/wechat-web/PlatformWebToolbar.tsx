'use client'

/**
 * 内嵌平台网页的浏览器式工具条（后退 / 前进 / 刷新 + 只读地址栏 + 平台工具）。
 *
 * 真正的网页是 Go 侧 platformweb 盖在 PlatformWebPane 上的原生子 WebView2，
 * 前端只能通过 App 绑定读取地址/前进后退可用性并下发导航。地址栏是只读文本，
 * 不做输入（网页地址以平台为准，改地址没有意义）。
 *
 * **位置在窗口标题栏中间**：页面用 portal 把本组件投进 `DesktopTitleBar` 的
 * `[data-title-bar-center-slot]`（见 `pages/OpsAccountPage.tsx`），与浏览器「地址栏长在
 * 窗框上」同一套心智。因此这里有两条形态约束：
 * 1. 只画控件、不自带底色与下边框（标题栏自己就是那条横条），也不做横向对齐校正 ——
 *    槽位自己居中，不再需要量左右内边距去凑内容区的左边线；
 * 2. 根节点必须 `window-no-drag`：标题栏整条是窗口拖拽区，控件得从拖拽区里跳出来，
 *    否则后退 / 刷新点不动、还会变成拖窗口。
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, Lock, RotateCw } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { captureTaskTerminal, usePlatformCapture } from '@/store/platform-capture'
import { usePreferences } from '@/store/preferences'
import { cn } from '@/lib/utils'
import { PlatformWebNav, PlatformWebState } from '@/../bindings/mo-gallery-desktop/app'
import { getWebview } from '@/lib/desktop/webview-registry'

type NavAction = 'back' | 'forward' | 'reload'

interface PlatformWebToolbarProps {
  /** 内嵌网页实例键：平台级用 slug，账号级用 `平台#账号ID`（各账号独立 profile）。 */
  instanceKey: string
  /** 工具条最左/最右附加内容（关闭按钮、平台与账号名、信息更新/退出账号）。 */
  leading?: ReactNode
  trailing?: ReactNode
}

export function PlatformWebToolbar({ instanceKey, leading, trailing }: PlatformWebToolbarProps) {
  const captureEnabled = usePlatformCapture((state) => state.enabled)
  const captureChanging = usePlatformCapture((state) => state.changing)
  const setCaptureEnabled = usePlatformCapture((state) => state.setEnabled)
  const captureTasks = usePlatformCapture((state) => state.tasks)
  const language = usePreferences((state) => state.language)
  const activeTasks = captureTasks.filter((task) => !captureTaskTerminal(task.state))
  const en = language === 'en'
  useEffect(() => { if (captureEnabled) void setCaptureEnabled(true) }, [language])
  const [url, setUrl] = useState('')
  const [canBack, setCanBack] = useState(false)
  const [canForward, setCanForward] = useState(false)
  const [navBusy, setNavBusy] = useState(false)

  const refresh = useCallback(async () => {
    // 优先直接读 <webview> 元素：地址/前进后退都是实时值（旧 WebContentsView 的
    // PlatformWebState 在 Electron 里拿不到 canBack/canForward）。元素还没就绪时回退 Go。
    const el = getWebview(instanceKey)
    if (el) {
      try {
        setUrl(el.getURL() || '')
        setCanBack(el.canGoBack())
        setCanForward(el.canGoForward())
        return
      } catch {
        // 元素尚未 dom-ready：忽略，下个 tick 再读。
      }
    }
    try {
      const state = await PlatformWebState(instanceKey)
      if (state) {
        setUrl(state.url)
        setCanBack(state.canBack)
        setCanForward(state.canForward)
      }
    } catch {
      // 网页尚未就绪（初始化中 / 失败）时忽略，保持上一状态。
    }
  }, [instanceKey])

  useEffect(() => {
    setUrl('')
    setCanBack(false)
    setCanForward(false)
    void refresh()
    const timer = window.setInterval(() => void refresh(), 700)
    return () => window.clearInterval(timer)
  }, [refresh])

  const nav = async (action: NavAction) => {
    setNavBusy(true)
    try {
      const el = getWebview(instanceKey)
      if (el) {
        if (action === 'back') el.goBack()
        else if (action === 'forward') el.goForward()
        else el.reload()
      } else {
        await PlatformWebNav(instanceKey, action)
      }
    } catch {
      // 导航失败由状态轮询反映，不额外弹错。
    } finally {
      setNavBusy(false)
      window.setTimeout(() => void refresh(), 150)
    }
  }

  return (
    <div
      className="window-no-drag flex min-w-0 flex-1 items-center gap-0.5"
      // 双击标题栏 = 最大化 / 还原（DesktopTitleBar 的 onDoubleClick）。工具条落在那条栏里，
      // 双击地址栏选词不该顺带把窗口弹成最大化，所以在这一层截住事件。
      onDoubleClick={(event) => event.stopPropagation()}
    >
      {leading}
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="后退"
        title="后退"
        disabled={!canBack || navBusy}
        onClick={() => void nav('back')}
      >
        <ArrowLeft className="size-4" />
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="前进"
        title="前进"
        disabled={!canForward || navBusy}
        onClick={() => void nav('forward')}
      >
        <ArrowRight className="size-4" />
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="刷新"
        title="刷新"
        disabled={navBusy}
        onClick={() => void nav('reload')}
      >
        <RotateCw className={cn('size-4', navBusy && 'animate-spin')} />
      </Button>

      {/* 只读地址栏：用 div 而非 input，从根上禁止输入 */}
      <div
        className="mx-1 flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border bg-background px-2 text-xs text-muted-foreground"
        title={url || '网页地址'}
        aria-label="网页地址（只读）"
      >
        <Lock className="size-3.5 shrink-0 opacity-70" aria-hidden />
        <span className="truncate select-text">{url || '网页地址'}</span>
      </div>

      <label className="mx-1 flex shrink-0 items-center gap-1.5 text-label" title={en ? 'Hover over media and select Capture. Native right-click capture is also available.' : '开启后悬停图片、音频或视频，点击采集；原生右键菜单也保留采集入口'}>
        <Switch size="sm" checked={captureEnabled} disabled={captureChanging} onCheckedChange={(enabled) => void setCaptureEnabled(enabled)} aria-label={en ? 'Capture mode' : '采集模式'} />
        {en ? 'Capture' : '采集'}
      </label>
      {activeTasks.length > 0 && (
        <span className="shrink-0 text-label text-muted-foreground" role="status" aria-live="polite" title={en ? 'Progress and cancel are available in notifications' : '进度与取消操作见通知'}>
          {activeTasks.length}
        </span>
      )}
      {trailing}
    </div>
  )
}
