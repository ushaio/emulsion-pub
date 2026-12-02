import { ScrollArea } from '@/components/ui/scroll-area'
import { observeLayoutSize } from '@/lib/ui/observe-layout-size'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import {
  ArrowDown, ArrowLeft, ArrowUp, Cloud, Copy, Download, Frame, HardDrive, ImagePlus, Loader2, Minus,
  RectangleHorizontal, RectangleVertical, Redo2, Save, Scan, Square, Trash2, Type, Undo2, Upload, ZoomIn, ZoomOut,
  Share2,
} from 'lucide-react'
import { useNavigate, useParams } from 'react-router-dom'
import { toast } from 'sonner'

import {
  boundsOfElements,
  fitBounds,
  gridStyle,
  panBy,
  viewportCenterInWorld,
  zoomAt,
  zoomBy,
  type Camera,
  DEFAULT_CAMERA,
} from '@/lib/design-canvas/camera'
import { exportCanvasProject } from '@/lib/design-canvas/export'
import { shareCanvasTemplate } from '@/lib/design-canvas/share'
import { EMPTY_GUIDES, SNAP_THRESHOLD_PX, snapRect, snapTargetsOf, type SnapGuide } from '@/lib/design-canvas/snap'
import { localAssetToFile, photoToFile } from '@/lib/design-canvas/library-import'
import { Button } from '@/components/ui/button'
import { PhotoLibraryDialog, type LibrarySource } from '@/components/zine/PhotoLibraryDialog'
import { useAuth } from '@/contexts/AuthContext'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import type { LocalAsset } from '@/features/library/local/types'
import { isPhotoAsset } from '@/features/library/local/types'
import type { Photo } from '@/types/index'
import type { CanvasElement, CanvasImageElement } from '@/lib/design-canvas/types'
import { t } from '@/lib/i18n'
import { useDesignCanvasStore } from '@/store/design-canvas'
import { usePreferences } from '@/store/preferences'

const BACKGROUNDS = ['#FFFFFF', '#F5F2EA', '#D8DEE0', '#C8D2C4', '#D9C9C2', '#171717']

/**
 * 画布素材不记录来源图库 id（CanvasAsset 只有 blobId），无法在取图弹窗里标出「已在画布」，
 * 所以固定给一个空数组——用常量而不是每次渲染新建 `[]`，避免弹窗内 props 每帧都是新引用。
 */
const EMPTY_LIBRARY_IDS: string[] = []

/** 适配画板 / 适配内容时四周留出的屏幕留白。 */
const VIEWPORT_PADDING = 56
/** 元素最小边长（world px）：再小就没有可点中的内容了。 */
const MIN_ELEMENT_SIZE = 80
/** 元素最大边长上限，防止一次误拖把元素撑到天文数字。 */
const MAX_ELEMENT_SIZE = 20000

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value))
}

/** 对齐线只在真的变了才换引用：拖动时每帧都会调用，没变就不该再触发一次渲染。 */
function sameGuides(a: readonly SnapGuide[], b: readonly SnapGuide[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index += 1) {
    const left = a[index]
    const right = b[index]
    if (left.axis !== right.axis || left.position !== right.position || left.start !== right.start || left.end !== right.end) return false
  }
  return true
}

interface ElementViewProps {
  element: CanvasElement
  imageUrl?: string
  selected: boolean
  zoom: number
  /** 平移手势进行中（空格 / 中键 / 拖空白）时，元素上也要显示抓手，否则光标会骗人。 */
  panCursor?: 'grab' | 'grabbing'
  /** 画板尺寸（world）：拖到画板边 / 中线时也要吸住，比只对齐元素更好用。 */
  artboardWidth: number
  artboardHeight: number
  /** 取一次吸附目标（拖动开始时调用）。用 getter 而不是传数组，否则每次渲染都是新引用、memo 失效。 */
  getSnapTargets: () => CanvasElement[]
  /** 拖动过程中把当前对齐线交给编辑页渲染；结束时传 EMPTY_GUIDES 清空。 */
  onGuidesChange: (guides: SnapGuide[]) => void
}

// memo：平移时相机每帧变化，但元素几何与 zoom 都没变，不该跟着整层重渲染。
const ElementView = memo(function ElementView({ element, imageUrl, selected, zoom, panCursor, artboardWidth, artboardHeight, getSnapTargets, onGuidesChange }: ElementViewProps) {
  const selectElement = useDesignCanvasStore((state) => state.selectElement)
  const checkpoint = useDesignCanvasStore((state) => state.checkpoint)
  const updateElement = useDesignCanvasStore((state) => state.updateElement)
  // 选中框与手柄在世界层里会被相机缩放，所以描边/手柄尺寸要反向补偿，保持固定的屏幕粗细。
  const chromeScale = zoom > 0 ? 1 / zoom : 1

  function beginInteraction(event: ReactPointerEvent<HTMLDivElement>, mode: 'move' | 'resize') {
    event.preventDefault()
    event.stopPropagation()
    selectElement(element.id)
    const startX = event.clientX
    const startY = event.clientY
    const initial = { x: element.x, y: element.y, width: element.width, height: element.height }
    const pointerId = event.pointerId
    event.currentTarget.setPointerCapture(pointerId)
    // pointerdown 不再立即 checkpoint：原来零位移的点击也会留一条空历史。
    // 现在拖到真正产生几何变化时才补一次历史，整个手势仍然只写一条。
    let recorded = false
    // 吸附目标按下时取一次：拖动期间别的元素不会动，每帧重算只是白费。
    // 旋转元素不参与（见 lib/design-canvas/snap.ts 的约定），自己转着时也不吸附。
    const snapTargets = mode === 'move' && element.rotation === 0
      ? snapTargetsOf(getSnapTargets(), element.id, { x: 0, y: 0, width: artboardWidth, height: artboardHeight })
      : null
    const snapThreshold = SNAP_THRESHOLD_PX / zoom

    const handleMove = (pointerEvent: PointerEvent) => {
      if (pointerEvent.pointerId !== pointerId) return
      const screenDx = pointerEvent.clientX - startX
      const screenDy = pointerEvent.clientY - startY
      if (!recorded && Math.abs(screenDx) + Math.abs(screenDy) < 2) return
      if (!recorded) {
        recorded = true
        checkpoint()
      }
      const dx = screenDx / zoom
      const dy = screenDy / zoom
      if (mode === 'move') {
        // 无限工作区：画板外是合法的临时摆放区域，不再把元素夹回画板。
        const nextX = initial.x + dx
        const nextY = initial.y + dy
        // 按住 Alt 临时关掉吸附，留给「就差几个像素」的精细摆放。
        if (snapTargets && !pointerEvent.altKey) {
          const outcome = snapRect({ x: nextX, y: nextY, width: initial.width, height: initial.height }, snapTargets, snapThreshold)
          updateElement(element.id, { x: outcome.x, y: outcome.y }, false)
          onGuidesChange(outcome.guides)
        } else {
          updateElement(element.id, { x: nextX, y: nextY }, false)
          onGuidesChange(EMPTY_GUIDES)
        }
      } else {
        updateElement(element.id, {
          width: clamp(initial.width + dx, MIN_ELEMENT_SIZE, MAX_ELEMENT_SIZE),
          height: clamp(initial.height + dy, MIN_ELEMENT_SIZE, MAX_ELEMENT_SIZE),
        }, false)
      }
    }
    const handleUp = (pointerEvent: PointerEvent) => {
      if (pointerEvent.pointerId !== pointerId) return
      onGuidesChange(EMPTY_GUIDES)
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', handleUp)
      window.removeEventListener('pointercancel', handleUp)
    }
    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleUp)
    window.addEventListener('pointercancel', handleUp)
  }

  return (
    // 保留裸 div：这是画布上一个绝对定位的命中区，依靠 pointer event + setPointerCapture 做拖拽，
    // 需要保留自己的 transform/left/top 几何与 data-canvas-element 钩子，Button 的焦点环与层叠样式会干扰拖拽。
    <div
      data-canvas-element={element.id}
      className="absolute touch-none"
      onPointerDown={(event) => beginInteraction(event, 'move')}
      style={{
        left: element.x,
        top: element.y,
        width: element.width,
        height: element.height,
        opacity: element.opacity,
        transform: `rotate(${element.rotation}deg)`,
        transformOrigin: 'center',
        cursor: panCursor ?? 'move',
        zIndex: selected ? 1000 : undefined,
      }}
    >
      {element.type === 'image' ? (
        imageUrl ? (
          <img src={imageUrl} alt="" draggable={false} className="pointer-events-none size-full select-none" style={{ objectFit: element.fit, borderRadius: element.radius }} />
        ) : (
          <div className="flex size-full items-center justify-center border-2 border-dashed" style={{ borderColor: 'color-mix(in oklab, var(--foreground) 25%, transparent)', backgroundColor: 'color-mix(in oklab, var(--background) 18%, transparent)', borderRadius: element.radius }}>
            <ImagePlus size={Math.max(22, Math.min(48, element.width / 8))} strokeWidth={1.2} style={{ color: 'color-mix(in oklab, var(--foreground) 38%, transparent)' }} />
          </div>
        )
      ) : element.type === 'shape' ? (
        <div className="size-full" style={{ backgroundColor: element.fill, borderRadius: element.shape === 'ellipse' ? '50%' : element.radius }} />
      ) : (
        <div className="size-full overflow-hidden whitespace-pre-wrap" style={{ color: element.color, fontFamily: element.fontFamily, fontSize: element.fontSize, fontWeight: element.fontWeight, textAlign: element.align }}>{element.text}</div>
      )}
      {selected && (
        <>
          <div className="pointer-events-none absolute inset-0 border-2 border-primary" style={{ borderWidth: 2 * chromeScale }} />
          {/* 保留裸元素：右下角的缩放手柄是几何命中区（负偏移 + nwse-resize 光标 + pointer capture），
              换成 Button 会被其 padding/焦点环撑大而改变命中范围。 */}
          <div
            role="button"
            aria-label="Resize"
            tabIndex={0}
            onPointerDown={(event) => beginInteraction(event, 'resize')}
            onKeyDown={(event) => {
              const step = event.shiftKey ? 40 : 10
              if (event.key === 'ArrowRight') { event.preventDefault(); updateElement(element.id, { width: clamp(element.width + step, MIN_ELEMENT_SIZE, MAX_ELEMENT_SIZE) }) }
              if (event.key === 'ArrowDown') { event.preventDefault(); updateElement(element.id, { height: clamp(element.height + step, MIN_ELEMENT_SIZE, MAX_ELEMENT_SIZE) }) }
              if (event.key === 'ArrowLeft') { event.preventDefault(); updateElement(element.id, { width: clamp(element.width - step, MIN_ELEMENT_SIZE, MAX_ELEMENT_SIZE) }) }
              if (event.key === 'ArrowUp') { event.preventDefault(); updateElement(element.id, { height: clamp(element.height - step, MIN_ELEMENT_SIZE, MAX_ELEMENT_SIZE) }) }
            }}
            className="absolute border-2"
            style={{
              width: 16 * chromeScale,
              height: 16 * chromeScale,
              right: -8 * chromeScale,
              bottom: -8 * chromeScale,
              borderWidth: 2 * chromeScale,
              backgroundColor: 'var(--background)',
              borderColor: 'var(--primary)',
              cursor: 'nwse-resize',
            }}
          />
        </>
      )}
    </div>
  )
})

// 工具栏图标键统一走 Nova Button（ghost + icon 尺寸，size-8 与原来的命中区一致），
// 这里只做 aria-label/title 的收敛，不再自带任何原生样式。
function IconButton({ label, disabled, onClick, size = 'icon', children }: { label: string; disabled?: boolean; onClick: () => void; size?: 'icon' | 'icon-sm'; children: React.ReactNode }) {
  return (
    <Button type="button" variant="ghost" size={size} disabled={disabled} onClick={onClick} aria-label={label} title={label} className="shrink-0">
      {children}
    </Button>
  )
}

function NumberField({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return (
    <label className="flex min-w-0 items-center gap-2">
      <span className="w-4 shrink-0 text-[10px] font-medium text-muted-foreground">{label}</span>
      <Input type="number" value={Math.round(value)} onChange={(event) => onChange(Number(event.target.value) || 0)} className="h-8 min-w-0 flex-1 rounded-md border-border bg-transparent px-2 text-xs tabular-nums md:text-xs dark:bg-transparent" />
    </label>
  )
}

export function CanvasEditorPage() {
  const { projectId } = useParams<{ projectId: string }>()
  const navigate = useNavigate()
  const { language } = usePreferences()
  const { isAuthenticated } = useAuth()
  const store = useDesignCanvasStore()
  const { project, selectedElementId, assetUrls, undoStack, redoStack, saveStatus, loading } = store
  const viewportRef = useRef<HTMLDivElement>(null)
  // 视口节点会被「加载中」状态卸载/重挂（切换项目时），用回调 ref 拿到真实节点再挂原生监听，
  // 否则监听会留在已经被卸载的旧 DOM 上，切项目后滚轮就失灵。
  const [viewportNode, setViewportNode] = useState<HTMLDivElement | null>(null)
  const attachViewport = useCallback((node: HTMLDivElement | null) => {
    viewportRef.current = node
    setViewportNode(node)
  }, [])
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [exporting, setExporting] = useState(false)
  const [sharing, setSharing] = useState(false)
  // null = 关闭；取图来源与 zine 素材栏一致，已连接站点时云端与本地都开。
  const [importSource, setImportSource] = useState<LibrarySource | null>(null)
  const [libraryImporting, setLibraryImporting] = useState(false)
  // 相机只是编辑页的本地视图状态：不进 store、不进项目文件、不参与导出。
  const [camera, setCamera] = useState<Camera>(DEFAULT_CAMERA)
  const cameraRef = useRef<Camera>(DEFAULT_CAMERA)
  const frameRef = useRef<number | null>(null)
  // 用户一旦自己平移/缩放过，就不再在窗口尺寸变化时自动重新适配。
  const interactedRef = useRef(false)
  const fittedProjectRef = useRef<string | null>(null)
  const panRef = useRef<{ pointerId: number; startX: number; startY: number; originX: number; originY: number } | null>(null)
  const [panning, setPanning] = useState(false)
  const [spacePressed, setSpacePressed] = useState(false)
  // 悬浮工具条的位置（相对视口左上角的像素）：null = 还没拖过，按默认停在顶部居中。
  // 和相机一样只活在编辑页里，不进 store、不持久化——换个窗口尺寸重新打开时居中更稳妥。
  const [toolbarPos, setToolbarPos] = useState<{ x: number; y: number } | null>(null)
  // 竖排时画布左右两侧的空白更好用，横排时顶部更顺手——由工具条开头的旋转按钮切换。
  const [toolbarVertical, setToolbarVertical] = useState(false)
  const [toolbarDragging, setToolbarDragging] = useState(false)
  const toolbarPillRef = useRef<HTMLDivElement>(null)
  const toolbarDragRef = useRef<{ pointerId: number; startX: number; startY: number; originX: number; originY: number } | null>(null)
  const selectedElement = useMemo(() => project?.elements.find((element) => element.id === selectedElementId) ?? null, [project, selectedElementId])
  // 拖动时的对齐线：和相机一样只是编辑页的本地视图状态，不进 store、不进项目文件、不参与导出。
  const [guides, setGuides] = useState<SnapGuide[]>(EMPTY_GUIDES)

  // 吸附目标用 getter 交给 ElementView：元素数组每次渲染都是新引用，直接当 props 会让 memo 失效。
  // 只有拖动开始那一刻读一次 store，所以不需要订阅。
  const getSnapTargets = useCallback(() => useDesignCanvasStore.getState().project?.elements ?? [], [])

  const applyGuides = useCallback((next: SnapGuide[]) => {
    setGuides((current) => (sameGuides(current, next) ? current : next))
  }, [])

  const measureViewport = useCallback(() => {
    const viewport = viewportRef.current
    if (!viewport) return null
    const rect = viewport.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    return rect
  }, [])

  /**
   * 把工具条夹回画布可视区：拖到边缘、窗口缩小、键盘微调越界都走这里。
   * 坐标统一用「相对视口左上角」的像素，和 CSS 的 left/top 同一套，不掺屏幕坐标。
   */
  const clampToolbar = useCallback((x: number, y: number) => {
    const rect = measureViewport()
    const pill = toolbarPillRef.current
    if (!rect || !pill) return { x, y }
    return {
      x: clamp(x, 0, Math.max(0, rect.width - pill.offsetWidth)),
      y: clamp(y, 0, Math.max(0, rect.height - pill.offsetHeight)),
    }
  }, [measureViewport])

  // 视口尺寸变化后重新夹一次；位置没变就返回原对象，避免 ResizeObserver 把渲染拖进循环。
  const reclampToolbar = useCallback(() => {
    setToolbarPos((pos) => {
      if (!pos) return pos
      const next = clampToolbar(pos.x, pos.y)
      return next.x === pos.x && next.y === pos.y ? pos : next
    })
  }, [clampToolbar])

  // 横排↔竖排换向时药丸的长宽整个变了，靠边停放的旧坐标可能已经出界，换完立刻夹一次。
  useEffect(() => {
    reclampToolbar()
  }, [toolbarVertical, reclampToolbar])

  // 切换横排 / 竖排时，以工具条当前的左上角为轴：横排看左边缘、竖排看上边缘保持不动，
  // 而不是像默认居中那样绕中心收放（那样整条会往中间缩，看着像绕中点「转」）。
  const toggleToolbarOrientation = useCallback(() => {
    const pill = toolbarPillRef.current
    const rect = measureViewport()
    if (pill && rect) {
      const box = pill.getBoundingClientRect()
      setToolbarPos({ x: box.left - rect.left, y: box.top - rect.top })
    }
    setToolbarVertical((value) => !value)
  }, [measureViewport])

  // 高频手势（滚轮、拖动）只写 ref，再用一帧合并成一次渲染。
  const queueCamera = useCallback((next: Camera) => {
    cameraRef.current = next
    if (frameRef.current !== null) return
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null
      setCamera(cameraRef.current)
    })
  }, [])

  // 按钮/适配这类一次性动作直接提交，并丢弃挂起的帧，避免被上一帧覆盖。
  const commitCamera = useCallback((next: Camera) => {
    cameraRef.current = next
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current)
      frameRef.current = null
    }
    setCamera(next)
  }, [])

  useEffect(() => () => {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current)
  }, [])

  const fitToArtboard = useCallback(() => {
    const rect = measureViewport()
    const current = useDesignCanvasStore.getState().project
    if (!rect || !current) return
    // 上限 1 倍：小尺寸画板不该被放大到失真，适配画板只解决「看不全」。
    commitCamera(fitBounds({ x: 0, y: 0, width: current.width, height: current.height }, rect, VIEWPORT_PADDING, 1))
  }, [commitCamera, measureViewport])

  const fitToContent = useCallback(() => {
    const rect = measureViewport()
    const current = useDesignCanvasStore.getState().project
    if (!rect || !current) return
    const bounds = boundsOfElements(current.elements) ?? { x: 0, y: 0, width: current.width, height: current.height }
    // 上限 2 倍：适配内容允许贴近单个小元素，但不要直接顶到最大缩放。
    commitCamera(fitBounds(bounds, rect, VIEWPORT_PADDING, 2))
  }, [commitCamera, measureViewport])

  const zoomStep = useCallback((factor: number) => {
    const rect = measureViewport()
    if (!rect) return
    interactedRef.current = true
    commitCamera(zoomBy(cameraRef.current, factor, rect.width / 2, rect.height / 2))
  }, [commitCamera, measureViewport])

  const resetZoom = useCallback(() => {
    const rect = measureViewport()
    if (!rect) return
    interactedRef.current = true
    commitCamera(zoomAt(cameraRef.current, 1, rect.width / 2, rect.height / 2))
  }, [commitCamera, measureViewport])

  // 新建/导入元素落在视口中心：画板可能已经不在视野里，固定放画板中心会让新元素「消失」。
  const worldAtViewportCenter = useCallback(() => {
    const rect = measureViewport()
    if (!rect) return null
    return viewportCenterInWorld(cameraRef.current, rect)
  }, [measureViewport])

  // 本页被 CachedMenuOutlet 常驻缓存：切走再回来 effect 会重建，但画布状态还在 store 里。
  // 这时不能再读一遍盘——loadProject 会清掉撤销栈与选中项，相机也会被重新适配，
  // 表现出来就是「切回菜单，页面被初始化了」。只有 store 里不是这个项目时才真正加载。
  useEffect(() => {
    const current = useDesignCanvasStore.getState().project
    if (projectId && current?.id !== projectId) void useDesignCanvasStore.getState().loadProject(projectId)
    return () => {
      // 只落盘，不 dispose：<Activity mode="hidden"> 也会跑 cleanup，这时页面只是被藏起来，
      // 状态还得留着（否则切回来照样从零开始）。换项目时 loadProject 自己会回收旧资源。
      void useDesignCanvasStore.getState().save()
    }
  }, [projectId])

  // 首次进入项目时先适配画板，保证第一帧就落在正确位置（放在 layout effect 里避免闪一下默认相机）。
  // 只依赖 project.id：项目内容每次编辑都会换对象，不能让适配逻辑跟着编辑重跑。
  const fitTargetProjectId = project?.id ?? null
  useLayoutEffect(() => {
    if (!fitTargetProjectId) return
    if (fittedProjectRef.current === fitTargetProjectId) return
    fittedProjectRef.current = fitTargetProjectId
    fitToArtboard()
  }, [fitTargetProjectId, fitToArtboard])

  useEffect(() => {
    if (!viewportNode) return
    return observeLayoutSize(viewportNode, ({ contentRect }) => {
      if (contentRect.width <= 0 || contentRect.height <= 0) return
      if (!interactedRef.current) fitToArtboard()
      // 工具条停在像素坐标上，视口变窄/变矮后可能被挤出可视区，跟着夹回来。
      reclampToolbar()
    })
  }, [viewportNode, fitToArtboard, reclampToolbar])

  // 滚轮必须用原生非 passive 监听：React 的 onWheel 无法 preventDefault，
  // 而触控板双指滚动会被浏览器当成页面滚动/整页缩放。
  useEffect(() => {
    if (!viewportNode) return
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault()
      interactedRef.current = true
      const rect = viewportNode.getBoundingClientRect()
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1
      const deltaX = event.deltaX * unit
      const deltaY = event.deltaY * unit
      if (event.ctrlKey || event.metaKey) {
        // 触控板捏合在浏览器里就是 ctrlKey + wheel，与显式 Ctrl+滚轮走同一条锚点缩放路径。
        queueCamera(zoomBy(cameraRef.current, Math.exp(-deltaY * 0.0025), event.clientX - rect.left, event.clientY - rect.top))
        return
      }
      queueCamera(panBy(cameraRef.current, -deltaX, -deltaY))
    }
    viewportNode.addEventListener('wheel', handleWheel, { passive: false })
    return () => viewportNode.removeEventListener('wheel', handleWheel)
  }, [viewportNode, queueCamera])

  // 空格是「临时抓手」：按下期间左键拖动变成平移，且不让子元素进入拖拽。
  useEffect(() => {
    const isTypingTarget = (target: EventTarget | null) => {
      const element = target as HTMLElement | null
      if (!element) return false
      return element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.isContentEditable
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || event.repeat) return
      if (isTypingTarget(event.target)) return
      event.preventDefault()
      setSpacePressed(true)
    }
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.code !== 'Space') return
      setSpacePressed(false)
    }
    const handleBlur = () => setSpacePressed(false)
    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('keyup', handleKeyUp)
    window.addEventListener('blur', handleBlur)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('keyup', handleKeyUp)
      window.removeEventListener('blur', handleBlur)
    }
  }, [])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const editing = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable
      const modifier = event.ctrlKey || event.metaKey
      const actions = useDesignCanvasStore.getState()
      if (modifier && event.key.toLowerCase() === 's') { event.preventDefault(); void actions.save(); return }
      if (modifier && event.key.toLowerCase() === 'z') { event.preventDefault(); event.shiftKey ? actions.redo() : actions.undo(); return }
      if (modifier && event.key.toLowerCase() === 'y') { event.preventDefault(); actions.redo(); return }
      if (editing) return
      if (event.key === 'Delete' || event.key === 'Backspace') actions.deleteSelected()
      if (event.key === 'Escape') actions.selectElement(null)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  /**
   * 工具条拖动：不加把手，按住药丸的空白处（按钮以外的地方）就能拖，pointer capture 跟手，
   * 落点夹在画布可视区内。没走 dnd-kit——它解决的是「换位置」的排序/搬运（DragOverlay 会把
   * 药丸搬出文档流再落回，拖动期间 backdrop-blur 与焦点都会闪），这里是自由定位，
   * 与画布几何同属规范里列的例外。
   */
  function handleToolbarPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    // 按在按钮上就是点按钮，不抢它的手势；间隔线、内边距这些「非图标区域」才算拖动区。
    if ((event.target as HTMLElement).closest('button')) return
    const rect = measureViewport()
    const pill = toolbarPillRef.current
    if (!rect || !pill) return
    // 不 preventDefault：让药丸拿到焦点，拖完还能用方向键继续微调。
    event.stopPropagation()
    const box = pill.getBoundingClientRect()
    toolbarDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: box.left - rect.left,
      originY: box.top - rect.top,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    setToolbarDragging(true)
  }

  function handleToolbarPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = toolbarDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    setToolbarPos(clampToolbar(drag.originX + event.clientX - drag.startX, drag.originY + event.clientY - drag.startY))
  }

  function endToolbarDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = toolbarDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    toolbarDragRef.current = null
    setToolbarDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  // 双击空白处回到顶部居中；连点按钮不算（否则调缩放时会把位置弹回去）。
  function resetToolbarPlacement(event: ReactMouseEvent<HTMLDivElement>) {
    if ((event.target as HTMLElement).closest('button')) return
    setToolbarPos(null)
  }

  // 键盘等价操作：焦点在药丸上时方向键微调 8px，按住 Shift 走 24px。
  function nudgeToolbar(event: React.KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 24 : 8
    const delta =
      event.key === 'ArrowLeft' ? [-step, 0]
        : event.key === 'ArrowRight' ? [step, 0]
          : event.key === 'ArrowUp' ? [0, -step]
            : event.key === 'ArrowDown' ? [0, step]
              : null
    if (!delta) return
    const rect = measureViewport()
    const pill = toolbarPillRef.current
    if (!rect || !pill) return
    event.preventDefault()
    const box = pill.getBoundingClientRect()
    setToolbarPos(clampToolbar(box.left - rect.left + delta[0], box.top - rect.top + delta[1]))
  }

  const beginPan = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const viewport = viewportRef.current
    if (!viewport) return
    interactedRef.current = true
    panRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: cameraRef.current.x,
      originY: cameraRef.current.y,
    }
    viewport.setPointerCapture(event.pointerId)
    setPanning(true)
  }, [])

  function handlePointerDownCapture(event: ReactPointerEvent<HTMLDivElement>) {
    // 中键，或按住空格的左键：无论按在画板、元素还是空白处都进入平移，并掐掉子元素的拖拽。
    if (event.button !== 1 && !(spacePressed && event.button === 0)) return
    event.preventDefault()
    event.stopPropagation()
    beginPan(event)
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    if (event.target !== event.currentTarget) return
    store.selectElement(null)
    beginPan(event)
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const pan = panRef.current
    if (!pan || pan.pointerId !== event.pointerId) return
    queueCamera({
      x: pan.originX + (event.clientX - pan.startX),
      y: pan.originY + (event.clientY - pan.startY),
      zoom: cameraRef.current.zoom,
    })
  }

  function handlePointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const pan = panRef.current
    if (!pan || pan.pointerId !== event.pointerId) return
    panRef.current = null
    setPanning(false)
    const viewport = viewportRef.current
    if (viewport?.hasPointerCapture(event.pointerId)) viewport.releasePointerCapture(event.pointerId)
    // 松手时把挂起的那一帧立刻落地，避免最后一次位移被丢掉。
    commitCamera(cameraRef.current)
  }

  /**
   * 从云端 / 本地资源库取图：先按选中项把图片取成字节，再走与「上传本地文件」完全相同的
   * importFiles 流程——素材落盘、历史记录、自动保存都不必另写一套。
   * 用 allSettled 而不是 all：一张图取不回来不该拖垮整批导入。
   */
  async function handleLibraryImport(loaders: Array<Promise<File>>) {
    if (loaders.length === 0) return
    setLibraryImporting(true)
    try {
      const settled = await Promise.allSettled(loaders)
      const files: File[] = []
      for (const result of settled) {
        if (result.status === 'fulfilled') files.push(result.value)
        else console.error('design-canvas: library image load failed', result.reason)
      }
      if (files.length === 0) {
        toast.error(t('admin.canvas_import_failed', language))
        return
      }
      if (files.length < settled.length) {
        toast.error(t('admin.canvas_import_partial', language, { count: settled.length - files.length }))
      }
      await store.importFiles(files, worldAtViewportCenter())
    } catch (error) {
      console.error(error)
      toast.error(t('admin.canvas_import_failed', language))
    } finally {
      setLibraryImporting(false)
    }
  }

  async function handleExport() {
    if (!project || exporting) return
    setExporting(true)
    try { await exportCanvasProject(project); toast.success(t('admin.canvas_exported', language)) }
    catch (error) { console.error(error); toast.error(t('admin.canvas_export_failed', language)) }
    finally { setExporting(false) }
  }

  async function handleShare() {
    if (!project || sharing) return
    setSharing(true)
    try {
      await shareCanvasTemplate(project)
      toast.success(t('admin.canvas_shared', language))
    } catch (error) {
      if (error instanceof Error && error.message === 'LOGIN_REQUIRED') {
        toast.error(t('admin.canvas_share_login_required', language))
      } else {
        const detail = error instanceof Error ? error.message : ''
        toast.error(detail || t('admin.canvas_share_failed', language))
      }
    } finally {
      setSharing(false)
    }
  }

  if (loading) return <div className="flex h-full items-center justify-center"><Loader2 size={20} className="animate-spin" /></div>
  if (!project) return (
    <div className="flex h-full flex-col items-center justify-center gap-4 text-sm text-muted-foreground">
      {t('admin.canvas_project_missing', language)}
      <Button type="button" variant="outline" onClick={() => navigate('/design/canvas')}>{t('admin.design_back_to_studio', language)}</Button>
    </div>
  )

  const statusLabel = saveStatus === 'saving' ? t('admin.canvas_saving', language) : saveStatus === 'failed' ? t('admin.canvas_save_failed', language) : saveStatus === 'unsaved' ? t('admin.canvas_unsaved', language) : t('admin.canvas_saved', language)

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        <IconButton label={t('admin.canvas_back_to_projects', language)} onClick={() => navigate('/design/canvas')}><ArrowLeft size={16} /></IconButton>
        <Input value={project.title} onChange={(event) => store.rename(event.target.value)} aria-label={t('admin.canvas_project_title', language)} className="h-8 w-48 rounded-md border-transparent bg-transparent px-2 text-sm font-medium md:text-sm focus-visible:border-ring focus-visible:bg-secondary dark:bg-transparent" />
        <span className={cn('text-[10px]', saveStatus === 'failed' ? 'text-destructive' : 'text-muted-foreground')}>{statusLabel}</span>
        <span className="mx-1 h-5 w-px bg-border" />
        <IconButton label={t('admin.canvas_undo', language)} disabled={undoStack.length === 0} onClick={store.undo}><Undo2 size={15} /></IconButton>
        <IconButton label={t('admin.canvas_redo', language)} disabled={redoStack.length === 0} onClick={store.redo}><Redo2 size={15} /></IconButton>
        <div className="flex-1" />
        <Button type="button" variant="outline" size="default" onClick={() => void store.save()} className="gap-2 px-3 text-xs font-medium">
          <Save size={14} />
          {t('admin.canvas_save', language)}
        </Button>
        <Button type="button" variant="outline" size="default" disabled={sharing} onClick={() => void handleShare()} className="gap-2 px-3 text-xs font-medium">
          <Share2 size={14} />
          {t('admin.canvas_share', language)}
        </Button>
        <Button type="button" variant="default" size="default" disabled={exporting} onClick={() => void handleExport()} className="gap-2 px-3 text-xs font-medium">
          {exporting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
          {t('admin.canvas_export_png', language)}
        </Button>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside className="flex w-48 shrink-0 flex-col border-r border-border bg-card">
          <div className="flex h-11 items-center justify-between border-b border-border px-3">
            <span className="text-xs font-semibold">{t('admin.canvas_assets', language)}</span>
            <IconButton label={t('admin.canvas_import_images', language)} onClick={() => fileInputRef.current?.click()}><Upload size={14} /></IconButton>
            {/* 保留原生：隐藏的 file 选择器只作为 fileInputRef 的宿主，无任何视觉与交互语义，Nova 也无法替代。 */}
            <input ref={fileInputRef} type="file" accept="image/*" multiple className="hidden" onChange={(event) => { void store.importFiles(Array.from(event.target.files ?? []), worldAtViewportCenter()); event.currentTarget.value = '' }} />
          </div>
          <ScrollArea className="min-h-0 flex-1" contentClassName="p-2" orientation="both">
            {project.assets.length === 0 ? (
              <Button type="button" variant="ghost" onClick={() => fileInputRef.current?.click()} aria-label={t('admin.canvas_import_images', language)} className="h-32 w-full rounded-md border border-dashed border-border text-muted-foreground hover:bg-secondary">
                <ImagePlus size={22} strokeWidth={1.4} />
              </Button>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                {project.assets.map((asset) => (
                  <Button key={asset.id} type="button" variant="ghost" onClick={() => store.useAsset(asset.id, worldAtViewportCenter())} title={asset.name} className="aspect-square h-auto overflow-hidden rounded-md border border-border bg-muted p-0 hover:border-foreground/50">
                    {assetUrls[asset.id] && <img src={assetUrls[asset.id]} alt={asset.name} className="size-full object-cover" draggable={false} />}
                  </Button>
                ))}
              </div>
            )}
          </ScrollArea>
          {/* 取图入口沿用 zine 素材栏那套文案与分工：云端需要已连接站点，本地资源库离线可用。 */}
          <div className="shrink-0 space-y-1.5 border-t border-border p-2">
            <Button
              type="button"
              variant="outline"
              disabled={libraryImporting || !isAuthenticated}
              onClick={() => setImportSource('cloud')}
              title={t('admin.zine_import_cloud', language)}
              className="h-auto w-full justify-start gap-2 px-3 py-2 text-xs font-medium"
            >
              <Cloud size={14} />
              {t('admin.zine_import_cloud', language)}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={libraryImporting}
              onClick={() => setImportSource('local-library')}
              title={t('admin.zine_import_local_library', language)}
              className="h-auto w-full justify-start gap-2 px-3 py-2 text-xs font-medium"
            >
              <HardDrive size={14} />
              {t('admin.zine_import_local_library', language)}
            </Button>
            {libraryImporting && (
              <div className="flex items-center gap-2 px-1 pt-0.5 text-[10px] text-muted-foreground">
                <Loader2 size={12} className="animate-spin" />
                {t('admin.zine_importing', language)}
              </div>
            )}
          </div>
        </aside>

        <section className="relative flex min-w-0 flex-1 flex-col">
          {/*
            工具栏改成浮在画布上：原来是一条 h-10 的固定行，画布被它压掉 40px 高度，
            大画布下这点高度正好是一屏能多看到的内容。现在绝对定位，默认停在顶部居中，
            画布铺满整块工作区。外层 pointer-events-none 是关键：工具栏两侧的空白仍然要
            把指针交给视口（拖空白平移 / 空格抓手），只有药丸本身接收点击。
            拖动过之后由 toolbarPos 接管 left/top（相对视口左上角的像素）：按住药丸的空白处
            （按钮以外的地方）就能拖，双击空白处复位，开头的旋转按钮在横排 / 竖排之间切换。
          */}
          <div
            className="pointer-events-none absolute z-20"
            style={toolbarPos ? { left: toolbarPos.x, top: toolbarPos.y } : { left: '50%', top: 12, transform: 'translateX(-50%)' }}
          >
            <div
              ref={toolbarPillRef}
              tabIndex={0}
              aria-label={t('admin.canvas_toolbar_drag', language)}
              title={t('admin.canvas_toolbar_drag', language)}
              onPointerDown={handleToolbarPointerDown}
              onPointerMove={handleToolbarPointerMove}
              onPointerUp={endToolbarDrag}
              onPointerCancel={endToolbarDrag}
              onKeyDown={nudgeToolbar}
              onDoubleClick={resetToolbarPlacement}
              className={cn(
                'pointer-events-auto flex cursor-grab touch-none select-none items-center gap-0.5 rounded-lg border border-border/70 bg-background/85 p-1 shadow-sm backdrop-blur-md focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none active:cursor-grabbing [&_button]:cursor-pointer',
                toolbarVertical && 'flex-col',
                toolbarDragging && 'shadow-md',
              )}
            >
              {/* 旋转按钮（横排 / 竖排切换）放在最左（竖排时最上）第一位：图标画的是「现在的排布形状」，
                  竖排时是竖矩形、横排时是横矩形，和药丸本身的形状对得上；title 仍写点击后的结果
                  （纵向显示 / 横向显示），按钮的语义交给文案，图形只负责表达状态。 */}
              <IconButton
                size="icon-sm"
                label={t(toolbarVertical ? 'admin.canvas_toolbar_horizontal' : 'admin.canvas_toolbar_vertical', language)}
                onClick={toggleToolbarOrientation}
              >
                {toolbarVertical ? <RectangleVertical size={14} /> : <RectangleHorizontal size={14} />}
              </IconButton>
              <span className={cn('bg-border', toolbarVertical ? 'h-px w-4' : 'mx-1 h-4 w-px')} />
              <IconButton size="icon-sm" label={t('admin.canvas_add_image_frame', language)} onClick={() => store.addElement('image', worldAtViewportCenter())}><ImagePlus size={14} /></IconButton>
              <IconButton size="icon-sm" label={t('admin.canvas_add_text', language)} onClick={() => store.addElement('text', worldAtViewportCenter())}><Type size={14} /></IconButton>
              <IconButton size="icon-sm" label={t('admin.canvas_add_shape', language)} onClick={() => store.addElement('shape', worldAtViewportCenter())}><Square size={14} /></IconButton>
              <span className={cn('bg-border', toolbarVertical ? 'h-px w-4' : 'mx-1 h-4 w-px')} />
              <IconButton size="icon-sm" label={t('admin.canvas_zoom_out', language)} onClick={() => zoomStep(1 / 1.2)}><ZoomOut size={14} /></IconButton>
              <Button type="button" variant="ghost" size="xs" onClick={resetZoom} title={t('admin.canvas_zoom_reset', language)} className="w-11 px-0 text-center text-[10px] tabular-nums">{Math.round(camera.zoom * 100)}%</Button>
              <IconButton size="icon-sm" label={t('admin.canvas_zoom_in', language)} onClick={() => zoomStep(1.2)}><ZoomIn size={14} /></IconButton>
              <span className={cn('bg-border', toolbarVertical ? 'h-px w-4' : 'mx-1 h-4 w-px')} />
              <IconButton size="icon-sm" label={t('admin.canvas_fit', language)} onClick={() => { interactedRef.current = true; fitToArtboard() }}><Frame size={14} /></IconButton>
              <IconButton size="icon-sm" label={t('admin.canvas_fit_content', language)} onClick={() => { interactedRef.current = true; fitToContent() }}><Scan size={14} /></IconButton>
            </div>
          </div>
          {/*
            视口只负责「显示」，不承载项目坐标：内部世界层用单层 translate+scale 表达相机，
            元素仍用 project 坐标绝对定位，所以导出/预览/分享都不需要知道相机存在。
          */}
          <div
            ref={attachViewport}
            className={cn(
              'zine-desk relative min-h-0 flex-1 touch-none select-none overflow-hidden',
              panning ? 'cursor-grabbing' : spacePressed ? 'cursor-grab' : undefined,
            )}
            style={gridStyle(camera, 22)}
            onPointerDownCapture={handlePointerDownCapture}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
          >
            <div
              className="absolute left-0 top-0 origin-top-left"
              style={{
                width: project.width,
                height: project.height,
                transform: `translate3d(${camera.x}px, ${camera.y}px, 0) scale(${camera.zoom})`,
              }}
            >
              {/* 画板底色仍然只覆盖 project.width/height：画板外是工作区，不参与导出。 */}
              <div
                className="absolute inset-0 shadow-[0_14px_45px_color-mix(in_oklab,black_18%,transparent)]"
                style={{ backgroundColor: project.background }}
                onPointerDown={(event) => {
                  if (event.button !== 0) return
                  if (event.target === event.currentTarget) store.selectElement(null)
                  beginPan(event)
                }}
              />
              {project.elements.map((element) => (
                <ElementView
                  key={element.id}
                  element={element}
                  imageUrl={element.type === 'image' && element.assetId ? assetUrls[element.assetId] : undefined}
                  selected={selectedElementId === element.id}
                  zoom={camera.zoom}
                  panCursor={panning ? 'grabbing' : spacePressed ? 'grab' : undefined}
                  artboardWidth={project.width}
                  artboardHeight={project.height}
                  getSnapTargets={getSnapTargets}
                  onGuidesChange={applyGuides}
                />
              ))}
              {/*
                对齐线画在世界层里，跟着画板一起缩放；线宽除以 zoom 才是稳定的 1px 屏幕线。
                zIndex 必须压过选中元素（1000），否则拖到别的元素上面时线会被盖住。
              */}
              {guides.map((guide) => (
                <div
                  key={`${guide.axis}-${guide.position}`}
                  className="pointer-events-none absolute bg-primary"
                  style={guide.axis === 'x'
                    ? { left: guide.position, top: guide.start, width: 1 / camera.zoom, height: Math.max(1, guide.end - guide.start), zIndex: 1100 }
                    : { left: guide.start, top: guide.position, width: Math.max(1, guide.end - guide.start), height: 1 / camera.zoom, zIndex: 1100 }}
                />
              ))}
            </div>
          </div>
        </section>

        <ScrollArea className="w-60 shrink-0 border-l border-border bg-card" orientation="both" as="aside">
          <section className="border-b border-border p-4">
            <h2 className="text-xs font-semibold">{t('admin.canvas_background', language)}</h2>
            <div className="mt-3 flex flex-wrap gap-2">
              {BACKGROUNDS.map((color) => (
                <Button
                  key={color}
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => store.setBackground(color)}
                  aria-label={color}
                  title={color}
                  aria-pressed={project.background === color}
                  className="rounded-md border p-0"
                  style={{ backgroundColor: color, borderColor: project.background === color ? 'var(--foreground)' : 'var(--border)' }}
                />
              ))}
            </div>
          </section>
          {selectedElement ? (
            <>
              <section className="border-b border-border p-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold">{t('admin.canvas_geometry', language)}</h2>
                  <div className="flex">
                    <IconButton label={t('admin.canvas_duplicate', language)} onClick={store.duplicateSelected}><Copy size={14} /></IconButton>
                    <IconButton label={t('admin.canvas_delete', language)} onClick={store.deleteSelected}><Trash2 size={14} /></IconButton>
                  </div>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  {/* 坐标面板显示的是 world 坐标（= 项目坐标），不是屏幕坐标。 */}
                  <NumberField label="X" value={selectedElement.x} onChange={(x) => store.updateElement(selectedElement.id, { x })} />
                  <NumberField label="Y" value={selectedElement.y} onChange={(y) => store.updateElement(selectedElement.id, { y })} />
                  <NumberField label="W" value={selectedElement.width} onChange={(width) => store.updateElement(selectedElement.id, { width: Math.max(80, width) })} />
                  <NumberField label="H" value={selectedElement.height} onChange={(height) => store.updateElement(selectedElement.id, { height: Math.max(80, height) })} />
                </div>
                <div className="mt-2"><NumberField label="°" value={selectedElement.rotation} onChange={(rotation) => store.updateElement(selectedElement.id, { rotation })} /></div>
              </section>
              {selectedElement.type === 'image' && (
                <section className="border-b border-border p-4">
                  <h2 className="text-xs font-semibold">{t('admin.canvas_image_fit', language)}</h2>
                  <div className="mt-3 grid grid-cols-2 rounded-md border border-border p-0.5">
                    {(['cover', 'contain'] as CanvasImageElement['fit'][]).map((fit) => (
                      <Button
                        key={fit}
                        type="button"
                        variant={selectedElement.fit === fit ? 'secondary' : 'ghost'}
                        size="sm"
                        aria-pressed={selectedElement.fit === fit}
                        onClick={() => store.updateElement(selectedElement.id, { fit })}
                        className="h-7 rounded text-[10px] font-medium"
                      >
                        {fit === 'cover' ? t('admin.canvas_fit_cover', language) : t('admin.canvas_fit_contain', language)}
                      </Button>
                    ))}
                  </div>
                </section>
              )}
              <section className="p-4">
                <h2 className="text-xs font-semibold">{t('admin.canvas_layers', language)}</h2>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <Button type="button" variant="outline" size="default" onClick={() => store.moveSelectedLayer(1)} className="gap-2 text-[10px] font-medium">
                    <ArrowUp size={13} />
                    {t('admin.canvas_layer_forward', language)}
                  </Button>
                  <Button type="button" variant="outline" size="default" onClick={() => store.moveSelectedLayer(-1)} className="gap-2 text-[10px] font-medium">
                    <ArrowDown size={13} />
                    {t('admin.canvas_layer_backward', language)}
                  </Button>
                </div>
              </section>
            </>
          ) : (
            <div className="flex h-40 items-center justify-center"><Minus size={18} className="text-muted-foreground" /></div>
          )}
        </ScrollArea>
      </div>

      {/* 取图弹窗复用 zine 素材栏的 Dual 变体：同一个弹窗外壳、同一份来源切换逻辑。 */}
      <PhotoLibraryDialog
        source={importSource}
        sources={isAuthenticated ? ['cloud', 'local-library'] : ['local-library']}
        onSourceChange={setImportSource}
        existingPhotoIds={EMPTY_LIBRARY_IDS}
        onClose={() => setImportSource(null)}
        onImportPhotos={(photos: Photo[]) => { void handleLibraryImport(photos.map(photoToFile)) }}
        onImportLocalAssets={(assets: LocalAsset[]) => {
          // 本地库也能选视频/音频，画布只收图片：过滤后为空就别假装导入成功。
          const photos = assets.filter(isPhotoAsset)
          if (photos.length === 0) {
            toast.error(t('admin.canvas_import_no_photos', language))
            return
          }
          void handleLibraryImport(photos.map(localAssetToFile))
        }}
      />
    </div>
  )
}
