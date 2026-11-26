import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { createPortal } from 'react-dom'
import { Button } from '@/components/ui/button'
import { dialogSurface } from '@/components/ui/dialog-styles'
import { cn } from '@/lib/utils'
import { ScaleIn } from '@/lib/ui/motion-presets'
import type { LocalLibraryCopy } from '@/features/library/local/copy'

export const LOCAL_LIBRARY_GUIDE_SEEN_KEY = 'mo-gallery:local-library:guide-seen'

const TARGET_IDS = [
  'library', 'import', 'nav', 'folders', 'toolbar', 'grid', 'details', 'statusbar', 'guide',
] as const

const HIGHLIGHT_PADDING = 8

interface HighlightRect {
  top: number
  left: number
  width: number
  height: number
}

interface GuideStep {
  anchor: string
  title: string
  body: string
}

interface Props {
  copy: LocalLibraryCopy
  onClose: () => void
}

/** 把高亮目标滚进视野：**只动纵向**，并顺手把祖先里残留的横向偏移清零。
 *
 *  这里刻意不用 scrollIntoView —— 它会连同 overflow:hidden 的祖先一起把目标横向居中
 *  （程序化滚动不受 overflow 限制），于是整个工作台被推出窗口且再也不能滚回原位，
 *  用户看到的现象就是「点开引导后整页往左偏移」。 */
function revealVertically(element: HTMLElement) {
  let scroller: HTMLElement | null = null
  for (let node = element.parentElement; node; node = node.parentElement) {
    const style = window.getComputedStyle(node)
    if ((style.overflowX === 'hidden' || style.overflowX === 'clip') && node.scrollLeft !== 0) node.scrollLeft = 0
    if (!scroller && (style.overflowY === 'auto' || style.overflowY === 'scroll') && node.scrollHeight > node.clientHeight) {
      scroller = node
    }
  }
  if (!scroller) return
  const bounds = element.getBoundingClientRect()
  const viewport = scroller.getBoundingClientRect()
  const delta = bounds.top + bounds.height / 2 - (viewport.top + viewport.height / 2)
  if (Math.abs(delta) < 1) return
  scroller.scrollTo({ top: Math.max(0, scroller.scrollTop + delta), behavior: 'smooth' })
}

export function LocalLibraryGuide({ copy, onClose }: Props) {
  // 目标锚点不存在的步骤直接跳过（例如宿主没有渲染「库名」那一行、右侧详情面板未挂载），
  // 这样引导每一步都指向真实存在的元素，而不是空高亮。锚点全部取不到时退回完整步骤表。
  const [steps] = useState<GuideStep[]>(() => {
    // 步骤表（zh / en 各一份）与锚点表按下标一一对应：两边数量一旦不一致，某一步就会静默
    // 指向别的元素，「锚点不存在就跳过」也救不了这种错位。开发时直接报出来。
    if (import.meta.env.DEV && copy.guide.steps.length !== TARGET_IDS.length) {
      console.warn(
        `[LocalLibraryGuide] 引导步骤数与锚点数不一致：steps=${copy.guide.steps.length} anchors=${TARGET_IDS.length}`,
      )
    }
    const entries: GuideStep[] = []
    TARGET_IDS.forEach((anchor, stepIndex) => {
      const step = copy.guide.steps[stepIndex]
      if (step) entries.push({ anchor, title: step.title, body: step.body })
    })
    const present = entries.filter((entry) => document.querySelector(`[data-local-library-guide="${entry.anchor}"]`))
    return present.length > 0 ? present : entries
  })
  const [index, setIndex] = useState(0)
  const [rect, setRect] = useState<HighlightRect | null>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const total = steps.length
  const step = steps[index]
  const anchor = step?.anchor

  const measure = useCallback(() => {
    const element = anchor ? document.querySelector<HTMLElement>(`[data-local-library-guide="${anchor}"]`) : null
    if (!element) {
      setRect(null)
      return
    }
    const bounds = element.getBoundingClientRect()
    setRect({
      top: bounds.top - HIGHLIGHT_PADDING,
      left: bounds.left - HIGHLIGHT_PADDING,
      width: bounds.width + HIGHLIGHT_PADDING * 2,
      height: bounds.height + HIGHLIGHT_PADDING * 2,
    })
  }, [anchor])

  useLayoutEffect(() => {
    const element = anchor ? document.querySelector<HTMLElement>(`[data-local-library-guide="${anchor}"]`) : null
    if (element) revealVertically(element)
    const raf = requestAnimationFrame(measure)
    // Re-measure after the smooth scroll settles so the highlight follows the final position.
    const settle = window.setTimeout(measure, 450)
    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(settle)
    }
  }, [anchor, measure])

  useEffect(() => {
    const refresh = () => requestAnimationFrame(measure)
    window.addEventListener('resize', refresh)
    window.addEventListener('scroll', refresh, true)
    return () => {
      window.removeEventListener('resize', refresh)
      window.removeEventListener('scroll', refresh, true)
    }
  }, [measure])

  const goNext = useCallback(() => setIndex((current) => Math.min(current + 1, total - 1)), [total])
  const goPrev = useCallback(() => setIndex((current) => Math.max(current - 1, 0)), [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
      else if (event.key === 'ArrowRight') goNext()
      else if (event.key === 'ArrowLeft') goPrev()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [goNext, goPrev, onClose])

  useLayoutEffect(() => {
    const card = cardRef.current
    if (!card) return
    const cardBounds = card.getBoundingClientRect()
    const viewportPadding = 16
    const gap = 14
    let top: number
    let left = rect ? rect.left + rect.width / 2 - cardBounds.width / 2 : (window.innerWidth - cardBounds.width) / 2
    if (rect) {
      top = rect.top + rect.height + gap
      if (top + cardBounds.height > window.innerHeight - viewportPadding) {
        top = rect.top - cardBounds.height - gap
      }
    } else {
      top = (window.innerHeight - cardBounds.height) / 2
    }
    top = Math.max(viewportPadding, Math.min(top, window.innerHeight - cardBounds.height - viewportPadding))
    left = Math.max(viewportPadding, Math.min(left, window.innerWidth - cardBounds.width - viewportPadding))
    card.style.top = `${Math.round(top)}px`
    card.style.left = `${Math.round(left)}px`
  }, [index, rect])

  if (!step) return null

  const isFirst = index === 0
  const isLast = index === total - 1

  // 引导要能罩住窗口标题栏：本组件挂在 `.desktop-window-body`（z-index: 0）里，标题栏是它的
  // 兄弟且 z-index: 10 —— 留在原地时 fixed 遮罩会被标题栏压在下面，而「使用引导」入口已经
  // 移到标题栏里，那一步既高亮不出来、也点不掉。因此和站点连接弹窗、退出确认一样 portal 到
  // body，跳出自建包含块（同一原因的另一次修复见 CHANGELOG「弹窗遮罩」那条）。
  // 说明（刻意不换成 Nova Dialog）：这一层是「挖洞聚光」，遮罩是矩形外扩 9999px 的
  // box-shadow —— 只有它能让被高亮的那一格保持可点、遮罩又不盖住它。Dialog 的遮罩是整屏
  // 一层 opaque 蒙版 + 焦点陷阱，套上来要么把高亮格一起盖住，要么得关掉 modal 让焦点跑掉；
  // 卡片位置还是按 rect 逐帧量出来写进 style 的，交给 Radix 定位会跟这套 follow-focus
  // 逻辑打架。所以下面这段 Escape / ← → 与点空白关闭留在本组件里，行为与原来一致。
  return createPortal(
    <>
      <div className="fixed inset-0 z-[9998]" onClick={onClose} role="presentation" />
      {rect && (
        <div
          className="pointer-events-none fixed z-[9999] transition-all duration-300 ease-out"
          style={{
            top: rect.top,
            left: rect.left,
            width: rect.width,
            height: rect.height,
            borderRadius: 12,
            boxShadow: '0 0 0 9999px color-mix(in srgb, black 55%, transparent)',
          }}
        >
          <div
            className="absolute inset-0 animate-pulse rounded-[10px] motion-reduce:animate-none"
            style={{ boxShadow: '0 0 0 2px var(--background), 0 0 0 3.5px var(--primary)' }}
          />
        </div>
      )}
      <ScaleIn
        ref={cardRef}
        className={cn(dialogSurface, 'fixed z-[10000] w-[340px] max-w-[calc(100vw-32px)] p-5')}
        style={{ top: -9999, left: -9999 }}
        role="dialog"
        aria-modal="true"
        aria-label={copy.guide.label}
      >
        <div className="flex items-center justify-between gap-3">
          <span className="flex items-baseline gap-1.5 text-[10px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
            <span className="text-xs tabular-nums" style={{ color: 'var(--primary)' }}>{index + 1}</span>
            <span aria-hidden="true">/</span>
            <span className="tabular-nums">{total}</span>
          </span>
          <Button variant="outline" size="xs" onClick={onClose} className="text-[11px] text-muted-foreground">
            {copy.guide.skip}
          </Button>
        </div>
        <h3 className="mt-1.5 font-sans text-sm font-semibold">{step.title}</h3>
        <p className="mt-1.5 text-xs leading-5 text-muted-foreground">{step.body}</p>
        <p className="mt-3 text-[10px] text-muted-foreground/70">{copy.guide.hint}</p>
        <div className="mt-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {steps.map((_, dotIndex) => (
              <span
                key={dotIndex}
                className="h-1.5 rounded-full transition-all duration-200"
                style={{ width: dotIndex === index ? 14 : 6, backgroundColor: dotIndex === index ? 'var(--primary)' : 'var(--border)' }}
              />
            ))}
          </div>
          <div className="flex items-center gap-2">
            {!isFirst && (
              <Button variant="outline" size="sm" onClick={goPrev}>
                <ChevronLeft size={13} />{copy.guide.prev}
              </Button>
            )}
            {isLast ? (
              <Button size="sm" onClick={onClose}>
                {copy.guide.finish}
              </Button>
            ) : (
              <Button size="sm" onClick={goNext}>
                {copy.guide.next}<ChevronRight size={13} />
              </Button>
            )}
          </div>
        </div>
      </ScaleIn>
    </>,
    document.body,
  )
}
