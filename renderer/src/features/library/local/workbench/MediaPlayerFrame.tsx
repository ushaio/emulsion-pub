import { ScrollArea } from '@/components/ui/scroll-area'
import { observeLayoutSize } from '@/lib/ui/observe-layout-size'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Download, Expand, ExternalLink, Film, ListVideo, Loader2, Music,
  Pause, Play, Repeat, Scissors, Trash2, Volume2, VolumeX, X, ZoomIn, ZoomOut,
} from 'lucide-react'
import { localLibraryApi } from '@/features/library/local/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useLightboxBoundedScope } from '@/components/ui/browse-area'
import { resolveLightboxNavHint } from '@/components/ui/library/lightbox-nav'
import type { LightboxNavHint } from '@/components/ui/library/lightbox-nav'
import { lightboxBoundedZClass } from '@/lib/ui/overlay-layers'
import { cn } from '@/lib/utils'
import { formatTimecode, isAudioAsset, isVideoAsset } from '@/features/library/local/types'
import type { LocalAsset, LocalAssetClip } from '@/features/library/local/types'
import type { LocalLibraryCopy } from '@/features/library/local/copy'
import { assetDiskPath } from './workbench-shared'
import { captureAndUploadVideoPoster } from './poster'
import { useAssetClips, useClipExport } from './useAssetClips'
import { FfmpegInstallHint } from './FfmpegInstallHint'

// The subset of LocalAsset the player needs. A synthetic target can be built
// from a clip record when playback is opened from a clip list.
export type MediaPlayTarget = Pick<LocalAsset,
  'id' | 'fileName' | 'displayTitle' | 'format' | 'category' | 'relativePath' | 'extension' | 'byteSize' | 'durationMs' | 'width' | 'height' | 'previewStatus' | 'originalUrl' | 'modifiedAtNs' | 'previewUrl'
>

interface Props {
  target: MediaPlayTarget
  copy: LocalLibraryCopy
  /** 资源库根目录（绝对路径）：顶栏次行显示完整路径，与照片 / 文件预览一致。 */
  rootPath?: string
  initialClip?: { startMs: number, endMs: number, title?: string } | null
  onClose: () => void
  onOpenSystem?: () => void
  onPrevious?: () => void
  onNext?: () => void
  hasPrevious?: boolean
  hasNext?: boolean
  onClipsChanged?: (clips: LocalAssetClip[]) => void
}

interface ActiveRange {
  startMs: number
  endMs: number
  label: string
}

const PLAYBACK_RATES = [0.5, 1, 1.5, 2]
const CLIP_MARKER_COLORS = ['#38bdf8', '#a78bfa', '#f472b6', '#fbbf24', '#34d399']
// 稳定引用：切片数据还没跟上新资源时拿它顶着，避免每次渲染都新建一个空数组。
const EMPTY_CLIPS: LocalAssetClip[] = []
// 剪辑层首帧还没量到高度前的兜底估值（时间轴 h-16 + 传输行 + 标记行 ≈ 这个量级）。
// 先用它让位，ResizeObserver 回来之后立刻改正，避免第一帧被面板压住。
const TRIM_PANEL_MIN_HEIGHT = 168

// Timeline zoom: the view is a [start, end] window over the media duration;
// null means the full timeline is visible. The floor keeps a few frames on
// screen so the ruler stays readable at maximum zoom.
const TIMELINE_MIN_SPAN_MS = 250
const TIMELINE_ZOOM_FACTOR = 0.78

// Ruler tick candidates (ms). The first interval wide enough to keep major
// ticks ~72px apart wins; minors subdivide by 5.
const TICK_INTERVALS_MS = [100, 200, 500, 1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000, 300000, 600000, 1800000, 3600000]
const TICK_TARGET_PX = 72

// 静帧态取哪一帧当封面。0.4s 是「一进片头就是黑场」和「封面太平凡」之间的折中：
// 再往后挑（比如片长的 1/3）要额外 seek 一次，切换资源时这个代价会被放大。
const STILL_COVER_MAX_SECONDS = 0.4
// 元数据已到、但封面帧迟迟没解出来（部分编码不支持精确 seek）时，最多再等这么久
// 就把海报层让开，宁可显示第一帧也不要一直糊着一张缩略图。
const STILL_FALLBACK_MS = 600

// requestVideoFrameCallback is not in every TS lib version; probe it defensively.
type FrameCallbackVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: (now: number, metadata: { mediaTime: number }) => void) => number
  cancelVideoFrameCallback?: (handle: number) => void
}

export function MediaPlayerFrame({
  target, copy, rootPath = '', initialClip, onClose, onOpenSystem, onPrevious, onNext, hasPrevious = false, hasNext = false, onClipsChanged,
}: Props) {
  const clipsCopy = copy.clips
  const videoRef = useRef<HTMLVideoElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const timelineRef = useRef<HTMLDivElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const frameRef = useRef<HTMLDivElement>(null)
  const draggingTimelineRef = useRef(false)
  const stillFallbackRef = useRef<number | null>(null)

  // 与大图预览同一份设置：收进浏览区，还是铺满整个应用窗口（见 PhotoPreviewFrame）。
  // 判据取浮层自己的根节点落在哪个 DOM 区域，不再走 React context。
  const bounded = useLightboxBoundedScope(frameRef)

  const [durationMs, setDurationMs] = useState(target.durationMs ?? 0)
  const [currentTimeMs, setCurrentTimeMs] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [muted, setMuted] = useState(false)
  const [rateIndex, setRateIndex] = useState(1)
  const [loopSelection, setLoopSelection] = useState(true)
  const [markIn, setMarkIn] = useState<number | null>(null)
  const [markOut, setMarkOut] = useState<number | null>(null)
  const [activeRange, setActiveRange] = useState<ActiveRange | null>(null)
  // 默认是**静帧态**：只显示封面帧，不显示时间轴与传输条。空格（或指针悬停）
  // 才把控制浮层请出来 —— 这样从上一张图片切进视频时，画面不会突然换成一整块播放器。
  const [chrome, setChrome] = useState(false)
  const [hovering, setHovering] = useState(false)
  // 翻页箭头和大图完全同一套手感：平时藏起来，指针进到画面中线附近、且贴近左右边缘才淡入。
  const [navHint, setNavHint] = useState<LightboxNavHint>(null)
  // 剪辑层与片段列表是两个独立的浮层，都浮在画面上，不占布局高度。
  const [trimOpen, setTrimOpen] = useState(false)
  const [listOpen, setListOpen] = useState(false)
  // 剪辑层是浮层，但画面必须给它让位：量出它的真实高度，再把这部分从画面区的
  // 下内边距里扣掉，`object-contain` 会自己按剩下的空间重新算比例，等于「点开剪辑
  // 画面自动缩小一格」，而不是被面板压住一截。
  const trimPanelRef = useRef<HTMLDivElement>(null)
  const [trimPanelHeight, setTrimPanelHeight] = useState(0)
  // 封面帧是否已经解出来：在此之前压着 previewUrl 海报，避免切换时黑一下。
  // 记的是「哪一版资源的封面已就绪」而不是布尔值 —— 换资源的那一帧如果还留着
  // 上一张的 true，海报层就先被撤掉，新视频还没 seek 出画面，中间会闪一次黑。
  const [stillReadyFor, setStillReadyFor] = useState<string | null>(null)
  const [editingClipId, setEditingClipId] = useState<string | null>(null)
  const [editingTitle, setEditingTitle] = useState('')
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [mediaError, setMediaError] = useState(false)
  // Timeline zoom window; null = full view. Reset whenever the asset or its
  // duration changes.
  const [view, setView] = useState<[number, number] | null>(null)
  const [timelineWidth, setTimelineWidth] = useState(0)
  // Frame rate: assumed 30 until playback calibrates it from presented-frame
  // timestamps, then frame stepping is exact.
  const [calibratedFps, setCalibratedFps] = useState<number | null>(null)

  const isVideo = isVideoAsset(target)
  const isAudio = isAudioAsset(target)
  const title = target.displayTitle || target.fileName
  // 顶栏次行是完整磁盘路径（与照片 / 文件预览同一份算法），没有根目录时退回库内相对路径。
  const diskPath = rootPath ? assetDiskPath(target, rootPath) : target.relativePath
  const stillReady = stillReadyFor === target.id
  const transportVisible = chrome || hovering

  const { clips, forAssetId, loading: clipsLoading, error: clipsError, createClip, updateClip, deleteClip } = useAssetClips(target.id)
  // 切资源时 useAssetClips 里还留着上一条的片段，等新数据回来之前一律当空处理：
  // 列表、时间轴标记、数量角标都不该闪一下别人的片段。
  const assetClips = forAssetId === target.id ? clips : EMPTY_CLIPS
  const exportState = useClipExport({
    completed: clipsCopy.exportCompleted,
    failed: clipsCopy.exportFailed,
    cancelled: clipsCopy.exportCancelled,
    ffmpegMissingBody: clipsCopy.ffmpegMissingBody,
  })

  const viewStart = view?.[0] ?? 0
  const viewEnd = view?.[1] ?? durationMs
  const viewSpan = Math.max(1, viewEnd - viewStart)

  useEffect(() => {
    if (forAssetId !== target.id) return
    onClipsChanged?.(clips)
  }, [clips, forAssetId, onClipsChanged, target.id])

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeButtonRef.current?.focus()
    return () => previousFocus?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    const message = exportState.exportMessage ?? clipsError
    setStatusMessage(message)
  }, [exportState.exportMessage, clipsError])

  // A new asset (or a duration learned from metadata) restarts the timeline
  // at full zoom-out.
  useEffect(() => {
    setView(null)
  }, [target.id, durationMs])

  // 切到下一个资源：**不 remount** `<video>`（同一元素只换 src），所以这里把
  // 按资源累积的状态全部手动复位。封面层重新压回来，等新的封面帧解出来再让开。
  useEffect(() => {
    const video = videoRef.current
    video?.pause()
    if (stillFallbackRef.current !== null) {
      window.clearTimeout(stillFallbackRef.current)
      stillFallbackRef.current = null
    }
    setPlaying(false)
    setCurrentTimeMs(0)
    // 时长也要跟着换：外壳常驻之后，旧资源的 duration 会一直挂到新资源元数据到达，
    // 期间时间轴和时间码显示的都是上一条片子的长度。
    setDurationMs(target.durationMs ?? 0)
    setActiveRange(null)
    setMarkIn(null)
    setMarkOut(null)
    setTrimOpen(false)
    setChrome(false)
    setEditingClipId(null)
    setMediaError(false)
    setStillReadyFor(null)
  }, [target.id])

  useEffect(() => () => {
    if (stillFallbackRef.current !== null) window.clearTimeout(stillFallbackRef.current)
  }, [])

  // Track the ruler width so tick density can adapt to the real pixel space.
  useEffect(() => {
    const element = timelineRef.current
    if (!element) return
    return observeLayoutSize(element, ({ contentRect: { width } }) => {
      if (width > 0) setTimelineWidth(width)
    })
  }, [trimOpen])

  // 剪辑层高度：面板里换成不同的行（选区、导出提示）时高度会变，画面要让的位也得跟着变。
  useEffect(() => {
    const element = trimPanelRef.current
    if (!element) return
    return observeLayoutSize(element, ({ contentRect: { height } }) => {
      if (height > 0) setTrimPanelHeight(Math.round(height))
    })
  }, [trimOpen])

  // Ref mirrors: the rAF progress loop and the wheel handler must always read
  // the latest state without re-subscribing.
  const activeRangeRef = useRef<ActiveRange | null>(null)
  useEffect(() => { activeRangeRef.current = activeRange }, [activeRange])
  const loopSelectionRef = useRef(loopSelection)
  useEffect(() => { loopSelectionRef.current = loopSelection }, [loopSelection])
  const viewRef = useRef<[number, number] | null>(null)
  useEffect(() => { viewRef.current = view }, [view])
  const durationMsRef = useRef(durationMs)
  useEffect(() => { durationMsRef.current = durationMs }, [durationMs])

  const seekTo = useCallback((ms: number) => {
    const video = videoRef.current
    if (!video) return
    const total = durationMsRef.current
    const boundedTime = Math.max(0, total > 0 ? Math.min(ms, total) : ms)
    video.currentTime = boundedTime / 1000
    setCurrentTimeMs(boundedTime)
  }, [])

  const playRange = useCallback((range: ActiveRange) => {
    setActiveRange(range)
    setChrome(true)
    setStillReadyFor(target.id)
    const video = videoRef.current
    if (!video) return
    video.currentTime = range.startMs / 1000
    setCurrentTimeMs(range.startMs)
    void video.play().catch(() => {})
  }, [])

  // Opened with a specific clip (e.g. from the clip list): play it directly.
  // 外壳现在跨资源常驻（不再 remount），而 initialClip 是父层每次渲染新建的对象，
  // 所以用「资源 + 区间」做一次性标记，免得父层重渲染就把同一个片段从头再播一遍。
  const playedInitialClipRef = useRef<string | null>(null)
  useEffect(() => {
    if (!initialClip || durationMs <= 0) return
    const key = `${target.id}:${initialClip.startMs}:${initialClip.endMs}`
    if (playedInitialClipRef.current === key) return
    playedInitialClipRef.current = key
    playRange({ startMs: initialClip.startMs, endMs: initialClip.endMs, label: initialClip.title || '' })
  }, [initialClip, durationMs, playRange, target.id])

  const handleLoadedMetadata = () => {
    const video = videoRef.current
    if (!video) return
    const loadedDuration = Number.isFinite(video.duration) ? Math.round(video.duration * 1000) : 0
    if (loadedDuration > 0) setDurationMs(loadedDuration)
    // Backfill metadata Go could not parse (audio durations, video dimensions)
    // and capture the grid poster for videos without one.
    if (loadedDuration > 0 && (loadedDuration !== target.durationMs || (isVideo && target.width === 0))) {
      void localLibraryApi.reportAssetMediaMetadata(
        target.id,
        loadedDuration,
        video.videoWidth || 0,
        video.videoHeight || 0,
      ).catch(() => {})
    }
    if (isVideo && target.previewStatus === 'pending') {
      void captureAndUploadVideoPoster(target)
    }
    // 静帧态：把播放头停在封面帧上，等 onSeeked 解出真正的全分辨率画面。
    // 海报只有 352px 短边（LIBRARY_THUMBNAIL_SHORT_EDGE），全屏当封面一定糊，
    // 所以它只负责「切换的瞬间不黑屏」。
    if (!isAudio && loadedDuration > 0 && video.paused) {
      const coverSeconds = Math.min(STILL_COVER_MAX_SECONDS, loadedDuration / 3000)
      try {
        video.currentTime = coverSeconds
        setCurrentTimeMs(Math.round(coverSeconds * 1000))
      } catch {
        setStillReadyFor(target.id)
      }
      if (stillFallbackRef.current !== null) window.clearTimeout(stillFallbackRef.current)
      stillFallbackRef.current = window.setTimeout(() => {
        stillFallbackRef.current = null
        setStillReadyFor(target.id)
      }, STILL_FALLBACK_MS)
    } else {
      setStillReadyFor(target.id)
    }
  }

  // fps calibration: requestVideoFrameCallback reports the media timestamp of
  // every presented frame; the median gap between consecutive frames is the
  // frame duration. Until enough playback has happened, frame stepping uses
  // the 30fps default.
  const fpsRef = useRef(30)
  useEffect(() => {
    const video = videoRef.current as FrameCallbackVideo | null
    if (!video || isAudio || typeof video.requestVideoFrameCallback !== 'function') return
    let cancelled = false
    let handle = 0
    const samples: number[] = []
    const onFrame = (_now: number, metadata: { mediaTime: number }) => {
      if (cancelled) return
      samples.push(metadata.mediaTime)
      if (samples.length > 14) samples.shift()
      if (samples.length >= 8) {
        const deltas: number[] = []
        for (let index = 1; index < samples.length; index += 1) {
          const delta = samples[index] - samples[index - 1]
          if (delta > 0.004 && delta < 0.2) deltas.push(delta)
        }
        if (deltas.length >= 4) {
          deltas.sort((left, right) => left - right)
          const median = deltas[Math.floor(deltas.length / 2)]
          const fps = Math.round(1 / median)
          if (fps >= 8 && fps <= 240 && fps !== fpsRef.current) {
            fpsRef.current = fps
            setCalibratedFps(fps)
          }
        }
      }
      handle = video.requestVideoFrameCallback!(onFrame)
    }
    handle = video.requestVideoFrameCallback(onFrame)
    return () => {
      cancelled = true
      if (typeof video.cancelVideoFrameCallback === 'function') video.cancelVideoFrameCallback(handle)
    }
  }, [target.id, isAudio])

  const stepFrames = useCallback((direction: number) => {
    const video = videoRef.current
    if (!video || durationMsRef.current <= 0) return
    video.pause()
    setChrome(true)
    setStillReadyFor(target.id)
    const frameMs = 1000 / fpsRef.current
    seekTo(Math.round(video.currentTime * 1000 + direction * frameMs))
  }, [seekTo])

  // 片段边界与循环逻辑：播放位置越过 activeRange 终点时循环或暂停。
  // 播放越过缩放窗口边缘时自动平移，让播放头始终可见。
  const handlePlaybackPosition = (timeMs: number) => {
    setCurrentTimeMs(timeMs)
    const range = activeRangeRef.current
    const video = videoRef.current
    if (!range || !video) return
    if (timeMs >= range.endMs - 40) {
      if (loopSelectionRef.current) {
        video.currentTime = range.startMs / 1000
        setCurrentTimeMs(range.startMs)
      } else {
        video.pause()
      }
    }
    const currentView = viewRef.current
    const total = durationMsRef.current
    if (currentView && total > 0) {
      const span = currentView[1] - currentView[0]
      if (timeMs >= currentView[1] - span * 0.05 || timeMs < currentView[0]) {
        const nextStart = Math.min(Math.max(0, Math.round(timeMs - span * 0.1)), Math.max(0, total - span))
        setView([nextStart, nextStart + span])
      }
    }
  }

  const handleTimeUpdate = () => {
    const video = videoRef.current
    if (!video) return
    handlePlaybackPosition(video.currentTime * 1000)
  }

  // Chromium 的 timeupdate 事件最稀疏时约 1 秒才触发一次，单独依赖它会让
  // 时间轴一秒一跳。播放期间改用 requestAnimationFrame 每帧读取
  // video.currentTime，进度条与时间码因此是逐帧平滑的；拖动时间轴时让位
  // 给指针事件驱动的 seek。
  useEffect(() => {
    if (!playing) return
    const tick = () => {
      const video = videoRef.current
      if (video && !draggingTimelineRef.current) {
        handlePlaybackPosition(video.currentTime * 1000)
      }
    }
    let frame = requestAnimationFrame(function loop() {
      tick()
      frame = requestAnimationFrame(loop)
    })
    return () => cancelAnimationFrame(frame)
  }, [playing])

  const togglePlay = useCallback(() => {
    const video = videoRef.current
    if (!video) return
    setChrome(true)
    setStillReadyFor(target.id)
    if (video.paused) {
      if (activeRange && (video.currentTime * 1000 < activeRange.startMs || video.currentTime * 1000 >= activeRange.endMs - 40)) {
        video.currentTime = activeRange.startMs / 1000
      }
      void video.play().catch(() => {})
    } else {
      video.pause()
    }
  }, [activeRange])

  const markInAt = useCallback(() => {
    setChrome(true)
    setMarkIn(Math.round(currentTimeMs))
  }, [currentTimeMs])

  const markOutAt = useCallback(() => {
    setChrome(true)
    setMarkOut(Math.round(currentTimeMs))
  }, [currentTimeMs])

  const selection = markIn !== null && markOut !== null && markOut - markIn >= 200
    ? { startMs: Math.min(markIn, markOut), endMs: Math.max(markIn, markOut) }
    : null

  const addClip = async () => {
    const range = selection
      ? { startMs: selection.startMs, endMs: selection.endMs }
      : durationMs > 0
        ? { startMs: 0, endMs: durationMs }
        : null
    if (!range) return
    const fallbackTitle = `${formatTimecode(range.startMs)} - ${formatTimecode(range.endMs)}`
    const created = await createClip({ title: fallbackTitle, startMs: range.startMs, endMs: range.endMs })
    if (created) {
      setMarkIn(null)
      setMarkOut(null)
      setListOpen(true)
      setTrimOpen(true)
    }
  }

  const clearSelection = () => {
    setMarkIn(null)
    setMarkOut(null)
    setActiveRange(null)
  }

  const zoomAt = useCallback((ratio: number, factor: number) => {
    setView((previous) => {
      const total = durationMsRef.current
      if (total <= 0) return previous
      const start = previous?.[0] ?? 0
      const end = previous?.[1] ?? total
      const span = end - start
      if (span <= 0) return previous
      const anchor = start + ratio * span
      const nextSpan = Math.min(total, Math.max(TIMELINE_MIN_SPAN_MS, Math.round(span * factor)))
      let nextStart = Math.round(anchor - ratio * nextSpan)
      if (nextStart < 0) nextStart = 0
      if (nextStart + nextSpan > total) nextStart = total - nextSpan
      return nextSpan >= total ? null : [nextStart, nextStart + nextSpan]
    })
  }, [])

  const zoomIn = useCallback(() => zoomAt(0.5, TIMELINE_ZOOM_FACTOR), [zoomAt])
  const zoomOut = useCallback(() => zoomAt(0.5, 1 / TIMELINE_ZOOM_FACTOR), [zoomAt])

  // React's onWheel is passive; the timeline needs preventDefault so the
  // wheel zooms instead of scrolling the page.
  useEffect(() => {
    const element = timelineRef.current
    if (!element) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const total = durationMsRef.current
      if (total <= 0) return
      const bounds = element.getBoundingClientRect()
      const ratio = Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width))
      zoomAt(ratio, event.deltaY < 0 ? TIMELINE_ZOOM_FACTOR : 1 / TIMELINE_ZOOM_FACTOR)
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [zoomAt, trimOpen])

  const seekFromPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    const element = timelineRef.current
    if (!element || durationMs <= 0) return
    const bounds = element.getBoundingClientRect()
    const ratio = (event.clientX - bounds.left) / bounds.width
    const currentView = viewRef.current
    if (!currentView) {
      const clamped = Math.min(1, Math.max(0, ratio))
      seekTo(Math.round(clamped * durationMs))
      return
    }
    const [start, end] = currentView
    const span = end - start
    if (ratio < 0) {
      // Dragging past the left edge while zoomed pans the window backwards.
      if (start > 0) {
        const nextStart = Math.max(0, Math.round(start - span * 0.25))
        setView([nextStart, nextStart + span])
        seekTo(nextStart)
      } else {
        seekTo(0)
      }
      return
    }
    if (ratio > 1) {
      if (end < durationMs) {
        const nextStart = Math.min(durationMs - span, Math.round(start + span * 0.25))
        setView([nextStart, nextStart + span])
        seekTo(nextStart + span)
      } else {
        seekTo(durationMs)
      }
      return
    }
    seekTo(Math.round(start + ratio * span))
  }

  // 键位契约：**方向键永远属于「换上一个 / 下一个资源」**，和图片预览完全一致 ——
  // 这正是「从图片切到视频就切不动了」的根因（以前 ←/→ 在这里被绑成 seek）。
  // 播放内的时间定位退到 J/L（Shift 加大步长）和 ,/.（逐帧）；只有剪辑层打开时，
  // 方向键才临时让给它做精确定位。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (editingClipId !== null) return
      switch (event.key) {
        case 'Escape':
          event.preventDefault()
          if (trimOpen) setTrimOpen(false)
          else if (listOpen) setListOpen(false)
          else onClose()
          break
        case ' ':
          event.preventDefault()
          if (!event.repeat) togglePlay()
          break
        case 'ArrowLeft':
          event.preventDefault()
          if (trimOpen) seekTo(currentTimeMs - (event.shiftKey ? 5000 : 1000))
          else if (onPrevious && hasPrevious) onPrevious()
          break
        case 'ArrowRight':
          event.preventDefault()
          if (trimOpen) seekTo(currentTimeMs + (event.shiftKey ? 5000 : 1000))
          else if (onNext && hasNext) onNext()
          break
        case 'j':
        case 'J':
          event.preventDefault()
          seekTo(currentTimeMs - (event.shiftKey ? 5000 : 1000))
          break
        case 'l':
        case 'L':
          event.preventDefault()
          seekTo(currentTimeMs + (event.shiftKey ? 5000 : 1000))
          break
        case ',':
          event.preventDefault()
          stepFrames(-1)
          break
        case '.':
          event.preventDefault()
          stepFrames(1)
          break
        case 'i':
        case 'I':
          event.preventDefault()
          setTrimOpen(true)
          markInAt()
          break
        case 'o':
        case 'O':
          event.preventDefault()
          setTrimOpen(true)
          markOutAt()
          break
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [currentTimeMs, editingClipId, hasNext, hasPrevious, listOpen, markInAt, markOutAt, onClose, onNext, onPrevious, seekTo, stepFrames, togglePlay, trimOpen])

  const clipMarkers = useMemo(() => assetClips.map((clip, index) => ({
    clip,
    color: CLIP_MARKER_COLORS[index % CLIP_MARKER_COLORS.length],
  })), [assetClips])

  // Media time → ruler percentage under the current zoom window.
  const toPercent = (ms: number) => ((ms - viewStart) / viewSpan) * 100
  const progressPercent = Math.min(100, Math.max(0, toPercent(currentTimeMs)))

  const { majorTicks, minorTicks, majorInterval } = useMemo(() => {
    if (durationMs <= 0 || timelineWidth < 40) return { majorTicks: [] as number[], minorTicks: [] as number[], majorInterval: 0 }
    const majorInterval = TICK_INTERVALS_MS.find((interval) => (interval / viewSpan) * timelineWidth >= TICK_TARGET_PX) ?? 3600000
    const minorInterval = majorInterval / 5
    const majors: number[] = []
    for (let time = Math.ceil(viewStart / majorInterval) * majorInterval; time <= viewEnd; time += majorInterval) majors.push(time)
    const minors: number[] = []
    if ((minorInterval / viewSpan) * timelineWidth >= 7) {
      for (let time = Math.ceil(viewStart / minorInterval) * minorInterval; time <= viewEnd; time += minorInterval) {
        if (time % majorInterval !== 0) minors.push(time)
      }
    }
    return { majorTicks: majors, minorTicks: minors, majorInterval }
  }, [durationMs, timelineWidth, viewStart, viewEnd, viewSpan])

  const formatTick = (ms: number, majorInterval: number) => {
    if (majorInterval < 1000) return `${(ms / 1000).toFixed(majorInterval <= 200 ? 2 : 1)}s`
    return formatTimecode(ms)
  }

  const frameIndex = Math.floor((currentTimeMs * fpsRef.current) / 1000)

  // 剪辑层占掉的下内边距：画面区、左右切换键都用同一份，三方才对得上同一个「画面中心」。
  const mediaBottomInset = trimOpen ? Math.max(trimPanelHeight, TRIM_PANEL_MIN_HEIGHT) + 28 : 0
  const mediaInsetStyle = mediaBottomInset > 0 ? { paddingBottom: mediaBottomInset } : undefined

  // 箭头浮出的判定要用「画面」的矩形，不是整个舞台：剪辑层让位后舞台的几何中心会掉到
  // 面板那一带，直接拿舞台矩形算，箭头会跑偏到时间轴上。舞台的 p-5 与让位值在这三处
  // （画面、箭头、封面层）是同一份，所以这里按同样的内边距还原画面矩形。
  const handleStagePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    setHovering(true)
    const rect = stageRef.current?.getBoundingClientRect()
    if (!rect) return
    const side = 20 // p-5
    setNavHint(resolveLightboxNavHint(
      {
        top: rect.top + side,
        bottom: rect.bottom - Math.max(mediaBottomInset, side),
        left: rect.left + side,
        right: rect.right - side,
      },
      event.clientX,
      event.clientY,
    ))
  }

  const commitClipTitle = async (clipId: string) => {
    const nextTitle = editingTitle.trim()
    setEditingClipId(null)
    if (!nextTitle) return
    await updateClip(clipId, { title: nextTitle })
  }

  return (
    // 与 PhotoPreviewFrame 同一套外壳：同样的 14 单位顶栏、同样的主题底色、
    // 同样的定位与层级。切进视频时只有画面内容和浮层变，框架不动 —— 这是「连得上」
    // 的前提。底色必须不透明（窗口本身是 Acrylic），理由同 PhotoPreviewFrame。
    <div
      ref={frameRef}
      className={`${bounded ? `absolute inset-0 ${lightboxBoundedZClass}` : 'fixed inset-x-0 bottom-0 top-9 z-[70]'} flex flex-col bg-background text-foreground`}
      role="dialog"
      aria-modal={bounded ? undefined : true}
      aria-label={title}
    >
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border px-4">
        <div className="flex min-w-0 items-center gap-3">
          {isAudio ? <Music size={17} className="shrink-0 text-muted-foreground" /> : <Film size={17} className="shrink-0 text-muted-foreground" />}
          <div className="min-w-0">
            <div className="truncate text-sm font-medium">{title}</div>
            {diskPath && diskPath !== title && <div className="truncate text-[10px] text-muted-foreground" title={diskPath}>{diskPath}</div>}
          </div>
        </div>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="unstyled"
            size="sm"
            onClick={() => setTrimOpen((open) => !open)}
            className={cn(
              'h-auto gap-2 px-3 py-2 text-xs hover:bg-foreground/10 hover:text-foreground',
              trimOpen ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground',
            )}
            aria-label={clipsCopy.trim}
          >
            <Scissors className="size-[15px]" />
            {clipsCopy.trim}
          </Button>
          <Button
            type="button"
            variant="unstyled"
            size="sm"
            onClick={() => setListOpen((open) => !open)}
            className={cn(
              'h-auto gap-2 px-3 py-2 text-xs hover:bg-foreground/10 hover:text-foreground',
              listOpen ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground',
            )}
            aria-label={clipsCopy.sectionTitle}
          >
            <ListVideo className="size-[15px]" />
            {clipsCopy.sectionTitle}
            {assetClips.length > 0 && <span className="rounded-full bg-foreground/15 px-1.5 text-[10px] text-foreground/70">{assetClips.length}</span>}
          </Button>
          {onOpenSystem && (
            <Button type="button" variant="unstyled" size="icon-sm" onClick={onOpenSystem} className="hover:bg-foreground/10 hover:text-foreground" title={copy.openSystem} aria-label={copy.openSystem}>
              <ExternalLink className="size-[17px]" />
            </Button>
          )}
          <Button ref={closeButtonRef} type="button" variant="unstyled" size="icon-sm" onClick={onClose} className="hover:bg-foreground/10 hover:text-foreground" aria-label={copy.close}>
            <X className="size-[19px]" />
          </Button>
        </div>
      </header>

      {/* 画面区：视频/音频的全部内容都在这一块里，剪辑层与片段列表浮在它上面。 */}
      <div
        ref={stageRef}
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-5 transition-[padding-bottom] duration-200 ease-out"
        style={mediaInsetStyle}
        onPointerMove={handleStagePointerMove}
        onPointerLeave={() => {
          setHovering(false)
          setNavHint(null)
          // 播放中指针离开就收起控制条；暂停时留着，因为那是「我现在停在这一帧」的状态。
          if (playing) setChrome(false)
        }}
      >
        {mediaError ? (
          <div className="max-w-md text-center text-sm text-muted-foreground">
            {copy.originalUnavailable}
            <div className="mt-1 text-[11px] text-muted-foreground/70">{target.format.toUpperCase()} · {isAudio ? clipsCopy.audioAsset : clipsCopy.videoAsset}</div>
          </div>
        ) : isAudio ? (
          <div className="flex flex-col items-center gap-4">
            <Music size={72} strokeWidth={1} className="text-muted-foreground/60" />
            <div className="font-mono text-4xl tabular-nums tracking-tight text-foreground/80">{formatTimecode(currentTimeMs)}</div>
            <div className="text-xs text-muted-foreground/70">{target.format.toUpperCase()}</div>
          </div>
        ) : (
          <>
            <video
              ref={videoRef}
              src={target.originalUrl}
              poster={target.previewUrl || undefined}
              playsInline
              preload="metadata"
              muted={muted}
              className="max-h-full max-w-full select-none object-contain"
              onLoadedMetadata={handleLoadedMetadata}
              onSeeked={() => setStillReadyFor(target.id)}
              onTimeUpdate={handleTimeUpdate}
              onPlay={() => { setPlaying(true); setStillReadyFor(target.id) }}
              onPause={() => setPlaying(false)}
              onError={() => { setMediaError(true); setStillReadyFor(target.id) }}
              onClick={togglePlay}
            />
            {/* 封面层：海报短边只有 352px，全屏一定糊，所以它只在「新的封面帧还没解出来」
                的这几十毫秒里顶着，切换资源时因此不会黑一下。 */}
            {target.previewUrl && (
              // 封面层必须是「和画面同一块内容区」的一层：`absolute inset-0` 用的是舞台的
              // padding box，而剪辑层让出的下内边距只会缩小内容区 —— 直接挂 img 会让海报
              // 比缩小的视频大一截、位置也对不上。所以外面再套一层同样让位的定位框。
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-5" style={mediaInsetStyle}>
                <img
                  src={target.previewUrl}
                  alt=""
                  draggable={false}
                  aria-hidden
                  onError={() => setStillReadyFor(target.id)}
                  className={cn(
                    'max-h-full max-w-full select-none object-contain transition-opacity duration-200',
                    stillReady ? 'opacity-0' : 'opacity-100',
                  )}
                />
              </div>
            )}
          </>
        )}

        {isAudio && (
          <video
            ref={videoRef}
            src={target.originalUrl}
            preload="metadata"
            muted={muted}
            className="hidden"
            onLoadedMetadata={handleLoadedMetadata}
            onTimeUpdate={handleTimeUpdate}
            onPlay={() => { setPlaying(true); setStillReadyFor(target.id) }}
            onPause={() => setPlaying(false)}
            onError={() => { setMediaError(true); setStillReadyFor(target.id) }}
          />
        )}

        {/* 静帧态唯一的播放提示：画面中央的播放键。指针一进来它就换成底部控制条。 */}
        {!playing && !transportVisible && !mediaError && (
          <Button
            type="button"
            variant="unstyled"
            size="icon"
            onClick={togglePlay}
            title={clipsCopy.playClip}
            aria-label={clipsCopy.playClip}
            className="absolute z-10 size-16 rounded-full bg-foreground/10 p-5 backdrop-blur-sm transition-colors hover:bg-foreground/20 hover:text-foreground"
          >
            <Play className="size-6" />
          </Button>
        )}

        {/* 左右切换键挂在「画面中心」而不是整个舞台的中心：剪辑层让位之后，
            舞台中心会掉到面板那一带，箭头跟着下去就压住时间轴了。 */}
        {(hasPrevious || hasNext) && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-between px-4 pb-5 pt-5" style={mediaInsetStyle}>
            {hasPrevious ? (
              <Button
                type="button"
                variant="unstyled"
                size="icon"
                aria-label={copy.previous}
                onClick={onPrevious}
                className={cn(
                  'size-12 rounded-full bg-foreground/10 p-3 transition-opacity duration-150 hover:bg-foreground/20 hover:text-foreground focus-visible:opacity-100',
                  navHint === 'left' ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0',
                )}
              >
                <ChevronLeft className="size-[22px]" />
              </Button>
            ) : <span />}
            {hasNext ? (
              <Button
                type="button"
                variant="unstyled"
                size="icon"
                aria-label={copy.next}
                onClick={onNext}
                className={cn(
                  'size-12 rounded-full bg-foreground/10 p-3 transition-opacity duration-150 hover:bg-foreground/20 hover:text-foreground focus-visible:opacity-100',
                  navHint === 'right' ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0',
                )}
              >
                <ChevronRight className="size-[22px]" />
              </Button>
            ) : <span />}
          </div>
        )}

        {/* 导出/片段相关的提示浮在画面左下角：剪辑层关掉之后，后台导出完成也不至于
            没有反馈（以前这条只写在时间轴那一行里）。 */}
        {!trimOpen && statusMessage && (
          <div className="absolute bottom-5 left-5 z-20 flex max-w-sm items-center gap-2 rounded-full border border-border bg-popover/95 px-3 py-1.5 text-[11px] text-foreground/75 shadow-lg backdrop-blur">
            {exportState.exportingClipId && <Loader2 size={12} className="animate-spin" />}
            <span className="min-w-0 flex-1 truncate">{statusMessage}</span>
            <Button type="button" variant="ghost" size="icon-xs" onClick={() => setStatusMessage(null)} className="size-5 shrink-0 text-muted-foreground hover:bg-transparent hover:text-foreground" aria-label={copy.close}><X className="size-3" /></Button>
          </div>
        )}

        {/* 播放控制条：浮在画面上，不挤压画面高度（原来的时间轴是布局里的固定一行，
            一进播放器画面就被压掉一截，这是「像换了个应用」的主要来源）。 */}
        {!trimOpen && transportVisible && (
          <div className="absolute bottom-5 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1 rounded-full border border-border bg-popover/95 py-1 pl-1.5 pr-2 shadow-lg backdrop-blur">
            <Button type="button" variant="unstyled" size="icon" onClick={togglePlay} className="rounded-full hover:bg-foreground/10 hover:text-foreground" aria-label={playing ? 'Pause' : 'Play'}>
              {playing ? <Pause className="size-[17px]" /> : <Play className="size-[17px]" />}
            </Button>
            <span className="px-1 font-mono text-[11px] tabular-nums text-muted-foreground">
              {formatTimecode(currentTimeMs, true)} / {formatTimecode(durationMs)}
            </span>
            {!isAudio && durationMs > 0 && <span className="hidden font-mono text-[10px] tabular-nums text-muted-foreground/70 sm:inline">帧 {frameIndex}{calibratedFps ? ` · ${calibratedFps}fps` : ''}</span>}
            <span className="h-4 w-px bg-border" />
            <Button
              type="button"
              variant="unstyled"
              size="xs"
              onClick={() => {
                const next = (rateIndex + 1) % PLAYBACK_RATES.length
                setRateIndex(next)
                if (videoRef.current) videoRef.current.playbackRate = PLAYBACK_RATES[next]
              }}
              className="h-auto rounded px-1.5 text-[11px] text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
              title="Playback speed"
            >
              {PLAYBACK_RATES[rateIndex]}×
            </Button>
            <Button type="button" variant="unstyled" size="icon-xs" onClick={() => setMuted((value) => !value)} className="rounded text-muted-foreground hover:bg-foreground/10 hover:text-foreground" aria-label={muted ? 'Unmute' : 'Mute'}>
              {muted ? <VolumeX className="size-[15px]" /> : <Volume2 className="size-[15px]" />}
            </Button>
          </div>
        )}

        {/* 剪辑层：时间轴 + 标记，浮在画面下沿。同一外壳里的另一个视图，不是新页面。 */}
        {trimOpen && (
          <div ref={trimPanelRef} className={cn('absolute bottom-4 left-4 z-20 rounded-xl border border-border bg-popover/95 p-3 shadow-xl backdrop-blur', listOpen ? 'right-[19.5rem]' : 'right-4')}>
            {/* Zoomable ruler + timeline */}
            {/* 时间轴保留自绘指针命中区（setPointerCapture + pointermove 连续 seek、滚轮缩放、
                片段标记点击）而不换成 Nova Slider：Slider 的受控 value/step 契约承载不了
                原始媒体时序与缩放窗口，硬换会破坏逐帧精度。 */}
            <div
              ref={timelineRef}
              className="group relative h-16 cursor-pointer touch-none select-none overflow-hidden"
              onPointerDown={(event) => {
                draggingTimelineRef.current = true
                event.currentTarget.setPointerCapture(event.pointerId)
                seekFromPointer(event)
              }}
              onPointerMove={(event) => { if (draggingTimelineRef.current) seekFromPointer(event) }}
              onPointerUp={(event) => {
                draggingTimelineRef.current = false
                event.currentTarget.releasePointerCapture(event.pointerId)
              }}
              onDoubleClick={() => setView(null)}
            >
              {/* Zoom window indicator */}
              {view && durationMs > 0 && (
                <div className="pointer-events-none absolute left-1 top-0.5 font-mono text-[9px] tabular-nums text-muted-foreground/70">
                  {formatTimecode(view[0], true)} – {formatTimecode(view[1], true)}
                </div>
              )}
              {/* Zoom controls */}
              <div className="absolute right-1 top-0.5 flex items-center gap-0.5 opacity-60 transition-opacity group-hover:opacity-100">
                <Button type="button" variant="ghost" size="icon-xs" aria-label={clipsCopy.zoomOut} title={clipsCopy.zoomOut} disabled={!view} onClick={zoomOut} onPointerDown={(event) => event.stopPropagation()} className="size-5 rounded p-1 text-muted-foreground hover:bg-foreground/10 hover:text-foreground disabled:opacity-30"><ZoomOut className="size-3" /></Button>
                <Button type="button" variant="ghost" size="icon-xs" aria-label={clipsCopy.fitTimeline} title={clipsCopy.fitTimeline} disabled={!view} onClick={() => setView(null)} onPointerDown={(event) => event.stopPropagation()} className="size-5 rounded p-1 text-muted-foreground hover:bg-foreground/10 hover:text-foreground disabled:opacity-30"><Expand className="size-3" /></Button>
                <Button type="button" variant="ghost" size="icon-xs" aria-label={clipsCopy.zoomIn} title={clipsCopy.zoomIn} disabled={viewSpan <= TIMELINE_MIN_SPAN_MS} onClick={zoomIn} onPointerDown={(event) => event.stopPropagation()} className="size-5 rounded p-1 text-muted-foreground hover:bg-foreground/10 hover:text-foreground disabled:opacity-30"><ZoomIn className="size-3" /></Button>
              </div>

              {/* Ruler ticks */}
              {durationMs > 0 && majorTicks.map((time) => (
                <div key={`major-${time}`} className="pointer-events-none absolute bottom-[26px] h-2.5 w-px bg-foreground/25" style={{ left: `${toPercent(time)}%` }}>
                  <span className="absolute -top-4 left-0 -translate-x-1/2 whitespace-nowrap font-mono text-[9px] tabular-nums text-muted-foreground/70">{formatTick(time, majorInterval)}</span>
                </div>
              ))}
              {durationMs > 0 && minorTicks.map((time) => (
                <div key={`minor-${time}`} className="pointer-events-none absolute bottom-[26px] h-1.5 w-px bg-foreground/15" style={{ left: `${toPercent(time)}%` }} />
              ))}

              {/* Hit area / track */}
              <div className="absolute inset-x-0 bottom-3 h-3 rounded-full bg-foreground/15" />
              {/* Elapsed fill */}
              <div className="pointer-events-none absolute bottom-3 h-3 rounded-full bg-foreground/40" style={{ left: 0, width: `${progressPercent}%` }} />
              {/* Clip markers */}
              {durationMs > 0 && clipMarkers.map(({ clip, color }) => (
                <div
                  key={clip.id}
                  className="absolute bottom-3 h-3 rounded-sm opacity-80 transition-opacity hover:opacity-100"
                  title={`${clip.title || formatTimecode(clip.startMs)} · ${formatTimecode(clip.startMs)} - ${formatTimecode(clip.endMs)}`}
                  style={{
                    left: `${toPercent(clip.startMs)}%`,
                    width: `${Math.max(0.4, ((clip.endMs - clip.startMs) / viewSpan) * 100)}%`,
                    backgroundColor: color,
                  }}
                  onPointerDown={(event) => {
                    event.stopPropagation()
                    playRange({ startMs: clip.startMs, endMs: clip.endMs, label: clip.title })
                  }}
                />
              ))}
              {/* Active clip range */}
              {activeRange && durationMs > 0 && (
                <div
                  className="absolute bottom-2 h-7 rounded-sm border border-emerald-500/50 bg-emerald-500/15"
                  style={{
                    left: `${toPercent(activeRange.startMs)}%`,
                    width: `${Math.max(0.5, ((activeRange.endMs - activeRange.startMs) / viewSpan) * 100)}%`,
                  }}
                  title={activeRange.label}
                />
              )}
              {/* Selection preview */}
              {selection && durationMs > 0 && (
                <div
                  className="absolute bottom-2 h-7 rounded-sm border border-sky-500/60 bg-sky-500/20"
                  style={{
                    left: `${toPercent(selection.startMs)}%`,
                    width: `${Math.max(0.5, ((selection.endMs - selection.startMs) / viewSpan) * 100)}%`,
                  }}
                />
              )}
              {/* Playhead */}
              <div className="pointer-events-none absolute bottom-2 h-5 rounded bg-foreground shadow transition-transform group-hover:scale-y-110" style={{ left: `calc(${progressPercent}% - 2px)`, width: 4 }} />
              {/* Mark in / out handles */}
              {markIn !== null && durationMs > 0 && (
                <div className="absolute bottom-[30px] flex flex-col items-center" style={{ left: `${toPercent(markIn)}%` }} title={clipsCopy.markIn}>
                  <span className="h-2 w-2 -translate-x-1/2 rounded-full bg-sky-500" />
                  <span className="-translate-x-1/2 text-[9px] text-sky-600 dark:text-sky-400">I</span>
                </div>
              )}
              {markOut !== null && durationMs > 0 && (
                <div className="absolute bottom-[30px] flex flex-col items-center" style={{ left: `${toPercent(markOut)}%` }} title={clipsCopy.markOut}>
                  <span className="h-2 w-2 -translate-x-1/2 rounded-full bg-amber-500" />
                  <span className="-translate-x-1/2 text-[9px] text-amber-600 dark:text-amber-400">O</span>
                </div>
              )}
            </div>

            {/* Centered transport */}
            <div className="mt-1 flex items-center justify-center gap-1.5">
              {hasPrevious && (
                <Button type="button" variant="ghost" size="icon" aria-label={copy.previous} onClick={onPrevious} className="rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground">
                  <ChevronLeft className="size-[18px]" />
                </Button>
              )}
              {!isAudio && (
                <Button type="button" variant="ghost" size="icon" aria-label={clipsCopy.frameBack} title={clipsCopy.frameBack} disabled={durationMs <= 0} onClick={() => stepFrames(-1)} className="rounded-md text-muted-foreground hover:bg-foreground/10 hover:text-foreground disabled:opacity-40">
                  <ChevronsLeft className="size-[17px]" />
                </Button>
              )}
              <Button type="button" variant="unstyled" onClick={togglePlay} className="size-10 rounded-full bg-foreground/10 p-2.5 hover:bg-foreground/20 hover:text-foreground" aria-label={playing ? 'Pause' : 'Play'}>
                {playing ? <Pause className="size-5" /> : <Play className="size-5" />}
              </Button>
              {!isAudio && (
                <Button type="button" variant="ghost" size="icon" aria-label={clipsCopy.frameForward} title={clipsCopy.frameForward} disabled={durationMs <= 0} onClick={() => stepFrames(1)} className="rounded-md text-muted-foreground hover:bg-foreground/10 hover:text-foreground disabled:opacity-40">
                  <ChevronsRight className="size-[17px]" />
                </Button>
              )}
              {hasNext && (
                <Button type="button" variant="ghost" size="icon" aria-label={copy.next} onClick={onNext} className="rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground">
                  <ChevronRight className="size-[18px]" />
                </Button>
              )}
              <span className="mx-1.5 h-5 w-px bg-border" />
              <Button type="button" variant="ghost" size="icon" onClick={() => setMuted((value) => !value)} className="rounded-md text-muted-foreground hover:bg-foreground/10 hover:text-foreground" aria-label={muted ? 'Unmute' : 'Mute'}>
                {muted ? <VolumeX className="size-[17px]" /> : <Volume2 className="size-[17px]" />}
              </Button>
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                {formatTimecode(currentTimeMs, true)} / {formatTimecode(durationMs)}
              </span>
              {!isAudio && durationMs > 0 && (
                <span className="font-mono text-[10px] tabular-nums text-muted-foreground/70">
                  帧 {frameIndex}{calibratedFps ? ` · ${calibratedFps}fps` : ''}
                </span>
              )}
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => {
                  const next = (rateIndex + 1) % PLAYBACK_RATES.length
                  setRateIndex(next)
                  if (videoRef.current) videoRef.current.playbackRate = PLAYBACK_RATES[next]
                }}
                className="rounded-md px-2 text-xs text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
                title="Playback speed"
              >
                {PLAYBACK_RATES[rateIndex]}×
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => setLoopSelection((value) => !value)}
                className={cn(
                  'gap-1.5 rounded-md px-2 text-xs hover:bg-foreground/10',
                  loopSelection ? 'text-emerald-600 hover:text-emerald-600 dark:text-emerald-400 dark:hover:text-emerald-400' : 'text-muted-foreground hover:text-foreground',
                )}
                title={clipsCopy.loopSelection}
              >
                <Repeat className="size-[13px]" />
                {clipsCopy.loopSelection}
              </Button>

              <div className="ml-auto flex flex-wrap items-center gap-1.5">
                <Button type="button" variant="outline" size="sm" onClick={markInAt} className="gap-1.5 rounded-md border-border bg-transparent px-2.5 text-xs text-foreground/80 hover:bg-foreground/10 hover:text-foreground" title={clipsCopy.markIn}>
                  <span className="font-mono text-[10px] text-sky-600 dark:text-sky-400">I</span>
                  {markIn !== null ? formatTimecode(markIn) : clipsCopy.markIn}
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={markOutAt} className="gap-1.5 rounded-md border-border bg-transparent px-2.5 text-xs text-foreground/80 hover:bg-foreground/10 hover:text-foreground" title={clipsCopy.markOut}>
                  <span className="font-mono text-[10px] text-amber-600 dark:text-amber-400">O</span>
                  {markOut !== null ? formatTimecode(markOut) : clipsCopy.markOut}
                </Button>
                {selection && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => playRange({ startMs: selection.startMs, endMs: selection.endMs, label: clipsCopy.loopSelection })}
                    className="rounded-md border-sky-500/40 bg-transparent px-2.5 text-xs text-sky-700 hover:bg-sky-500/10 hover:text-sky-700 dark:text-sky-300 dark:hover:text-sky-300"
                  >
                    {clipsCopy.playClip}
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void addClip()}
                  disabled={durationMs <= 0}
                  className="gap-1.5 rounded-md px-3 text-xs font-medium"
                >
                  <Scissors className="size-[13px]" />
                  {clipsCopy.addClip}
                </Button>
                {(markIn !== null || markOut !== null || activeRange) && (
                  <Button type="button" variant="ghost" size="sm" onClick={clearSelection} className="rounded-md px-2.5 text-xs text-muted-foreground hover:bg-foreground/10 hover:text-foreground">
                    {clipsCopy.clearSelection}
                  </Button>
                )}
              </div>
            </div>
            {statusMessage && (
              <div className="mt-2 flex items-center gap-2 rounded-md border border-border bg-foreground/5 px-3 py-1.5 text-[11px] text-foreground/75">
                {exportState.exportingClipId && <Loader2 size={12} className="animate-spin" />}
                <span className="min-w-0 flex-1 truncate">{statusMessage}</span>
                <Button type="button" variant="ghost" size="icon-xs" onClick={() => setStatusMessage(null)} className="size-5 shrink-0 text-muted-foreground hover:bg-transparent hover:text-foreground" aria-label={copy.close}><X className="size-3" /></Button>
              </div>
            )}
          </div>
        )}

        {/* 片段列表：右侧浮层，按需打开，不常驻占宽。 */}
        {listOpen && (
          <aside className="absolute bottom-4 right-4 top-4 z-30 flex w-72 min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-popover/95 shadow-xl backdrop-blur">
            <div className="flex h-11 shrink-0 items-center justify-between border-b border-border px-3">
              <span className="flex items-center gap-2 text-xs font-medium text-foreground/80">
                {clipsCopy.sectionTitle}
                {clipsLoading && <Loader2 size={12} className="animate-spin text-muted-foreground" />}
              </span>
              <Button type="button" variant="ghost" size="icon-xs" onClick={() => setListOpen(false)} className="size-6 text-muted-foreground hover:bg-foreground/10 hover:text-foreground" aria-label={copy.close}>
                <X className="size-3.5" />
              </Button>
            </div>
            <ScrollArea className="min-h-0 flex-1" contentClassName="p-2">
              {assetClips.length === 0 ? (
                <div className="px-3 py-8 text-center text-[11px] leading-5 text-muted-foreground/70">
                  {clipsCopy.sectionEmpty}
                  <div className="mt-1">{clipsCopy.sectionHint}</div>
                </div>
              ) : assetClips.map((clip) => {
                const exporting = exportState.exportingClipId === clip.id
                return (
                  <div key={clip.id} className="mb-1.5 rounded-lg border border-border bg-foreground/5 p-2.5">
                    {editingClipId === clip.id ? (
                      <Input
                        autoFocus
                        value={editingTitle}
                        onChange={(event) => setEditingTitle(event.target.value)}
                        onBlur={() => void commitClipTitle(clip.id)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') void commitClipTitle(clip.id)
                          if (event.key === 'Escape') setEditingClipId(null)
                        }}
                        className="h-7 w-full rounded border-border bg-background px-2 py-1 text-xs text-foreground focus-visible:border-foreground/40"
                      />
                    ) : (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => { setEditingClipId(clip.id); setEditingTitle(clip.title) }}
                        className="block h-auto w-full justify-start truncate rounded px-0 py-0 text-left text-xs font-medium text-foreground/90 hover:bg-transparent hover:text-foreground"
                        title={clip.title}
                      >
                        {clip.title || formatTimecode(clip.startMs)}
                      </Button>
                    )}
                    <div className="mt-1 font-mono text-[10px] tabular-nums text-muted-foreground">
                      {formatTimecode(clip.startMs)} – {formatTimecode(clip.endMs)}
                      <span className="ml-1.5 text-muted-foreground/60">({formatTimecode(clip.endMs - clip.startMs)})</span>
                    </div>
                    <div className="mt-2 flex items-center gap-1">
                      <Button type="button" variant="ghost" size="xs" onClick={() => playRange({ startMs: clip.startMs, endMs: clip.endMs, label: clip.title })} className="gap-1 rounded px-1.5 text-[10px] text-muted-foreground hover:bg-foreground/10 hover:text-foreground">
                        <Play className="size-[11px]" />{clipsCopy.playClip}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={!exportState.ffmpegAvailable || exporting}
                        onClick={() => void exportState.exportClip(clip.id)}
                        title={!exportState.ffmpegAvailable ? clipsCopy.exportDisabledHint : clipsCopy.export}
                        className="gap-1 rounded px-1.5 text-[10px] text-muted-foreground hover:bg-foreground/10 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {exporting ? <Loader2 className="size-[11px] animate-spin" /> : <Download className="size-[11px]" />}
                        {exporting ? `${exportState.exportPercent}%` : clipsCopy.export}
                      </Button>
                      <Button type="button" variant="ghost" size="xs" onClick={() => void deleteClip(clip.id)} className="ml-auto gap-1 rounded px-1.5 text-[10px] text-muted-foreground/70 hover:bg-destructive/20 hover:text-destructive" title={clipsCopy.deleteClip}>
                        <Trash2 className="size-[11px]" />
                      </Button>
                    </div>
                  </div>
                )
              })}
            </ScrollArea>
            {!exportState.ffmpegAvailable && exportState.ffmpegChecked && (
              <FfmpegInstallHint exportState={exportState} copy={clipsCopy} className="shrink-0 border-t border-border px-3 py-2.5" />
            )}
          </aside>
        )}
      </div>
    </div>
  )
}
