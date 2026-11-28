import { ScrollArea } from '@/components/ui/scroll-area'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Image as ImageIcon, Loader2, Settings2, Wand2, X } from 'lucide-react'
import { toast } from 'sonner'
import { LocalLibrarySaveDialog } from '@/components/ai/image/LibrarySaveDialog'
import { Button } from '@/components/ui/button'
import { useLightboxBoundedScope } from '@/components/ui/browse-area'
import { lightboxBoundedZClass } from '@/lib/ui/overlay-layers'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Slider } from '@/components/ui/slider'
import { Textarea } from '@/components/ui/textarea'
import { useNavigate } from 'react-router-dom'
import { useSettingsNav } from '@/store/preferences'
import { useAiImageJobs } from '@/store/ai-image-jobs'
import {
  REPAINT_IMAGE_SIZES,
  REPAINT_PROMPT_MAX_LENGTH,
  REPAINT_STYLE_PRESETS,
  composeRepaintPrompt,
  recommendRepaintSize,
} from '@/lib/photo-repaint/core'
import type { RepaintImageSize } from '@/lib/photo-repaint/core'
import { generateRepaintImage, loadRepaintImageModels, readRepaintReference } from '@/lib/photo-repaint/client'
import type { RepaintGeneration, RepaintModelSelection, RepaintReference } from '@/lib/photo-repaint/client'
import type { AssetDerivationsDTO, RepaintResultDTO } from '@/../bindings/mo-gallery-desktop/local_library/models'
import { localLibraryApi, parseLocalLibraryError } from '@/features/library/local/api'
import type { LocalLibraryCopy, LocalLibraryStringKey } from '@/features/library/local/copy'
import type { LocalAsset, RegisterRepaintInput } from '@/features/library/local/types'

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

function isAbortError(cause: unknown): boolean {
  return typeof cause === 'object' && cause !== null && (cause as { name?: string }).name === 'AbortError'
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause ?? '')
}

function formatRepaintTime(value: string): string {
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return ''
  return parsed.toLocaleString()
}

interface Props {
  asset: LocalAsset
  copy: LocalLibraryCopy
  /** 全局文案（共享的另存对话框用的是 admin.* 命名空间，不在本地资源库 copy 里）。 */
  t: (key: string) => string
  onClose: () => void
  /** 改图结果登记成功：宿主刷新网格与快照，并可选中新资产。 */
  onDerived: (result: RepaintResultDTO) => void
}

/**
 * AI 改图面板：把当前照片交给图像模型重绘，结果作为**新资产**登记进资源库，
 * 并保留「来自哪张原图」的派生关系。
 *
 * 与原图并存，不覆盖：所以这里没有裁剪编辑器那套保存方式对话框，主操作只有一个
 * 「保存到资源库」；想放到别的文件夹是额外的另存动作（复用共享的另存对话框，
 * 那条路径不记录派生关系，仅作导出）。
 */
export function LocalAssetRepaint({ asset, copy, t, onClose, onDerived }: Props) {
  // 与大图浏览、裁剪编辑器同一个占位范围（设置 → 资源库 → 个性化）。
  const frameRef = useRef<HTMLDivElement>(null)
  const bounded = useLightboxBoundedScope(frameRef)
  // 「前往设置」落到主窗口内的设置页，并切到模型配置标签：这里缺的就是图像模型
  const navigate = useNavigate()
  const setSettingsTab = useSettingsNav((state) => state.setTab)
  const [models, setModels] = useState<RepaintModelSelection>({ options: [], selected: '' })
  const [modelsError, setModelsError] = useState('')
  const [loadingModels, setLoadingModels] = useState(true)
  const [instruction, setInstruction] = useState('')
  const [styleId, setStyleId] = useState<string | null>(null)
  const [imageSize, setImageSize] = useState<RepaintImageSize>(() => recommendRepaintSize(asset.width, asset.height))
  const [generating, setGenerating] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [generated, setGenerated] = useState<RepaintGeneration | null>(null)
  const [saved, setSaved] = useState<RepaintResultDTO | null>(null)
  const [saving, setSaving] = useState(false)
  const [derivations, setDerivations] = useState<AssetDerivationsDTO | null>(null)
  const [derivationsError, setDerivationsError] = useState('')
  const [exportOpen, setExportOpen] = useState(false)
  /** 前后对比：并排看细节，叠加滑块看同一点的变化。两者共用同一个已生成结果。 */
  const [compareMode, setCompareMode] = useState<'side' | 'overlay'>('side')
  const [overlayPercent, setOverlayPercent] = useState(50)
  const referenceRef = useRef<RepaintReference | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)
  // 记录写进全局台账：关掉面板或离开这一页，生成仍在后台跑，结果在「我的作品 → AI图片」里。
  const startAiImageJob = useAiImageJobs((state) => state.start)
  const cancelAiImageJob = useAiImageJobs((state) => state.cancel)
  const [jobId, setJobId] = useState('')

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
    void loadRepaintImageModels('local')
      .then((selection) => { if (!cancelled) setModels(selection) })
      .catch((cause) => { if (!cancelled) setModelsError(errorMessage(cause) || copy.repaintModelLoadFailed) })
      .finally(() => { if (!cancelled) setLoadingModels(false) })
    return () => { cancelled = true }
  }, [copy.repaintModelLoadFailed])

  const loadDerivations = useCallback(async () => {
    try {
      const result = await localLibraryApi.listAssetDerivations(asset.id)
      if (mountedRef.current) setDerivations(result)
    } catch (cause) {
      if (mountedRef.current) setDerivationsError(errorMessage(cause) || copy.repaintHistoryFailed)
    }
  }, [asset.id, copy.repaintHistoryFailed])

  useEffect(() => { void loadDerivations() }, [loadDerivations])

  const stylePresets = useMemo(
    () => REPAINT_STYLE_PRESETS.filter((preset) => STYLE_LABEL_KEYS[preset.id]),
    [],
  )
  const promptLength = useMemo(() => composeRepaintPrompt(instruction, styleId).length, [instruction, styleId])
  const history = derivations?.items ?? []
  /** 叠加对比的定框比例；宽高缺失时退回方形，避免整块被拉成无意义的细条。 */
  const assetAspectRatio = asset.width > 0 && asset.height > 0 ? asset.width / asset.height : 1
  const canGenerate = !generating && !loadingModels && Boolean(models.selected) && (Boolean(instruction.trim()) || Boolean(styleId))

  const startGenerate = () => {
    if (generating) return
    if (!models.selected) { setError(copy.repaintNoModel); return }
    if (!instruction.trim() && !styleId) { setError(copy.repaintInstructionRequired); return }
    if (promptLength > REPAINT_PROMPT_MAX_LENGTH) { setError(copy.repaintInstructionTooLong); return }

    setGenerating(true)
    setError('')
    setSaved(null)
    const controller = new AbortController()
    abortRef.current = controller
    const activeJobId = startAiImageJob({
      kind: 'repaint',
      title: asset.displayTitle || asset.fileName,
      prompt: composeRepaintPrompt(instruction, styleId),
      subtitle: `${copy.repaintImage} · ${asset.fileName}`,
      run: async ({ onStatus, signal }) => {
        // 面板上的取消按钮走本地的 controller，台账里的 cancel/remove 走 store 的
        // signal —— 桥一下，两边都能真正中断这次请求。
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
        signal.addEventListener('abort', () => controller.abort(), { once: true })
        try {
          if (mountedRef.current) setStatus(copy.repaintReadingSource)
          onStatus(copy.repaintReadingSource)
          if (!referenceRef.current) referenceRef.current = await readRepaintReference(asset)
          if (mountedRef.current) setStatus(copy.repaintGenerating)
          onStatus(copy.repaintGenerating)
          const generation = await generateRepaintImage({
            channel: 'local',
            reference: referenceRef.current,
            instruction,
            styleId,
            imageSize,
            imageModel: models.selected,
            signal: controller.signal,
            onStatus: (next) => {
              const text = next || copy.repaintGenerating
              if (mountedRef.current) setStatus(text)
              onStatus(text)
            },
          })
          if (mountedRef.current) setGenerated(generation)
          return { imageUrl: generation.imageUrl }
        } catch (cause) {
          if (!isAbortError(cause) && mountedRef.current) {
            const message = errorMessage(cause)
            // 读取源图与生成是两段不同的失败，分开提示才不会让人以为模型出了问题。
            setError(message === copy.repaintReadingSource || !message ? copy.repaintGenerateFailed : message)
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
    setJobId(activeJobId)
  }

  const cancelGenerate = () => {
    abortRef.current?.abort()
    if (jobId) cancelAiImageJob(jobId)
  }

  const save = async () => {
    if (!generated || saving || saved) return
    const option = models.options.find((candidate) => candidate.id === models.selected)
    const input: RegisterRepaintInput = {
      sourceAssetId: asset.id,
      sourceName: asset.fileName,
      imageUrl: generated.imageUrl,
      provider: option?.provider || undefined,
      model: option?.model || undefined,
      prompt: composeRepaintPrompt(instruction, styleId),
      imageSize,
    }
    setSaving(true)
    try {
      const result = await localLibraryApi.registerRepaintResult(input)
      if (!mountedRef.current) return
      setSaved(result)
      toast.success(copy.repaintSaved.replace('{name}', result.fileName))
      onDerived(result)
      void loadDerivations()
    } catch (cause) {
      toast.error(`${copy.repaintSaveFailed}: ${parseLocalLibraryError(cause).message}`)
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }

  const promptStyle = 'rounded-md border border-border bg-muted px-2 py-1.5 text-[11px] text-foreground outline-none focus:border-ring disabled:opacity-40'

  return (
    <div
      ref={frameRef}
      className={`${bounded ? `absolute inset-0 ${lightboxBoundedZClass}` : 'fixed inset-x-0 bottom-0 top-9 z-[75]'} flex flex-col bg-background text-foreground`}
      role="dialog"
      aria-modal="true"
      aria-label={copy.repaintImage}
    >
      {/* 顶栏与大图浏览、裁剪视图同一套规范：图标 + 主行 + 次行，动作区靠右，
          图标按钮 icon-sm、关闭永远在最后。 */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border px-4">
        <div className="flex min-w-0 items-center gap-3">
          <Wand2 size={17} className="shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <div className="truncate text-sm font-medium">{copy.repaintImage}</div>
            <div className="truncate text-[10px] text-muted-foreground">{asset.displayTitle || asset.fileName}</div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            onClick={() => void save()}
            disabled={!generated || saving || Boolean(saved)}
            className="gap-1.5 px-3 text-xs"
          >
            {saving && <Loader2 size={13} className="animate-spin" />}
            {/* 按钮不铺文件名：`<name>_repaint_<hex>.png` 会把标题栏的按钮撑变形，
                确认信息由保存成功的 toast 承担。 */}
            {saved ? copy.repaintSavedButton : saving ? copy.repaintSaving : copy.repaintSave}
          </Button>
          <span className="mx-1 h-5 w-px shrink-0 bg-border" />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setExportOpen(true)}
            disabled={!generated}
            className="gap-1.5 px-3 text-xs"
          >
            {copy.repaintSaveElsewhere}
          </Button>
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
          {generated && (
            <div className="flex shrink-0 items-center gap-1.5 border-b border-border px-3 py-1.5">
              {([['side', copy.repaintCompareSide], ['overlay', copy.repaintCompareOverlay]] as const).map(([mode, label]) => (
                <Button
                  key={mode}
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setCompareMode(mode)}
                  aria-pressed={compareMode === mode}
                  className={`h-6 px-2.5 text-[11px] ${compareMode === mode ? 'bg-foreground/15 text-foreground hover:bg-foreground/15 hover:text-foreground' : 'text-muted-foreground hover:bg-foreground/10 hover:text-foreground'}`}
                >
                  {label}
                </Button>
              ))}
              {compareMode === 'overlay' && (
                <label className="ml-2 flex items-center gap-2 text-[10px] text-muted-foreground">
                  <span>{copy.repaintOriginal}</span>
                  {/* 滑块换成 Nova Slider（Radix）：受控值为数组，这里只有一根滑杆。
                      aria-label 仍指向「对比提示」文案，读屏行为与改动前一致。 */}
                  <Slider
                    min={0}
                    max={100}
                    value={[overlayPercent]}
                    onValueChange={(next) => setOverlayPercent(next[0] ?? 0)}
                    aria-label={copy.repaintCompareHint}
                    className="w-40"
                  />
                  <span>{copy.repaintResult}</span>
                </label>
              )}
            </div>
          )}
          {compareMode === 'overlay' && generated ? (
            // 叠加：外层按原图比例定框，两张图都 object-contain 铺满同一个框，滑块裁掉
            // 结果的左半 —— 于是左侧是原图、右侧是结果。共用同一个已生成结果，不重新请求；
            // 结果比例与原图不同时按 contain 居中，裁切线仍落在框上，不会裁到空白。
            <div className="grid min-h-0 flex-1 place-items-center p-3">
              <div className="relative h-full max-w-full" style={{ aspectRatio: String(assetAspectRatio) }}>
                <img src={asset.previewUrl} alt={copy.repaintOriginal} className="absolute inset-0 h-full w-full object-contain" />
                <img src={generated.imageUrl} alt={copy.repaintResult} className="absolute inset-0 h-full w-full object-contain" style={{ clipPath: `inset(0 0 0 ${100 - overlayPercent}%)` }} />
              </div>
            </div>
          ) : (
          <div className="grid min-h-0 flex-1 grid-cols-2 gap-px bg-border">
            <figure className="flex min-h-0 flex-col bg-background">
              <figcaption className="shrink-0 px-3 py-2 text-[10px] uppercase tracking-wide text-muted-foreground">{copy.repaintOriginal}</figcaption>
              <div className="flex min-h-0 flex-1 items-center justify-center p-3">
                <img src={asset.previewUrl} alt={asset.displayTitle || asset.fileName} className="max-h-full max-w-full object-contain" />
              </div>
            </figure>
            <figure className="flex min-h-0 flex-col bg-background">
              <figcaption className="shrink-0 px-3 py-2 text-[10px] uppercase tracking-wide text-muted-foreground">{copy.repaintResult}</figcaption>
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-3 text-center">
                {generated ? (
                  <img src={generated.imageUrl} alt={copy.repaintResult} className="max-h-full min-h-0 max-w-full object-contain" />
                ) : generating ? (
                  <>
                    <Loader2 size={22} className="animate-spin text-muted-foreground" />
                    <p className="text-xs text-muted-foreground">{status || copy.repaintGenerating}</p>
                  </>
                ) : (
                  <>
                    <ImageIcon size={22} className="text-foreground/25" />
                    <p className="text-xs text-muted-foreground">{copy.repaintEmpty}</p>
                    <p className="max-w-xs text-[11px] text-muted-foreground/70">{copy.repaintEmptyHint}</p>
                  </>
                )}
              </div>
            </figure>
          </div>
          )}
          {/* 进度只在图片区域显示（转圈 + 状态文案）；这里不再重复一遍，
              只留失败原因与生成后的落盘说明。 */}
          <div className="flex min-h-[42px] shrink-0 items-center gap-3 border-t border-border px-4 py-2">
            {error ? (
              <p className="text-xs text-destructive">{error}</p>
            ) : generated ? (
              <p className="text-[11px] text-muted-foreground">{copy.repaintResultHint}</p>
            ) : null}
          </div>
        </main>

        <aside className="flex w-[240px] shrink-0 flex-col border-l border-border">
          <ScrollArea className="min-h-0 flex-1" contentClassName="flex flex-col gap-4 p-4">
            <label className="flex flex-col gap-1.5">
              <span className="text-[11px] font-medium text-muted-foreground">{copy.repaintInstruction}</span>
              <Textarea
                value={instruction}
                onChange={(event) => setInstruction(event.target.value)}
                disabled={generating}
                rows={4}
                placeholder={copy.repaintInstructionPlaceholder}
                className="resize-none border-border bg-muted px-2.5 py-2 text-xs text-foreground placeholder:text-muted-foreground/70 focus-visible:border-ring md:text-xs dark:bg-muted"
              />
              {promptLength > REPAINT_PROMPT_MAX_LENGTH && <span className="text-[10px] text-destructive">{copy.repaintInstructionTooLong}</span>}
            </label>

            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] font-medium text-muted-foreground">{copy.repaintStyle}</span>
              <div className="flex flex-wrap gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={generating}
                  onClick={() => setStyleId(null)}
                  className={`${promptStyle} h-auto hover:bg-foreground/10 hover:text-foreground ${styleId === null ? 'border-primary/60 bg-primary/15 text-foreground hover:bg-primary/25' : ''}`}
                >
                  {copy.repaintStyleNone}
                </Button>
                {stylePresets.map((preset) => (
                  <Button
                    key={preset.id}
                    type="button"
                    variant="ghost"
                    disabled={generating}
                    onClick={() => setStyleId(preset.id)}
                    className={`${promptStyle} h-auto hover:bg-foreground/10 hover:text-foreground ${styleId === preset.id ? 'border-primary/60 bg-primary/15 text-foreground hover:bg-primary/25' : ''}`}
                  >
                    {copy[STYLE_LABEL_KEYS[preset.id]]}
                  </Button>
                ))}
              </div>
            </div>

            <label className="flex flex-col gap-1.5">
              <span className="text-[11px] font-medium text-muted-foreground">{copy.repaintModel}</span>
              {/* Radix Select 的选项不允许空字符串 value，所以「无可用模型」不再做成一个
                  空值选项，而是走 SelectValue 的 placeholder + 触发器禁用，观感与原来一致。 */}
              <Select
                value={models.selected || undefined}
                onValueChange={(next) => setModels((current) => ({ ...current, selected: next }))}
                disabled={generating || loadingModels || models.options.length === 0}
              >
                <SelectTrigger size="sm" className="w-full border-border bg-muted px-2 text-[11px] text-foreground">
                  <SelectValue placeholder={copy.repaintNoModel} />
                </SelectTrigger>
                <SelectContent>
                  {models.options.map((option) => (
                    <SelectItem key={option.id} value={option.id}>{option.label || option.id}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {modelsError && <span className="text-[10px] text-destructive">{modelsError}</span>}
              {!loadingModels && models.options.length === 0 && (
                // 无图像模型时只给文字不够：这里直接给一个到系统设置的入口，
                // 否则用户知道该配模型却不知道去哪配。
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => { setSettingsTab('ai'); navigate('/settings') }}
                  className="mt-0.5 h-7 w-full gap-1.5 border-border bg-transparent text-[10px] text-foreground hover:bg-foreground/10 hover:text-foreground"
                >
                  <Settings2 size={12} />
                  {copy.repaintOpenSettings}
                </Button>
              )}
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-[11px] font-medium text-muted-foreground">{copy.repaintSize}</span>
              <Select value={imageSize} onValueChange={(next) => setImageSize(next as RepaintImageSize)} disabled={generating}>
                <SelectTrigger size="sm" className="w-full border-border bg-muted px-2 text-[11px] text-foreground">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {REPAINT_IMAGE_SIZES.map((size) => (
                    <SelectItem key={size} value={size}>{copy[SIZE_LABEL_KEYS[size]]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                onClick={() => void startGenerate()}
                disabled={!canGenerate}
                className="h-8 flex-1 gap-1.5 px-3 text-xs"
              >
                {generating && <Loader2 size={13} className="animate-spin" />}
                {generated ? copy.repaintRegenerate : copy.repaintGenerate}
              </Button>
              {generating && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={cancelGenerate}
                  className="h-8 border-border bg-transparent px-3 text-xs text-foreground hover:bg-foreground/10 hover:text-foreground"
                >
                  {copy.repaintCancelGenerate}
                </Button>
              )}
            </div>

            <div className="flex min-h-0 flex-col gap-2 border-t border-border pt-3">
              <span className="text-[11px] font-medium text-muted-foreground">{copy.repaintHistory}</span>
              {derivationsError ? (
                <p className="text-[10px] text-destructive">{derivationsError}</p>
              ) : derivations?.source ? (
                <p className="text-[10px] text-muted-foreground">{copy.repaintSourceFrom.replace('{name}', derivations.source.fileName || derivations.source.assetId)}</p>
              ) : null}
              {history.length === 0 ? (
                <p className="text-[11px] text-muted-foreground/70">{copy.repaintHistoryEmpty}</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {history.map((item) => (
                    <li key={item.id} className="flex items-center gap-2 rounded-md border border-border bg-muted p-2">
                      {item.thumbnailUrl
                        ? <img src={item.thumbnailUrl} alt={item.fileName || ''} className="h-10 w-10 shrink-0 rounded object-cover" />
                        : <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded bg-muted"><ImageIcon size={14} className="text-muted-foreground/70" /></span>}
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate text-[11px] text-foreground">{item.fileName || item.assetId}</span>
                        <span className="truncate text-[10px] text-muted-foreground">{item.prompt || item.kind}</span>
                        <span className="text-[10px] text-muted-foreground/70">{formatRepaintTime(item.createdAt)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </ScrollArea>
        </aside>
      </div>

      {exportOpen && generated && (
        <LocalLibrarySaveDialog
          imageUrl={generated.imageUrl}
          t={t}
          onClose={() => setExportOpen(false)}
          onSaved={() => toast.success(copy.repaintSavedElsewhere)}
        />
      )}
    </div>
  )
}
