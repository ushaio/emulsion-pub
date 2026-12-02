import { ScrollArea } from '@/components/ui/scroll-area'
import { observeLayoutSize } from '@/lib/ui/observe-layout-size'
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { GitBranch, Maximize2, Minus, Plus, Sparkles, User, X } from 'lucide-react'
import {
  DEFAULT_CAMERA,
  fitBounds,
  gridStyle,
  panBy,
  zoomAt,
  type Camera,
} from '@/lib/design-canvas/camera'
import type { EditorAiMessageDto } from '@/lib/api/types'
import type { EditorAiConversationForksDTO } from '@/types/service-models'
import { MarkdownView } from '@/components/ui/MarkdownView'
import { cn } from '@/lib/utils'
import './ConversationForkMap.css'

/**
 * 把一段文本压成节点里的预览：去代码块、图片、链接徽标、Markdown 记号，折叠成一行，截到 max 字。
 */
function condenseText(raw: string, max: number): string {
  if (!raw) return ''
  let text = raw
  text = text.replace(/```[\s\S]*?```/g, ' ')
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  text = text.replace(/^[#>\-*+\s]+/gm, ' ')
  text = text.replace(/[*_`~]/g, '')
  text = text.replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text
}

/**
 * 轮次级思维导图画布：一个节点＝「一轮对话」（我的消息 + AI 回复），节点按父子从左到右铺开。
 *
 * 交互：
 * - 点节点：选中它；若是对话轮，就地弹出这一轮的完整问答（不跳视图）。
 * - 选中后按 Tab：在该节点下新建一个子节点。父节点还没有子节点时是「顺延」；
 *   已经有了再建第二个，就自然排成兄弟分支——也就是「分叉」。
 * - 节点可自由拖动，位置本地保存；点空白处或按 Esc 收起内容卡。
 *
 * 说明：消息按「用户 + 紧随的助手回复」聚成一轮；被分叉过的轮会在其下挂出已有的分支对话节点；
 * Tab 出来的新节点目前是画布内的草稿占位节点（结构按对话存在本地），尚未接真实发送/分叉流程。
 */
export interface ConversationForkMapProps {
  activeConversation: string
  activeTitle?: string
  /** 已知标题（来自会话列表），用于给分支节点补标题。 */
  titles: Record<string, string>
  locale: 'zh' | 'en'
  /** 当前对话已加载的消息（按时间升序）。 */
  messages: EditorAiMessageDto[]
  /** 当前对话里「哪些消息被分叉过」以及分叉出的对话。 */
  forkGroups: EditorAiConversationForksDTO[]
  onSelect: (conversationId: string) => void
  /** 内容卡上的「在对话中打开」：跳回对话视图并滚到该条消息。 */
  onOpenMessage: (messageId: string) => void
  /** 「整理画布」信号：每次递增都会清空手动偏移、回到 tidy 自动布局并适配视图。 */
  tidyNonce?: number
  /**
   * 输入框当前内容：选中一个草稿节点时，把正在打的字实时镜像到该节点里，
   * 让「选中空节点 → 打字 → 发送」看起来就是在这个节点里写这一轮。
   */
  composerText?: string
}

interface MapNode {
  id: string
  kind: 'turn' | 'branch' | 'draft'
  question?: EditorAiMessageDto
  answer?: EditorAiMessageDto
  /** 分支对话节点指向的对话 id。 */
  conversationId?: string
  /** 分支 / 草稿节点的标题。 */
  label?: string
  parentId: string | null
}

interface LocalNode {
  id: string
  parentId: string | null
  label: string
  createdAt: number
}

const NODE_W = 264
const NODE_H = 86
const GAP_X = 96
const GAP_Y = 26
/** 太长的对话只取最近这么多条消息来聚合轮次。 */
const MAX_TURN_MESSAGES = 400

const positionsKey = (conversationId: string) => `ai-forkmap-pos:${conversationId}`
const extraKey = (conversationId: string) => `ai-forkmap-extra:${conversationId}`

export function ConversationForkMap({
  activeConversation,
  titles,
  locale,
  messages,
  forkGroups,
  onSelect,
  onOpenMessage,
  tidyNonce,
  composerText,
}: ConversationForkMapProps) {
  const zh = locale === 'zh'
  const [camera, setCamera] = useState<Camera>(DEFAULT_CAMERA)
  const [viewport, setViewport] = useState({ width: 0, height: 0 })
  const [panning, setPanning] = useState(false)
  /** 每个节点相对自动布局的手动偏移，按对话持久化到 localStorage。 */
  const [offsets, setOffsets] = useState<Record<string, { x: number; y: number }>>({})
  /** Tab 新建的草稿子节点（画布内结构），按对话持久化。 */
  const [localNodes, setLocalNodes] = useState<LocalNode[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  /** 点开的对话轮节点 → 就地弹出这一轮的完整问答。 */
  const [openNodeId, setOpenNodeId] = useState<string | null>(null)
  /** 每次「整理画布」递增一次，用于清空偏移后重新适配视图。 */
  const [tidyVersion, setTidyVersion] = useState(0)

  const viewportRef = useRef<HTMLDivElement>(null)
  const cameraRef = useRef(camera)
  cameraRef.current = camera
  const offsetsRef = useRef(offsets)
  offsetsRef.current = offsets
  const localNodesRef = useRef(localNodes)
  localNodesRef.current = localNodes
  const panRef = useRef<{ pointerId: number; startX: number; startY: number; originX: number; originY: number } | null>(null)
  const nodeDragRef = useRef<{ pointerId: number; id: string; startX: number; startY: number; originX: number; originY: number; moved: boolean } | null>(null)
  const suppressClickRef = useRef(false)
  const fittedRef = useRef<string>('')
  const lastTidyPropRef = useRef<number | undefined>(tidyNonce)
  const lastFittedTidyRef = useRef(0)
  const prevMsgLenRef = useRef(messages.length)
  const lastConversationRef = useRef(activeConversation)

  // ── 把消息聚成「轮」：用户消息 + 紧随其后的助手回复 ＝ 一个节点 ──
  const { turnNodes, messageToTurn } = useMemo(() => {
    const visible = messages.slice(-MAX_TURN_MESSAGES)
    const turns: MapNode[] = []
    const msgToTurn = new Map<string, string>()
    let i = 0
    let prevTurnId: string | null = null
    while (i < visible.length) {
      const current = visible[i]!
      if (current.role !== 'user' && current.role !== 'assistant') { i += 1; continue }
      let question: EditorAiMessageDto | undefined
      let answer: EditorAiMessageDto | undefined
      if (current.role === 'user') {
        question = current
        const next = visible[i + 1]
        if (next && next.role === 'assistant') { answer = next; i += 2 } else { i += 1 }
      } else {
        answer = current
        i += 1
      }
      const id = answer?.id || question?.id || `turn-${turns.length}`
      turns.push({ id, kind: 'turn', question, answer, parentId: prevTurnId })
      if (question) msgToTurn.set(question.id, id)
      if (answer) msgToTurn.set(answer.id, id)
      prevTurnId = id
    }
    return { turnNodes: turns, messageToTurn: msgToTurn }
  }, [messages])

  // ── 全部节点：轮次链 + 已有分支对话 + Tab 草稿 ──
  const nodes = useMemo<MapNode[]>(() => {
    const list: MapNode[] = [...turnNodes]
    for (const group of forkGroups ?? []) {
      const parentTurn = group?.messageId ? messageToTurn.get(group.messageId) : undefined
      if (!parentTurn) continue
      for (const fork of group.forks ?? []) {
        if (!fork?.id) continue
        list.push({
          id: `branch:${fork.id}`,
          kind: 'branch',
          conversationId: fork.id,
          label: fork.title || titles[fork.id] || '',
          parentId: parentTurn,
        })
      }
    }
    for (const extra of localNodes) {
      if (!extra?.id) continue
      list.push({ id: extra.id, kind: 'draft', label: extra.label, parentId: extra.parentId })
    }
    return list
  }, [turnNodes, messageToTurn, forkGroups, titles, localNodes])

  // ── 布局：tidy tree，横轴按深度往右，纵轴按叶子顺序累加，父节点取子节点中线 ──
  const layout = useMemo(() => {
    const byId = new Map(nodes.map(node => [node.id, node]))
    const childrenOf = new Map<string, string[]>()
    const roots: string[] = []
    for (const node of nodes) {
      if (node.parentId && byId.has(node.parentId)) {
        const siblings = childrenOf.get(node.parentId) ?? []
        siblings.push(node.id)
        childrenOf.set(node.parentId, siblings)
      } else {
        roots.push(node.id)
      }
    }

    const base = new Map<string, { x: number; y: number }>()
    const visited = new Set<string>()
    let cursorY = 0
    const walk = (id: string, depth: number): number => {
      visited.add(id)
      const kids = (childrenOf.get(id) ?? []).filter(childId => !visited.has(childId))
      const x = depth * (NODE_W + GAP_X)
      let center: number
      if (kids.length === 0) {
        center = cursorY + NODE_H / 2
        cursorY += NODE_H + GAP_Y
      } else {
        const centers = kids.map(childId => walk(childId, depth + 1))
        center = (Math.min(...centers) + Math.max(...centers)) / 2
      }
      base.set(id, { x, y: center - NODE_H / 2 })
      return center
    }
    for (const rootId of roots) walk(rootId, 0)
    for (const node of nodes) if (!visited.has(node.id)) walk(node.id, 0)

    const placed = nodes.map(node => {
      const origin = base.get(node.id) ?? { x: 0, y: 0 }
      const offset = offsets[node.id]
      return { node, x: origin.x + (offset?.x ?? 0), y: origin.y + (offset?.y ?? 0) }
    })
    const byIdPlaced = new Map(placed.map(item => [item.node.id, item]))

    let bounds = { x: 0, y: 0, width: 0, height: 0 }
    if (placed.length > 0) {
      const minX = Math.min(...placed.map(item => item.x))
      const minY = Math.min(...placed.map(item => item.y))
      const maxX = Math.max(...placed.map(item => item.x + NODE_W))
      const maxY = Math.max(...placed.map(item => item.y + NODE_H))
      bounds = { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
    }

    const edges: { key: string; from: { x: number; y: number }; to: { x: number; y: number } }[] = []
    for (const item of placed) {
      const parentId = item.node.parentId
      if (!parentId) continue
      const parent = byIdPlaced.get(parentId)
      if (!parent) continue
      edges.push({
        key: `${parentId}->${item.node.id}`,
        from: { x: parent.x + NODE_W, y: parent.y + NODE_H / 2 },
        to: { x: item.x, y: item.y + NODE_H / 2 },
      })
    }

    return { placed, bounds, edges }
  }, [nodes, offsets])

  // ── 切换对话：读回该对话的节点位置与草稿子节点 ──
  useEffect(() => {
    try {
      const rawPos = window.localStorage.getItem(positionsKey(activeConversation))
      setOffsets(rawPos ? (JSON.parse(rawPos) as Record<string, { x: number; y: number }>) : {})
    } catch {
      setOffsets({})
    }
    try {
      const rawExtra = window.localStorage.getItem(extraKey(activeConversation))
      setLocalNodes(rawExtra ? (JSON.parse(rawExtra) as LocalNode[]) : [])
    } catch {
      setLocalNodes([])
    }
    fittedRef.current = ''
    setSelectedId(null)
    setOpenNodeId(null)
  }, [activeConversation])

  // ── 「整理画布」：清空本对话的手动偏移，回到 tidy 自动布局 ──
  useEffect(() => {
    if (tidyNonce === undefined) return
    if (tidyNonce === lastTidyPropRef.current) return
    lastTidyPropRef.current = tidyNonce
    setOffsets({})
    try {
      window.localStorage.removeItem(positionsKey(activeConversation))
    } catch {
      // 忽略持久化失败。
    }
    setTidyVersion(version => version + 1)
  }, [tidyNonce, activeConversation])

  // ── 发送即「认领」选中的草稿节点：新消息落库后，把那个空占位删掉，
  //    让真实的新一轮节点顶替它的位置，不再额外多出一个空节点。 ──
  useEffect(() => {
    // 切对话时消息条数也会变，但那不是「发送」：只更新基准，不认领任何草稿。
    if (activeConversation !== lastConversationRef.current) {
      lastConversationRef.current = activeConversation
      prevMsgLenRef.current = messages.length
      return
    }
    if (messages.length <= prevMsgLenRef.current) {
      prevMsgLenRef.current = messages.length
      return
    }
    prevMsgLenRef.current = messages.length
    const draftId = selectedId && localNodesRef.current.some(node => node.id === selectedId) ? selectedId : null
    if (!draftId) return
    const next = localNodesRef.current.filter(node => node.id !== draftId)
    setLocalNodes(next)
    try {
      window.localStorage.setItem(extraKey(activeConversation), JSON.stringify(next))
    } catch {
      // 忽略持久化失败。
    }
    setSelectedId(null)
    setOpenNodeId(null)
  }, [messages.length, selectedId, activeConversation])

  // ── 视口尺寸 ──
  useEffect(() => {
    const element = viewportRef.current
    if (!element) return
    setViewport({ width: element.clientWidth, height: element.clientHeight })
    return observeLayoutSize(element, ({ contentRect: { width, height } }) => {
      if (width <= 0 || height <= 0) return
      setViewport(current => current.width === width && current.height === height ? current : { width, height })
    })
  }, [])

  const fitToContent = useCallback(() => {
    if (viewport.width === 0 || viewport.height === 0) return
    if (layout.placed.length === 0) {
      setCamera(DEFAULT_CAMERA)
      return
    }
    setCamera(fitBounds(layout.bounds, viewport, 72, 1.1))
  }, [layout.bounds, layout.placed.length, viewport])

  // 每个对话只在首次铺满节点时自动适配一次；之后用户平移 / 缩放不被新消息打断。
  useEffect(() => {
    if (viewport.width === 0) return
    if (layout.placed.length === 0) return
    if (fittedRef.current === activeConversation) return
    fittedRef.current = activeConversation
    fitToContent()
  }, [activeConversation, viewport.width, layout.placed.length, fitToContent])

  // 「整理画布」清空偏移、布局重算后再适配一次视图（只对本次整理生效）。
  useEffect(() => {
    if (tidyVersion === 0) return
    if (tidyVersion === lastFittedTidyRef.current) return
    if (viewport.width === 0 || layout.placed.length === 0) return
    lastFittedTidyRef.current = tidyVersion
    fitToContent()
  }, [tidyVersion, layout.bounds, viewport.width, layout.placed.length, fitToContent])

  // ── 滚轮：默认平移，ctrl/meta 走锚点缩放 ──
  useEffect(() => {
    const element = viewportRef.current
    if (!element) return
    const onWheel = (event: WheelEvent) => {
      if ((event.target as HTMLElement | null)?.closest('[data-fork-overlay="true"]')) return
      event.preventDefault()
      const rect = element.getBoundingClientRect()
      const localX = event.clientX - rect.left
      const localY = event.clientY - rect.top
      if (event.ctrlKey || event.metaKey) {
        const current = cameraRef.current
        setCamera(zoomAt(current, current.zoom * Math.exp(-event.deltaY * 0.0022), localX, localY))
      } else {
        setCamera(panBy(cameraRef.current, -event.deltaX, -event.deltaY))
      }
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [])

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.button !== 1) return
    const target = event.target as HTMLElement
    if (target.closest('[data-fork-node="true"]')) return
    // 工具条 / 内容卡是画布上的「按钮」：这里一旦 setPointerCapture，pointerup 会被画布接管，
    // 浏览器随之把 click 派发给 pointerdown 与 pointerup 的公共祖先（也就是画布本身），
    // 按钮自己的 onClick 永远等不到 —— 表现就是点缩放、适配全都没反应。
    // 所以凡是可交互控件都直接放行，只让真正的空白画布起手平移。
    if (target.closest('button, a, input, textarea, select, [data-fork-overlay="true"], [data-fork-controls="true"]')) return
    setOpenNodeId(null)
    setSelectedId(null)
    const rect = event.currentTarget.getBoundingClientRect()
    panRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX - rect.left,
      startY: event.clientY - rect.top,
      originX: cameraRef.current.x,
      originY: cameraRef.current.y,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    setPanning(true)
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pan = panRef.current
    if (!pan || pan.pointerId !== event.pointerId) return
    const rect = event.currentTarget.getBoundingClientRect()
    const dx = event.clientX - rect.left - pan.startX
    const dy = event.clientY - rect.top - pan.startY
    setCamera(current => ({ x: pan.originX + dx, y: pan.originY + dy, zoom: current.zoom }))
  }

  const endPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (panRef.current?.pointerId !== event.pointerId) return
    panRef.current = null
    setPanning(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  // ── 单个节点拖动（与画布平移互不干扰） ──
  const handleNodePointerDown = (event: ReactPointerEvent<HTMLButtonElement>, id: string) => {
    if (event.button !== 0) return
    event.stopPropagation()
    const origin = offsets[id] ?? { x: 0, y: 0 }
    nodeDragRef.current = {
      pointerId: event.pointerId,
      id,
      startX: event.clientX,
      startY: event.clientY,
      originX: origin.x,
      originY: origin.y,
      moved: false,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const handleNodePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = nodeDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const dx = (event.clientX - drag.startX) / cameraRef.current.zoom
    const dy = (event.clientY - drag.startY) / cameraRef.current.zoom
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) drag.moved = true
    setOffsets(prev => ({ ...prev, [drag.id]: { x: drag.originX + dx, y: drag.originY + dy } }))
  }

  const handleNodePointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = nodeDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    event.stopPropagation()
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    nodeDragRef.current = null
    if (drag.moved) {
      suppressClickRef.current = true
      try {
        window.localStorage.setItem(positionsKey(activeConversation), JSON.stringify(offsetsRef.current))
      } catch {
        // 存不了就算了，本次拖动仍然有效。
      }
    }
  }

  const handleNodeClick = (node: MapNode) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      return
    }
    viewportRef.current?.focus({ preventScroll: true })
    setSelectedId(node.id)
    if (node.kind === 'branch' && node.conversationId) {
      onSelect(node.conversationId)
      return
    }
    if (node.kind === 'turn') {
      setOpenNodeId(current => (current === node.id ? null : node.id))
    }
  }

  const addDraftChild = (parentId: string) => {
    const id = `draft:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 6)}`
    const next: LocalNode[] = [
      ...localNodesRef.current,
      { id, parentId, label: zh ? '新对话轮（待填写）' : 'New turn (empty)', createdAt: Date.now() },
    ]
    setLocalNodes(next)
    try {
      window.localStorage.setItem(extraKey(activeConversation), JSON.stringify(next))
    } catch {
      // 忽略持久化失败。
    }
    setSelectedId(id)
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Tab') {
      if (!selectedId) return
      event.preventDefault()
      addDraftChild(selectedId)
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      // 只有「还没发消息」的草稿节点可以删：选中它按 Delete/Backspace 即移除（连同它下面的草稿子节点）。
      if (!selectedId) return
      if (!localNodesRef.current.some(node => node.id === selectedId)) return
      event.preventDefault()
      const byParent = new Map<string, string[]>()
      for (const node of localNodesRef.current) {
        const parentKey = node.parentId ?? ''
        const siblings = byParent.get(parentKey) ?? []
        siblings.push(node.id)
        byParent.set(parentKey, siblings)
      }
      const doomed = new Set<string>()
      const stack = [selectedId]
      while (stack.length > 0) {
        const id = stack.pop()
        if (!id || doomed.has(id)) continue
        doomed.add(id)
        const children = byParent.get(id)
        if (children) stack.push(...children)
      }
      const next = localNodesRef.current.filter(node => !doomed.has(node.id))
      setLocalNodes(next)
      try {
        window.localStorage.setItem(extraKey(activeConversation), JSON.stringify(next))
      } catch {
        // 忽略持久化失败。
      }
      setSelectedId(null)
      setOpenNodeId(null)
    } else if (event.key === 'Escape') {
      setOpenNodeId(null)
      setSelectedId(null)
    }
  }

  const zoomStep = (factor: number) => {
    if (viewport.width === 0 || viewport.height === 0) return
    setCamera(current => zoomAt(current, current.zoom * factor, viewport.width / 2, viewport.height / 2))
  }

  const grid = gridStyle(camera, 24)

  const openTurn = useMemo<MapNode | null>(() => {
    if (!openNodeId) return null
    const node = nodes.find(item => item.id === openNodeId)
    return node && node.kind === 'turn' ? node : null
  }, [openNodeId, nodes])

  const openPosition = useMemo(() => {
    if (!openNodeId) return null
    const item = layout.placed.find(entry => entry.node.id === openNodeId)
    if (!item) return null
    return {
      y: item.y * camera.zoom + camera.y,
      right: (item.x + NODE_W) * camera.zoom + camera.x,
    }
  }, [openNodeId, layout.placed, camera])

  if (layout.placed.length === 0) {
    return (
      <div className="flex h-full w-full items-center justify-center px-6 text-center" style={{ color: 'var(--muted-foreground)' }}>
        <p className="text-xs leading-relaxed">
          {zh ? '这条对话还没有消息。发一条消息，画布就会长出第一轮节点。' : 'This conversation has no messages yet. Send one to grow the first turn node.'}
        </p>
      </div>
    )
  }

  return (
    <div
      ref={viewportRef}
      data-panning={panning}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      className="conversation-fork-map relative h-full w-full select-none overflow-hidden outline-none"
      style={{
        backgroundColor: 'var(--background)',
        backgroundImage: 'radial-gradient(circle, color-mix(in srgb, var(--muted-foreground) 22%, transparent) 1px, transparent 1px)',
        backgroundSize: grid.backgroundSize,
        backgroundPosition: grid.backgroundPosition,
        touchAction: 'none',
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endPan}
      onPointerCancel={endPan}
    >
      {/* 世界层：单层 translate + scale，与 design-canvas 的相机约定一致 */}
      <div
        className="absolute left-0 top-0"
        style={{
          transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`,
          transformOrigin: '0 0',
        }}
      >
        <svg
          className="pointer-events-none absolute"
          style={{ left: layout.bounds.x, top: layout.bounds.y, overflow: 'visible' }}
          width={Math.max(1, layout.bounds.width)}
          height={Math.max(1, layout.bounds.height)}
          aria-hidden="true"
        >
          {layout.edges.map(edge => {
            const sx = edge.from.x - layout.bounds.x
            const sy = edge.from.y - layout.bounds.y
            const ex = edge.to.x - layout.bounds.x
            const ey = edge.to.y - layout.bounds.y
            const midX = (sx + ex) / 2
            return (
              <path
                key={edge.key}
                d={`M ${sx} ${sy} C ${midX} ${sy}, ${midX} ${ey}, ${ex} ${ey}`}
                fill="none"
                stroke="color-mix(in srgb, var(--muted-foreground) 45%, transparent)"
                strokeWidth={1.5}
              />
            )
          })}
        </svg>

        {layout.placed.map(({ node, x, y }) => {
          const isBranch = node.kind === 'branch'
          const isDraft = node.kind === 'draft'
          const isSelected = node.id === selectedId
          const questionText = node.question ? condenseText(node.question.content || '', 120) : ''
          const answerText = node.answer ? condenseText(node.answer.content || '', 120) : ''
          const draftTyped = isDraft && isSelected ? (composerText ?? '').trim() : ''
          const title = isBranch || isDraft
            ? (isDraft
                ? (draftTyped || node.label || (zh ? '新对话轮（待填写）' : 'New turn'))
                : (node.label || (zh ? '未命名分支' : 'Untitled branch')))
            : (questionText || (zh ? '（无提问）' : '(no question)'))
          const answerPreview = node.answer
            ? (answerText || (zh ? '（空回复）' : '(empty reply)'))
            : (zh ? '等待回复…' : 'Waiting for reply…')
          return (
            <button
              key={node.id}
              data-fork-node="true"
              type="button"
              onClick={() => handleNodeClick(node)}
              onPointerDown={event => handleNodePointerDown(event, node.id)}
              onPointerMove={handleNodePointerMove}
              onPointerUp={handleNodePointerUp}
              onPointerCancel={handleNodePointerUp}
              title={isDraft ? (zh ? '按 Delete 删除这个空节点' : 'Press Delete to delete this empty node') : title}
              className={cn(
                'absolute flex flex-col justify-center overflow-hidden rounded-xl border px-3 text-left leading-normal focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-primary',
                isSelected ? 'outline-2 -outline-offset-2 outline-primary' : 'outline-none',
                isSelected && (isBranch || isDraft ? 'outline-dashed' : 'outline-solid'),
              )}
              style={{
                left: x,
                top: y,
                width: NODE_W,
                height: NODE_H,
                borderStyle: isBranch || isDraft ? 'dashed' : 'solid',
                borderColor: isSelected ? 'var(--primary)' : (isBranch || isDraft ? 'var(--border)' : 'color-mix(in srgb, var(--primary) 40%, var(--border))'),
                backgroundColor: isBranch || isDraft
                  ? 'color-mix(in srgb, var(--muted-foreground) 8%, var(--background))'
                  : 'var(--background)',
                opacity: isDraft ? 0.9 : 1,
              }}
            >
              <span className="flex flex-col gap-1">
                <span className="flex items-center gap-1.5">
                  {isBranch
                    ? <GitBranch className="size-3.5 shrink-0" style={{ color: 'var(--muted-foreground)' }} aria-hidden="true" />
                    : isDraft
                      ? <Plus className="size-3.5 shrink-0" style={{ color: 'var(--muted-foreground)' }} aria-hidden="true" />
                      : node.question
                        ? <User className="size-3.5 shrink-0" style={{ color: 'var(--primary)' }} aria-hidden="true" />
                        : <Sparkles className="size-3.5 shrink-0" style={{ color: 'var(--muted-foreground)' }} aria-hidden="true" />}
                  <span
                    className="min-w-0 flex-1 line-clamp-2 text-[12px] font-medium leading-snug"
                    style={{ color: (isBranch || isDraft) ? (isDraft && draftTyped ? 'var(--foreground)' : 'var(--muted-foreground)') : 'var(--foreground)' }}
                  >
                    {title}
                  </span>
                </span>
                {!isBranch && !isDraft && (
                  <span className="flex items-start gap-1.5 pl-[20px]">
                    <Sparkles className="mt-[3px] size-2.5 shrink-0" style={{ color: 'var(--muted-foreground)' }} aria-hidden="true" />
                    <span className="min-w-0 flex-1 line-clamp-2 text-[11px] leading-snug" style={{ color: 'var(--muted-foreground)' }}>
                      {answerPreview}
                    </span>
                  </span>
                )}
              </span>
            </button>
          )
        })}
      </div>

      {/* 点对话轮节点就地弹出的「这一轮」内容卡：不跳视图，直接看这一轮问了什么 / 答了什么。 */}
      {openTurn && openPosition && (
        <div
          data-fork-overlay="true"
          className="absolute z-30"
          onPointerDown={event => event.stopPropagation()}
          style={{
            left: Math.max(8, Math.min(openPosition.right + 12, viewport.width - 348)),
            top: Math.max(8, Math.min(openPosition.y, viewport.height - 140)),
          }}
        >
          <div
            className="w-[336px] max-w-[calc(100vw-2rem)] rounded-xl border shadow-xl"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--background)', maxHeight: 'min(60vh, 520px)', display: 'flex', flexDirection: 'column' }}
          >
            <div className="flex items-center justify-between gap-2 border-b px-3 py-1.5" style={{ borderColor: 'var(--border)' }}>
              <span className="text-xs font-medium" style={{ color: 'var(--foreground)' }}>{zh ? '这一轮对话' : 'This turn'}</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    const targetId = openTurn.answer?.id || openTurn.question?.id
                    if (targetId) onOpenMessage(targetId)
                    setOpenNodeId(null)
                  }}
                  className="rounded px-1.5 py-0.5 text-[11px] hover:bg-accent"
                  style={{ color: 'var(--muted-foreground)' }}
                >
                  {zh ? '在对话中打开' : 'Open in chat'}
                </button>
                <button
                  type="button"
                  onClick={() => setOpenNodeId(null)}
                  className="flex h-6 w-6 items-center justify-center rounded-full hover:bg-accent"
                  style={{ color: 'var(--muted-foreground)' }}
                  title={zh ? '收起' : 'Close'}
                >
                  <X size={13} className="size-[13px]" />
                </button>
              </div>
            </div>
            <ScrollArea className="" contentClassName="px-3 py-2" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div>
                <div className="mb-0.5 text-[10px] font-medium" style={{ color: 'var(--muted-foreground)' }}>{zh ? '你' : 'You'}</div>
                <MarkdownView className="text-[12px] leading-relaxed break-words" style={{ color: 'var(--foreground)' }}>
                  {openTurn.question?.content || (zh ? '（无提问）' : '(no question)')}
                </MarkdownView>
              </div>
              <div>
                <div className="mb-0.5 text-[10px] font-medium" style={{ color: 'var(--muted-foreground)' }}>{zh ? '助手' : 'Assistant'}</div>
                <MarkdownView className="text-[12px] leading-relaxed break-words" style={{ color: 'var(--foreground)' }}>
                  {openTurn.answer?.content || (zh ? '这一轮还没有回复。' : 'No reply yet for this turn.')}
                </MarkdownView>
              </div>
            </ScrollArea>
          </div>
        </div>
      )}

      {/* 工具条：适配 / 缩放（悬在画布上方，不参与画布的起手平移） */}
      <div data-fork-controls="true" className="absolute bottom-3 right-4 z-10 flex items-center gap-1 rounded-full border px-1 py-1 shadow-lg" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--background)' }}>
        <button type="button" onClick={() => zoomStep(1 / 1.2)} className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-accent" style={{ color: 'var(--muted-foreground)' }} title={zh ? '缩小' : 'Zoom out'}>
          <Minus size={13} className="size-[13px]" />
        </button>
        <button type="button" onClick={fitToContent} className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-accent" style={{ color: 'var(--muted-foreground)' }} title={zh ? '适配视图' : 'Fit view'}>
          <Maximize2 size={13} className="size-[13px]" />
        </button>
        <button type="button" onClick={() => zoomStep(1.2)} className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-accent" style={{ color: 'var(--muted-foreground)' }} title={zh ? '放大' : 'Zoom in'}>
          <Plus size={13} className="size-[13px]" />
        </button>
      </div>

      {/* 左下角操作提示 */}
      <div className="pointer-events-none absolute bottom-3 left-4 z-10 rounded-full border px-2.5 py-1 text-[10px]" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--background)', color: 'var(--muted-foreground)' }}>
        {selectedId
          ? (zh ? '已选中节点 · 按 Tab 新建子节点（已有子节点则成叉）' : 'Selected · press Tab to add a child (2nd child = fork)')
          : (zh ? '点节点查看这一轮，选中后按 Tab 新建子节点' : 'Click a turn to view it; select then Tab to add a child')}
      </div>
    </div>
  )
}
