import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Check, CheckCircle2, ChevronLeft, ChevronRight, MessageCircleQuestion, X, XCircle } from 'lucide-react'
import { motion } from 'motion/react'
import { ListOpsAccounts, ListOpsPlatforms } from '@/../bindings/mo-gallery-desktop/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { PlatformMark } from '@/components/ui/PlatformMark'
import { usePanIn } from '@/lib/ui/motion-presets'
import {
  cancelUserQuestion,
  dismissUserQuestionCard,
  replyUserQuestion,
  usePendingUserQuestionsForConversation,
  usePendingUserQuestionsForMessage,
  type PendingUserQuestionSet,
  type UserQuestionItem,
} from '@/lib/ai-assistant/chat/user-question'
import './UserQuestionInline.css'

type AnswerDraft = { selected: string[]; text: string }

const EMPTY_ANSWER: AnswerDraft = { selected: [], text: '' }

function isAnswered(answer: AnswerDraft): boolean {
  return answer.selected.length > 0 || answer.text.trim().length > 0
}

function answerText(selected: string[], text: string): string {
  return [selected.join('、'), text.trim()].filter(Boolean).join('；')
}

/**
 * 选项可能是一句人话（「用平台昵称」），也可能是平台 / 账号（「小红书」「小红书「云里有只猫」」）。
 * 能对上社媒平台页的数据时，选项按社媒平台页的卡片样式渲染（平台色标 / 头像 + 名称），
 * 对不上的退回普通文本卡片 —— 不再用一排单选框。
 */
type PlatformVisual = { slug: string; name: string }
type AccountVisual = {
  platform: string
  displayName: string
  customName?: string
  handle?: string
  avatarUrl?: string
  remoteName?: string
}
type OptionDirectory = { platforms: PlatformVisual[]; accounts: AccountVisual[] }

type OptionVisual =
  | { kind: 'account'; platform: string; platformName?: string; label: string; sublabel?: string; avatarUrl?: string }
  | { kind: 'platform'; platform: string; label: string; sublabel?: string }
  | { kind: 'plain'; label: string }

function normalizeOptionText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, '')
}

function accountLabel(account: AccountVisual): string {
  return account.customName?.trim() || account.displayName?.trim() || account.handle?.trim() || account.platform || ''
}

function resolveOptionVisual(option: string, directory: OptionDirectory | null): OptionVisual {
  const norm = normalizeOptionText(option)
  if (directory && norm) {
    // 先从选项文字里认平台（取最长匹配，免得「微信视频号」被「微信」截胡），
    // 后面用来给同名账号消歧 —— 同一个人在多个平台都有号时，「小红书「云里有只猫」」与
    // 「抖音「云里有只猫」」要分别落到对应平台的那条账号上。
    let optionPlatform: PlatformVisual | null = null
    let optionPlatformScore = 0
    for (const platform of directory.platforms) {
      for (const candidate of [platform.name, platform.slug]) {
        const key = normalizeOptionText(candidate ?? '')
        if (key && norm.includes(key) && key.length > optionPlatformScore) {
          optionPlatform = platform
          optionPlatformScore = key.length
        }
      }
    }

    let bestAccount: AccountVisual | null = null
    let bestScore = 0
    for (const account of directory.accounts) {
      for (const candidate of [account.customName, account.displayName, account.remoteName, account.handle]) {
        const name = (candidate ?? '').trim()
        if (name.length < 2) continue
        const key = normalizeOptionText(name)
        if (!key || !norm.includes(key)) continue
        const platformMatches = Boolean(optionPlatform && account.platform === optionPlatform.slug)
        const score = key.length + (platformMatches ? 10000 : 0)
        if (score > bestScore) {
          bestAccount = account
          bestScore = score
        }
      }
    }
    if (bestAccount) {
      const platformName = directory.platforms.find(entry => entry.slug === bestAccount.platform)?.name
      return {
        kind: 'account',
        platform: bestAccount.platform || 'other',
        ...(platformName ? { platformName } : {}),
        label: accountLabel(bestAccount) || option,
        ...(platformName || bestAccount.platform ? { sublabel: platformName || bestAccount.platform } : {}),
        ...(bestAccount.avatarUrl ? { avatarUrl: bestAccount.avatarUrl } : {}),
      }
    }
    if (optionPlatform) {
      return { kind: 'platform', platform: optionPlatform.slug || 'other', label: optionPlatform.name || option }
    }
  }
  return { kind: 'plain', label: option }
}

/**
 * 模型提问卡（ask_user_question）：作为消息流的一部分内联显示在 AI 回复里，
 * 与登录卡片（PlatformLoginInline）/ 成文落稿卡（ArticleDraftInline）同一个挂载套路：
 *
 *   - 内建模型循环：卡片挂在发起它的那条助手消息下面（messageId）；
 *   - 外部 CLI 桥没有消息锚点，由宿主挂在消息流末尾（conversationId）。
 *
 * 一张卡可以带好几个问题，但一张卡同时只显示一题 —— 多个问题竖着堆下来，卡片会变得很长。
 * 用翻页：左右箭头、页码点、⌥ 上下方向键都能换题，答完的题目在页码点上留一个实心点。
 *
 * 点选项只改选中状态，必须点「回复」才把整张卡的答案一起交给模型；单选题目选完会
 * 自动跳到下一道没答的题。自己写答案的那一格例外——回车表示「这题写完了」，直接翻下一题。
 *
 * 收尾（已回复 / 已跳过 / 超时）后卡片不消失，收成一行结果记录留在对话里，用户点关闭才移除。
 */
export function UserQuestionInline({ conversationId, messageId }: {
  /** 宿主级挂载点：显示没有归属消息的卡（外部 CLI 桥发起）。 */
  conversationId?: string | null
  /** 消息级挂载点：只显示这条助手消息自己的提问卡。 */
  messageId?: string
}) {
  const byMessage = usePendingUserQuestionsForMessage(messageId)
  const byConversation = usePendingUserQuestionsForConversation(messageId ? null : conversationId ?? null)
  const questions = messageId ? byMessage : byConversation
  if (questions.length === 0) return null
  return (
    <div className="ai-user-question space-y-2">
      {questions.map((questionSet) => <UserQuestionCard key={questionSet.id} questionSet={questionSet} />)}
    </div>
  )
}

function UserQuestionCard({ questionSet }: { questionSet: PendingUserQuestionSet }) {
  const [answers, setAnswers] = useState<Record<string, AnswerDraft>>({})
  const [index, setIndex] = useState(0)
  const [direction, setDirection] = useState<'next' | 'prev'>('next')
  // 翻页方向决定新面板从哪一侧滑入；170ms 与 advanceTimer 同节奏。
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

  // 平台 / 账号目录：选项能对上就按社媒平台页的卡片样式渲染（色标 / 头像 + 名称）。
  const [optionDirectory, setOptionDirectory] = useState<OptionDirectory | null>(null)
  useEffect(() => {
    let alive = true
    void Promise.all([
      ListOpsPlatforms().catch(() => []),
      ListOpsAccounts().catch(() => []),
    ]).then(([platforms, accounts]) => {
      if (!alive) return
      setOptionDirectory({
        platforms: (platforms ?? []).map(entry => ({ slug: entry.slug ?? '', name: entry.name ?? '' })),
        accounts: (accounts ?? []).map(entry => ({
          platform: entry.platform ?? '',
          displayName: entry.displayName ?? '',
          ...(entry.customName ? { customName: entry.customName } : {}),
          ...(entry.handle ? { handle: entry.handle } : {}),
          ...(entry.avatarUrl ? { avatarUrl: entry.avatarUrl } : {}),
          ...(entry.remoteName ? { remoteName: entry.remoteName } : {}),
        })),
      })
    })
    return () => { alive = false }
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

  // 收尾态：收成一行结果留在对话里，用户点关闭才移除。
  if (questionSet.phase !== 'active') {
    const answered = questionSet.phase === 'answered'
    const answeredText = (questionSet.answers ?? [])
      .map(answer => answerText(answer.selected, answer.text))
      .filter(Boolean)
      .join(' / ')
    const summary = answered
      ? `已回复${answeredText ? `：${answeredText}` : ''}`
      : questionSet.phase === 'timeout' ? '提问超时，已收起' : '已跳过提问'
    return (
      <div className="ai-user-question__card ai-user-question__card--ended">
        <div className="flex items-center gap-2 px-3 py-2.5">
          {answered
            ? <CheckCircle2 size={15} className="shrink-0" style={{ color: 'var(--primary)' }} />
            : <XCircle size={15} className="shrink-0" style={{ color: 'var(--muted-foreground)' }} />}
          <MessageCircleQuestion size={15} className="shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1 truncate text-xs font-medium" title={summary}>{summary}</div>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => dismissUserQuestionCard(questionSet.id)}
            className="size-5 shrink-0 rounded-sm text-muted-foreground hover:text-foreground"
            title="关闭"
            aria-label="关闭"
          >
            <X />
          </Button>
        </div>
      </div>
    )
  }

  const heading = total === 1 ? item.question : `需要你确认 ${total} 项`
  const hasOptions = item.options.length > 0
  const answer = answerOf(item.id)

  return (
    <div
      className="ai-user-question__card"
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
            <div className={`uq-options ${total > 1 || item.multiSelect ? 'mt-2' : ''}`}>
              {item.options.map((option) => {
                const active = answer.selected.includes(option)
                const visual = resolveOptionVisual(option, optionDirectory)
                const iconPlatform = visual.kind === 'plain' ? null : visual.platform
                return (
                  <button
                    key={option}
                    type="button"
                    onClick={() => toggleOption(item, option)}
                    aria-pressed={active}
                    title={option}
                    className={`uq-option relative flex min-w-0 flex-col items-center justify-center gap-2 rounded-lg border px-3 py-4 text-center transition-colors ${
                      active
                        ? 'border-primary bg-primary/10 text-foreground'
                        : 'border-border/60 bg-card text-muted-foreground hover:border-border hover:bg-accent/40 hover:text-foreground'
                    }`}
                  >
                    {/* 图标 / 头像与社媒平台页的账号瓦片同一套：圆形头像，没有头像时退回平台品牌标。 */}
                    {iconPlatform && (
                      <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted">
                        {visual.kind === 'account' && visual.avatarUrl
                          ? <img src={visual.avatarUrl} alt="" referrerPolicy="no-referrer" className="size-full object-cover" />
                          : <PlatformMark platform={iconPlatform} size={20} />}
                      </span>
                    )}
                    <span className="flex min-w-0 max-w-full flex-col items-center">
                      <span className={`text-ui-sm font-medium ${visual.kind === 'plain' ? 'line-clamp-2 break-words' : 'w-full truncate'}`}>{visual.label}</span>
                      {visual.kind !== 'plain' && visual.sublabel ? (
                        <span className="w-full truncate text-label font-normal text-muted-foreground">{visual.sublabel}</span>
                      ) : null}
                    </span>
                    {active && (
                      <span
                        className="absolute top-1.5 right-1.5 flex size-4 items-center justify-center rounded-full"
                        style={{ backgroundColor: 'var(--primary)' }}
                        aria-hidden
                      >
                        <Check size={10} strokeWidth={3} style={{ color: 'var(--background)' }} />
                      </span>
                    )}
                  </button>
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