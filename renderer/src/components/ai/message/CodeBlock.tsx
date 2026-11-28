import { ScrollArea } from '@/components/ui/scroll-area'
import { Children, isValidElement, useMemo, useState, type ReactNode } from 'react'
import { Check, Copy } from 'lucide-react'
import { codeLanguageLabel, highlightCode } from '@/lib/ai-assistant/chat/highlight'
import './CodeBlock.css'

/** 从 `<pre><code>` 的孩子里取纯文本：复制走原始源码，不走渲染后的 DOM。 */
function readCodeText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(readCodeText).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return readCodeText(node.props.children)
  return ''
}

/** 超过这个长度就不着色：一段几百 KB 的日志，逐帧重新着色只会把流式输出拖住。 */
const MAX_HIGHLIGHT_CHARS = 120_000

/**
 * 代码块（DeepSeek 那种）：一条细头部条标语言、右侧一枚复制按钮，代码区自己横滚，
 * 正文按 highlight.js 的 token 着色（关键字 / 字符串 / 注释 / 数字能一眼分开）。
 * 之前只有一整块灰底 `<pre>`：长命令要横向拖、复制得手动选，语言也无从得知。
 *
 * 只作用于 Markdown 的围栏代码块 —— `pre` 一定包着 `code`，行内 `code` 不经过这里。
 */
export function MarkdownCodeBlock({ children, language }: { children?: ReactNode; language: string }) {
  const [copied, setCopied] = useState(false)
  const code = readCodeText(children)
  // 流式时每来一段都会重算一次，useMemo 只按「内容 + 语言」这个键拦重复渲染；
  // 着色本身是同步的百微秒级，够用。认不出的语言返回 undefined，退回纯文本。
  const highlighted = useMemo(
    () => (code.length > MAX_HIGHLIGHT_CHARS ? undefined : highlightCode(code, language)),
    [code, language],
  )
  const label = codeLanguageLabel(language) || 'code'
  return (
    <figure className="ai-code">
      <div className="ai-code__bar">
        <span className="ai-code__lang" title={language || undefined}>{label}</span>
        <button
          type="button"
          className="ai-code__copy"
          aria-label={copied ? '已复制' : '复制代码'}
          title={copied ? '已复制' : '复制代码'}
          onClick={() => {
            void navigator.clipboard?.writeText(code).then(() => {
              setCopied(true)
              window.setTimeout(() => setCopied(false), 1600)
            }).catch(() => {})
          }}
        >
          {copied ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
        </button>
      </div>
      <ScrollArea className="ai-code__body" data-language={language || undefined} orientation="horizontal" contentAs="pre">
        {highlighted
          ? <code className="hljs" dangerouslySetInnerHTML={{ __html: highlighted }} />
          : <code>{code}</code>}
      </ScrollArea>
    </figure>
  )
}

/** react-markdown 的 `pre` 覆盖：识别出 `code` 上的 language-* 类名，交给上面那块。 */
export function markdownPre({ children }: { children?: ReactNode }) {
  const child = Children.toArray(children).find(node => isValidElement<{ className?: string }>(node))
  const className = child && isValidElement<{ className?: string }>(child)
    ? child.props.className ?? ''
    : ''
  const language = /language-([\w-]+)/.exec(className)?.[1] ?? ''
  return <MarkdownCodeBlock language={language}>{children}</MarkdownCodeBlock>
}
