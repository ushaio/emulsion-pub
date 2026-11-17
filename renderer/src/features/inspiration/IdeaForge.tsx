/**
 * 「灵感提炼」区块：订阅流上方的产出位。
 *
 * 放在源的上方而不是单开一个页签，是刻意的——页签表达的是「内容源不同」，而想法
 * 不是第四个源，它是这批源的产物；把它摆在条目之上，因果关系是看得见的。
 *
 * 这里不自己抓数据、也不自己算指纹变化后的自动重算：素材变了只提示，重算是用户
 * 的动作。自动重算会在用户翻页时无声地烧额度，也让结果失去可比性。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Bookmark, Copy, Loader2, RefreshCw, Sparkles, TriangleAlert } from 'lucide-react'
import { Browser } from '@wailsio/runtime'
import { toast } from 'sonner'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import {
  fingerprintSeeds,
  generateIdeas,
  ideaSeedsFromItems,
  loadCachedIdeas,
  saveCachedIdeas,
  type IdeaFeedItem,
  type InspirationIdeaSet,
} from '@/lib/inspiration/ideas'

interface IdeaForgeProps {
  items: readonly IdeaFeedItem[]
  isZh: boolean
}

/** 想法正文的纯文本形态，复制出去能直接贴进小志或对话里。 */
function ideaToText(idea: InspirationIdeaSet['ideas'][number]): string {
  const parts = [`## ${idea.title}`, idea.direction]
  if (idea.actions.length > 0) parts.push('', ...idea.actions.map((action) => `- ${action}`))
  if (idea.sources.length > 0) parts.push('', ...idea.sources.map((source) => `来源：${source.title} — ${source.url}`))
  return parts.join('\n')
}

export function IdeaForge({ items, isZh }: IdeaForgeProps) {
  const seeds = useMemo(() => ideaSeedsFromItems(items), [items])
  const fingerprint = useMemo(() => fingerprintSeeds(seeds), [seeds])

  const [result, setResult] = useState<InspirationIdeaSet | null>(() => loadCachedIdeas())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => () => abortRef.current?.abort(), [])

  // 素材变了（新条目进来、收藏变动）才提示。比指纹而不是比条数，是因为条数相同
  // 的情况下内容可能已经换了一批。
  const stale = result !== null && result.fingerprint !== fingerprint
  const hasSeeds = seeds.length > 0

  const handleGenerate = async () => {
    if (!hasSeeds || busy) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setBusy(true)
    setError('')
    try {
      const generated = await generateIdeas(seeds, controller.signal)
      const next: InspirationIdeaSet = { ...generated, fingerprint }
      setResult(next)
      saveCachedIdeas(next)
      toast.success(isZh ? `提炼出 ${next.ideas.length} 条想法` : `Drafted ${next.ideas.length} ideas`)
    } catch (err) {
      if (controller.signal.aborted) return
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  const handleCopy = async (idea: InspirationIdeaSet['ideas'][number]) => {
    try {
      await navigator.clipboard.writeText(ideaToText(idea))
      toast.success(isZh ? '已复制这条想法' : 'Idea copied')
    } catch {
      toast.error(isZh ? '复制失败：剪贴板不可用' : 'Copy failed: clipboard unavailable')
    }
  }

  return (
    <Card className="gap-0 overflow-hidden">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm">
          <Sparkles className="text-amber-500" />
          <span>{isZh ? '灵感提炼' : 'Idea draft'}</span>
          {result && !stale && (
            <Badge variant="secondary" className="font-normal">
              {isZh ? `${result.ideas.length} 条` : `${result.ideas.length} ideas`}
            </Badge>
          )}
          {stale && (
            <Badge variant="outline" className="font-normal text-amber-600 dark:text-amber-400">
              {isZh ? '素材已更新' : 'Sources changed'}
            </Badge>
          )}
        </CardTitle>
        <CardDescription className="text-xs leading-normal">
          {isZh
            ? '把订阅里最近的条目折成几条能立刻开工的想法。每条都带着出处，点得回原文。'
            : 'Fold recent entries into a few shootable ideas — each one keeps its sources.'}
        </CardDescription>
        <CardAction>
          <Button type="button" size="sm" onClick={() => void handleGenerate()} disabled={busy || !hasSeeds}>
            {busy ? <Loader2 className="animate-spin" /> : result ? <RefreshCw /> : <Sparkles />}
            <span>
              {busy
                ? isZh
                  ? '正在提炼…'
                  : 'Drafting…'
                : result
                  ? isZh
                    ? stale
                      ? '用新素材重新提炼'
                      : '重新提炼'
                    : 'Draft again'
                  : isZh
                    ? '提炼想法'
                    : 'Draft ideas'}
            </span>
          </Button>
        </CardAction>
      </CardHeader>

      <CardContent className="space-y-4">
        {!hasSeeds && (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {isZh
              ? '还没有可用素材。订阅几个源、拉到条目之后，这里才能提炼——没有素材时不生成任何内容。'
              : 'No material yet. Subscribe to a few sources and pull entries first — nothing is generated from an empty input.'}
          </p>
        )}

        {hasSeeds && !result && !busy && !error && (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {isZh
              ? `当前有 ${seeds.length} 条素材可提炼。生成一次会调用本机模型，素材没变时不会重复消耗。`
              : `${seeds.length} entries ready. Drafting calls your local model once — unchanged sources are not re-run.`}
          </p>
        )}

        {busy && (
          <div className="space-y-3">
            <Skeleton className="h-4 w-2/5" />
            <Skeleton className="h-3 w-4/5" />
            <Skeleton className="h-3 w-3/5" />
          </div>
        )}

        {error && (
          <Alert variant="destructive">
            <TriangleAlert />
            <AlertTitle>{isZh ? '提炼失败' : 'Draft failed'}</AlertTitle>
            <AlertDescription className="break-words text-ui-sm">{error}</AlertDescription>
          </Alert>
        )}

        {result && result.ideas.length > 0 && (
          <div className="divide-y divide-border">
            {result.ideas.map((idea, index) => (
              <div key={`${idea.title}-${index}`} className="space-y-2 py-4 first:pt-0 last:pb-0">
                <div className="flex items-start justify-between gap-3">
                  <h3 className="font-serif text-base leading-snug font-normal text-foreground">{idea.title}</h3>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="text-muted-foreground"
                    onClick={() => void handleCopy(idea)}
                    title={isZh ? '复制这条想法' : 'Copy idea'}
                    aria-label={isZh ? '复制这条想法' : 'Copy idea'}
                  >
                    <Copy />
                  </Button>
                </div>

                <p className="text-ui-sm leading-relaxed text-foreground/80">{idea.direction}</p>

                {idea.actions.length > 0 && (
                  <ul className="space-y-1">
                    {idea.actions.map((action) => (
                      <li key={action} className="flex gap-2 text-xs leading-relaxed text-muted-foreground">
                        <span className="mt-[0.45em] size-1 shrink-0 rounded-full bg-amber-500/70" aria-hidden="true" />
                        <span>{action}</span>
                      </li>
                    ))}
                  </ul>
                )}

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-caption tracking-wide text-muted-foreground uppercase">
                    {isZh ? '出处' : 'Sources'}
                  </span>
                  {idea.sources.map((source) => (
                    <Button
                      key={source.id}
                      type="button"
                      variant="outline"
                      size="xs"
                      className="max-w-[18rem] gap-1 font-normal"
                      onClick={() => Browser.OpenURL(source.url)}
                      title={source.title}
                    >
                      <Bookmark className="opacity-60" />
                      <span className="truncate">{source.title}</span>
                    </Button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {result && result.ideas.length > 0 && (
          <>
            <Separator />
            <div className="flex flex-wrap items-center justify-between gap-2 text-caption text-muted-foreground">
              <span className="truncate">
                {result.model
                  ? isZh
                    ? `由 ${result.model} 提炼`
                    : `Drafted by ${result.model}`
                  : isZh
                    ? '本机模型提炼'
                    : 'Drafted locally'}
                {result.generatedAt && ` · ${new Date(result.generatedAt).toLocaleString(isZh ? 'zh-CN' : 'en-US')}`}
              </span>
              {stale && (
                <span className="text-amber-600 dark:text-amber-400">
                  {isZh ? '素材已经变过，可以重新提炼' : 'Sources changed since this draft'}
                </span>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}
