import { ScrollArea } from '@/components/ui/scroll-area'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ImagePlus, Loader2, Paintbrush, Save, Settings2, Sparkles, X } from 'lucide-react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'

import { PageHeader } from '@/components/layout/PageHeader'
import { SelectDropdown } from '@/components/ui/SelectDropdown'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { PhotoLibraryDialog, type LibrarySource } from '@/components/zine/PhotoLibraryDialog'
import { MaskEditorDialog, MaskThumbnail } from '@/features/design-studio/MaskEditorDialog'
import type { LocalAsset } from '@/features/library/local/types'
import { agentExtensions, type AgentSkill } from '@/lib/agent/extensions'
import { resolveAssetUrl } from '@/lib/api/core'
import type { AiImageJobImage, AiImageJobKind, AiImageJobRequest, AiImageRecord } from '@/lib/ai-image/records'
import { runAiImageJob } from '@/lib/ai-image/run'
import { fetchOfficialAiCatalog, generationModeTab, type OfficialAiSkill } from '@/lib/official/ai'
import {
  REPAINT_IMAGE_SIZES,
  REPAINT_STYLE_PRESETS,
  composeRepaintPrompt,
  recommendRepaintSize,
  type RepaintImageSize,
} from '@/lib/photo-repaint/core'
import { applyPromptFields, extractPromptFields } from '@/lib/photo-repaint/fields'
import { loadImageSize, renderMaskDataUrl, type MaskStroke, type RepaintMask } from '@/lib/photo-repaint/mask'
import {
  loadRepaintImageModels,
  readRepaintReference,
  repaintModelsEditable,
  type RepaintChannel,
  type RepaintModelSelection,
} from '@/lib/photo-repaint/client'
import { cn } from '@/lib/utils'
import { useDataRevision } from '@/hooks/useDataRevision'
import { useAiImageJobs } from '@/store/ai-image-jobs'
import { useCloudService } from '@/store/cloud-service'
import type { Photo } from '@/types/index'

/**
 * 生成方式。
 *
 * `repaint`（局部重绘）只在本地通道开放：蒙版要一路透传到 provider 的 `/images/edits`，
 * 而 MO云 那条路由官网代发（见 `GenerateAiImage`），官网端点目前没有 mask 契约。
 *
 * 三档的输入不同（这是本次改动的核心语义）：
 * - `text` 文生图 = 提示词 + **可选**目标图（不给就是纯文字生图）；
 * - `image` 图生图 = 目标图 + 参考图 + 提示词；
 * - `repaint` 局部重绘 = 目标图 + 蒙版（不接受参考图：provider 要求蒙版只对一张图）。
 */
type GenerationMode = 'text' | 'image' | 'repaint'

/** 两个取图槽位：目标图是要被改的那张，参考图只提供风格 / 构图。 */
type ImageSlot = 'target' | 'reference'

/**
 * 已选定的一张输入图。两条通道的载荷不同，所以分开存：
 * - 本地通道：先把库里那张照片读成 data URL（`images` 直传），由本地 editor-ai 解码；
 * - MO云 通道：只记云图 id —— 官网自己从对象存储取字节转发 provider，桌面端不传图，
 *   因此不受请求体大小限制（见 `GenerateAiImage` 的 `targetCloudImageId`）。
 *
 * 角色（目标图 / 参考图）由存放在哪个 state 里决定，不写在对象上 —— 两张图的载荷结构
 * 完全一样，加一个 role 字段只会在搬家时多一处可能写错的地方。
 */
interface PickedImage {
  channel: RepaintChannel
  label: string
  previewUrl: string
  dataUrl?: string
  cloudImageId?: string
}

/** 把界面上的一张输入图转成台账里的快照（`AiImageJobImage`）。 */
function toJobImage(picked: PickedImage): AiImageJobImage {
  return {
    channel: picked.channel,
    label: picked.label,
    previewUrl: picked.previewUrl,
    dataUrl: picked.dataUrl,
    cloudImageId: picked.cloudImageId,
  }
}

/** 一条历史记录回显出来的参数（「我的作品 → AI图片」点「修改」时走这条路径，见 URL 上的 `?job=`）。 */
interface JobSeed {
  /** 记录标题，用来告诉用户「现在改的是哪一条」。 */
  title: string
  /** 这条记录当初生成于哪条通道；与当前通道不一致时输入图不跟着回显（见下）。 */
  channel: RepaintChannel
  prompt: string
  mode: GenerationMode
  imageSize: RepaintImageSize
  model: string | null
  target: PickedImage | null
  reference: PickedImage | null
  maskDataUrl: string | null
}

/**
 * 把一条台账记录翻译成生图页的参数（「修改」入口）。
 *
 * 两处回落是刻意的，与 `AiImageJobCard` / `lib/ai-image/run.ts` 用的是同一套规则：
 * - 旧记录（双图语义调整之前）把唯一那张输入图存在 `reference` 里，那时它就是被改的底图，
 *   所以目标图回落它；只有带新快照的记录，`reference` 才是那张风格参考图；
 * - 通道与当前不一致时不带回输入图：`GenerateAiImage` 按**当前**通道分派，本地 data URL 送去
 *   官网端点、云图 id 送给本地 editor-ai 都只会静默降级成文生图，宁可让用户重选一张。
 */
function jobSeedFromRecord(record: AiImageRecord, channel: RepaintChannel): JobSeed | null {
  const request = record.request
  if (!request) return null
  const sameChannel = request.channel === channel
  // 新快照里 `reference` 才是风格参考图；旧快照里它已被当成底图用掉，不能重复发第二遍。
  const reference = request.target ? request.reference ?? null : null
  return {
    title: record.title,
    channel: request.channel,
    prompt: request.prompt,
    // 通道对不上时停在「局部重绘」没有意义（MO云 不收蒙版），交给下面那个「云通道不许停在
    // 重绘档」的 effect 退到图生图 —— 与手动切通道时的表现一致。
    mode: request.mode,
    imageSize: request.imageSize,
    model: request.model ?? null,
    target: sameChannel ? request.target ?? request.reference ?? null : null,
    reference: sameChannel ? reference : null,
    maskDataUrl: sameChannel && request.mode === 'repaint' ? request.maskDataUrl ?? null : null,
  }
}

const SIZE_LABELS: Record<RepaintImageSize, string> = {
  '1024x1024': '方形 1024×1024',
  '1024x1792': '竖版 1024×1792',
  '1792x1024': '横版 1792×1024',
}

/** 风格预设自带英文 suffix（图像模型对英文风格词更稳），标签只在面板层给中文。 */
const STYLE_LABELS: Record<string, string> = {
  natural: '写实',
  portrait: '人像',
  film: '胶片',
  anime: '动漫',
  watercolor: '水彩',
  cyberpunk: '赛博朋克',
}

function ChipButton({ active, onClick, children }: { active: boolean, onClick: () => void, children: ReactNode }) {
  return (
    <Button
      type="button"
      variant="ghost"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'h-auto rounded-md border px-2 py-1 text-[11px] transition-colors',
        active
          ? 'bg-accent text-accent-foreground hover:bg-accent hover:text-accent-foreground'
          : 'text-muted-foreground hover:bg-transparent hover:text-foreground',
      )}
      style={{ borderColor: 'var(--border)' }}
    >
      {children}
    </Button>
  )
}

/**
 * 一个取图槽位：目标图 / 参考图两处只有标题与说明不同，抽出来免得同一段 JSX 写两遍
 * （两遍的「更换 / 移除」按钮迟早会改漏一处）。
 */
function ImageSlotField({
  title, optional, hint, emptyHint, choice, reading, onPick, onClear,
}: {
  title: string
  optional?: boolean
  hint?: string
  emptyHint: string
  choice: PickedImage | null
  reading: boolean
  onPick: () => void
  onClear: () => void
}) {
  return (
    <div className="mt-4">
      <p className="mb-2 text-xs font-medium">
        {title}
        {optional && <span className="ml-1 text-[11px] font-normal opacity-60">（可选）</span>}
      </p>
      {choice ? (
        <div className="flex items-center gap-3">
          <img src={choice.previewUrl} alt={choice.label} className="size-20 shrink-0 rounded-md object-cover" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs">{choice.label}</p>
            {hint && <p className="mt-0.5 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>{hint}</p>}
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={onPick}
            className="h-auto shrink-0 rounded-md bg-transparent px-2 py-1 text-[11px]"
            style={{ borderColor: 'var(--border)' }}
          >
            更换
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            onClick={onClear}
            aria-label={`移除${title}`}
            title={`移除${title}`}
            className="size-7 shrink-0 rounded-md bg-transparent"
            style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}
          >
            <X size={13} className="size-[13px]" />
          </Button>
        </div>
      ) : (
        <Button
          type="button"
          variant="outline"
          onClick={onPick}
          disabled={reading}
          className="h-20 w-full gap-2 rounded-md border-dashed bg-transparent text-xs hover:bg-transparent disabled:opacity-50"
          style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}
        >
          {reading ? <Loader2 size={14} className="size-3.5 animate-spin" /> : <ImagePlus size={14} className="size-3.5" />}
          {reading ? `正在读取${title}…` : emptyHint}
        </Button>
      )}
    </div>
  )
}

/**
 * AI 生图工作台：文生图 / 图生图 / 局部重绘 + 模型 + 尺寸 + 风格。
 *
 * 两张输入图的角色（本次改动的核心）：
 * - **目标图**：要被按照提示词修改的那张底图。文生图里可选（不给就是纯文字生图），
 *   图生图与局部重绘里必填；
 * - **参考图**：只提供风格 / 构图，自己不是改图对象。只有图生图用它 —— 局部重绘发两张图
 *   会被 provider 直接拒（蒙版只对一张图成立），所以那一档连入口都不显示。
 *
 * 通道由当前云服务决定（决策 D7）：MO云 走官网 `/api/ai/image-generations`
 * （带目标图时 → `/api/ai/image-edits`，两张图都只传 id，产物直接落成 CloudImage 并计
 * 配额）；自部署走本地 editor-ai（产物留在本地 editor-ai.db，经 GetAiImageDataURL 展示）。
 * 页面只负责收集参数，两端分派留在 `GenerateAiImage` 里，页面不感知差异。
 *
 * 局部重绘只在自部署通道提供：蒙版必须与目标图逐像素同尺寸地交给 provider，而 MO云
 * 那条路由由官网代发给 provider，官网端点目前没有蒙版的契约（见 `GenerateAiImage` 里
 * 对 `maskDataUrl` 的拦截）。
 *
 * 图片都取自从当前通道可用的图库：MO云 用云图库（官网只接受「本人已有的云图」的 id），
 * 自部署用本地资源库（本地库离线也在，且 `readRepaintReference` 读的是同源
 * `/__local-library/*`，不依赖站点会话）。
 */
export function AiImagePage() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const location = useLocation()
  // 从「AI 创作灵感」点卡片进来时，设计台已经拉过目录、手里就有这个模板对象，于是随路由 state
  // 一并传过来（见 DesignStudioPage 里那次 navigate）。这里同步取用，既省掉一次只为「按 id 查
  // 表」的整目录请求，也让标题与提示词第一帧就是对的。深链 / 刷新进来时 state 为空，由下面的
  // effect 拉目录兜底。只认 id 对得上的那份，免得复用页面时残留上一个模板。
  const linkedSkill = (location.state as { skill?: OfficialAiSkill } | null)?.skill
  const requestedSkillId = params.get('skill')
  const seededSkill = linkedSkill && linkedSkill.id === requestedSkillId ? linkedSkill : null
  const channel: RepaintChannel = useCloudService(state => state.service) === 'mo' ? 'cloud' : 'local'

  // 「我的作品 → AI图片」点「修改」时，那条记录通过 `?job=<id>` 指过来。这里同步取一次：从设计台
  // 点进来这一路，台账早就在内存里（设计台自己就渲染那些卡片），拿它当 state 的初值，首帧就是
  // 回显好的表单，不会先画一帧空白、再等异步填。深链 / 刷新进来时 store 还没 hydrate，由下面
  // 那个订阅 `jobRecord` 的 effect 兜底补一次。
  const requestedJobId = params.get('job') ?? ''
  const [seed, setSeed] = useState<JobSeed | null>(() => {
    if (!requestedJobId) return null
    const record = useAiImageJobs.getState().jobs.find(job => job.id === requestedJobId)
    return record ? jobSeedFromRecord(record, channel) : null
  })
  // 记录里那个模型要等模型清单到位再落位：清单是异步拉的，直接 setSelectedModel 会被清单请求的
  // 返回值覆盖（见下面 loadRepaintImageModels 那个 effect）。这条只在「修改」时有值。
  const pendingModel = useRef<string | null>(seed?.model ?? null)
  // 记录本身也订阅一份：深链进来时它就是「等台账读回来」的触发点。
  const jobRecord = useAiImageJobs(state =>
    (requestedJobId ? state.jobs.find(job => job.id === requestedJobId) ?? null : null))

  const [skill, setSkill] = useState<OfficialAiSkill | null>(seededSkill)
  const [prompt, setPrompt] = useState(seed?.prompt ?? seededSkill?.instructions ?? '')
  // 「生成方式」的首帧就必须是对的：从「AI 创作灵感」点进来时，跳转 URL 会把模板声明的
  // 档位作为 `mode` 提示带上（见 DesignStudioPage 里那次跳转），同步读它，就不会先画一帧
  // 文生图、等目录接口返回再跳过去。只认 `image`：`repaint` 不开放 —— 它要求先有一张
  // 目标图并涂抹蒙版、且只在自部署通道可用，不该被一个外部链接直接落进去。
  const [mode, setMode] = useState<GenerationMode>(
    () => seed?.mode ?? (params.get('mode') === 'image' ? 'image' : 'text'),
  )
  const [styleId, setStyleId] = useState<string | null>(null)
  const [imageSize, setImageSize] = useState<RepaintImageSize>(seed?.imageSize ?? '1024x1024')
  const [models, setModels] = useState<RepaintModelSelection>({ options: [], selected: '' })
  const [selectedModel, setSelectedModel] = useState('')
  const [loadingModels, setLoadingModels] = useState(false)
  const settingsRevision = useDataRevision('settings', 'ai-config')
  // 两张输入图分开存：`target` 是要被按照提示词修改的底图，`reference` 只提供风格 / 构图。
  // 文生图只用（可选的）目标图，图生图两张都用，局部重绘只用目标图。
  const [target, setTarget] = useState<PickedImage | null>(seed?.target ?? null)
  const [reference, setReference] = useState<PickedImage | null>(seed?.reference ?? null)
  // 正在读取哪个槽位：大图要读几秒，两个槽位得各自显示自己的加载态。
  const [reading, setReading] = useState<ImageSlot | null>(null)
  // 素材库弹窗是被哪个槽位打开的 —— 弹窗自己不知道用途，回填时必须知道写给谁。
  const [pickerSlot, setPickerSlot] = useState<ImageSlot | null>(null)
  // 局部重绘：`targetSize` 是目标图**解码后的真实像素尺寸**（不是缩略图、也不是显示画布
  // 的尺寸）—— 蒙版必须和它逐像素同尺寸，否则 provider 会直接拒绝。它只对本地通道有意义。
  const [targetSize, setTargetSize] = useState<{ width: number, height: number } | null>(null)
  // 笔迹是蒙版的「原稿」（归一化坐标，可反复回来接着改），`mask` 是按目标图尺寸渲染好的
  // PNG Data URL（真正发出去的那个）。两者分开存，是因为重开编辑器要回到笔迹、而提交只要 PNG。
  const [maskStrokes, setMaskStrokes] = useState<MaskStroke[]>([])
  const [mask, setMask] = useState<RepaintMask | null>(null)
  const [maskEditorOpen, setMaskEditorOpen] = useState(false)
  // 生成任务（进度与结果）全部住在 store 里，页面只记「我在看哪一条」：所以切走再回来、
  // 甚至切到「我的作品 → AI图片」，看到的都是同一条任务，生成也不会因为页面卸载而中断。
  const [activeJobId, setActiveJobId] = useState('')
  const startJob = useAiImageJobs(state => state.start)
  const saveDraft = useAiImageJobs(state => state.save)
  const hydrateJobs = useAiImageJobs(state => state.hydrate)
  // 优先看自己刚提交的那条；重新进入页面（activeJobId 已丢）时自动接管仍在跑的任务。
  const activeJob = useAiImageJobs(state =>
    state.jobs.find(job => job.id === activeJobId)
    ?? state.jobs.find(job => job.status === 'running')
    ?? null,
  )
  const busy = activeJob?.status === 'running'
  const image = activeJob?.imageUrl ?? ''
  // 任务失败的提示走右上角 toast，不在页面里常驻一行（会把下方元素顶开）。effect 只在
  // activeJob 变成 failed 时弹一次：ref 记下已经报过的任务 id，重渲染不重复弹；被 hydrate
  // 判成「应用重启中断」的 cancelled 任务不在这里报（记录卡片上有状态说明，页面无从补救）。
  const lastFailedToastId = useRef('')
  useEffect(() => {
    if (!activeJob || activeJob.status !== 'failed' || lastFailedToastId.current === activeJob.id) return
    lastFailedToastId.current = activeJob.id
    toast.error(activeJob.error || '生成失败')
  }, [activeJob])
  // 提示词里 `KEY: [占位]` 这类「留给人填」的字段，用户在这里补值，提交前写回提示词。
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({})
  // 「AI生图」类型的本地 Skill（在 系统设置 → Agent 扩展 → Skills 里打标）：选中它就把 SKILL.md
  // 的 instructions 灌进提示词，之后仍是普通文本，补充参数与风格照常作用在这段文本上。
  const [aiSkills, setAiSkills] = useState<AgentSkill[]>([])
  const [aiSkillId, setAiSkillId] = useState('')
  const [loadingAiSkills, setLoadingAiSkills] = useState(true)
  // 连续切换模板时，晚返回的读取结果不能覆盖后选中的那个。
  const aiSkillRequest = useRef(0)

  useEffect(() => {
    // skill 已经随路由 state 带进来时不必再拉目录 —— 这次请求原本只为「按 id 查表」。
    if (seededSkill) return
    void fetchOfficialAiCatalog()
      .then(({ skills }) => {
        const selected = skills.find(item => item.id === requestedSkillId)
        if (!selected) return
        setSkill(selected)
        setPrompt(selected.instructions)
        // 跳转没带 `mode` 提示时，用目录里的模板声明兜底（映射见 lib/official/ai 的
        // generationModeTab）。带了提示就以上面 useState 的初值为准、不再回抄：既避免
        // 重复设值，也免得目录慢时把用户在这期间手动切的档位又扳回去。
        if (!params.get('mode') && selected.generationMode) setMode(generationModeTab(selected.generationMode))
      })
      .catch(() => undefined)
  }, [params, requestedSkillId, seededSkill])

  // 提示词模板只列「AI生图」类型且已启用的 Skill —— 其它 Skill 的 instructions 是给 Agent 对话
  // 用的工作流说明，拿来当生图提示词只会生成无关内容，所以在源头就过滤掉。
  useEffect(() => {
    let cancelled = false
    void agentExtensions.snapshot()
      .then((snapshot) => {
        if (cancelled) return
        setAiSkills(snapshot.skills
          .filter(item => item.enabled && item.skillType === 'ai-image')
          .sort((left, right) => left.name.localeCompare(right.name)))
      })
      .catch(() => undefined)
      .finally(() => { if (!cancelled) setLoadingAiSkills(false) })
    return () => { cancelled = true }
  }, [])

  // 两张输入图都属于某一条通道，换通道后旧的引用不可再用（本地 data URL 对 MO 无意义，
  // 云图 id 对本地 editor-ai 也不可解），直接清掉比留着一个发不出去的引用更诚实。
  // 蒙版绑在具体某张目标图上，所以跟着一起清 —— 换了底图还留着旧蒙版，涂抹位置就对应到
  // 完全不同的内容上了。
  const clearMask = useCallback(() => {
    setMaskStrokes([])
    setMask(null)
    setMaskEditorOpen(false)
  }, [])

  // 换掉目标图同时要作废蒙版：蒙版是照着某一张底图涂的，底图一换，涂抹的位置就对应到
  // 完全不同的内容上了（尺寸也可能变）。参考图只提供风格，不牵扯蒙版。
  const clearTarget = useCallback(() => {
    setTarget(null)
    setTargetSize(null)
    clearMask()
  }, [clearMask])

  const clearImages = useCallback(() => {
    setReference(null)
    clearTarget()
  }, [clearTarget])

  // 只有**换**通道才清图：首帧不清 —— 从「修改」进来时输入图是回显好的，挂载时清一遍等于把刚摆
  // 好的两张图撤掉（旧实现首帧本来没有图可清，「每次都跑」与「换通道才跑」本无差别）。
  const channelRef = useRef(channel)
  useEffect(() => {
    if (channelRef.current === channel) return
    channelRef.current = channel
    clearImages()
  }, [channel, clearImages])

  // 切到 MO云 后「局部重绘」这一档就没了，停在它上面的选择要退回图生图，否则界面会显示
  // 一个选不中、也发不出去的档位。
  useEffect(() => {
    if (channel === 'cloud' && mode === 'repaint') setMode('image')
  }, [channel, mode])

  // 补充参数由提示词本身推导：skill 的 instructions 里出现 `PLACE: [optional]` 这类行，
  // 就为它开一个输入框；用户编辑提示词后这里实时跟着变，不用另存一份字段声明。
  const promptFields = useMemo(() => extractPromptFields(prompt), [prompt])
  // 换 skill 等于换模板，上一套字段值必须清掉（同名键会悄悄命中新模板的行）。
  useEffect(() => { setFieldValues({}) }, [skill?.id])

  useEffect(() => {
    let cancelled = false
    setLoadingModels(true)
    void loadRepaintImageModels(channel)
      .then((selection) => {
        if (cancelled) return
        setModels(selection)
        // 回显优先：记录里那个模型还在清单里就用它（用户当初就是用它生成的），否则退回清单的默认
        // 值；只认一次，之后换通道照常跟清单走。
        const preferred = pendingModel.current && selection.options.some(option => option.id === pendingModel.current)
          ? pendingModel.current
          : selection.selected
        pendingModel.current = null
        setSelectedModel(preferred)
      })
      .catch(() => {
        if (cancelled) return
        setModels({ options: [], selected: '' })
        setSelectedModel('')
      })
      .finally(() => { if (!cancelled) setLoadingModels(false) })
    return () => { cancelled = true }
    // 清单取自「系统设置 · AI」：保存后广播 settings 失效，这里跟着重读一次。
  }, [channel, settingsRevision])

  // 切到「局部重绘」时自动换成第一个吃蒙版的模型：当前选中的那个（例如百炼的
  // qwen-image-2.1-pro）在局部重绘里用不了，若还留着它，用户点生成只会拿到一句上游报错。
  // 一个都没有时不改选择——保留用户原来的模型，只在下面给空状态指引；切回文生图 / 图生图
  // 也仍是原来那个模型。
  useEffect(() => {
    if (mode !== 'repaint' || loadingModels) return
    const candidates = models.options.filter(option => option.supportsMask)
    if (candidates.length === 0) return
    if (candidates.some(option => option.id === selectedModel)) return
    setSelectedModel(candidates[0]?.id ?? '')
  }, [mode, loadingModels, models.options, selectedModel])

  // 台账持久化在 IndexedDB 里，进页面先把历史读回来；反复调用只会真读一次。
  useEffect(() => { void hydrateJobs() }, [hydrateJobs])

  // 「修改」回显的兜底：同步取的初值只覆盖「从设计台点进来」这一路，深链 / 刷新得等记录读回来。
  // 只补一次 —— seed 一旦置上就不再碰表单，免得把用户已经改过的内容扳回去。
  useEffect(() => {
    if (!requestedJobId || seed || !jobRecord) return
    const next = jobSeedFromRecord(jobRecord, channel)
    if (!next) return
    setSeed(next)
    pendingModel.current = next.model
    setPrompt(next.prompt)
    setMode(next.mode)
    setImageSize(next.imageSize)
    setTarget(next.target)
    setReference(next.reference)
    setMaskStrokes([])
    setMask(null)
  }, [channel, jobRecord, requestedJobId, seed])

  // 记录被删掉 / 链接过期：明确说一句，而不是静默当成一次全新的生成。
  useEffect(() => {
    if (!requestedJobId || seed) return
    let cancelled = false
    void hydrateJobs().then(() => {
      if (cancelled) return
      if (!useAiImageJobs.getState().jobs.some(job => job.id === requestedJobId)) {
        toast.error('没有找到这条记录（可能已被删除）')
      }
    })
    return () => { cancelled = true }
  }, [hydrateJobs, requestedJobId, seed])

  // 回显的输入图要现量尺寸：记录里没存目标图的像素尺寸，而蒙版必须与它逐像素同尺寸。
  // 本地通道存着当初发给 provider 的那份 data URL，量它最准；云图没有 data URL —— 也不需要，
  // 局部重绘只在本地通道有，目标尺寸只服务于局部重绘。
  useEffect(() => {
    if (!seed) return
    let cancelled = false
    const targetDataUrl = seed.target?.dataUrl
    if (targetDataUrl) {
      void loadImageSize(targetDataUrl)
        .then(size => { if (!cancelled) setTargetSize(size) })
        .catch(() => undefined)
    }
    // 记录里那份蒙版当初就是按目标图尺寸渲染的，尺寸从它身上也取得出来（目标图量不出来时兜底）。
    const maskDataUrl = seed.maskDataUrl
    if (maskDataUrl) {
      void loadImageSize(maskDataUrl)
        .then((size) => {
          if (cancelled) return
          // 已经有了的尺寸 / 蒙版都不覆盖：那是用户刚弄的，比记录里那份新。
          setTargetSize(current => current ?? size)
          setMask(current => current ?? { dataUrl: maskDataUrl, width: size.width, height: size.height })
        })
        .catch(() => undefined)
    }
    return () => { cancelled = true }
  }, [seed])

  const handleCloudPicked = useCallback((photos: Photo[]) => {
    const photo = photos[0]
    const slot = pickerSlot
    if (!photo || !slot) return
    const picked: PickedImage = {
      channel: 'cloud',
      label: photo.title || photo.id,
      previewUrl: resolveAssetUrl(photo.thumbnailUrl || photo.url),
      cloudImageId: photo.id,
    }
    // 目标图是「被改的那张」：换它就等于换了改图对象，蒙版必须作废、尺寸按它的比例重挑。
    // 参考图只提供风格，既不碰蒙版也不碰尺寸。
    if (slot === 'target') {
      clearMask()
      setTarget(picked)
      setTargetSize(null)
      setImageSize(recommendRepaintSize(photo.width, photo.height))
    } else {
      setReference(picked)
    }
  }, [clearMask, pickerSlot])

  const handleLocalPicked = useCallback(async (assets: LocalAsset[]) => {
    const asset = assets[0]
    const slot = pickerSlot
    if (!asset || !slot) return
    setReading(slot)
    try {
      const payload = await readRepaintReference({
        originalUrl: asset.originalUrl,
        mimeType: asset.mimeType,
        byteSize: asset.byteSize,
      })
      // 尺寸必须量 data URL 本身：`readRepaintReference` 可能把大图缩放（长边 1536）后
      // 再重编码，此时 asset.width/height 已经和实际上传的字节不符了。
      const size = await loadImageSize(payload.dataUrl)
      const picked: PickedImage = {
        channel: 'local',
        label: asset.displayTitle || asset.fileName,
        previewUrl: asset.thumbnailUrl || asset.previewUrl,
        dataUrl: payload.dataUrl,
      }
      if (slot === 'target') {
        clearMask()
        setTarget(picked)
        setTargetSize(size)
        setImageSize(recommendRepaintSize(size.width, size.height))
      } else {
        setReference(picked)
      }
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : `${slot === 'target' ? '目标图' : '参考图'}读取失败`)
    } finally {
      setReading(null)
    }
  }, [clearMask, pickerSlot])

  const handleAiSkillChange = useCallback((id: string) => {
    setAiSkillId(id)
    aiSkillRequest.current += 1
    const request = aiSkillRequest.current
    // 选「不使用」只解除模板绑定，已经写好的提示词保持不动（用户可能已经改过它）。
    if (!id) return
    void agentExtensions.readSkill(id)
      .then((content) => {
        if (request !== aiSkillRequest.current) return
        setPrompt(content.instructions)
        setFieldValues({})
      })
      .catch(() => {
        if (request !== aiSkillRequest.current) return
        toast.error('读取 Skill 提示词失败')
      })
  }, [])

  /**
   * 蒙版编辑器点「确定」：把笔迹渲染成与目标图同尺寸的 PNG。
   *
   * 这里再断言一次导出尺寸 —— 显示画布是缩略图，一旦哪天有人拿它的尺寸去渲染蒙版，
   * provider 会因为「mask 与 image 尺寸不符」直接报错，而错误信息离现场很远，很难查。
   */
  const applyMaskStrokes = useCallback((next: MaskStroke[]) => {
    setMaskEditorOpen(false)
    setMaskStrokes(next)
    if (!targetSize || next.length === 0) {
      setMask(null)
      return
    }
    try {
      const rendered = renderMaskDataUrl(targetSize.width, targetSize.height, next)
      if (rendered.width !== targetSize.width || rendered.height !== targetSize.height) {
        setMask(null)
        toast.error('蒙版尺寸与目标图不一致，请重新涂抹')
        return
      }
      setMask(rendered)
    } catch (cause) {
      setMask(null)
      toast.error(cause instanceof Error ? cause.message : '蒙版生成失败')
    }
  }, [targetSize])

  const modelsEditable = repaintModelsEditable(channel)
  // 「局部重绘」的选择器只列吃蒙版的模型（百炼只有万相图像编辑系列，见 photo-repaint/core.ts
  // 的 `supportsMaskRepaint`）；文生图 / 图生图照旧列全部 —— qwen-image-2.1-pro 这类模型能
  // 文生图 / 图生图，不该因为不吃蒙版就从所有下拉里消失。
  const repaintModelOptions = mode === 'repaint' ? models.options.filter(option => option.supportsMask) : models.options
  const selectedModelSupportsRepaint = repaintModelOptions.some(option => option.id === selectedModel)
  const noRepaintModel = channel === 'local' && modelsEditable && mode === 'repaint'
    && !loadingModels && models.options.length > 0 && repaintModelOptions.length === 0
  const noImageModel = channel === 'local' && !loadingModels && !selectedModel && !noRepaintModel
  // 三档对输入图的要求不同：文生图不要图（目标图可选），图生图两张都要，局部重绘要目标图
  // 再加蒙版。目标图成了「有/没有」的开关，所以单独拎出来判。
  const needsTarget = mode === 'image' || mode === 'repaint'
  const canGenerate = !busy
    && !reading
    && Boolean(prompt.trim())
    && (channel === 'cloud' || (mode === 'repaint' ? selectedModelSupportsRepaint : Boolean(selectedModel)))
    && (!needsTarget || Boolean(target))
    && (mode !== 'image' || Boolean(reference))
    && (mode !== 'repaint' || Boolean(mask))

  /**
   * 把当前表单收集成台账输入（生成与「仅保存」共用 —— 两处若各写一份，迟早对不上）。
   * 这份快照随记录一起落库：「我的作品 → AI图片」的详情靠它回看原图，重试 / 修改靠它
   * 原样重放（见 lib/ai-image/records.ts 的 AiImageJobRequest）。
   */
  const buildJobInput = () => {
    const appliedPrompt = composeRepaintPrompt(applyPromptFields(prompt, fieldValues), styleId)
    const request: AiImageJobRequest = {
      prompt: appliedPrompt,
      mode,
      channel,
      imageSize,
      model: modelsEditable ? selectedModel : undefined,
      conversationTitle: skill?.name || 'AI 生图',
      target: target ? toJobImage(target) : undefined,
      // 参考图只在图生图里真正发给 provider（见 lib/ai-image/run.ts）：局部重绘只发目标图
      // 一张（provider 要求蒙版恰好对应一张图）；文生图即便界面上还留着张参考图，也不该把它
      // 写进快照 —— 否则详情页会把一张没参与生成的图当成输入摆出来。
      reference: mode === 'image' && reference ? toJobImage(reference) : undefined,
      maskDataUrl: mode === 'repaint' ? mask?.dataUrl : undefined,
    }
    return {
      // 台账里把局部重绘单独标出来（卡片上显示「AI 改图」）：同样是"AI 生的图"，
      // 但它是从某张底图上改出来的，回头在「我的作品 → AI图片」里要能一眼分清。
      kind: (mode === 'repaint' ? 'repaint' : 'generate') as AiImageJobKind,
      title: skill?.name?.trim() || prompt.trim().split('\n')[0]?.trim().slice(0, 40) || 'AI 生图',
      prompt: appliedPrompt,
      subtitle: `${mode === 'repaint' ? '局部重绘' : mode === 'image' ? '图生图' : '文生图'} · ${channel === 'cloud' ? 'MO云 AI 服务 · ' : ''}${SIZE_LABELS[imageSize]}`,
      request,
    }
  }

  /**
   * 提交生成任务。
   *
   * 这里只负责收集参数并交给 store —— 真正的请求跑在 store 里（见 store/ai-image-jobs.ts），
   * 因此提交后可以立刻离开本页去别处，生成不会被卸载打断，进度与结果在「我的作品 → AI图片」。
   */
  const generate = () => {
    if (!canGenerate) return
    const input = buildJobInput()
    const jobId = startJob({
      ...input,
      // 与「重试」共用同一段拼装（见 lib/ai-image/run.ts）：两处若各写一份，迟早对不上。
      run: context => runAiImageJob(input.request, context),
    })
    setActiveJobId(jobId)
  }

  /**
   * 「保存」：先不生图，只把当前参数存成一条 `saved` 草稿（见 store/ai-image-jobs.ts 的
   * `save`），回头在「我的作品 → AI图片」里点「修改」接着填，或点「重试」直接照参数生成。
   * 门槛刻意比生成宽 —— 草稿本就是为「参数还没凑齐」的场景准备的，只要有提示词或一张
   * 输入图就允许保存。
   */
  const canSave = !busy && !reading && (Boolean(prompt.trim()) || Boolean(target) || Boolean(reference))
  const saveOnly = () => {
    if (!canSave) return
    saveDraft(buildJobInput())
    toast.success('已保存（还没有生成）—— 到「我的作品 → AI图片」里继续')
  }

  // 弹窗只认「打开时按下的是哪个槽位」，回来时才知道该填给谁（`handleCloudPicked` /
  // `handleLocalPicked` 都读 pickerSlot）。
  const pickerSource: LibrarySource | null = pickerSlot ? (channel === 'cloud' ? 'cloud' : 'local-library') : null

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="AI 生图"
        actions={
          <Button
            type="button"
            variant="outline"
            onClick={() => navigate('/design')}
            className="h-8 gap-2 rounded-md bg-transparent px-3 text-xs"
            style={{ borderColor: 'var(--border)' }}
          >
            <ArrowLeft size={14} className="size-3.5" />返回设计台
          </Button>
        }
      />
      <ScrollArea className="min-h-0 flex-1" contentClassName="px-6 py-7" orientation="both" as="main">
        <div className="mx-auto grid max-w-6xl gap-6 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
          <section
            className="rounded-lg border p-5"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}
          >
            <div className="flex items-center gap-2">
              <Sparkles size={16} />
              <h2 className="text-sm font-semibold">{skill?.name || 'AI 生图'}</h2>
            </div>

            {/* 从「我的作品 → AI图片」点「修改」进来时的交代：这些参数是从哪条记录带回来的，
                以及通道对不上时输入图为什么是空的（那种情况不静默降级，得让用户重选一张）。 */}
            {seed && (
              <p className="mt-1.5 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                {seed.channel === channel
                  ? `已回显「${seed.title}」的参数 —— 改完直接生成，会记成新的一条。`
                  : `已回显「${seed.title}」的提示词与档位；它生成于另一条 AI 通道，输入图请在当前通道重新选。`}
              </p>
            )}

            <div className="mt-4">
              <p className="mb-2 text-xs font-medium">生成方式</p>
              <SegmentedTabs
                value={mode}
                options={[
                  { value: 'text', label: '文生图' },
                  { value: 'image', label: '图生图' },
                  {
                    value: 'repaint',
                    label: '局部重绘',
                    // 功能还在测试期：tab 上挂个「测试」徽标，让用户有预期（出问题别当正式能力用）。
                    trailing: (
                      <span
                        className="shrink-0 rounded-sm border px-1 py-px text-[9px] font-medium leading-none"
                        style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}
                      >
                        测试
                      </span>
                    ),
                    disabled: channel === 'cloud',
                    title: channel === 'cloud'
                      ? 'MO云 通道暂不支持局部重绘'
                      : '涂抹目标图的一部分，只重新生成涂到的地方',
                  },
                ]}
                onChange={setMode}
                size="sm"
                semantic="radio"
                ariaLabel="生成方式"
              />
              <p className="mt-2 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                {mode === 'text'
                  ? '只用提示词生成；另选一张目标图，就会按提示词改这张图。'
                  : mode === 'image'
                    ? '两张图都要：目标图是要改的那张，参考图只提供风格 / 构图。'
                    : '涂抹目标图的一部分，只重新生成涂到的地方。'}
              </p>
              {channel === 'cloud' && (
                <p className="mt-1 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                  局部重绘要把蒙版直接透传给图像服务，目前仅自部署（本地 AI）通道支持。
                </p>
              )}
            </div>

            <div className="mt-4">
              <p className="mb-2 text-xs font-medium">提示词模板</p>
              <SelectDropdown
                value={aiSkillId}
                options={aiSkills.map(item => ({ value: item.id, label: item.name }))}
                onChange={value => handleAiSkillChange(typeof value === 'string' ? value : '')}
                placeholder={loadingAiSkills ? '正在读取 Skill…' : '不使用 Skill，直接填写提示词'}
                clearLabel="不使用 Skill（直接填写提示词）"
                emptyText="还没有「AI生图」类型的 Skill：到「系统设置 → Agent 扩展 → Skills」里给它设置用途类型。"
                size="sm"
                disabled={loadingAiSkills}
                ariaLabel="提示词模板"
              />
            </div>

            <div className="mt-4">
              <p className="mb-2 text-xs font-medium">提示词</p>
              <Textarea
                value={prompt}
                onChange={event => setPrompt(event.target.value)}
                className="min-h-40 w-full resize-y rounded-md p-3 text-sm leading-6"
                style={{ borderColor: 'var(--border)' }}
                placeholder="描述你想生成的图片…"
              />
            </div>

            {promptFields.length > 0 && (
              <div className="mt-4">
                <p className="mb-2 text-xs font-medium">补充参数</p>
                <div className="grid gap-2">
                  {promptFields.map(field => (
                    <label key={field.key} className="flex items-center gap-3">
                      <span
                        className="w-24 shrink-0 truncate text-xs opacity-70"
                        title={field.key}
                      >
                        {field.key}
                      </span>
                      <Input
                        value={fieldValues[field.key] ?? ''}
                        onChange={event => setFieldValues(current => ({ ...current, [field.key]: event.target.value }))}
                        className="h-8 min-w-0 flex-1 rounded-md px-2 text-xs md:text-xs"
                        style={{ borderColor: 'var(--border)' }}
                        placeholder={field.placeholder}
                      />
                    </label>
                  ))}
                </div>
                <p className="mt-2 text-xs opacity-60">留空的字段保持提示词原样。</p>
              </div>
            )}

            {/* 目标图：三档都显示 —— 文生图里可选（选了就变成「按提示词改这张图」），图生图与
                局部重绘里是主输入。它是「要被改的那张」，换掉它必须连蒙版一起作废。 */}
            <ImageSlotField
              title="目标图"
              optional={mode === 'text'}
              hint={target ? `${target.channel === 'cloud' ? '云图库' : '本地资源库'} · 按提示词修改这张图` : undefined}
              emptyHint={`从${channel === 'cloud' ? '云图库' : '本地资源库'}选择目标图`}
              choice={target}
              reading={reading === 'target'}
              onPick={() => setPickerSlot('target')}
              onClear={clearTarget}
            />

            {/* 参考图只有图生图用：局部重绘发两张图会被 provider 直接拒（蒙版只对一张图成立），
                文生图里它不参与生成 —— 两处都不给入口，免得选了一张却不生效。 */}
            {mode === 'image' && (
              <ImageSlotField
                title="参考图"
                hint={reference ? `${reference.channel === 'cloud' ? '云图库' : '本地资源库'} · 只提供风格 / 构图` : undefined}
                emptyHint={`从${channel === 'cloud' ? '云图库' : '本地资源库'}选择参考图`}
                choice={reference}
                reading={reading === 'reference'}
                onPick={() => setPickerSlot('reference')}
                onClear={() => setReference(null)}
              />
            )}

            {mode === 'repaint' && (
              <div className="mt-4">
                <p className="mb-2 text-xs font-medium">重绘区域</p>
                {!target ? (
                  <p className="text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                    先在上面选一张目标图，再涂抹要重绘的区域。
                  </p>
                ) : !targetSize ? (
                  <p className="text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                    正在读取目标图尺寸…
                  </p>
                ) : (
                  <div className="flex items-start gap-3">
                    {/* 回显进来的那条记录只有蒙版、没有笔迹，所以把蒙版本身叠到缩略图上（有笔迹时
                        MaskThumbnail 会忽略它，见 MaskEditorDialog）。 */}
                    <MaskThumbnail
                      imageSrc={target.previewUrl}
                      imageWidth={targetSize.width}
                      imageHeight={targetSize.height}
                      strokes={maskStrokes}
                      maskDataUrl={mask?.dataUrl}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs">
                        {!mask
                          ? '还没有涂抹任何区域'
                          : maskStrokes.length > 0
                            ? `已涂抹 ${maskStrokes.length} 笔，蒙版 ${mask.width}×${mask.height}`
                            : `已回显这条记录的重绘区域，蒙版 ${mask.width}×${mask.height}`}
                      </p>
                      <p className="mt-0.5 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                        高亮的地方由 AI 重新生成，其余部分保持原样；蒙版按目标图的原始尺寸导出。
                      </p>
                      <div className="mt-2 flex gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => setMaskEditorOpen(true)}
                          className="h-auto gap-1 rounded-md bg-transparent px-2 py-1 text-[11px]"
                          style={{ borderColor: 'var(--border)' }}
                        >
                          {/* 回显那份蒙版没有笔迹可续，点进去是一张空画布，所以措辞改成「重新涂抹」。 */}
                          <Paintbrush size={12} className="size-3" />{maskStrokes.length > 0 ? '继续涂抹' : mask ? '重新涂抹' : '涂抹蒙版'}
                        </Button>
                        {(maskStrokes.length > 0 || Boolean(mask)) && (
                          <Button
                            type="button"
                            variant="outline"
                            onClick={clearMask}
                            className="h-auto rounded-md bg-transparent px-2 py-1 text-[11px]"
                            style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}
                          >
                            清空
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="mt-4">
              <p className="mb-2 text-xs font-medium">模型</p>
              {modelsEditable ? (
                <SelectDropdown
                  value={mode === 'repaint' && !selectedModelSupportsRepaint ? '' : selectedModel}
                  options={repaintModelOptions.map(option => ({ value: option.id, label: option.label || option.id }))}
                  onChange={(value) => setSelectedModel(typeof value === 'string' ? value : value[0] ?? '')}
                  placeholder={loadingModels ? '正在读取模型…' : '选择生图模型'}
                  emptyText={mode === 'repaint' ? '没有支持蒙版重绘的模型' : '没有可用的图像模型'}
                  disabled={loadingModels || repaintModelOptions.length === 0}
                  ariaLabel="生图模型"
                  className="w-full"
                />
              ) : (
                <div
                  className="flex h-9 items-center rounded-md border px-3 text-xs"
                  style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}
                >
                  MO云 AI 服务（模型由站点管理员配置）
                </div>
              )}
              {mode === 'repaint' && repaintModelOptions.length > 0 && repaintModelOptions.length < models.options.length && (
                <p className="mt-2 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                  局部重绘只列支持蒙版的模型（百炼：万相图像编辑，如 wanx2.1-imageedit）；其余模型仍可用于文生图 / 图生图。
                </p>
              )}
            </div>

            <div className="mt-4">
              <p className="mb-2 text-xs font-medium">尺寸</p>
              <SegmentedTabs
                value={imageSize}
                options={REPAINT_IMAGE_SIZES.map(size => ({ value: size, label: SIZE_LABELS[size] }))}
                onChange={setImageSize}
                size="sm"
                semantic="radio"
                ariaLabel="生图尺寸"
              />
              {mode === 'repaint' && (
                <p className="mt-2 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                  蒙版按目标图原始尺寸导出，输出尺寸仍取上面这一档；选目标图时已按它的比例挑好最接近的一档。
                </p>
              )}
            </div>

            <div className="mt-4">
              <p className="mb-2 text-xs font-medium">风格</p>
              <div className="flex flex-wrap gap-1.5">
                <ChipButton active={styleId === null} onClick={() => setStyleId(null)}>不指定</ChipButton>
                {REPAINT_STYLE_PRESETS.map(preset => (
                  <ChipButton
                    key={preset.id}
                    active={styleId === preset.id}
                    onClick={() => setStyleId(styleId === preset.id ? null : preset.id)}
                  >
                    {STYLE_LABELS[preset.id] ?? preset.id}
                  </ChipButton>
                ))}
              </div>
            </div>

            {noRepaintModel && (
              <div
                className="mt-3 rounded-md border px-3 py-2 text-[11px]"
                style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}
              >
                <p>局部重绘需要支持蒙版的图像模型（百炼：万相图像编辑，如 wanx2.1-imageedit）；当前模型源里没有这样的图像模型，所以这里没有可选项。</p>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => navigate('/settings')}
                  className="mt-1.5 h-auto gap-1 px-0 text-xs hover:bg-transparent"
                  style={{ color: 'var(--primary)' }}
                >
                  <Settings2 size={12} className="size-3" />前往设置
                </Button>
              </div>
            )}

            {noImageModel && (
              <div
                className="mt-3 rounded-md border px-3 py-2 text-[11px]"
                style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}
              >
                <p>本地 AI 还没有可用的图像模型，生成前请先在设置 › AI 的 Agent 里配置图像模型。</p>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => navigate('/settings')}
                  className="mt-1.5 h-auto gap-1 px-0 text-xs hover:bg-transparent"
                  style={{ color: 'var(--primary)' }}
                >
                  <Settings2 size={12} className="size-3" />前往设置
                </Button>
              </div>
            )}

            <div className="mt-5 flex gap-2">
              <Button
                type="button"
                disabled={!canGenerate}
                onClick={generate}
                className="h-10 min-w-0 flex-1 gap-2 rounded-md text-sm font-medium disabled:opacity-50"
                style={{ backgroundColor: 'var(--primary)', color: 'var(--primary-foreground)' }}
              >
                {busy ? <Loader2 size={15} className="size-[15px] animate-spin" /> : <Sparkles size={15} className="size-[15px]" />}
                {busy
                  ? activeJob?.stage || '正在生成…'
                  : mode === 'repaint'
                    ? '生成图片（局部重绘）'
                    : mode === 'image'
                      ? '生成图片（图生图）'
                      : target ? '生成图片（改目标图）' : '生成图片'}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={!canSave}
                onClick={saveOnly}
                title="仅保存参数，不生成图片"
                className="h-10 shrink-0 gap-1.5 rounded-md bg-transparent px-4 text-sm font-medium disabled:opacity-50"
                style={{ borderColor: 'var(--border)' }}
              >
                <Save size={15} className="size-[15px]" />
                保存
              </Button>
            </div>

            <p className="mt-2 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
              任务在后台运行，可以随时离开本页；进度与结果在「我的作品 → AI图片」里。
            </p>
          </section>

          <section
            className="flex min-h-96 items-center justify-center rounded-lg border"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}
          >
            {image ? (
              <img src={image} alt="生成结果" className="max-h-[70vh] max-w-full object-contain" />
            ) : (
              <div className="px-6 text-center text-xs" style={{ color: 'var(--muted-foreground)' }}>
                {busy
                  ? activeJob?.stage || '正在生成…'
                  : needsTarget && !target
                    ? '先在左侧选择一张目标图'
                    : mode === 'image' && !reference
                      ? '再选一张参考图（只提供风格 / 构图）'
                      : mode === 'repaint' && !mask
                        ? '先在左侧涂抹要重绘的区域'
                        : '生成结果会显示在这里'}
              </div>
            )}
          </section>
        </div>
      </ScrollArea>

      {maskEditorOpen && target && targetSize && (
        <MaskEditorDialog
          // 底图用真正要发出去的那张（data URL）：`previewUrl` 是缩略图，拿它当底图涂抹时
          // 边界会和 provider 看到的那张对不齐。
          imageSrc={target.dataUrl || target.previewUrl}
          imageWidth={targetSize.width}
          imageHeight={targetSize.height}
          initialStrokes={maskStrokes}
          onConfirm={applyMaskStrokes}
          onClose={() => setMaskEditorOpen(false)}
        />
      )}

      {/* 取图复用编辑器素材库那个多来源弹窗：直接把整座资源库（含选择模式）挂进来，
          省掉一套自绘网格；来源按通道裁剪，避免选出当前通道用不了的图。 */}
      <PhotoLibraryDialog
        source={pickerSource}
        existingPhotoIds={[]}
        onImportPhotos={handleCloudPicked}
        onImportLocalAssets={(assets) => void handleLocalPicked(assets)}
        // 关掉时忘掉槽位：留着它会让下一次打开（还没选定槽位）也显示同一个来源。
        onClose={() => setPickerSlot(null)}
      />
    </div>
  )
}
