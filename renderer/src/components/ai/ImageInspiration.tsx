import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { ArrowUpRight, ChevronLeft, ChevronRight, Sparkles } from 'lucide-react'
import type { OfficialAiSkill } from '@/lib/official/ai'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { observeLayoutSize } from '@/lib/ui/observe-layout-size'

/** 卡面上的玩法标签，与设计台 `generationModeTag` 同一套口径：
    未知（含 PROMPT）都算文生图，BOTH 是两种都能走。 */
function modeLabel(mode: OfficialAiSkill['generationMode'], isChinese: boolean) {
  if (mode === 'IMAGE_TO_IMAGE') return isChinese ? '图生图' : 'Img → img'
  if (mode === 'BOTH') return isChinese ? '文生图 · 图生图' : 'Text / img'
  return isChinese ? '文生图' : 'Text → img'
}

/** 无封面时的兜底色相池：低饱和的印刷色。有封面的 skill 不走这条，直接拿封面自己
    放大模糊当卡面底色（见 `.ai-inspiration-card__glow`）。 */
const TONE_HUES = [22, 38, 88, 150, 192, 214, 268, 330]

/** 同一个 skill 每次刷新都落在同一个色相上，靠 id 而不是下标（列表顺序会随目录变）。 */
function toneHue(seed: string) {
  let hash = 0
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) % 1_000_000_007
  return TONE_HUES[hash % TONE_HUES.length]
}

/** 生图模式下的空状态灵感条：一排带底色的卡片，数据就是设计台
    「AI 创作灵感」那份官方目录（`fetchOfficialAiCatalog`）。 */
export function ImageInspiration({ skills, isChinese, onPick }: {
  skills: OfficialAiSkill[]
  isChinese: boolean
  onPick: (skill: OfficialAiSkill) => void
}) {
  const railRef = useRef<HTMLDivElement>(null)
  const [edges, setEdges] = useState({ start: false, end: false })

  const syncEdges = useCallback(() => {
    const rail = railRef.current
    if (!rail) return
    const max = rail.scrollWidth - rail.clientWidth
    const start = rail.scrollLeft > 2
    const end = max > 2 && rail.scrollLeft < max - 2
    setEdges(current => current.start === start && current.end === end ? current : { start, end })
  }, [])

  useEffect(() => {
    const rail = railRef.current
    if (!rail) return
    syncEdges()
    return observeLayoutSize(rail, syncEdges)
  }, [syncEdges, skills.length])

  // 竖滚轮直接横移：这条轨道没有纵向可滚的内容，拦下来比让用户按 Shift 更顺手。
  // 滚到头就把事件放回外层，别把人锁在轨道里。
  useEffect(() => {
    const rail = railRef.current
    if (!rail) return
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) return
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
      const delta = event.deltaMode === 1
        ? event.deltaY * 16
        : event.deltaMode === 2 ? event.deltaY * rail.clientWidth : event.deltaY
      const max = rail.scrollWidth - rail.clientWidth
      if (max <= 1 || delta === 0) return
      if ((delta < 0 && rail.scrollLeft <= 0) || (delta > 0 && rail.scrollLeft >= max - 1)) return
      event.preventDefault()
      rail.scrollLeft += delta
    }
    rail.addEventListener('wheel', onWheel, { passive: false })
    return () => rail.removeEventListener('wheel', onWheel)
  }, [skills.length])

  const nudge = (direction: 1 | -1) => {
    const rail = railRef.current
    if (!rail) return
    const cards = rail.querySelectorAll<HTMLElement>('.ai-inspiration__slot')
    if (cards.length < 2) return
    const step = cards[1].offsetLeft - cards[0].offsetLeft
    const perScreen = Math.max(1, Math.floor(rail.clientWidth / step))
    rail.scrollBy({
      left: direction * perScreen * step,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    })
  }

  return (
    <section className="ai-inspiration" aria-labelledby="ai-inspiration-title">
      <header className="ai-inspiration__header">
        <span className="ai-inspiration__badge" aria-hidden="true"><Sparkles size={11} strokeWidth={2.4} /></span>
        <h3 id="ai-inspiration-title" className="ai-inspiration__title">
          {isChinese ? '试试 MO 为你推荐的灵感吧' : 'Try an inspiration picked for you'}
        </h3>
        {/* 翻页钮放在标题行里：压在卡面上会挡封面，浮在裁切边缘又像卡上多了个零件 */}
        {(edges.start || edges.end) && (
          <div className="ai-inspiration__controls">
            <Button type="button" variant="ghost" size="icon-xs" className="ai-inspiration__control" disabled={!edges.start}
              aria-label={isChinese ? '往前翻' : 'Scroll back'} onClick={() => nudge(-1)}>
              <ChevronLeft className="size-3.5" />
            </Button>
            <Button type="button" variant="ghost" size="icon-xs" className="ai-inspiration__control" disabled={!edges.end}
              aria-label={isChinese ? '往后翻' : 'Scroll forward'} onClick={() => nudge(1)}>
              <ChevronRight className="size-3.5" />
            </Button>
          </div>
        )}
      </header>

      <ScrollArea
        className="ai-inspiration__viewport"
        viewportRef={railRef}
        viewportClassName="ai-inspiration__scroll"
        contentClassName="ai-inspiration__rail"
        orientation="horizontal"
        role="group"
        aria-label={isChinese ? '灵感预设' : 'Preset inspirations'}
        onScroll={syncEdges}
      >
        {skills.map((skill, index) => (
          <div
            key={skill.id}
            className="ai-inspiration__slot"
            style={{ animationDelay: `${Math.min(index, 5) * 55}ms` }}
          >
            <Button
              type="button"
              variant="unstyled"
              size="none"
              className="ai-inspiration-card h-auto justify-start whitespace-normal"
              title={skill.description || skill.name}
              style={{ '--tone-hue': toneHue(skill.id) } as CSSProperties}
              onClick={() => onPick(skill)}
            >
              {/* 卡面底色就是这张封面自己：放大 + 模糊当封底，没有封面才落到兜底色相 */}
              <span
                className="ai-inspiration-card__glow"
                aria-hidden="true"
                style={skill.coverImage
                  ? { backgroundImage: `url(${JSON.stringify(skill.coverImage)})` }
                  : undefined}
              />
              <span className="ai-inspiration-card__mode">{modeLabel(skill.generationMode, isChinese)}</span>
              <span className="ai-inspiration-card__cover">
                {skill.coverImage
                  ? <img src={skill.coverImage} alt="" loading="lazy" draggable={false} />
                  : <span className="ai-inspiration-card__empty" aria-hidden="true"><Sparkles className="size-[22px]" strokeWidth={1.2} /></span>}
              </span>
              <span className="ai-inspiration-card__title">{skill.name}</span>
              <span className="ai-inspiration-card__cta" aria-hidden="true">
                {isChinese ? '去试用' : 'Try it'}
                <ArrowUpRight className="size-3" strokeWidth={2} />
              </span>
            </Button>
          </div>
        ))}
      </ScrollArea>
    </section>
  )
}
