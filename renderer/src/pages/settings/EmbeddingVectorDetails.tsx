/**
 * 系统设置 · 语义检索 · 向量详情（宫格）。
 *
 * 这个卡片只做一件事：把「这个库里到底编了多少向量」摊开给用户看。数据全部来自
 * 宿主对库文件的只读查询（asset_embeddings / asset_embedding_status），不触发编码、
 * 不启动插件，所以随便刷新也不会烧电。
 *
 * 四个可切换的维度，正好对应向量空间的隔离键：
 *   - 资源库：库文件里的向量是各自的，宿主对非当前库用只读连接打开，不会把当前库关掉；
 *   - 向量模型（model_id）：换模型就是换一套向量（本地 ONNX 的引擎名，或模型站上的模型名），
 *     库里的向量按模型分开存，两个模型的向量永远不互相比较；
 *   - 向量空间（model_version 派生串）：同一个模型下，档位（q4 / int8 / fp32）、维度、
 *     图像网格、模态任一变化都是另一个空间，一个模型可以同时躺着好几个；
 *   - 逐张照片：格子按发现时间倒序，一格一张，颜色即状态；点状态胶囊可按状态筛。
 *
 * 模型与空间是上下两层而不是一张平表：空间的名字（「q4 档 · 含图像 · 256 维 · 50×50」）
 * 里看不出它属于哪个模型，混在一起列会分不清「换的是模型还是档位」。
 *
 * 格子本身带着 assetId 与文件名：悬停报名字、点开查详情，都不需要前端再猜下标。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { createPortal } from 'react-dom'
import { FolderOpen, Loader2, RefreshCw, X } from 'lucide-react'
import { SelectDropdown } from '@/components/ui/SelectDropdown'
import { HoverTip } from '@/components/ui/HoverTip'
import {
  embeddingErrorMessage,
  embeddingVectorAsset,
  embeddingVectorOverview,
  revealEmbeddingVectorAsset,
} from '@/features/library/local/embedding/api'
import type {
  EmbeddingVectorAssetDetail,
  EmbeddingVectorCell,
  EmbeddingVectorOverview,
  EmbeddingVectorScope,
  EmbeddingVectorSpace,
} from '@/features/library/local/embedding/api'
import { btnOutline, btnPrimary, Section, getErrorMessage } from './shared'
import { resolveOverlayZ, useEnclosingOverlayZ } from '@/lib/ui/overlay-layers'

/** 格子颜色。绿=已就绪，深绿=跳过（内容没变），红=失败，黄=待处理，灰=未编码。 */
const CELL_COLORS: Record<string, string> = {
  r: '#3fb950',
  s: '#1a7f37',
  f: '#f85149',
  p: '#d29922',
  '.': 'var(--border)',
}

const CELL_LEGEND: { key: string; label: string }[] = [
  { key: 'r', label: '已就绪' },
  { key: 's', label: '跳过（内容未变）' },
  { key: 'f', label: '失败' },
  { key: 'p', label: '待处理' },
  { key: '.', label: '未编码' },
]

/** 状态单字符的口语名，弹窗里用。 */
const STATUS_LABELS: Record<string, string> = {
  r: '已就绪',
  s: '跳过',
  f: '失败',
  p: '待处理',
  '.': '未编码',
}

const STATUS_TIPS: Record<string, string> = {
  r: '这个空间里已经有它的向量，检索时能被命中。',
  s: '内容哈希没变，上一轮编过就直接沿用，没有重算。',
  f: '上一轮编码失败，原因见下方。修好之后重新发起索引会再试。',
  p: '排进了队列但还没轮到它（这一轮正在跑，或上一轮中途停了）。',
  '.': '这个空间里还没有它的记账行：既没编过，也没失败过。',
}

/** 从派生串（revision+variant+d256+g50+img）里认出口语化的档位名。 */
const VARIANT_LABELS: Record<string, string> = {
  q4: 'q4 档',
  quantized: 'int8 档',
  fp32: 'fp32 档',
}

function variantLabel(modelVersion: string): string {
  for (const part of modelVersion.split('+')) {
    const label = VARIANT_LABELS[part]
    if (label) return label
  }
  return ''
}

/** 空间的一句话身份：档位 · 模态 · 维度（· 网格）。认不出档位时只报模态与维度。 */
function spaceLabel(space: EmbeddingVectorSpace): string {
  const bits: string[] = []
  const variant = variantLabel(space.modelVersion)
  if (variant) bits.push(variant)
  bits.push(space.textOnly ? '仅文本' : '含图像')
  if (space.dim > 0) bits.push(`${space.dim} 维`)
  if (!space.textOnly && space.grid && space.grid > 0) {
    const grid = space.grid
    bits.push(`${grid}×${grid}`)
  }
  return bits.join(' · ')
}

function spaceKey(space: EmbeddingVectorSpace): string {
  return `${space.modelId}|${space.modelVersion}`
}

/**
 * 模型的展示名。`model_id` 是编码器自报的引擎名（本地内置 worker 的 `ENGINE.name`，
 * 或模型站上的模型名），对本地那一份来说它就是权重名，给个正经写法比裸 id 好读。
 * 认不出的（远程模型站的各种名字）原样显示。
 */
const MODEL_LABELS: Record<string, string> = {
  'embeddinggemma-2': 'EmbeddingGemma 2（本地）',
}

function modelLabel(modelId: string): string {
  if (!modelId) return '（未命名模型）'
  return MODEL_LABELS[modelId] ?? modelId
}

/** 数字带千分位：几万条向量时裸读数很难对。 */
function formatCount(value: number): string {
  return value.toLocaleString('zh-CN')
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return unit === 0 ? `${value} ${units[unit]}` : `${value.toFixed(1)} ${units[unit]}`
}

/** 绑定把 Go 的零值时间也成字符串发过来（0001-01-01…），那等于「没有」，不该显示成年份 1。 */
function formatTime(value?: string): string {
  if (!value || value.startsWith('0001-01-01')) return '—'
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return '—'
  return parsed.toLocaleString('zh-CN', { hour12: false })
}

interface StatPillProps {
  label: string
  value: number
  color?: string
  active?: boolean
  onClick?: () => void
}

function StatPill({ label, value, color, active, onClick }: StatPillProps) {
  const content = (
    <>
      <span
        className="h-1.5 w-1.5 shrink-0 rounded-full"
        style={{ backgroundColor: color ?? 'transparent', visibility: color ? 'visible' : 'hidden' }}
      />
      <span className="text-[11px]" style={{ color: 'var(--muted-foreground)' }}>{label}</span>
      <span className="text-xs font-medium tabular-nums" style={{ color: color ?? 'var(--foreground)' }}>
        {formatCount(value)}
      </span>
    </>
  )
  const className = 'flex items-baseline gap-1.5 rounded-md border px-2 py-1'
  const style = {
    borderColor: active ? (color ?? 'var(--primary)') : 'var(--border)',
    backgroundColor: active ? 'var(--accent)' : undefined,
  }
  if (!onClick) {
    return <div className={className} style={style}>{content}</div>
  }
  return (
    <Button variant="ghost" size="sm"
      type="button"
      className={`${className} cursor-pointer transition-colors`}
      style={style}
      title={`只看「${label}」的格子，再点一次取消`}
      aria-pressed={active}
      onClick={onClick}
    >
      {content}
    </Button>
  )
}

export function EmbeddingVectorDetails() {
  const [overview, setOverview] = useState<EmbeddingVectorOverview | null>(null)
  const [libraryId, setLibraryId] = useState('')
  // 向量模型（model_id）与它下面的一档空间（model_version）是两层：同一个模型可以躺着
  // 好几个空间（不同维度 / 网格 / 模态），所以模型单独一个下拉，空间下拉只列它的子树。
  const [model, setModel] = useState('')
  const [space, setSpace] = useState('')
  const [reloadToken, setReloadToken] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('')
  // 存整格而不只是 assetId：详情还没回来（甚至读失败）时，文件名与状态这些已知信息
  // 已经在宫格里了，先拿它渲染，弹窗就不会退化成「这张照片 + 一行报错」。
  const [picked, setPicked] = useState<EmbeddingVectorCell | null>(null)
  // 这层详情是自己 portal 出去的（见文件末尾）：设置弹窗是 z-[170]，写死 z-[80] 会被整块盖住，
  // 所以跟着外层容器浮层抬一档。单独用时仍是原来的 z-[80]。
  const enclosingOverlayZ = useEnclosingOverlayZ()
  const detailZ = resolveOverlayZ(undefined, enclosingOverlayZ)
  const [detail, setDetail] = useState<EmbeddingVectorAssetDetail | null>(null)
  const [detailBusy, setDetailBusy] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [revealError, setRevealError] = useState('')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    // 两个下拉填的是同一件事：空间下拉的 key 里就含着模型。选了模型但还没选空间时只钉
    // 模型，让宿主挑它下面第一个空间（`pickEmbeddingVectorSpace` 走 modelID-only 分支）。
    const [spaceModel, spaceVersion] = space ? space.split('|') : ['', '']
    const modelId = model || spaceModel
    const modelVersion = model && spaceModel === model ? spaceVersion : ''
    embeddingVectorOverview({ libraryId, modelId, modelVersion })
      .then(next => {
        if (cancelled) return
        setOverview(next)
        if (next.error) setError(next.error)
        // 宿主会把「实际选中的库 / 空间」回显回来（留空时由它挑默认值），首屏据此落户。
        if (next.libraryId && next.libraryId !== libraryId) setLibraryId(next.libraryId)
        if (next.selected) {
          const [selectedModel] = next.selected.split('|')
          if (!model) setModel(selectedModel)
          if (!space) setSpace(next.selected)
        }
      })
      .catch(err => {
        if (!cancelled) setError(getErrorMessage(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [libraryId, model, space, reloadToken])

  const libs = overview?.libraries ?? []
  const spaces = overview?.spaces ?? []
  // 一个模型可以有好几个空间（换维度 / 换网格 / 换模态就多一个），先按 model_id 归拢，
  // 空间下拉只列当前模型下的那几个 —— 两层的名字本来就各管一层，混在一张列表里看不出来。
  const modelOptions = useMemo(() => {
    const counts = new Map<string, number>()
    for (const item of spaces) {
      counts.set(item.modelId, (counts.get(item.modelId) ?? 0) + 1)
    }
    return Array.from(counts, ([id, count]) => ({
      value: id,
      label: modelLabel(id),
      // 展示名换成了正经写法，裸 id 仍留在副标题里，排查问题时对得上库里的键。
      meta: MODEL_LABELS[id] ? (count > 1 ? id + ` · ${count} 个空间` : id) : count > 1 ? `${count} 个空间` : undefined,
    }))
  }, [spaces])
  const modelSpaces = useMemo(
    () => (model ? spaces.filter(item => item.modelId === model) : spaces),
    [spaces, model],
  )
  const selected = useMemo(
    () => spaces.find(item => spaceKey(item) === overview?.selected) ?? spaces[0],
    [spaces, overview?.selected],
  )

  const resolvedLibrary = overview?.libraryId || libraryId
  const scope = useMemo<EmbeddingVectorScope>(
    () => ({
      libraryId: resolvedLibrary,
      modelId: selected?.modelId ?? '',
      modelVersion: selected?.modelVersion ?? '',
    }),
    [resolvedLibrary, selected?.modelId, selected?.modelVersion],
  )

  const allCells = useMemo(() => overview?.cells ?? [], [overview?.cells])
  const cells = useMemo(
    () => (filter ? allCells.filter(cell => cell.status === filter) : allCells),
    [allCells, filter],
  )
  const truncated = (overview?.cellsShown ?? 0) < (overview?.cellsTotal ?? 0)
  const accounted = selected ? selected.ready + selected.skipped + selected.failed + selected.pending : 0

  const handleLibraryChange = useCallback((value: string | string[]) => {
    setLibraryId(String(value))
    // 换库必须清掉模型与空间：两个库里的模型 / 空间各不相干，沿用旧 key 只会查空。
    setModel('')
    setSpace('')
    setFilter('')
  }, [])

  const handleModelChange = useCallback((value: string | string[]) => {
    setModel(String(value))
    // 换模型必须清掉空间：旧空间属于上一个模型，钉着它会让宿主退回到它自己的第一项。
    setSpace('')
    setFilter('')
  }, [])

  const handleSpaceChange = useCallback((value: string | string[]) => {
    setSpace(String(value))
    setFilter('')
  }, [])

  const handleFilterPill = useCallback((key: string) => {
    setFilter(current => (current === key ? '' : key))
  }, [])

  const closeDetail = useCallback(() => {
    setPicked(null)
    setDetail(null)
    setDetailError('')
    setRevealError('')
  }, [])

  const handleCellClick = useCallback(
    async (cell: EmbeddingVectorCell) => {
      setPicked(cell)
      setDetail(null)
      setDetailError('')
      setRevealError('')
      setDetailBusy(true)
      try {
        const next = await embeddingVectorAsset(scope, cell.assetId)
        if (next.error) setDetailError(next.error)
        setDetail(next)
      } catch (err) {
        setDetailError(embeddingErrorMessage(err))
      } finally {
        setDetailBusy(false)
      }
    },
    [scope],
  )

  const retryDetail = useCallback(() => {
    if (picked) void handleCellClick(picked)
  }, [handleCellClick, picked])

  const handleReveal = useCallback(async () => {
    if (!picked) return
    setRevealError('')
    try {
      await revealEmbeddingVectorAsset(scope, picked.assetId)
    } catch (err) {
      setRevealError(embeddingErrorMessage(err))
    }
  }, [picked, scope])

  // Esc 关弹窗：对着表格逐行读的时候，手不需要离开键盘去点右上角。
  useEffect(() => {
    if (!picked) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeDetail()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [picked, closeDetail])

  // 用 memo 化的元素数组：悬停只改浮层状态，不该让两千个格子重新 reconcile。
  // 悬停浮层走公共原子 `@/components/ui/HoverTip`（原地复用，不额外包一层 DOM）。
  const cellNodes = useMemo(
    () =>
      cells.map(cell => (
        <HoverTip key={cell.assetId} content={cell.fileName} maxWidth={280} tipClassName="truncate px-1.5 py-1">
          <Button variant="ghost" size="icon-xs"
            type="button"
            aria-label={cell.fileName}
            onClick={() => void handleCellClick(cell)}
            className="h-2.5 w-2.5 shrink-0 cursor-pointer rounded-[2px] focus-visible:outline focus-visible:outline-1"
            style={{
              backgroundColor: CELL_COLORS[cell.status] ?? CELL_COLORS['.'],
              outlineColor: 'var(--ring)',
            }}
          />
        </HoverTip>
      )),
    [cells, handleCellClick],
  )

  // 弹窗标题永远有话说：详情回来了用详情的（权威），没回来就用宫格那一格带来的。
  const pickedName = detail?.fileName || picked?.fileName || '文件信息'
  const pickedStatus = detail?.status || picked?.status || '.'

  return (
    <Section
      title="向量详情"
      description="只读查询当前资源库中的向量编码状态，不会触发任何编码操作。"
      action={
        <Button variant="outline" size="sm"
          type="button"
          className={btnOutline}
          onClick={() => setReloadToken(token => token + 1)}
          disabled={loading}
        >
          {loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
          刷新
        </Button>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px]" style={{ color: 'var(--muted-foreground)' }}>资源库</span>
          <SelectDropdown
            value={libraryId}
            options={libs.map(item => ({
              value: item.libraryId,
              label: item.name || item.path,
              meta: item.current ? '当前' : undefined,
            }))}
            onChange={handleLibraryChange}
            placeholder="当前资源库"
            size="sm"
            ariaLabel="选择资源库"
            className="w-56"
            disabled={libs.length === 0}
          />
          <span className="ml-2 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>向量模型</span>
          <SelectDropdown
            value={model}
            options={modelOptions}
            onChange={handleModelChange}
            placeholder={modelOptions.length === 0 ? '还没有向量模型' : '选择向量模型'}
            size="sm"
            ariaLabel="选择向量模型"
            className="w-56"
            disabled={modelOptions.length === 0}
          />
          <span className="ml-2 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>向量空间</span>
          <SelectDropdown
            value={space}
            options={modelSpaces.map(item => ({ value: spaceKey(item), label: spaceLabel(item) }))}
            onChange={handleSpaceChange}
            placeholder={modelSpaces.length === 0 ? '还没有向量空间' : '选择向量空间'}
            size="sm"
            ariaLabel="选择向量空间"
            className="w-56"
            disabled={modelSpaces.length === 0}
          />
        </div>

        {error && (
          <p className="text-[11px] leading-relaxed" style={{ color: 'var(--destructive)' }}>{error}</p>
        )}

        {!error && !loading && spaces.length === 0 && (
          <p className="text-[11px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
            这个资源库里还没有任何向量。回到资源库底部发起一轮索引，编完之后这里就会出现宫格。
          </p>
        )}

        {selected && (
          <>
            <div className="flex flex-wrap items-center gap-1.5">
              <StatPill label="可编码资源" value={overview?.total ?? 0} />
              <StatPill
                label="已就绪"
                value={selected.ready}
                color={CELL_COLORS.r}
                active={filter === 'r'}
                onClick={() => handleFilterPill('r')}
              />
              <StatPill
                label="跳过"
                value={selected.skipped}
                color={CELL_COLORS.s}
                active={filter === 's'}
                onClick={() => handleFilterPill('s')}
              />
              <StatPill
                label="失败"
                value={selected.failed}
                color={CELL_COLORS.f}
                active={filter === 'f'}
                onClick={() => handleFilterPill('f')}
              />
              <StatPill
                label="待处理"
                value={selected.pending}
                color={CELL_COLORS.p}
                active={filter === 'p'}
                onClick={() => handleFilterPill('p')}
              />
              <StatPill
                label="未编码"
                value={selected.missing}
                color="var(--muted-foreground)"
                active={filter === '.'}
                onClick={() => handleFilterPill('.')}
              />
            </div>

            {filter && (
              <p className="flex items-center gap-2 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                只看「{STATUS_LABELS[filter] ?? filter}」：{formatCount(cells.length)} 格
                {truncated ? `（在已画出的 ${formatCount(allCells.length)} 格里筛）` : ''}
                <Button variant="link" size="sm"
                  type="button"
                  className="underline decoration-dotted"
                  onClick={() => setFilter('')}
                >
                  显示全部
                </Button>
              </p>
            )}

            {cells.length > 0 ? (
              <div
                className="flex max-h-72 flex-wrap gap-[3px] overflow-y-auto rounded-md border p-2"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--background)' }}
                aria-label={`向量覆盖宫格，共 ${cells.length} 格`}
              >
                {cellNodes}
              </div>
            ) : (
              <p className="text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                {filter ? '这个状态下没有格子。' : '这个空间还没有记账行，宫格是空的。'}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {CELL_LEGEND.map(item => (
                <span key={item.key} className="flex items-center gap-1 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                  <span className="h-2.5 w-2.5 rounded-[2px]" style={{ backgroundColor: CELL_COLORS[item.key] }} />
                  {item.label}
                </span>
              ))}
            </div>

            <p className="text-[11px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
              {truncated
                ? `按发现时间倒序只画了最近 ${formatCount(overview?.cellsShown ?? 0)} 张（共 ${formatCount(overview?.cellsTotal ?? 0)} 张）。`
                : `覆盖全部 ${formatCount(overview?.cellsShown ?? 0)} 张可见资源。`}
              {' '}向量行数 {formatCount(selected.count)}，状态记账 {formatCount(accounted)}。
              {' '}点格子看文件信息、并在文件管理器里定位，悬停看文件名。
              {' '}空间标识 <span className="font-mono">{selected.modelId} / {selected.modelVersion}</span>
            </p>
          </>
        )}
      </div>

      {picked &&
        createPortal(
          <div
            className="fixed inset-0 z-[80] flex items-center justify-center p-5"
            role="dialog"
            aria-modal="true"
            style={detailZ === null ? undefined : { zIndex: detailZ }}
          >
            <div
              className="absolute inset-0"
              style={{ backgroundColor: 'rgb(0 0 0 / 0.45)' }}
              onClick={closeDetail}
            />
            <div
              className="relative z-10 flex max-h-[calc(100vh_-_2.5rem)] w-full max-w-xl flex-col overflow-hidden rounded-xl border shadow-2xl"
              style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
            >
              <div
                className="flex shrink-0 items-start justify-between gap-3 border-b px-4 py-3"
                style={{ borderColor: 'var(--border)' }}
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium" title={pickedName}>
                    {pickedName}
                  </p>
                  <p className="mt-0.5 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                    向量状态 · {STATUS_LABELS[pickedStatus] ?? '未编码'}
                  </p>
                </div>
                <Button variant="ghost" size="icon-sm"
                  type="button"
                  className="shrink-0 rounded p-1 hover:bg-secondary"
                  onClick={closeDetail}
                  aria-label="关闭"
                >
                  <X size={14} />
                </Button>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
                {detailBusy && (
                  <p className="flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                    <Loader2 size={12} className="animate-spin" />
                    正在读取照片信息…
                  </p>
                )}

                {!detailBusy && detailError && (
                  <div className="space-y-3">
                    {/* 读不到详情，也不是什么都不给：文件名与状态是宫格带过来的，先摆上。 */}
                    <dl className="grid grid-cols-[5.5rem_1fr] gap-x-3 gap-y-1.5 text-[11px]">
                      <DetailRow label="文件名" value={pickedName} />
                      <DetailRow label="向量状态" value={STATUS_LABELS[pickedStatus] ?? '未编码'} />
                    </dl>
                    <p className="text-[11px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
                      {STATUS_TIPS[pickedStatus] ?? ''}
                    </p>
                    <div className="rounded-md border px-2.5 py-2" style={{ borderColor: 'var(--destructive)' }}>
                      <p className="text-[11px] font-medium" style={{ color: 'var(--destructive)' }}>没能读到详细信息</p>
                      <p className="mt-1 break-all text-[11px] leading-relaxed" style={{ color: 'var(--destructive)' }}>
                        {detailError}
                      </p>
                    </div>
                  </div>
                )}

                {!detailBusy && detail && !detailError && (
                  <div className="space-y-3">
                    <p className="text-[11px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
                      {STATUS_TIPS[detail.status] ?? ''}
                    </p>

                    <dl className="grid grid-cols-[5.5rem_1fr] gap-x-3 gap-y-1.5 text-[11px]">
                      <DetailRow label="文件名" value={detail.fileName} />
                      {detail.displayTitle && <DetailRow label="标题" value={detail.displayTitle} />}
                      <DetailRow label="相对路径" value={detail.relativePath} mono />
                      <DetailRow label="完整路径" value={detail.absolutePath} mono />
                      <DetailRow label="大小" value={formatBytes(detail.byteSize)} />
                      <DetailRow label="修改时间" value={formatTime(detail.modifiedAt)} />
                      <DetailRow label="发现时间" value={formatTime(detail.discoveredAt)} />
                      {detail.category && <DetailRow label="文件类型" value={detail.category} />}
                      {detail.dim ? <DetailRow label="向量维度" value={`${detail.dim} 维`} /> : null}
                      {detail.grid ? <DetailRow label="图像网格" value={`${detail.grid}×${detail.grid}`} /> : null}
                      <DetailRow label="编完时间" value={formatTime(detail.indexedAt)} />
                      {detail.contentHash && <DetailRow label="内容哈希" value={detail.contentHash.slice(0, 16)} mono />}
                    </dl>

                    {detail.errorText && (
                      <div className="rounded-md border px-2.5 py-2" style={{ borderColor: 'var(--destructive)' }}>
                        <p className="text-[11px] font-medium" style={{ color: 'var(--destructive)' }}>失败原因</p>
                        <p className="mt-1 break-all text-[11px] leading-relaxed" style={{ color: 'var(--destructive)' }}>
                          {detail.errorText}
                        </p>
                      </div>
                    )}

                    {revealError && (
                      <p className="text-[11px] leading-relaxed" style={{ color: 'var(--destructive)' }}>{revealError}</p>
                    )}
                  </div>
                )}
              </div>

              <div
                className="flex shrink-0 items-center justify-end gap-2 border-t px-4 py-3"
                style={{ borderColor: 'var(--border)' }}
              >
                <Button variant="outline" size="sm" type="button" className={btnOutline} onClick={closeDetail}>关闭</Button>
                {detailError && (
                  <Button variant="outline" size="sm" type="button" className={btnOutline} onClick={retryDetail} disabled={detailBusy}>
                    {detailBusy ? <Loader2 size={12} className="animate-spin" /> : null}
                    重试读取
                  </Button>
                )}
                <Button variant="default" size="sm"
                  type="button"
                  className={btnPrimary}
                  onClick={() => void handleReveal()}
                  disabled={detailBusy}
                >
                  <FolderOpen size={12} />
                  在文件管理器中显示
                </Button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </Section>
  )
}

function DetailRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <>
      <dt style={{ color: 'var(--muted-foreground)' }}>{label}</dt>
      <dd className={`min-w-0 break-all ${mono ? 'font-mono' : ''}`} style={{ color: 'var(--foreground)' }}>
        {value || '—'}
      </dd>
    </>
  )
}