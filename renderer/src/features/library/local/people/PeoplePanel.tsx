import { ScrollArea } from '@/components/ui/scroll-area'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  CheckCircle2,
  Download,
  PawPrint,
  Puzzle,
  Users,
  Merge,
  Trash2,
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
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from '@/components/ui/alert-dialog'
import { LibraryEmptyState, LibraryStatusBar, LibraryToolbar } from '@/components/ui/library/index'
import { useLanguage } from '@/contexts/LanguageContext'
import { useLocalLibraryStore } from '@/features/library/local/store'
import { useSettingsNav } from '@/store/preferences'
import {
  cancelPeopleIndex,
  deletePersonGroups,
  mergePersonGroups,
  peopleErrorMessage,
  peopleIndexStatus,
  setPersonGroupState,
  type FaceIndexStatus,
  type FaceModelsStatus,
  type PersonGroupDTO,
  type PersonGroupState,
} from './api'
import { peopleCopy, peopleText } from './copy'
import { PeopleSelectionToolbar } from './PeopleSelectionToolbar'
import { PersonDetail } from './PersonDetail'
import { recognitionApis, type RecognitionKind } from './recognition-api'
import { recognitionCopy } from './recognition-copy'
import { RecognitionGroupCard } from './RecognitionGroupCard'
import { recognitionModelState } from './recognition-model-state'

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
  onSelectSource: (assetId: string | null) => void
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
  /**
   * 「在画廊中查看照片」交给外层：只有工作台知道这个人照片在哪个文件夹、怎么展开
   * 左侧文件树。不传时退回旧行为（只设人物筛选并关闭面板）。
   */
  onShowInGallery?: (personId: string) => void
}

/** 当前标签面板登记给顶层标签栏工具栏的状态：是否就绪、是否加载中、刷新动作。 */
interface RecognitionPanelToolbar {
  ready: boolean
  loading: boolean
  refresh: () => void
}

export function PeoplePanel(props: Props) {
  const { lang } = useLanguage()
  const copy = peopleCopy[lang]
  const [kind, setKind] = useState<RecognitionKind>('people')
  // 搜索与状态筛选提到标签栏同一行的右侧（输入框 flex-1 填满剩余宽度），
  // 状态由当前激活的标签面板登记（ready / loading / refresh）。
  const [nameFilter, setNameFilter] = useState('')
  const [stateFilter, setStateFilter] = useState<PersonGroupState>('')
  const [toolbar, setToolbar] = useState<RecognitionPanelToolbar | null>(null)
  const filterCopy = recognitionCopy(lang, kind)
  const showFilters = Boolean(toolbar?.ready) && !props.openPersonId
  return (
    <Tabs value={kind} activationMode="manual" onValueChange={(value) => {
      if (value !== 'people' && value !== 'animals') return
      props.onFocusPersonChange?.(null)
      props.onSelectSource(null)
      props.onOpenPersonChange(null)
      // 切换标签后新面板重新开始：筛选与登记状态都清空（与原先面板重挂载一致）。
      setNameFilter('')
      setStateFilter('')
      setToolbar(null)
      setKind(value)
    }} className="h-full min-h-0 gap-0 bg-background">
      <LibraryToolbar className="min-h-11 pb-0">
        <TabsList aria-label={copy.recognitionType}>
          <TabsTrigger value="people" className="px-3 aria-selected:border-foreground/25"><Users />{copy.peopleTab}</TabsTrigger>
          <TabsTrigger value="animals" className="px-3 aria-selected:border-foreground/25"><PawPrint />{copy.animalsTab}</TabsTrigger>
        </TabsList>
        {showFilters && (
          <>
            <div className="flex h-8 min-w-40 flex-1 items-center gap-2 rounded-md border border-input bg-background px-2.5 transition-colors focus-within:border-ring">
              <Search className="size-3.5 shrink-0 text-muted-foreground" />
              <Input
                aria-label={filterCopy.searchPlaceholder}
                value={nameFilter}
                onChange={(event) => setNameFilter(event.target.value)}
                placeholder={filterCopy.searchPlaceholder}
                className="h-7 min-w-0 flex-1 border-0 bg-transparent px-0 text-xs shadow-none focus-visible:ring-0 dark:bg-transparent"
              />
              {nameFilter && <Button variant="ghost" size="icon-sm" onClick={() => setNameFilter('')} aria-label={filterCopy.clearSearch} title={filterCopy.clearSearch}><X /></Button>}
            </div>
            <ToggleGroup type="single" value={stateFilter || 'all'} onValueChange={(value) => { if (value) setStateFilter(value === 'all' ? '' : value as PersonGroupState) }} aria-label={filterCopy.filterState} spacing={0} className="shrink-0 rounded-md bg-muted/50 p-0.5">
              {STATE_FILTERS.map((item) => <ToggleGroupItem key={item.labelKey} value={item.value || 'all'} className="h-7 px-2 text-xs data-[state=on]:bg-background data-[state=on]:shadow-sm">{filterCopy[item.labelKey]}</ToggleGroupItem>)}
            </ToggleGroup>
            <Button variant="ghost" size="icon-sm" disabled={toolbar?.loading} onClick={() => toolbar?.refresh()} title={filterCopy.refresh} aria-label={filterCopy.refresh}><RefreshCw className={toolbar?.loading ? 'animate-spin' : undefined} /></Button>
          </>
        )}
      </LibraryToolbar>
      {(['people', 'animals'] as const).map((value) => (
        <TabsContent key={value} value={value} className="min-h-0 flex-1">
          <RecognitionGroupsPanel
            {...props}
            kind={value}
            nameFilter={nameFilter}
            stateFilter={stateFilter}
            onNameFilterChange={setNameFilter}
            onStateFilterChange={setStateFilter}
            onToolbarChange={setToolbar}
          />
        </TabsContent>
      ))}
    </Tabs>
  )
}

function RecognitionGroupsPanel({ kind, onClose, onSelectSource, onFocusPersonChange, openPersonId, onOpenPersonChange, reloadKey = 0, onPersonChanged, onShowInGallery, nameFilter, stateFilter, onNameFilterChange: setNameFilter, onStateFilterChange: setStateFilter, onToolbarChange }: Props & {
  kind: RecognitionKind
  nameFilter: string
  stateFilter: PersonGroupState
  onNameFilterChange: (value: string) => void
  onStateFilterChange: (value: PersonGroupState) => void
  onToolbarChange?: (toolbar: RecognitionPanelToolbar | null) => void
}) {
  const { lang } = useLanguage()
  const navigate = useNavigate()
  const setSettingsTab = useSettingsNav((state) => state.setTab)
  const copy = recognitionCopy(lang, kind)
  const api = recognitionApis[kind]
  const filters = useLocalLibraryStore((state) => state.filters)
  const setFilters = useLocalLibraryStore((state) => state.setFilters)

  // 面板每次打开都是重新挂载（工作台用 peopleOpen 控制显隐）：首屏先用进程里最近一次
  // 读到的模型状态，否则本进程明明已经装好、却要先闪一下「尚未安装人脸识别模型」。
  const [models, setModels] = useState<FaceModelsStatus | null>(() => api.readModels())
  // 「磁盘上到底有没有模型」还没问完。这段时间状态是未知的，不等于「未安装」。
  const [probing, setProbing] = useState(() => {
    const cached = api.readModels()
    return cached?.state !== 'ready' && cached?.state !== 'failed'
  })
  const [modelsBusy, setModelsBusy] = useState(false)
  const [modelError, setModelError] = useState('')
  const [probeKey, setProbeKey] = useState(0)
  const [analysisBusy, setAnalysisBusy] = useState(false)
  const [status, setStatus] = useState<FaceIndexStatus | null>(null)
  const [groups, setGroups] = useState<PersonGroupDTO[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  // 一级列表有三层「当前」：勾选集合（决定批量工具栏）、聚焦项（右栏显示的那一个），
  // 以及上层持有的二级详情开关（openPersonId）。裸点击只改聚焦，勾选才进集合
  // ——与资源网格的 selectGridAsset 同一套语义。
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const [selectionBusy, setSelectionBusy] = useState(false)
  const [mergeOpen, setMergeOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  // 「确认 / 隐藏」也是批量写操作：先问一句再提交，与删除、合并的下拉/弹窗同一套规矩。
  const [stateConfirm, setStateConfirm] = useState<'confirmed' | 'hidden' | null>(null)
  const selectAnchorRef = useRef<string | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  // 一级列表的滚动位置（onScroll 一路记着）：进二级时列表容器会被卸载，回来要放回原处。
  const savedScrollRef = useRef(0)
  const groupsRequest = useRef(0)
  const [mergeTarget, setMergeTarget] = useState('')

  const refreshModels = useCallback(async () => {
    try {
      const next = await api.models()
      setModelError('')
      setModels(next)
      return next
    } catch (err) {
      setModelError(peopleErrorMessage(err))
      setProbing(false)
      return null
    }
  }, [api])

  const refreshStatus = useCallback(async () => {
    try { setStatus(await peopleIndexStatus()) }
    catch (err) { toast.error(peopleErrorMessage(err)) }
  }, [])

  const refreshGroups = useCallback(async () => {
    const request = ++groupsRequest.current
    setLoading(true)
    try {
      const next = await api.groups({ state: stateFilter, nameContains: nameFilter })
      if (request !== groupsRequest.current) return
      setGroups(next)
      setError('')
    } catch (err) {
      if (request === groupsRequest.current) setError(peopleErrorMessage(err))
    } finally {
      if (request === groupsRequest.current) setLoading(false)
    }
  }, [api, stateFilter, nameFilter])

  useEffect(() => () => { groupsRequest.current++ }, [])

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
      if (cancelled || known === null) return
      if (known.state === 'ready' || known.state === 'downloading' || known.state === 'checking') {
        setProbing(false)
        return
      }
      setProbing(true)
      try {
        await api.verify()
      } catch (err) {
        if (cancelled) return
        const next = await refreshModels()
        if (next?.state !== 'failed' && !(kind === 'animals' && next?.state === 'idle' && next.files.length > 0)) setModelError(peopleErrorMessage(err))
        setProbing(false)
        return
      }
      if (cancelled) return
      await refreshModels()
      if (!cancelled) setProbing(false)
    })()
    return () => {
      cancelled = true
    }
  }, [api, kind, probeKey, refreshModels, refreshStatus])

  useEffect(() => {
    if (models?.state !== 'ready') { setLoading(false); return }
    void refreshGroups()
  }, [refreshGroups, models?.state])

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

  const modelReady = models?.state === 'ready'
  // 把顶层标签栏右侧筛选工具栏要用的状态登记上去；卸载时撤回（切换标签 / 关闭面板）。
  useEffect(() => {
    onToolbarChange?.({ ready: modelReady, loading, refresh: () => void refreshGroupsRef.current() })
    return () => onToolbarChange?.(null)
  }, [onToolbarChange, modelReady, loading, refreshGroups])
  const modelView = recognitionModelState(models, probing, modelsBusy, modelError)
  const modelTitle = {
    ready: copy.modelReady,
    checking: copy.modelChecking,
    verifying: copy.modelVerifying,
    downloading: copy.modelDownloading,
    missing: copy.modelMissing,
    'plugin-update': copy.modelPluginUpdate,
    'plugin-unavailable': copy.modelPluginUnavailable,
    'download-failed': copy.modelDownloadFailed,
    'check-failed': copy.modelCheckFailed,
  }[modelView.state]
  const modelHint = {
    ready: '',
    checking: '',
    verifying: '',
    downloading: '',
    missing: copy.modelMissingHint,
    'plugin-update': copy.modelPluginUpdateHint,
    'plugin-unavailable': copy.modelPluginUnavailableHint,
    'download-failed': copy.modelDownloadFailedHint,
    'check-failed': copy.modelCheckFailedHint,
  }[modelView.state]
  const downloadBytes = useMemo(() => {
    const files = models?.files ?? []
    return files.reduce(
      (acc, file) => ({ installed: acc.installed + (file.installedBytes || 0), total: acc.total + (file.totalBytes || 0) }),
      { installed: 0, total: 0 },
    )
  }, [models?.files])

  const handleInstall = async () => {
    setModelError('')
    setModelsBusy(true)
    try {
      setModels(await api.install())
    } catch {
      toast.error(copy.modelSetupFailed)
      await refreshModels()
    } finally {
      setModelsBusy(false)
    }
  }

  const handleCheckModels = () => {
    setModelError('')
    setProbing(true)
    setProbeKey((key) => key + 1)
  }

  const handleManagePlugins = () => {
    setSettingsTab('plugins')
    navigate('/settings')
  }

  const handleAnalyze = async () => {
    if (analysisBusy || running) return
    setAnalysisBusy(true)
    try { setStatus(await api.start()) }
    catch (err) { toast.error(peopleErrorMessage(err)) }
    finally { setAnalysisBusy(false) }
  }

  const handleCancel = async () => {
    if (analysisBusy) return
    setAnalysisBusy(true)
    try { await cancelPeopleIndex(); await refreshStatus() }
    catch (err) { toast.error(peopleErrorMessage(err)) }
    finally { setAnalysisBusy(false) }
  }

  const showInGallery = (personId: string) => {
    // 定位到照片所在文件夹只有工作台做得到：有外层回调就交给它，
    // 没有就退回「只设人物筛选、关掉面板」的老行为。
    if (onShowInGallery) {
      onShowInGallery(personId)
      return
    }
    setFilters({ ...filters, personId })
    onClose()
  }

  /* ─── 一级列表的选中 / 打开 ─── */

  const focusPerson = useCallback(
    (personId: string | null) => {
      setFocusedId(personId)
      onFocusPersonChange?.(personId)
      onSelectSource(groups.find((group) => group.personId === personId)?.coverAssetId ?? null)
    },
    [groups, onFocusPersonChange, onSelectSource],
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
    [applySelection, focusPerson, groups, selectedIds],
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

  const closePerson = useCallback(() => {
    onOpenPersonChange(null)
    onSelectSource(null)
  }, [onOpenPersonChange, onSelectSource])

  // 聚焦的人物从当前列表里消失（被合并掉 / 删掉 / 被筛选排除）：右栏退回资源信息栏。
  useEffect(() => {
    if (!focusedId || loading) return
    if (groups.some((group) => group.personId === focusedId)) return
    setFocusedId(null)
    onFocusPersonChange?.(null)
    onSelectSource(null)
  }, [focusedId, groups, loading, onFocusPersonChange, onSelectSource])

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
    if (selectedIds.length === 0 || openPersonId) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || selectionBusy || mergeOpen || deleteOpen) return
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return
      clearSelection()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [clearSelection, selectedIds.length, selectionBusy, mergeOpen, deleteOpen, openPersonId])

  /* ─── 批量动作 ─── */

  // 批量合并的目标只能是「选中的这几个」里活下来的那一个：点谁，其余人的人脸都并过去。
  // 顺带也就有了名字与封面，不必再为弹目标列表多跑一趟后端。
  const mergeTargets = useMemo(
    () => groups.filter((group) => selectedIds.includes(group.personId)),
    [groups, selectedIds],
  )
  const canMerge = mergeTargets.length > 1 && mergeTargets.every((group) => group.kind === mergeTargets[0].kind)

  const mergeInto = async (targetId: string) => {
    const sources = selectedIds.filter((id) => id !== targetId)
    if (!canMerge || !selectedIds.includes(targetId) || sources.length === 0 || selectionBusy) return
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

  const taskCopy = status?.kind === 'animals' ? recognitionCopy(lang, 'animals') : recognitionCopy(lang, 'people')
  const taskIsHere = status?.kind === kind
  // 分析状态分四态：进行中 / 失败 / 还有照片没分析 / 已完成（没有活儿要干）。
  // 「还有照片没分析」只有这轮状态里带着计数时才知道；进程重开或换库之后状态是 idle、
  // 计数归零，这时不能再摆出一副「还得继续分析」的样子——库里的分组明明就在上面摆着，
  // 那种情况只能说「结果已就绪」，也不去断言「已完成」（中间可能又导入了新照片）。
  const analyzeFailed = taskIsHere && status?.state === 'failed'
  const analyzedCount = taskIsHere || running ? (status?.processed ?? 0) : 0
  const analysisTotal = taskIsHere || running ? (status?.total ?? 0) : 0
  const analysisPercent = analysisTotal > 0 ? Math.min(100, Math.round((analyzedCount / analysisTotal) * 100)) : 0
  const analysisPending = !running && !analyzeFailed && analysisTotal > 0 && analyzedCount < analysisTotal
  // 完成态要么库里有分组（结果就在上面），要么这一轮确实跑过（哪怕一张脸都没识别到——
  // 那时也该给个「分析完成」的说法，而不是留着中间那个「还没有人物分组」的空状态干瞪眼）。
  const analysisFinished = !running && !analyzeFailed && !analysisPending && (groups.length > 0 || analysisTotal > 0)
  const analysisText = running
    ? peopleText(taskCopy.analyzeProgress, { current: analyzedCount.toLocaleString(), total: analysisTotal.toLocaleString(), faces: (status?.faces ?? 0).toLocaleString() })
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
      {!modelReady && (
        // 与资源库其它空状态同款：图标块 + 标题 + 说明 + 主操作，不再是浮在中间的卡片。
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <div className="flex w-full max-w-md flex-col items-center text-center">
            <div
              className="flex h-14 w-14 items-center justify-center rounded-2xl bg-secondary/80 shadow-[inset_0_1px_0_rgba(255,255,255,0.4)]"
              style={{ color: 'var(--muted-foreground)' }}
            >
              {probing || installBusy ? <Loader2 size={22} className="animate-spin" aria-hidden="true" /> : modelView.action === 'plugins' ? <Puzzle size={22} aria-hidden="true" /> : <ShieldCheck size={22} aria-hidden="true" />}
            </div>
            <p className="mt-3 text-sm font-medium">
              {modelTitle}
            </p>
            {modelHint && (
              <p className="mt-1.5 max-w-sm text-xs" style={{ color: 'var(--muted-foreground)' }}>
                {modelHint}
              </p>
            )}
            {modelView.action && (
              <div className="mt-5 flex flex-wrap justify-center gap-2">
                <Button size="lg" onClick={modelView.action === 'plugins' ? handleManagePlugins : modelView.action === 'download' ? () => void handleInstall() : handleCheckModels} className="px-4 text-xs font-medium shadow-sm">
                  {modelView.action === 'plugins' ? <Puzzle className="size-3.5" aria-hidden="true" /> : modelView.action === 'download' ? <Download className="size-3.5" aria-hidden="true" /> : <RefreshCw className="size-3.5" aria-hidden="true" />}
                  {modelView.action === 'plugins' ? copy.modelManagePlugins : modelView.action === 'download' ? modelView.state === 'download-failed' ? copy.modelRetryDownload : copy.modelDownload : copy.modelRecheck}
                </Button>
                {modelView.action === 'plugins' && <Button variant="outline" size="lg" onClick={handleCheckModels} className="px-4 text-xs"><RefreshCw className="size-3.5" aria-hidden="true" />{copy.modelRecheck}</Button>}
              </div>
            )}
            {installBusy && (
              <div className="mt-3 w-full max-w-sm text-xs" style={{ color: 'var(--muted-foreground)' }}>
                <p>
                  {models?.state === 'checking' ? copy.modelVerifying : copy.modelDownloading}
                  {downloadBytes.total > 0 && ` · ${peopleText(copy.modelProgress, {
                    current: Math.round(downloadBytes.installed / (1024 * 1024)),
                    total: Math.round(downloadBytes.total / (1024 * 1024)),
                  })} MB`}
                </p>
                {downloadBytes.total > 0 && (
                  <div role="progressbar" aria-label={copy.modelDownloading} aria-valuemin={0} aria-valuemax={downloadBytes.total} aria-valuenow={Math.min(downloadBytes.installed, downloadBytes.total)} className="mt-2 h-1 w-full overflow-hidden rounded-full" style={{ backgroundColor: 'var(--muted)' }}>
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
            <p className="mt-4 max-w-sm text-xs" style={{ color: 'var(--muted-foreground)', opacity: 0.75 }}>
              {copy.subtitle}
            </p>
          </div>
        </div>
      )}

      {modelReady && openPersonId && (
        <PersonDetail
          personId={openPersonId}
          kind={kind}
          copy={copy}
          onBack={closePerson}
          onChanged={notifyChanged}
          onShowInGallery={showInGallery}
          onSelectSource={onSelectSource}
        />
      )}

      {modelReady && !openPersonId && (
        <>
          <AlertDialog open={mergeOpen} onOpenChange={(open) => { if (!selectionBusy) setMergeOpen(open) }}>
            <AlertDialogContent>
              <AlertDialogHeader icon={Merge}>
                <AlertDialogTitle>{copy.mergeSelected}</AlertDialogTitle>
                <AlertDialogDescription>{peopleText(copy.mergeSelectedHint, { count: selectedIds.length })}</AlertDialogDescription>
              </AlertDialogHeader>
              <Select value={mergeTarget} onValueChange={setMergeTarget} disabled={selectionBusy}>
                <SelectTrigger aria-label={copy.mergePlaceholder} className="w-full"><SelectValue placeholder={copy.mergePlaceholder} /></SelectTrigger>
                <SelectContent>{mergeTargets.map((group) => <SelectItem key={group.personId} value={group.personId}><span className="flex items-center gap-2">{group.coverUrl && <img src={group.coverUrl} alt="" className="size-7 rounded object-cover" />}<span className="truncate">{groupLabel(group, copy.unnamed)}</span><span className="text-xs text-muted-foreground">{group.faceCount}</span></span></SelectItem>)}</SelectContent>
              </Select>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={selectionBusy}>{copy.cancel}</AlertDialogCancel>
                <AlertDialogAction disabled={selectionBusy || !canMerge || !mergeTargets.some((group) => group.personId === mergeTarget)} onClick={(event) => { event.preventDefault(); void mergeInto(mergeTarget) }}>{selectionBusy && <Loader2 className="animate-spin" />}{copy.mergeConfirm}</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          <AlertDialog open={deleteOpen} onOpenChange={(open) => { if (!selectionBusy) setDeleteOpen(open) }}>
            <AlertDialogContent>
              <AlertDialogHeader icon={Trash2} tone="destructive"><AlertDialogTitle>{peopleText(copy.batchDeleteConfirm, { count: selectedIds.length })}</AlertDialogTitle><AlertDialogDescription>{copy.deleteBody}</AlertDialogDescription></AlertDialogHeader>
              <AlertDialogFooter><AlertDialogCancel disabled={selectionBusy}>{copy.cancel}</AlertDialogCancel><AlertDialogAction variant="destructive" disabled={selectionBusy} onClick={(event) => { event.preventDefault(); void deleteSelected() }}>{selectionBusy && <Loader2 className="animate-spin" />}{copy.deleteGroup}</AlertDialogAction></AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          <AlertDialog open={stateConfirm !== null && selectedIds.length > 0} onOpenChange={(open) => { if (!selectionBusy && !open) setStateConfirm(null) }}>
            <AlertDialogContent>
              <AlertDialogHeader tone={stateConfirm === 'hidden' ? 'destructive' : 'default'}>
                <AlertDialogTitle>
                  {peopleText(stateConfirm === 'hidden' ? copy.hideGroupsConfirmTitle : copy.confirmGroupsConfirmTitle, { count: selectedIds.length })}
                </AlertDialogTitle>
                <AlertDialogDescription>{stateConfirm === 'hidden' ? copy.hideGroupsConfirmBody : copy.confirmGroupsConfirmBody}</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={selectionBusy}>{copy.cancel}</AlertDialogCancel>
                <AlertDialogAction
                  variant={stateConfirm === 'hidden' ? 'destructive' : 'default'}
                  disabled={selectionBusy}
                  onClick={(event) => {
                    event.preventDefault()
                    const next = stateConfirm
                    setStateConfirm(null)
                    if (next) void applyState(next)
                  }}
                >{selectionBusy && <Loader2 className="animate-spin" />}{stateConfirm === 'hidden' ? copy.hideGroup : copy.confirmGroup}</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>

          {/* 滚动位置一路记下来：进二级时列表容器会被卸载，回来后要把它放回原处
              （进二级的入口不止双击卡片，还有右栏信息栏的「打开分组」）。 */}
          <ScrollArea
            viewportRef={scrollRef}
            onScroll={(event) => { savedScrollRef.current = event.currentTarget.scrollTop }}
            className="min-h-0 flex-1" contentClassName="px-3 pb-24 pt-2"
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
                title={nameFilter || stateFilter ? copy.emptySearchTitle : running ? taskCopy.analyzing : copy.emptyTitle}
                description={nameFilter || stateFilter ? copy.emptySearchHint : copy.emptyHint}
                actionLabel={nameFilter || stateFilter ? copy.clearFilters : !running && !analysisBusy ? copy.analyze : undefined}
                onAction={nameFilter || stateFilter ? () => { setNameFilter(''); setStateFilter('') } : !running && !analysisBusy ? () => void handleAnalyze() : undefined}
                className="py-16"
              />
            ) : (
              // 改筛选 / 搜名字时保留上一批人物卡，别把整片内容换成一颗转圈（不做压暗渐变）。
              <div className="grid grid-cols-[repeat(auto-fill,minmax(144px,1fr))] gap-3" aria-busy={loading}>
                {groups.map((group) => <RecognitionGroupCard key={group.personId} group={group} copy={copy} selected={selectedIds.includes(group.personId)} focused={focusedId === group.personId} busy={selectionBusy || loading} onSelect={(intent) => selectPerson(group.personId, intent)} onOpen={() => openPerson(group.personId)} />)}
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
          onMerge={() => { setMergeTarget(''); setMergeOpen(true) }}
          onConfirm={() => setStateConfirm('confirmed')}
          onHide={() => setStateConfirm('hidden')}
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
          <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden whitespace-nowrap text-xs">
            {running && <Loader2 size={11} className="shrink-0 animate-spin" style={{ color: 'var(--primary)' }} />}
            {analyzeFailed && <TriangleAlert size={14} className="shrink-0 text-destructive" />}
            {analysisPending && <ScanFace size={11} className="shrink-0" style={{ color: 'var(--muted-foreground)' }} />}
            {analysisFinished && <CheckCircle2 size={14} className="shrink-0 text-muted-foreground" />}
            <span
              className={`min-w-0 truncate${running ? ' animate-pulse' : ''}`}
              style={{ color: running ? 'var(--primary)' : analyzeFailed ? 'var(--destructive)' : 'var(--muted-foreground)' }}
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
              disabled={analysisBusy}
              className="shrink-0 text-xs"
            >
              <Square className="size-2.5" />
              {copy.cancelAnalyze}
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => void handleAnalyze()}
              disabled={analysisBusy}
              className="shrink-0 text-xs"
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
