/**
 * 对话里出现的「整篇正文」卡片。
 *
 * AI 润色完一段文章会把改写后的正文贴回对话（用户要的是「看得见的内容 + 一次确认」），
 * 但正文是 Markdown 源码，直接渲染就是一屏 `::media{...}` 指令。这里把它过一遍**只读渲染器**
 * —— 与文章预览、发布、以及「云端 vs 本地」冲突弹窗同一套（`MilkdownContent`）——
 * 标题、段落、图片卡、图注都还原成读者将看到的样子；右上角还能切回源码核对。
 */
import { ScrollArea } from '@/components/ui/scroll-area'
import { useEffect, useMemo, useState } from 'react'
import { Code2, Eye, Newspaper } from 'lucide-react'
import { MilkdownContent } from '@mo-gallery/milkdown/content'
import type { MediaUrlResolver } from '@mo-gallery/milkdown'
import { resolveAssetUrl } from '@/lib/api/core'
import { trimIncompleteStreamingDirectives } from '@/lib/ai-assistant/draft/message-content'
import { readArticlePageContext, type ArticlePageContext } from '@/lib/ai-assistant/page/context'
import { Button } from '@/components/ui/button'

export function ArticlePreview({ source, language, streaming = false }: {
  /** 正文 Markdown（围栏内的内容）。 */
  source: string
  language: 'zh' | 'en'
  /** 正在逐字生成：隐藏还没写完的指令语法，避免把 `::media{…}` 的源码当正文显示。 */
  streaming?: boolean
}) {
  const zh = language !== 'en'
  const [showSource, setShowSource] = useState(false)

  // 图片地址要按文章的照片表 + 图床域名解析，否则媒体卡里的相对路径在 WebView 里是打不开的。
  // 上下文是「现取」的（正文真身在编辑器里），所以只能挂载后读一次；读不到（不在文章页）就
  // 退回原始地址，卡片至少还在。
  const [context, setContext] = useState<ArticlePageContext | null>(null)
  useEffect(() => {
    let alive = true
    void readArticlePageContext()
      .then((value) => { if (alive) setContext(value) })
      .catch(() => {})
    return () => { alive = false }
  }, [])

  const resolveMediaUrl = useMemo<MediaUrlResolver | undefined>(() => {
    if (!context) return undefined
    return (src: string, photoId?: string) => {
      const photo = photoId ? context.photos.find((entry) => entry.id === photoId) : undefined
      return resolveAssetUrl(photo?.url || src, context.cdnDomain)
    }
  }, [context])

  // 流式时把最后一行里没写完的指令藏掉：`::media{...}` 的属性是几百字 JSON，
  // 半截显示出来就是一屏源码；等 `}` 到了再一次性换成图片卡。
  const renderedSource = useMemo(
    () => (streaming ? trimIncompleteStreamingDirectives(source) : source),
    [source, streaming],
  )

  return (
    <section className="ai-article-preview">
      <header className="ai-article-preview__head">
        <span className="ai-article-preview__label">
          <Newspaper size={12} aria-hidden="true" />
          {zh ? '正文预览' : 'Document preview'}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="ai-article-preview__toggle"
          onClick={() => setShowSource((value) => !value)}
          aria-pressed={showSource}
        >
          {showSource ? <Eye className="size-3" aria-hidden="true" /> : <Code2 className="size-3" aria-hidden="true" />}
          {showSource ? (zh ? '预览' : 'Preview') : (zh ? '源码' : 'Source')}
        </Button>
      </header>
      {showSource ? (
        <ScrollArea className="ai-article-preview__source" contentAs="pre">{source}</ScrollArea>
      ) : (
        <ScrollArea className="ai-article-preview__body">
          <MilkdownContent content={renderedSource} resolveMediaUrl={resolveMediaUrl} showUploadStatus={false} language={language} />
        </ScrollArea>
      )}
    </section>
  )
}
