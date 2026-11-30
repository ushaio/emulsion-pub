'use client'

import { useEffect, useLayoutEffect, useRef } from 'react'

export function useImmersiveMode(isImmersiveMode: boolean, onExit: () => void) {
  const onExitRef = useRef(onExit)

  useEffect(() => {
    onExitRef.current = onExit
  }, [onExit])

  useLayoutEffect(() => {
    if (!isImmersiveMode) return

    const previousBodyOverflow = document.body.style.overflow
    const outsideControls = Array.from(document.querySelectorAll<HTMLElement>('.desktop-sidebar, .desktop-title-bar, [data-article-page-header], [data-ai-dock]'))
      .map(element => ({ element, inert: element.inert }))

    document.body.style.overflow = 'hidden'
    document.body.classList.add('mo-immersive')
    for (const { element } of outsideControls) element.inert = true

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return

      event.preventDefault()
      onExitRef.current()
    }

    document.addEventListener('keydown', handleKeyDown)

    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.body.classList.remove('mo-immersive')
      document.body.style.overflow = previousBodyOverflow
      for (const { element, inert } of outsideControls) element.inert = inert
    }
  }, [isImmersiveMode])
}
