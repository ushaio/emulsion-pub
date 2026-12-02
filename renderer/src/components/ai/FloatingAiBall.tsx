/**
 * AI 悬浮球 —— 常驻在页面右下角的可拖拽小球，点开就地展开一个 AI 对话浮窗。
 *
 * 四个刻意的设计：
 * 1. 只挂一个球：首次点开才真的挂载对话宿主，之后收起只把浮窗 `display:none`，
 *    绝不卸载 —— 卸载会掐断正在跑的流式回复，用户会以为「关一下就把回答关了」。
 * 2. 球和浮窗是同一个人位置的两种形态：浮窗以球的右下角为锚点向左上展开（球同时让位），
 *    收起时球落回浮窗刚占的位置；拖动顶栏移动的是整扇窗，拖完把新位置写回同一个锚点 ——
 *    于是「球在哪、浮窗就从哪展开」永远成立，持久化也只需要一个位置（localStorage）。
 * 3. 位置持久化到 localStorage 并按视口夹取：拔掉显示器或缩小窗口后球不会跑到屏幕外。
 * 4. 对话使用固定的 portal 容器，在 body 与页面右栏之间移动，切换呈现方式不重挂会话。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { useLocation } from 'react-router-dom'
import { Sparkles } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { useLanguage } from '@/contexts/LanguageContext'
import { Button } from '@/components/ui/button'
import { ConversationPanel } from './ConversationPanel'
import { EASE_OUT_EXPO } from '@/lib/ui/motion-presets'
import { observeLayoutSize } from '@/lib/ui/observe-layout-size'
import { OverlayLayerZContext } from '@/lib/ui/overlay-layers'
import { useFloatingChatCapability } from '@/lib/ai-assistant/chat/floating-chat'
import { FLOATING_ASSISTANT_REQUEST, type FloatingAssistantRequest } from '@/lib/ai-assistant/chat/floating-request'
import { resolveAiScene, type AiSceneId } from '@/lib/ai-assistant/scene'
import { useAssistantDock } from '@/lib/ai-assistant/chat/dock'
import './floating-assistant.css'

/** 球的直径，也是浮窗收起后占的那块地方。 */
const BALL_SIZE = 48
/** 浮窗宽度：低于 ConversationPanel 的 560 断点，面板会退化成窄栏形态（消息列 + 会话抽屉）。 */
const PANEL_WIDTH = 420
const PANEL_MIN_HEIGHT = 320
const PANEL_MAX_HEIGHT = 680
/** 放大态：宽度跨过 560 断点，会话列表从抽屉变回常驻侧栏；高度贴着视口走。 */
const PANEL_EXPANDED_WIDTH = 760
const PANEL_EXPANDED_MAX_HEIGHT = 880
/** 贴边留白。 */
const EDGE = 16
/** 位移小于这个像素数就当作「点击」而不是「拖拽」。 */
const DRAG_THRESHOLD = 4
/** 默认位置在右下角再抬高一些，避开上传/下载进度弹窗与「最小化到托盘」提示条。 */
const DEFAULT_BOTTOM_OFFSET = 96
const STORAGE_KEY = 'emulsion.ai-floating-ball.position'
const PANEL_LAYER_Z = 121
/**
 * 悬浮球出现在哪些路由 —— 由 `lib/ai-assistant/scene.ts` 的 `AI_SCENES` 决定，不再在
 * 这里手工维护路径表（旧表只有文章页与运营页，于是资源库与影集这两处「球明明能帮上忙
 * 却哪儿都不出现」）。
 *
 * 判断依据仍然只有一个：**那一页有没有把上下文交给 AI**。球摆在读不到任何东西的页面
 * 上，用户问「这段怎么改」只会得到一句客气的推脱，不如不出现。当前认领的四个场景：
 *  - `article` `/photo-journal`：正文读写（`page/context.ts`）；
 *  - `ops` `/ops`：热点雷达的读与加素材（`page/ops-context.ts`）；
 *  - `zine` `/design/zine/editor/:id`、`/zine/editor/:id`：跨页读写（宿主内置）；
 *  - `library` `/library?source=local`：当前文件夹与筛选（`page/library-view.ts`）。
 */

type Position = { x: number; y: number }

/** 拖动浮窗时的记账：起点、指针在窗内的偏移，以及拖动前的左上角（用来判定「这算拖了吗」）。 */
type PanelDrag = {
  pointerId: number
  offsetX: number
  offsetY: number
  width: number
  height: number
  startLeft: number
  startTop: number
  moved: boolean
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max)
}

function clampToViewport(position: Position): Position {
  return {
    x: clamp(position.x, EDGE, Math.max(EDGE, window.innerWidth - BALL_SIZE - EDGE)),
    y: clamp(position.y, EDGE, Math.max(EDGE, window.innerHeight - BALL_SIZE - EDGE)),
  }
}

function defaultPosition(): Position {
  return {
    x: window.innerWidth - BALL_SIZE - 24,
    y: window.innerHeight - BALL_SIZE - DEFAULT_BOTTOM_OFFSET,
  }
}

function readStoredPosition(): Position | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<Position>
    if (typeof parsed?.x !== 'number' || typeof parsed.y !== 'number') return null
    return { x: parsed.x, y: parsed.y }
  } catch {
    return null
  }
}

function persistPosition(position: Position) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(position))
  } catch {
    // 存不下就算了：位置不可持久化不该影响对话。
  }
}

export function FloatingAiBall() {
  const { t } = useLanguage()
  const { pathname, search } = useLocation()
  const reduceMotion = useReducedMotion()
  // 浮层常驻在 App 上：离开这些场景只把自己藏起来，卸载宿主会掐断正在跑的流式回复。
  const scene = useMemo(() => resolveAiScene({ pathname, search }), [pathname, search])
  const inScene = scene !== null
  const [viewport, setViewport] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }))
  const previousViewport = useRef(viewport)
  const viewportChanged = previousViewport.current !== viewport
  useLayoutEffect(() => { previousViewport.current = viewport }, [viewport])
  const [position, setPosition] = useState<Position>(() => readStoredPosition() ?? defaultPosition())
  /** 球被点开过没有：宿主一经挂载就不再卸载（见文件头第 1 条）。 */
  const [mounted, setMounted] = useState(false)
  const [open, setOpen] = useState(false)
  const [docked, setDocked] = useState(false)
  const dockTarget = useAssistantDock(state => state.target)
  const setDockOccupied = useAssistantDock(state => state.setOccupied)
  const [panelHost] = useState(() => {
    const host = document.createElement('div')
    host.style.display = 'contents'
    return host
  })
  const previousDocked = useRef(docked)
  const presentationChanged = previousDocked.current !== docked
  const [initialCommand, setInitialCommand] = useState<FloatingAssistantRequest>()
  /** 浮窗是否还留在 DOM 里：收起时先播完退场动画再置 false（display:none），否则瞬间消失看不到动画。 */
  const [panelRendered, setPanelRendered] = useState(false)
  /** 放大态：收起再打开也保持 —— 用户挑过一次的尺寸就该记住。 */
  const [expanded, setExpanded] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [panelDragging, setPanelDragging] = useState(false)
  const positionRef = useRef(position)
  const dragRef = useRef<{ pointerId: number; offsetX: number; offsetY: number; moved: boolean } | null>(null)
  const ballRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const panelDragRef = useRef<PanelDrag | null>(null)

  useLayoutEffect(() => {
    const parent = docked && dockTarget ? dockTarget : document.body
    const focused = document.activeElement instanceof HTMLElement && panelHost.contains(document.activeElement)
      ? document.activeElement : null
    const selection = window.getSelection()
    const range = selection?.rangeCount && panelHost.contains(selection.anchorNode) ? selection.getRangeAt(0).cloneRange() : null
    if (panelHost.parentElement !== parent) parent.appendChild(panelHost)
    const frame = requestAnimationFrame(() => {
      focused?.focus({ preventScroll: true })
      if (range && selection) {
        selection.removeAllRanges()
        selection.addRange(range)
      }
    })
    previousDocked.current = docked
    return () => cancelAnimationFrame(frame)
  }, [docked, dockTarget, panelHost])

  useLayoutEffect(() => {
    setDockOccupied(docked && open && inScene && Boolean(dockTarget))
  }, [docked, open, inScene, dockTarget, setDockOccupied])

  useLayoutEffect(() => () => {
    panelHost.remove()
    setDockOccupied(false)
  }, [panelHost, setDockOccupied])

  useEffect(() => {
    const onRequest = (event: Event) => {
      if (scene?.id !== 'zine') return
      setInitialCommand((event as CustomEvent<FloatingAssistantRequest>).detail)
      setMounted(true)
      setOpen(true)
    }
    window.addEventListener(FLOATING_ASSISTANT_REQUEST, onRequest)
    return () => window.removeEventListener(FLOATING_ASSISTANT_REQUEST, onRequest)
  }, [scene])

  const moveTo = useCallback((next: Position) => {
    positionRef.current = next
    setPosition(next)
  }, [])

  useEffect(() => {
    return observeLayoutSize(document.documentElement, () => {
      const width = window.innerWidth
      const height = window.innerHeight
      setViewport(current => current.width === width && current.height === height ? current : { width, height })
      const current = positionRef.current
      const settled = clampToViewport(current)
      if (settled.x !== current.x || settled.y !== current.y) moveTo(settled)
    })
  }, [moveTo])

  const ball = useMemo(() => clampToViewport(position), [position, viewport])

  const panelSize = useMemo(() => {
    const maxWidth = Math.max(280, viewport.width - 2 * EDGE)
    return expanded
      ? {
          width: Math.min(PANEL_EXPANDED_WIDTH, maxWidth),
          height: clamp(viewport.height - 2 * EDGE, PANEL_MIN_HEIGHT, PANEL_EXPANDED_MAX_HEIGHT),
        }
      : {
          width: Math.min(PANEL_WIDTH, maxWidth),
          height: clamp(viewport.height - 2 * EDGE, PANEL_MIN_HEIGHT, PANEL_MAX_HEIGHT),
        }
  }, [expanded, viewport])

  /**
   * 浮窗钉在球的右下角上向左上长：点球的那一下，面板就盖住球原来的位置，
   * 看起来像球自己撑开成了浮窗；放大、还原、收起都保持这个角不动。
   */
  const panelGeometry = useMemo(() => ({
    ...panelSize,
    left: clamp(ball.x + BALL_SIZE - panelSize.width, EDGE, Math.max(EDGE, viewport.width - panelSize.width - EDGE)),
    top: clamp(ball.y + BALL_SIZE - panelSize.height, EDGE, Math.max(EDGE, viewport.height - panelSize.height - EDGE)),
  }), [ball, panelSize, viewport])

  // 球一点开就藏起来，焦点不该停在消失的按钮上：把焦点交给浮窗本身，键盘用户顺着 Tab 就进面板。
  // 收起时再把焦点还给球，来回都在同一个控件上，不留悬空的焦点。
  useEffect(() => {
    if (!mounted) return
    const node = open ? panelRef.current : ballRef.current
    const frame = requestAnimationFrame(() => node?.focus())
    return () => cancelAnimationFrame(frame)
  }, [mounted, open])

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return
    const rect = event.currentTarget.getBoundingClientRect()
    dragRef.current = {
      pointerId: event.pointerId,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      moved: false,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }, [])

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const next = { x: event.clientX - drag.offsetX, y: event.clientY - drag.offsetY }
    if (!drag.moved) {
      const current = positionRef.current
      if (Math.abs(next.x - current.x) < DRAG_THRESHOLD && Math.abs(next.y - current.y) < DRAG_THRESHOLD) return
      drag.moved = true
      setDragging(true)
    }
    moveTo(next)
  }, [moveTo])

  const endDrag = useCallback((event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    setDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    if (!drag.moved) {
      // 没拖动 = 点击：切换浮窗开关（首次打开才挂载宿主）。
      setMounted(true)
      setOpen(value => !value)
      return
    }
    const settled = clampToViewport(positionRef.current)
    moveTo(settled)
    persistPosition(settled)
  }, [moveTo])

  const handleKeyDown = useCallback((event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    setMounted(true)
    setOpen(value => !value)
  }, [])

  const minimizePanel = useCallback(() => setOpen(false), [])
  const toggleExpanded = useCallback(() => setExpanded(value => !value), [])
  const toggleDocked = useCallback(() => {
    panelDragRef.current = null
    setPanelDragging(false)
    setDocked(value => !value)
  }, [])

  /** 顶栏按下 = 开始搬整扇窗；顶栏里的按钮/输入框保留自己的点击，只从空白处起拖。 */
  const onPanelHeaderPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    if ((event.target as HTMLElement).closest('button, input, textarea, select, a, [role="button"], [role="textbox"]')) return
    const rect = panelRef.current?.getBoundingClientRect()
    if (!rect) return
    panelDragRef.current = {
      pointerId: event.pointerId,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      width: rect.width,
      height: rect.height,
      startLeft: rect.left,
      startTop: rect.top,
      moved: false,
    }
    setPanelDragging(true)
  }, [])

  // move / up 挂在 window 上：指针拖出顶栏、甚至拖出窗口，手势也不会断在半路。
  useEffect(() => {
    if (!panelDragging) return
    const onMove = (event: PointerEvent) => {
      const drag = panelDragRef.current
      if (!drag || drag.pointerId !== event.pointerId) return
      const left = clamp(event.clientX - drag.offsetX, EDGE, Math.max(EDGE, window.innerWidth - drag.width - EDGE))
      const top = clamp(event.clientY - drag.offsetY, EDGE, Math.max(EDGE, window.innerHeight - drag.height - EDGE))
      if (!drag.moved) {
        if (Math.abs(left - drag.startLeft) < DRAG_THRESHOLD && Math.abs(top - drag.startTop) < DRAG_THRESHOLD) return
        drag.moved = true
      }
      // 球的右下角跟着浮窗的右下角走：收起时球正好落在浮窗刚占的地方。
      moveTo({ x: left + drag.width - BALL_SIZE, y: top + drag.height - BALL_SIZE })
    }
    const onUp = (event: PointerEvent) => {
      const drag = panelDragRef.current
      if (!drag || drag.pointerId !== event.pointerId) return
      panelDragRef.current = null
      setPanelDragging(false)
      if (!drag.moved) return
      const settled = clampToViewport(positionRef.current)
      moveTo(settled)
      persistPosition(settled)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [moveTo, panelDragging])

  const ariaLabel = t('admin.ai_ball_open')
  const panelVisible = open && inScene && (!docked || Boolean(dockTarget))

  // 打开时立刻让浮窗进入 DOM；收起时保持 DOM 不变，等退场动画播完再隐藏（见 onAnimationComplete）。
  useEffect(() => {
    if (panelVisible) setPanelRendered(true)
  }, [panelVisible])

  return (
    <>
      {createPortal(
      <Button
        ref={ballRef}
        type="button"
        variant="ghost"
        size="icon"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onKeyDown={handleKeyDown}
        aria-label={ariaLabel}
        aria-expanded={open}
        title={ariaLabel}
        className="fixed z-[120] flex shrink-0 items-center justify-center rounded-full border shadow-lg transition-transform hover:scale-105 hover:bg-transparent focus-visible:outline-2 focus-visible:outline-offset-2"
        style={{
          left: ball.x,
          top: ball.y,
          width: BALL_SIZE,
          height: BALL_SIZE,
          backgroundColor: 'var(--background)',
          color: 'var(--foreground)',
          borderColor: 'var(--border)',
          // 展开时球不占位但仍留在 DOM 里：淡出 + 缩小「让位」给浮窗（收起时反向淡入长回来），
          // 这样打开/最小化都有过渡，而不是瞬间消失/出现（见文件头第 2 条）。
          display: inScene ? 'flex' : 'none',
          opacity: open ? 0 : 1,
          transform: open ? 'scale(0.6)' : undefined,
          pointerEvents: open ? 'none' : 'auto',
          transition: 'opacity 180ms ease, transform 180ms cubic-bezier(0.22, 1, 0.36, 1)',
          cursor: dragging ? 'grabbing' : 'grab',
          touchAction: 'none',
          userSelect: 'none',
        }}
      >
        <Sparkles className="size-5" strokeWidth={1.8} aria-hidden="true" />
      </Button>, document.body)}
      {mounted && createPortal(
        <motion.div
          ref={panelRef}
          data-ai-surface={docked ? 'docked' : 'floating'}
          tabIndex={-1}
          initial={reduceMotion ? false : { opacity: 0, scale: 0.9, left: panelGeometry.left, top: panelGeometry.top, width: panelGeometry.width, height: panelGeometry.height }}
          // 尺寸（left/top/width/height）也交给 motion 过渡：点「放大/还原」时面板是平滑长开/收拢，
          // 而不是瞬间跳到新尺寸（WebView2 里瞬跳会闪一下白）。透明度/缩放只在开合时变，
          // 打开时从球的原点（右下角）放大长出来，收起时缩回一点再淡出，形成「球 ↔ 浮窗」的变形。
          animate={docked ? {
            opacity: 1, scale: 1, left: 0, top: 0, width: '100%', height: '100%',
          } : {
            opacity: panelVisible ? 1 : 0,
            scale: panelVisible ? 1 : 0.9,
            left: panelGeometry.left,
            top: panelGeometry.top,
            width: panelGeometry.width,
            height: panelGeometry.height,
          }}
          transition={reduceMotion || docked || presentationChanged || viewportChanged ? { duration: 0 } : {
            type: 'tween',
            duration: 0.28,
            ease: EASE_OUT_EXPO,
            opacity: { duration: 0.16 },
            scale: { duration: 0.22 },
          }}
          // 收起动画播完再真正隐藏；放大/还原也会触发，但那时 panelVisible 为真、不会误隐。
          onAnimationComplete={() => {
            if (!panelVisible) setPanelRendered(false)
          }}
          className={docked
            ? 'relative flex min-h-0 min-w-0 flex-col overflow-hidden outline-none'
            : 'fixed flex flex-col overflow-hidden rounded-xl border shadow-2xl outline-none'}
          style={{
            zIndex: docked ? undefined : PANEL_LAYER_Z,
            // 缩放的原点就是浮窗的位置锚点：从小长到大，也是从球那里长出来。
            transformOrigin: '100% 100%',
            display: (docked ? panelVisible : panelRendered) ? 'flex' : 'none',
            pointerEvents: panelVisible ? 'auto' : 'none',
            backgroundColor: 'var(--background)',
            borderColor: 'var(--border)',
            willChange: docked ? undefined : 'left, top, width, height',
          }}
        >
          {/* ConversationPanel 的根节点是 flex-1 min-h-0 flex，父容器必须是定高的 flex 列。 */}
          <OverlayLayerZContext.Provider value={docked ? null : PANEL_LAYER_Z}>
            <FloatingChatPanel
              open={open}
              expanded={expanded}
              docked={docked}
              onToggleDocked={dockTarget ? toggleDocked : undefined}
              onMinimize={minimizePanel}
              onToggleExpanded={docked ? undefined : toggleExpanded}
              onHeaderPointerDown={docked ? undefined : onPanelHeaderPointerDown}
              headerDragging={panelDragging}
              scene={scene?.id ?? null}
              zineProjectId={scene?.id === 'zine' ? pathname.split('/').at(-1) : undefined}
              initialCommand={initialCommand}
            />
          </OverlayLayerZContext.Provider>
        </motion.div>, panelHost,
      )}
    </>
  )
}

type FloatingChatPanelProps = {
  /** 面板是否展开（每次从球点开都会翻成 true，用于「每次新开＝新会话」）。 */
  open: boolean
  /** 面板是否处于放大态。 */
  expanded: boolean
  docked: boolean
  onToggleDocked?: () => void
  /** 顶栏「最小化」：收起浮窗、露出球。 */
  onMinimize: () => void
  /** 顶栏「放大 / 还原」。 */
  onToggleExpanded?: () => void
  /** 顶栏拖动整窗。 */
  onHeaderPointerDown?: (event: ReactPointerEvent<HTMLDivElement>) => void
  headerDragging: boolean
  /** 当前场景：整扇浮窗共用一份运行时会话，场景按路由实时换（不重开会话）。 */
  scene: AiSceneId | null
  zineProjectId?: string
  initialCommand?: FloatingAssistantRequest
}

function FloatingChatPanel({ open, expanded, docked, onToggleDocked, onMinimize, onToggleExpanded, onHeaderPointerDown, headerDragging, scene, zineProjectId, initialCommand }: FloatingChatPanelProps) {
  const { runtime, capability } = useFloatingChatCapability({
    scopeId: 'floating-ai',
    scene,
    zineProjectId,
    initialCommand,
    open,
    onClose: onMinimize,
    expanded,
    docked,
    onToggleDocked,
    onToggleExpanded,
  })
  return (
    <ConversationPanel
      runtime={runtime}
      capability={capability}
      onHeaderPointerDown={onHeaderPointerDown}
      headerDragging={headerDragging}
    />
  )
}
