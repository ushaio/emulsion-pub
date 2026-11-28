import { ScrollArea } from '@/components/ui/scroll-area'
import { useEffect, useRef, useState } from 'react'
import { Eye, Hand, LayoutTemplate, MousePointer2, PanelRight, Sparkles, X } from 'lucide-react'

import { ResizeHandle, usePanelWidth } from '@/components/ui/ResizeHandle'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { PageStrip, type ZineRailView } from './PageStrip'
import { SlotContextBar } from './SlotContextBar'
import { SlotInspector } from './SlotInspector'
import { SlotLayers } from './SlotLayers'
import { SpreadCanvas } from './SpreadCanvas'
import { ZineAiAssistant } from './ZineAiAssistant'
import { ZineQuickCanvasBar } from './ZineQuickCanvasBar'
import { ZineQuickRail } from './ZineQuickRail'
import { ZineQuickSelectionBar } from './ZineQuickSelectionBar'
import { ZineToolbar } from './ZineToolbar'

import { getSlotPageSide } from '@/lib/zine/layout/geometry'
import { applyGestureBoundary } from '@/lib/zine/editor/gesture-session'
import { isZineControlTarget, isZineShortcutTarget } from '@/lib/zine/editor/input'
import { flushZineOperations, recordZineOperation } from '@/lib/zine/editor/operation-log'
import { getProjectSpreadSize } from '@/lib/zine/layout/page-sizes'
import { getProjectBleedMm, getSpreadPageNumbers } from '@/lib/zine/pdf/print'
import { getProjectMode } from '@/lib/zine/project/mode'
import { usePreferences } from '@/store/preferences'
import { useZineStore } from '@/store/zine'

function describeError(value: unknown) {
  if (value instanceof Error) return { name: value.name, message: value.message, stack: value.stack }
  return { message: String(value) }
}

const INSPECTOR_MIN_WIDTH = 220
const INSPECTOR_MAX_WIDTH = 520
const INSPECTOR_DEFAULT_WIDTH = 248

export function ZineEditor() {
  const [canvasZoom, setCanvasZoom] = useState(1)
  const [canvasTool, setCanvasTool] = useState<'select' | 'hand'>('select')
  const [preview, setPreview] = useState(false)
  const [assistantCommand, setAssistantCommand] = useState<{ id: number; text: string }>()
  const commandSequence = useRef(0)
  const [inspectorOpen, setInspectorOpen] = useState(() => window.innerWidth >= 1200)
  const [railView, setRailView] = useState<ZineRailView>('pages')
  const [assistantOpen, setAssistantOpen] = useState(false)
  const editorRef = useRef<HTMLDivElement | null>(null)
  const language = usePreferences((state) => state.language)
  const storedInspectorWidth = usePreferences((state) => state.zineInspectorWidth)
  const setInspectorWidth = usePreferences((state) => state.setZineInspectorWidth)
  const inspectorResize = usePanelWidth({ stored: storedInspectorWidth, commit: setInspectorWidth, min: INSPECTOR_MIN_WIDTH, max: INSPECTOR_MAX_WIDTH })
  const project = useZineStore((state) => state.project)
  const activeSpreadId = useZineStore((state) => state.activeSpreadId)
  const selectedSlotId = useZineStore((state) => state.selectedSlotId)
  const editingSlotId = useZineStore((state) => state.editingSlotId)
  const selectSlot = useZineStore((state) => state.selectSlot)
  const projectId = project?.id
  const activeTool = editingSlotId ? 'select' : canvasTool
  const canvasPreview = preview && !editingSlotId


  useEffect(() => {
    if (!editingSlotId) return
    setCanvasTool('select')
    setPreview(false)
  }, [editingSlotId])

  useEffect(() => {
    if (!projectId) return
    const sessionProject = useZineStore.getState().project

    recordZineOperation('editor_session_started', {
      projectId,
      spreadCount: sessionProject?.spreads.length ?? 0,
      assetCount: sessionProject?.assets.length ?? 0,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      devicePixelRatio: window.devicePixelRatio,
      userAgent: navigator.userAgent,
    }, { flush: true })

    function onError(event: ErrorEvent) {
      recordZineOperation('window_error', {
        message: event.message,
        filename: event.filename,
        line: event.lineno,
        column: event.colno,
        error: describeError(event.error),
      }, { flush: true })
    }

    function onUnhandledRejection(event: PromiseRejectionEvent) {
      recordZineOperation('unhandled_rejection', describeError(event.reason), { flush: true })
    }

    let longTaskObserver: PerformanceObserver | null = null
    if (typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes.includes('longtask')) {
      longTaskObserver = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          recordZineOperation('long_task', {
            name: entry.name,
            startTime: Math.round(entry.startTime),
            duration: Math.round(entry.duration),
          }, { flush: true })
        }
      })
      longTaskObserver.observe({ entryTypes: ['longtask'] })
    }

    window.addEventListener('error', onError)
    window.addEventListener('unhandledrejection', onUnhandledRejection)
    return () => {
      window.removeEventListener('error', onError)
      window.removeEventListener('unhandledrejection', onUnhandledRejection)
      longTaskObserver?.disconnect()
      recordZineOperation('editor_session_ended', { projectId }, { flush: true })
      void flushZineOperations()
    }
  }, [projectId])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!isZineShortcutTarget(event.target) || event.defaultPrevented || event.isComposing) return

      const state = useZineStore.getState()
      const key = event.key
      const commandKey = event.ctrlKey || event.metaKey
      const quickMode = getProjectMode(state.project) === 'quick'
      const spread = state.project?.spreads.find((item) => item.id === state.activeSpreadId)
      const slot = spread?.slots.find((item) => item.id === state.selectedSlotId)
      if (state.editingSlotId || editorRef.current?.querySelector('[data-zine-gesture]')) {
        if (commandKey && ['s', 'c', 'v', 'd', 'z', 'y'].includes(key.toLowerCase())) event.preventDefault()
        return
      }

      if (commandKey && key.toLowerCase() === 's') {
        event.preventDefault()
        void state.save()
        return
      }
      if (preview) {
        if (key === 'Escape' || key.toLowerCase() === 'p' && !commandKey) {
          event.preventDefault()
          setPreview(false)
        }
        return
      }
      if (commandKey && key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) state.redo()
        else state.undo()
        return
      }
      if (commandKey && key.toLowerCase() === 'y') {
        event.preventDefault()
        state.redo()
        return
      }

      if (!state.project || !spread || state.aiTaskId) return

      if (quickMode) {
        if (event.altKey || isZineControlTarget(event.target)) return
        // 快捷模式只保留预览、翻页、取消选中；增删槽位、复制粘贴等专业操作不暴露。
        if (key.toLowerCase() === 'p' && !commandKey) {
          event.preventDefault()
          state.editSlot(null)
          setPreview(true)
        } else if (key === 'Escape') {
          event.preventDefault()
          state.editSlot(null)
          state.selectSlot(null)
        } else if (key === 'PageUp' || key === 'PageDown') {
          event.preventDefault()
          const index = state.project.spreads.findIndex((item) => item.id === spread.id)
          const next = state.project.spreads[index + (key === 'PageDown' ? 1 : -1)]
          if (next) state.setActiveSpread(next.id)
        }
        return
      }

      if (commandKey) {
        if (key.toLowerCase() === 'v') {
          event.preventDefault()
          state.pasteSlot(spread.id)
        } else if (slot && key.toLowerCase() === 'c') {
          event.preventDefault()
          state.copySlot(spread.id, slot.id)
        } else if (slot && key.toLowerCase() === 'd') {
          event.preventDefault()
          state.duplicateSlot(spread.id, slot.id)
        } else if (slot && (event.code === 'BracketLeft' || event.code === 'BracketRight')) {
          event.preventDefault()
          state.reorderSlot(spread.id, slot.id, event.code === 'BracketLeft'
            ? event.shiftKey ? 'back' : 'backward'
            : event.shiftKey ? 'front' : 'forward')
        }
        return
      }
      if (event.altKey || isZineControlTarget(event.target)) return

      if (key === 'Escape') {
        event.preventDefault()
        state.editSlot(null)
        state.selectSlot(null)
        return
      }
      if (!event.repeat && ['v', 'h', 'p', 't', 'i'].includes(key.toLowerCase())) {
        event.preventDefault()
        if (key.toLowerCase() === 'v') setCanvasTool('select')
        if (key.toLowerCase() === 'h') { state.editSlot(null); setCanvasTool('hand') }
        if (key.toLowerCase() === 'p') { state.editSlot(null); setPreview(true) }
        if (key.toLowerCase() === 't' || key.toLowerCase() === 'i') {
          setCanvasTool('select')
          state.addSlot(spread.id, key.toLowerCase() === 't' ? 'text' : 'image')
        }
        return
      }
      if (key === 'PageUp' || key === 'PageDown') {
        event.preventDefault()
        const index = state.project.spreads.findIndex((item) => item.id === spread.id)
        const next = state.project.spreads[index + (key === 'PageDown' ? 1 : -1)]
        if (next) state.setActiveSpread(next.id)
        return
      }
      if (!slot || canvasTool === 'hand') return
      if (key === 'Enter') {
        event.preventDefault()
        state.editSlot(slot.id)
        return
      }
      if (key === 'Delete' || key === 'Backspace') {
        event.preventDefault()
        state.removeSlot(spread.id, slot.id)
        return
      }

      const nudges: Record<string, [number, number]> = {
        ArrowUp: [0, -1],
        ArrowDown: [0, 1],
        ArrowLeft: [-1, 0],
        ArrowRight: [1, 0],
      }
      const nudge = nudges[key]
      if (!nudge) return

      event.preventDefault()
      const step = event.shiftKey ? 10 : 1
      const { pageW, pageH, spreadW } = getProjectSpreadSize(state.project)
      const next = applyGestureBoundary({ ...slot, x: slot.x + nudge[0] * step, y: slot.y + nudge[1] * step }, { bleed: getProjectBleedMm(state.project), pageH, spreadW })
      state.updateSlot(spread.id, slot.id, { x: next.x, y: next.y, page: getSlotPageSide({ ...slot, ...next }, pageW) }, { recordHistory: !event.repeat })
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [preview, canvasTool])

  if (!project) {
    return <div className="flex h-full items-center justify-center text-sm text-muted-foreground">Zine project not loaded</div>
  }

  const quickMode = getProjectMode(project) === 'quick'
  const activeSpread = project.spreads.find((spread) => spread.id === activeSpreadId) ?? project.spreads[0]
  const pageNumbers = getSpreadPageNumbers(project, Math.max(0, project.spreads.indexOf(activeSpread)))
  const pageLabel = pageNumbers === 'cover' ? (language === 'zh' ? '封面' : 'Cover') : `P${pageNumbers.left} — ${pageNumbers.right}`
  // 顶栏工具按钮：h-7 的紧凑工具栏密度，按下态用 accent 表达（原 aria-pressed 语义保留）
  const toolClass = 'h-7 shrink-0 gap-1.5 px-2 text-xs'
  const toolActiveClass = (active: boolean) => cn(toolClass, active ? 'bg-accent text-foreground' : 'text-muted-foreground')

  return (
    <div ref={editorRef} data-zine-editor tabIndex={-1} className="zine-editor flex h-full min-h-0 flex-col overflow-hidden bg-background outline-none">
      <ZineToolbar />
      <div className="relative flex min-h-0 flex-1">
        {quickMode ? <ZineQuickRail /> : <PageStrip activeView={railView} onViewChange={setRailView} />}
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          {quickMode ? (
            <ZineQuickCanvasBar
              pageLabel={pageLabel}
              preview={preview}
              onTogglePreview={() => {
                useZineStore.getState().editSlot(null)
                setPreview((value) => !value)
              }}
            />
          ) : (
          <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border bg-card px-3" role="toolbar" aria-label={language === 'zh' ? '画布工具' : 'Canvas tools'}>
            <Button type="button" variant="ghost" size="sm" className={toolActiveClass(canvasTool === 'select')} title={language === 'zh' ? '选择 (V)' : 'Select (V)'} aria-label={language === 'zh' ? '选择工具' : 'Select tool'} aria-pressed={canvasTool === 'select'} onClick={() => setCanvasTool('select')}><MousePointer2 size={14} /><span className="hidden sm:inline">{language === 'zh' ? '选择' : 'Select'}</span></Button>
            <Button type="button" variant="ghost" size="sm" className={toolActiveClass(canvasTool === 'hand')} title={language === 'zh' ? '平移 (H)，或按住空格' : 'Pan (H), or hold Space'} aria-label={language === 'zh' ? '平移工具' : 'Hand tool'} aria-pressed={canvasTool === 'hand'} onClick={() => { useZineStore.getState().editSlot(null); setCanvasTool('hand') }}><Hand size={14} /><span className="hidden sm:inline">{language === 'zh' ? '平移' : 'Pan'}</span></Button>
            <span className="ml-2 hidden border-l border-border pl-3 text-[11px] tabular-nums text-muted-foreground sm:inline">{pageLabel}</span>
            <div className="flex-1" />
            <Button type="button" variant="ghost" size="sm" className={toolActiveClass(false)} title={language === 'zh' ? '在设计助手中使用 /快速成刊' : 'Use /quick-compose in the design assistant'} onClick={() => { setAssistantCommand({ id: ++commandSequence.current, text: language === 'zh' ? '/快速成刊 ' : '/quick-compose ' }); setInspectorOpen(false); setAssistantOpen(true) }}><LayoutTemplate size={14} /><span>{language === 'zh' ? '快速成刊' : 'Quick compose'}</span></Button>
            <Button type="button" variant="ghost" size="sm" className={toolActiveClass(preview)} title={language === 'zh' ? '预览 (P)' : 'Preview (P)'} aria-pressed={preview} onClick={() => { useZineStore.getState().editSlot(null); setPreview((value) => !value) }}><Eye size={14} /><span>{language === 'zh' ? '预览' : 'Preview'}</span></Button>
            <Button type="button" variant="ghost" size="sm" className={toolActiveClass(inspectorOpen)} title={language === 'zh' ? '位置、尺寸与图层' : 'Position, size and layers'} aria-label={language === 'zh' ? '属性面板' : 'Properties panel'} aria-expanded={inspectorOpen} onClick={() => { setInspectorOpen((value) => !value); setAssistantOpen(false) }}><PanelRight size={14} /><span className="hidden md:inline">{language === 'zh' ? '属性' : 'Properties'}</span></Button>
            <Button type="button" variant="ghost" size="sm" className={toolActiveClass(false)} onClick={() => { setAssistantCommand(undefined); setAssistantOpen((value) => !value); setInspectorOpen(false) }} aria-label={language === 'zh' ? '设计助手' : 'Design assistant'} title={language === 'zh' ? '设计助手' : 'Design assistant'} aria-expanded={assistantOpen}><Sparkles size={14} /></Button>
          </div>
          )}
          <div className="relative flex min-h-0 flex-1">
          <SpreadCanvas
            project={project}
            activeSpread={activeSpread}
            selectedSlotId={selectedSlotId}
            zoom={canvasZoom}
            onZoomChange={setCanvasZoom}
            onSelectSlot={selectSlot}
            tool={quickMode ? 'select' : activeTool}
            preview={canvasPreview}
          />
          {!canvasPreview && (quickMode ? <ZineQuickSelectionBar /> : <SlotContextBar />)}
          </div>
        </div>
        {!quickMode && inspectorOpen ? <aside className="zine-inspector relative flex shrink-0 flex-col border-l border-border bg-card" aria-label={language === 'zh' ? '元素属性' : 'Element properties'} style={{ width: `${inspectorResize.width}px` }}>
          <ResizeHandle
            edge="left"
            label={language === 'zh' ? '调整属性面板宽度' : 'Resize the properties panel'}
            min={INSPECTOR_MIN_WIDTH}
            max={INSPECTOR_MAX_WIDTH}
            defaultWidth={INSPECTOR_DEFAULT_WIDTH}
            {...inspectorResize}
          />
          <div className="flex h-10 shrink-0 items-center justify-between border-b border-border px-3">
            <span className="text-xs font-medium">{language === 'zh' ? '属性' : 'Properties'}</span>
            <Button type="button" variant="ghost" size="icon-xs" onClick={() => setInspectorOpen(false)} aria-label={language === 'zh' ? '收起属性面板' : 'Close properties panel'}><X size={13} /></Button>
          </div>
          <ScrollArea className="min-h-0 flex-1"><SlotInspector /></ScrollArea>
          {/* 图层贴在属性面板底部：选中元素的属性与同一页的图层是同一件事，放一起不用来回看。 */}
          <div className="flex h-64 max-h-[45%] min-h-0 shrink-0 flex-col border-t border-border">
            <SlotLayers />
          </div>
        </aside> : null}
        {!quickMode && assistantOpen ? <ZineAiAssistant key={project.id} initialCommand={assistantCommand} onClose={() => setAssistantOpen(false)} /> : null}
      </div>
    </div>
  )
}
