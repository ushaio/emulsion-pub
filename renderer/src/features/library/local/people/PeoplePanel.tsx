/**
 * 人物面板：左键进入人物视图后占满画廊区。
 *
 * 三层状态：模型（没装就只显示下载入口）→ 分析任务（进度/取消）→ 分组网格。
 * 顶部不另做一套页头，直接用资源库通用工具栏（LibraryToolbar）＋与「所有资源」
 * 筛选栏同款控件，这样切进人物视图不会突然换一种头部样式；模型未就绪时这条筛选栏
 * 也照常在，说明文字落在下载入口下方。分析状态（进行中 / 失败 / 还剩照片 / 已完成）与
 * 那颗操作按钮都放在顶部筛选栏下的浏览区底部，整行直接用资源库通用底栏 LibraryStatusBar
 * ——与「所有资源」底部那条扫描状态条同一个壳、同一套量值（min-h-10、card 底色、
 * 无分隔线）：左侧是状态组（图标 + 一行文案，只在跑着或还剩照片时再跟一条细短进度条），
 * 右侧是幽灵按钮（停止分析 / 继续分析 / 重新分析，与那条底栏里的暂停 / 取消 / 重新扫描同款）。
 * 不占工具栏那一行；首次使用（还没有人物分组、也还没开始分析过）时这一行不出现，
 * 入口在中间空状态上的那个主按钮。
 * 人脸缩略图地址一律用后端给的 url；这里的 <img> 不做任何裁剪，避免前后端
 * 两套几何算法。
 *
 * 一级列表的手感与资源库网格逐项对齐：单击选中（右栏随之显示这个人物的信息）、
 * Ctrl/Cmd 单击切换、Shift 单击选一段、双击进入二级详情；勾选复选框多选后浮出
 * 与资源网格同款的批量工具栏（合并 / 确认 / 隐藏 / 删除）。合并只在一级做批量，
 * 「这张脸移到谁底下」那种带单张脸上下文的操作留在二级详情里。
 */
import { ScrollArea } from '@/components/ui/scroll-area'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  CheckCircle2,
  Download,
  EyeOff,
  Filter,
  Loader2,
  RefreshCw,
  ScanFace,
  Search,
  ShieldCheck,
  Square,
  TriangleAlert,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Toggle } from '@/components/ui/toggle'
import { LibraryCardCheckbox, LibraryCardFocusRing, LibraryEmptyState, LibraryStatusBar, LibraryToolbar } from '@/components/ui/library/index'
import { useLanguage } from '@/contexts/LanguageContext'
import { useLocalLibraryStore } from '@/features/library/local/store'
import {
  cancelPeopleIndex,
  deletePersonGroups,
  ensureFaceModels,
  faceModelsStatus,
  listPeopleGroups,
  mergePersonGroups,
  peopleErrorMessage,
  peopleIndexStatus,
  readCachedFaceModelsStatus,
  setPersonGroupState,
  startPeopleIndex,
  verifyFaceModels,
  type FaceIndexStatus,
  type FaceModelsStatus,
  type PersonGroupDTO,
  type PersonGroupState,
} from './api'
import { peopleCopy, peopleText } from './copy'
import { PeopleSelectionToolbar } from './PeopleSelectionToolbar'
import { PersonDetail } from './PersonDetail'

const STATE_FILTERS: Array<{ value: PersonGroupState; labelKey: 'filterAll' | 'filterConfirmed' | 'filterCandidate' | 'filterHidden' }> = [
  { value: '', labelKey: 'filterAll' },
  { value: 'confirmed', labelKey: 'filterConfirmed' },
  { value: 'candidate', labelKey: 'filterCandidate' },
  { value: 'hidden', labelKey: 'filterHidden' },
]

function groupLabel(group: PersonGroupDTO, unnamed: string): string {
  const name = group.name?.trim()
  return name && name.length > 0 ? name : unnamed
}

interface Props {
  onClose: () => void
  /**
   * 一级列表当前聚焦（右栏显示）的人物；null 表示右栏退回资源信息栏。
   * 由外层持有：右栏要在人物面板旁边渲染同一份聚焦状态。
   */
  onFocusPersonChange?: (personId: string | null) => void
  /** 二级详情当前打开的人物（由外层持有，右栏的「打开分组」也要能切过去）。 */
  openPersonId: string | null
  onOpenPersonChange: (personId: string | null) => void
  /** 右栏改了分组后自增，用来重拉这里的列表。 */
  reloadKey?: number
  /**
   * 面板自己改了分组（批量合并 / 确认 / 隐藏 / 删除，或二级详情里的改动）时通知外层。
   * 外层收到后自增 reloadKey：一级列表与右栏信息栏因此各刷新一次，不需要在两边各拉一趟。
   */
  onPersonChanged?: () => void
}

export function PeoplePanel({ onClose, onFocusPersonChange, openPersonId, onOpenPersonChange, reloadKey = 0, onPersonChanged }: Props) {
  const { lang } = useLanguage()
  const copy = peopleCopy[lang]
  const filters = useLocalLibraryStore((state) => state.filters)
  const setFilters = useLocalLibraryStore((state) => state.setFilters)

  // 面板每次打开都是重新挂载（工作台用 peopleOpen 控制显隐）：首屏先用进程里最近一次
  // 读到的模型状态，否则本进程明明已经装好、却要先闪一下「尚未安装人脸识别模型」。
  const [models, setModels] = useState<FaceModelsStatus | null>(() => readCachedFaceModelsStatus())
  // 「磁盘上到底有没有模型」还没问完。这段时间状态是未知的，不等于「未安装」。
  const [probing, setProbing] = useState(() => {
    const cached = readCachedFaceModelsStatus()
    return cached?.state !== 'ready' && cached?.state !== 'failed'
  })
  const [modelsBusy, setModelsBusy] = useState(false)
  const [status, setStatus] = useState<FaceIndexStatus | null>(null)
  const [groups, setGroups] = useState<PersonGroupDTO[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [stateFilter, setStateFilter] = useState<PersonGroupState>('')
  const [nameFilter, setNameFilter] = useState('')
  // 一级列表有三层「当前」：勾选集合（决定批量工具栏）、聚焦项（右栏显示的那一个），
  // 以及上层持有的二级详情开关（openPersonId）。裸点击只改聚焦，勾选才进集合
  // ——与资源网格的 selectGridAsset 同一套语义。
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const [selectionBusy, setSelectionBusy] = useState(false)
  const [mergeOpen, setMergeOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const selectAnchorRef = useRef<string | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  // 一级列表的滚动位置（onScroll 一路记着）：进二级时列表容器会被卸载，回来要放回原处。
  const savedScrollRef = useRef(0)
  const [filterOpen, setFilterOpen] = useState(false)

  const refreshModels = useCallback(async () => {
    try {
      const next = await faceModelsStatus()
      setModels(next)
      return next
    } catch {
      // 模型状态读失败不该挡住界面：分析按钮会给出更具体的错误。
      return null
    }
  }, [])

  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await peopleIndexStatus())
    } catch {
      // 同上：状态是装饰性的。
    }
  }, [])

  const refreshGroups = useCallback(async () => {
    try {
      setGroups(await listPeopleGroups({ state: stateFilter, nameContains: nameFilter }))
      setError('')
    } catch (err) {
      setError(peopleErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }, [stateFilter, nameFilter])

  // 首次进来先问后端「磁盘上现在到底有什么」，而不是猜内存快照：
  // 上一次运行留下的状态可能是 idle，但文件其实已经装好了。
  //
  // 顺序是这里的关键：先读快照（纯内存读，立刻返回），再让插件校验（要算几十 MB
  // 的 sha256，冷启动还得拉起插件进程）。反过来的话，本进程已经装好的用户每次进人物视图
  // 都会先看到一瞬间的「尚未安装人脸识别模型」。快照已经是 ready 时连校验都不必做：
  // 那次哈希只会得到同样的结论。
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const known = await refreshModels()
      void refreshStatus()
      if (known?.state === 'ready' || known?.state === 'failed') {
        setProbing(false)
        return
      }
      setProbing(true)
      try {
        await verifyFaceModels()
      } catch {
        // 校验失败也要能进界面：下面的快照会告诉用户缺什么。
      }
      if (cancelled) return
      await refreshModels()
      if (!cancelled) setProbing(false)
    })()
    return () => {
      cancelled = true
    }
  }, [refreshModels, refreshStatus])

  useEffect(() => {
    setLoading(true)
    void refreshGroups()
  }, [refreshGroups])

  // 右栏（人物信息栏）改了分组：重拉列表。refreshGroups 随筛选变化，这里用 ref 转一道，
  // 免得「改筛选」也顺手多拉一次。
  const refreshGroupsRef = useRef(refreshGroups)
  refreshGroupsRef.current = refreshGroups
  useEffect(() => {
    if (reloadKey <= 0) return
    void refreshGroupsRef.current()
  }, [reloadKey])

  const running = status?.state === 'running'
  const installBusy = modelsBusy || models?.state === 'downloading' || models?.state === 'checking'

  // 只在真正有事情在跑时轮询，避免空转。
  useEffect(() => {
    if (!running && !installBusy) return
    const timer = window.setInterval(() => {
      if (running) void refreshStatus()
      if (installBusy) void refreshModels()
    }, 1000)
    return () => window.clearInterval(timer)
  }, [installBusy, refreshModels, refreshStatus, running])

  // 分析一结束就刷新分组：前一轮进度里其实已经落库了，用户不该自己去点刷新。
  // 外层（工作台）也一起通知：左栏「人物」的数量 tag 要跟着这次分析的结果走。
  const previousStateRef = useRef(status?.state)
  useEffect(() => {
    const previous = previousStateRef.current
    previousStateRef.current = status?.state
    if (previous !== 'running' || status?.state === 'running') return
    void refreshGroups()
    onPersonChanged?.()
  }, [onPersonChanged, refreshGroups, status?.state])

  // 筛选面板与工作台的「筛选」同一套开合行为：点外部或按 Esc 就关、焦点回到按钮。
  // 这套行为改由 Nova 的 Popover 提供（原来的 pointerdown / keydown 手写监听已移除）。

  const modelReady = models?.state === 'ready'
  const modelsFailed = models?.state === 'failed'
  const downloadBytes = useMemo(() => {
    const files = models?.files ?? []
    return files.reduce(
      (acc, file) => ({ installed: acc.installed + (file.installedBytes || 0), total: acc.total + (file.totalBytes || 0) }),
      { installed: 0, total: 0 },
    )
  }, [models?.files])

  const handleInstall = async () => {
    setModelsBusy(true)
    try {
      setModels(await ensureFaceModels())
    } catch (err) {
      toast.error(peopleErrorMessage(err))
      await refreshModels()
    } finally {
      setModelsBusy(false)
    }
  }

  const handleAnalyze = async () => {
    try {
      setStatus(await startPeopleIndex({}))
    } catch (err) {
      toast.error(peopleErrorMessage(err))
      await refreshStatus()
    }
  }

  const handleCancel = async () => {
    try {
      await cancelPeopleIndex()
    } catch (err) {
      toast.error(peopleErrorMessage(err))
    }
  }

  const showInGallery = (personId: string) => {
    setFilters({ ...filters, personId })
    onClose()
  }

  /* ─── 一级列表的选中 / 打开 ─── */

  const focusPerson = useCallback(
    (personId: string | null) => {
      setFocusedId(personId)
      onFocusPersonChange?.(personId)
    },
    [onFocusPersonChange],
  )

  const clearSelection = useCallback(() => {
    setSelectedIds([])
    setMergeOpen(false)
    setDeleteOpen(false)
  }, [])

  /** 更新多选集合：不足两个就不再是「合并」这件事了，顺手把合并条收掉；空了连删除条一起收。 */
  const applySelection = useCallback((next: string[]) => {
    setSelectedIds(next)
    if (next.length < 2) setMergeOpen(false)
    if (next.length === 0) setDeleteOpen(false)
  }, [])

  /**
   * 分组数据变了：外层自增 reloadKey，一级列表与右栏信息栏各刷新一次。
   * 没有外层回调时（理论上只有工作台调用这一处）退回自己重拉列表。
   */
  const notifyChanged = useCallback(() => {
    if (onPersonChanged) onPersonChanged()
    else void refreshGroups()
  }, [onPersonChanged, refreshGroups])

  /** 与资源网格的单击语义一致：裸点击 = 聚焦（右栏显示），勾选才进多选集合。 */
  const selectPerson = useCallback(
    (personId: string, intent?: { toggle?: boolean, range?: boolean }) => {
      const ids = groups.map((group) => group.personId)
      if (intent?.range && selectAnchorRef.current) {
        const anchorIndex = ids.indexOf(selectAnchorRef.current)
        const nextIndex = ids.indexOf(personId)
        if (anchorIndex >= 0 && nextIndex >= 0) {
          applySelection(ids.slice(Math.min(anchorIndex, nextIndex), Math.max(anchorIndex, nextIndex) + 1))
          focusPerson(personId)
          return
        }
      }
      if (intent?.toggle) {
        const removing = selectedIds.includes(personId)
        const next = removing ? selectedIds.filter((id) => id !== personId) : [...selectedIds, personId]
        applySelection(next)
        focusPerson(removing ? (next.at(-1) ?? null) : personId)
        selectAnchorRef.current = personId
        return
      }
      selectAnchorRef.current = personId
      focusPerson(personId)
    },
    [focusPerson, groups, selectedIds],
  )

  const openPerson = useCallback(
    (personId: string) => {
      setMergeOpen(false)
      setDeleteOpen(false)
      onOpenPersonChange(personId)
      focusPerson(personId)
    },
    [focusPerson, onOpenPersonChange],
  )

  const closePerson = useCallback(() => onOpenPersonChange(null), [onOpenPersonChange])

  // 聚焦的人物从当前列表里消失（被合并掉 / 删掉 / 被筛选排除）：右栏退回资源信息栏。
  useEffect(() => {
    if (!focusedId || loading) return
    if (groups.some((group) => group.personId === focusedId)) return
    setFocusedId(null)
    onFocusPersonChange?.(null)
  }, [focusedId, groups, loading, onFocusPersonChange])

  // 选中的这些人从当前列表里消失（改筛选 / 搜名字 / 被别处合并或删除）：把选择收紧到还在的。
  // 否则批量动作会打到已经看不见、甚至已经不存在了的分组上，后端只能一条条报错。
  useEffect(() => {
    if (loading) return
    const next = selectedIds.filter((id) => groups.some((group) => group.personId === id))
    if (next.length === selectedIds.length) return
    applySelection(next)
  }, [applySelection, groups, loading, selectedIds])

  // 回到一级列表时把滚动位置放回去：二级详情占满面板，列表容器被卸载过。
  // 用 layout effect：这一帧就要把位置定好，否则会先看到列表跳到顶部再落下去。
  useLayoutEffect(() => {
    if (openPersonId) return
    const node = scrollRef.current
    if (node) node.scrollTop = savedScrollRef.current
  }, [openPersonId])

  // Esc 清除选择：与资源网格同一套（批量工具栏上也写着 Esc）。
  useEffect(() => {
    if (selectedIds.length === 0) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return
      clearSelection()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [clearSelection, selectedIds.length])

  /* ─── 批量动作 ─── */

  // 批量合并的目标只能是「选中的这几个」里活下来的那一个：点谁，其余人的人脸都并过去。
  // 顺带也就有了名字与封面，不必再为弹目标列表多跑一趟后端。
  const mergeTargets = useMemo(
    () => groups.filter((group) => selectedIds.includes(group.personId)),
    [groups, selectedIds],
  )
  const canMerge = selectedIds.length > 1

  const mergeInto = async (targetId: string) => {
    const sources = selectedIds.filter((id) => id !== targetId)
    if (sources.length === 0) return
    setSelectionBusy(true)
    try {
      for (const id of sources) await mergePersonGroups(id, targetId)
      setSelectedIds([targetId])
      setMergeOpen(false)
      focusPerson(targetId)
    } catch (err) {
      toast.error(peopleErrorMessage(err))
    } finally {
      // 中途失败时前面几个人已经并过去了：照样刷新，别让界面停在「什么都没发生」上。
      notifyChanged()
      setSelectionBusy(false)
    }
  }

  const applyState = async (state: 'confirmed' | 'hidden') => {
    if (selectedIds.length === 0) return
    setSelectionBusy(true)
    try {
      for (const id of selectedIds) await setPersonGroupState(id, state)
      clearSelection()
    } catch (err) {
      toast.error(peopleErrorMessage(err))
    } finally {
      // 逐条写，中途失败时前几条已经生效：刷新一次（选择保留，用户可重试剩下的）。
      notifyChanged()
      setSelectionBusy(false)
    }
  }

  const deleteSelected = async () => {
    if (selectedIds.length === 0) return
    setSelectionBusy(true)
    try {
      await deletePersonGroups(selectedIds)
      clearSelection()
      focusPerson(null)
    } catch (err) {
      toast.error(peopleErrorMessage(err))
    } finally {
      // 中途失败时前面几个已经落库了：照样刷新，别让界面停在「什么都没发生」上。
      notifyChanged()
      setSelectionBusy(false)
    }
  }

  // 状态是面板里唯一的结构化筛选；姓名搜索与工作台的标签搜索一样，不算「筛选条件」。
  const activeFilterCount = stateFilter === '' ? 0 : 1
  const activeStateLabel = STATE_FILTERS.find((item) => item.value === stateFilter)?.labelKey
  // 分析状态分四态：进行中 / 失败 / 还有照片没分析 / 已完成（没有活儿要干）。
  // 「还有照片没分析」只有这轮状态里带着计数时才知道；进程重开或换库之后状态是 idle、
  // 计数归零，这时不能再摆出一副「还得继续分析」的样子——库里的分组明明就在上面摆着，
  // 那种情况只能说「结果已就绪」，也不去断言「已完成」（中间可能又导入了新照片）。
  const analyzeFailed = status?.state === 'failed'
  const analyzedCount = status?.processed ?? 0
  const analysisTotal = status?.total ?? 0
  const analysisPercent = analysisTotal > 0 ? Math.min(100, Math.round((analyzedCount / analysisTotal) * 100)) : 0
  const analysisPending = !running && !analyzeFailed && analysisTotal > 0 && analyzedCount < analysisTotal
  // 完成态要么库里有分组（结果就在上面），要么这一轮确实跑过（哪怕一张脸都没识别到——
  // 那时也该给个「分析完成」的说法，而不是留着中间那个「还没有人物分组」的空状态干瞪眼）。
  const analysisFinished = !running && !analyzeFailed && !analysisPending && (groups.length > 0 || analysisTotal > 0)
  const analysisText = running
    ? peopleText(copy.analyzeProgress, { current: analyzedCount.toLocaleString(), total: analysisTotal.toLocaleString(), faces: (status?.faces ?? 0).toLocaleString() })
    : analyzeFailed
      ? (status?.errorText || copy.analysisFailed)
      : analysisPending
        ? peopleText(copy.analysisPending, { count: (analysisTotal - analyzedCount).toLocaleString() })
        : analysisTotal > 0
          ? `${copy.analysisDone} · ${peopleText(copy.analysisSummary, { photos: analyzedCount.toLocaleString(), faces: (status?.faces ?? 0).toLocaleString() })}`
          : copy.analysisReady
  // 进度条只在真有进度可看时出现（跑着，或还剩照片没分析）：完成态那条钉在 100% 的横条只是噪声。
  const showAnalysisProgress = (running || analysisPending) && analysisTotal > 0
  // 这一行在这几种情况下出现：正在分析、有失败原因要显示、还有照片没分析、已经有人物分组
  // （说明结果就在上面）。首次使用——没有分组、也没开始分析过——不占这一行，
  // 那种情况中间空状态上已经有一个主按钮了。
  const showAnalysisBar = modelReady && (running || analyzeFailed || analysisPending || analysisFinished)

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-background">
      <LibraryToolbar>
        {/* 筛选栏：搜索 + 「筛选」按钮 + 面板，与工作台 LocalAssetFilters 同一套形态，任何时候都留在这条栏里。
            已选条件（状态）的回显不在这条栏里，它在面板顶部 —— 条件多的时候不至于把搜索框挤扁。 */}
        <div className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border bg-input px-2.5 focus-within:border-ring">
          <Search className="size-3.5 text-muted-foreground" />
          <Input
            value={nameFilter}
            onChange={(event) => setNameFilter(event.target.value)}
            placeholder={copy.searchPlaceholder}
            className="h-6 min-w-0 flex-1 rounded-none border-0 bg-transparent px-0 text-xs shadow-none focus-visible:ring-0 dark:bg-transparent"
          />
        </div>
        <Popover open={filterOpen} onOpenChange={setFilterOpen}>
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              aria-haspopup="dialog"
              title={copy.filters}
              className="shrink-0 bg-input"
            >
              <Filter />
              <span>{copy.filters}</span>
              {activeFilterCount > 0 && (
                <span className="flex size-4 items-center justify-center rounded-full bg-primary text-[9px] text-primary-foreground">{activeFilterCount}</span>
              )}
            </Button>
          </PopoverTrigger>
          {/* 开合、点外部关闭、Esc 关闭与焦点回收都交给 Popover；z-30 沿用原浮动面板的层级。 */}
          <PopoverContent scrollable
            align="start"
            aria-label={copy.filters}
            className="z-30 max-h-[min(60vh,32rem)] w-[min(calc(100vw-3rem),42rem)] rounded-md border-border p-4 shadow-xl" scrollContentClassName="gap-0"
          >
            <div className="mb-4 flex items-start justify-between gap-4">
              <div>
                <h2 className="text-sm font-semibold">{copy.filters}</h2>
                <p className="mt-0.5 text-[10px] text-muted-foreground">{copy.filterHint}</p>
              </div>
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={() => setFilterOpen(false)}
                title={copy.close}
                aria-label={copy.close}
              >
                <X className="size-3.5" />
              </Button>
            </div>
            {/* 已选条件回显：与工作台 LocalAssetFilters 同款，从工具栏挪进面板顶部，
                条件不再挤占这一栏；点一下即清掉状态筛选，面板保持打开。 */}
            {activeStateLabel && (
              <div className="mb-4 flex flex-wrap gap-1.5" aria-live="polite">
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => setStateFilter('')}
                  className="rounded-full text-[10px]"
                >
                  {copy[activeStateLabel]}
                  <X className="size-2.5" />
                </Button>
              </div>
            )}
            <div className="grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-x-6 gap-y-5">
              <FilterSection title={copy.filterState}>
                <div className="flex flex-wrap gap-1">
                  {STATE_FILTERS.map((item) => (
                    <Toggle
                      key={item.labelKey}
                      size="sm"
                      pressed={stateFilter === item.value}
                      onPressedChange={() => setStateFilter(item.value)}
                      className="h-6 rounded-md px-2 text-[10px]"
                    >
                      {copy[item.labelKey]}
                    </Toggle>
                  ))}
                </div>
              </FilterSection>
            </div>
            <div className="mt-5 flex items-center justify-between border-t border-border pt-3">
              <Button
                variant="outline"
                size="sm"
                disabled={activeFilterCount === 0}
                onClick={() => setStateFilter('')}
                className="text-[10px]"
              >
                <X className="size-3" />
                {copy.clearFilters}
              </Button>
              <Button
                size="sm"
                onClick={() => setFilterOpen(false)}
                className="text-[10px]"
              >
                {copy.done}
              </Button>
            </div>
          </PopoverContent>
        </Popover>
        <Button
          variant="outline"
          size="icon-sm"
          onClick={() => void refreshGroups()}
          title={copy.retry}
          aria-label={copy.retry}
          className="shrink-0 bg-input"
        >
          <RefreshCw className={loading ? 'animate-spin' : undefined} />
        </Button>
      </LibraryToolbar>

      {!modelReady && (
        // 与资源库其它空状态同款：图标块 + 标题 + 说明 + 主操作，不再是浮在中间的卡片。
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <div className="flex w-full max-w-md flex-col items-center text-center">
            <div
              className="flex h-14 w-14 items-center justify-center rounded-2xl bg-secondary/80 shadow-[inset_0_1px_0_rgba(255,255,255,0.4)]"
              style={{ color: 'var(--muted-foreground)' }}
            >
              {probing && !modelsFailed ? <Loader2 size={22} className="animate-spin" /> : <ShieldCheck size={22} />}
            </div>
            <p className="mt-3 text-sm font-medium">
              {modelsFailed ? copy.modelFailed : probing ? copy.modelChecking : copy.modelMissing}
            </p>
            {!probing && (
              <p className="mt-1.5 max-w-sm text-xs" style={{ color: 'var(--muted-foreground)' }}>
                {copy.modelMissingHint}
              </p>
            )}
            {models?.errorText && (
              <p className="mt-2 max-w-sm text-[11px]" style={{ color: 'var(--destructive)' }}>{models.errorText}</p>
            )}
            {/* 校验还没回来时不摆下载按钮：那时并不知道缺不缺模型。 */}
            {(!probing || modelsFailed) && (
              <Button
                size="lg"
                disabled={installBusy}
                onClick={() => void handleInstall()}
                className="mt-5 px-4 text-xs font-medium shadow-sm"
              >
                {installBusy ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
                {modelsFailed ? copy.modelRetry : copy.modelDownload}
              </Button>
            )}
            {installBusy && (
              <div className="mt-3 w-full max-w-sm text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                <p>
                  {models?.state === 'checking' ? copy.modelVerifying : copy.modelDownloading}
                  {downloadBytes.total > 0 && ` · ${peopleText(copy.modelProgress, {
                    current: Math.round(downloadBytes.installed / (1024 * 1024)),
                    total: Math.round(downloadBytes.total / (1024 * 1024)),
                  })} MB`}
                </p>
                {downloadBytes.total > 0 && (
                  <div className="mt-2 h-1 w-full overflow-hidden rounded-full" style={{ backgroundColor: 'var(--muted)' }}>
                    <div
                      className="h-full rounded-full transition-[width] duration-300"
                      style={{
                        width: `${Math.min(100, Math.round((downloadBytes.installed / downloadBytes.total) * 100))}%`,
                        backgroundColor: 'var(--primary)',
                      }}
                    />
                  </div>
                )}
              </div>
            )}
            {/* 原页头的描述文本：跟下载入口放在一起，说明这一切都只在本机发生。 */}
            <p className="mt-4 max-w-sm text-[11px]" style={{ color: 'var(--muted-foreground)', opacity: 0.75 }}>
              {copy.subtitle}
            </p>
          </div>
        </div>
      )}

      {modelReady && openPersonId && (
        <PersonDetail
          personId={openPersonId}
          copy={copy}
          onBack={closePerson}
          onChanged={notifyChanged}
          onShowInGallery={showInGallery}
        />
      )}

      {modelReady && !openPersonId && (
        <>
          {mergeOpen && (
            // 合并目标就在「选中的这几个」里：点谁，其余人的人脸并到谁底下。
            <div className="shrink-0 border-b border-border px-4 py-2 text-[11px]">
              <p className="text-muted-foreground">
                {peopleText(copy.mergeSelectedHint, { count: selectedIds.length })}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="shrink-0 text-muted-foreground">{copy.mergePlaceholder}</span>
                {mergeTargets.map((group) => (
                  <Button
                    key={group.personId}
                    variant="outline"
                    size="sm"
                    disabled={selectionBusy}
                    onClick={() => void mergeInto(group.personId)}
                  >
                    {group.coverUrl ? (
                      <img src={group.coverUrl} alt="" className="size-5 rounded object-cover" draggable={false} />
                    ) : null}
                    <span className="max-w-[160px] truncate">{groupLabel(group, copy.unnamed)}</span>
                    <span className="text-[10px] text-muted-foreground">
                      {peopleText(copy.faceCount, { count: group.faceCount })}
                    </span>
                  </Button>
                ))}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setMergeOpen(false)}
                >
                  {copy.cancel}
                </Button>
              </div>
            </div>
          )}

          {deleteOpen && (
            <div className="shrink-0 border-b border-border px-4 py-2 text-[11px]">
              <p>{peopleText(copy.batchDeleteConfirm, { count: selectedIds.length })}</p>
              <p className="mt-1 text-muted-foreground">{copy.deleteBody}</p>
              <div className="mt-2 flex items-center gap-2">
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={selectionBusy}
                  onClick={() => void deleteSelected()}
                  className="px-2.5 font-medium"
                >
                  {copy.deleteGroup}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setDeleteOpen(false)}
                  className="px-2.5"
                >
                  {copy.cancel}
                </Button>
              </div>
            </div>
          )}

          {/* 滚动位置一路记下来：进二级时列表容器会被卸载，回来后要把它放回原处
              （进二级的入口不止双击卡片，还有右栏信息栏的「打开分组」）。 */}
          <ScrollArea
            viewportRef={scrollRef}
            onScroll={(event) => { savedScrollRef.current = event.currentTarget.scrollTop }}
            className="min-h-0 flex-1" contentClassName="p-4"
          >
            {error ? (
              <LibraryEmptyState
                icon={TriangleAlert}
                title={copy.loadFailed}
                description={error}
                actionLabel={copy.retry}
                onAction={() => void refreshGroups()}
                className="py-16"
              />
            ) : loading && groups.length === 0 ? (
              <div className="flex items-center justify-center py-16">
                <Loader2 size={16} className="animate-spin" style={{ color: 'var(--muted-foreground)' }} />
              </div>
            ) : groups.length === 0 ? (
              <LibraryEmptyState
                icon={ScanFace}
                title={nameFilter || stateFilter ? copy.emptySearchTitle : copy.emptyTitle}
                description={nameFilter || stateFilter ? copy.emptySearchHint : copy.emptyHint}
                actionLabel={!nameFilter && !stateFilter ? copy.analyze : undefined}
                onAction={!nameFilter && !stateFilter ? () => void handleAnalyze() : undefined}
                className="py-16"
              />
            ) : (
              // 改筛选 / 搜名字时保留上一批人物卡，别把整片内容换成一颗转圈（不做压暗渐变）。
              <div className="grid grid-cols-[repeat(auto-fill,minmax(132px,1fr))] gap-3" aria-busy={loading}>
                {groups.map((group) => {
                  const label = groupLabel(group, copy.unnamed)
                  const isSelected = selectedIds.includes(group.personId)
                  const isFocused = focusedId === group.personId
                  return (
                    // 网格瓦片需整格铺满并自带键盘/双击语义：ghost 变体 + h-auto/p-0/items-stretch
                    // 覆写掉 Button 的固定尺寸与居中；hover:bg-card 压掉 ghost 的灰底，保持卡片底色不变。
                    <Button
                      key={group.personId}
                      type="button"
                      variant="ghost"
                      onClick={(event) => selectPerson(group.personId, { toggle: event.ctrlKey || event.metaKey, range: event.shiftKey })}
                      onKeyDown={(event) => {
                        // 与资源网格同款：空格 = 勾选/取消勾选（键盘也要能多选）。
                        if (event.key !== ' ' || event.target !== event.currentTarget) return
                        event.preventDefault()
                        selectPerson(group.personId, { toggle: true })
                      }}
                      onDoubleClick={() => openPerson(group.personId)}
                      title={copy.openPhotosHint}
                      className="group relative h-auto w-full flex-col items-stretch gap-0 overflow-hidden rounded-xl border border-border bg-card p-0 text-left transition-shadow hover:bg-card hover:shadow-md"
                    >
                      <span className="relative block aspect-square w-full overflow-hidden" style={{ backgroundColor: 'var(--muted)' }}>
                        {group.coverUrl ? (
                          <img
                            src={group.coverUrl}
                            alt={label}
                            draggable={false}
                            loading="lazy"
                            className="size-full object-cover transition-transform duration-300 group-hover:scale-105"
                          />
                        ) : (
                          <span className="flex size-full items-center justify-center text-lg font-medium" style={{ color: 'var(--muted-foreground)' }}>
                            {label.slice(0, 1).toUpperCase()}
                          </span>
                        )}
                        {group.state === 'confirmed' && (
                          <span className="absolute right-1.5 top-1.5 flex size-5 items-center justify-center rounded-full" style={{ backgroundColor: 'var(--primary)' }}>
                            <CheckCircle2 size={12} style={{ color: 'var(--primary-foreground)' }} />
                          </span>
                        )}
                        {group.state === 'hidden' && (
                          <span className="absolute right-1.5 top-1.5 flex size-5 items-center justify-center rounded-full bg-black/50">
                            <EyeOff size={12} className="text-white" />
                          </span>
                        )}
                      </span>
                      <LibraryCardCheckbox
                        selected={isSelected}
                        onToggle={() => selectPerson(group.personId, { toggle: true })}
                        label={peopleText(copy.selectPersonLabel, { name: label })}
                      />
                      <LibraryCardFocusRing active={isSelected || isFocused} />
                      <span className="flex min-w-0 flex-col gap-0.5 px-2.5 py-2">
                        <span className="truncate text-xs font-medium">{label}</span>
                        <span className="text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
                          {peopleText(copy.faceCount, { count: group.faceCount })}
                        </span>
                      </span>
                    </Button>
                  )
                })}
              </div>
            )}
          </ScrollArea>
        </>
      )}

      {modelReady && !openPersonId && selectedIds.length > 0 && (
        <PeopleSelectionToolbar
          copy={copy}
          selectedCount={selectedIds.length}
          busy={selectionBusy}
          canMerge={canMerge}
          onMerge={() => setMergeOpen((open) => !open)}
          onConfirm={() => void applyState('confirmed')}
          onHide={() => void applyState('hidden')}
          onDelete={() => setDeleteOpen((open) => !open)}
          onClear={clearSelection}
        />
      )}

      {/* 底栏直接用资源库通用状态栏壳（LibraryStatusBar），与「所有资源」底部那条扫描状态条对齐：
          min-h-10、card 底色、无分隔线、不换行。左边是状态组（图标 + 一行文案 + 细短进度条），
          右边是幽灵按钮——正在分析时是「停止分析」，还剩照片时是「继续分析」，跑完了是「重新分析」。
          进度条只在真有进度可看时出现，且是固定宽度的细条：完成态那条钉在 100% 的横条只是噪声，
          还白占掉大半行宽度。 */}
      {showAnalysisBar && (
        <LibraryStatusBar>
          <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden whitespace-nowrap text-[11px]">
            {running && <Loader2 size={11} className="shrink-0 animate-spin" style={{ color: 'var(--primary)' }} />}
            {analyzeFailed && <TriangleAlert size={11} className="shrink-0" style={{ color: '#b45309' }} />}
            {analysisPending && <ScanFace size={11} className="shrink-0" style={{ color: 'var(--muted-foreground)' }} />}
            {analysisFinished && <CheckCircle2 size={11} className="shrink-0" style={{ color: '#5a8a5f' }} />}
            <span
              className={`min-w-0 truncate${running ? ' animate-pulse' : ''}`}
              style={{ color: running ? 'var(--primary)' : analyzeFailed ? '#b45309' : analysisFinished ? '#5a8a5f' : 'var(--muted-foreground)' }}
              title={analysisText}
            >
              {analysisText}
            </span>
            {showAnalysisProgress && (
              <div
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={analysisTotal}
                aria-valuenow={analyzedCount}
                aria-valuetext={analysisText}
                className="h-1 w-24 shrink-0 overflow-hidden rounded-full"
                style={{ backgroundColor: 'var(--border)' }}
              >
                <div
                  className="h-full rounded-full transition-[width] duration-200"
                  style={{ width: `${analysisPercent}%`, backgroundColor: 'var(--primary)' }}
                />
              </div>
            )}
          </div>
          {running ? (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => void handleCancel()}
              className="shrink-0 text-[10px]"
            >
              <Square className="size-2.5" />
              {copy.cancelAnalyze}
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => void handleAnalyze()}
              className="shrink-0 text-[10px]"
            >
              {analysisFinished ? <RefreshCw className="size-3" /> : <ScanFace className="size-3" />}
              {analysisFinished ? copy.restartAnalyze : copy.reanalyze}
            </Button>
          )}
        </LibraryStatusBar>
      )}
    </div>
  )
}

/** 与工作台 LocalAssetFilters 里的同名小组件保持同一套量值（筛选 chip 本身已换成 Nova Toggle）。 */
function FilterSection({ title, children }: { title: string, children: ReactNode }) {
  return <section><h3 className="mb-2 text-[11px] font-medium">{title}</h3>{children}</section>
}
