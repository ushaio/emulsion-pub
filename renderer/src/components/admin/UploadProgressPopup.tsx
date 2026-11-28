import { ScrollArea } from '@/components/ui/scroll-area'
import { useMemo, useState, useEffect } from 'react'
import {
  X, ChevronDown, ChevronUp, Check, AlertCircle,
  RefreshCw, Image as ImageIcon, Upload, Trash2,
} from 'lucide-react'
import { useUploadQueue } from '@/contexts/UploadQueueContext'
import type { UploadTask, UploadTaskStatus } from '@/contexts/UploadQueueContext'
import {GetFileThumbnail} from '@/../bindings/mo-gallery-desktop/app'
import { useTransferSpeed, formatSpeed } from '@/hooks/useTransferSpeed'
import { Button } from '@/components/ui/button'

function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(1024))
  return (bytes / Math.pow(1024, i)).toFixed(1) + ' ' + units[i]
}

function StatusIcon({ status, progress }: { status: UploadTaskStatus; progress: number }) {
  if (status === 'completed') return <Check size={14} className="text-green-500" />
  if (status === 'failed') return <AlertCircle size={14} className="text-red-500" />
  if (status === 'checking' || status === 'syncing' || status === 'compressing' || status === 'uploading') {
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
  return <Upload size={14} className="text-muted-foreground" />
}

function getTaskStatusLabel(task: UploadTask): string {
  if (task.status === 'checking') return '查重中'
  if (task.status === 'syncing') return '信息同步中'
  if (task.status === 'compressing') return '压缩中'
  if (task.status === 'uploading') return `上传中 · ${task.progress}%`
  if (task.status === 'pending') return '等待中'
  if (task.status === 'completed') {
    if (task.deduped) return '秒传成功'
    if (task.synced) return '信息同步完成'
    if (task.error) return '已存在'
    return '上传完成'
  }
  return '上传失败'
}

function TaskThumbnail({ filePath, srcUrl }: { filePath: string; srcUrl?: string }) {
  const [dataUrl, setDataUrl] = useState<string | null>(null)

  useEffect(() => {
    // MO云 直传任务的字节在前端（token 也只在 Go/内存里），直接用它自己的预览地址；
    // 自部署任务才按磁盘路径向 Go 要缩略图。
    if (srcUrl) return
    let cancelled = false
    void GetFileThumbnail(filePath).then((url: string) => {
      if (!cancelled) setDataUrl(url)
    }).catch(() => {})
    return () => { cancelled = true }
  }, [filePath, srcUrl])

  const src = srcUrl ?? dataUrl
  if (src) {
    return <img src={src} alt="" className="h-full w-full object-cover" />
  }
  return <ImageIcon size={16} className="text-muted-foreground" />
}

function TaskRow({ task, onRetry }: { task: UploadTask; onRetry: (id: string) => void }) {
  const errorMessage = task.error || '上传失败'
  const statusLabel = getTaskStatusLabel(task)

  return (
    <div className="flex items-center gap-3 border-b border-border px-3 py-2 last:border-b-0">
      {/* 缩略图 */}
      <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded bg-muted">
        <TaskThumbnail filePath={task.filePath} srcUrl={task.thumbnailUrl} />
      </div>

      {/* 文件信息 */}
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs text-foreground">{task.fileName}</p>
        <p className="mt-0.5 text-[10px] text-muted-foreground">
          {formatFileSize(task.fileSize)}
          <span className="ml-1">· {statusLabel}</span>
          {task.status === 'completed' && task.error && (
            <span className="ml-1 text-amber-500" title={task.error}>{task.error}</span>
          )}
        </p>
        {task.status === 'failed' && (
          <p className="mt-0.5 truncate text-[10px] text-red-500" title={errorMessage}>
            {errorMessage}
          </p>
        )}
      </div>

      {/* 状态 */}
      <div className="flex shrink-0 items-center gap-1.5">
        {task.status === 'failed' ? (
          <span title={errorMessage} aria-label={errorMessage} className="flex cursor-help">
            <StatusIcon status={task.status} progress={task.progress} />
          </span>
        ) : (
          <StatusIcon status={task.status} progress={task.progress} />
        )}
        {task.status === 'failed' && (
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={() => onRetry(task.id)}
            className="size-6 text-muted-foreground"
            title="重试"
          >
            <RefreshCw size={12} />
          </Button>
        )}
      </div>
    </div>
  )
}

export function UploadProgressPopup() {
  const { tasks, isUploading, retryTask, retryAllFailed, removeTask, dismissFinished } = useUploadQueue()
  const [minimized, setMinimized] = useState(false)

  const hasActiveUpload = tasks.some(t => t.status === 'uploading')
  const speedSources = useMemo(() => tasks.map(t => ({
    id: t.id,
    bytes: t.uploaded ?? 0,
    active: t.status === 'uploading',
  })), [tasks])
  const speed = useTransferSpeed(speedSources, hasActiveUpload)

  if (tasks.length === 0) return null

  const completedCount = tasks.filter(t => t.status === 'completed').length
  const failedCount = tasks.filter(t => t.status === 'failed').length
  const totalCount = tasks.length
  const allDone = !isUploading && failedCount === 0
  const hasFailed = failedCount > 0 && !isUploading
  const activeLabel = tasks.some(t => t.status === 'checking')
    ? '查重中'
    : tasks.some(t => t.status === 'syncing')
      ? '信息同步中'
      : tasks.some(t => t.status === 'compressing')
        ? '压缩中'
        : isUploading
          ? '上传中'
          : allDone
            ? '上传完成'
            : '上传队列'

  const overallProgress = totalCount > 0
    ? Math.round(tasks.reduce((sum, t) => sum + (t.status === 'completed' ? 100 : t.progress), 0) / totalCount)
    : 0

  return (
    <div className="fixed bottom-4 right-4 z-50 w-80 overflow-hidden rounded-lg border border-border bg-card shadow-xl">
      {/* Header */}
      <div className="flex cursor-pointer select-none items-center gap-2 bg-muted px-3 py-2"
        onClick={() => setMinimized(!minimized)}>
        <Upload size={14} className="text-foreground" />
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
        {/* 关闭浮窗：成功与失败的任务一起收走。
            从前这里调的是 clearCompleted（只删 completed），于是只要有失败项，
            点 × 等于什么都没发生 —— 按钮看得见、点得动、就是关不掉。 */}
        {(allDone || hasFailed) && (
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={(e) => { e.stopPropagation(); dismissFinished() }}
            className="size-6 text-muted-foreground"
            title="关闭（成功与失败的记录一并清除）"
            aria-label="关闭上传进度"
          >
            <X size={14} />
          </Button>
        )}
      </div>

      {/* Progress bar (always visible) */}
      <div className="h-1 bg-muted">
        <div className={`h-full transition-all duration-300 ${failedCount > 0 ? 'bg-destructive' : 'bg-primary'}`}
          style={{ width: `${overallProgress}%` }} />
      </div>

      {/* Task list */}
      {!minimized && (
        <ScrollArea className="max-h-60">
          {tasks.map(task => (
            <TaskRow key={task.id} task={task} onRetry={retryTask} />
          ))}
        </ScrollArea>
      )}

      {/* Footer */}
      {!minimized && hasFailed && (
        <div className="border-t border-border px-3 py-2">
          <Button
            size="sm"
            onClick={retryAllFailed}
            className="h-7 w-full gap-1.5 text-xs"
          >
            <RefreshCw size={12} />
            重试全部失败 ({failedCount})
          </Button>
        </div>
      )}
    </div>
  )
}
