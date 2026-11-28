import { ScrollArea } from '@/components/ui/scroll-area'
import { useMemo, useState } from 'react'
import {
  X, ChevronDown, ChevronUp, Check, AlertCircle, SkipForward,
  Download as DownloadIcon,
} from 'lucide-react'
import { useDownloadQueue } from '@/contexts/DownloadQueueContext'
import type { DownloadTask, DownloadTaskStatus } from '@/contexts/DownloadQueueContext'
import { useTransferSpeed, formatSpeed } from '@/hooks/useTransferSpeed'
import { Button } from '@/components/ui/button'

function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(1024))
  return (bytes / Math.pow(1024, i)).toFixed(1) + ' ' + units[i]
}

function StatusIcon({ status, progress }: { status: DownloadTaskStatus; progress: number }) {
  if (status === 'completed') return <Check size={14} className="text-green-500" />
  if (status === 'skipped') return <SkipForward size={14} className="text-muted-foreground" />
  if (status === 'failed') return <AlertCircle size={14} className="text-red-500" />
  if (status === 'downloading' || status === 'importing' || status === 'pending') {
    const r = 6
    const c = 2 * Math.PI * r
    const offset = c * (1 - progress / 100)
    // 进度环是数据可视化而非图标，保留内联 svg（描边已用主题 token）
    return (
      <svg width={16} height={16} className="animate-spin">
        <circle cx={8} cy={8} r={r} fill="none" stroke="var(--muted)" strokeWidth={2} />
        <circle cx={8} cy={8} r={r} fill="none" stroke="var(--primary)" strokeWidth={2}
          strokeDasharray={c} strokeDashoffset={offset} strokeLinecap="round"
          transform="rotate(-90 8 8)" />
      </svg>
    )
  }
  return <DownloadIcon size={14} className="text-muted-foreground" />
}

function getTaskStatusLabel(task: DownloadTask): string {
  if (task.status === 'pending') return '准备中'
  if (task.status === 'downloading') return `下载中 · ${task.progress}%`
  if (task.status === 'importing') return '导入资源库中'
  if (task.status === 'completed') return '已完成'
  if (task.status === 'skipped') return '已跳过（同名文件已存在）'
  return '下载失败'
}

function TaskRow({ task, onRemove }: { task: DownloadTask; onRemove: (id: string) => void }) {
  const errorMessage = task.error || '下载失败'
  const statusLabel = getTaskStatusLabel(task)

  return (
    <div className="flex items-center gap-3 border-b border-border px-3 py-2 last:border-b-0">
      <div className="flex size-10 shrink-0 items-center justify-center rounded bg-muted">
        <DownloadIcon size={16} className="text-muted-foreground" />
      </div>

      <div className="min-w-0 flex-1">
        <p className="truncate text-xs text-foreground">{task.fileName}</p>
        <p className="mt-0.5 text-[10px] text-muted-foreground">
          {task.fileSize > 0 ? formatFileSize(task.fileSize) : '—'}
          <span className="ml-1">· {statusLabel}</span>
        </p>
        {task.status === 'failed' && (
          <p className="mt-0.5 truncate text-[10px] text-red-500" title={errorMessage}>
            {errorMessage}
          </p>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <StatusIcon status={task.status} progress={task.progress} />
        {(task.status === 'completed' || task.status === 'skipped' || task.status === 'failed') && (
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={() => onRemove(task.id)}
            className="size-6 text-muted-foreground"
            title="移除"
          >
            <X size={12} />
          </Button>
        )}
      </div>
    </div>
  )
}

export function DownloadProgressPopup() {
  const { tasks, isDownloading, removeTask, clearCompleted } = useDownloadQueue()
  const [minimized, setMinimized] = useState(false)

  const hasActiveDownload = tasks.some(t => t.status === 'downloading')
  const speedSources = useMemo(() => tasks.map(t => ({
    id: t.id,
    bytes: t.downloaded ?? 0,
    active: t.status === 'downloading',
  })), [tasks])
  const speed = useTransferSpeed(speedSources, hasActiveDownload)

  if (tasks.length === 0) return null

  const completedCount = tasks.filter(t => t.status === 'completed').length
  const failedCount = tasks.filter(t => t.status === 'failed').length
  const totalCount = tasks.length
  const allDone = !isDownloading && failedCount === 0
  const hasFailed = failedCount > 0 && !isDownloading
  const hasCompletedOrFailed = completedCount > 0 || failedCount > 0

  const activeLabel = tasks.some(t => t.status === 'downloading')
    ? '下载中'
    : tasks.some(t => t.status === 'importing')
      ? '导入中'
      : tasks.some(t => t.status === 'pending')
        ? '准备中'
        : allDone
          ? '下载完成'
          : '下载队列'

  const overallProgress = totalCount > 0
    ? Math.round(tasks.reduce((sum, t) => sum + (t.status === 'completed' ? 100 : t.progress), 0) / totalCount)
    : 0

  return (
    <div className="fixed bottom-4 right-4 z-50 w-80 overflow-hidden rounded-lg border border-border bg-card shadow-xl">
      <div className="flex cursor-pointer select-none items-center gap-2 bg-muted px-3 py-2"
        onClick={() => setMinimized(!minimized)}>
        <DownloadIcon size={14} className="text-foreground" />
        <span className="flex-1 text-xs font-medium text-foreground">
          {activeLabel} {completedCount}/{totalCount}
          {failedCount > 0 && <span className="ml-1 text-red-500">({failedCount} 失败)</span>}
        </span>
        {speed > 0 && (
          <span className="shrink-0 text-[10px] font-normal text-muted-foreground">
            {formatSpeed(speed)}
          </span>
        )}
        <Button
          variant="ghost"
          size="icon-xs"
          onClick={(e) => { e.stopPropagation(); setMinimized(!minimized) }}
          className="size-6 text-muted-foreground"
        >
          {minimized ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </Button>
        {hasCompletedOrFailed && (
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={(e) => { e.stopPropagation(); clearCompleted() }}
            className="size-6 text-muted-foreground"
          >
            <X size={14} />
          </Button>
        )}
      </div>

      <div className="h-1 bg-muted">
        <div className={`h-full transition-all duration-300 ${failedCount > 0 ? 'bg-destructive' : 'bg-primary'}`}
          style={{ width: `${overallProgress}%` }} />
      </div>

      {!minimized && (
        <ScrollArea className="max-h-60">
          {tasks.map(task => (
            <TaskRow key={task.id} task={task} onRemove={removeTask} />
          ))}
        </ScrollArea>
      )}
    </div>
  )
}
