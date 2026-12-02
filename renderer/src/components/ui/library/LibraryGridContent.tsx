import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react'
import { flushSync } from 'react-dom'
import Muuri from 'muuri'
import { cn } from '@/lib/utils'
import { observeLayoutSize } from '@/lib/ui/observe-layout-size'

function measureGridItems(grid: HTMLElement) {
  const origin = grid.getBoundingClientRect()
  return new Map(Array.from(grid.querySelectorAll<HTMLElement>('[data-library-item-id]'), element => {
    const rect = element.getBoundingClientRect()
    return [element.dataset.libraryItemId!, {
      element, x: rect.x - origin.x, y: rect.y - origin.y, width: rect.width, height: rect.height,
    }] as const
  }))
}

type GridItems = ReturnType<typeof measureGridItems>
type TileOffset = { element: HTMLElement; x: number; y: number; scaleX: number; scaleY: number }

function tileOffsets(before: GridItems, after: GridItems) {
  const tiles: TileOffset[] = []
  for (const [id, item] of after) {
    const old = before.get(id)
    if (!old || Math.min(old.width, old.height, item.width, item.height) <= 0) continue
    if (Math.max(Math.abs(old.x - item.x), Math.abs(old.y - item.y), Math.abs(old.width - item.width), Math.abs(old.height - item.height)) < 0.05) continue
    tiles.push({ element: item.element, x: old.x - item.x, y: old.y - item.y,
      scaleX: old.width / item.width - 1, scaleY: old.height / item.height - 1 })
  }
  return tiles
}

function tileTransform(tile: TileOffset, remaining: number) {
  return `translate(${tile.x * remaining}px, ${tile.y * remaining}px) scale(${1 + tile.scaleX * remaining}, ${1 + tile.scaleY * remaining})`
}

type GridResize = {
  source: HTMLElement
  fromWidth: number
  toWidth: number
  tiles: TileOffset[]
}

export function LibraryGridContent({ className, ...props }: ComponentProps<'div'>) {
  return <div {...props} className={cn('library-grid-content', className)} />
}

export function useLibraryGridWidth() {
  const gridRef = useRef<HTMLDivElement>(null)
  const [gridWidth, setGridWidth] = useState(0)
  const resize = useRef<GridResize | null>(null)

  useLayoutEffect(() => {
    const grid = gridRef.current
    if (!grid || gridWidth <= 0) return
    grid.style.setProperty('--library-grid-width', `${gridWidth}px`)
  }, [gridWidth])

  useLayoutEffect(() => {
    const element = gridRef.current
    if (!element) return
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const style = window.getComputedStyle(element)
    const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
    const readWidth = () => element.getBoundingClientRect().width - padding
    let measuredWidth = readWidth()
    let resizeTimer = 0
    let layoutWidth = measuredWidth
    const animators = new Map<HTMLElement, InstanceType<typeof Muuri.Animator>>()
    const stopTile = (tile: HTMLElement) => {
      animators.get(tile)?.destroy()
      animators.delete(tile)
      tile.style.removeProperty('transform')
      tile.style.removeProperty('transform-origin')
    }
    let cancelFrame = 0
    const stopWindowResize = () => {
      window.clearTimeout(resizeTimer)
      resizeTimer = 0
      for (const tile of animators.keys()) stopTile(tile)
    }
    const reflowWindow = () => {
      resizeTimer = 0
      const width = readWidth()
      if (width <= 0 || resize.current || Math.abs(layoutWidth - width) < 0.01) return
      const before = reducedMotion.matches ? null : measureGridItems(element)
      for (const tile of animators.keys()) stopTile(tile)
      layoutWidth = width
      flushSync(() => setGridWidth(width))
      if (!before) return
      for (const tile of tileOffsets(before, measureGridItems(element))) {
        const animator = new Muuri.Animator(tile.element)
        animators.set(tile.element, animator)
        tile.element.style.transformOrigin = 'top left'
        animator.start({ transform: tileTransform(tile, 1) }, { transform: 'none' }, {
          duration: Muuri.defaultOptions.layoutDuration, easing: Muuri.defaultOptions.layoutEasing,
          onFinish: () => stopTile(tile.element),
        })
      }
    }
    const clearResize = () => {
      if (cancelFrame) cancelAnimationFrame(cancelFrame)
      cancelFrame = 0
      for (const tile of resize.current?.tiles ?? []) {
        tile.element.style.removeProperty('transform')
        tile.element.style.removeProperty('transform-origin')
      }
      resize.current = null
    }
    const onWindowResize = () => {
      window.clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(reflowWindow, Number(Muuri.defaultOptions.layoutOnResize))
    }
    const updateWidth = (width: number) => {
      if (width <= 0) {
        stopWindowResize()
        measuredWidth = 0
        return
      }
      measuredWidth = width
      const current = resize.current
      if (current) {
        const progress = Math.max(0, Math.min(1, (width - current.fromWidth) / (current.toWidth - current.fromWidth)))
        const remaining = 1 - progress
        for (const tile of current.tiles) {
          tile.element.style.transform = tileTransform(tile, remaining)
        }
      } else if (!resizeTimer) {
        layoutWidth = width
        setGridWidth(previous => Math.abs(previous - width) < 0.01 ? previous : width)
      }
    }
    const onTransitionRun = (event: TransitionEvent) => {
      const source = event.target
      if (event.propertyName !== 'width' || !(source instanceof HTMLElement) || !source.hasAttribute('data-library-resize-source') || reducedMotion.matches
        || !source.parentElement?.contains(element) || element.contains(source) || !element.getClientRects().length) return
      const transition = source.getAnimations().find(animation => animation instanceof CSSTransition && animation.transitionProperty === 'width')
      const frames = (transition?.effect as KeyframeEffect | null)?.getKeyframes()
      const targetWidth = Number.parseFloat(String(frames?.at(-1)?.width))
      if (!Number.isFinite(targetWidth)) return
      const fromWidth = measuredWidth
      const direction = source.contains(element) ? 1 : -1
      const toWidth = readWidth() + direction * (targetWidth - source.getBoundingClientRect().width)
      if (toWidth <= 0 || Math.abs(toWidth - fromWidth) < 0.5) return
      const items = measureGridItems(element)
      stopWindowResize()
      clearResize()
      const current: GridResize = { source, fromWidth, toWidth, tiles: [] }
      resize.current = current
      flushSync(() => setGridWidth(toWidth))
      current.tiles = tileOffsets(items, measureGridItems(element))
      for (const tile of current.tiles) tile.element.style.transformOrigin = 'top left'
      updateWidth(readWidth())
    }
    const finishResize = () => {
      stopWindowResize()
      clearResize()
      updateWidth(readWidth())
    }
    const onTransitionFinish = (event: TransitionEvent) => {
      if (event.propertyName !== 'width' || event.target !== resize.current?.source) return
      if (event.type === 'transitioncancel') cancelFrame = requestAnimationFrame(finishResize)
      else finishResize()
    }
    updateWidth(readWidth())
    const stopObserving = observeLayoutSize(element, entry => updateWidth(entry.contentRect.width))
    window.addEventListener('resize', onWindowResize)
    document.addEventListener('transitionrun', onTransitionRun, true)
    document.addEventListener('transitionend', onTransitionFinish, true)
    document.addEventListener('transitioncancel', onTransitionFinish, true)
    reducedMotion.addEventListener('change', finishResize)
    return () => {
      stopObserving()
      window.removeEventListener('resize', onWindowResize)
      document.removeEventListener('transitionrun', onTransitionRun, true)
      document.removeEventListener('transitionend', onTransitionFinish, true)
      document.removeEventListener('transitioncancel', onTransitionFinish, true)
      reducedMotion.removeEventListener('change', finishResize)
      stopWindowResize()
      clearResize()
    }
  }, [])

  return { gridRef, gridWidth }
}
