import { useEffect, useState, type RefObject } from 'react'
import { BookmarkPlus, MessageSquareQuote } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ScaleIn } from '@/lib/ui/motion-presets'

/**
 * 选中正文后浮在选区上方的小工具栏 —— 只有 AI 对话页挂它，浮球与设计助手保持原样。
 *
 * 「提问」把选中那段变成输入框上方的引用（走既有的 quote 通道，不直接发送），
 * 「加入暂存区」把它存成一条文本素材，收在右栏。两件事都不动正文。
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
  /**
   * 把这段文字收进暂存区。第二个参数是它所在那条回复的锚点 id：存下来之后
   * 右栏那条素材才能「定位到出处」——点一下跳回这条对话的这一轮。
   */
  onClip: (text: string, messageAnchorId: string) => void
}

type SelectionAnchor = { text: string; x: number; y: number; messageAnchorId: string }

// 工具栏大致半宽、以及至少离顶多少：只用来把浮层夹回可视区，精确宽度交给内容。
const TOOLBAR_HALF_WIDTH = 110
const TOOLBAR_MIN_TOP = 56

/** 标了这个属性的区域是背景板（如对话空态），里面的选区一律不认。 */
const NO_SELECT_SELECTOR = '[data-ai-no-select]'

/**
 * 只有「AI 回复的正文」才弹工具栏：用户消息、身份行、调用链、思考过程、fork 角标、
 * 输入区这些都在宿主里，但它们不是「聊出来的正文」—— 在那些地方选中一段话，复制就够了，
 * 「提问 / 加入暂存区」反而像误触。
 */
const ASSISTANT_SELECTOR = '.ai-message--assistant'
const ASSISTANT_CONTENT_SELECTOR = '.ai-message__assistant-content'
/** 从这些区域里起头的选区一律不认：思考块 / 调用链 / 用户气泡 / 身份行。 */
const EXCLUDED_START_SELECTOR = [
  '.ai-message__trace',
  '.thinking-block',
  '.ai-message__identity',
  '.ai-message__user-surface',
].join(', ')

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

/**
 * 把选区裁到助手正文里，返回这一段及其文字。
 *
 * 不能只看「两端是否都落在正文节点里」：三击中文段落时浏览器会按「整块一个段落」选，
 * 端点经常落在段落容器、`.ai-markdown`、甚至正文容器之外的兄弟块上（拖到末尾常把
 * 下一行的换行一起带上），逐端判定会整段被判成「不在正文」。所以改成先认消息与起点，
 * 再把范围裁剪到 `.ai-message__assistant-content` 的边界内，只要有真实正文文字就算。
 */
function clipToAssistantContent(range: Range): { range: Range; text: string; messageAnchorId: string } | null {
  const start = elementOf(range.startContainer)
  const end = elementOf(range.endContainer)
  if (!start || !end) return null
  const article = start.closest(ASSISTANT_SELECTOR)
  // 跨消息、跨到输入区的选区不认；从思考块/用户气泡里起头的不认。
  if (!article || end.closest(ASSISTANT_SELECTOR) !== article) return null
  if (start.closest(EXCLUDED_START_SELECTOR)) return null
  const content = article.querySelector<Element>(ASSISTANT_CONTENT_SELECTOR)
  if (!content) return null

  const bounds = document.createRange()
  bounds.selectNodeContents(content)
  const clipped = range.cloneRange()
  if (clipped.compareBoundaryPoints(Range.START_TO_START, bounds) < 0) clipped.setStart(content, 0)
  if (clipped.compareBoundaryPoints(Range.END_TO_END, bounds) > 0) clipped.setEnd(content, content.childNodes.length)
  const text = clipped.toString().trim()
  if (clipped.collapsed || text === '') return null
  // 锚点就是气泡上的 `data-ai-message-id`（AI 页用它做「回到这一条」的落点），
  // 空串也照收：老消息没有锚点时，剪藏只记对话、不记具体位置。
  const messageAnchorId = article.getAttribute('data-ai-message-id') || ''
  return { range: clipped, text, messageAnchorId }
}

export function MessageSelectionToolbar({ hostRef, t, onAsk, onClip }: MessageSelectionToolbarProps) {
  const [anchor, setAnchor] = useState<SelectionAnchor | null>(null)

  useEffect(() => {
    let readTimer: number | undefined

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
      // 只管助手回复的正文：把选区裁到正文容器里，沾不到正文（用户消息、身份行、调用链…）就不弹。
      const clipped = clipToAssistantContent(range)
      if (!clipped) {
        setAnchor(null)
        return
      }
      const rect = clipped.range.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) {
        setAnchor(null)
        return
      }
      setAnchor({
        // 贴到窗口边上时夹回来，别让浮层被裁掉一半。
        x: Math.min(Math.max(rect.left + rect.width / 2, TOOLBAR_HALF_WIDTH + 8), window.innerWidth - TOOLBAR_HALF_WIDTH - 8),
        y: Math.max(rect.top, TOOLBAR_MIN_TOP),
        text: clipped.text,
        messageAnchorId: clipped.messageAnchorId,
      })
    }

    // 手势结束后再读一次：拖选 / 双击（中文里双击常把整段当成一个词）时浏览器可能顺手
    // 把消息区滚一点，那条 scroll 会把刚算好的浮条收掉；等它落定再量一次 rect 才准。
    const scheduleRead = () => {
      if (readTimer !== undefined) window.clearTimeout(readTimer)
      readTimer = window.setTimeout(read, 100)
    }
    const hide = () => setAnchor(null)
    document.addEventListener('selectionchange', read)
    document.addEventListener('pointerup', scheduleRead)
    document.addEventListener('dblclick', scheduleRead)
    document.addEventListener('keyup', scheduleRead)
    window.addEventListener('resize', hide)
    const host = hostRef.current
    host?.addEventListener('scroll', hide, true)
    return () => {
      document.removeEventListener('selectionchange', read)
      document.removeEventListener('pointerup', scheduleRead)
      document.removeEventListener('dblclick', scheduleRead)
      document.removeEventListener('keyup', scheduleRead)
      window.removeEventListener('resize', hide)
      host?.removeEventListener('scroll', hide, true)
      if (readTimer !== undefined) window.clearTimeout(readTimer)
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
  // 剪藏要多带上「这段在哪一条消息里」，右栏那条素材才能定位回原文。
  const runClip = () => {
    const text = anchor.text
    const messageAnchorId = anchor.messageAnchorId
    window.getSelection()?.removeAllRanges()
    setAnchor(null)
    onClip(text, messageAnchorId)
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
          onClick={runClip}
        >
          <BookmarkPlus size={14} className="size-[14px]" aria-hidden="true" />
          {t('admin.ai_selection_clip')}
        </Button>
      </ScaleIn>
    </div>
  )
}