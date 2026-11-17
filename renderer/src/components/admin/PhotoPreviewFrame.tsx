import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/ContextMenu'
import { Button } from '@/components/ui/button'
import { ChevronLeft, ChevronRight, Crop, ExternalLink, Image as ImageIcon, Loader2, RotateCcw, RotateCw, Square, Trash2, Volume2, VolumeX, Wand2, X, ZoomIn, ZoomOut } from 'lucide-react'
import { LivePhotoIcon } from '@/components/icons/LivePhotoIcon'

const LIVE_PHOTO_SOUND_KEY = 'mo-gallery.live-photo-sound-enabled'

function getLivePhotoSoundPreference() {
  try {
    return window.localStorage.getItem(LIVE_PHOTO_SOUND_KEY) !== 'false'
  } catch {
    return true
  }
}

export interface PhotoPreviewFrameCopy {
  zoomOut: string
  resetZoom: string
  zoomIn: string
  close: string
  previous: string
  next: string
  loading: string
  originalUnavailable?: string
  retry?: string
  openSystem?: string
  rotateClockwise?: string
  rotateCounterclockwise?: string
  edit?: string
  repaint?: string
  /** 顶栏删除按钮文案（与 Del 键同一动作）；未提供时不显示删除按钮。 */
  delete?: string
}

interface Props {
  title: string
  subtitle?: string
  originalSrc?: string
  previewSrc?: string
  originalOrientation?: number
  livePhotoVideoSrc?: string
  alt?: string
  copy: PhotoPreviewFrameCopy
  onClose: () => void
  onOpenSystem?: () => void
  onEdit?: () => void
  /** 本地资源库 / MO云：打开 AI 改图面板（把当前照片交给图像模型重绘）。 */
  onRepaint?: () => void
  /**
   * Set to false while a modal editor is stacked on top, so this frame stops
   * consuming Escape and the arrow keys on the shared window target.
   */
  keysEnabled?: boolean
  onPrevious?: () => void
  onNext?: () => void
  hasPrevious?: boolean
  hasNext?: boolean
  /** Del 键与顶栏删除按钮触发删除；未提供时既不监听也不显示按钮。 */
  onDelete?: () => void
  /** 删除按钮置灰且 Del 键失效（例如该素材已被正文引用）。 */
  deleteDisabled?: boolean
  /** 本地资源库：原图与预览图读取没有性能差，直接显示原图（失败回退预览图）。 */
  preferOriginal?: boolean
  /** 云端资源库：原图后台加载，加载完成前用预览图过渡，就绪后自动切换。 */
  progressive?: boolean
  /** 右键菜单项（ContextMenuItem 列表）；提供时图片区域可右键。 */
  contextMenu?: ReactNode
  fallback?: ReactNode
}

export function PhotoPreviewFrame({
  title,
  subtitle,
  originalSrc,
  previewSrc,
  originalOrientation = 1,
  livePhotoVideoSrc,
  alt = '',
  copy,
  onClose,
  onOpenSystem,
  onEdit,
  onRepaint,
  keysEnabled = true,
  onPrevious,
  onNext,
  hasPrevious = false,
  hasNext = false,
  onDelete,
  deleteDisabled = false,
  preferOriginal = false,
  progressive = false,
  contextMenu,
  fallback,
}: Props) {
  const [originalFailed, setOriginalFailed] = useState(false)
  const [originalReady, setOriginalReady] = useState(false)
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)
  const [loading, setLoading] = useState(Boolean(originalSrc || previewSrc))
  const [zoom, setZoom] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [rotation, setRotation] = useState(0)
  const [showLiveVideo, setShowLiveVideo] = useState(false)
  const [livePhotoSoundEnabled, setLivePhotoSoundEnabled] = useState(getLivePhotoSoundPreference)
  const liveVideoRef = useRef<HTMLVideoElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const dragStartRef = useRef<{ x: number, y: number, offsetX: number, offsetY: number } | null>(null)

  useEffect(() => {
    setOriginalFailed(false)
    setFailedSrc(null)
    setOriginalReady(false)
    setLoading(Boolean(originalSrc || previewSrc))
    setZoom(1)
    setOffset({ x: 0, y: 0 })
    setRotation(0)
    setShowLiveVideo(Boolean(livePhotoVideoSrc))
  }, [originalSrc, previewSrc, livePhotoVideoSrc])

  // progressive：原图在后台加载（完成时多半已进缓存，切换是无缝的），
  // 就绪前用预览图顶上；加载失败则一直停留在预览图上。
  useEffect(() => {
    if (!progressive || !originalSrc) return
    let disposed = false
    const probe = new Image()
    probe.onload = () => { if (!disposed) setOriginalReady(true) }
    probe.onerror = () => { if (!disposed) setOriginalFailed(true) }
    probe.src = originalSrc
    return () => { disposed = true }
  }, [progressive, originalSrc, reloadNonce])

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeButtonRef.current?.focus()
    return () => previousFocus?.focus()
  }, [])

  useEffect(() => {
    const video = liveVideoRef.current
    if (!video) return
    if (!showLiveVideo) {
      video.pause()
      video.currentTime = 0
      return
    }
    void video.play().catch(() => {})
  }, [livePhotoVideoSrc, showLiveVideo])

  useEffect(() => {
    const video = liveVideoRef.current
    if (!video) return
    video.muted = !livePhotoSoundEnabled
    if (showLiveVideo) void video.play().catch(() => {})
  }, [livePhotoSoundEnabled, showLiveVideo])

  const toggleLivePhotoSound = () => {
    const next = !livePhotoSoundEnabled
    setLivePhotoSoundEnabled(next)
    try {
      window.localStorage.setItem(LIVE_PHOTO_SOUND_KEY, String(next))
    } catch {
      // localStorage may be unavailable in restricted WebView contexts.
    }
  }

  useEffect(() => {
    if (!keysEnabled) return
    const onKeyDown = (event: KeyboardEvent) => {
      switch (event.key) {
        case 'Escape':
          event.preventDefault()
          onClose()
          break
        case 'ArrowLeft':
          if (onPrevious && hasPrevious) { event.preventDefault(); onPrevious() }
          break
        case 'ArrowRight':
          if (onNext && hasNext) { event.preventDefault(); onNext() }
          break
        case 'Delete':
          if (onDelete && !deleteDisabled) { event.preventDefault(); onDelete() }
          break
        case ' ':
          if (livePhotoVideoSrc && !event.repeat) {
            event.preventDefault()
            if (!showLiveVideo) {
              setShowLiveVideo(true)
              break
            }
            const video = liveVideoRef.current
            if (!video) break
            if (video.paused) void video.play().catch(() => {})
            else video.pause()
          }
          break
        case 'q':
        case 'Q':
          event.preventDefault()
          setRotation((value) => value - 90)
          break
        case 'e':
        case 'E':
          event.preventDefault()
          setRotation((value) => value + 90)
          break
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose, onPrevious, onNext, hasPrevious, hasNext, onDelete, deleteDisabled, livePhotoVideoSrc, showLiveVideo, keysEnabled])

  const setZoomLevel = (value: number) => setZoom(Math.min(5, Math.max(0.25, value)))
  // 显示源：preferOriginal（本地）直接用原图；progressive（云端）原图就绪前用
  // 预览图。原图加载/解码失败一律回退预览图，预览图也失败才显示 fallback。
  const originalActive = preferOriginal ? !originalFailed : progressive ? originalReady && !originalFailed : false
  const activeSrc = originalActive && originalSrc ? originalSrc : previewSrc
  const hasImage = Boolean(activeSrc)
  const imageFailed = Boolean(activeSrc && failedSrc === activeSrc)

  const resetView = () => {
    setZoom(1)
    setOffset({ x: 0, y: 0 })
    setRotation(0)
  }

  const exifRotation = originalOrientation === 3 ? 180 : originalOrientation === 6 ? 90 : originalOrientation === 8 ? 270 : 0

  const retryOriginal = () => {
    setOriginalFailed(false)
    setOriginalReady(false)
    setFailedSrc(null)
    setLoading(Boolean(originalSrc))
    setReloadNonce((value) => value + 1)
  }

  return (
    // 整块底必须是**不透明**黑：这是全窗口唯一还带透明度的满视口面。
    // 窗口本身是 Translucent + Acrylic，一张 95% 黑的大面会让整窗每一帧都要
    // 和背后的模糊桌面重新合成一次（2880×1800 逻辑面按 1.75× 渲染约 5M 物理像素），
    // 一旦某一帧超预算，看到的就是整窗闪一下。改成纯黑后这块面直接不参与窗口级混合。
    // 纯黑满视口面（不用 Radix Dialog）：Esc / 方向键的消费权由 keysEnabled 与叠在上层的编辑器
    // 共用同一个 window keydown 目标协商，Radix 的 DismissableLayer 会无条件吞掉 Esc，
    // 因此这里保留自管的满视口容器，只把内部控件换成 Nova Button。
    <div ref={dialogRef} className="fixed inset-x-0 bottom-0 top-9 z-[70] flex flex-col bg-black text-white" role="dialog" aria-modal="true" aria-label={title}>
      {/* 头部与编辑器（LocalImageEditor）同一规范：图标 + 主行 + 次行；工具栏按
          功能分组（Live ／ 原图与缩放 ／ 旋转 ／ 编辑），组间用编辑器同款的细分隔线。 */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-white/10 px-4">
        <div className="flex min-w-0 items-center gap-3">
          <ImageIcon size={17} className="shrink-0 text-white/60" />
          <div className="min-w-0">
            <div className="truncate text-sm font-medium">{title}</div>
            {subtitle && <div className="truncate text-[10px] text-white/50">{subtitle}</div>}
          </div>
        </div>
        <div className="flex items-center gap-1">
          {hasImage && (
            <>
              {livePhotoVideoSrc && (
                <Button type="button" variant="ghost" size="sm" onClick={() => setShowLiveVideo((value) => !value)} className={`h-auto gap-2 px-3 py-2 text-xs hover:bg-white/10 ${showLiveVideo ? 'text-emerald-300' : 'text-white/70'}`} aria-label="Toggle Live Photo video">
                  {showLiveVideo ? <Square className="size-3.5" /> : <LivePhotoIcon size={15} />}
                  Live
                </Button>
              )}
              {livePhotoVideoSrc && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={toggleLivePhotoSound}
                  className={`hover:bg-white/10 ${livePhotoSoundEnabled ? 'text-emerald-300' : 'text-white/70'}`}
                  title={livePhotoSoundEnabled ? 'Mute Live Photo' : 'Enable Live Photo sound'}
                  aria-label={livePhotoSoundEnabled ? 'Mute Live Photo' : 'Enable Live Photo sound'}
                >
                  {livePhotoSoundEnabled ? <Volume2 className="size-4" /> : <VolumeX className="size-4" />}
                </Button>
              )}
              {livePhotoVideoSrc && <span className="mx-1 h-5 w-px shrink-0 bg-white/15" />}
              <Button type="button" variant="ghost" size="icon-sm" onClick={() => setZoomLevel(zoom - 0.25)} className="hover:bg-white/10" aria-label={copy.zoomOut}><ZoomOut className="size-[17px]" /></Button>
              <Button type="button" variant="ghost" size="sm" onClick={resetView} className="h-auto w-12 px-1 text-[10px] font-normal text-white/60 hover:bg-white/10" aria-label={copy.resetZoom}>{Math.round(zoom * 100)}%</Button>
              <Button type="button" variant="ghost" size="icon-sm" onClick={() => setZoomLevel(zoom + 0.25)} className="hover:bg-white/10" aria-label={copy.zoomIn}><ZoomIn className="size-[17px]" /></Button>
              {(copy.rotateCounterclockwise || copy.rotateClockwise) && <span className="mx-1 h-5 w-px shrink-0 bg-white/15" />}
              {copy.rotateCounterclockwise && <Button type="button" variant="ghost" size="icon-sm" onClick={() => setRotation((value) => value - 90)} className="hover:bg-white/10" title={copy.rotateCounterclockwise} aria-label={copy.rotateCounterclockwise}><RotateCcw className="size-[17px]" /></Button>}
              {copy.rotateClockwise && <Button type="button" variant="ghost" size="icon-sm" onClick={() => setRotation((value) => value + 90)} className="hover:bg-white/10" title={copy.rotateClockwise} aria-label={copy.rotateClockwise}><RotateCw className="size-[17px]" /></Button>}
              {(onEdit || onRepaint) && (
                <>
                  <span className="mx-1 h-5 w-px shrink-0 bg-white/15" />
                  {onEdit && copy.edit && (
                    <Button type="button" variant="ghost" size="sm" onClick={onEdit} className="h-auto gap-2 px-3 py-2 text-xs hover:bg-white/10" title={copy.edit} aria-label={copy.edit}><Crop className="size-[15px]" />{copy.edit}</Button>
                  )}
                  {onRepaint && copy.repaint && (
                    <Button type="button" variant="ghost" size="sm" onClick={onRepaint} className="h-auto gap-2 px-3 py-2 text-xs hover:bg-white/10" title={copy.repaint} aria-label={copy.repaint}><Wand2 className="size-[15px]" />{copy.repaint}</Button>
                  )}
                </>
              )}
            </>
          )}
          {onOpenSystem && copy.openSystem && <Button type="button" variant="ghost" size="icon-sm" onClick={onOpenSystem} className="hover:bg-white/10" title={copy.openSystem} aria-label={copy.openSystem}><ExternalLink className="size-[17px]" /></Button>}
          {/* 顶栏删除（与 Del 键同一动作）；只传 onDelete 而没传 copy.delete 的调用方仍只监听 Del 键。 */}
          {onDelete && copy.delete && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={onDelete}
              disabled={deleteDisabled}
              className={`${deleteDisabled ? 'cursor-not-allowed text-white/30' : 'text-red-300 hover:bg-red-500/20 hover:text-red-300'}`}
              title={copy.delete}
              aria-label={copy.delete}
            >
              <Trash2 className="size-[17px]" />
            </Button>
          )}
          <Button ref={closeButtonRef} type="button" variant="ghost" size="icon-sm" onClick={onClose} className="hover:bg-white/10" aria-label={copy.close}><X className="size-[19px]" /></Button>
        </div>
      </header>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-5"
        onWheel={(event) => {
          if (!hasImage || !event.ctrlKey) return
          event.preventDefault()
          setZoomLevel(zoom + (event.deltaY < 0 ? 0.15 : -0.15))
        }}
        onPointerMove={(event) => {
          const start = dragStartRef.current
          if (!start) return
          setOffset({ x: start.offsetX + event.clientX - start.x, y: start.offsetY + event.clientY - start.y })
        }}
        onPointerUp={() => { dragStartRef.current = null }}
        onPointerCancel={() => { dragStartRef.current = null }}
      >
        {hasPrevious && <Button type="button" variant="ghost" size="icon" aria-label={copy.previous} onClick={onPrevious} className="absolute left-4 top-1/2 z-10 size-12 -translate-y-1/2 rounded-full bg-white/10 p-3 hover:bg-white/20 hover:text-white"><ChevronLeft className="size-[22px]" /></Button>}
        {imageFailed || !activeSrc ? (
          fallback ?? <div className="text-sm text-white/60">{copy.originalUnavailable || copy.loading}</div>
        ) : (
          <>
            <img
              key={activeSrc}
              src={activeSrc}
              alt={alt}
              draggable={false}
              onLoad={() => setLoading(false)}
              onError={() => {
                setLoading(false)
                if (activeSrc === originalSrc) setOriginalFailed(true)
                else setFailedSrc(activeSrc ?? null)
              }}
              onPointerDown={(event) => {
                if (zoom <= 1) return
                event.currentTarget.setPointerCapture(event.pointerId)
                dragStartRef.current = { x: event.clientX, y: event.clientY, offsetX: offset.x, offsetY: offset.y }
              }}
              className={`select-none object-contain touch-none transition-opacity ${loading ? 'opacity-0' : 'opacity-100'}`}
              style={{ width: 'auto', height: '100%', maxWidth: '100%', maxHeight: '100%', transform: `translate(${offset.x}px, ${offset.y}px) rotate(${exifRotation + rotation}deg) scale(${zoom})`, transformOrigin: 'center center', cursor: zoom > 1 ? 'grab' : 'default' }}
            />
            {livePhotoVideoSrc && (
              <video
                ref={liveVideoRef}
                key={livePhotoVideoSrc}
                src={livePhotoVideoSrc}
                muted={!livePhotoSoundEnabled}
                playsInline
                preload="auto"
                onEnded={() => setShowLiveVideo(false)}
                className={`pointer-events-none absolute inset-0 m-auto h-full max-h-full max-w-full object-contain transition-opacity duration-200 ${showLiveVideo ? 'opacity-100' : 'opacity-0'}`}
              />
            )}
          </>
        )}
        {loading && hasImage && <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-white/60"><div className="flex items-center gap-2 rounded-md bg-black/60 px-3 py-2"><Loader2 size={15} className="animate-spin" />{copy.loading}</div></div>}
        {originalFailed && copy.originalUnavailable && <div role="alert" className="absolute bottom-5 left-1/2 flex max-w-lg -translate-x-1/2 items-center gap-3 rounded-md border border-amber-300/25 bg-black/75 px-4 py-2 text-xs text-amber-100 backdrop-blur"><span>{copy.originalUnavailable}</span>{copy.retry && <Button type="button" variant="ghost" size="xs" onClick={retryOriginal} className="shrink-0 rounded border border-amber-100/30 px-2 py-1 text-[10px] text-amber-100 hover:bg-white/10 hover:text-amber-100">{copy.retry}</Button>}</div>}
        {hasNext && <Button type="button" variant="ghost" size="icon" aria-label={copy.next} onClick={onNext} className="absolute right-4 top-1/2 z-10 size-12 -translate-y-1/2 rounded-full bg-white/10 p-3 hover:bg-white/20 hover:text-white"><ChevronRight className="size-[22px]" /></Button>}
          </div>
        </ContextMenuTrigger>
        {contextMenu && <ContextMenuContent>{contextMenu}</ContextMenuContent>}
      </ContextMenu>
    </div>
  )
}
