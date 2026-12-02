import { Children, useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import Muuri, { type LayoutFunction } from 'muuri'
import './muuri-grid.css'

const layoutRows: LayoutFunction = (grid, id, items, _width, _height, done) => {
  const style = getComputedStyle(grid.getElement())
  const tracks = style.gridTemplateColumns.split(' ').map(parseFloat)
  const gap = parseFloat(style.columnGap)
  const slots: number[] = []
  let x = 0
  let y = 0
  let rowHeight = 0
  for (const [index, item] of items.entries()) {
    const column = index % tracks.length
    if (column === 0 && index > 0) {
      y += rowHeight + gap
      x = 0
      rowHeight = 0
    }
    slots.push(x, y)
    x += tracks[column] + gap
    rowHeight = Math.max(rowHeight, item.getHeight())
  }
  done({ id, items, slots, styles: { height: `${y + rowHeight}px` } })
}

export function MuuriGrid({ children, minItemWidth, gap = 16 }: {
  children: ReactElement | ReactElement[]
  minItemWidth: number
  gap?: number
}) {
  const root = useRef<HTMLDivElement>(null)
  const sync = useRef<() => void>(null)
  const [reduceMotion, setReduceMotion] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)

  useLayoutEffect(() => {
    const element = root.current!
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const grid = new Muuri(element, {
      items: [], layoutOnInit: false, layout: layoutRows,
      layoutDuration: reduceMotion ? 0 : Muuri.defaultOptions.layoutDuration,
      visibleStyles: {}, hiddenStyles: {},
    })
    let laidOut = false
    let width = -1
    let windowResizing = false
    const onWindowResize = () => { windowResizing = true }
    grid.on('layoutStart', () => {
      windowResizing = false
      width = element.getBoundingClientRect().width
    })
    const layout = () => {
      if (windowResizing || !element.clientWidth) return
      grid.refreshItems().layout(!laidOut || reduceMotion)
      laidOut = true
    }
    const observer = new ResizeObserver(entries => {
      const changed = entries.some(entry => {
        if (entry.target === element) return entry.contentRect.width !== width
        const item = grid.getItem(entry.target as HTMLElement)
        const box = entry.borderBoxSize[0]
        return item && (Math.abs(item.getWidth() - box.inlineSize) > 0.05 || Math.abs(item.getHeight() - box.blockSize) > 0.05)
      })
      if (changed) layout()
    })
    observer.observe(element)
    sync.current = () => {
      const nodes = Array.from(element.children) as HTMLElement[]
      const removed = grid.getItems().filter(item => item.getElement()!.parentElement !== element)
      for (const item of removed) observer.unobserve(item.getElement()!)
      if (removed.length) grid.remove(removed, { layout: false })
      const added = nodes.filter(node => !grid.getItem(node))
      if (added.length) grid.add(added, { layout: false })
      for (const node of added) observer.observe(node)
      const ordered = grid.getItems(nodes)
      const current = grid.getItems()
      if (ordered.some((item, index) => item !== current[index])) grid.sort(ordered, { layout: false })
      layout()
    }
    const onMotionChange = (event: MediaQueryListEvent) => setReduceMotion(event.matches)
    window.addEventListener('resize', onWindowResize)
    reducedMotion.addEventListener('change', onMotionChange)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', onWindowResize)
      reducedMotion.removeEventListener('change', onMotionChange)
      sync.current = null
      grid.destroy()
    }
  }, [reduceMotion])

  useLayoutEffect(() => { sync.current?.() }, [children, minItemWidth, gap, reduceMotion])

  return (
    <div ref={root} className="muuri-card-grid" style={{
      '--card-min-width': `${minItemWidth}px`, columnGap: gap,
    } as CSSProperties}>
      {Children.map(children, child => <div className="muuri-card-item">{child}</div>)}
    </div>
  )
}
