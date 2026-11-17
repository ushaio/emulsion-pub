/**
 * 资源库底部状态栏上的「语义索引」控制：一行状态 + 进度 + 发起/停止，点「开始索引」弹
 * 一个小对话框选范围与网格。
 *
 * 为什么在资源库而不在设置页：向量库是**每个库自己的**——asset_embeddings /
 * asset_embedding_status 都长在库的数据库里，只有模型**文件**是全局缓存
 * （<配置目录>/models/embedding）。人脸识别就是同一个切分：模型与运行时在设置页，
 * 分析发起与进度在资源库。这里与扫描（开始/暂停/取消 + 当前路径）、缩略图、云同步
 * 并排，信息「这个库在忙什么」只有一个地方可看。
 *
 * 每秒一次的进度**只重渲染这一段**：快照来自语义通道的外部存储（见 semantic-sort.ts
 * 的文件头），订阅原始快照的是这个叶子组件；工作台只订阅它派生出来的布尔，所以浏览区
 * 不会跟着一秒闪一次。
 *
 * 文案走硬编码中文，与同一功能的 SemanticSearchToggle 和设置页一致：资源库其它部分有 copy
 * 体系，但语义检索这条线上两处都没有，先把功能落地，别为三个新句子开一套 i18n。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Loader2, Play, Sparkles, Square, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Progress } from '@/components/ui/progress'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { cancelEmbeddingIndex, embeddingBackendConfig, embeddingErrorMessage, startEmbeddingIndex, type EmbeddingIndexScope } from './api'
import {
  awaitEmbeddingIndexRunning,
  embeddingIndexStartReason,
  refreshEmbeddingIndexStatus,
  storedVectorCount,
  useEmbeddingIndexStatus,
  useSemanticChannelState,
} from './semantic-sort'

/** 网格档位。'default' 不下发 Grid，由宿主取插件声明的档位。 */
type GridChoice = 'default' | '26' | '38' | '50'

/**
 * 每个 patch 的实测耗时：50×50 = 2500 patch ≈ 4.4 s（设计文档 §5.5，verify-embeddings.mjs
 * 在本机也是 4.4–4.5 s）。按 patch 数线性外推是**保守**的：视觉塔里 patch 之间的注意力
 * 是平方级，网格变小实际比这个估算更快。所以它只用来给「要不要现在开跑」一个量级感，
 * 界面上必须写明是估算。
 */
const embeddingSecondsPerPatch = 4.4 / 2500

function estimateIndexDuration(count: number, grid: number): number {
  return count * grid * grid * embeddingSecondsPerPatch * 1000
}

/**
 * 相对 q4 的编码速度倍率（q4 = 1×，int8 ≈ 0.7×，fp32 ≈ 1/3）。
 * 4.4 秒/张那个基准是在 q4 上量的，档位换了还按原值估会低估两三倍；
 * 不认识的档位按 1× 处理——估少了比估多了更容易让人误判「马上就好」。
 */
const embeddingVariantSpeed: Record<string, number> = { q4: 1, quantized: 0.7, fp32: 0.35 }

/**
 * 剩余时间的取样窗口与最小跨度。
 *
 * 为什么不能用「整轮平均」：一轮里有两类工作量相差三四个数量级的事情 ——
 * 已经建过的照片走两级跳过门，几毫秒一张；真正要编码的是每张 0.2–4.4 秒（看网格）。
 * 而 `processed` 把两者都算进去，于是「先跳过大半库、再慢慢编码剩下的」这种最常见的
 * 续建场景里，整轮平均速度会被开头那段跳过拉到几十张/秒，剩余时间算出来只有几十秒，
 * 实际要几分钟。
 *
 * 所以改为只按最近 20 秒的实测速度外推：跳过段过去之后，窗口里就只剩真实编码速度。
 * 窗口不足 4 秒时不给数 —— 一两个采样点算不出速度，宁可不写。
 */
const ETA_WINDOW_MS = 20_000
const ETA_MIN_SPAN_MS = 4_000

function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  if (total < 60) return `${total} 秒`
  const minutes = Math.floor(total / 60)
  if (minutes < 60) return `${minutes} 分 ${total % 60} 秒`
  const hours = Math.floor(minutes / 60)
  return `${hours} 小时 ${minutes % 60} 分`
}

export function EmbeddingIndexControl({ assetCount }: {
  /** 当前库的可编照片数（含图像时的「待编」量级；仅文本路径不看它）。 */
  assetCount: number
}) {
  // 运行时与模型（变化很少，留在组件状态里）；索引快照来自外部存储，只有这一段订阅它。
  const state = useSemanticChannelState()
  const index = useEmbeddingIndexStatus()
  const [dialogOpen, setDialogOpen] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())

  const running = index?.state === 'running'
  useEffect(() => {
    if (!running) return
    // 只刷新外部存储：重渲染的是本组件（状态栏里的叶子），浏览区不受影响。
    const timer = window.setInterval(() => { void refreshEmbeddingIndexStatus() }, 1000)
    return () => window.clearInterval(timer)
  }, [running])

  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [running])

  const handleCancel = useCallback(async () => {
    try {
      await cancelEmbeddingIndex()
    } catch (error) {
      toast.error(embeddingErrorMessage(error))
    } finally {
      await refreshEmbeddingIndexStatus()
    }
  }, [])

  const stored = storedVectorCount(index)
  const percent = running && index && index.total > 0 ? Math.min(100, (index.processed / index.total) * 100) : 0

  // 剩余时间按「最近 20 秒的实测速度」外推（见文件头 ETA_WINDOW_MS 的说明）。
  // samples 只在内存里滚：每分钟最多 60 个点，没必要进 store 或持久化。
  const [etaMs, setEtaMs] = useState<number | null>(null)
  const samplesRef = useRef<{ at: number; processed: number }[]>([])
  const lastEtaRef = useRef<number | null>(null)
  const runKey = index?.startedAt ?? ''

  // 换了一轮（新的 startedAt）就把窗口清空：上一轮的速度与这一轮无关。
  useEffect(() => {
    samplesRef.current = []
    lastEtaRef.current = null
    setEtaMs(null)
  }, [runKey])

  useEffect(() => {
    if (!running || !index) {
      samplesRef.current = []
      lastEtaRef.current = null
      setEtaMs(null)
      return
    }
    const remaining = index.total - index.processed
    if (remaining <= 0) {
      setEtaMs(null)
      return
    }
    const now = Date.now()
    const samples = samplesRef.current
    const last = samples[samples.length - 1]
    // 两条 1s 定时器（刷新快照 / 推进 now）会各触发一次渲染，同一个快照只取一个点。
    if (!last || now - last.at >= 700 || last.processed !== index.processed) {
      samples.push({ at: now, processed: index.processed })
    }
    while (samples.length > 2 && now - samples[0].at > ETA_WINDOW_MS) samples.shift()
    const first = samples[0]
    const newest = samples[samples.length - 1]
    const spanMs = newest.at - first.at
    const gained = newest.processed - first.processed
    if (spanMs >= ETA_MIN_SPAN_MS && gained > 0) {
      const perSecond = gained / (spanMs / 1000)
      const estimate = (remaining / perSecond) * 1000
      lastEtaRef.current = estimate
      setEtaMs(estimate)
      return
    }
    // 窗口里暂时看不出进展（正在编一张慢图、或刚开跑）时沿用上一次的估算：
    // 让数字保持稳定，而不是每秒在「有数 / 没数」之间跳。
    setEtaMs(lastEtaRef.current)
  }, [index, nowMs, running])

  // 编码器随桌面端发布，没有「没装 / 被关掉」这两种状态，所以这里不再藏入口：这一行是
  // 资源库里唯一能发起索引的地方。运行时真的缺失时它照样显示，对话框里给出原因。

  const label = running && index
    ? `语义索引 ${index.processed}/${index.total}${etaMs !== null ? ` · 约还需 ${formatDuration(etaMs)}` : ''}`
    : stored > 0
      ? `语义索引 已建 ${stored}`
      : '语义索引 未建'
  const failedCount = !running && index && index.failed > 0 ? index.failed : 0
  // 三种状态各一档色：进行中＝主色，有失败＝危险色，已建好＝绿色（成功态没有主题变量，
  // 与库升级弹窗的完成图标同用 emerald 档）。
  const statusTone = running
    ? 'text-primary'
    : failedCount > 0
      ? 'text-destructive'
      : stored > 0
        ? 'text-emerald-600 dark:text-emerald-400'
        : 'text-muted-foreground'

  return (
    <>
      {/* 状态栏不换行：窄窗口下这一行要能先被压缩，把完整文案留给 hover。 */}
      <div className="flex min-w-0 shrink items-center gap-1.5 text-[10px]" data-local-library-guide="embedding-index">
        <Sparkles size={11} className={`shrink-0 ${running ? 'animate-pulse' : ''} ${statusTone}`} />
        <span className="min-w-0 truncate" title={label}>
          {label}
        </span>
        {failedCount > 0 && (
          <Badge variant="destructive" className="h-4 shrink-0 px-1 text-[9px]">失败 {failedCount}</Badge>
        )}
        {running && (
          <Progress value={percent} aria-label="语义索引进度" className="h-[3px] w-20 shrink-0" />
        )}
        {running ? (
          <Button variant="ghost" size="xs" onClick={() => void handleCancel()} className="h-5 shrink-0 gap-1 px-1.5 text-[10px]">
            <Square size={9} />停止
          </Button>
        ) : (
          <Button variant="ghost" size="xs" onClick={() => setDialogOpen(true)} className="h-5 shrink-0 gap-1 px-1.5 text-[10px]">
            <Play size={10} />开始索引
          </Button>
        )}
      </div>
      {dialogOpen && (
        <EmbeddingIndexDialog
          assetCount={assetCount}
          blockedReason={embeddingIndexStartReason(state)}
          stored={stored}
          onClose={() => setDialogOpen(false)}
          onStarted={() => { setDialogOpen(false); void awaitEmbeddingIndexRunning(index?.startedAt) }}
        />
      )}
    </>
  )
}

/** 发起一轮索引前的小对话框：范围 + 网格 + 量级估算，然后才真的开跑。 */
function EmbeddingIndexDialog({ assetCount, blockedReason, stored, onClose, onStarted }: {
  assetCount: number
  blockedReason?: string
  stored: number
  onClose: () => void
  onStarted: () => void
}) {
  const [textOnly, setTextOnly] = useState(false)
  const [grid, setGrid] = useState<GridChoice>('default')
  const [busy, setBusy] = useState(false)
  // 图像通道只在后端真的能编码图片时才存在：模型站配成「仅文本」时，宿主会拒绝整批
  // 图像任务，与其让用户点了再失败，不如把这一档直接置灰并说明原因。
  const [imagesAvailable, setImagesAvailable] = useState(true)
  // 后端是谁决定这个弹窗能承诺什么：只有本地 ONNX 才有「图像网格」这一档（模型站
  // 是整张图发过去），耗时估算也只对本地实测值有把握。读不到配置时按「本地」处理。
  const [backend, setBackend] = useState<{ remote: boolean; variant: string }>({ remote: false, variant: '' })

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const config = await embeddingBackendConfig()
        if (cancelled) return
        const remote = config.backend === 'remote'
        const supported = !remote || Boolean(config.remote?.images)
        setBackend({ remote, variant: config.variant ?? '' })
        setImagesAvailable(supported)
        if (!supported) setTextOnly(true)
      } catch {
        // 读不到配置就按「可用」处理：真正的拒绝由宿主在开跑时给出具体原因。
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  // 「默认」是「不下发网格」，具体档位由插件声明（插件没声明时落到设计默认 50×50）——
  // 前端看不到那份声明，所以按 50 估并写明是估算。
  const estimatedGrid = grid === 'default' ? 50 : Number(grid)
  // 模型站没有网格概念，也不该拿本地实测值去估它的网络耗时，所以远程一律不给秒数。
  const estimateMs = !textOnly && assetCount > 0 && !backend.remote
    ? estimateIndexDuration(assetCount, estimatedGrid) / (embeddingVariantSpeed[backend.variant] ?? 1)
    : null
  const blocked = blockedReason !== undefined

  const handleStart = async () => {
    setBusy(true)
    try {
      const scope: EmbeddingIndexScope = {}
      if (textOnly) {
        scope.textOnly = true
      } else if (grid !== 'default') {
        scope.grid = Number(grid)
      }
      await startEmbeddingIndex(scope)
      toast.success(textOnly ? '已开始为文本建索引' : '已开始为照片建索引（可随时停止，已编好的不会重编）')
      onStarted()
    } catch (error) {
      toast.error(embeddingErrorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  // 弹窗壳交给 Nova Dialog（portal、Escape、点遮罩关闭都在 Radix 里），层级沿用原来的 z-[80]。
  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent
        showCloseButton={false}
        aria-labelledby="embedding-index-title"
        className="z-[80] flex max-h-[calc(100vh_-_2.5rem)] w-full sm:max-w-lg flex-col gap-0 overflow-y-auto rounded-xl border bg-popover p-5"
        style={{ borderColor: 'var(--border)' }}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <DialogTitle id="embedding-index-title" className="font-sans text-base font-medium">为这个资源库建语义索引</DialogTitle>
            <DialogDescription className="mt-2 text-xs leading-5 text-muted-foreground">
              向量存在这个库自己身上，换了库就要另建一次。中途停止或退出应用都不会白干：已经编好的部分下次会跳过。
              {stored > 0 && ` 目前库里已有 ${stored} 条向量。`}
            </DialogDescription>
          </div>
          <DialogClose asChild>
            <Button variant="ghost" size="icon-sm" aria-label="取消" disabled={busy}><X size={16} /></Button>
          </DialogClose>
        </div>

        <div className="mt-4 space-y-3">
          <div>
            <div className="mb-1.5 text-[11px] text-muted-foreground">范围</div>
            <SegmentedTabs
              semantic="radio"
              size="sm"
              fill={false}
              ariaLabel="索引范围"
              value={textOnly ? 'text' : 'image'}
              onChange={(value) => setTextOnly(value === 'text')}
              options={[
                {
                  value: 'image',
                  label: '全库（含图像）',
                  disabled: busy || !imagesAvailable,
                  title: imagesAvailable
                    ? '文件名 / 标题 / 备注与图像一起编码，按意思找照片要靠它'
                    : '当前编码后端只支持文本（设置 · 实验性功能 · 编码后端），无法编码图片',
                },
                { value: 'text', label: '仅文本', disabled: busy, title: '只编文件名 / 标题 / 备注，不读图像' },
              ]}
            />
          </div>
          {!textOnly && !backend.remote && (
            <div>
              <div className="mb-1.5 text-[11px] text-muted-foreground">图像网格</div>
              <SegmentedTabs
                semantic="radio"
                size="sm"
                fill={false}
                ariaLabel="图像网格"
                value={grid}
                onChange={(value) => setGrid(value as GridChoice)}
                options={[
                  { value: 'default', label: '默认', disabled: busy, title: '用插件声明的档位（插件未声明时是 50×50）' },
                  { value: '26', label: '26×26', disabled: busy, title: '最快，向量最少' },
                  { value: '38', label: '38×38', disabled: busy, title: '折中' },
                  { value: '50', label: '50×50', disabled: busy, title: '设计默认：最慢也最细' },
                ]}
              />
            </div>
          )}
        </div>

        <p className="mt-3 text-[11px] leading-4 text-muted-foreground">
          {textOnly
            ? backend.remote
              ? '仅文本路径只把标题 / 文件名 / 备注发给模型站，每张一次请求，通常几秒到几十秒跑完。'
              : '仅文本路径不读图像，每张几毫秒；它换不来按意思找照片。'
            : backend.remote
              ? `按 ${assetCount} 张逐张调用模型站；耗时取决于网络与对方的限流，跑起来之后状态栏会按实测速度给出剩余时间。`
              : estimateMs === null
                ? `按 ${estimatedGrid}×${estimatedGrid} 逐张编码；跑起来之后状态栏会按实测速度给出剩余时间。`
                : `${estimatedGrid}×${estimatedGrid} · 约 ${assetCount} 张，估算需 ${formatDuration(estimateMs)}（按 50×50、q4 档实测 4.4 秒/张线性外推，并已按当前档位的相对速度折算；网格越小实际越快；实际耗时视机器而定）。`}
        </p>
        {backend.remote && !textOnly && (
          <p className="mt-2 text-[11px] leading-4 text-muted-foreground">
            图像本地解码后整张发到该模型站；它能看到你照片的内容，也会按你所用的服务计费。
          </p>
        )}
        {blocked && (
          <p className="mt-3 text-[11px] leading-4 text-destructive">{blockedReason}</p>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>取消</Button>
          <Button
            size="sm"
            onClick={() => void handleStart()}
            disabled={busy || blocked}
            title={blockedReason}
          >
            {busy && <Loader2 size={13} className="animate-spin" />}开始索引
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
