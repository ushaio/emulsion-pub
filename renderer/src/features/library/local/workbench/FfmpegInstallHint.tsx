import { Loader2 } from 'lucide-react'
import type { ClipExportState } from './useAssetClips'

/** 缺 ffmpeg 提示需要的文案子集，播放器与详情面板共用。 */
export interface FfmpegInstallCopy {
  ffmpegDownloadAction: string
  ffmpegDownloadRetry: string
  ffmpegDownloading: string
  ffmpegExtracting: string
  ffmpegVerifying: string
  ffmpegManualHint: string
}

interface FfmpegInstallHintProps {
  exportState: ClipExportState
  copy: FfmpegInstallCopy
  className?: string
}

/**
 * 缺 ffmpeg 时的唯一入口：整行提示就是下载按钮。点击后走后端按需下载
 * （约 170MB 静态构建，一次性装进用户配置目录），下载中显示进度条，
 * 失败后同一行变成重试。
 */
export function FfmpegInstallHint({ exportState, copy, className }: FfmpegInstallHintProps) {
  const {
    ffmpegAvailable,
    ffmpegChecked,
    ffmpegInstallable,
    installingFFmpeg,
    installPercent,
    installFFmpeg,
    ffmpegInstallState,
    ffmpegInstallError,
    ffmpegInstallHint,
  } = exportState

  if (ffmpegAvailable || !ffmpegChecked) return null

  if (installingFFmpeg) {
    const label = ffmpegInstallState === 'downloading'
      ? copy.ffmpegDownloading.replace('{percent}', String(installPercent))
      : ffmpegInstallState === 'extracting' ? copy.ffmpegExtracting : copy.ffmpegVerifying
    return (
      <div className={className}>
        <div className="flex items-center gap-1.5 text-[10px] leading-4 text-muted-foreground">
          <Loader2 className="size-3 shrink-0 animate-spin" />
          <span className="truncate tabular-nums">{label}</span>
        </div>
        <div className="mt-1.5 h-0.5 w-full overflow-hidden rounded-full bg-foreground/15">
          <div
            className="h-full rounded-full bg-foreground/50 transition-[width] duration-300 ease-out"
            style={{ width: `${Math.max(2, installPercent)}%` }}
          />
        </div>
      </div>
    )
  }

  if (!ffmpegInstallable) {
    return (
      <div className={className}>
        <p className="break-all text-[10px] leading-4 text-muted-foreground/80">
          {ffmpegInstallHint || copy.ffmpegManualHint}
        </p>
      </div>
    )
  }

  return (
    <div className={className}>
      <button
        type="button"
        onClick={installFFmpeg}
        className="block w-full text-left text-[10px] leading-4 text-muted-foreground underline decoration-dotted underline-offset-2 transition-colors hover:text-foreground"
      >
        {ffmpegInstallState === 'failed' ? copy.ffmpegDownloadRetry : copy.ffmpegDownloadAction}
      </button>
      {ffmpegInstallError && (
        <p className="mt-1 break-words text-[10px] leading-4 text-destructive">{ffmpegInstallError}</p>
      )}
    </div>
  )
}
