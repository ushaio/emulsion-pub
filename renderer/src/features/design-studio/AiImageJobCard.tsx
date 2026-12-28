import { ScrollArea } from '@/components/ui/scroll-area'
import { useEffect, useState } from 'react'
import { Clock, Eye, Image as ImageIcon, ImageOff, Loader2, Pencil, RefreshCw, Sparkles, Trash2, Wand2, X } from 'lucide-react'
import { toast } from 'sonner'

import { ImageContextMenu, useImageContextMenu } from '@/components/ai/image/ImageContextMenu'
import { LocalLibrarySaveDialog } from '@/components/ai/image/LibrarySaveDialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { RepaintRegionOverlay } from './RepaintRegionOverlay'
import { localLibraryApi } from '@/features/library/local/api'
import type { RecentLibrary } from '@/features/library/local/types'
import type { AiImageRecord } from '@/lib/ai-image/records'
import { copyMessageImageToClipboard, downloadMessageImageToLocal, formatAiLibraryError } from '@/lib/ai-assistant/chat/images'
import { SaveAiImageToCloudLibrary } from '@/lib/api/desktop-library'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'

interface AiImageJobCardProps {
  job: AiImageRecord
  language: string
  onDelete?: (job: AiImageRecord) => void
  /**
   * 重试。只有带参数快照的记录才提供（见 lib/ai-image/records.ts 的 AiImageJobRequest）：
   * 早于该快照的历史记录、以及资源库改图那条链路产生的记录都没有，卡片据此不渲染入口。
   */
  onRetry?: (job: AiImageRecord) => void
  /**
   * 修改：带着这条记录的参数快照去生图页继续改（见 pages/AiImagePage.tsx 的 `?job=`）。
   *
   * 与「重试」的区别：重试是照原样立刻重跑一遍，修改是把参数摆回表单让用户先调再生成。
   * 同样是只有带快照的记录才提供 —— 没有快照就没有可回显的参数。
   */
  onEdit?: (job: AiImageRecord) => void
}

const STATUS_TEXT: Record<AiImageRecord['status'], [string, string]> = {
  saved: ['已保存', 'Saved'],
  running: ['生成中', 'Running'],
  done: ['已完成', 'Completed'],
  failed: ['失败', 'Failed'],
  cancelled: ['已中断', 'Interrupted'],
}

/** 生图类型徽标的文案：键是参数快照里的 mode，外加资源库改图那条链路（它没有快照）。 */
const MODE_TEXT: Record<'text' | 'image' | 'repaint' | 'library-edit', [string, string]> = {
  text: ['文生图', 'Text to image'],
  image: ['图生图', 'Image to image'],
  repaint: ['局部重绘', 'Inpainting'],
  'library-edit': ['AI 改图', 'AI edit'],
}

/** 把毫秒时长写成人类读法：92 秒 →「1 分 32 秒」/「1m 32s」。 */
function formatDuration(ms: number, en: boolean): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  if (totalSeconds < 60) return en ? `${totalSeconds}s` : `${totalSeconds} 秒`
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes < 60) return en ? `${minutes}m ${seconds}s` : `${minutes} 分 ${seconds} 秒`
  const hours = Math.floor(minutes / 60)
  return en ? `${hours}h ${minutes % 60}m` : `${hours} 小时 ${minutes % 60} 分`
}

/**
 * 早于参数快照（`AiImageJobRequest`）的记录没有 mode 字段，类型只写在副标题首段 ——
 * 三个生产方拼 subtitle 时都以类型开头（生图页 / 本地资源库改图 / 云图库改图），且写的是
 * 中文固定字面量（生图页那处在英文界面下同样是中文），所以这里按字面量回填。
 */
const SUBTITLE_MODE: Record<string, 'text' | 'image' | 'repaint' | 'library-edit'> = {
  '文生图': 'text',
  '图生图': 'image',
  '局部重绘': 'repaint',
  'AI 改图': 'library-edit',
}

/** 详情里图片格的公共样式（原图与结果共用一档尺寸）。 */
const cellClass = 'flex min-h-48 items-center justify-center rounded-lg border'

/**
 * 「我的作品 → AI图片」里的一条生成记录。
 *
 * 卡片本身就是任务状态的视图：进度文案、结果图、失败原因都直接来自 store 里的记录，
 * 所以生成中切走页面再回来，看到的仍是同一条任务的实时状态。点开是详情（大图 + 当时的提示词）。
 */
export function AiImageJobCard({ job, language, onDelete, onRetry, onEdit }: AiImageJobCardProps) {
  const en = language === 'en'
  const [open, setOpen] = useState(false)
  // 「重绘区域」叠层默认关着：原图是主角，蒙版只回答「当初改了哪一块」这个问题时才要看。
  const [showMask, setShowMask] = useState(false)
  /**
   * 详情里被放大到整个弹窗的那张图（null = 正常版式）。存的是「哪张图」而不是布尔：
   * 放大态本来就是某一张图的视图，详情里又不止一张图，用布尔没法表达「放大的不是这一张」。
   */
  const [zoomedImage, setZoomedImage] = useState<{ url: string; alt: string } | null>(null)
  // 本地资源库要落哪张图：从右键菜单里选了库之后才弹出保存对话框（与 AI 助手那条链路一致）。
  const [libraryDialogUrl, setLibraryDialogUrl] = useState('')
  /** i18n 取值器：`t()` 要带上当前语言，而 App 里各处传下来的都是 `(key) => string` 这种形状。 */
  const tr = (key: string) => t(key, en ? 'en' : 'zh')

  /**
   * 结果图的右键菜单：下载 / 保存至云端资源库 / 保存至本地资源库（后两项的文案由 labels 覆盖，
   * 默认那套是 AI 助手的「相册 / 资源库」说法）。只挂在结果图上 —— 目标图与参考图是这条记录的
   * 输入，右键它们要存的是另一张图，菜单里的「已保存」状态也会跟着串。
   */
  const contextMenu = useImageContextMenu(
    // 结果图已经是远端地址，说明它本来就在云端（MO云 直连生成的产物、或此前存过站点相册），
    // 这里直接按「已保存」起步，省得再传一遍多出一张一模一样的图。
    /^https?:/i.test(job.imageUrl),
    async () => {
      try {
        await SaveAiImageToCloudLibrary(
          job.imageUrl,
          job.title,
          job.request?.channel === 'cloud' ? 'mo' : job.request?.channel === 'local' ? 'self' : undefined,
        )
        toast.success(en ? 'Saved to cloud library' : '已保存至云端资源库')
      } catch (error) {
        toast.error(error instanceof Error ? error.message : en ? 'Failed to save' : '保存失败')
        throw error
      }
    },
    () => downloadMessageImageToLocal(job.imageUrl, tr),
    () => copyMessageImageToClipboard(job.imageUrl, tr),
  )

  /** 选本地资源库：先切到那个库，再用保存对话框问「存到哪个文件夹」。 */
  const selectLibrary = async (library: RecentLibrary) => {
    try {
      await localLibraryApi.open(library.path)
      setLibraryDialogUrl(job.imageUrl)
    } catch (cause) {
      toast.error(formatAiLibraryError(cause))
    }
  }

  /**
   * 把结果图包进右键菜单：菜单以图片本身为触发元素（Radix 的 Trigger asChild），
   * 定位、点击外部关闭、子菜单悬停展开 / 移开收起都由 ui/ContextMenu 负责。
   * 层级抬到 z-[140]：详情弹窗是 body 上的 z-[130]，菜单 portal 到 body 后得压过它。
   */
  const withResultMenu = (node: React.ReactElement) => (
    <ImageContextMenu
      saving={contextMenu.saving}
      downloading={contextMenu.downloading}
      copying={contextMenu.copying}
      saved={contextMenu.saved}
      onSave={contextMenu.handleSave}
      onDownload={contextMenu.handleDownload}
      onCopy={contextMenu.handleCopy}
      onSelectLibrary={selectLibrary}
      t={tr}
      // 设计台这边同一个落点叫「云端资源库」，不是 AI 助手的「相册」。
      labels={{
        save: en ? 'Save to cloud library' : '保存至云端资源库',
        saved: en ? 'Saved to cloud library' : '已保存至云端资源库',
        library: en ? 'Save to local library' : '保存至本地资源库',
        copy: en ? 'Copy image' : '复制图片',
      }}
      zIndexClass="z-[140]"
    >
      {node}
    </ImageContextMenu>
  )

  /** 点图放大 / 再点还原。放大的是「这一张」，弹窗本身不换。 */
  const toggleZoom = (url: string, alt: string) => {
    setZoomedImage(current => (current?.url === url ? null : { url, alt }))
  }

  const running = job.status === 'running'
  const [zh, english] = STATUS_TEXT[job.status]
  const statusText = en ? english : zh
  // 早期记录把生成通道（如「本地 AI 服务」）也写进了副标题，旧记录里仍存着它，
  // 这里在显示时统一抹掉；新记录本来就不再写这一段。
  const subtitle = job.subtitle.replace(/本地\s*AI\s*服务\s*·\s*/g, '').trim()

  // 卡片左上角徽标显示的是**生图类型**，不是台账里的 kind：文生图与图生图在台账里同为
  // 'generate'，早先按 kind 只能笼统写「AI 图片」，看不出这张图到底是怎么来的。
  const mode = job.request?.mode ?? SUBTITLE_MODE[subtitle.split(' · ')[0].trim()]
  const repaintLike = mode === 'repaint' || mode === 'library-edit' || (!mode && job.kind === 'repaint')
  const ModeIcon = repaintLike ? Wand2 : mode === 'image' ? ImageIcon : Sparkles
  // 类型认不出时退回原来那套按 kind 的泛称：宁可只说「AI 图片」，也不要瞎标一个具体类型。
  const modeText: [string, string] = mode
    ? MODE_TEXT[mode]
    : repaintLike
      ? ['AI 改图', 'AI edit']
      : ['AI 图片', 'AI image']

  // 输入图：目标图是要被改的那张底图 —— 本地通道存着发给 provider 的那份 data URL（一直
  // 可显示），云通道只有云图地址。图生图另有一张参考图，只提供风格 / 构图。
  //
  // 旧记录（这次语义调整之前建的）把唯一那张输入图存在 `reference` 里：那时它就是被改的
  // 底图，所以回落到它，老记录的「回看原图」不会突然消失。只有带新快照 `target` 的记录，
  // `reference` 才确实是那张风格参考图。
  const target = job.request?.target ?? job.request?.reference
  const targetUrl = target?.dataUrl || target?.previewUrl || ''
  const reference = job.request?.target ? job.request?.reference : undefined
  const referenceUrl = reference?.dataUrl || reference?.previewUrl || ''
  const inputCount = (target ? 1 : 0) + (reference ? 1 : 0)
  // 三档里那张底图的角色都一样：**要被按照提示词修改的那张**，所以标签统一。
  const targetLabel = en ? 'Target image' : '目标图'
  const referenceLabel = en ? 'Reference' : '参考图'
  // 当初那份蒙版：只有局部重绘的快照里有（资源库改图那条链路不写快照），而且要底图在 ——
  // 它得叠在当初那张底图上才有意义。
  const maskDataUrl = job.request?.maskDataUrl ?? ''
  const canShowMask = Boolean(maskDataUrl && targetUrl)
  // 生成用的模型：只存在参数快照里（自部署通道用户自选；MO云 由官网配置，快照里不写模型；
  // 没有快照的早期记录 / 资源库改图无从得知），所以有快照且有模型名才显示。
  const modelText = job.request?.model ?? ''
  const canRetry = Boolean(onRetry && job.request) && !running
  // 「修改」只要求有快照（回显参数），与这条任务跑没跑完无关：生成中的记录一样可以拿去改。
  const canEdit = Boolean(onEdit && job.request)

  /** 打开详情时先把叠层与放大态收回去：上一条记录留下的高亮 / 放大图，不该顺带出现在另一条记录上。 */
  const openDetail = () => {
    setShowMask(false)
    setZoomedImage(null)
    setOpen(true)
  }

  /** 关详情。放大态一并收掉：下次点开该是正常版式，而不是接着上一条的放大图。 */
  const closeDetail = () => {
    setZoomedImage(null)
    setOpen(false)
  }

  const created = new Intl.DateTimeFormat(en ? 'en-US' : 'zh-CN', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(job.createdAt))
  const detailTime = new Intl.DateTimeFormat(en ? 'en-US' : 'zh-CN', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(job.createdAt))

  // 用时：生成中按「现在 - 创建时刻」实时走（每秒跳一格），结束后按 store 在完成/失败/
  // 中断那一下打上的 updatedAt 收口 —— 那正是最后一次状态变更的时刻，差值即真实耗时。
  // 「已保存」的草稿没跑过，谈「用时」没有意义，整段留空（时间行与详情头都不出现它）。
  const showDuration = job.status !== 'saved'
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [running])
  const durationText = showDuration
    ? formatDuration((running ? now : job.updatedAt) - job.createdAt, en)
    : ''
  const durationLabel = showDuration ? (en ? durationText : `用时 ${durationText}`) : ''

  /**
   * 放大态里那张图。只有放大的是结果图时才挂右键菜单 —— 同一个抽屉里也能放大目标图 / 参考图，
   * 那两张不参与「保存结果图」，菜单里的「已保存」状态也会跟着串。
   */
  const renderZoomedImage = () => {
    if (!zoomedImage) return null
    const image = (
      <img
        src={zoomedImage.url}
        alt={zoomedImage.alt}
        className="max-h-[88vh] max-w-full cursor-zoom-out object-contain"
        title={en ? 'Click to restore' : '点击还原'}
        onClick={() => setZoomedImage(null)}
      />
    )
    return zoomedImage.url === job.imageUrl ? withResultMenu(image) : image
  }

  return (
    <>
      <div
        className="studio-card group relative flex flex-col overflow-hidden rounded-xl border"
        style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}
      >
        {/* 整块封面就是卡片舞台：内部还有绝对定位的类型 / 状态徽标，必须铺满 h-48。
            用 h-48 / p-0 / gap-0 / rounded-none / border-0 覆盖掉 Nova Button 的固定高度、
            内边距与描边；下边线仍由 .studio-card-stage 提供。 */}
        <Button
          type="button"
          variant="ghost"
          onClick={openDetail}
          className="studio-card-stage relative flex h-48 w-full items-center justify-center gap-0 overflow-hidden rounded-none border-0 p-0 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
          style={{ background: 'color-mix(in srgb, var(--muted) 40%, var(--card))' }}
        >
          {job.imageUrl ? (
            <img
              src={job.imageUrl}
              alt={job.title}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex flex-col items-center gap-2 text-muted-foreground">
              {running ? (
                <Loader2 size={24} className="animate-spin" strokeWidth={1.5} />
              ) : job.status === 'failed' ? (
                <ImageOff size={26} strokeWidth={1.3} />
              ) : (
                <ImageIcon size={26} strokeWidth={1.3} />
              )}
              <span className="max-w-40 truncate px-2 text-[11px]">
                {running ? job.stage || (en ? 'Generating…' : '正在生成…') : statusText}
              </span>
            </div>
          )}

          {/* 类型徽标：文生图 / 图生图 / 局部重绘（资源库那条改图链路显示为「AI 改图」） */}
          <div className="absolute left-2.5 top-2.5 flex items-center gap-1.5 rounded-md border border-border/50 bg-background/85 px-2 py-0.5 text-[10px] font-medium shadow-xs backdrop-blur-md">
            <ModeIcon size={11} className="text-primary" />
            <span>{en ? modeText[1] : modeText[0]}</span>
          </div>

          {/* 状态徽标 */}
          <div
            className={cn(
              'absolute right-2.5 top-2.5 flex items-center gap-1 rounded-md border border-border/50 bg-background/85 px-2 py-0.5 text-[10px] font-medium shadow-xs backdrop-blur-md',
              running && 'text-primary',
            )}
          >
            {running && <Loader2 size={10} className="animate-spin" />}
            {statusText}
          </div>
        </Button>

        {/* 底部信息栏：第一行是标题 + 悬停动作按钮，第二行时间独占整行 ——
            时间挤在标题旁边时会被右边的按钮压到换行。 */}
        <div
          className="border-t p-3.5"
          style={{ borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between gap-3">
            <Button variant="ghost" onClick={openDetail} className="h-auto min-w-0 flex-1 flex-col items-start justify-start gap-0 p-0 text-left hover:bg-transparent">
              <span className="block truncate text-sm font-semibold tracking-tight text-foreground transition-colors group-hover:text-primary">
                {job.title}
              </span>
            </Button>

          {canEdit && onEdit && (
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={(event) => {
                event.stopPropagation()
                onEdit(job)
              }}
              aria-label={en ? 'Edit' : '修改'}
              title={en ? 'Edit the parameters and generate again' : '修改参数后重新生成'}
              className="shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100"
            >
              <Pencil size={13} />
            </Button>
          )}

          {canRetry && onRetry && (
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={(event) => {
                event.stopPropagation()
                onRetry(job)
              }}
              aria-label={en ? 'Retry' : '重试'}
              title={en ? 'Retry' : '重试'}
              className="shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100"
            >
              <RefreshCw size={13} />
            </Button>
          )}

          {onDelete && (
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={(event) => {
                event.stopPropagation()
                onDelete(job)
              }}
              aria-label={en ? 'Delete record' : '删除记录'}
              title={en ? 'Delete record' : '删除记录'}
              className="shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-destructive/10 hover:text-destructive"
            >
              <Trash2 size={13} />
            </Button>
          )}
          </div>

          <span className="mt-1.5 flex items-center gap-1 text-[11px] text-muted-foreground tabular-nums whitespace-nowrap">
            <Clock size={11} className="shrink-0" />
            <span>{created}</span>
            {durationLabel && (
              <>
                <span>·</span>
                <span>{durationLabel}</span>
              </>
            )}
          </span>
        </div>
      </div>

      {/* 放大态与正常详情共用同一次「打开」：放大时把正常版式整块换成一张图，而不是压在它上面——
          两者只差一个遮罩透明度，叠在一起会透出下面的弹窗。 */}
      <Dialog open={open} onOpenChange={(next) => { if (!next) closeDetail() }}>
        <DialogContent scrollable={!zoomedImage}
          showCloseButton={false}
          // 层级沿用原来的 z-[130]（放在 cn() 末尾）：右键菜单与「保存至本地资源库」都以 z-[140] 压过它。
          // 放大态与正常详情共用这一个弹窗 —— 放大时整块内容换成一张图，而不是压在它上面。
          className={cn(
            'z-[130] w-full sm:max-w-6xl gap-0',
            zoomedImage
              ? 'flex max-h-[92vh] items-center justify-center overflow-hidden p-2'
              : 'flex max-h-[90vh] flex-col overflow-auto p-5',
          )}

        >
          {zoomedImage ? (
            <>
              {/* 放大态没有可见标题：标题只留给读屏，弹窗里就这一张图。 */}
              <DialogTitle className="sr-only">{zoomedImage.alt}</DialogTitle>
              {renderZoomedImage()}
            </>
          ) : (
            <>
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <DialogTitle className="truncate">{job.title}</DialogTitle>
                <DialogDescription className="mt-1 text-muted-foreground">
                  {[subtitle, detailTime, durationLabel].filter(Boolean).join(' · ')}
                </DialogDescription>
              </div>
              <DialogClose asChild>
                <Button variant="outline" size="icon-sm" aria-label={en ? 'Close' : '关闭'} className="shrink-0 text-muted-foreground">
                  <X size={13} />
                </Button>
              </DialogClose>
            </div>

            {/* 有输入图的记录并排展示「输入图 / AI 生成图」：这条图是从哪张图来的，一眼可见。
                图生图最多有两张输入（目标图 + 只提供风格的参考图），所以最宽时排成三格。 */}
            <div
              className={cn(
                'mt-4 grid gap-3',
                inputCount > 1 ? 'sm:grid-cols-2 lg:grid-cols-3' : inputCount === 1 && 'sm:grid-cols-2',
              )}
            >
              {target && (
                <figure className="group/src m-0">
                  <figcaption className="truncate text-[11px] font-medium">
                    {targetLabel}
                    {target.label ? ` · ${target.label}` : ''}
                  </figcaption>
                  <div
                    className={cn(cellClass, 'mt-1.5')}
                    style={{ borderColor: 'var(--border)' }}
                  >
                    {/* 目标图与「重绘区域」叠层共用同一个盒子（后者 absolute inset-0），
                        因此两层走同一套 contain 规则，逐像素重合。
                        「点图放大」也挂在图片上，但那张铺满的按钮盖在上面时，这一次点击归按钮
                        （切重绘区域）—— 有蒙版可看时先看蒙版，没蒙版时才是放大。 */}
                    <div className="relative">
                      <img
                        src={targetUrl}
                        alt={target.label || targetLabel}
                        className="block max-h-[55vh] max-w-full cursor-zoom-in object-contain"
                        title={en ? 'Click to fill the dialog' : '点击放大到整个弹窗'}
                        onClick={() => toggleZoom(targetUrl, target.label || targetLabel)}
                      />
                      {canShowMask && showMask && <RepaintRegionOverlay maskDataUrl={maskDataUrl} />}
                      {canShowMask && (
                        // 铺满整张图的透明点击层：几何（inset-0 铺满、图标贴右上）仍由这里决定，
                        // Nova Button 只提供交互 / 焦点样式，所以尺寸类必须覆盖掉。
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => setShowMask(value => !value)}
                          aria-pressed={showMask}
                          aria-label={en ? 'Toggle repainted area' : '切换显示重绘区域'}
                          title={en ? 'Show the area painted for inpainting' : '显示当初局部重绘的区域'}
                          className={cn(
                            'absolute inset-0 h-auto w-auto items-start justify-end rounded-none bg-transparent p-1.5 hover:bg-transparent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
                            showMask ? 'cursor-zoom-out' : 'cursor-zoom-in',
                          )}
                        >
                          {/* 标签平时藏在图片上方，悬停才浮出来：原图本身不能被一行常驻控件压住；
                              切到显示状态后钉住并转成高亮色，用来回答「现在看到的是哪一层」。 */}
                          <span
                            className={cn(
                              'flex items-center gap-1 rounded-md border border-border/50 bg-background/85 px-2 py-0.5 text-[10px] font-medium shadow-xs backdrop-blur-md transition-opacity',
                              showMask ? 'text-primary' : 'opacity-0 group-hover/src:opacity-100',
                            )}
                          >
                            <Eye size={11} />
                            {en ? 'Repainted area' : '重绘区域'}
                          </span>
                        </Button>
                      )}
                    </div>
                  </div>
                </figure>
              )}

              {reference && (
                <figure className="m-0">
                  <figcaption className="truncate text-[11px] font-medium">
                    {referenceLabel}
                    {reference.label ? ` · ${reference.label}` : ''}
                  </figcaption>
                  <div
                    className={cn(cellClass, 'mt-1.5')}
                    style={{ borderColor: 'var(--border)' }}
                  >
                    {/* 参考图不参与改图，只提供风格 / 构图，所以它没有蒙版叠层 ——
                        也正因为没有叠层，这里的点击可以放心地拿来做「放大看图」。 */}
                    <img
                      src={referenceUrl}
                      alt={reference.label || referenceLabel}
                      className="block max-h-[55vh] max-w-full cursor-zoom-in object-contain"
                      title={en ? 'Click to fill the dialog' : '点击放大到整个弹窗'}
                      onClick={() => toggleZoom(referenceUrl, reference.label || referenceLabel)}
                    />
                  </div>
                </figure>
              )}

              <figure className="m-0">
                {/* 模型名跟在「AI 生成图」标题后面：纯文生图（没有输入图格子）也有模型可看。 */}
                {(inputCount > 0 || modelText) && (
                  <figcaption className="truncate text-[11px] font-medium">
                    {en ? 'AI generated' : 'AI 生成图'}
                    {modelText ? ` · ${modelText}` : ''}
                  </figcaption>
                )}
                <div
                  className={cn(cellClass, inputCount > 0 ? 'mt-1.5' : 'mt-0')}
                  style={{ borderColor: 'var(--border)' }}
                >
                  {job.imageUrl ? (
                    withResultMenu(
                      <img
                        src={job.imageUrl}
                        alt={job.title}
                        className="max-h-[55vh] max-w-full cursor-zoom-in object-contain"
                        title={en ? 'Click to fill the dialog' : '点击放大到整个弹窗'}
                        onClick={() => toggleZoom(job.imageUrl, job.title)}
                      />,
                    )
                  ) : (
                    <div className="flex flex-col items-center gap-2 px-6 py-10 text-center text-xs" style={{ color: 'var(--muted-foreground)' }}>
                      {/* 草稿没跑过也谈不上失败，用与卡片封面一致的「图」占位，不用 ImageOff。 */}
                      {running
                        ? <Loader2 size={20} className="animate-spin" />
                        : job.status === 'saved'
                          ? <ImageIcon size={20} strokeWidth={1.3} />
                          : <ImageOff size={20} />}
                      <span>{running ? job.stage || (en ? 'Generating…' : '正在生成…') : statusText}</span>
                      {!running && job.error && <span className="text-[11px]">{job.error}</span>}
                    </div>
                  )}
                </div>
              </figure>
            </div>

            <p className="mt-4 text-[11px] font-medium">{en ? 'Prompt' : '提示词'}</p>
            <ScrollArea
              className="mt-1.5 max-h-56 whitespace-pre-wrap break-words rounded-md border text-[11px] leading-5" contentClassName="p-3" orientation="both" contentAs="pre"
              style={{ borderColor: 'var(--border)' }}
            >
              {job.prompt}
            </ScrollArea>

            <div className="mt-4 flex items-center gap-2">
              {canEdit && onEdit && (
                <Button
                  variant="outline"
                  onClick={() => {
                    onEdit(job)
                    closeDetail()
                  }}
                  className="gap-1.5 text-xs"
                >
                  <Pencil size={12} />
                  {en ? 'Edit' : '修改'}
                </Button>
              )}

              {canRetry && onRetry && (
                <Button
                  variant="outline"
                  onClick={() => {
                    onRetry(job)
                    closeDetail()
                  }}
                  className="gap-1.5 text-xs"
                >
                  <RefreshCw size={12} />
                  {en ? 'Retry' : '重试'}
                </Button>
              )}

              {onDelete && (
                <Button
                  variant="outline"
                  onClick={() => {
                    onDelete(job)
                    closeDetail()
                  }}
                  className="gap-1.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                >
                  <Trash2 size={12} />
                  {en ? 'Delete record' : '删除记录'}
                </Button>
              )}
            </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* 「保存至本地资源库」对话框：Nova Dialog 自带 portal 到 body，层级仍取 z-[140] 压过详情弹窗。 */}
      {libraryDialogUrl && (
        <LocalLibrarySaveDialog
          imageUrl={libraryDialogUrl}
          t={tr}
          onClose={() => setLibraryDialogUrl('')}
          onSaved={() => setLibraryDialogUrl('')}
          zIndexClass="z-[140]"
        />
      )}
    </>
  )
}
