// 系统设置 · Node 运行环境
//
// 自 0.8.6 起安装包不再内置 Node 运行时：插件宿主与人脸识别共用同一份 Node，由后端按
// 「应用包内 → 官方下载 → 系统 PATH（需显式允许）」解析。这里负责展示现状、下载官方
// 运行时，以及打开/关闭系统 Node 兜底。
//
// 版式：标题行 + 一行状态，其余（版本要求、已下载情况、系统 Node 检测、兜底开关、重新
// 下载）都收在「详情」里。就绪时整块只剩标题与一行「当前使用…」；未就绪时状态行染成琥珀
// 色、主按钮「下载官方 Node」出现在标题行右端、详情默认展开。改版前它是一张四段话说同一
// 件事的大卡片（区块说明 + 状态行 + 下载版本说明 + 页脚提示），而且固定吊在插件列表末尾,
// 真正需要它的「插件起不来」场景里提示反而在几屏之下。
//
// 这张完整卡片只在「插件」页：人物识别标签里换成 NodeRuntimeStatusLink —— 一行状态 +
// （缺运行时才出现的）去插件页的入口，同一个东西不在两个标签里各摆一张。
//
// 绑定与版式分开：useNodeRuntime 持有绑定与事件，NodeRuntimePanel 只吃状态 —— preview
// 页面才能不碰 Wails 单独核对就绪/未就绪两种状态的版式。文案与同目录其它设置页一致走
// 硬编码中文。

import { useCallback, useEffect, useId, useState } from 'react'
import { Events } from '@wailsio/runtime'
import { toast } from 'sonner'
import { CheckCircle2, ChevronDown, ChevronRight, CircleAlert, Download, Loader2 } from 'lucide-react'
import { GetNodeRuntimeStatus, InstallNodeRuntime, SetAllowSystemNode } from '@/../bindings/mo-gallery-desktop/app'
import type { NodeRuntimeStatus } from '@/../bindings/mo-gallery-desktop/storage_plugins/models'
import { Section, btnOutline, btnPrimary, getErrorMessage } from './shared'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'

const SOURCE_LABELS: Record<string, string> = {
  bundled: '应用内置运行时',
  electron: '应用自带的 Electron（内置 Node）',
  downloaded: '已下载的官方运行时',
  system: '系统已安装的 Node',
}

const PHASE_LABELS: Record<string, string> = {
  downloading: '正在下载',
  verifying: '正在校验',
  extracting: '正在解压',
  installing: '正在安装',
  done: '已完成',
}

const READY_COLOR = '#4f9d69'
const WARN_COLOR = '#b45309'

type NodeRuntimeProgress = { phase: string; received: number; total: number; percent: number }

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB'
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export interface NodeRuntimeState {
  status: NodeRuntimeStatus | null
  loading: boolean
  installing: boolean
  saving: boolean
  progress: NodeRuntimeProgress | null
  install: () => void
  setAllowSystemNode: (enabled: boolean) => void
}

/** 绑定与事件都在这里；NodeRuntimePanel 因此可以脱离 Wails 渲染。 */
export function useNodeRuntime(): NodeRuntimeState {
  const [status, setStatus] = useState<NodeRuntimeStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [installing, setInstalling] = useState(false)
  const [progress, setProgress] = useState<NodeRuntimeProgress | null>(null)
  const [saving, setSaving] = useState(false)

  const refresh = useCallback(async () => {
    try {
      setStatus(await GetNodeRuntimeStatus())
    } catch (error) {
      toast.error('读取 Node 运行环境失败', { description: getErrorMessage(error) })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // 下载进度由后端事件推送；完成/失败事件同时把状态刷新一次（此时安装按钮也在外部恢复）。
  useEffect(() => {
    const offProgress = Events.On('node-runtime:progress', (event: { data?: NodeRuntimeProgress }) => {
      if (event?.data) setProgress(event.data)
    })
    const offDone = Events.On('node-runtime:done', () => {
      setProgress(null)
      setInstalling(false)
      void refresh()
    })
    const offError = Events.On('node-runtime:error', () => {
      setProgress(null)
      setInstalling(false)
      void refresh()
    })
    return () => {
      offProgress()
      offDone()
      offError()
    }
  }, [refresh])

  const install = useCallback(() => {
    void (async () => {
      setInstalling(true)
      setProgress({ phase: 'downloading', received: 0, total: 0, percent: 0 })
      try {
        setStatus(await InstallNodeRuntime())
        toast.success('Node 运行时已就绪')
      } catch (error) {
        toast.error('下载 Node 运行时失败', { description: getErrorMessage(error) })
      } finally {
        setInstalling(false)
        setProgress(null)
      }
    })()
  }, [])

  const setAllowSystemNode = useCallback((enabled: boolean) => {
    void (async () => {
      setSaving(true)
      try {
        setStatus(await SetAllowSystemNode(enabled))
        toast.success(enabled ? '已允许使用系统 Node 兜底' : '已关闭系统 Node 兜底')
      } catch (error) {
        toast.error('保存失败', { description: getErrorMessage(error) })
      } finally {
        setSaving(false)
      }
    })()
  }, [])

  return { status, loading, installing, saving, progress, install, setAllowSystemNode }
}

export function NodeRuntimeCard() {
  return <NodeRuntimePanel runtime={useNodeRuntime()} />
}

/** 人物识别标签里的一行 Node 运行环境状态。
 *
 * 下载官方运行时与「使用系统已安装的 Node」兜底开关都留在「插件」页那张完整卡片里
 * （它们是插件宿主的运维动作，而且安装包不再内置 Node 之后，「插件起不来」正是最需要
 * 它们的时刻）。人物识别这里只需要回答「人脸识别能不能跑」：就绪时是一行状态，缺运行时
 * 才多一个去插件页的入口 —— 同一个东西不在两个标签里各摆一张一模一样的卡片。
 */
export function NodeRuntimeStatusLink({ onOpenPlugins }: { onOpenPlugins: () => void }) {
  const { status, loading, progress } = useNodeRuntime()
  const available = status?.available ?? false
  const sourceLabel = status?.source ? SOURCE_LABELS[status.source] || status.source : ''
  const summary = loading
    ? '正在检查 Node 运行环境…'
    : available
      ? `已就绪 · ${sourceLabel}${status?.version ? ` · Node ${status.version}` : ''}`
      : status?.embeddedVersion && !status.embeddedAcceptable
        // 内置 Node 版本不够时给出具体差距：不写这句，用户只会看到「未就绪」而不知道该等应用更新。
        ? `未就绪 · 内置 Node v${status.embeddedVersion} 低于要求 v${status.minimumVersion || '22.19.0'}`
        : '未就绪 · 人脸识别无法启动'
  // 下载正在跑（可能在插件页发起的）时，这里显示进度而不是「未就绪」。
  const progressLabel = progress
    ? `${PHASE_LABELS[progress.phase] || progress.phase}${progress.percent > 0 ? ` ${progress.percent}%` : ''}`
    : ''

  return (
    <div className="flex items-center gap-2 rounded-lg border px-4 py-3 text-xs"
      style={{
        borderColor: loading || available ? 'var(--border)' : `color-mix(in srgb, ${WARN_COLOR} 42%, var(--border))`,
        backgroundColor: loading || available ? undefined : `color-mix(in srgb, ${WARN_COLOR} 8%, transparent)`,
        color: loading || available ? 'var(--muted-foreground)' : WARN_COLOR,
      }}>
      {loading
        ? <Loader2 size={14} className="shrink-0 animate-spin" />
        : available
          ? <CheckCircle2 size={14} className="shrink-0" style={{ color: READY_COLOR }} />
          : <CircleAlert size={14} className="shrink-0" />}
      <span className="min-w-0 flex-1">
        <span className="font-medium" style={{ color: 'var(--foreground)' }}>Node 运行环境</span>
        <span> · {progressLabel || summary}</span>
      </span>
      {!loading && !available && (
        <Button type="button" variant="outline" size="sm" className={`${btnOutline} shrink-0`} onClick={onOpenPlugins}>
          去「插件」页处理
          <ChevronRight size={13} />
        </Button>
      )}
    </div>
  )
}

export function NodeRuntimePanel({ runtime }: { runtime: NodeRuntimeState }) {
  const { status, loading, installing, saving, progress } = runtime
  const detailsID = useId()
  // undefined = 跟着状态走（未就绪时展开，好让兜底开关也在视野里）；用户点过「详情」之后听用户的。
  const [expandedOverride, setExpandedOverride] = useState<boolean | undefined>(undefined)
  const available = status?.available ?? false
  const expanded = expandedOverride ?? !available
  const busy = installing || saving
  const recommended = status?.recommendedVersion || '22.23.2'
  const minimum = status?.minimumVersion || '22.19.0'
  const sourceLabel = status?.source ? SOURCE_LABELS[status.source] || status.source : ''

  const summary = loading
    ? '正在检查可用的 Node 运行时…'
    : available
      ? `已就绪 · ${sourceLabel}${status?.version ? ` (v${status.version})` : ''}`
      : '未就绪 · 缺少可用的 Node 运行环境，部分插件及人脸识别暂不可用'

  // 三份候选运行时各自现在的状态。「内置」那一份随应用版本走，正常情况下就是它；
  // 版本不够时（例如 Electron 33 自带 20.18.1）在这里写清差距，别让人以为功能坏了。
  const sources = [
    {
      label: '内置 Node',
      detail: status?.embeddedVersion
        ? `应用自带的 Electron · v${status.embeddedVersion}${status.embeddedAcceptable ? '' : `（低于要求 v${minimum}）`}`
        : '应用自带的 Electron 未能报告版本',
      active: status?.source === 'electron',
    },
    {
      label: '官方下载',
      detail: status?.downloaded
        ? `v${status.downloadedVersion || '—'}${status?.source === 'downloaded' ? '' : ' · 备用'}`
        : '未安装 · 内置 Node 不可用时可下载',
      active: status?.source === 'downloaded',
    },
    {
      label: '系统 Node',
      detail: status?.systemNodeVersion
        ? (status.systemNodeAcceptable
            ? `v${status.systemNodeVersion}${status?.source === 'system' ? '' : ' · 默认关闭'}`
            : `v${status.systemNodeVersion} 低于要求 v${minimum}`)
        : '未检测到',
      active: status?.source === 'system',
    },
  ]

  return (
    <Section
      title="Node 运行环境"
      action={
        <div className="flex items-center gap-2">
          {!loading && !available && (
            <Button type="button" variant="default" size="sm" className={btnPrimary} disabled={busy} onClick={runtime.install}>
              {installing ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
              {installing ? '正在下载' : `下载官方 Node`}
            </Button>
          )}
          <Button type="button" variant="outline" size="sm" className={btnOutline} aria-expanded={expanded} aria-controls={expanded ? detailsID : undefined}
            onClick={() => setExpandedOverride(!expanded)}>
            详情
            <ChevronDown size={13} className={expanded ? 'rotate-180 transition-transform' : 'transition-transform'} />
          </Button>
        </div>
      }
    >
      <div className="flex items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs transition-colors"
        style={{
          borderColor: loading || available ? 'var(--border)' : `color-mix(in srgb, ${WARN_COLOR} 40%, var(--border))`,
          backgroundColor: loading || available ? 'var(--card)' : `color-mix(in srgb, ${WARN_COLOR} 8%, transparent)`,
          color: loading || available ? 'var(--foreground)' : WARN_COLOR,
        }}>
        {loading
          ? <Loader2 size={15} className="shrink-0 animate-spin text-muted-foreground" />
          : available
            ? <CheckCircle2 size={15} className="shrink-0" style={{ color: READY_COLOR }} />
            : <CircleAlert size={15} className="shrink-0" />}
        <span className="min-w-0 font-medium">{summary}</span>
      </div>

      {progress && (
        <div className="py-1">
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>{PHASE_LABELS[progress.phase] || progress.phase}</span>
            <span>
              {progress.total > 0 ? `${formatSize(progress.received)} / ${formatSize(progress.total)}` : ''}
              {progress.percent > 0 ? ` · ${progress.percent}%` : ''}
            </span>
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full transition-all"
              style={{ width: `${Math.min(100, Math.max(2, progress.percent))}%`, backgroundColor: 'var(--primary)' }}
            />
          </div>
        </div>
      )}

      {expanded && (
        <div id={detailsID} className="space-y-3 pt-1">
          <div className="space-y-1.5">
            {sources.map(source => (
              <div key={source.label} className="flex items-baseline gap-3 text-[11px] leading-relaxed">
                <span className="w-16 shrink-0 text-muted-foreground">{source.label}</span>
                <span className="min-w-0 flex-1">{source.detail}</span>
                {source.active && <span className="shrink-0" style={{ color: READY_COLOR }}>当前使用</span>}
              </div>
            ))}
            <p className="pt-0.5 text-[11px] leading-relaxed text-muted-foreground">
              按「内置 → 官方下载 → 系统 Node」的顺序回退；版本要求：推荐 v{recommended}，最低 v{minimum}。
            </p>
          </div>
          <label className="flex cursor-pointer items-center justify-between gap-4 rounded-lg border px-3.5 py-2.5 transition-colors hover:bg-secondary/40"
            style={{ borderColor: 'var(--border)' }}>
            <span className="min-w-0">
              <span className="block text-xs font-medium">允许使用系统 Node 作为兜底</span>
              <span className="mt-0.5 block text-[11px] text-muted-foreground">
                仅在内置 Node 与官方下载都不可用时，才使用本机 PATH 上的 Node
              </span>
            </span>
            <Switch aria-label="使用系统已安装的 Node"
              disabled={busy} checked={status?.allowSystemNode ?? false}
              onCheckedChange={checked => runtime.setAllowSystemNode(checked)} />
          </label>
          {available && (
            <div className="pt-1">
              <Button type="button" variant="outline" size="sm" className={btnOutline} disabled={busy} onClick={runtime.install}>
                <Download size={13} />{status?.downloaded ? '重新下载官方运行时（备用）' : '下载官方运行时（备用）'}
              </Button>
            </div>
          )}
        </div>
      )}
    </Section>
  )
}
