import { useEffect, useState, type RefObject } from 'react'
import { BookmarkPlus, MessageSquareQuote } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ScaleIn } from '@/lib/ui/motion-presets'

/**
 * 选中正文后浮在选区上方的小工具栏 —— 只有 AI 对话页挂它，浮球与设计助手保持原样。
 *
 * 「提问」把选中那段变成输入框上方的引用（走既有的 quote 通道，不直接发送），
 * 「加入资源库」把它存成一条文本素材。两件事都不动正文。
 *
 * 三个容易踩的地方：① 点工具栏本身会让浏览器清掉选区，所以按下时 `preventDefault`，
 * 否则点击还没落地选区就没了；② 滚动或缩放之后 `getBoundingClientRect` 就过期，
 * 宁可收起也不钉在原地；③ 位置用 fixed 定位，不参与消息区的布局。
 */
interface MessageSelectionToolbarProps {
  /** 选区必须落在这个容器里才认（AI 页传消息滚动区）。 */
  hostRef: RefObject<HTMLElement | null>
  t: (key: string) => string
  /** 引用这段文字去提问（预览在输入框上方，不直接发送）。 */
  onAsk: (text: string) => void
  /** 把这段文字收进 AI 资源库。 */
  onClip: (text: string) => void
}

type SelectionAnchor = { text: string; x: number; y: number }

// 工具栏大致半宽、以及至少离顶多少：只用来把浮层夹回可视区，精确宽度交给内容。
const TOOLBAR_HALF_WIDTH = 110
const TOOLBAR_MIN_TOP = 56

/** 标了这个属性的区域是背景板（如对话空态），里面的选区一律不认。 */
const NO_SELECT_SELECTOR = '[data-ai-no-select]'

function elementOf(node: Node | null): Element | null {
  if (!node) return null
  return node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element)
}

/** 选区的任意一端落在背景板里就不算正文选区。 */
function touchesNoSelectArea(range: Range): boolean {
  const start = elementOf(range.startContainer)
  if (start?.closest(NO_SELECT_SELECTOR)) return true
  return Boolean(elementOf(range.endContainer)?.closest(NO_SELECT_SELECTOR))
}

export function MessageSelectionToolbar({ hostRef, t, onAsk, onClip }: MessageSelectionToolbarProps) {
  const [anchor, setAnchor] = useState<SelectionAnchor | null>(null)

  useEffect(() => {
    const read = () => {
      const host = hostRef.current
      const selection = window.getSelection()
      if (!host || !selection || selection.isCollapsed || selection.rangeCount === 0) {
        setAnchor(null)
        return
      }
      const range = selection.getRangeAt(0)
      if (!host.contains(range.commonAncestorContainer)) {
        setAnchor(null)
        return
      }
      // 空态那类背景板（data-ai-no-select）里的文字不是「聊出来的正文」，不弹工具栏。
      if (touchesNoSelectArea(range)) {
        setAnchor(null)
        return
      }
      const text = selection.toString().trim()
      const rect = range.getBoundingClientRect()
      if (text === '' || (rect.width === 0 && rect.height === 0)) {
        setAnchor(null)
        return
      }
      setAnchor({
        // 贴到窗口边上时夹回来，别让浮层被裁掉一半。
        x: Math.min(Math.max(rect.left + rect.width / 2, TOOLBAR_HALF_WIDTH + 8), window.innerWidth - TOOLBAR_HALF_WIDTH - 8),
        y: Math.max(rect.top, TOOLBAR_MIN_TOP),
        text,
      })
    }
    const hide = () => setAnchor(null)
    document.addEventListener('selectionchange', read)
    window.addEventListener('resize', hide)
    const host = hostRef.current
    host?.addEventListener('scroll', hide, true)
    return () => {
      document.removeEventListener('selectionchange', read)
      window.removeEventListener('resize', hide)
      host?.removeEventListener('scroll', hide, true)
    }
  }, [hostRef])

  if (!anchor) return null

  // 动作先跑，选区随后清掉：留着高亮会让人以为还能再点一次。
  const run = (action: (text: string) => void) => {
    const text = anchor.text
    window.getSelection()?.removeAllRanges()
    setAnchor(null)
    action(text)
  }

  return (
    <div
      className="fixed z-[130]"
      style={{ left: anchor.x, top: anchor.y, transform: 'translate(-50%, calc(-100% - 8px))' }}
      onMouseDown={event => event.preventDefault()}
    >
      <ScaleIn
        role="toolbar"
        aria-label={t('admin.ai_selection_ask')}
        className="flex items-center gap-0.5 rounded-md border p-1 shadow-lg"
        style={{ borderColor: 'var(--border)', backgroundColor: 'var(--popover)' }}
      >
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="h-6 gap-1 px-1.5 text-[11px] hover:bg-accent"
          onClick={() => run(onAsk)}
        >
          <MessageSquareQuote size={14} className="size-[14px]" aria-hidden="true" />
          {t('admin.ai_selection_ask')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="h-6 gap-1 px-1.5 text-[11px] hover:bg-accent"
          onClick={() => run(onClip)}
        >
          <BookmarkPlus size={14} className="size-[14px]" aria-hidden="true" />
          {t('admin.ai_selection_clip')}
        </Button>
      </ScaleIn>
    </div>
  )
}