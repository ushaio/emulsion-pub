import { useEffect, useRef } from 'react'
import { useLanguage } from '@/contexts/LanguageContext'
import { ScrollArea } from '@/components/ui/scroll-area'

/**
 * 回复后的快捷胶囊：贴在输入框正上方的一排可点短句，与输入框同宽（max-w-[48rem]）居中、
 * 紧贴卡片上沿。固定单行显示，条目超出宽度时不换行，改为横向滚动查看（走公共 ScrollArea）；
 * 每枚胶囊文字本身也不折行。
 *
 * 这里**不显示滚动条**（横向滚动条由 CSS 隐藏）：鼠标滚轮在超出时直接映射为横向滚动，
 * 滚到头再交还页面滚动，这样没有滚动条也能用普通鼠标看到后面的胶囊。
 *
 * 宿主在会话最后一条已完成的助手消息带 followUps 时把它交给输入区渲染；点一下由宿主把
 * 这句话作为下一条用户消息直接发出（输入框里的草稿与附件不动）。
 */
export function FollowUpChips({ followUps, onPick }: {
  followUps: readonly string[]
  onPick: (text: string) => void
}) {
  const { locale } = useLanguage()
  const viewportRef = useRef<HTMLDivElement>(null)

  // 滚轮 → 横向滚动。React 的 onWheel 挂在根容器上是 passive 的，preventDefault 不生效，
  // 所以直接在视口元素上挂原生非 passive 监听；滚到头（或没有溢出）时不拦截，交还页面滚动。
  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const handleWheel = (event: WheelEvent) => {
      if (event.shiftKey || event.ctrlKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return
      const maxScrollLeft = viewport.scrollWidth - viewport.clientWidth
      if (maxScrollLeft <= 0) return
      const canScroll = event.deltaY > 0
        ? viewport.scrollLeft < maxScrollLeft - 1
        : viewport.scrollLeft > 1
      if (!canScroll) return
      event.preventDefault()
      viewport.scrollLeft += event.deltaY
    }
    viewport.addEventListener('wheel', handleWheel, { passive: false })
    return () => viewport.removeEventListener('wheel', handleWheel)
  }, [])

  if (followUps.length === 0) return null
  return (
    <ScrollArea
      className="ai-followup-rail mx-auto w-full max-w-[48rem]"
      viewportRef={viewportRef}
      viewportClassName="ai-followup-rail__scroll"
      contentClassName="ai-followup-rail__content"
      orientation="horizontal"
      role="group"
      aria-label={locale === 'zh' ? '快捷回复' : 'Quick replies'}
      data-ai-no-select=""
    >
      {followUps.map((text, index) => (
        <button
          key={text}
          type="button"
          className="ai-followup-chip"
          style={{ animationDelay: `${Math.min(index, 5) * 45}ms` }}
          title={text}
          onClick={() => onPick(text)}
        >
          {text}
        </button>
      ))}
    </ScrollArea>
  )
}