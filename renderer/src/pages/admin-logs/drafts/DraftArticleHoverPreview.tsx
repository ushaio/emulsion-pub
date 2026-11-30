import { forwardRef, memo, useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type RefObject } from 'react'
import { animate, useReducedMotion } from 'motion/react'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { FadeIn } from '@/lib/ui/motion-presets'
import { DraftArticlePreview, type DraftArticlePreviewProps } from './DraftArticlePreview'

type PreviewArticle = Omit<DraftArticlePreviewProps, 't'> & { key: string }
type PreviewTarget = { article: PreviewArticle; anchor: HTMLButtonElement }

export interface DraftArticleHoverPreviewHandle {
  enter: (article: PreviewArticle, anchor: HTMLButtonElement, keyboard?: boolean) => void
  move: (anchor: HTMLButtonElement) => void
  focusTitle: (anchor: HTMLButtonElement) => boolean
  leave: () => void
  close: () => void
}

export const DraftArticleHoverPreview = memo(forwardRef<DraftArticleHoverPreviewHandle, {
  sidebarRef: RefObject<HTMLDivElement | null>
  t: (key: string) => string
}>(function DraftArticleHoverPreview({ sidebarRef, t }, ref) {
  const id = useId()
  const [target, setTarget] = useState<PreviewTarget | null>(null)
  const open = target !== null
  const contentRef = useRef<HTMLDivElement | null>(null)
  const positionObserver = useRef<MutationObserver | null>(null)
  const positionFrame = useRef<number | null>(null)
  const reduceMotion = useReducedMotion()
  const movement = useRef<ReturnType<typeof animate> | null>(null)
  const current = useRef<PreviewTarget | null>(null)
  const pending = useRef<{
    timer: ReturnType<typeof setTimeout>
    anchor: HTMLButtonElement
    show: () => void
    delay: number
  } | null>(null)
  const closing = useRef<ReturnType<typeof setTimeout> | null>(null)

  const cancelTimers = useCallback(() => {
    if (pending.current) clearTimeout(pending.current.timer)
    if (closing.current) clearTimeout(closing.current)
    pending.current = null
    closing.current = null
  }, [])

  const close = useCallback(() => {
    cancelTimers()
    movement.current?.stop()
    movement.current = null
    positionObserver.current?.disconnect()
    positionObserver.current = null
    if (positionFrame.current !== null) cancelAnimationFrame(positionFrame.current)
    positionFrame.current = null
    current.current = null
    setTarget(null)
  }, [cancelTimers])

  const leave = useCallback(() => {
    cancelTimers()
    closing.current = setTimeout(() => {
      closing.current = null
      if (!contentRef.current?.contains(document.activeElement)) close()
    }, 180)
  }, [cancelTimers, close])

  useImperativeHandle(ref, () => ({
    close,
    leave,
    enter(article, anchor, keyboard = false) {
      cancelTimers()
      if (!keyboard && contentRef.current?.contains(document.activeElement)) return
      if (current.current?.article.key === article.key && current.current.anchor === anchor) return
      const show = () => {
        pending.current = null
        if (!anchor.isConnected || anchor.offsetParent === null || anchor.closest('[inert]')) return
        const next = { article, anchor }
        current.current = next
        setTarget(next)
      }
      if (keyboard) show()
      else {
        const delay = current.current ? 80 : 300
        pending.current = { timer: setTimeout(show, delay), anchor, show, delay }
      }
    },
    move(anchor) {
      const next = pending.current
      if (!next || next.anchor !== anchor) return
      clearTimeout(next.timer)
      next.timer = setTimeout(next.show, next.delay)
    },
    focusTitle(anchor) {
      if (current.current?.anchor !== anchor) return false
      const title = contentRef.current?.querySelector<HTMLButtonElement>('[data-preview-open]')
      if (!title) return false
      cancelTimers()
      title.focus({ preventScroll: true })
      return true
    },
  }), [cancelTimers, close, leave])

  const observePosition = useCallback(() => {
    positionObserver.current?.disconnect()
    const content = contentRef.current!
    const wrapper = content.parentElement!
    let previous = wrapper.getBoundingClientRect()
    positionObserver.current = new MutationObserver(() => {
      const next = wrapper.getBoundingClientRect()
      if (next.x === previous.x && next.y === previous.y) return
      const transform = new DOMMatrixReadOnly(getComputedStyle(content).transform)
      const x = previous.x - next.x + transform.m41
      const y = previous.y - next.y + transform.m42
      previous = next
      movement.current?.stop()
      if (reduceMotion) {
        content.style.transform = 'none'
        return
      }
      movement.current = animate(content, { transform: [`translate(${x}px, ${y}px)`, 'none'] }, { duration: 0.16, ease: 'linear' })
    })
    positionObserver.current.observe(wrapper, { attributes: true, attributeFilter: ['style'] })
  }, [reduceMotion])

  useEffect(() => {
    if (!contentRef.current) return
    observePosition()
    if (reduceMotion) {
      movement.current?.stop()
      contentRef.current!.style.transform = 'none'
    }
    return () => positionObserver.current?.disconnect()
  }, [observePosition, open])

  useEffect(() => {
    close()
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    const visibility = () => { if (document.hidden) close() }
    document.addEventListener('visibilitychange', visibility)
    return () => {
      close()
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [cancelTimers, close])

  useEffect(() => {
    if (!target) return
    const { anchor } = target
    const attribute = target.article.onOpen ? 'aria-details' : 'aria-describedby'
    const previous = anchor.getAttribute(attribute)
    anchor.setAttribute(attribute, previous ? `${previous} ${id}` : id)
    return () => {
      if (previous) anchor.setAttribute(attribute, previous)
      else anchor.removeAttribute(attribute)
    }
  }, [id, target])

  const virtualRef = useMemo(() => ({ current: target ? {
    contextElement: target.anchor,
    getBoundingClientRect: () => {
      const row = target.anchor.getBoundingClientRect()
      const sidebar = sidebarRef.current!.getBoundingClientRect()
      return new DOMRect(sidebar.x, row.y, sidebar.width, row.height)
    },
  } : null }), [target, sidebarRef])

  return <Popover open={open} onOpenChange={open => { if (!open) close() }} exclusive={false}>
    <PopoverAnchor virtualRef={virtualRef} />
    {target && <PopoverContent
      id={id}
      ref={contentRef}
      role={target.article.onOpen ? 'dialog' : 'tooltip'}
      aria-label={target.article.title}
      data-article-hover-preview=""
      data-preview-key={target.article.key}
      side="right"
      align="start"
      sideOffset={8}
      collisionPadding={12}
      instantClose
      className="draft-article-tooltip block w-80 max-w-[calc(100vw-24px)] gap-0 p-0 data-open:animate-none"
      onOpenAutoFocus={event => {
        event.preventDefault()
        positionFrame.current = requestAnimationFrame(() => {
          positionFrame.current = null
          if (contentRef.current) observePosition()
        })
      }}
      onCloseAutoFocus={event => event.preventDefault()}
      onPointerEnter={cancelTimers}
      onPointerLeave={leave}
      onFocusCapture={cancelTimers}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) leave()
      }}
      onEscapeKeyDown={event => {
        event.preventDefault()
        if (contentRef.current?.contains(document.activeElement)) current.current?.anchor.focus({ preventScroll: true })
        close()
      }}
      onKeyDown={event => {
        if (event.key === 'Tab') {
          if (event.shiftKey) event.preventDefault()
          current.current?.anchor.focus({ preventScroll: true })
        }
      }}
      onFocusOutside={event => event.preventDefault()}
    >
      <FadeIn className="rounded-[inherit]">
        <DraftArticlePreview
          title={target.article.title}
          coverUrl={target.article.coverUrl}
          coverStyle={target.article.coverStyle}
          savedAt={target.article.savedAt}
          photoCount={target.article.photoCount}
          status={target.article.status}
          onOpen={target.article.onOpen ? () => {
            const onOpen = target.article.onOpen!
            close()
            onOpen()
          } : undefined}
          t={t}
        />
      </FadeIn>
    </PopoverContent>}
  </Popover>
}))
