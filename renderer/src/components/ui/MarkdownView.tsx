import type { CSSProperties } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

import { cn } from '@/lib/utils'

/**
 * 统一的 Markdown 渲染组件：`react-markdown` + `remark-gfm`，容器固定挂 `ai-markdown`
 * （元素级排版规则统一在 `src/index.css` 的 `.ai-markdown` 里维护，见 AI 助手
 * `components/ai/message/MessageBubble.tsx` 之外的各处用法）。
 *
 * 场景级外观（字号 / 行高 / 颜色 / 滚动 / 是否保留段落换行）留给调用方通过
 * `className` / `style` 覆盖，本组件不替调用方做这些决定。
 */
export function MarkdownView({ children, className, style }: {
  children: string
  className?: string
  style?: CSSProperties
}) {
  return (
    <div className={cn('ai-markdown break-words', className)} style={style}>
      <Markdown remarkPlugins={[remarkGfm]}>{children}</Markdown>
    </div>
  )
}
