import { ScrollArea } from '@/components/ui/scroll-area'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Image as ImageIcon, Loader2, Wand2, X } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Slider } from '@/components/ui/slider'
import { Textarea } from '@/components/ui/textarea'
import { Toggle } from '@/components/ui/toggle'
import { useLightboxBoundedScope } from '@/components/ui/browse-area'
import { lightboxBoundedZClass } from '@/lib/ui/overlay-layers'
import { usePreferences } from '@/store/preferences'
import { useAiImageJobs } from '@/store/ai-image-jobs'
import { localLibraryCopy } from '@/features/library/local/copy'
import type { LocalLibraryStringKey } from '@/features/library/local/copy'
import { photoAssetSrc } from '@/lib/photo/asset-src'
import {
  REPAINT_IMAGE_SIZES,
  REPAINT_PROMPT_MAX_LENGTH,
  REPAINT_STYLE_PRESETS,
  composeRepaintPrompt,
  recommendRepaintSize,
} from '@/lib/photo-repaint/core'
import type { RepaintImageSize } from '@/lib/photo-repaint/core'
import {
  generateRepaintImage,
  listCloudImageDerivations,
  loadRepaintImageModels,
  repaintModelsEditable,
} from '@/lib/photo-repaint/client'
import type { RepaintModelSelection } from '@/lib/photo-repaint/client'
import type { CloudImageDerivation } from '@/lib/official/cloud'
import type { Photo } from '@/types/index'

/** 风格预设的作者可见名称；未知 id 直接跳过，不渲染空按钮。 */
const STYLE_LABEL_KEYS: Record<string, LocalLibraryStringKey> = {
  natural: 'repaintStyleNatural',
  portrait: 'repaintStylePortrait',
  film: 'repaintStyleFilm',
  anime: 'repaintStyleAnime',
  watercolor: 'repaintStyleWatercolor',
  cyberpunk: 'repaintStyleCyberpunk',
}

const SIZE_LABEL_KEYS: Record<RepaintImageSize, LocalLibraryStringKey> = {
  '1024x1024': 'repaintSizeSquare',
  '1024x1792': 'repaintSizePortrait',
  '1792x1024': 'repaintSizeLandscape',
}

/** 满屏面板里的表单控件：描边、底色与文字都走主题 token，跟随浅色/深色主题。 */
const DARK_CONTROL =
  'h-8 rounded-md border-border bg-muted px-2 py-1.5 text-[11px] text-foreground'

/** 风格 chip：选中时主色描边 + 主色淡底（原来是 promptStyle 拼字符串）。 */
const STYLE_CHIP = 'h-7 rounded-md border-border bg-muted px-2 text-[11px] text-foreground hover:bg-foreground/10'

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause ?? '')
}

function formatRepaintTime(value: string): string {
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return ''
  return parsed.toLocaleString()
}

interface Props {
  photo: Photo
  onClose: () => void
  /**
   * 官网已把产物落成新的云图：宿主把它并入网格并选中，用户关掉面板即可看到。
   * 传 `CloudImageItem` 而非 `Photo` 是因为它带 `cloudScope`（渲染云图必须）。
   */
  onDerived: (image: CloudImageDerivation['image']) => void
  onUnauthorized?: (error?: unknown) => void
}

/**
 * MO云 云端资源库的 AI 改图面板。
 *
 * 与本地资源库的 `LocalAssetRepaint.tsx` 是**同一套交互**（风格 / 尺寸 / 并排或叠加
 * 对比 / 改图历史），差别只在链路与落点：
 * - 链路：`generateRepaintImage` 内部按云服务分派到官网 `POST /api/ai/image-edits`，
 *   参考图只传照片 id（官网自己从对象存储取字节），因此这里**不读参考图 data URL**；
 * - 落点：产物由官网直接落成一张新的云图（计入配额）并写派生关系，所以没有
 *   「保存到资源库」这一步，生成成功即已入库；
 * - 模型：由站点管理员在官网后台配置，桌面端不可选（选择器只显示一个只读项）。
 */
export function CloudAssetRepaint({ photo, onClose, onDerived, onUnauthorized }: Props) {
  // 与大图浏览、裁剪编辑器同一个占位范围（设置 → 资源库 → 个性化）。这里的渲染位置
  // 由这条设置决定（满窗 portal 到 body、收进时留在浏览区里），所以没法拿自己的根节点
  // 当探针，交给 hook 去判断「当前文档里有没有看得见的浏览区」。
  const bounded = useLightboxBoundedScope()
  const language = usePreferences((state) => state.language)
  const copy = localLibraryCopy[language]
  const [models, setModels] = useState<RepaintModelSelection>({ options: [], selected: '' })
  const [modelsError, setModelsError] = useState('')
  const [loadingModels, setLoadingModels] = useState(true)
  const [instruction, setInstruction] = useState('')
  const [styleId, setStyleId] = useState<string | null>(null)
  const [imageSize, setImageSize] = useState<RepaintImageSize>(() => recommendRepaintSize(photo.width, photo.height))
  const [generating, setGenerating] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  /** 生成结果的展示地址（云通道鉴权地址）。 */
  const [resultUrl, setResultUrl] = useState('')
  const [history, setHistory] = useState<CloudImageDerivation[]>([])
  const [historyError, setHistoryError] = useState('')
  /** 前后对比：并排看细节，叠加滑块看同一点的变化。两者共用同一个已生成结果。 */
  const [compareMode, setCompareMode] = useState<'side' | 'overlay'>('side')
  const [overlayPercent, setOverlayPercent] = useState(50)
  const abortRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)
  // 记录写进全局台账：关掉面板或离开这一页，生成仍在后台跑，结果在「我的作品 → AI图片」里。
  const startAiImageJob = useAiImageJobs((state) => state.start)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      // 只标记卸载，不再主动 abort：任务归 store 所有，关面板不该杀死它。
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    setLoadingModels(true)
    void loadRepaintImageModels('cloud')
      .then((selection) => { if (!cancelled) setModels(selection) })
      .catch((cause) => { if (!cancelled) setModelsError(errorMessage(cause) || copy.repaintModelLoadFailed) })
      .finally(() => { if (!cancelled) setLoadingModels(false) })
    return () => { cancelled = true }
  }, [copy.repaintModelLoadFailed])

  const loadHistory = useCallback(async () => {
    try {
      const items = await listCloudImageDerivations(photo.id)
      if (mountedRef.current) { setHistory(items); setHistoryError('') }
    } catch (cause) {
      if (mountedRef.current) setHistoryError(errorMessage(cause) || copy.repaintHistoryFailed)
    }
  }, [copy.repaintHistoryFailed, photo.id])

  useEffect(() => { void loadHistory() }, [loadHistory])

  const stylePresets = useMemo(
    () => REPAINT_STYLE_PRESETS.filter((preset) => STYLE_LABEL_KEYS[preset.id]),
    [],
  )
  const promptLength = useMemo(() => composeRepaintPrompt(instruction, styleId).length, [instruction, styleId])
  const modelsEditable = repaintModelsEditable('cloud')
  const canGenerate = !generating && !loadingModels && Boolean(models.selected) && (Boolean(instruction.trim()) || Boolean(styleId))
  /** 叠加对比的定框比例；宽高缺失时退回方形，避免整块被拉成无意义的细条。 */
  const assetAspectRatio = photo.width > 0 && photo.height > 0 ? photo.width / photo.height : 1

  const startGenerate = () => {
    if (generating) return
    if (!models.selected) { setError(copy.repaintNoModel); return }
    if (!instruction.trim() && !styleId) { setError(copy.repaintInstructionRequired); return }
    if (promptLength > REPAINT_PROMPT_MAX_LENGTH) { setError(copy.repaintInstructionTooLong); return }

    setGenerating(true)
    setError('')
    setStatus(copy.repaintGenerating)
    const controller = new AbortController()
    abortRef.current = controller
    startAiImageJob({
      kind: 'repaint',
      title: photo.title || photo.id,
      prompt: composeRepaintPrompt(instruction, styleId),
      subtitle: `${copy.repaintImage} · ${photo.title || photo.id}`,
      run: async ({ onStatus, signal }) => {
        // 面板上的取消按钮走本地的 controller，台账里的 cancel/remove 走 store 的
        // signal —— 桥一下，两边都能真正中断这次请求。
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
        signal.addEventListener('abort', () => controller.abort(), { once: true })
        try {
          onStatus(copy.repaintGenerating)
          const generation = await generateRepaintImage({
            channel: 'cloud',
            // MO云 不需要参考图 data URL（官网按 id 自取字节），给一个空对象占位。
            reference: { dataUrl: '', mimeType: '', byteSize: 0, transcoded: false },
            instruction,
            styleId,
            imageSize,
            imageModel: models.selected,
            cloudSourceImageId: photo.id,
            signal: controller.signal,
            onStatus: (next) => {
              const text = next || copy.repaintGenerating
              if (mountedRef.current) setStatus(text)
              onStatus(text)
            },
          })
          if (mountedRef.current) {
            setResultUrl(generation.imageUrl)
            setCompareMode('side')
          }
          if (generation.cloudImage) {
            // 官网已把产物落成新云图：立刻并入网格并选中，用户关掉面板就能看到它。
            onDerived(generation.cloudImage)
            toast.success(copy.repaintCloudSaved)
            void loadHistory()
          }
          return { imageUrl: generation.imageUrl }
        } catch (cause) {
          if ((cause as { name?: string } | null)?.name !== 'AbortError' && mountedRef.current) {
            setError(errorMessage(cause) || copy.repaintGenerateFailed)
            onUnauthorized?.(cause)
          }
          throw cause
        } finally {
          if (mountedRef.current) {
            setGenerating(false)
            setStatus('')
          }
        }
      },
    })
  }

  return (
    // 满视口的底用不透明的主题底色，不用带透明度的遮罩：窗口是 Translucent + Acrylic，
    // 那点透明度会让整窗每一帧都和背后模糊桌面重合成一次（同 PhotoPreviewFrame 的注释）。
    // Dialog 接管焦点陷阱、层叠与 Esc 关闭。占位范围跟大图浏览走：满窗时与大图浏览一样
    // 上沿让出标题栏（top-9）；收进浏览区时 absolute 铺满那一列。两种情况下都压在预览浮层之上。
    <Dialog open onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        // 收进浏览区时不挂 Portal：内容留在这块定位祖先里，bsolute inset-0 才落在
        // 浏览区那一列；遮罩也跟着收进去（满窗模式下两者都铺满整个应用窗口）。
        portal={!bounded}
        overlayClassName={bounded ? 'absolute inset-0' : undefined}
        className={cn('flex w-full sm:max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none bg-background p-0 text-foreground ring-0 border-0 shadow-none',
          bounded ? `absolute inset-0 ${lightboxBoundedZClass}` : 'fixed inset-x-0 bottom-0 top-9 z-[75]')}
      >
        {/* 顶栏与大图浏览、裁剪视图同一套规范：图标 + 主行 + 次行，动作区靠右，
            图标按钮 icon-sm、关闭永远在最后。 */}
        <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border px-4">
          <div className="flex min-w-0 items-center gap-3">
            <Wand2 size={17} className="shrink-0 text-muted-foreground" />
            <div className="min-w-0">
              <DialogTitle className="truncate text-sm font-medium">{copy.repaintImage}</DialogTitle>
              <div className="truncate text-[10px] text-muted-foreground">{photo.title || photo.id}</div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="unstyled"
              size="icon-sm"
              onClick={onClose}
              title={copy.repaintExit}
              aria-label={copy.repaintExit}
              className="hover:bg-foreground/10 hover:text-foreground"
            >
              <X className="size-[19px]" />
            </Button>
          </div>
        </header>

        <div className="flex min-h-0 flex-1">
          <main className="flex min-w-0 flex-1 flex-col">
            {resultUrl && (
              <div className="flex shrink-0 items-center gap-1.5 border-b border-border px-3 py-1.5">
                {([['side', copy.repaintCompareSide], ['overlay', copy.repaintCompareOverlay]] as const).map(([mode, label]) => (
                  <Toggle
                    key={mode}
                    size="sm"
                    pressed={compareMode === mode}
                    onPressedChange={() => setCompareMode(mode)}
                    className={cn(
                      'h-6 rounded-md px-2.5 text-[11px]',
                      compareMode === mode
                        ? 'bg-foreground/15 text-foreground hover:bg-foreground/20'
                        : 'text-muted-foreground hover:bg-foreground/10 hover:text-foreground',
                    )}
                  >
                    {label}
                  </Toggle>
                ))}
                {compareMode === 'overlay' && (
                  <div className="ml-2 flex items-center gap-2 text-[10px] text-muted-foreground">
                    <span>{copy.repaintOriginal}</span>
                    <Slider
                      min={0}
                      max={100}
                      value={[overlayPercent]}
                      onValueChange={(next) => setOverlayPercent(next[0] ?? 50)}
                      aria-label={copy.repaintCompareHint}
                      className="w-40"
                    />
                    <span>{copy.repaintResult}</span>
                  </div>
                )}
              </div>
            )}

            {compareMode === 'overlay' && resultUrl ? (
              // 叠加：外层按原图比例定框，两张图都 object-contain 铺满同一个框，滑块裁掉
              // 结果的左半 —— 左侧是原图、右侧是结果。共用同一个已生成结果，不重复请求。
              <div className="grid min-h-0 flex-1 place-items-center p-3">
                <div className="relative h-full max-w-full" style={{ aspectRatio: String(assetAspectRatio) }}>
                  <img src={photoAssetSrc(photo)} alt={copy.repaintOriginal} className="absolute inset-0 h-full w-full object-contain" />
                  <img src={resultUrl} alt={copy.repaintResult} className="absolute inset-0 h-full w-full object-contain" style={{ clipPath: `inset(0 0 0 ${100 - overlayPercent}%)` }} />
                </div>
              </div>
            ) : (
              <div className="grid min-h-0 flex-1 grid-cols-2 gap-px bg-border">
                <figure className="flex min-h-0 flex-col bg-background">
                  <figcaption className="shrink-0 px-3 py-2 text-[10px] tracking-wide text-muted-foreground uppercase">{copy.repaintOriginal}</figcaption>
                  <div className="flex min-h-0 flex-1 items-center justify-center p-3">
                    <img src={photoAssetSrc(photo)} alt={photo.title || photo.id} className="max-h-full max-w-full object-contain" />
                  </div>
                </figure>
                <figure className="flex min-h-0 flex-col bg-background">
                  <figcaption className="shrink-0 px-3 py-2 text-[10px] tracking-wide text-muted-foreground uppercase">{copy.repaintResult}</figcaption>
                  <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-3 text-center">
                    {resultUrl ? (
                      <img src={resultUrl} alt={copy.repaintResult} className="max-h-full min-h-0 max-w-full object-contain" />
                    ) : generating ? (
                      <>
                        <Loader2 className="size-5 animate-spin text-muted-foreground" />
                        <p className="text-xs text-muted-foreground">{status || copy.repaintGenerating}</p>
                      </>
                    ) : (
                      <>
                        <ImageIcon className="size-5 text-foreground/25" />
                        <p className="text-xs text-muted-foreground">{copy.repaintEmpty}</p>
                        <p className="max-w-xs text-[11px] text-muted-foreground/70">{copy.repaintCloudEmptyHint}</p>
                      </>
                    )}
                  </div>
                </figure>
              </div>
            )}

            {/* 进度只在图片区域显示（转圈 + 状态文案）；这里不再重复一遍，
                只留失败原因与生成后的落库说明。 */}
            <div className="flex min-h-[42px] shrink-0 items-center gap-3 border-t border-border px-4 py-2">
              {error ? (
                <p className="text-xs text-red-400">{error}</p>
              ) : resultUrl ? (
                <p className="text-[11px] text-muted-foreground">{copy.repaintCloudResultHint}</p>
              ) : null}
            </div>
          </main>

          <aside className="flex w-[360px] shrink-0 flex-col border-l border-border">
            <ScrollArea className="min-h-0 flex-1" contentClassName="flex flex-col gap-4 p-4">
              <div className="flex flex-col gap-1.5">
                <span className="text-[11px] font-medium text-muted-foreground">{copy.repaintInstruction}</span>
                <Textarea
                  value={instruction}
                  onChange={(event) => setInstruction(event.target.value)}
                  disabled={generating}
                  rows={4}
                  placeholder={copy.repaintInstructionPlaceholder}
                  className="resize-none rounded-md border-border bg-muted px-2.5 py-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:border-ring dark:bg-muted"
                />
                {promptLength > REPAINT_PROMPT_MAX_LENGTH && <span className="text-[10px] text-red-400">{copy.repaintInstructionTooLong}</span>}
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-[11px] font-medium text-muted-foreground">{copy.repaintStyle}</span>
                <div className="flex flex-wrap gap-1.5">
                  <Toggle
                    size="sm"
                    disabled={generating}
                    pressed={styleId === null}
                    onPressedChange={() => setStyleId(null)}
                    className={cn(
                      STYLE_CHIP,
                      styleId === null && 'border-primary/60 bg-primary/15 text-foreground hover:bg-primary/20',
                    )}
                  >
                    {copy.repaintStyleNone}
                  </Toggle>
                  {stylePresets.map((preset) => (
                    <Toggle
                      key={preset.id}
                      size="sm"
                      disabled={generating}
                      pressed={styleId === preset.id}
                      onPressedChange={() => setStyleId(preset.id)}
                      className={cn(
                        STYLE_CHIP,
                        styleId === preset.id && 'border-primary/60 bg-primary/15 text-foreground hover:bg-primary/20',
                      )}
                    >
                      {copy[STYLE_LABEL_KEYS[preset.id]]}
                    </Toggle>
                  ))}
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-[11px] font-medium text-muted-foreground">{copy.repaintModel}</span>
                {modelsEditable ? (
                  <Select
                    value={models.selected || undefined}
                    onValueChange={(value) => setModels((current) => ({ ...current, selected: value }))}
                    disabled={generating || loadingModels || models.options.length === 0}
                  >
                    <SelectTrigger size="sm" className={cn(DARK_CONTROL, 'w-full')}>
                      <SelectValue placeholder={copy.repaintNoModel} />
                    </SelectTrigger>
                    <SelectContent>
                      {models.options.map((option) => (
                        <SelectItem key={option.id} value={option.id}>
                          {option.label || option.id}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <p className="rounded-md border border-border bg-muted px-2.5 py-2 text-[11px] text-muted-foreground">{copy.repaintCloudModelHint}</p>
                )}
                {modelsError && <span className="text-[10px] text-red-400">{modelsError}</span>}
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-[11px] font-medium text-muted-foreground">{copy.repaintSize}</span>
                <Select
                  value={imageSize}
                  onValueChange={(value) => setImageSize(value as RepaintImageSize)}
                  disabled={generating}
                >
                  <SelectTrigger size="sm" className={cn(DARK_CONTROL, 'w-full')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {REPAINT_IMAGE_SIZES.map((size) => (
                      <SelectItem key={size} value={size}>
                        {copy[SIZE_LABEL_KEYS[size]]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex items-center gap-2">
                <Button
                  onClick={() => void startGenerate()}
                  disabled={!canGenerate}
                  className="flex-1 bg-primary text-xs font-medium text-primary-foreground"
                >
                  {generating && <Loader2 className="size-3 animate-spin" />}
                  {resultUrl ? copy.repaintRegenerate : copy.repaintGenerate}
                </Button>
                {generating && (
                  <Button
                    variant="outline"
                    onClick={() => abortRef.current?.abort()}
                    className="border-border bg-transparent text-xs text-foreground hover:bg-foreground/10 hover:text-foreground"
                  >
                    {copy.repaintCancelGenerate}
                  </Button>
                )}
              </div>

              <p className="text-[10px] leading-4 text-muted-foreground/70">{copy.repaintCloudCostHint}</p>

              <div className="flex min-h-0 flex-col gap-2 border-t border-border pt-3">
                <span className="text-[11px] font-medium text-muted-foreground">{copy.repaintHistory}</span>
                {historyError ? (
                  <p className="text-[10px] text-red-400">{historyError}</p>
                ) : history.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground/70">{copy.repaintHistoryEmpty}</p>
                ) : (
                  <ul className="flex flex-col gap-2">
                    {history.map((item) => (
                      <li key={item.id} className="flex items-center gap-2 rounded-md border border-border bg-muted p-2">
                        <img src={item.image.url} alt={item.image.fileName} className="h-10 w-10 shrink-0 rounded object-cover" />
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate text-[11px] text-foreground">{item.image.fileName || item.image.id}</span>
                          <span className="truncate text-[10px] text-muted-foreground">{item.prompt || item.kind}</span>
                          <span className="text-[10px] text-muted-foreground/60">{formatRepaintTime(item.createdAt)}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </ScrollArea>
          </aside>
        </div>
      </DialogContent>
    </Dialog>
  )
}
