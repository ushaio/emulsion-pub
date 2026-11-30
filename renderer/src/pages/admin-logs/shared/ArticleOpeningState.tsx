import { LoaderCircle, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import './article-opening.css'

export function ArticleOpeningState({ phase = 'reading', title, error, onRetry, t, className }: {
  phase?: 'reading' | 'preparing' | 'editor'
  title?: string
  error?: string
  onRetry?: () => void
  t: (key: string) => string
  className?: string
}) {
  return (
    <div className={cn('flex h-full min-h-0 w-full flex-col items-center justify-center gap-3 bg-background px-6 text-center', className)} data-article-opening={error ? 'failed' : phase}>
      {!error && (
        <span aria-hidden="true" className="article-opening-halo">
          <LoaderCircle className="size-6 animate-spin text-muted-foreground motion-reduce:animate-none" />
        </span>
      )}
      <div role="status" className="space-y-1.5">
        <p className="text-sm font-medium">{t(error ? 'admin.article_open_failed' : 'admin.article_opening')}</p>
        {title && <p className="max-w-sm truncate text-xs text-muted-foreground" title={title}>{title}</p>}
        <p className="max-w-sm text-xs text-muted-foreground">{error || t(`admin.article_open_${phase}`)}</p>
      </div>
      {!error && (
        /* 不用原生 <progress>：indeterminate 态在 Chromium 里只是一条几乎不动的细线，
           accent-color 也管不到它的动画。这里用自己的一条扫光轨道，宽度/颜色跟主题一致。 */
        <div
          role="progressbar"
          aria-label={t('admin.article_opening')}
          aria-valuetext={t(`admin.article_open_${phase}`)}
          className="article-opening-progress"
        >
          <span className="article-opening-progress-bar" />
        </div>
      )}
      {error && onRetry && <Button variant="outline" size="sm" onClick={onRetry}><RefreshCw className="size-3.5" />{t('common.retry')}</Button>}
    </div>
  )
}
