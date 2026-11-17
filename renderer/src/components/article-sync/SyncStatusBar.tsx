import { useEffect, useState } from 'react'
import { AlertTriangle, CloudDownload, CloudOff, Link2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useArticleSync } from '@/store/article-sync'
import type { RemoteTarget } from '@/lib/article-sync/index'
import { cn, formatRelativeTimeLabel } from '@/lib/utils'

/**
 * 「本地」页签左栏底部的同步状态栏：已连接目标、上次拉取时间、拉取进度（点开看详情）、
 * 冲突数量（点开冲突处理）与手动拉取按钮。替代原来页头的云下载按钮与右下角冲突药丸。
 * 未连接任何目标时只显示「仅本地」+「去连接」。
 */
interface SyncStatusBarProps {
  availableTargets: RemoteTarget[]
  onPull: () => void
  /** 打开冲突处理（DiffModal），与原右下角药丸行为一致。 */
  onOpenConflicts: () => void
  onConnect?: () => void
  t: (key: string) => string
}

export function SyncStatusBar({ availableTargets, onPull, onOpenConflicts, onConnect, t }: SyncStatusBarProps) {
  const pulling = useArticleSync((state) => state.pulling)
  const pullProgress = useArticleSync((state) => state.progress)
  const conflictCount = useArticleSync((state) => state.conflicts.length)
  const lastPulledAt = useArticleSync((state) => state.lastPulledAt)
  const [detailOpen, setDetailOpen] = useState(false)

  useEffect(() => {
    if (!pulling) setDetailOpen(false)
  }, [pulling])

  const targetLabel = (target: RemoteTarget) =>
    target === 'mo' ? t('admin.articleSync.target_mo') : t('admin.articleSync.target_site')

  if (availableTargets.length === 0) {
    return (
      <div className="flex items-center gap-2 border-t border-border px-3 py-2 text-caption text-muted-foreground">
        <CloudOff size={14} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate">{t('admin.articleSync.bar_local_only')}</span>
        {onConnect ? (
          <Button variant="ghost" size="xs" onClick={onConnect} className="gap-1">
            <Link2 />
            {t('admin.articleSync.connect_target')}
          </Button>
        ) : null}
      </div>
    )
  }

  // 只看已连接目标里最近的一次成功拉取
  const pulledTimes = availableTargets
    .map((target) => lastPulledAt[target])
    .filter((value): value is number => typeof value === 'number')
  const latestPulled = pulledTimes.length > 0 ? Math.max(...pulledTimes) : null
  const pullPercent = pullProgress && pullProgress.total > 0
    ? Math.min(100, Math.round((pullProgress.done / pullProgress.total) * 100))
    : null
  const connectedText = t('admin.articleSync.bar_connected').replace(
    '{targets}',
    availableTargets.map(targetLabel).join(' · '),
  )
  const pulledText = latestPulled
    ? t('admin.articleSync.bar_last_pulled').replace('{time}', formatRelativeTimeLabel(latestPulled, t, 'datetime'))
    : t('admin.articleSync.bar_never_pulled')

  return (
    <TooltipProvider delayDuration={300}>
      <Popover open={detailOpen && pulling} onOpenChange={setDetailOpen}>
        <PopoverAnchor asChild>
          <div className="flex items-center gap-2 border-t border-border px-3 py-2 text-caption text-muted-foreground">
            <div className="min-w-0 flex-1">
              <div className="truncate text-foreground" title={connectedText}>{connectedText}</div>
              {pulling ? (
                // 拉取中：整条进度条就是「查看详情」的入口
                <Button
                  type="button"
                  variant="ghost"
                  size="none"
                  onClick={() => setDetailOpen((open) => !open)}
                  aria-expanded={detailOpen}
                  aria-label={t('admin.articleSync.pull_detail_open')}
                  className="mt-1 flex h-3 w-full items-center rounded-full p-0 hover:bg-transparent"
                >
                  <span aria-hidden="true" className="h-1 w-full overflow-hidden rounded-full bg-muted-foreground/20">
                    <span
                      className={cn(
                        'block h-full rounded-full bg-primary',
                        pullPercent === null ? 'animate-pulse' : 'transition-[width] duration-300',
                      )}
                      style={{ width: pullPercent === null ? '35%' : `${pullPercent}%` }}
                    />
                  </span>
                </Button>
              ) : (
                <div className="truncate">{pulledText}</div>
              )}
            </div>

            {conflictCount > 0 ? (
              <Button
                type="button"
                variant="destructive"
                size="xs"
                onClick={onOpenConflicts}
                className="shrink-0 gap-1"
              >
                <AlertTriangle />
                {t('admin.articleSync.bar_conflicts').replace('{count}', String(conflictCount))}
              </Button>
            ) : null}

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  onClick={() => {
                    if (pulling) {
                      setDetailOpen((open) => !open)
                      return
                    }
                    onPull()
                  }}
                  aria-busy={pulling}
                  aria-label={pulling ? t('admin.articleSync.pull_detail_open') : t('admin.articleSync.bar_pull')}
                  className="shrink-0 text-muted-foreground"
                >
                  <CloudDownload className={cn(pulling && 'animate-pulse')} />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top">
                {pulling ? t('admin.articleSync.pull_detail_open') : t('admin.articleSync.bar_pull')}
              </TooltipContent>
            </Tooltip>
          </div>
        </PopoverAnchor>
        <PopoverContent
          align="start"
          side="top"
          sideOffset={8}
          aria-label={t('admin.articleSync.pull_detail_title')}
          className="z-40 w-64 gap-0 rounded-xl border border-border p-3 text-xs text-popover-foreground shadow-2xl"
        >
          <div className="flex items-baseline justify-between gap-3">
            <span className="font-semibold">{t('admin.articleSync.pull_detail_title')}</span>
            <span className="text-muted-foreground">{pullPercent === null ? '' : `${pullPercent}%`}</span>
          </div>
          <dl className="mt-2.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 leading-relaxed">
            <dt className="text-muted-foreground">{t('admin.articleSync.pull_detail_target')}</dt>
            <dd>{pullProgress ? targetLabel(pullProgress.target) : ''}</dd>
            <dt className="text-muted-foreground">{t('admin.articleSync.pull_detail_kind')}</dt>
            <dd>{pullProgress?.kind === 'story' ? t('admin.articleSync.pull_kind_story') : t('admin.articleSync.pull_kind_blog')}</dd>
            <dt className="text-muted-foreground">{t('admin.articleSync.pull_detail_progress')}</dt>
            <dd>{pullProgress && pullProgress.total > 0 ? `${pullProgress.done} / ${pullProgress.total}` : t('admin.articleSync.pulling')}</dd>
          </dl>
          {pullProgress && pullProgress.total > 0 && pullProgress.done < pullProgress.total ? (
            <p className="mt-1.5 text-muted-foreground">
              {t('admin.articleSync.pull_detail_remaining').replace('{n}', String(pullProgress.total - pullProgress.done))}
            </p>
          ) : null}
        </PopoverContent>
      </Popover>
    </TooltipProvider>
  )
}
