import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Loader2, X, ZoomIn, ZoomOut } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'

const MAX_ZOOM = 4
const ZOOM_STEP = 0.25

/** 满视口幕布上的按钮统一走白色半透明：这里的底色是实色黑，与主题的 popover 面不同。 */
const overlayButton = 'text-white hover:bg-white/10 hover:text-white'

/**
 * AI 对话里的轻量大图浏览：点缩略图打开，同一轮消息的多张图可左右翻页。
 * 与资源库的 PhotoPreviewFrame 不同，这里不做原图/旋转/编辑，只负责看清楚这张图。
 */
export function ImageViewer({ images, index, onIndexChange, onClose, t }: {
  images: string[]
  index: number
  onIndexChange: (index: number) => void
  onClose: () => void
  t: (key: string) => string
}) {
  const [zoom, setZoom] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const dragRef = useRef<{ x: number, y: number, offsetX: number, offsetY: number } | null>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)

  const src = images[index] ?? ''
  const hasPrevious = index > 0
  const hasNext = index < images.length - 1

  useEffect(() => {
    setZoom(1)
    setOffset({ x: 0, y: 0 })
    setLoading(true)
    setFailed(false)
  }, [src])

  // 焦点起始位置仍交给关闭按钮；关闭后的归还由 Dialog 自己完成（弹层关闭时把焦点还回触发元素）。
  useEffect(() => {
    closeButtonRef.current?.focus()
  }, [])

  useEffect(() => {
    // Escape 由 Dialog 负责（逐层关闭），这里只保留左右翻页。
    const onKeyDown = (event: KeyboardEvent) => {
      switch (event.key) {
        case 'ArrowLeft':
          if (hasPrevious) { event.preventDefault(); onIndexChange(index - 1) }
          break
        case 'ArrowRight':
          if (hasNext) { event.preventDefault(); onIndexChange(index + 1) }
          break
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [hasNext, hasPrevious, index, onIndexChange])

  const setZoomLevel = useCallback((value: number | ((previous: number) => number)) => {
    setZoom((previous) => {
      const raw = typeof value === 'function' ? value(previous) : value
      const next = Math.min(MAX_ZOOM, Math.max(1, raw))
      if (next === 1) setOffset({ x: 0, y: 0 })
      return next
    })
  }, [])

  // React 的 onWheel 是被动监听，preventDefault 不生效；这里显式挂非被动监听，
  // 让滚轮缩放不会连带把页面滚走（与 MediaPlayerFrame 的时间轴同一处理）。
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      setZoomLevel((current) => current + (event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP))
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => stage.removeEventListener('wheel', onWheel)
  }, [setZoomLevel])

  return (
    <Dialog open onOpenChange={next => { if (!next) onClose() }}>
      {/* 满视口的底用实色黑，不用 bg-black/95：窗口是 Translucent + Acrylic，
          那 5% 的透明度会让整窗每一帧都和背后的模糊桌面重合成一次（见 PhotoPreviewFrame 同款注释）。
          弹层改成铺满视口的 Dialog，只覆盖默认的居中卡片样式。 */}
      <DialogContent
        showCloseButton={false}
        aria-label={t('admin.ai_view_image')}
        className="inset-x-0 top-9 bottom-0 left-0 z-[80] flex max-h-none sm:max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none bg-black p-0 text-white ring-0 border-0 shadow-none"
      >
        <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-white/10 px-4">
          <span className="font-mono text-xs tabular-nums text-white/60">
            {images.length > 1 ? `${index + 1} / ${images.length}` : ''}
          </span>
          <div className="flex items-center gap-1">
            <Button type="button" variant="ghost" size="icon" className={overlayButton} onClick={() => setZoomLevel(current => current - ZOOM_STEP)} disabled={zoom <= 1} aria-label={t('admin.zine_zoom_out')}><ZoomOut /></Button>
            <Button type="button" variant="ghost" size="sm" className={`w-12 justify-center text-[10px] text-white/60 hover:bg-white/10`} onClick={() => setZoomLevel(1)} aria-label={t('admin.preview_fit')}>{Math.round(zoom * 100)}%</Button>
            <Button type="button" variant="ghost" size="icon" className={overlayButton} onClick={() => setZoomLevel(current => current + ZOOM_STEP)} disabled={zoom >= MAX_ZOOM} aria-label={t('admin.zine_zoom_in')}><ZoomIn /></Button>
            <Button ref={closeButtonRef} type="button" variant="ghost" size="icon" className={overlayButton} onClick={onClose} aria-label={t('common.close')}><X /></Button>
          </div>
        </header>
        <div
          ref={stageRef}
          className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-5"
          onPointerMove={(event) => {
            const start = dragRef.current
            if (!start) return
            setOffset({ x: start.offsetX + event.clientX - start.x, y: start.offsetY + event.clientY - start.y })
          }}
          onPointerUp={() => { dragRef.current = null }}
          onPointerCancel={() => { dragRef.current = null }}
        >
          {/* 背景空白处点击关闭；图片自己吞掉点击，方便放大后拖动查看。 */}
          <Button type="button" variant="ghost" aria-label={t('common.close')} onClick={onClose}
            className="absolute inset-0 h-full w-full cursor-default rounded-none hover:bg-transparent" />
          {hasPrevious && <Button type="button" variant="secondary" size="icon-lg" aria-label={t('story.detail_previous_photo')} onClick={() => onIndexChange(index - 1)} className="absolute left-4 top-1/2 z-10 size-11 -translate-y-1/2 rounded-full bg-white/10 text-white hover:bg-white/20"><ChevronLeft className="size-[22px]" /></Button>}
          {failed ? (
            <div className="text-sm text-white/60">{t('admin.ai_image_load_failed')}</div>
          ) : (
            <img
              key={src}
              src={src}
              alt=""
              draggable={false}
              onLoad={() => setLoading(false)}
              onError={() => { setLoading(false); setFailed(true) }}
              onDoubleClick={() => setZoomLevel(zoom > 1 ? 1 : 2)}
              onPointerDown={(event) => {
                if (zoom <= 1) return
                event.currentTarget.setPointerCapture(event.pointerId)
                dragRef.current = { x: event.clientX, y: event.clientY, offsetX: offset.x, offsetY: offset.y }
              }}
              className={`relative select-none object-contain touch-none transition-opacity ${loading ? 'opacity-0' : 'opacity-100'}`}
              style={{
                width: 'auto',
                height: '100%',
                maxWidth: '100%',
                maxHeight: '100%',
                transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom})`,
                transformOrigin: 'center center',
                cursor: zoom > 1 ? 'grab' : 'zoom-in',
              }}
            />
          )}
          {loading && !failed && <div className="pointer-events-none absolute inset-0 flex items-center justify-center"><span className="flex items-center gap-2 rounded-md bg-black/60 px-3 py-2 text-xs text-white/60"><Loader2 className="size-[15px] animate-spin" />{t('common.loading')}</span></div>}
          {hasNext && <Button type="button" variant="secondary" size="icon-lg" aria-label={t('story.detail_next_photo')} onClick={() => onIndexChange(index + 1)} className="absolute right-4 top-1/2 z-10 size-11 -translate-y-1/2 rounded-full bg-white/10 text-white hover:bg-white/20"><ChevronRight className="size-[22px]" /></Button>}
        </div>
      </DialogContent>
    </Dialog>
  )
}
