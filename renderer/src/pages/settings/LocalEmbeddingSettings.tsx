// 系统设置 · 语义检索（本地向量编码）
//
// 文案与同目录的其它设置卡片一致走硬编码中文：设置页没有 i18n 体系。
//
// **这张卡片只管全局的那一半**：编码器插件的状态，以及模型文件（下载 → sha256 校验 →
// 原子改名）。这两件事与「哪个资源库」无关——模型文件是配置目录下的全局缓存
// （<配置目录>/models/embedding）。
//
// 「给这个库建索引」刻意不在设置页：向量长在库的数据库里（asset_embeddings /
// asset_embedding_status），所以发起与进度都在资源库里——打开资源库，底部状态栏的
// 「语义索引」（features/library/local/embedding/EmbeddingIndexControl.tsx）。
// 人脸识别早就是这个切分：模型与运行时在设置页，分析发起与进度在资源库。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { toast } from 'sonner'
import { Download, FlaskConical, Loader2, ShieldCheck } from 'lucide-react'
import {
  embeddingErrorMessage,
  embeddingModelsStatus,
  embeddingRuntimeStatus,
  ensureEmbeddingModels,
  readCachedEmbeddingModelsStatus,
  readCachedEmbeddingRuntimeStatus,
  verifyEmbeddingModels,
  type EmbeddingModelsStatus,
  type EmbeddingRuntimeStatus,
} from '@/features/library/local/embedding/api'
import { Badge, btnOutline, ProgressBar, Section, SettingRow } from './shared'
import { EmbeddingVectorDetails } from './EmbeddingVectorDetails'

/** 与宿主 EmbeddingModelsState 的取值一一对应（idle / checking / downloading / ready / failed / paused）。 */
const MODEL_STATE_LABELS: Record<string, string> = {
  idle: '未安装',
  checking: '正在校验',
  downloading: '正在下载',
  ready: '已就绪',
  failed: '安装失败',
  // paused 不是失败：用户中途换了档位，下载被宿主主动停掉，已下载的字节都留着。
  paused: '已暂停',
}

/** 与宿主 EmbeddingModelFileState 的取值一一对应（pending / downloading / verifying / installed / failed）。 */
const FILE_STATE_LABELS: Record<string, string> = {
  pending: '待下载',
  downloading: '下载中',
  verifying: '校验中',
  installed: '已就绪',
  failed: '失败',
}

/** 磁盘上有没有模型要等校验回来才知道；这段时间是「未知」，不能显示成「未安装」。 */
const MODEL_CHECKING_LABEL = '正在检查…'

/** 编码器声明的模型 kind（`runtime/inference/lib/embedding-models.mjs`）：文本塔 / 视觉塔 / 分词器各一个文件。 */
const FILE_KIND_LABELS: Record<string, string> = {
  text: '文本塔',
  vision: '视觉塔',
  tokenizer: '分词器',
}

function runtimeStateLabel(status: EmbeddingRuntimeStatus | null): string {
  if (!status) return '正在读取运行时…'
  // 编码器随包发布，没有「没装」也没有「被关掉」：不可用只可能是这份安装里少了文件。
  if (!status.available) return '运行时不可用'
  return status.engine ? `已加载 ${status.engine}` : '随包内置'
}

function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  if (total < 60) return `${total} 秒`
  const minutes = Math.floor(total / 60)
  if (minutes < 60) return `${minutes} 分 ${total % 60} 秒`
  const hours = Math.floor(minutes / 60)
  return `${hours} 小时 ${minutes % 60} 分`
}

/** 模型文件里最小的只有几百 KB，一律按 MB 取整会把它们显示成 0，所以分级。 */
function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB'
  const mb = bytes / (1024 * 1024)
  if (mb >= 100) return `${Math.round(mb)} MB`
  if (mb >= 1) return `${mb.toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

function formatSpeed(bytesPerSecond: number): string {
  const mb = bytesPerSecond / (1024 * 1024)
  return mb >= 1 ? `${mb.toFixed(1)} MB/s` : `${Math.max(1, Math.round(bytesPerSecond / 1024))} KB/s`
}

/** 单个模型文件那一行的右侧文案：下载中给两个数字，其余给体积。 */
function fileTally(file: EmbeddingModelsStatus['files'][number]): string {
  const label = FILE_STATE_LABELS[file.state] ?? file.state
  if (file.state === 'downloading') return `${label} ${formatBytes(file.installedBytes)} / ${formatBytes(file.totalBytes)}`
  // 暂停/上一轮中断留下的 .part：有字节就报字节。那些字节确实在磁盘上，点下载会从这儿
  // 续传，写成一个光秃秃的「待下载 · 1.08 GB」会让人以为白下了。
  if (file.installedBytes > 0 && file.installedBytes < file.totalBytes) {
    const partialLabel = file.state === 'pending' ? '待续传' : label
    return `${partialLabel} ${formatBytes(file.installedBytes)} / ${formatBytes(file.totalBytes)}`
  }
  return `${label} · ${formatBytes(file.totalBytes)}`
}

interface LocalEmbeddingSettingsProps {
  /** 跳到「实验性功能」里的编码后端选择。这张卡只管本地那份能不能跑，选谁当后端在那边。 */
  onChooseBackend?: () => void
}

export function LocalEmbeddingSettings({ onChooseBackend }: LocalEmbeddingSettingsProps) {
  // 同人物识别：首屏先用进程里最近一次读到的状态，避免重新挂载时闪一下「未安装」。
  const [models, setModels] = useState<EmbeddingModelsStatus | null>(() => readCachedEmbeddingModelsStatus())
  const [runtime, setRuntime] = useState<EmbeddingRuntimeStatus | null>(() => readCachedEmbeddingRuntimeStatus())
  const [probing, setProbing] = useState(() => {
    const cached = readCachedEmbeddingModelsStatus()
    // paused 也是一个已经落定的结论：它是宿主主动停下这一轮后写的快照。不必对它再跑一遍
    // 校验——暂停留下的清单本来就不全，校验必然回 MODEL_MISSING（什么也不改），只是白算
    // 一遍已下文件的 sha256，还会让卡片先闪一下「正在检查…」。
    return cached?.state !== 'ready' && cached?.state !== 'failed' && cached?.state !== 'paused'
  })
  // 安装是一次阻塞到全部下完才返回的宿主调用，所以「正在装」这件事只能自己记：下面的轮询靠它
  // 才能在调用返回之前就开始读快照（否则进度只会在结束的那一瞬间跳一次）。
  const [installing, setInstalling] = useState(false)
  const [speed, setSpeed] = useState<number | null>(null)
  const sampleRef = useRef<{ bytes: number; at: number } | null>(null)
  const [busy, setBusy] = useState(false)

  const refreshModels = useCallback(async () => {
    try {
      const next = await embeddingModelsStatus()
      setModels(next)
      return next
    } catch {
      // 资源库没打开时读不到模型状态：下面按钮的报错更具体。
      return null
    }
  }, [])

  const refreshRuntime = useCallback(async () => {
    try {
      setRuntime(await embeddingRuntimeStatus())
    } catch {
      // 插件宿主没起来时保持 null，界面按「读不到」处理。
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      // 先读快照（内存读，立刻返回），再让插件校验（要算三百多 MB 的 sha256）。
      // 已就绪时连校验都省掉：那次哈希只会得到同样的结论。
      const known = await refreshModels()
      // paused 同上：这一轮是被换档位停在这里的，文件清单本来就不全，校验只会白算一遍
      // 哈希再回 MODEL_MISSING。这个状态要等用户点「下载」才会往前动。
      if (known?.state === 'ready' || known?.state === 'failed' || known?.state === 'paused') {
        setProbing(false)
        return
      }
      setProbing(true)
      try {
        await verifyEmbeddingModels()
      } catch {
        // 校验失败也照常显示状态：磁盘上到底有什么由 embeddingModelsStatus 说。
      }
      if (cancelled) return
      await refreshModels()
      if (!cancelled) setProbing(false)
    })()
    void refreshRuntime()
    return () => {
      cancelled = true
    }
  }, [refreshModels, refreshRuntime])

  const modelBusy = models?.state === 'downloading' || models?.state === 'checking'

  // 只有真的在装时才轮询：点击后立刻开始，不等那个阻塞调用返回。
  useEffect(() => {
    if (!installing && !modelBusy) return
    const timer = window.setInterval(() => {
      void refreshModels()
    }, 1000)
    return () => window.clearInterval(timer)
  }, [installing, modelBusy, refreshModels])

  const downloadBytes = useMemo(() => {
    const files = models?.files ?? []
    return files.reduce(
      (acc, file) => ({ installed: acc.installed + (file.installedBytes || 0), total: acc.total + (file.totalBytes || 0) }),
      { installed: 0, total: 0 },
    )
  }, [models?.files])

  // 下载速度只能两次采样相减得到：轮询每次都换来一个新的快照对象，所以这个副作用正好一秒跑一次。
  // 字节没涨（校验阶段、两次轮询之间没有新数据）时把速度清掉，宁可不说也不编一个数。
  useEffect(() => {
    const bytes = (models?.files ?? []).reduce((acc, file) => acc + (file.installedBytes || 0), 0)
    const at = Date.now()
    const previous = sampleRef.current
    sampleRef.current = { bytes, at }
    if (!previous) return
    const seconds = (at - previous.at) / 1000
    const delta = bytes - previous.bytes
    setSpeed(seconds >= 0.5 && delta > 0 ? delta / seconds : null)
  }, [models])

  const handleInstall = async () => {
    setBusy(true)
    setInstalling(true)
    try {
      setModels(await ensureEmbeddingModels())
      toast.success('语义向量模型已就绪')
    } catch (error) {
      const next = await refreshModels()
      // 暂停不是失败：换档位时宿主主动停了这一轮下载，字节全留着，切回来会续传。
      // 用 error 文案（它带着「档位已切到 fp32 档，下载已暂停…」）而不是红色报错。
      if (next?.state === 'paused') toast.info(embeddingErrorMessage(error))
      else toast.error(embeddingErrorMessage(error))
    } finally {
      setInstalling(false)
      setBusy(false)
    }
  }

  const modelReady = models?.state === 'ready'
  const files = models?.files ?? []
  const activeFile = files.find((file) => file.state === 'downloading' || file.state === 'verifying') ?? null
  const installingNow = installing || modelBusy || probing

  const remainingBytes = Math.max(0, downloadBytes.total - downloadBytes.installed)
  const downloadPercent = downloadBytes.total > 0 ? (downloadBytes.installed / downloadBytes.total) * 100 : 0
  // 文件清单还没回来（刚点下按钮、插件还没回规格）时不能假装 0%：那一段是「不知道」。
  const downloadIndeterminate = probing || downloadBytes.total === 0
  const downloadingNow = installing || models?.state === 'downloading' || activeFile?.state === 'downloading'
  const speedText = downloadingNow && activeFile?.state !== 'verifying' && speed ? formatSpeed(speed) : ''
  const etaText = speedText && speed && remainingBytes > 0 ? `约还需 ${formatDuration((remainingBytes / speed) * 1000)}` : ''
  // 进度条只在「正在动」或「失败待处理」时出现（就绪时铺一条 100% 的槽没有信息量）；
  // 文件清单则常显 —— 状态胶囊只给结论，「到底装了哪几个文件、各多少体积」得一直看得见，
  // 不能点一下校验才闪一下又收回去。
  const showProgress = installingNow || models?.state === 'failed' || models?.state === 'paused'
  const panelPhase = probing
    ? MODEL_CHECKING_LABEL
    : models?.state === 'failed'
      ? '安装失败'
      : models?.state === 'paused'
        ? '已暂停（进度已保留）'
        : activeFile?.state === 'verifying'
          ? '正在校验'
          : activeFile?.state === 'downloading' || models?.state === 'downloading'
            ? '正在下载'
            : '正在准备…'
  const progressSummary = [
    downloadBytes.total > 0 ? `${formatBytes(downloadBytes.installed)} / ${formatBytes(downloadBytes.total)}` : '',
    speedText,
    etaText,
  ].filter(Boolean).join(' · ')

  // 档位跟在「模型」后面：同一份清单在不同档位下是完全不同的文件集，不写档位就分不清
  // 屏上这 5 行到底是 q4 还是 fp32（体积差 6 倍）。
  const variantText = runtime?.variant ? ` · ${runtime.variant}` : ''
  const modelBadgeText = probing
    ? MODEL_CHECKING_LABEL
    : !models
      ? '模型 · 状态未知'
      : `模型 · ${MODEL_STATE_LABELS[models.state] ?? models.state}${variantText}${modelReady && downloadBytes.total > 0 ? ` · ${formatBytes(downloadBytes.total)}` : ''}`

  // 就绪染绿、待办染黄、明确不可用或失败染红——与设置页其它状态胶囊同一套语义色。
  const runtimeTone: 'green' | 'red' | 'amber' = !runtime ? 'amber' : runtime.available ? 'green' : 'red'
  const modelTone: 'green' | 'red' | 'amber' =
    models?.state === 'ready' ? 'green' : models?.state === 'failed' ? 'red' : 'amber'

  return (
    <div className="space-y-6">
      <Section
        title="语义检索"
        description="用自然语言按意思找图。这张卡管的是本地这一份：内置编码器与模型文件。"
      >
      <div className="divide-y divide-border/40">
        <SettingRow
          title="运行环境与模型"
          description="本地图文特征编码器与向量模型状态。只有后端选「本地模型」时才用到这一份。"
          action={
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={runtimeTone}>
                {runtime ? <ShieldCheck size={11} /> : <Loader2 size={11} className="animate-spin" />}
                {`编码器 · ${runtimeStateLabel(runtime)}`}
              </Badge>
              <Badge tone={modelTone}>
                {installingNow ? <Loader2 size={11} className="animate-spin" /> : modelReady ? <ShieldCheck size={11} /> : <Download size={11} />}
                {modelBadgeText}
              </Badge>
              <Button variant="outline" size="sm"
                type="button"
                className={btnOutline}
                disabled={busy || installingNow}
                title={modelReady ? '重新校验磁盘上的模型' : '下载缺少的模型文件'}
                onClick={() => void handleInstall()}
              >
                {modelReady ? <ShieldCheck size={13} /> : <Download size={13} />}
                {modelReady ? '校验' : '下载'}
              </Button>
            </div>
          }
        />
        {runtime && !runtime.available && runtime.reason && (
          <div className="py-1 text-[11px] text-muted-foreground">{runtime.reason}</div>
        )}

        <div className="space-y-2 py-2.5">
          {showProgress && (
            <>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <span className="text-xs font-medium" style={{ color: 'var(--foreground)' }}>{panelPhase}</span>
                {progressSummary && (
                  <span className="text-[11px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>{progressSummary}</span>
                )}
              </div>
              <ProgressBar
                percent={downloadPercent}
                indeterminate={downloadIndeterminate}
                tone={models?.state === 'failed' ? 'destructive' : 'default'}
                ariaLabel="模型下载进度"
              />
            </>
          )}

          {files.length > 0 ? (
            <div className="space-y-1">
              {files.map((file) => {
                const active = file.state === 'downloading' || file.state === 'verifying'
                return (
                  <div key={file.id} className="flex items-baseline gap-2 text-[11px]">
                    <span
                      className="shrink-0 rounded border px-1 text-[10px] leading-4"
                      style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}
                    >
                      {FILE_KIND_LABELS[file.kind] ?? file.kind}
                    </span>
                    <span
                      className="min-w-0 flex-1 truncate"
                      title={file.file}
                      style={{ color: active ? 'var(--foreground)' : 'var(--muted-foreground)' }}
                    >
                      {file.file}
                    </span>
                    <span
                      className="shrink-0 whitespace-nowrap tabular-nums"
                      style={{ color: file.state === 'failed' ? 'var(--destructive)' : 'var(--muted-foreground)' }}
                    >
                      {fileTally(file)}
                    </span>
                  </div>
                )
              })}
            </div>
          ) : (
            <p className="text-[11px] leading-4" style={{ color: 'var(--muted-foreground)' }}>
              {probing
                ? '正在读取模型文件…'
                : models
                  ? '当前编码器没有声明模型文件。'
                  : '读取不到模型状态（本地资源库未打开时读不到）。'}
            </p>
          )}

          {/* 暂停的解释是说明而不是报错，别染成红色吓人。 */}
          {models?.errorText && (
            <p
              className="text-[11px] leading-4"
              style={{ color: models.state === 'paused' ? 'var(--muted-foreground)' : 'var(--destructive)' }}
            >
              {models.errorText}
            </p>
          )}
        </div>

        <SettingRow
          title="资源库索引构建"
          description="语义检索索引保存在当前资源库内。打开资源库后，可通过底部状态栏的「语义索引」管理构建进度与范围。"
        />

        <SettingRow
          title="向量来源"
          description="默认由本地模型算。「交给模型站 API」这条接法还在打磨，开关在「实验性功能」里。"
          action={
            onChooseBackend ? (
              <Button variant="outline" size="sm" type="button" className={btnOutline} onClick={onChooseBackend}>
                <FlaskConical size={13} />
                实验性功能
              </Button>
            ) : undefined
          }
        />
      </div>
      </Section>
      <EmbeddingVectorDetails />
    </div>
  )
}
