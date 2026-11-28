/**
 * 成文落稿卡（对话内版）：AI 写完/改完正文后，直接在消息流末尾给出确认区。
 *
 * 与旧版浮在输入框上方不同，这里把它当成对话的一部分：左边是原稿，右边是改动后的效果，
 * 按渲染后的区块逐行对照（与「云端 vs 本地」差异弹窗同一套对齐逻辑，见 render-diff.ts），
 * 用户看完就地拍板：
 *  - 保存：把新正文写回这一轮读取的原文章（保留文章标识与位置）；
 *  - 另存为副本：新建一篇本地草稿（旧版行为）；
 *  - 找不到原稿时：只显示新版本，按钮变成「存为草稿」。
 */
import { ScrollArea } from '@/components/ui/scroll-area'
import { useEffect, useMemo, useState } from 'react'
import { Copy, ExternalLink, FilePlus2, Loader2, Save, X } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { MilkdownContent } from '@mo-gallery/milkdown/content'
import type { MediaUrlResolver } from '@mo-gallery/milkdown'
import { resolveAssetUrl } from '@/lib/api/core'
import { Button } from '@/components/ui/button'
import { renderArticleSideHtml } from '@/components/article-sync/article-html'
import { buildBlockDiff, type BlockRow } from '@/lib/article-sync/render-diff'
import { readArticlePageContext, type ArticlePageContext } from '@/lib/ai-assistant/page/context'
import {
  cancelArticleDraft,
  confirmArticleDraft,
  dismissArticleDraft,
  saveArticleDraftToSource,
  usePendingArticleDrafts,
  usePendingArticleDraftsForMessage,
  type PendingArticleDraft,
} from '@/lib/ai-assistant/draft/article'
import './ArticleDraftInline.css'

const ADD_TINT = 'color-mix(in srgb, #4f9d69 12%, transparent)'
const DEL_TINT = 'color-mix(in srgb, var(--destructive) 12%, transparent)'
const MUTED = 'var(--muted-foreground)'

export function ArticleDraftInline({ conversationId, messageId, language }: {
  /** 宿主级挂载点：显示没有归属消息的卡（外部 CLI 桥落稿）。 */
  conversationId?: string | null
  /** 消息级挂载点：只显示这条助手消息自己的落稿卡。 */
  messageId?: string
  language: 'zh' | 'en'
}) {
  const byMessage = usePendingArticleDraftsForMessage(messageId)
  const byConversation = usePendingArticleDrafts(messageId ? null : conversationId ?? null)
  const drafts = messageId ? byMessage : byConversation
  if (drafts.length === 0) return null
  return (
    <div className="ai-article-draft space-y-3">
      {drafts.map((draft) => <ArticleDraftCard key={draft.id} draft={draft} language={language} />)}
    </div>
  )
}

function ArticleDraftCard({ draft, language }: { draft: PendingArticleDraft; language: 'zh' | 'en' }) {
  const zh = language === 'zh'
  const navigate = useNavigate()
  const [busy, setBusy] = useState<'save' | 'copy' | null>(null)

  // 图片地址要按文章的照片表 + 图床域名解析；上下文现取一次（与正文预览同一口径）。
  const [context, setContext] = useState<ArticlePageContext | null>(null)
  useEffect(() => {
    let alive = true
    void readArticlePageContext()
      .then((value) => { if (alive) setContext(value) })
      .catch(() => {})
    return () => { alive = false }
  }, [])

  const hasSource = Boolean(draft.sourceKey && draft.sourceMarkdown !== undefined)
  const resolveMediaUrl = useMemo<MediaUrlResolver | undefined>(() => {
    if (!context) return undefined
    return (src: string, photoId?: string) => {
      const photo = photoId ? context.photos.find((entry) => entry.id === photoId) : undefined
      return resolveAssetUrl(photo?.url || src, context.cdnDomain)
    }
  }, [context])

  // 两侧都按发布/预览同一套渲染器出 HTML，再按顶层区块对齐（源码行的差异没有阅读价值）。
  const diff = useMemo(() => {
    if (!hasSource) return null
    const photos = context?.photos ?? []
    const cdnDomain = context?.cdnDomain
    const original = renderArticleSideHtml({ editorType: 'milkdown', milkContent: draft.sourceMarkdown ?? '' }, photos, cdnDomain)
    const next = renderArticleSideHtml({ editorType: 'milkdown', milkContent: draft.markdown }, photos, cdnDomain)
    return buildBlockDiff(original, next)
  }, [context, draft.markdown, draft.sourceMarkdown, hasSource])

  const openArticle = (key: string) => navigate(`/photo-journal?localDraftKey=${encodeURIComponent(key)}`)

  const run = async (kind: 'save' | 'copy') => {
    setBusy(kind)
    const result = kind === 'save'
      ? await saveArticleDraftToSource(draft.id)
      : await confirmArticleDraft(draft.id)
    setBusy(null)
    if (result.ok) {
      toast.success(kind === 'save'
        ? (zh ? '已保存到原文章' : 'Saved to the original article')
        : (zh ? '已创建本地文章草稿' : 'Local article draft created'))
    } else {
      toast.error(zh ? `操作失败：${result.reason}` : `Failed: ${result.reason}`)
    }
  }

  const closeButton = (onClick: () => void, label: string, disabled = false) => (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      onClick={onClick}
      disabled={disabled}
      className="size-5 shrink-0 rounded-sm text-muted-foreground hover:text-foreground"
      title={label}
      aria-label={label}
    >
      <X />
    </Button>
  )

  // 成功态：收成一条结果，只留「打开文章」与关闭。
  if (draft.createdDraftKey) {
    return (
      <div className="ai-article-draft__card ai-article-draft__card--done">
        <div className="flex items-center gap-2 px-3 py-2.5">
          <FilePlus2 size={15} className="shrink-0" style={{ color: 'var(--primary)' }} />
          <div className="min-w-0 flex-1 truncate text-xs font-medium">
            {draft.savedToSource ? (zh ? '已保存到原文章' : 'Saved to the original') : (zh ? '已创建草稿' : 'Draft created')}
            {'：'}{draft.title}
          </div>
          <Button type="button" size="sm" className="gap-1" onClick={() => openArticle(draft.createdDraftKey!)}>
            <ExternalLink className="size-3" />
            {zh ? '打开文章' : 'Open article'}
          </Button>
          {closeButton(() => dismissArticleDraft(draft.id), zh ? '关闭' : 'Close')}
        </div>
      </div>
    )
  }

  return (
    <div className="ai-article-draft__card">
      <div className="flex items-start gap-2 px-3 pt-3">
        <FilePlus2 size={15} className="mt-0.5 shrink-0" style={{ color: 'var(--primary)' }} />
        <div className="min-w-0 flex-1 text-xs font-medium">
          {hasSource
            ? (zh ? 'AI 改写了正文，确认后可就地保存或另存为副本' : 'The article was rewritten — save over it or keep a copy')
            : (zh ? 'AI 已完成成文，确认后存为本地文章' : 'The article is ready — confirm to save it as a local draft')}
          {hasSource && draft.sourceTitle ? (
            <span className="ml-1 truncate font-normal" style={{ color: MUTED }}>· {draft.sourceTitle}</span>
          ) : null}
        </div>
        {closeButton(() => cancelArticleDraft(draft.id), zh ? '不保存' : 'Discard', busy !== null)}
      </div>

      {hasSource && diff ? (
        <div className="ai-article-draft__diff">
          <div className="ai-article-draft__columns">
            <span style={{ color: 'var(--destructive)' }}>− {zh ? '原稿' : 'Original'}</span>
            <span style={{ color: '#4f9d69' }}>+ {zh ? '改动后' : 'Rewritten'}</span>
          </div>
          <ScrollArea className="ai-article-draft__rows" contentClassName="flex flex-col gap-2">
            {diff.rows.length === 0 ? (
              <p className="px-2 py-6 text-center text-xs" style={{ color: MUTED }}>
                {zh ? '两版内容一致' : 'No differences'}
              </p>
            ) : diff.rows.map((row, index) => (
              <div key={index} className="ai-article-draft__row">
                {renderCell('left', row.left, row.type, zh)}
                {renderCell('right', row.right, row.type, zh)}
              </div>
            ))}
          </ScrollArea>
        </div>
      ) : (
        <ScrollArea className="ai-article-draft__single">
          <div className="mb-2 truncate text-sm font-semibold" title={draft.title}>{draft.title}</div>
          <MilkdownContent content={draft.markdown} resolveMediaUrl={resolveMediaUrl} showUploadStatus={false} language={language} />
        </ScrollArea>
      )}

      <div className="ai-article-draft__footer">
        <span className="mr-auto text-[11px]" style={{ color: MUTED }}>
          {draft.createdAtError
            ? (zh ? `上次操作失败：${draft.createdAtError}` : `Last attempt failed: ${draft.createdAtError}`)
            : hasSource
              ? (zh ? '保存会更新原文章；另存为副本会新建一篇' : 'Save updates the original; a copy creates a new article')
              : (zh ? '仅在本地创建，不会发布' : 'Created locally only, not published')}
        </span>
        {hasSource && (
          <Button type="button" size="sm" variant="outline" onClick={() => void run('copy')} disabled={busy !== null} className="gap-1">
            {busy === 'copy' ? <Loader2 size={12} className="animate-spin" /> : <Copy className="size-3" />}
            {zh ? '另存为副本' : 'Save a copy'}
          </Button>
        )}
        <Button type="button" size="sm" onClick={() => void run(hasSource ? 'save' : 'copy')} disabled={busy !== null} className="gap-1">
          {busy === (hasSource ? 'save' : 'copy') ? <Loader2 size={12} className="animate-spin" /> : hasSource ? <Save className="size-3" /> : <FilePlus2 className="size-3" />}
          {hasSource ? (zh ? '保存' : 'Save') : (zh ? '存为草稿' : 'Save draft')}
        </Button>
      </div>
    </div>
  )
}

function renderCell(side: 'left' | 'right', block: BlockRow['left'], type: BlockRow['type'], zh: boolean) {
  if (!block) {
    return <div className="ai-article-draft__cell ai-article-draft__cell--empty">{zh ? '（无）' : '(none)'}</div>
  }
  const changed = type === 'modify' || (side === 'left' ? type === 'del' : type === 'add')
  return (
    <div
      className={changed ? 'ai-article-draft__cell' : 'ai-article-draft__cell ai-article-draft__cell--same'}
      style={changed ? { backgroundColor: side === 'left' ? DEL_TINT : ADD_TINT } : { color: MUTED }}
      dangerouslySetInnerHTML={{ __html: block.html }}
    />
  )
}
