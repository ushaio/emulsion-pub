/**
 * 一条 AI 回复的正文渲染：普通对话走 Markdown，整篇正文走只读渲染器。
 *
 * 分段规则在 `lib/ai-assistant/draft/message-content` 里（模型把正文裹在 ```milkdown 围栏里），
 * 这里只负责把两类片段交给各自的渲染器。
 *
 * `useDeferredValue` 是为了流式：正文块每来一个 token 都要重新解析整篇 Markdown 并重排所有
 * 图片卡，直接跟着走会让输入掉帧。延后一帧不影响观感，收尾时会立刻追上最终内容。
 */
import { isValidElement, useDeferredValue, useMemo, type ComponentProps, type ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useLanguage } from '@/contexts/LanguageContext'
import { splitMessageContent } from '@/lib/ai-assistant/draft/message-content'
import { ArticlePreview } from './ArticlePreview'
import { markdownPre } from './CodeBlock'
import { FileNameRef } from './FileNameRef'
import { matchImageFileName, remarkImageFileNames } from './remarkImageFileNames'

function readNodeText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(readNodeText).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return readNodeText(node.props.children)
  return ''
}

function decodeFileName(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

const EMPTY_FILE_NAMES: ReadonlySet<string> = new Set()
const FILE_REF_PREFIX = '#file-ref:'
type RemarkPlugins = NonNullable<ComponentProps<typeof Markdown>['remarkPlugins']>

export function MessageContent({ content, streaming = false, t, fileNames }: {
  content: string
  /** 这条回复还在逐字生成：正文块里未写完的指令先藏起来，别让源码闪一下。 */
  streaming?: boolean
  t: (key: string) => string
  /** 这条消息 trace 里出现过的图片文件名：回复只写 P1130924 这类主干时也能认出来。 */
  fileNames?: ReadonlySet<string>
}) {
  const deferred = useDeferredValue(content)
  const blocks = useMemo(() => splitMessageContent(deferred), [deferred])
  const { locale } = useLanguage()
  const language = locale === 'zh' ? 'zh' : 'en'
  const remarkPlugins = useMemo<RemarkPlugins>(() => [
    remarkGfm,
    [remarkImageFileNames, { fileNames: fileNames ?? EMPTY_FILE_NAMES }],
  ], [fileNames])
  // 正文里的图片文件名（如 P1130915.JPG）转成可悬浮预览的引用；普通代码块、已有链接不动。
  const components = useMemo<Components>(() => ({
    pre: markdownPre,
    code({ node: _node, className, children, ...props }) {
      const text = readNodeText(children)
      const fileName = !className ? matchImageFileName(text) : null
      if (fileName) return <FileNameRef name={fileName} code t={t} />
      return <code className={className} {...props}>{children}</code>
    },
    a({ node: _node, href, children, ...props }) {
      if (href?.startsWith(FILE_REF_PREFIX)) {
        return <FileNameRef name={decodeFileName(href.slice(FILE_REF_PREFIX.length))} t={t} />
      }
      return <a href={href} {...props}>{children}</a>
    },
  }), [t])

  return (
    <>
      {blocks.map((block, index) => (block.kind === 'article' ? (
        <ArticlePreview key={index} source={block.source} language={language} streaming={streaming} />
      ) : (
        <Markdown key={index} remarkPlugins={remarkPlugins} components={components}>{block.source}</Markdown>
      )))}
    </>
  )
}
