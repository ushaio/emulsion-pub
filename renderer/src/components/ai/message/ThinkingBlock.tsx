import { ScrollArea } from '@/components/ui/scroll-area'
import { useEffect, useId, useRef, useState } from 'react'
import { ChevronRight, Sparkles } from 'lucide-react'
import { formatTokenCount } from '@/lib/ai-assistant/chat/utils'
import './ThinkingBlock.css'

/** 思考用时：按秒取整，不足 1 秒也写 1 秒（DeepSeek 的「用时 N 秒」就是这个粒度）。 */
function thinkingSeconds(ms: number): number {
  return Math.max(1, Math.round(ms / 1000))
}

/**
 * 思考过程（DeepSeek 那种形态）：单独一块，压在回答正文上面，不复用「执行过程」那张
 * 折线列表 —— 思考是模型的话，工具是应用的动作，混在一列里两者都读不出来。
 *
 * 展开策略：流式时默认展开并自动贴底；结束后默认收起成一枚灰色小条「已深度思考（用时 N 秒）」，
 * 想回看再点开。用户手动展开/收起之后以用户的为准（`expanded` 一旦被设过就不再回退）。
 * 自动贴底只在「用户还在底部」时生效：他往上翻着读的时候，不能把正在读的地方拽走。
 */
export function ThinkingBlock({ text, streaming, tokens, durationMs, startedAt, language }: {
  text: string
  streaming: boolean
  /** 本轮 reasoning tokens（usage.reasoningTokens）：有就挂在标题右侧，省得去元信息里找。 */
  tokens?: number
  /** 这段思考的总时长（trace 块上的 endedAt - startedAt）；历史消息回放时也有。 */
  durationMs?: number
  /** 正在思考时的起点（performance.now），用来自行走表。 */
  startedAt?: number
  language: 'zh' | 'en'
}) {
  const [expanded, setExpanded] = useState<boolean | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const stickRef = useRef(true)
  const id = useId()
  const zh = language === 'zh'
  const open = expanded ?? streaming
  // 流式期间自己走表：结束后才由 durationMs 接管，两次读数之间不跳字。
  const [tick, setTick] = useState(() => performance.now())

  useEffect(() => {
    if (!streaming || startedAt === undefined) return
    setTick(performance.now())
    const timer = window.setInterval(() => setTick(performance.now()), 500)
    return () => window.clearInterval(timer)
  }, [streaming, startedAt])

  useEffect(() => {
    if (!streaming || !open) return
    const el = bodyRef.current
    if (!el || !stickRef.current) return
    el.scrollTop = el.scrollHeight
  }, [text, streaming, open])

  if (!text.trim()) return null

  const elapsedMs = streaming
    ? startedAt === undefined ? durationMs : (durationMs ?? 0) + Math.max(0, tick - startedAt)
    : durationMs
  const seconds = elapsedMs === undefined ? undefined : thinkingSeconds(elapsedMs)
  const label = streaming
    ? (zh ? '正在深度思考…' : 'Thinking…')
    : seconds !== undefined
      ? (zh ? `已深度思考（用时 ${seconds} 秒）` : `Thought for ${seconds}s`)
      : (zh ? '已深度思考' : 'Thought process')

  return (
    <section className="thinking-block" data-streaming={streaming} aria-label={zh ? '思考过程' : 'Thought process'}>
      <button
        type="button"
        className="thinking-block__summary"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          stickRef.current = true
          setExpanded(!open)
        }}
      >
        <Sparkles className="thinking-block__icon size-3.5" aria-hidden="true" />
        <span className="thinking-block__label">{label}</span>
        <span className="thinking-block__meta">
          {tokens ? <span className="thinking-block__tokens">{formatTokenCount(tokens)} tokens</span> : null}
          <ChevronRight className={open ? 'thinking-block__chevron is-open size-3.5' : 'thinking-block__chevron size-3.5'} aria-hidden="true" />
        </span>
      </button>
      {open && (
        <ScrollArea
          id={id}
          viewportRef={bodyRef}
          className="thinking-block__body"
          onScroll={event => {
            const el = event.currentTarget
            stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32
          }}
        >
          {text}
          {streaming && <span className="thinking-block__caret" aria-hidden="true" />}
        </ScrollArea>
      )}
    </section>
  )
}
