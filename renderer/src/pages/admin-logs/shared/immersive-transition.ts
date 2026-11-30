type SavedStyle = { element: HTMLElement; restore: () => void }
function saveStyle(element: HTMLElement, properties: string[]): SavedStyle {
  const values = properties.map(key => [key, element.style.getPropertyValue(key), element.style.getPropertyPriority(key)])
  return { element, restore: () => { for (const [key, value, priority] of values) element.style.setProperty(key, value, priority) } }
}

export function createImmersiveTransition(frame: HTMLElement, options: {
  ready: Promise<void>
  onFloating: (floating: boolean) => void
  onError: (error: unknown) => void
}) {
  let wanted = false
  let reduced = false
  let disposed = false
  let progress = 0
  let nativeActive = false
  let running: Promise<void> | undefined
  let restoreFrame: (() => void) | undefined
  let chrome: { style: SavedStyle; horizontal: boolean }[] = []
  let scrolls: { element: HTMLElement; anchor: string; top: number; left: number }[] = []
  let scrollLocked = false
  let scrollFrame = 0
  let insets = { left: 0, top: 0, right: 0, bottom: 0 }

  const bridge = () => {
    if (!window.__EMULSION__?.immersive) throw new Error('沉浸窗口需要桌面支持，请重启桌面应用后重试。')
    return window.__EMULSION__.immersive
  }
  const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  const phase = (value: string) => { frame.dataset.immersivePhase = value }
  const restoreAnchors = () => { for (const { element, anchor } of scrolls) element.style.overflowAnchor = anchor }
  const preserveScroll = () => {
    cancelAnimationFrame(scrollFrame)
    if (scrollLocked) return
    restoreAnchors()
    scrolls = Array.from(frame.querySelectorAll<HTMLElement>('.app-scroll-viewport, .milkdown-editor-scroll, .milkdown-editor-source'))
      .map(element => ({ element, anchor: element.style.overflowAnchor, top: element.scrollTop, left: element.scrollLeft }))
    for (const { element } of scrolls) element.style.overflowAnchor = 'none'
    scrollLocked = true
  }
  const restoreScroll = () => {
    cancelAnimationFrame(scrollFrame)
    scrollFrame = requestAnimationFrame(() => {
      for (const { element, top, left } of scrolls) element.scrollTo({ top, left, behavior: 'instant' })
      scrollFrame = requestAnimationFrame(() => { restoreAnchors(); scrollLocked = false })
    })
  }
  const apply = () => {
    for (const [key, value] of Object.entries(insets)) frame.style.setProperty(key, `${value * (1 - progress)}px`)
    for (const { style, horizontal } of chrome) {
      style.element.style.clipPath = horizontal ? `inset(0 ${progress * 100}% 0 0)` : `inset(0 0 ${progress * 100}% 0)`
      style.element.style.opacity = `${1 - progress}`
    }
    frame.dataset.immersiveProgress = String(progress)
  }
  const prepareLayout = () => {
    const rect = frame.getBoundingClientRect()
    insets = { left: rect.left, top: rect.top, right: Math.max(0, innerWidth - rect.right), bottom: Math.max(0, innerHeight - rect.bottom) }
    restoreFrame = saveStyle(frame, ['position', 'z-index', 'left', 'top', 'right', 'bottom', 'width', 'height']).restore
    chrome = Array.from(frame.closest('.integrated-window-frame')!.querySelectorAll<HTMLElement>('.desktop-title-bar, .desktop-sidebar, [data-article-page-header], [data-ai-dock]'))
      .filter(element => element.getClientRects().length > 0)
      .map(element => {
        const style = saveStyle(element, ['clip-path', 'opacity', 'transition'])
        element.style.transition = 'none'
        return { style, horizontal: element.matches('.desktop-sidebar, [data-ai-dock]') }
      })
    Object.assign(frame.style, { position: 'fixed', zIndex: '45', width: 'auto', height: 'auto' })
    options.onFloating(true)
    apply()
  }
  const resetLayout = () => {
    restoreFrame?.()
    restoreFrame = undefined
    for (const { style } of chrome) style.restore()
    chrome = []
    progress = 0
    if (!disposed) options.onFloating(false)
    restoreScroll()
    phase('idle')
    delete frame.dataset.immersiveProgress
  }
  const leaveFullscreen = async () => {
    phase('leaving-fullscreen')
    await bridge().exit()
    nativeActive = false
    await nextFrame()
    await nextFrame()
  }
  const run = async () => {
    try {
      await options.ready
      while (!disposed) {
        if (!restoreFrame) {
          if (!wanted) break
          preserveScroll()
          prepareLayout()
        }
        preserveScroll()
        if (!wanted && nativeActive) await leaveFullscreen()
        if (disposed) break
        const target = wanted ? 1 : 0
        const from = progress
        const duration = reduced ? 0 : 320 * Math.abs(target - from)
        const started = performance.now()
        phase('animating')
        while (progress !== target && wanted === Boolean(target) && !disposed) {
          if (duration) await nextFrame()
          if (disposed || wanted !== Boolean(target)) break
          const fraction = duration ? Math.min(1, (performance.now() - started) / duration) : 1
          progress = from + (target - from) * fraction
          apply()
        }
        if (disposed) break
        if (wanted !== Boolean(target)) continue
        if (target && !nativeActive) {
          await nextFrame()
          if (disposed || !wanted) continue
          phase('entering-fullscreen')
          nativeActive = true
          await bridge().enter()
        } else if (!target) resetLayout()
        if (disposed) break
        if (wanted !== Boolean(target)) continue
        restoreScroll()
        phase('idle')
        break
      }
    } catch (error) {
      wanted = false
      options.onError(error)
      if (nativeActive) {
        try { await leaveFullscreen() } catch (restoreError) { options.onError(restoreError) }
      }
      resetLayout()
    } finally {
      if (disposed && nativeActive) {
        try { await leaveFullscreen() } catch (error) { options.onError(error) }
      }
    }
  }
  const start = () => {
    if (!running) running = run().finally(() => { running = undefined })
  }
  return {
    request(value: boolean, reduceMotion: boolean) {
      wanted = value
      reduced = reduceMotion
      start()
    },
    async dispose() {
      disposed = true
      start()
      await running
      resetLayout()
      cancelAnimationFrame(scrollFrame)
      restoreAnchors()
    },
  }
}
