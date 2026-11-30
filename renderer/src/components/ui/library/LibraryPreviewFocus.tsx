import { useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import { librarySelectionRects } from '@/lib/library/marquee'
import { nearestLibraryScrollTop } from '@/lib/library/reveal'
import type { LibraryPhotoViewMode } from '@/lib/library/view-modes'
import { useLibraryTileSize } from './zoom'

export function LibraryPreviewFocus<T extends { id: string }>({
  previewId, scopeKey, enabled = true, items, getAspectRatio, viewMode, width, scrollRef, gridRef,
}: {
  previewId?: string
  scopeKey: string
  enabled?: boolean
  items: readonly T[]
  getAspectRatio: (item: T) => number
  viewMode: LibraryPhotoViewMode
  width: number
  scrollRef: RefObject<HTMLElement | null>
  gridRef: RefObject<HTMLElement | null>
}) {
  const lastPreview = useRef<{ id: string; scope: string } | null>(null)
  const tile = useLibraryTileSize()
  const needsPosition = enabled && Boolean(previewId || lastPreview.current?.scope === scopeKey)
  const rectangles = useMemo(() => needsPosition ? librarySelectionRects(items.map(getAspectRatio), viewMode, width, tile) : [], [needsPosition, items, getAspectRatio, viewMode, width, tile])

  useLayoutEffect(() => {
    if (lastPreview.current?.scope !== scopeKey) lastPreview.current = null
    if (!enabled) return
    if (previewId) lastPreview.current = { id: previewId, scope: scopeKey }
    const target = lastPreview.current
    const scroller = scrollRef.current
    const grid = gridRef.current
    if (!target || !scroller || !grid || width <= 0) return
    const index = items.findIndex((item) => item.id === target.id)
    if (index < 0) { lastPreview.current = null; return }
    const rectangle = rectangles[index]
    let frame = 0
    let finished = false
    const resize = new ResizeObserver(() => schedule())
    const mounted = new MutationObserver(() => schedule())
    const stop = () => {
      finished = true
      resize.disconnect()
      mounted.disconnect()
    }
    const place = () => {
      frame = 0
      if (finished || !scroller.getClientRects().length || scroller.clientHeight === 0) return
      const viewport = scroller.getBoundingClientRect()
      const header = scroller.querySelector<HTMLElement>('[data-local-library-count-bar]')
      const inset = header ? Math.max(0, header.getBoundingClientRect().bottom - viewport.top) : 0
      const card = grid.querySelector<HTMLElement>(`[data-library-item-id="${CSS.escape(target.id)}"]`)
      let top: number
      let height: number
      if (card) {
        const bounds = card.getBoundingClientRect()
        top = bounds.top - viewport.top + scroller.scrollTop
        height = bounds.height
      } else {
        const gridStyle = getComputedStyle(grid)
        top = grid.getBoundingClientRect().top - viewport.top + scroller.scrollTop + parseFloat(gridStyle.paddingTop) + rectangle.top
        height = rectangle.height
      }
      const next = nearestLibraryScrollTop(scroller.scrollTop, scroller.clientHeight - 4, top, height, inset + 4)
      if (Math.abs(next - scroller.scrollTop) > 0.5) scroller.scrollTo({ top: next, behavior: 'instant' })
      if (!card) return
      mounted.disconnect()
      if (!previewId) {
        card.focus({ preventScroll: true })
        lastPreview.current = null
        stop()
      }
    }
    const schedule = () => {
      if (!finished && frame === 0) frame = requestAnimationFrame(place)
    }
    resize.observe(scroller)
    mounted.observe(grid, { childList: true, subtree: true })
    schedule()
    return () => {
      stop()
      if (frame) cancelAnimationFrame(frame)
    }
  }, [previewId, scopeKey, enabled, items, rectangles, width, scrollRef, gridRef])

  return null
}
