import { useEffect, useRef, useState } from 'react'
import { observeLayoutSize } from '@/lib/ui/observe-layout-size'

export function useElementWidth<T extends HTMLElement>() {
  const elementRef = useRef<T | null>(null)
  const [width, setWidth] = useState(0)

  useEffect(() => {
    const element = elementRef.current
    if (!element) return
    const measure = () => { if (element.clientWidth > 0) setWidth(element.clientWidth) }
    measure()
    return observeLayoutSize(element, measure)
  }, [])

  return { elementRef, width }
}
