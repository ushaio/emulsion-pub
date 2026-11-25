import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { Check, CheckCircle, Filter, Star, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useLibraryBrowseBoundary } from '@/components/ui/library'
import { Toggle as TogglePrimitive } from '@/components/ui/toggle'
import { useLanguage } from '@/contexts/LanguageContext'
import { cn } from '@/lib/utils'
import type { AssetStructuredFilters, LocalAsset } from '@/features/library/local/types'
import type { LocalLibraryCopy } from '@/features/library/local/copy'
import { listPeopleGroups, type PersonGroupDTO } from '@/features/library/local/people/api'
import { peopleCopy } from '@/features/library/local/people/copy'

interface Props {
  copy: LocalLibraryCopy
  filters: AssetStructuredFilters
  /** 网格当前持有的资产，用于推导相机/镜头的「库中已有取值」提示。 */
  assets: LocalAsset[]
  onChange: (filters: AssetStructuredFilters) => void
  onClear: () => void
  /**
   * 「仅显示带片段」是视频视图专属的浏览范围开关（和「仅显示照片」同类，不是按属性收窄的
   * 筛选条件），因此不计入徽标。放这里而不是工具栏，是为了让工具栏在所有视图下长得一模一样：
   * 它原本挂在工具栏里，只在视频视图出现，会挤掉搜索框（flex-1）的宽度，
   * 使得切到视频视图时整排控件横向抖动。非视频视图不渲染（showClipsOnly=false）。
   */
  clipsOnly?: boolean
  onClipsOnlyChange?: (value: boolean) => void
  showClipsOnly?: boolean
}

type FilterKey = keyof AssetStructuredFilters

const COLORS = ['red', 'yellow', 'green', 'blue', 'purple'] as const

/**
 * 文件格式分两组平铺，而不是把 14 个开关堆成一堵墙。
 * RAW 名单与 Go 侧 isRAWFormat 完全一致 —— 那也正是「只有内嵌预览、没有可编辑像素」
 * 的那一批，所以这样分组不只是好看，含义也自洽。
 */
const COMMON_FORMATS = ['jpeg', 'png', 'bmp', 'gif', 'webp', 'tiff', 'heif', 'avif']
const RAW_FORMATS = ['cr2', 'cr3', 'nef', 'arw', 'dng', 'raf', 'rw2', '3fr']

/** 画面方向是单选：后端 buildAssetWhere 用 switch 取单值，故做成「不限 + 三选一」。 */
const ORIENTATION_FILTERS = [
  { value: 'landscape', labelKey: 'landscape' },
  { value: 'portrait', labelKey: 'portrait' },
  { value: 'square', labelKey: 'square' },
] as const

/**
 * 尺寸筛选改成「常用画面比例」一键点选，取代宽/高两个数值区间输入框。
 * 值形如 `16:9`，多选为「任一命中」；后端把 width/height 折算成比值后带 ±2% 容差匹配。
 * 横向与纵向比例分列，方便一眼挑到竖图/横图。
 */
const ASPECT_RATIO_FILTERS = [
  { label: '1:1', value: '1:1' },
  { label: '4:3', value: '4:3' },
  { label: '3:2', value: '3:2' },
  { label: '16:9', value: '16:9' },
  { label: '5:4', value: '5:4' },
  { label: '21:9', value: '21:9' },
  { label: '3:4', value: '3:4' },
  { label: '2:3', value: '2:3' },
  { label: '9:16', value: '9:16' },
] as const

/** 预览状态可多选（后端按 IN 过滤）。取值就是后端实际会写入的那四个。 */
const PREVIEW_STATUS_FILTERS = [
  { value: 'pending', labelKey: 'preview_pending' },
  { value: 'generating', labelKey: 'preview_generating' },
  { value: 'ready', labelKey: 'preview_ready' },
  { value: 'unavailable', labelKey: 'preview_unavailable' },
] as const

/** 「库中已有取值」一次最多提示几个，机型很多时不至于把面板撑满。 */
const SUGGESTION_LIMIT = 8

function numberValue(value: string) {
  if (value.trim() === '') return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function dateInputValue(value?: number) {
  if (value === undefined) return ''
  const date = new Date(value)
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function dateMilliseconds(value: string, endOfDay = false) {
  if (!value) return undefined
  const timestamp = new Date(`${value}T00:00:00`).getTime()
  return Number.isFinite(timestamp) ? timestamp + (endOfDay ? 86_399_999 : 0) : undefined
}

function activeCount(filters: AssetStructuredFilters) {
  // 「仅显示照片」是浏览范围开关（决定库里什么算一个条目），与工具栏的
  // 「不显示子文件夹」同类，不是按属性收窄的筛选条件 ⇒ 不计入徽标，也不出现在 chips 里。
  // 只有勾选它时才生效（见下方复选框），未设置即表示不过滤。
  const { photosOnly: _photosOnly, ...rest } = filters
  return Object.values(rest).filter((value) => Array.isArray(value) ? value.length > 0 : value !== undefined).length
}

function toggleValue(values: string[] | undefined, value: string) {
  const current = values ?? []
  return current.includes(value) ? current.filter((item) => item !== value) : [...current, value]
}

/** 逗号分隔（半角/全角都认）→ 去重后的取值数组。 */
function splitList(text: string) {
  return [...new Set(text.split(/[,，]/).map((item) => item.trim()).filter(Boolean))]
}

/**
 * 逗号分隔的取值输入（保留原有契约，占位符也写明了这一点），额外提供「库中已有取值」
 * 候选：点一下追加进草稿，仍可自由输入任意值。
 *
 * 候选按钮用 onMouseDown + preventDefault 拦住默认可聚焦行为 —— 否则点击会先把输入框
 * blur 掉、把半成品草稿提交出去。也正因为要照顾草稿，顺手把 Enter 也接上提交，
 * 不必非得失焦。
 */
function TextListInput({ value, placeholder, suggestions, suggestionLabel, onCommit }: {
  value?: string[]
  placeholder: string
  suggestions: string[]
  suggestionLabel: string
  onCommit: (value: string[] | undefined) => void
}) {
  const initialText = (value ?? []).join(', ')
  const [draft, setDraft] = useState({ initialText, text: initialText })
  const text = draft.initialText === initialText ? draft.text : initialText
  const commit = () => {
    const next = splitList(text)
    onCommit(next.length ? next : undefined)
  }
  const used = new Set(splitList(text))
  const options = suggestions.filter((item) => !used.has(item)).slice(0, SUGGESTION_LIMIT)
  return (
    <div className="space-y-1">
      <Input
        value={text}
        placeholder={placeholder}
        onChange={(event) => setDraft({ initialText, text: event.target.value })}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return
          event.preventDefault()
          commit()
        }}
        className="h-8 bg-input px-2 text-xs md:text-xs"
      />
      {options.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          <span className="shrink-0 text-[9px]" style={{ color: 'var(--muted-foreground)' }}>{suggestionLabel}</span>
          {options.map((option) => (
            <Button
              key={option}
              type="button"
              variant="outline"
              size="xs"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setDraft({ initialText, text: text ? `${text}, ${option}` : option })}
              className="max-w-[10rem] truncate px-1.5 text-[10px]"
              title={option}
            >
              {option}
            </Button>
          ))}
        </div>
      )}
    </div>
  )
}

export function LocalAssetFilters({ copy, filters, assets, onChange, onClear, clipsOnly, onClipsOnlyChange, showClipsOnly }: Props) {
  /**
   * 面板的开合、外部点击与 Escape 关闭都交给 Nova Popover（Radix DismissableLayer），
   * 因此这里不再手写 pointerdown/keydown 监听与 ref 包围盒判断。
   */
  const [open, setOpen] = useState(false)
  // 面板只许待在文件浏览区里：按钮在工具栏末尾，按窗口避让会把它推到侧栏/详情栏上面（见 hook 注释）。
  const { setTriggerRef, boundary } = useLibraryBrowseBoundary(open)
  const location = useLocation()
  // 资源库是 keep-alive：切到其它功能菜单时只隐藏、不卸载，而 Popover portal 到 document.body，
  // 若不主动关闭，跳转后这个浮窗会变成孤儿残留并回弹为可见（先“关一下”再“重新打开”）。
  // 用 router 的 location 变化监听「离开当前页面」——必须用 useLocation，因为侧栏导航走
  // history.pushState，不会触发 window 的 hashchange/popstate。
  useEffect(() => {
    setOpen(false)
  }, [location.pathname, location.search])
  const count = activeCount(filters)
  const { lang } = useLanguage()
  const peopleLabels = peopleCopy[lang]
  const [people, setPeople] = useState<PersonGroupDTO[]>([])

  // 人物筛选的候选只有一个来源：后端分组列表。没有做过人脸分析时它就是空数组，
  // 于是这一节自动消失，不需要额外的开关或权限判断。必须挂载即取（而不是等面板打开），
  // 否则已选人物时 chips 只能显示裸 id。
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const groups = await listPeopleGroups({ state: '' })
        if (!cancelled) setPeople(groups)
      } catch {
        // 人脸功能不可用时保持空列表：筛选面板里就不出现人物一节。
        if (!cancelled) setPeople([])
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const personName = (personId?: string) => {
    if (!personId) return ''
    const match = people.find((group) => group.personId === personId)
    return match?.name?.trim() || peopleLabels.unnamed
  }

  /**
   * 人物一节只列两类：起了名的人，和一个「待命名」。
   *
   * 未命名的分组在人物视图里是各自的簇（要逐个命名、合并），但在筛选里它们没有可分辨的
   * 身份 —— 全都叫「待命名」，逐条列出来就是一排一模一样的按钮，点哪个都看不出区别。
   * 所以这类收成一个按键，按 `personUnnamed` 这一整类去筛（后端同样按「所有未命名分组」取并集）。
   */
  const namedPeople = useMemo(
    () => people.filter((group) => (group.name ?? '').trim().length > 0),
    [people]
  )
  const hasUnnamedPeople = useMemo(
    () => people.some((group) => (group.name ?? '').trim().length === 0),
    [people]
  )
  /** 人物是单选：选谁就清掉另外两种取值，三者互斥。 */
  const selectPerson = (patch: Pick<AssetStructuredFilters, 'personId' | 'personUnnamed'>) => {
    const next = { ...filters, ...patch }
    if (!patch.personId) delete next.personId
    if (!patch.personUnnamed) delete next.personUnnamed
    onChange(next)
  }

  // 相机/镜头没有后端取值接口（不存在 facets 端点），候选值只能从网格已加载的资产里推导。
  // 工作台在首屏之后会把当前查询的剩余页续抓完，所以这里基本等同于全库取值。
  //
  // 注意候选值会随筛选「级联缩小」：筛了 Canon 之后，候选里就只剩 Canon 的机型。
  // 这正是输入框（而非下拉多选）的理由 —— 级联只让**提示**变少，不会阻断输入任意值；
  // 若做成下拉多选，想追加第二个品牌就必须先清掉当前条件，等于走进死胡同。
  // 开销：assets 每次追加一页都会重算一次集合（O(n)），几千张量级下可忽略。
  const cameraSuggestions = useMemo(() => {
    const makes = new Set<string>()
    const models = new Set<string>()
    const lenses = new Set<string>()
    for (const asset of assets) {
      if (asset.exif?.cameraMake) makes.add(asset.exif.cameraMake)
      if (asset.exif?.cameraModel) models.add(asset.exif.cameraModel)
      if (asset.exif?.lensModel) lenses.add(asset.exif.lensModel)
    }
    const sorted = (values: Set<string>) => Array.from(values).sort((a, b) => a.localeCompare(b))
    return { makes: sorted(makes), models: sorted(models), lenses: sorted(lenses) }
  }, [assets])

  // chips 里的取值回显：认不出来就原样显示，保证至少不丢信息。
  const orientationLabel = (value?: string) => {
    const match = ORIENTATION_FILTERS.find((item) => item.value === value)
    return match ? copy[match.labelKey] : (value ?? '')
  }
  const previewStatusLabel = (value: string) => {
    const match = PREVIEW_STATUS_FILTERS.find((item) => item.value === value)
    return match ? copy[match.labelKey] : value
  }

  const update = <K extends FilterKey>(key: K, value: AssetStructuredFilters[K]) => {
    const next = { ...filters, [key]: value }
    if (value === undefined || (Array.isArray(value) && value.length === 0)) delete next[key]
    onChange(next)
  }
  const removeMany = (...keys: FilterKey[]) => {
    const next = { ...filters }
    keys.forEach((key) => delete next[key])
    onChange(next)
  }
  /** 评分改为一排星：点第 N 颗＝「≥N 星」，再点一次取消；「未评分」＝恰好 0 星。 */
  const setRating = (min?: number, max?: number) => {
    const next = { ...filters }
    if (min === undefined) delete next.ratingMin; else next.ratingMin = min
    if (max === undefined) delete next.ratingMax; else next.ratingMax = max
    onChange(next)
  }

  const chips = (() => {
    const result: Array<{ key: string, label: string, remove: () => void }> = []
    /** 数值区间的回显，如「800–4096」「≥800」「≤4096」。 */
    const range = (min?: number, max?: number) => {
      if (min !== undefined && max !== undefined) return `${min}–${max}`
      if (min !== undefined) return `≥${min}`
      return `≤${max}`
    }
    const ratingMin = filters.ratingMin as number | undefined
    const ratingMax = filters.ratingMax as number | undefined
    if (ratingMin !== undefined || ratingMax !== undefined) {
      const label = ratingMax === undefined
        ? `${copy.filterRating}: ${ratingMin}+`
        : ratingMin === undefined
          ? `${copy.filterRating}: ≤${ratingMax}`
          : ratingMin === ratingMax
            ? ratingMin === 0 ? `${copy.filterRating}: ${copy.unrated}` : `${copy.filterRating}: ${ratingMin}`
            : `${copy.filterRating}: ${ratingMin}–${ratingMax}`
      result.push({ key: 'rating', label, remove: () => removeMany('ratingMin', 'ratingMax') })
    }
    if (filters.colorLabels?.length) result.push({ key: 'colors', label: `${copy.filterColor}: ${filters.colorLabels.join('/')}`, remove: () => update('colorLabels', undefined) })
    if (filters.uploadStatus && filters.uploadStatus !== 'all') result.push({ key: 'uploadStatus', label: filters.uploadStatus === 'uploaded' ? copy.filterUploaded : copy.filterNotUploaded, remove: () => update('uploadStatus', undefined) })
    if (filters.formats?.length) result.push({ key: 'formats', label: `${copy.filterFormat}: ${filters.formats.join('/')}`, remove: () => update('formats', undefined) })
    if (filters.capturedFromMs !== undefined || filters.capturedToMs !== undefined) result.push({ key: 'captured', label: copy.filterCapturedDate, remove: () => removeMany('capturedFromMs', 'capturedToMs') })
    if (filters.discoveredFromMs !== undefined || filters.discoveredToMs !== undefined) result.push({ key: 'discovered', label: copy.filterDiscoveredDate, remove: () => removeMany('discoveredFromMs', 'discoveredToMs') })
    if (filters.cameraMakes?.length) result.push({ key: 'make', label: `${copy.filterCameraMake}: ${filters.cameraMakes.join('/')}`, remove: () => update('cameraMakes', undefined) })
    if (filters.cameraModels?.length) result.push({ key: 'model', label: `${copy.filterCameraModel}: ${filters.cameraModels.join('/')}`, remove: () => update('cameraModels', undefined) })
    if (filters.lensModels?.length) result.push({ key: 'lens', label: `${copy.filterLens}: ${filters.lensModels.join('/')}`, remove: () => update('lensModels', undefined) })
    if (filters.orientation) result.push({ key: 'orientation', label: `${copy.filterOrientation}: ${orientationLabel(filters.orientation)}`, remove: () => update('orientation', undefined) })
    if (filters.aspectRatios?.length) result.push({ key: 'aspect', label: `${copy.filterAspect}: ${filters.aspectRatios.join('/')}`, remove: () => update('aspectRatios', undefined) })
    if (filters.previewStatuses?.length) result.push({ key: 'previewStatuses', label: `${copy.filterPreview}: ${filters.previewStatuses.map(previewStatusLabel).join('/')}`, remove: () => update('previewStatuses', undefined) })
    if (filters.personId) result.push({ key: 'personId', label: `${peopleLabels.navLabel}: ${personName(filters.personId)}`, remove: () => update('personId', undefined) })
    if (filters.personUnnamed) result.push({ key: 'personUnnamed', label: `${peopleLabels.navLabel}: ${peopleLabels.unnamed}`, remove: () => update('personUnnamed', undefined) })
    return result
  })()

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          ref={setTriggerRef}
          type="button"
          variant="outline"
          size="default"
          title={count > 0 ? `${copy.filters} (${count})` : copy.filters}
          className={cn(
            'h-8 shrink-0 gap-1.5 rounded-lg px-2.5 text-xs transition-all',
            'focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50',
            count > 0
              ? 'border-primary/30 bg-primary/10 font-medium text-primary hover:border-primary/40 hover:bg-primary/15 dark:border-primary/40 dark:bg-primary/15 dark:hover:bg-primary/20'
              : 'border-input bg-input/40 font-normal text-muted-foreground hover:bg-muted hover:text-foreground data-[state=open]:border-ring/50 data-[state=open]:bg-muted data-[state=open]:text-foreground dark:bg-input/30'
          )}
        >
          <Filter className={cn('size-3.5', count > 0 ? 'text-primary' : 'text-muted-foreground')} />
          <span>{copy.filters}</span>
          {count > 0 && (
            <span className="flex size-4 items-center justify-center rounded-full bg-primary text-[10px] font-semibold leading-none text-primary-foreground shadow-2xs">
              {count}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        collisionPadding={16}
        collisionBoundary={boundary}
        instantClose
        aria-label={copy.filters}
        className="flex max-h-[min(60vh,32rem)] w-[min(54rem,calc(100vw-2rem))] max-w-(--radix-popover-content-available-width) flex-col gap-0 overflow-hidden p-0"
      >
          <div className="flex items-start justify-between gap-4 px-4 pb-3 pt-4">
            <div>
              <h2 className="text-sm font-semibold">{copy.filters}</h2>
              <p className="mt-0.5 text-[10px] text-muted-foreground">{copy.filterLogicHint}</p>
            </div>
            <Button type="button" variant="ghost" size="icon-sm" onClick={() => setOpen(false)} aria-label={copy.closeFilters}><X size={15} /></Button>
          </div>

          {/* 分区顺序按「内容 → 拍摄 → 状态 → 时间 → 整理」推进：先确定在看哪些素材，
              再收窄拍摄条件，然后是它的存在状态，最后是时间与人工标记。
              自动流式排布（auto-fit），窄面板下自动退成单列。 */}
          <div className="min-h-0 flex-1 overflow-auto px-4 pb-4">
          <div className="grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-x-6 gap-y-5">
            {/* 两个浏览范围开关并排：「仅显示照片」常驻，「仅显示带片段」只在视频视图出现
                （它不是条件收窄，而是「什么算一个条目」，故都不计入徽标）。 */}
            <div className="col-span-full flex flex-wrap items-center gap-x-6 gap-y-2">
              <label className="flex cursor-pointer items-center gap-2 text-[11px]">
                {/* 默认不勾选。取消勾选时把该项从筛选里移除（而不是留一个 false），
                    这样「有效筛选数」与发给后端的查询都不会带上失效项。 */}
                <Checkbox
                  checked={filters.photosOnly === true}
                  onCheckedChange={(checked) => update('photosOnly', checked === true ? true : undefined)}
                  className="size-3.5"
                />
                {copy.photosOnly}
              </label>
              {showClipsOnly && (
                <label className="flex cursor-pointer items-center gap-2 text-[11px]">
                  <Checkbox
                    checked={clipsOnly === true}
                    onCheckedChange={(checked) => onClipsOnlyChange?.(checked === true)}
                    className="size-3.5"
                  />
                  {copy.clips.filterWithClips}
                </label>
              )}
            </div>
            <FilterSection title={copy.filterFormat}>
              <div className="space-y-2">
                <FormatToggles label={copy.filterFormatCommon} formats={COMMON_FORMATS} selected={filters.formats} onToggle={(format) => update('formats', toggleValue(filters.formats, format))} />
                <FormatToggles label={copy.filterFormatRaw} formats={RAW_FORMATS} selected={filters.formats} onToggle={(format) => update('formats', toggleValue(filters.formats, format))} />
              </div>
            </FilterSection>
            <FilterSection title={copy.filterOrientation}>
              <div className="flex flex-wrap gap-1">
                {/* 单选：后端 switch 只认一个值，且传未知值会直接报错 ⇒ 必须给「不限」出口。 */}
                <Toggle active={!filters.orientation} onClick={() => update('orientation', undefined)}>{copy.any}</Toggle>
                {ORIENTATION_FILTERS.map((item) => (
                  <Toggle key={item.value} active={filters.orientation === item.value} onClick={() => update('orientation', filters.orientation === item.value ? undefined : item.value)}>{copy[item.labelKey]}</Toggle>
                ))}
              </div>
            </FilterSection>
            <FilterSection title={copy.filterAspect}>
              <div className="flex flex-wrap gap-1">
                {ASPECT_RATIO_FILTERS.map((item) => (
                  <Toggle key={item.value} active={filters.aspectRatios?.includes(item.value) ?? false} onClick={() => update('aspectRatios', toggleValue(filters.aspectRatios, item.value))}>{item.label}</Toggle>
                ))}
              </div>
            </FilterSection>
            <FilterSection title={copy.filterCamera}>
              <div className="space-y-2">
                <CameraTagGroup label={copy.filterCameraMake} values={cameraSuggestions.makes} selected={filters.cameraMakes} emptyHint={copy.filterCameraNoValues} onToggle={(value) => update('cameraMakes', toggleValue(filters.cameraMakes, value))} />
                <CameraTagGroup label={copy.filterCameraModel} values={cameraSuggestions.models} selected={filters.cameraModels} emptyHint={copy.filterCameraNoValues} onToggle={(value) => update('cameraModels', toggleValue(filters.cameraModels, value))} />
                <CameraTagGroup label={copy.filterLens} values={cameraSuggestions.lenses} selected={filters.lensModels} emptyHint={copy.filterCameraNoValues} onToggle={(value) => update('lensModels', toggleValue(filters.lensModels, value))} />
              </div>
            </FilterSection>
            <FilterSection title={copy.filterUploadStatus}>
              <div className="flex flex-wrap gap-1">
                <Toggle active={!filters.uploadStatus || filters.uploadStatus === 'all'} onClick={() => update('uploadStatus', undefined)}>{copy.any}</Toggle>
                <Toggle active={filters.uploadStatus === 'uploaded'} onClick={() => update('uploadStatus', 'uploaded')}>{copy.filterUploaded}</Toggle>
                <Toggle active={filters.uploadStatus === 'not-uploaded'} onClick={() => update('uploadStatus', 'not-uploaded')}>{copy.filterNotUploaded}</Toggle>
              </div>
            </FilterSection>
            <FilterSection title={copy.filterPreview}>
              <div className="flex flex-wrap gap-1">
                {PREVIEW_STATUS_FILTERS.map((item) => (
                  <Toggle key={item.value} active={filters.previewStatuses?.includes(item.value) ?? false} onClick={() => update('previewStatuses', toggleValue(filters.previewStatuses, item.value))}>{copy[item.labelKey]}</Toggle>
                ))}
              </div>
            </FilterSection>
            <FilterSection title={copy.filterCapturedDate}>
              <DateRange from={filters.capturedFromMs} to={filters.capturedToMs} copy={copy} onFrom={(value) => update('capturedFromMs', value)} onTo={(value) => update('capturedToMs', value)} />
            </FilterSection>
            <FilterSection title={copy.filterDiscoveredDate}>
              <DateRange from={filters.discoveredFromMs} to={filters.discoveredToMs} copy={copy} onFrom={(value) => update('discoveredFromMs', value)} onTo={(value) => update('discoveredToMs', value)} />
            </FilterSection>
            <FilterSection title={copy.filterRating}>
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-0.5" role="group" aria-label={copy.filterRating}>
                  {[1, 2, 3, 4, 5].map((value) => {
                    const active = filters.ratingMin === value && filters.ratingMax === undefined
                    const filled = (filters.ratingMin ?? 0) >= value && filters.ratingMax === undefined
                    return (
                      <button
                        key={value}
                        type="button"
                        title={`${value}+ ${copy.rating}`}
                        aria-label={`${value}+ ${copy.rating}`}
                        aria-pressed={active}
                        onClick={() => (active ? setRating(undefined, undefined) : setRating(value, undefined))}
                        className="rounded p-0.5 transition-transform hover:scale-110 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
                        style={{ color: filled ? 'var(--primary)' : 'var(--muted-foreground)' }}
                      >
                        <Star size={16} fill={filled ? 'var(--primary)' : 'none'} />
                      </button>
                    )
                  })}
                </div>
                <Toggle active={filters.ratingMin === 0 && filters.ratingMax === 0} onClick={() => (filters.ratingMin === 0 && filters.ratingMax === 0 ? setRating(undefined, undefined) : setRating(0, 0))}>{copy.unrated}</Toggle>
              </div>
            </FilterSection>
            <FilterSection title={copy.filterColor}>
              <div className="flex flex-wrap gap-2">
                {COLORS.map((color) => {
                  const active = filters.colorLabels?.includes(color) ?? false
                  return (
                    <Button
                      key={color}
                      type="button"
                      variant="ghost"
                      onClick={() => update('colorLabels', toggleValue(filters.colorLabels, color))}
                      title={copy[color]}
                      aria-label={copy[color]}
                      aria-pressed={active}
                      className="size-6 shrink-0 rounded-full p-0 transition-transform hover:scale-110 hover:bg-transparent"
                      style={{
                        backgroundColor: color,
                        borderColor: active ? 'var(--foreground)' : 'var(--border)',
                        boxShadow: active ? '0 0 0 2px var(--background), 0 0 0 4px var(--foreground)' : undefined,
                      }}
                    >
                      {active && <Check size={13} className="absolute inset-0 m-auto" style={{ color: 'var(--background)', filter: 'drop-shadow(0 0 1px var(--foreground))' }} />}
                    </Button>
                  )
                })}
              </div>
            </FilterSection>
            {people.length > 0 && (
              <FilterSection title={peopleLabels.navLabel}>
                <div className="flex flex-wrap gap-1">
                  <Toggle
                    active={!filters.personId && !filters.personUnnamed}
                    onClick={() => selectPerson({ personId: undefined, personUnnamed: undefined })}
                  >
                    {copy.any}
                  </Toggle>
                  {namedPeople.map((person) => (
                    <Toggle
                      key={person.personId}
                      active={filters.personId === person.personId}
                      onClick={() => selectPerson({
                        personId: filters.personId === person.personId ? undefined : person.personId,
                        personUnnamed: undefined,
                      })}
                    >
                      {person.name?.trim()}
                    </Toggle>
                  ))}
                  {hasUnnamedPeople && (
                    <Toggle
                      active={filters.personUnnamed === true}
                      onClick={() => selectPerson({
                        personId: undefined,
                        personUnnamed: filters.personUnnamed === true ? undefined : true,
                      })}
                    >
                      {peopleLabels.unnamed}
                    </Toggle>
                  )}
                </div>
              </FilterSection>
            )}
          </div>
          </div>

          <div className="flex items-center gap-3 border-t px-4 py-3">
            <Button type="button" variant="outline" size="xs" disabled={count === 0} onClick={onClear} className="shrink-0 gap-1 text-[10px]"><X size={11} />{copy.clearFilters}</Button>
            {/* 已选条件回显：放在「清除」按钮右侧横向排开，省去顶部整行空间；点一下即摘掉该条件
                （胶囊在 Popover 内容之内，点击不会被判成点到面板外面而关闭面板）。 */}
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5" aria-live="polite">
              {chips.map((chip) => (
                <Badge key={chip.key} asChild variant="outline" className="cursor-pointer gap-1 px-2 py-1 text-[10px]">
                  <Button type="button" variant="ghost" onClick={chip.remove} className="hover:bg-transparent">
                    {chip.label}
                    <X size={10} />
                  </Button>
                </Badge>
              ))}
            </div>
            <Button type="button" size="xs" onClick={() => setOpen(false)} className="shrink-0 px-4 text-[10px]">{copy.filterDone}</Button>
          </div>
      </PopoverContent>
    </Popover>
  )
}

function FilterSection({ title, children }: { title: string, children: ReactNode }) {
  return <section><h3 className="mb-2 text-[11px] font-medium">{title}</h3>{children}</section>
}

/** 一组格式开关 + 组标签。组标签只在有内容时渲染，避免空组留白。 */
function FormatToggles({ label, formats, selected, onToggle }: { label: string, formats: readonly string[], selected?: string[], onToggle: (format: string) => void }) {
  return (
    <div>
      <div className="mb-1 text-[9px]" style={{ color: 'var(--muted-foreground)' }}>{label}</div>
      <div className="flex flex-wrap gap-1">
        {formats.map((format) => (
          <Toggle key={format} active={selected?.includes(format) ?? false} onClick={() => onToggle(format)}>{format.toUpperCase()}</Toggle>
        ))}
      </div>
    </div>
  )
}

/**
 * 拍摄参数（厂商 / 机型 / 镜头）由输入框改成一枚枚点击的取值标签：
 * 候选来自库中已加载资产的 EXIF 取值，多选为「任一命中」；已选值即使暂时不在候选里也会补在最前，
 * 保证能一键取消。
 */
function CameraTagGroup({ label, values, selected, emptyHint, onToggle }: { label: string, values: string[], selected?: string[], emptyHint: string, onToggle: (value: string) => void }) {
  const options = Array.from(new Set([...(selected ?? []), ...values]))
  return (
    <div>
      <div className="mb-1 text-[9px]" style={{ color: 'var(--muted-foreground)' }}>{label}</div>
      {options.length === 0 ? (
        <span className="text-[9px]" style={{ color: 'var(--muted-foreground)' }}>{emptyHint}</span>
      ) : (
        <div className="flex flex-wrap gap-1">
          {options.map((value) => (
            <Toggle key={value} active={selected?.includes(value) ?? false} onClick={() => onToggle(value)}>{value}</Toggle>
          ))}
        </div>
      )}
    </div>
  )
}

/** 带标签的数值区间。尺寸这类「有量纲」的区间必须带单位说明，否则 Min/Max 无所指。 */
function LabeledRange({ label, min, max, onMin, onMax }: { label: string, min?: number, max?: number, onMin: (value?: number) => void, onMax: (value?: number) => void }) {
  return (
    <div>
      <div className="mb-1 text-[9px]" style={{ color: 'var(--muted-foreground)' }}>{label}</div>
      <RangeInputs min={min} max={max} minLimit={0} onMin={onMin} onMax={onMax} />
    </div>
  )
}

/**
 * 一枚可切换的筛选胶囊。改用 Nova Toggle（真正带 aria-pressed / data-state 的按钮），
 * 选中态沿用 Nova 的按压样式，只把描边提成 primary 以保留原来「醒目但克制」的观感。
 * 注意：本文件的局部组件名与 Nova 的 Toggle 同名，故导入时别名为 TogglePrimitive。
 *
 * 勾选态额外跟一枚 primary 圆圈勾（与工具栏排序下拉框 SelectDropdown 选中行的勾完全同规格：
 * `CheckCircle` + 12px + 尾随文字）：以前选中只靠描边变色，面板里条件一多就分不清
 * 哪些是「已启用」哪些只是「可点」，现在与下拉选项的勾选表达是同一套语言。
 * Toggle 的 `[&_svg:not([class*='size-'])]:size-4` 会把无尺寸的 lucide 图标顶到 16px，
 * 所以这里必须显式写 `size-3`。
 */
function Toggle({ active, onClick, children }: { active: boolean, onClick: () => void, children: ReactNode }) {
  return (
    <TogglePrimitive
      type="button"
      variant="outline"
      size="sm"
      pressed={active}
      onPressedChange={() => onClick()}
      className="h-auto min-w-0 gap-1 rounded-md px-2 py-1 text-[10px] aria-pressed:border-primary aria-pressed:text-foreground"
    >
      {children}
      {active ? <CheckCircle aria-hidden="true" className="size-3 shrink-0 text-primary" /> : null}
    </TogglePrimitive>
  )
}

function RangeInputs({ min, max, minLimit, maxLimit, step, onMin, onMax }: { min?: number, max?: number, minLimit?: number, maxLimit?: number, step?: string, onMin: (value?: number) => void, onMax: (value?: number) => void }) {
  return <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2"><Input type="number" value={min ?? ''} min={minLimit} max={maxLimit} step={step} placeholder="Min" onChange={(event) => onMin(numberValue(event.target.value))} className="h-8 min-w-0 bg-input px-2 text-xs md:text-xs" /><span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>–</span><Input type="number" value={max ?? ''} min={maxLimit} max={maxLimit} step={step} placeholder="Max" onChange={(event) => onMax(numberValue(event.target.value))} className="h-8 min-w-0 bg-input px-2 text-xs md:text-xs" /></div>
}

function DateRange({ from, to, copy, onFrom, onTo }: { from?: number, to?: number, copy: LocalLibraryCopy, onFrom: (value?: number) => void, onTo: (value?: number) => void }) {
  return <div className="grid grid-cols-2 gap-2"><label className="text-[9px]" style={{ color: 'var(--muted-foreground)' }}>{copy.from}<Input type="date" value={dateInputValue(from)} onChange={(event) => onFrom(dateMilliseconds(event.target.value))} className="mt-1 h-8 bg-input px-2 text-xs md:text-xs" /></label><label className="text-[9px]" style={{ color: 'var(--muted-foreground)' }}>{copy.to}<Input type="date" value={dateInputValue(to)} onChange={(event) => onTo(dateMilliseconds(event.target.value, true))} className="mt-1 h-8 bg-input px-2 text-xs md:text-xs" /></label></div>
}
