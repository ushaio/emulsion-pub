/**
 * 一条 AI 回复的正文渲染：普通对话走 Markdown，整篇正文走只读渲染器。
 *
 * 分段规则在 `lib/ai-assistant/draft/message-content` 里（模型把正文裹在 ```milkdown 围栏里），
 * 这里只负责把两类片段交给各自的渲染器。
 *
 * `useDeferredValue` 是为了流式：正文块每来一个 token 都要重新解析整篇 Markdown 并重排所有
 * 图片卡，直接跟着走会让输入掉帧。延后一帧不影响观感，收尾时会立刻追上最终内容。
 */
import { useDeferredValue, useMemo } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useLanguage } from '@/contexts/LanguageContext'
import { splitMessageContent } from '@/lib/ai-assistant/draft/message-content'
import { ArticlePreview } from './ArticlePreview'
import { markdownPre } from './CodeBlock'

// 围栏代码块换成带语言条与复制按钮的卡片（见 CodeBlock.tsx）。行内 `code` 不经过这里。
const MARKDOWN_COMPONENTS = { pre: markdownPre }

export function MessageContent({ content, streaming = false }: {
  content: string
  /** 这条回复还在逐字生成：正文块里未写完的指令先藏起来，别让源码闪一下。 */
  streaming?: boolean
}) {
  const { locale } = useLanguage()
  const language = locale === 'zh' ? 'zh' : 'en'
  const deferred = useDeferredValue(content)
  const blocks = useMemo(() => splitMessageContent(deferred), [deferred])

  return (
    <>
      {blocks.map((block, index) => (block.kind === 'article' ? (
        <ArticlePreview key={index} source={block.source} language={language} streaming={streaming} />
      ) : (
        <Markdown key={index} remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>{block.source}</Markdown>
      )))}
    </>
  )
}
