import { useCallback, useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import { cn } from '@/lib/utils'

/** Clamp a panel width into the range the panel can actually render. */
export function clampPanelWidth(width: number, min: number, max: number) {
  return Math.min(max, Math.max(min, width))
}

interface PanelWidthOptions {
  /** Committed width from preferences. */
  stored: number
  /** Persists a finished width. */
  commit: (width: number) => void
  min: number
  max: number
}

/**
 * Width of a side panel whose edge can be dragged.
 *
 * The drag stays local and only the finished gesture reaches preferences, so a pointer move never
 * writes storage; `width` is what the panel renders right now.
 */
export function usePanelWidth({ stored, commit, min, max }: PanelWidthOptions) {
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  return {
    width: dragWidth ?? clampPanelWidth(stored, min, max),
    onPreview: setDragWidth,
    onCommit: (width: number) => {
      setDragWidth(null)
      commit(clampPanelWidth(width, min, max))
    },
  }
}

/** Clamp a panel height into the range the panel can actually render. */
export function clampPanelHeight(height: number, min: number, max: number) {
  return Math.min(max, Math.max(min, height))
}

interface PanelHeightOptions {
  /** Committed height from preferences. */
  stored: number
  /** Persists a finished height. */
  commit: (height: number) => void
  min: number
  max: number
}

/**
 * Height of a bottom panel whose top edge can be dragged.
 *
 * Mirrors `usePanelWidth`: the drag stays local and only the finished gesture reaches preferences,
 * so a pointer move never writes storage.
 */
export function usePanelHeight({ stored, commit, min, max }: PanelHeightOptions) {
  const [dragHeight, setDragHeight] = useState<number | null>(null)
  return {
    height: dragHeight ?? clampPanelHeight(stored, min, max),
    onPreview: setDragHeight,
    onCommit: (height: number) => {
      setDragHeight(null)
      commit(clampPanelHeight(height, min, max))
    },
  }
}

interface ResizeHandleProps {
  /** Panel edge the handle sits on. A left handle widens the panel as the pointer moves left. */
  edge: 'left' | 'right'
  /** Width the panel renders now — pass the value from `usePanelWidth`. */
  width: number
  min: number
  max: number
  /** Width a double click restores. */
  defaultWidth: number
  /** Spoken name of the separator, e.g. 「调整设计助手宽度」. */
  label: string
  /** Live width while the pointer is down, null once the gesture ends. */
  onPreview: (width: number | null) => void
  /** The width a finished gesture settles on: the panel's edge follows the pointer. */
  onCommit: (width: number) => void
}

/**
 * Vertical drag handle for a side panel: pointer capture keeps the gesture alive outside the
 * handle's own box, pointer cancellation and window blur drop it, and the keyboard steps by 8px.
 * The host passes `usePanelWidth` straight through, so the handle stays presentation-only.
 */
export function ResizeHandle({ edge, width, min, max, defaultWidth, label, onPreview, onCommit }: ResizeHandleProps) {
  const session = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  const clamp = useCallback((value: number) => clampPanelWidth(value, min, max), [min, max])
  // Moving the handle away from the panel widens it, so the pointer distance is inverted on the left.
  const along = edge === 'left' ? -1 : 1

  const cancel = useCallback(() => {
    if (!session.current) return
    session.current = null
    setDragging(false)
    document.body.style.cursor = ''
    onPreview(null)
  }, [onPreview])

  // A window that loses focus mid-drag never delivers pointerup; drop the session so the panel
  // cannot be left following a pointer that is no longer down.
  useEffect(() => {
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('blur', cancel)
      document.body.style.cursor = ''
    }
  }, [cancel])

  function settle(pointerId: number) {
    const ended = session.current
    if (!ended || ended.pointerId !== pointerId) return null
    session.current = null
    setDragging(false)
    document.body.style.cursor = ''
    return ended
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-valuenow={Math.round(width)}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-label={label}
      title={label}
      tabIndex={0}
      className={`absolute inset-y-0 z-10 w-1.5 cursor-col-resize touch-none outline-none transition-colors hover:bg-primary/50 focus-visible:bg-primary/50 ${edge === 'left' ? 'left-0' : 'right-0'}`}
      style={dragging ? { backgroundColor: 'var(--primary)' } : undefined}
      onPointerDown={(event: ReactPointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        session.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: width }
        setDragging(true)
        onPreview(width)
        document.body.style.cursor = 'col-resize'
      }}
      onPointerMove={(event: ReactPointerEvent<HTMLDivElement>) => {
        const current = session.current
        if (!current || current.pointerId !== event.pointerId) return
        onPreview(clamp(current.startWidth + along * (event.clientX - current.startX)))
      }}
      onPointerUp={(event: ReactPointerEvent<HTMLDivElement>) => {
        const ended = settle(event.pointerId)
        if (!ended) return
        onPreview(null)
        onCommit(clamp(ended.startWidth + along * (event.clientX - ended.startX)))
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
      }}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onDoubleClick={() => onCommit(defaultWidth)}
      onKeyDown={(event: ReactKeyboardEvent<HTMLDivElement>) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        event.stopPropagation()
        onCommit(clamp(width + (event.key === 'ArrowLeft' ? -8 : 8) * along))
      }}
    />
  )
}

interface VerticalResizeHandleProps {
  /** Edge the handle sits on. A `top` handle grows the panel as the pointer moves up. */
  edge: 'top' | 'bottom'
  /** Height the panel renders now — pass the value from `usePanelHeight`. */
  height: number
  min: number
  max: number
  /** Height a double click restores. */
  defaultHeight: number
  /** Spoken name of the separator, e.g. 「调整描述区高度」. */
  label: string
  /** Live height while the pointer is down, null once the gesture ends. */
  onPreview: (height: number | null) => void
  /** The height a finished gesture settles on. */
  onCommit: (height: number) => void
  className?: string
}

/**
 * Horizontal drag handle for a panel stacked above or below another one. Same gesture contract as
 * `ResizeHandle` (pointer capture, blur/cancel drop, 8px keyboard steps), just on the Y axis.
 */
export function VerticalResizeHandle({
  edge,
  height,
  min,
  max,
  defaultHeight,
  label,
  onPreview,
  onCommit,
  className,
}: VerticalResizeHandleProps) {
  const session = useRef<{ pointerId: number; startY: number; startHeight: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  const clamp = useCallback((value: number) => clampPanelHeight(value, min, max), [min, max])
  // Pulling the top edge upward grows the panel, so the pointer delta is inverted there.
  const along = edge === 'top' ? -1 : 1

  const cancel = useCallback(() => {
    if (!session.current) return
    session.current = null
    setDragging(false)
    document.body.style.cursor = ''
    onPreview(null)
  }, [onPreview])

  useEffect(() => {
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('blur', cancel)
      document.body.style.cursor = ''
    }
  }, [cancel])

  function settle(pointerId: number) {
    const ended = session.current
    if (!ended || ended.pointerId !== pointerId) return null
    session.current = null
    setDragging(false)
    document.body.style.cursor = ''
    return ended
  }

  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-valuenow={Math.round(height)}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-label={label}
      title={label}
      tabIndex={0}
      className={cn(
        'relative z-10 h-1.5 w-full shrink-0 cursor-row-resize touch-none outline-none transition-colors hover:bg-primary/40 focus-visible:bg-primary/40',
        className,
      )}
      style={dragging ? { backgroundColor: 'var(--primary)' } : undefined}
      onPointerDown={(event: ReactPointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        session.current = { pointerId: event.pointerId, startY: event.clientY, startHeight: height }
        setDragging(true)
        onPreview(height)
        document.body.style.cursor = 'row-resize'
      }}
      onPointerMove={(event: ReactPointerEvent<HTMLDivElement>) => {
        const current = session.current
        if (!current || current.pointerId !== event.pointerId) return
        onPreview(clamp(current.startHeight + along * (event.clientY - current.startY)))
      }}
      onPointerUp={(event: ReactPointerEvent<HTMLDivElement>) => {
        const ended = settle(event.pointerId)
        if (!ended) return
        onPreview(null)
        onCommit(clamp(ended.startHeight + along * (event.clientY - ended.startY)))
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId)
        }
      }}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onDoubleClick={() => onCommit(defaultHeight)}
      onKeyDown={(event: ReactKeyboardEvent<HTMLDivElement>) => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
        event.preventDefault()
        event.stopPropagation()
        onCommit(clamp(height + (event.key === 'ArrowUp' ? -8 : 8) * along))
      }}
    />
  )
}
