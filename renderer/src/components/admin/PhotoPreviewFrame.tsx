import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/ContextMenu'
import { Button } from '@/components/ui/button'
import { useLightboxBoundedScope } from '@/components/ui/browse-area'
import { lightboxBoundedZClass } from '@/lib/ui/overlay-layers'
import { ChevronLeft, ChevronRight, Crop, ExternalLink, Image as ImageIcon, Loader2, RotateCcw, RotateCw, Square, Trash2, Volume2, VolumeX, Wand2, X, ZoomIn, ZoomOut } from 'lucide-react'
import { LivePhotoIcon } from '@/components/icons/LivePhotoIcon'
// 翻页箭头的浮出规则与视频播放器共用同一份（阈值、中线、贴边距离）。
import { resolveLightboxNavHint } from '@/components/ui/library/lightbox-nav'
import { rememberDecodedImage } from '@/lib/ui/decoded-images'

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
  /**
   * 次行点击回调（本地资源库：次行是完整磁盘路径，点一下复制）。给了才可点，
   * 外观不变——仍是那行 10px 的 muted 文本，只多一个指针光标。
   */
  onSubtitleClick?: () => void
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
  /** 同一外壳下的另一个视图（裁剪）：给了就整块取代预览的顶栏与正文。 */
  overlay?: ReactNode
  fallback?: ReactNode
}

export function PhotoPreviewFrame({
  title,
  subtitle,
  onSubtitleClick,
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
  overlay,
  fallback,
}: Props) {
  const [originalFailed, setOriginalFailed] = useState(false)
  const [originalReady, setOriginalReady] = useState(false)
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)
  const [loading, setLoading] = useState(Boolean(originalSrc || previewSrc))
  /**
   * 两块层叠的画布槽位：同一时刻只有一块是显示的，另一块在背后悄悄把下一张读好。
   *
   * 切图时不要新建 <img>、也不要先换 src 再等解码 —— 两者都会让浏览器先把这块区域
   * 清空，于是露出底色（浅色主题白、深色主题黑），看起来就是一次屏闪。这里两块
   * <img> 一直挂在那里，换图只是把 src 塞进隐藏的那一块、等它解码完，再把两者
   * 的透明度对调：新图早就在隐藏层里画好了，翻转是一次纯合成动作，中间没有空档。
   */
  const [slots, setSlots] = useState<[string | null, string | null]>([null, null])
  const [activeSlot, setActiveSlot] = useState(0)
  const slotsRef = useRef<[string | null, string | null]>([null, null])
  const activeSlotRef = useRef(0)
  /** 加载拖过一小段时间才把提示亮出来，缓存命中/解码很快的切图就完全不出现提示。 */
  const [slowLoading, setSlowLoading] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [rotation, setRotation] = useState(0)
  /** 指针落在左右哪一侧的翻页提示区里（null = 都没落）。 */
  const [navHint, setNavHint] = useState<'left' | 'right' | null>(null)
  const [showLiveVideo, setShowLiveVideo] = useState(false)
  const liveVideoVisible = Boolean(livePhotoVideoSrc && showLiveVideo)
  const [livePhotoSoundEnabled, setLivePhotoSoundEnabled] = useState(getLivePhotoSoundPreference)
  const liveVideoRef = useRef<HTMLVideoElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const dragStartRef = useRef<{ x: number, y: number, offsetX: number, offsetY: number } | null>(null)

  // 「大图浏览」的占位范围来自设置（资源库 › 个性化）：铺满整个应用窗口，或只占
  // 浏览区域那一列。判据是这一层自己落在哪：资源库把预览渲染在浏览区 `<main>` 里
  // （带 `data-library-browse-region`，见 components/ui/browse-area.tsx），收进时按
  // `absolute inset-0` 铺满那一列；后台日志等处的预览没有这层标记，仍是满窗。
  // 同一层级的裁剪 / AI 改图用同一个 hook，三者始终一致。
  const bounded = useLightboxBoundedScope(dialogRef)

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
    return () => previousFocus?.focus({ preventScroll: true })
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

  // 提示只在加载真的慢时才出现：180ms 以内解码完的切图（本地缓存里几乎都这么快）
  // 从头到尾不显示任何提示，画面直接是上一张换到下一张。
  useEffect(() => {
    if (!loading) {
      setSlowLoading(false)
      return
    }
    const timer = window.setTimeout(() => setSlowLoading(true), 180)
    return () => window.clearTimeout(timer)
  }, [loading, activeSrc])

  // 换图：把下一张塞进隐藏的那块槽位，等它解码完再把两块槽位的显隐对调。
  // 新图在隐藏层里已经画好了，对调是一次纯合成动作 —— 中间不会露出底色。
  useEffect(() => {
    if (!activeSrc) {
      slotsRef.current = [null, null]
      setSlots(slotsRef.current)
      setLoading(false)
      return
    }
    if (slotsRef.current[activeSlotRef.current] === activeSrc) {
      setLoading(false)
      return
    }
    const target = 1 - activeSlotRef.current
    const next: [string | null, string | null] = [slotsRef.current[0], slotsRef.current[1]]
    next[target] = activeSrc
    slotsRef.current = next
    setSlots(next)

    let disposed = false
    setLoading(true)
    const probe = new Image()
    probe.decoding = 'async'
    const reveal = () => {
      if (disposed) return
      activeSlotRef.current = target
      setActiveSlot(target)
      setLoading(false)
    }
    probe.onload = () => {
      if (disposed) return
      // 等解码完成再翻牌：只等 onload 的话，翻过去的那一帧可能还要现场解码，
      // 大图会露出一次底色的空档。decode() 失败也不影响显示，照常翻。
      const decoded = probe.decode?.()
      if (decoded) void decoded.then(reveal, reveal)
      else reveal()
    }
    probe.onerror = () => {
      if (disposed) return
      setLoading(false)
      // 原图读不出来就退回预览图，预览图也读不出来才交给外层 fallback。
      if (activeSrc === originalSrc) setOriginalFailed(true)
      else setFailedSrc(activeSrc)
    }
    probe.src = activeSrc
    return () => { disposed = true }
  }, [activeSrc, originalSrc])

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
    // 整块底必须是**不透明**主题底色（bg-background，浅色主题即纯白）：这是全窗口唯一
    // 还带透明度的满视口面。窗口本身是 Translucent + Acrylic，一张半透明大面会让整窗
    // 每一帧都要和背后的模糊桌面重新合成一次（2880×1800 逻辑面按 1.75× 渲染约 5M 物理像素），
    // 一旦某一帧超预算，看到的就是整窗闪一下。底色不透明后这块面直接不参与窗口级混合。
    // 满视口容器（不用 Radix Dialog）：Esc / 方向键的消费权由 keysEnabled 与叠在上层的裁剪视图
    // 共用同一个 window keydown 目标协商，Radix 的 DismissableLayer 会无条件吞掉 Esc，
    // 因此这里保留自管的满视口容器，只把内部控件换成 Nova Button。
    //
    // 收进浏览区时改 `absolute inset-0`：浮层就渲染在浏览区那一列（`<main class="relative">`）
    // 里，铺满它的定位父级即可；满窗模式下 `fixed` 不受这层嵌套影响。
    <div
      ref={dialogRef}
      className={`${bounded ? `absolute inset-0 ${lightboxBoundedZClass}` : 'fixed inset-x-0 bottom-0 top-9 z-[70]'} flex flex-col bg-background text-foreground`}
      role="dialog"
      aria-modal={bounded ? undefined : true}
      aria-label={title}
    >
      {/* 同层级的另一个视图（裁剪）直接占用这个外壳：外壳本身不重建，所以占位范围、
          底色、层级都不变，切换视图不会闪、也不会跳。
          注意这里是**盖上去**而不是把预览卸掉：卸掉会连已经解码的位图和合成层一起丢，
          返回浏览视图时大图要从头解码、分块绘制，观感就是「先白掉一半，再慢慢补全」。
          保留结构、只做 `invisible`（仍在布局里、不参与绘制、也不可聚焦）后，返回只是
          一次同帧的显隐切换。 */}
      <div
        className={overlay
          ? 'pointer-events-none invisible absolute inset-0 flex flex-col'
          : 'flex min-h-0 flex-1 flex-col'}
      >
      {/* 头部与编辑器（LocalImageCropView）同一规范：图标 + 主行 + 次行；工具栏按
          功能分组（Live ／ 原图与缩放 ／ 旋转 ／ 编辑），组间用编辑器同款的细分隔线。 */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border px-4">
        <div className="flex min-w-0 items-center gap-3">
          <ImageIcon size={17} className="shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <div className="truncate text-sm font-medium">{title}</div>
            {/* 次行只在真的提供了「另一条信息」时才画：根目录下的文件，相对路径就是
                文件名本身，照原样再写一遍等于同一行重复两次。给了 onSubtitleClick
                时可点（本地资源库拿来做「点击复制完整路径」），外观保持这一行原样。 */}
            {subtitle && subtitle !== title && (
              <div
                className={`truncate text-[10px] text-muted-foreground${onSubtitleClick ? ' cursor-pointer' : ''}`}
                title={onSubtitleClick ? subtitle : undefined}
                role={onSubtitleClick ? 'button' : undefined}
                tabIndex={onSubtitleClick ? 0 : undefined}
                onClick={onSubtitleClick}
                onKeyDown={onSubtitleClick ? (event: ReactKeyboardEvent<HTMLDivElement>) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return
                  event.preventDefault()
                  onSubtitleClick()
                } : undefined}
              >{subtitle}</div>
            )}
          </div>
        </div>
        {/* 工具栏整组跟随主题：底色是主题背景，按钮的颜色一律走 foreground /
            muted-foreground / destructive 这些 token，浅色主题下悬停也不会翻成黑或白。 */}
        <div className="flex items-center gap-1">
          {hasImage && (
            <>
              {livePhotoVideoSrc && (
                <Button type="button" variant="unstyled" size="sm" onClick={() => setShowLiveVideo((value) => !value)} className={`h-auto gap-2 px-3 py-2 text-xs hover:bg-foreground/10 hover:text-emerald-600 dark:hover:text-emerald-400 ${showLiveVideo ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground'}`} aria-label="Toggle Live Photo video">
                  {showLiveVideo ? <Square className="size-3.5" /> : <LivePhotoIcon size={15} />}
                  Live
                </Button>
              )}
              {livePhotoVideoSrc && (
                <Button
                  type="button"
                  variant="unstyled"
                  size="icon-sm"
                  onClick={toggleLivePhotoSound}
                  className={`hover:bg-foreground/10 hover:text-emerald-600 dark:hover:text-emerald-400 ${livePhotoSoundEnabled ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground'}`}
                  title={livePhotoSoundEnabled ? 'Mute Live Photo' : 'Enable Live Photo sound'}
                  aria-label={livePhotoSoundEnabled ? 'Mute Live Photo' : 'Enable Live Photo sound'}
                >
                  {livePhotoSoundEnabled ? <Volume2 className="size-4" /> : <VolumeX className="size-4" />}
                </Button>
              )}
              {livePhotoVideoSrc && <span className="mx-1 h-5 w-px shrink-0 bg-border" />}
              <Button type="button" variant="unstyled" size="icon-sm" onClick={() => setZoomLevel(zoom - 0.25)} className="hover:bg-foreground/10 hover:text-foreground" aria-label={copy.zoomOut}><ZoomOut className="size-[17px]" /></Button>
              <Button type="button" variant="unstyled" size="sm" onClick={resetView} className="h-auto w-12 px-1 text-[10px] font-normal text-muted-foreground hover:bg-foreground/10 hover:text-foreground" aria-label={copy.resetZoom}>{Math.round(zoom * 100)}%</Button>
              <Button type="button" variant="unstyled" size="icon-sm" onClick={() => setZoomLevel(zoom + 0.25)} className="hover:bg-foreground/10 hover:text-foreground" aria-label={copy.zoomIn}><ZoomIn className="size-[17px]" /></Button>
              {(copy.rotateCounterclockwise || copy.rotateClockwise) && <span className="mx-1 h-5 w-px shrink-0 bg-border" />}
              {copy.rotateCounterclockwise && <Button type="button" variant="unstyled" size="icon-sm" onClick={() => setRotation((value) => value - 90)} className="hover:bg-foreground/10 hover:text-foreground" title={copy.rotateCounterclockwise} aria-label={copy.rotateCounterclockwise}><RotateCcw className="size-[17px]" /></Button>}
              {copy.rotateClockwise && <Button type="button" variant="unstyled" size="icon-sm" onClick={() => setRotation((value) => value + 90)} className="hover:bg-foreground/10 hover:text-foreground" title={copy.rotateClockwise} aria-label={copy.rotateClockwise}><RotateCw className="size-[17px]" /></Button>}
              {(onEdit || onRepaint) && (
                <>
                  <span className="mx-1 h-5 w-px shrink-0 bg-border" />
                  {onEdit && copy.edit && (
                    <Button type="button" variant="unstyled" size="sm" onClick={onEdit} className="h-auto gap-2 px-3 py-2 text-xs hover:bg-foreground/10 hover:text-foreground" title={copy.edit} aria-label={copy.edit}><Crop className="size-[15px]" />{copy.edit}</Button>
                  )}
                  {onRepaint && copy.repaint && (
                    <Button type="button" variant="unstyled" size="sm" onClick={onRepaint} className="h-auto gap-2 px-3 py-2 text-xs hover:bg-foreground/10 hover:text-foreground" title={copy.repaint} aria-label={copy.repaint}><Wand2 className="size-[15px]" />{copy.repaint}</Button>
                  )}
                </>
              )}
            </>
          )}
          {onOpenSystem && copy.openSystem && <Button type="button" variant="unstyled" size="icon-sm" onClick={onOpenSystem} className="hover:bg-foreground/10 hover:text-foreground" title={copy.openSystem} aria-label={copy.openSystem}><ExternalLink className="size-[17px]" /></Button>}
          {/* 顶栏删除（与 Del 键同一动作）；只传 onDelete 而没传 copy.delete 的调用方仍只监听 Del 键。 */}
          {onDelete && copy.delete && (
            <Button
              type="button"
              variant="unstyled"
              size="icon-sm"
              onClick={onDelete}
              disabled={deleteDisabled}
              className={`${deleteDisabled ? 'cursor-not-allowed text-foreground/30' : 'text-destructive hover:bg-destructive/15 hover:text-destructive'}`}
              title={copy.delete}
              aria-label={copy.delete}
            >
              <Trash2 className="size-[17px]" />
            </Button>
          )}
          <Button ref={closeButtonRef} type="button" variant="unstyled" size="icon-sm" onClick={onClose} className="hover:bg-foreground/10 hover:text-foreground" aria-label={copy.close}><X className="size-[19px]" /></Button>
        </div>
      </header>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            ref={stageRef}
            className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-5"
        onWheel={(event) => {
          if (!hasImage || !event.ctrlKey) return
          event.preventDefault()
          setZoomLevel(zoom + (event.deltaY < 0 ? 0.15 : -0.15))
        }}
        onPointerMove={(event) => {
          // 翻页按钮平时藏起来，只在指针进到左右两侧那一条、且高度与按钮本身齐平的
          // 区域里才浮出来。用指针位置算而不是盖一层热区：热区会挡住放大后的拖动平移。
          const rect = stageRef.current?.getBoundingClientRect()
          if (rect) {
            setNavHint(resolveLightboxNavHint(
              { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right },
              event.clientX,
              event.clientY,
            ))
          }
          const start = dragStartRef.current
          if (!start) return
          setOffset({ x: start.offsetX + event.clientX - start.x, y: start.offsetY + event.clientY - start.y })
        }}
        onPointerLeave={() => setNavHint(null)}
        onPointerUp={() => { dragStartRef.current = null }}
        onPointerCancel={() => { dragStartRef.current = null }}
      >
        {hasPrevious && <Button type="button" variant="unstyled" size="icon" aria-label={copy.previous} onClick={onPrevious} className={`absolute left-4 top-1/2 z-10 size-12 -translate-y-1/2 rounded-full bg-foreground/10 p-3 transition-opacity duration-150 hover:bg-foreground/20 hover:text-foreground focus-visible:opacity-100 ${navHint === 'left' ? 'opacity-100' : 'pointer-events-none opacity-0'}`}><ChevronLeft className="size-[22px]" /></Button>}
        {imageFailed || !activeSrc ? (
          fallback ?? <div className="text-sm text-muted-foreground">{copy.originalUnavailable || copy.loading}</div>
        ) : (
          <>
            {/* 两块槽位永远叠在同一个格子里：显示的那块是当前图，隐藏的那块已经把
                下一张画好了 —— 切换只是把透明度对调，两层都已有内容，不会露出底色。
                行列都写成 1fr：格子高度必须是确定的，`height: 100%` 的图才能按舞台高度缩放。 */}
            <div className="pointer-events-none grid size-full grid-cols-1 grid-rows-1 place-items-center">
              {slots.map((slotSrc, index) => (slotSrc ? (
                <img
                  key={index}
                  src={slotSrc}
                  alt={index === activeSlot ? alt : ''}
                  aria-hidden={index !== activeSlot || liveVideoVisible}
                  draggable={false}
                  // 登记这张已经解码完的元素：编辑器（裁剪）要立刻把同一张图画进
                  // canvas，拿它同步 drawImage 才不会在切视图时闪一帧空白。
                  onLoad={(event) => rememberDecodedImage(slotSrc, event.currentTarget)}
                  onPointerDown={(event) => {
                    if (index !== activeSlot) return
                    if (zoom <= 1) return
                    event.currentTarget.setPointerCapture(event.pointerId)
                    dragStartRef.current = { x: event.clientX, y: event.clientY, offsetX: offset.x, offsetY: offset.y }
                  }}
                  // 不做淡入淡出：两层叠加时半透明度会把两张照片混成一片发白的画面，
                  // 观感反而像一次闪屏。当前这张压在上面（z-10），翻牌是一次同帧的显隐
                  // 互换 —— 即使新层慢了一帧，下面那张旧的还盖着，露不出底色。
                  className={`col-start-1 row-start-1 select-none object-contain ${index === activeSlot && !liveVideoVisible ? 'relative z-10 pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'}`}
                  style={{ width: 'auto', height: '100%', maxWidth: '100%', maxHeight: '100%', transform: `translate(${offset.x}px, ${offset.y}px) rotate(${exifRotation + rotation}deg) scale(${zoom})`, transformOrigin: 'center center', cursor: zoom > 1 ? 'grab' : 'default' }}
                />
              ) : null))}
              {livePhotoVideoSrc && (
                <video
                  ref={liveVideoRef}
                  key={livePhotoVideoSrc}
                  src={livePhotoVideoSrc}
                  muted={!livePhotoSoundEnabled}
                  playsInline
                  preload="auto"
                  onEnded={() => setShowLiveVideo(false)}
                  aria-hidden={!liveVideoVisible}
                  className={`pointer-events-none col-start-1 row-start-1 h-full w-auto max-h-full max-w-full object-contain ${liveVideoVisible ? 'opacity-100' : 'opacity-0'}`}
                />
              )}
            </div>
          </>
        )}
        {slowLoading && hasImage && !imageFailed && <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-muted-foreground"><div className="flex items-center gap-2 rounded-md border border-border bg-popover px-3 py-2 text-popover-foreground shadow-sm"><Loader2 size={15} className="animate-spin" />{copy.loading}</div></div>}
        {originalFailed && copy.originalUnavailable && <div role="alert" className="absolute bottom-5 left-1/2 flex max-w-lg -translate-x-1/2 items-center gap-3 rounded-md border border-amber-600/30 bg-amber-50 px-4 py-2 text-xs text-amber-900 shadow-sm dark:border-amber-400/30 dark:bg-amber-950 dark:text-amber-100"><span>{copy.originalUnavailable}</span>{copy.retry && <Button type="button" variant="unstyled" size="xs" onClick={retryOriginal} className="shrink-0 rounded border border-amber-600/30 px-2 py-1 text-[10px] text-amber-900 hover:bg-amber-100 hover:text-amber-900 dark:border-amber-100/30 dark:text-amber-100 dark:hover:bg-amber-100/10 dark:hover:text-amber-100">{copy.retry}</Button>}</div>}
        {hasNext && <Button type="button" variant="unstyled" size="icon" aria-label={copy.next} onClick={onNext} className={`absolute right-4 top-1/2 z-10 size-12 -translate-y-1/2 rounded-full bg-foreground/10 p-3 transition-opacity duration-150 hover:bg-foreground/20 hover:text-foreground focus-visible:opacity-100 ${navHint === 'right' ? 'opacity-100' : 'pointer-events-none opacity-0'}`}><ChevronRight className="size-[22px]" /></Button>}
          </div>
        </ContextMenuTrigger>
        {contextMenu && <ContextMenuContent>{contextMenu}</ContextMenuContent>}
      </ContextMenu>
      </div>
      {overlay}
    </div>
  )
}
