import { ScrollArea } from '@/components/ui/scroll-area'
import { useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ChevronDown, ChevronUp, Search } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { FilePreviewResult } from '../file-preview-api'
import './file-preview.css'

type HighlightRegistry = Map<string, unknown>
const highlightAPI = () => ({
  registry: (CSS as unknown as { highlights: HighlightRegistry }).highlights,
  Highlight: (globalThis as unknown as { Highlight: new (...ranges: Range[]) => unknown }).Highlight,
})

export function FilePreviewContent({ result, source, wrap, english }: { result: FilePreviewResult; source: boolean; wrap: boolean; english: boolean }) {
  const contentRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [ranges, setRanges] = useState<Range[]>([])
  const [active, setActive] = useState(0)
  const [limited, setLimited] = useState(false)
  const renderMarkdown = result.kind === 'markdown' && !source
  const markdown = useMemo(() => <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml
    components={{
      pre: ({ children }) => <ScrollArea orientation="horizontal" contentAs="pre">{children}</ScrollArea>,
      table: ({ children }) => <ScrollArea orientation="horizontal"><table>{children}</table></ScrollArea>,
      img: ({ alt }) => <span className="text-muted-foreground">[{english ? 'Image' : '图片'}: {alt}]</span>,
      a: ({ children, href }) => <span className="underline decoration-dotted" title={href}>{children}</span>,
    }}
  >{result.content}</ReactMarkdown>, [result.content, english])

  useEffect(() => {
    const content = contentRef.current
    const { registry, Highlight } = highlightAPI()
    const matches: Range[] = []
    let overflow = false
    if (content && query) {
      const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT)
      const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
      let node: Node | null
      while ((node = walker.nextNode())) {
        const text = node.textContent ?? ''
        pattern.lastIndex = 0
        let match: RegExpExecArray | null
        while ((match = pattern.exec(text))) {
          if (matches.length === 1000) { overflow = true; break }
          const range = document.createRange()
          range.setStart(node, match.index)
          range.setEnd(node, match.index + match[0].length)
          matches.push(range)
        }
        if (overflow) break
      }
    }
    registry.set('file-preview-search', new Highlight(...matches))
    setRanges(matches)
    setLimited(overflow)
    setActive(0)
    return () => { registry.delete('file-preview-search'); registry.delete('file-preview-active') }
  }, [query, result.content, renderMarkdown])

  useEffect(() => {
    const { registry, Highlight } = highlightAPI()
    const range = ranges[active]
    registry.delete('file-preview-active')
    if (!range) return
    registry.set('file-preview-active', new Highlight(range))
    const container = contentRef.current
    if (container) {
      const rect = range.getBoundingClientRect()
      const bounds = container.getBoundingClientRect()
      container.scrollBy({ top: rect.top - bounds.top - bounds.height / 2, left: rect.left < bounds.left || rect.right > bounds.right ? rect.left - bounds.left - 24 : 0 })
    }
    return () => { registry.delete('file-preview-active') }
  }, [ranges, active, wrap])

  function step(direction: number) {
    if (ranges.length) setActive(value => (value + direction + ranges.length) % ranges.length)
  }

  return <div className="flex min-h-0 flex-1 flex-col" onKeyDown={event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') { event.preventDefault(); searchRef.current?.focus() }
  }}>
    <div className="flex shrink-0 items-center gap-2 border-b px-4 py-2">
      <Search size={16} className="text-muted-foreground" />
      <Input ref={searchRef} type="search" className="h-8 max-w-72" aria-label={english ? 'Find in file' : '在文件中查找'} placeholder={english ? 'Find in file' : '在文件中查找'} value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => {
        if (event.key === 'Enter') { event.preventDefault(); step(event.shiftKey ? -1 : 1) }
        if (event.key === 'Escape' && query) { event.preventDefault(); event.stopPropagation(); setQuery('') }
      }} />
      <span className="min-w-16 text-xs tabular-nums text-muted-foreground" aria-live="polite">{query && `${ranges.length ? active + 1 : 0} / ${ranges.length}${limited ? '+' : ''}`}</span>
      <Button size="icon-sm" variant="ghost" disabled={!ranges.length} aria-label={english ? 'Previous match' : '上一个匹配'} onClick={() => step(-1)}><ChevronUp /></Button>
      <Button size="icon-sm" variant="ghost" disabled={!ranges.length} aria-label={english ? 'Next match' : '下一个匹配'} onClick={() => step(1)}><ChevronDown /></Button>
    </div>
    <ScrollArea viewportRef={contentRef} tabIndex={0} aria-label={english ? 'File contents' : '文件内容'} className="min-h-0 flex-1 select-text outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring" contentClassName="p-6" viewportClassName="overscroll-contain" orientation="both">
      {result.content === '' ? <p className="text-sm text-muted-foreground">{english ? 'Empty file' : '空文件'}</p> : renderMarkdown ? <article className="file-preview-markdown mx-auto max-w-4xl">{markdown}</article> : <pre className={cn('font-mono text-sm leading-relaxed', wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre')}>{result.content}</pre>}
    </ScrollArea>
  </div>
}
