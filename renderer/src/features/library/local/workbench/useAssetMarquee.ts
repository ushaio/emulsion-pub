import { useLayoutEffect, useRef, useState, type RefObject, type MouseEvent as ReactMouseEvent } from 'react'
import Selecto from 'selecto'
import { combineMarqueeSelection, createMarqueeHitTest, type SelectionRect } from '@/lib/library/marquee'
import { subscribeLibraryTileSize } from '@/components/ui/library/zoom'
import './asset-marquee.css'

interface Options {
  rootRef: RefObject<HTMLDivElement | null>
  viewportRef: RefObject<HTMLDivElement | null>
  gridRef: RefObject<HTMLDivElement | null>
  enabled: boolean
  layoutKey: string
  ids: string[]
  selectableIds?: string[]
  selectedIds: string[]
  getRects: () => SelectionRect[]
  onChange?: (ids: string[]) => void
  onActiveChange?: (active: boolean) => void
}

export function useAssetMarquee(options: Options) {
  const latest = useRef(options)
  latest.current = options
  const suppressClick = useRef(false)
  const [generation, setGeneration] = useState(0)
  const [draftIds, setDraftIds] = useState<string[] | null>(null)
  const { rootRef, viewportRef, gridRef, enabled, layoutKey, ids, selectableIds } = options

  useLayoutEffect(() => {
    const root = rootRef.current
    const viewport = viewportRef.current
    const grid = gridRef.current
    if (!enabled || !root || !viewport || !grid) return
    let frame = 0
    let pendingRect: SelectionRect | null = null
    const isCurrent = () => latest.current.enabled && latest.current.layoutKey === layoutKey && latest.current.ids === ids && latest.current.selectableIds === selectableIds
    let gesture: { base: string[]; locked: string[]; hitTest: (rect: SelectionRect) => string[]; left: number; top: number; mode: 'replace' | 'add' | 'toggle'; moved: boolean; last: string[] } | null = null
    const flush = () => {
      frame = 0
      if (!gesture || !pendingRect || !isCurrent()) return
      const rect = { ...pendingRect, left: pendingRect.left - gesture.left + viewport.scrollLeft, top: pendingRect.top - gesture.top + viewport.scrollTop }
      pendingRect = null
      const hits = gesture.hitTest(rect)
      const next = [...combineMarqueeSelection(gesture.base, hits, gesture.mode), ...gesture.locked]
      if (next.length !== gesture.last.length || next.some((id, index) => id !== gesture!.last[index])) {
        gesture.last = next
        setDraftIds(next)
      }
    }
    const clearFrame = () => {
      if (frame) cancelAnimationFrame(frame)
      frame = 0
    }
    const selecto = new Selecto({
      container: root, rootContainer: root, dragContainer: viewport, selectableTargets: [],
      selectByClick: false, preventDefault: true, checkInput: true,
      preventClickEventOnDrag: true, className: 'library-asset-marquee',
      boundContainer: { element: viewport, top: false, bottom: false },
      scrollOptions: { container: viewport, threshold: 32, throttleTime: 16, getScrollPosition: () => [viewport.scrollLeft, viewport.scrollTop] },
      dragCondition: event => {
        const input = event.inputEvent as MouseEvent
        const target = input.target
        suppressClick.current = false
        return input.type === 'mousedown' && input.button === 0 && !input.altKey && target instanceof Element
          && (grid.contains(target) || target === viewport)
          && !target.closest('button, a, input, textarea, select, [contenteditable="true"], [data-slot="scroll-area-scrollbar"], [data-local-library-count-bar]')
      },
    })
    selecto.on('dragStart', event => {
      const input = event.inputEvent as MouseEvent
      const current = latest.current
      const bounds = grid.getBoundingClientRect()
      const style = getComputedStyle(grid)
      const allowed = new Set(current.selectableIds ?? current.ids)
      gesture = {
        base: current.selectedIds.filter(id => allowed.has(id)), locked: current.selectedIds.filter(id => !allowed.has(id)),
        hitTest: createMarqueeHitTest(current.ids, current.getRects(), current.selectableIds),
        left: bounds.left + viewport.scrollLeft + parseFloat(style.paddingLeft),
        top: bounds.top + viewport.scrollTop + parseFloat(style.paddingTop),
        mode: input.ctrlKey || input.metaKey ? 'toggle' : input.shiftKey ? 'add' : 'replace', moved: false, last: [...current.selectedIds],
      }
    })
    selecto.on('drag', event => {
      if (!gesture || (!gesture.moved && Math.hypot(event.distX, event.distY) < 4)) return
      if (!gesture.moved) {
        gesture.moved = true
        setDraftIds(gesture.last)
        latest.current.onActiveChange?.(true)
      }
      suppressClick.current = true
      pendingRect = { left: event.rect.left, top: event.rect.top, width: event.rect.width, height: event.rect.height }
      if (!frame) frame = requestAnimationFrame(flush)
    })
    selecto.on('scroll', event => viewport.scrollBy(event.direction[0] * 24, event.direction[1] * 24))
    selecto.on('dragEnd', () => {
      clearFrame()
      flush()
      const completed = gesture
      gesture = null
      pendingRect = null
      setDraftIds(null)
      if (completed?.moved) {
        latest.current.onActiveChange?.(false)
        if (isCurrent()) latest.current.onChange?.(completed.last)
      }
    })
    const cancel = () => {
      if (!gesture) return
      const moved = gesture.moved
      gesture = null
      pendingRect = null
      clearFrame()
      setDraftIds(null)
      if (moved) latest.current.onActiveChange?.(false)
      setGeneration(value => value + 1)
    }
    const keyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !gesture) return
      event.preventDefault()
      event.stopImmediatePropagation()
      cancel()
    }
    const scroll = () => selecto.checkScroll()
    const unsubscribeZoom = subscribeLibraryTileSize(cancel)
    window.addEventListener('keydown', keyDown, true)
    window.addEventListener('blur', cancel)
    viewport.addEventListener('scroll', scroll, { passive: true })
    return () => {
      const moved = gesture?.moved
      gesture = null
      clearFrame()
      selecto.destroy()
      setDraftIds(null)
      if (moved) latest.current.onActiveChange?.(false)
      window.removeEventListener('keydown', keyDown, true)
      window.removeEventListener('blur', cancel)
      viewport.removeEventListener('scroll', scroll)
      unsubscribeZoom()
    }
  }, [rootRef, viewportRef, gridRef, enabled, layoutKey, ids, selectableIds, generation])

  const captureClick = (event: ReactMouseEvent) => {
    if (!suppressClick.current) return
    suppressClick.current = false
    event.preventDefault()
    event.stopPropagation()
  }
  return { captureClick, draftIds }
}
