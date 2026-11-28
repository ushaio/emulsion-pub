import { forwardRef, memo, useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type RefObject } from 'react'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { FadeIn } from '@/lib/ui/motion-presets'
import { DraftArticlePreview, type DraftArticlePreviewProps } from './DraftArticlePreview'

type PreviewArticle = Omit<DraftArticlePreviewProps, 't'> & { key: string }
type PreviewTarget = { article: PreviewArticle; anchor: HTMLButtonElement }

export interface DraftArticleHoverPreviewHandle {
  enter: (article: PreviewArticle, anchor: HTMLButtonElement, keyboard?: boolean) => void
  leave: () => void
  close: () => void
}

export const DraftArticleHoverPreview = memo(forwardRef<DraftArticleHoverPreviewHandle, {
  sidebarRef: RefObject<HTMLDivElement | null>
  t: (key: string) => string
}>(function DraftArticleHoverPreview({ sidebarRef, t }, ref) {
  const id = useId()
  const [target, setTarget] = useState<PreviewTarget | null>(null)
  const current = useRef<PreviewTarget | null>(null)
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null)
  const closing = useRef<ReturnType<typeof setTimeout> | null>(null)

  const cancelTimers = useCallback(() => {
    if (pending.current) clearTimeout(pending.current)
    if (closing.current) clearTimeout(closing.current)
    pending.current = null
    closing.current = null
  }, [])

  const close = useCallback(() => {
    cancelTimers()
    current.current = null
    setTarget(null)
  }, [cancelTimers])

  const leave = useCallback(() => {
    cancelTimers()
    closing.current = setTimeout(close, 180)
  }, [cancelTimers, close])

  useImperativeHandle(ref, () => ({
    close,
    leave,
    enter(article, anchor, keyboard = false) {
      cancelTimers()
      if (current.current?.article.key === article.key && current.current.anchor === anchor) return
      const show = () => {
        pending.current = null
        if (!anchor.isConnected || anchor.offsetParent === null || anchor.closest('[inert]')) return
        const next = { article, anchor }
        current.current = next
        setTarget(next)
      }
      if (keyboard) show()
      else pending.current = setTimeout(show, current.current ? 100 : 300)
    },
  }), [cancelTimers, close, leave])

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
    const previous = anchor.getAttribute('aria-describedby')
    anchor.setAttribute('aria-describedby', previous ? `${previous} ${id}` : id)
    return () => {
      if (previous) anchor.setAttribute('aria-describedby', previous)
      else anchor.removeAttribute('aria-describedby')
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

  return <Popover open={target !== null} onOpenChange={open => { if (!open) close() }} exclusive={false}>
    <PopoverAnchor virtualRef={virtualRef} />
    {target && <PopoverContent
      id={id}
      role="tooltip"
      data-article-hover-preview=""
      data-preview-key={target.article.key}
      side="right"
      align="start"
      sideOffset={8}
      collisionPadding={12}
      instantClose
      className="draft-article-tooltip block w-80 max-w-[calc(100vw-24px)] gap-0 p-0 data-open:animate-none"
      onOpenAutoFocus={event => event.preventDefault()}
      onCloseAutoFocus={event => event.preventDefault()}
      onPointerEnter={cancelTimers}
      onPointerLeave={leave}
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
          t={t}
        />
      </FadeIn>
    </PopoverContent>}
  </Popover>
}))
