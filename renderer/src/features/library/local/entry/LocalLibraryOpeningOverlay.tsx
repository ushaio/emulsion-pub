import { FolderOpen, Loader2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import type { LibrarySnapshot } from '@/features/library/local/types'
import type { LocalLibraryCopy } from '@/features/library/local/copy'

interface LocalLibraryOpeningOverlayProps {
  copy: LocalLibraryCopy
  snapshot: LibrarySnapshot
  scanningLabel?: string
  operationLabel?: string
  /** Only thumbnail generation may continue after dismissing the overlay. */
  onContinueInBackground?: () => void
}

export function LocalLibraryOpeningOverlay({ copy, snapshot, scanningLabel, operationLabel, onContinueInBackground }: LocalLibraryOpeningOverlayProps) {
  const scan = snapshot.scan
  // 计时仍由 JS 的 1s interval 推（不是 CSS 动画 / motion）：扫盘阶段切换依赖
  // elapsed 的秒级刷新与 phase 同步，换成动画时间轴会和真实扫描进度错拍。
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const startedAt = scan.startedAt ? new Date(scan.startedAt).getTime() : now
  const elapsedSeconds = Math.max(0, Math.floor((now - startedAt) / 1000))
  const elapsedLabel = `${Math.floor(elapsedSeconds / 60).toString().padStart(2, '0')}:${(elapsedSeconds % 60).toString().padStart(2, '0')}`
  const thumbnails = scan.phase === 'thumbnails'
  const phases = [
    { name: 'discovering', title: copy.openingDiscovering, count: copy.openingDiscovered, progress: copy.openingDiscovered, hint: copy.openingDiscoveringHint },
    { name: 'indexing', title: copy.openingIndexing, count: copy.openingIndexed, progress: copy.openingIndexingProgress, hint: copy.openingIndexingHint },
    { name: 'live-photo', title: copy.openingLivePhoto, count: copy.openingLivePhotoChecked, progress: copy.openingLivePhotoProgress, hint: copy.openingLivePhotoHint },
    { name: 'reconciling', title: copy.openingReconciling, count: copy.openingReconciled, progress: copy.openingReconciled, hint: copy.openingReconcilingHint },
    { name: 'thumbnails', title: copy.openingThumbnails, count: copy.openingThumbnailsGenerated, progress: copy.openingThumbnailsProgress, hint: copy.openingThumbnailsHint },
  ]
  const phaseIndex = phases.findIndex((phase) => phase.name === scan.phase)
  const phase = phases[phaseIndex]
  const current = Math.max(0, Number(thumbnails ? scan.thumbnailCurrent ?? scan.current : scan.current) || 0)
  const totalValue = thumbnails ? scan.thumbnailTotal ?? scan.total : scan.total
  // Directory discovery and final reconciliation have no stable denominator.
  const determinate = scan.phase !== 'discovering' && scan.phase !== 'reconciling'
  const total = determinate && totalValue != null && Number(totalValue) > 0 ? Number(totalValue) : null
  const percent = total != null ? Math.min(100, Math.round((current / total) * 100)) : null
  const detail = scan.lastPath
    ? copy.openingCurrent.replace('{path}', scan.lastPath)
    : phase?.hint ?? copy.openingDatabase
  const progressTemplate = total != null ? phase?.progress ?? copy.openingProgress : phase?.count ?? copy.openingRead
  const progressLabel = progressTemplate.replace('{current}', current.toLocaleString()).replace('{total}', total?.toLocaleString() ?? '')
  const title = phase?.title ?? operationLabel ?? scanningLabel ?? copy.preparing

  return (
    <div className="absolute inset-0 z-40 flex items-center justify-center p-6" style={{ backgroundColor: 'var(--background)' }}>
      <div className="flex w-full max-w-sm flex-col items-center gap-6">
        <div className="relative">
          <Loader2 size={30} className="animate-spin" style={{ color: 'var(--primary)' }} />
        </div>
        <div className="text-center">
          {phase && (
            <div className="mb-1 text-[11px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
              {copy.openingStage.replace('{current}', String(phaseIndex + 1)).replace('{total}', String(phases.length))}
            </div>
          )}
          <div className="text-sm font-medium tracking-[-0.01em]">{title}</div>
          <div className="mt-1 text-[11px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>{elapsedLabel}</div>
          <div className="mx-auto mt-2 flex max-w-xs items-center justify-center gap-1.5 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
            <FolderOpen size={12} className="shrink-0" />
            <span className="truncate" title={snapshot.rootPath}>{snapshot.rootPath}</span>
          </div>
        </div>
        <div className="w-full">
          <div className="mb-2 flex items-baseline justify-between gap-3 text-[11px]">
            <span className="truncate" style={{ color: 'var(--muted-foreground)' }}>
              {progressLabel}
            </span>
            {percent != null && <span className="shrink-0 font-medium tabular-nums">{percent}%</span>}
          </div>
          {/* 分母还不存在时（发现目录 / 最终对账）把 value 传空，交给 Progress 的
              不确定态；有分母时就是确定的百分比。 */}
          <Progress
            aria-label={title}
            aria-valuetext={progressLabel}
            value={percent ?? undefined}
            className="h-1.5 w-full"
          />
        </div>
        <div className="flex w-full min-w-0 items-center gap-2 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
          <Loader2 size={11} className="shrink-0 animate-spin" />
          <span className="min-w-0 flex-1 truncate" title={scan.lastPath}>{detail}</span>
        </div>
        {thumbnails && scan.state === 'running' && onContinueInBackground && (
          <Button
            variant="outline"
            size="sm"
            onClick={onContinueInBackground}
            className="text-[11px] text-muted-foreground"
          >
            {copy.openingBackground}
          </Button>
        )}
      </div>
    </div>
  )
}
