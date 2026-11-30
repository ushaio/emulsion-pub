import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react'
import { cn } from '@/lib/utils'

export function LibraryGridContent({ className, ...props }: ComponentProps<'div'>) {
  return <div {...props} className={cn('library-grid-content', className)} />
}

export function useLibraryGridWidth() {
  const gridRef = useRef<HTMLDivElement>(null)
  const [gridWidth, setGridWidth] = useState(0)

  useLayoutEffect(() => {
    const element = gridRef.current
    if (!element) return

    const updateWidth = (width: number) => {
      if (width > 0) setGridWidth(current => Math.abs(current - width) < 0.01 ? current : width)
    }
    const style = window.getComputedStyle(element)
    updateWidth(element.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight))
    const observer = new ResizeObserver(([entry]) => updateWidth(entry.contentRect.width))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  return { gridRef, gridWidth }
}
