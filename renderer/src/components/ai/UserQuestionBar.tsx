import { ScrollArea } from '@/components/ui/scroll-area'
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Check, ChevronLeft, ChevronRight, MessageCircleQuestion, X } from 'lucide-react'
import { motion } from 'motion/react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { usePanIn } from '@/lib/ui/motion-presets'
import {
  cancelUserQuestion,
  replyUserQuestion,
  usePendingUserQuestions,
  type PendingUserQuestionSet,
  type UserQuestionItem,
} from '@/lib/ai-assistant/chat/user-question'
import './UserQuestionBar.css'

type AnswerDraft = { selected: string[]; text: string }

const EMPTY_ANSWER: AnswerDraft = { selected: [], text: '' }

function isAnswered(answer: AnswerDraft): boolean {
  return answer.selected.length > 0 || answer.text.trim().length > 0
}

/**
 * 模型提问卡：贴在输入框上方（和 AgentToolApprovalBar 同一个位置、同一套配色）。
 *
 * 一次可以带好几个问题，但一张卡同时只显示一题 —— 多个问题竖着堆下来，卡片会顶到
 * 输入框上沿之外，越往下填越像在填表。改成翻页：左右箭头、页码点、⌥ 上下方向键都能
 * 换题，答完的题目在页码点上留一个实心点，回头能看到哪几题已经填过。
 *
 * 点选项只改选中状态，必须点「回复」才把整张卡的答案一起交给模型；单选题目选完会
 * 自动跳到下一道没答的题（选项一次定死，留着不动只是让用户多点一次箭头）。自己写答案
 * 的那一格例外——回车表示「这题写完了」，直接翻下一题，最后一题答完才提交。
 */
export function UserQuestionBar({ conversationId }: { conversationId: string | null }) {
  const questions = usePendingUserQuestions(conversationId)
  if (questions.length === 0) return null
  return (
    <ScrollArea className="user-question-overlay">
      <div className="mx-auto max-w-[44rem] space-y-2 px-3 py-3">
        {questions.map((questionSet) => <UserQuestionCard key={questionSet.id} questionSet={questionSet} />)}
      </div>
    </ScrollArea>
  )
}

function UserQuestionCard({ questionSet }: { questionSet: PendingUserQuestionSet }) {
  const [answers, setAnswers] = useState<Record<string, AnswerDraft>>({})
  const [index, setIndex] = useState(0)
  const [direction, setDirection] = useState<'next' | 'prev'>('next')
  // 翻页方向决定新面板从哪一侧滑入；170ms 与原 advanceTimer 同节奏。
  const pan = usePanIn(direction, 0.17)
  const advanceTimer = useRef<number | null>(null)

  const total = questionSet.questions.length
  const current = Math.min(index, total - 1)
  const item = questionSet.questions[current]

  const answerOf = useCallback(
    (id: string): AnswerDraft => answers[id] ?? EMPTY_ANSWER,
    [answers],
  )
  const missing = useMemo(
    () => questionSet.questions.filter(entry => !isAnswered(answerOf(entry.id))).length,
    [questionSet.questions, answerOf],
  )

  useEffect(() => () => {
    if (advanceTimer.current !== null) window.clearTimeout(advanceTimer.current)
  }, [])

  const goTo = useCallback((next: number) => {
    if (total < 2) return
    const clamped = Math.max(0, Math.min(total - 1, next))
    // direction 在 setIndex 外面定：写在状态更新函数里的话，StrictMode 重放时会重复触发副作用。
    if (clamped === current) return
    setDirection(clamped > current ? 'next' : 'prev')
    setIndex(clamped)
  }, [current, total])

  /** 下一道还没答的题；都答完了返回 -1。用来在单选选完后自动翻页。 */
  const firstUnanswered = useCallback((from: number): number => {
    for (let step = 1; step <= total; step += 1) {
      const at = (from + step) % total
      if (!isAnswered(answerOf(questionSet.questions[at].id))) return at
    }
    return -1
  }, [answerOf, questionSet.questions, total])

  const toggleOption = (target: UserQuestionItem, option: string) => {
    const previous = answerOf(target.id)
    const selected = target.multiSelect
      ? previous.selected.includes(option)
        ? previous.selected.filter(value => value !== option)
        : [...previous.selected, option]
      : previous.selected.includes(option) ? [] : [option]
    // 单选里「选了某项」和「自己写一句」是同一件事的两种答案，只能留一个：手上有选项了
    // 就把输入框清掉，否则答案会同时带上两者，模型不知道该听哪个。多选本来就允许并存。
    const text = target.multiSelect || selected.length === 0 ? previous.text : ''
    setAnswers(state => ({ ...state, [target.id]: { ...previous, selected, text } }))

    // 单选：选完就翻到下一道没答的题。延迟一点点，让选中的高亮先闪一下再走。
    if (target.multiSelect || selected.length === 0) return
    const next = firstUnanswered(current)
    if (next === -1 || next === current) return
    if (advanceTimer.current !== null) window.clearTimeout(advanceTimer.current)
    advanceTimer.current = window.setTimeout(() => goTo(next), 170)
  }

  const setText = (target: UserQuestionItem, text: string) => {
    // 反过来同理：单选只要开始自己写，原来点的那个选项就得让位。
    setAnswers(state => {
      const previous = state[target.id] ?? EMPTY_ANSWER
      const selected = target.multiSelect || !text.trim() ? previous.selected : []
      return { ...state, [target.id]: { ...previous, text, selected } }
    })
  }

  const submit = () => {
    if (missing > 0) return
    replyUserQuestion(questionSet.id, questionSet.questions.map((entry) => {
      const answer = answerOf(entry.id)
      return { id: entry.id, question: entry.question, selected: answer.selected, text: answer.text.trim() }
    }))
  }

  /** 在自由输入框里回车：这一题就此收下，接着翻到下一道没答的题；没有下一题了才提交。 */
  const commitText = () => {
    if (total > 1) {
      const next = firstUnanswered(current)
      if (next !== -1 && next !== current) {
        goTo(next)
        return
      }
    }
    submit()
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (total < 2) return
    const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement
    // 在输入框里左右键是移光标，不能抢；上下键单行输入框本来也没用，留给换题。
    if (typing && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) return
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault()
      goTo(current - 1)
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault()
      goTo(current + 1)
    }
  }

  const heading = total === 1 ? item.question : `需要你确认 ${total} 项`
  const hasOptions = item.options.length > 0
  const answer = answerOf(item.id)

  return (
    <div
      className="uq-card rounded-md border"
      style={{ borderColor: 'var(--border)', backgroundColor: 'var(--background)' }}
      onKeyDown={handleKeyDown}
    >
      <div className="flex items-start gap-2 px-3 pt-3">
        <MessageCircleQuestion size={15} className="mt-0.5 shrink-0" style={{ color: 'var(--primary)' }} />
        <div className="min-w-0 flex-1 whitespace-pre-line text-xs font-medium">{heading}</div>

        {total > 1 && (
          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={() => goTo(current - 1)}
              disabled={current === 0}
              className="uq-arrow size-5 rounded-sm disabled:opacity-25"
              title="上一题（↑）"
              aria-label="上一题"
            >
              <ChevronLeft />
            </Button>
            <div className="flex items-center gap-[3px] px-1">
              {questionSet.questions.map((entry, at) => (
                <Button
                  key={entry.id}
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  onClick={() => goTo(at)}
                  className="uq-dot h-1.5 min-w-0 rounded-full p-0"
                  style={{
                    width: at === current ? 12 : 6,
                    backgroundColor: at === current
                      ? 'var(--foreground)'
                      : isAnswered(answerOf(entry.id))
                        ? 'color-mix(in srgb, var(--foreground) 42%, transparent)'
                        : 'var(--border)',
                  }}
                  title={`第 ${at + 1} 题${isAnswered(answerOf(entry.id)) ? '（已答）' : ''}`}
                  aria-label={`第 ${at + 1} 题`}
                />
              ))}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={() => goTo(current + 1)}
              disabled={current === total - 1}
              className="uq-arrow size-5 rounded-sm disabled:opacity-25"
              title="下一题（↓）"
              aria-label="下一题"
            >
              <ChevronRight />
            </Button>
          </div>
        )}

        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={() => cancelUserQuestion(questionSet.id)}
          className="size-5 shrink-0 rounded-sm text-muted-foreground hover:text-foreground"
          title="不回答"
          aria-label="不回答"
        >
          <X />
        </Button>
      </div>

      <div className="px-3 pb-3">
        {/* 翻页动效走 Motion，时长与下面 toggleOption 里 170ms 的 advanceTimer 对齐：
            等选中的高亮先闪完，新面板再从翻页方向滑入并淡入。 */}
        <motion.div
          key={item.id}
          {...pan}
          className="uq-panel min-h-[7rem] px-3 pt-3"
        >
          {total > 1 && (
            <div className="flex items-start gap-1.5 text-[11px] leading-relaxed">
              <span className="mt-px shrink-0 tabular-nums text-muted-foreground">{current + 1}.</span>
              <span className="min-w-0 flex-1">{item.question}</span>
              {item.multiSelect && (
                <span className="shrink-0 rounded px-1 text-[10px] leading-[1.6] text-muted-foreground" style={{ backgroundColor: 'var(--muted)' }}>
                  可多选
                </span>
              )}
            </div>
          )}

          {total === 1 && item.multiSelect && (
            <div className="flex justify-end">
              <span className="shrink-0 rounded px-1 text-[10px] leading-[1.6] text-muted-foreground" style={{ backgroundColor: 'var(--muted)' }}>
                可多选
              </span>
            </div>
          )}

          {hasOptions && (
            <div className={`flex flex-col gap-1.5 ${total > 1 || item.multiSelect ? 'mt-2' : ''}`}>
              {item.options.map((option) => {
                const active = answer.selected.includes(option)
                return (
                  <Button
                    key={option}
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => toggleOption(item, option)}
                    aria-pressed={active}
                    className={active
                      ? 'uq-option h-auto w-full justify-start gap-2 rounded-md border-primary bg-primary/10 px-2.5 py-[7px] text-left text-[11px] leading-snug font-normal text-foreground'
                      : 'uq-option h-auto w-full justify-start gap-2 rounded-md px-2.5 py-[7px] text-left text-[11px] leading-snug font-normal text-muted-foreground'}
                  >
                    <span
                      className={`uq-mark flex h-3 w-3 shrink-0 items-center justify-center ${item.multiSelect ? 'rounded-[3px]' : 'rounded-full'}`}
                      style={{
                        border: `1px solid ${active ? 'var(--primary)' : 'color-mix(in srgb, var(--border) 90%, var(--foreground))'}`,
                        backgroundColor: active ? 'var(--primary)' : 'transparent',
                      }}
                    >
                      {active && <Check size={9} strokeWidth={3} style={{ color: 'var(--background)' }} />}
                    </span>
                    <span className="min-w-0 flex-1">{option}</span>
                  </Button>
                )
              })}
            </div>
          )}

          {item.allowFreeText && (
            <Input
              value={answer.text}
              onChange={(event) => setText(item, event.target.value)}
              onKeyDown={(event) => {
                // 回车是「这一题写完了」，不是「整张卡交卷」：多题的卡里回车接着翻下一道，
                // 把最后一题答完才落到提交。输入法组字中的回车留给输入法自己。
                if (event.key !== 'Enter' || event.shiftKey) return
                if (event.nativeEvent.isComposing) return
                event.preventDefault()
                commitText()
              }}
              placeholder={hasOptions ? '也可以自己写一句' : '输入回答'}
              className="mt-2 h-auto w-full bg-transparent px-2.5 py-1.5 text-[11px]"
            />
          )}
        </motion.div>
      </div>

      <div className="flex items-center justify-end gap-2 border-t px-3 py-2" style={{ borderColor: 'color-mix(in srgb, var(--border) 70%, transparent)' }}>
        <span className="mr-auto text-[11px] text-muted-foreground">
          {missing > 0 ? `还有 ${missing} 项没答` : '确认无误后点回复'}
        </span>
        <Button
          type="button"
          size="sm"
          onClick={submit}
          disabled={missing > 0}
          className="gap-1"
          title={missing > 0 ? '每题都要有答案才能回复' : '把这张卡一起提交'}
        >
          <Check className="size-3" />
          回复
        </Button>
      </div>
    </div>
  )
}
