import { useRecognitionSource } from '@/features/library/local/people/use-recognition-source'
import { LibraryDetailsPanel } from '@/components/ui/library/LibraryDetailsPanel'
import { selectLibraryItem, type LibrarySelectionIntent } from '@/lib/library/selection'
import { canMoveFolderTo, folderDropHandlers as createFolderDropHandlers } from '@/lib/library/folder-drop'
import { LibraryPaletteFilter } from '@/components/ui/library/LibraryPaletteFilter'
import { ScrollArea } from '@/components/ui/scroll-area'
import { CollapseRegion } from '@/components/ui/CollapseRegion'
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent as ReactDragEvent, KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { createPortal } from 'react-dom'
import type { CSSProperties } from 'react'
import {
  ArchiveRestore, ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, CircleHelp, CopyCheck, FileQuestion, Film, Folder, FolderOpen, Heart, Inbox, Layers, Loader2, PanelRightClose, PanelRightOpen, Star,
  Pause, Play, RefreshCw, ScanSearch, Settings2, Smartphone, Square, Upload, X,
} from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Toggle } from '@/components/ui/toggle'
import { SelectDropdown } from '@/components/ui/SelectDropdown'
import { LibraryNavItem, LibrarySidebarSection, LibraryStatusBar, LibraryTagSearchInput, LibraryToolbar, LibraryViewToggle, LibraryZoomSlider, libraryPhotoViewOptions } from '@/components/ui/library/index'
import { isPinnedAtScrollTop, scheduleRepinToScrollTop } from '@/components/ui/library/pin-to-scroll-top'
import { LivePhotoIcon } from '@/components/icons/LivePhotoIcon'
import { useAuth } from '@/contexts/AuthContext'
import { useLanguage } from '@/contexts/LanguageContext'
import { useUploadQueue } from '@/contexts/UploadQueueContext'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
import { useDataRevision } from '@/hooks/useDataRevision'
import { usePortalTarget } from '@/hooks/usePortalTarget'
import { FILE_DROP_EVENT, fileDropPaths, type FileDropEventPayload } from '@/lib/desktop/file-drop-event'
import { pastedFilePaths, pastedFiles } from '@/lib/desktop/clipboard-files'
import { useLibrarySections, useLocalLibrarySidebar, usePreferences } from '@/store/preferences'
import { EASE_OUT_EXPO } from '@/lib/ui/motion-presets'
import { useUploadIntentStore } from '@/store/upload-intent'
import { Events } from '@wailsio/runtime'
import {GetStorageSources, PrepareClipboardUpload, PrepareLocalAssetUpload} from '@/../bindings/mo-gallery-desktop/app'
import type * as wailsTypes from '@/../bindings/mo-gallery-desktop/types/models'
import { localLibraryApi, parseLocalLibraryError } from '@/features/library/local/api'
import { publishEmbeddingIndexStatus, useSemanticSortReadiness } from '@/features/library/local/embedding/semantic-sort'
import { EmbeddingIndexControl } from '@/features/library/local/embedding/EmbeddingIndexControl'
import { CreateFolderDialog } from '@/features/library/local/dialogs/CreateFolderDialog'
import { DeleteAssetDialog } from '@/features/library/local/dialogs/DeleteAssetDialog'
import { DeleteFolderDialog } from '@/features/library/local/dialogs/DeleteFolderDialog'
import { FolderPropertiesDialog } from '@/features/library/local/dialogs/FolderPropertiesDialog'
import { FolderTrashSection } from './FolderTrashSection'
import { ImportModeDialog } from '@/features/library/local/dialogs/ImportModeDialog'
import { useMobileTransfer } from '@/features/library/local/useMobileTransfer'
import { MobileTransferDialog, MobileTransferIndicator } from '@/features/library/local/dialogs/MobileTransferDialog'
import { LocalAssetBatchDetails } from './LocalAssetBatchDetails'
import { LocalAssetDetails } from './LocalAssetDetails'
import { LocalAssetFilters } from './LocalAssetFilters'
import { SemanticSearchToggle } from './SemanticSearchToggle'
import { PeopleNavItem } from '@/features/library/local/people/PeopleNavItem'
import { PeoplePanel } from '@/features/library/local/people/PeoplePanel'
import { PersonDetails } from '@/features/library/local/people/PersonDetails'
import { NearDuplicatePanel } from './NearDuplicatePanel'
import { peopleCopy } from '@/features/library/local/people/copy'
import { facePluginStatus, listPeopleGroups, readCachedFacePluginStatus, type FacesPluginStatus } from '@/features/library/local/people/api'
import { LocalAssetGrid } from './LocalAssetGrid'
import { registerLibraryPageHost, visibleLibraryAssetIds, type LibraryPageHost } from '@/lib/ai-assistant/page/library-view'
import {
  notifyLocalLibraryViewChanged,
  registerLocalLibraryViewAdapter,
  type LocalLibraryViewState,
} from '@/features/library/navigation-history'
import { LocalAssetSelectionToolbar } from './LocalAssetSelectionToolbar'
import { buildWorkbenchHandoffUrl } from '@/lib/ai-assistant/chat/handoff'
import { MAX_ATTACHED_IMAGES } from '@/lib/ai-assistant/chat/constants'
import { AI_PROMPT_ESSAY_INTERVIEW, AI_PROMPT_ESSAY_ONE_CLICK, interpolateAiPrompt } from '@/lib/ai/prompts'
import { loadAiScene } from '@/lib/ai/scene-runtime'
import { getErrorMessage } from '@/pages/settings/shared'
import { DeleteAssetsDialog } from '@/features/library/local/dialogs/DeleteAssetsDialog'
import { LocalAssetRepaint } from './LocalAssetRepaint'
import { LocalLibraryPreview } from './LocalLibraryPreview'
import { LocalImageCropView } from './LocalImageCropView'
import { LocalLibraryGuide, LOCAL_LIBRARY_GUIDE_SEEN_KEY } from '@/features/library/local/entry/LocalLibraryGuide'
import { MoveFolderDialog } from '@/features/library/local/dialogs/MoveFolderDialog'
import { AssetFileOperationDialog } from '@/features/library/local/dialogs/AssetFileOperationDialog'
import { AssetMoveConflictDialog } from '@/features/library/local/dialogs/AssetMoveConflictDialog'
import { AddToCollectionConfirmDialog } from '@/features/library/local/dialogs/AddToCollectionConfirmDialog'
import { OrganizationEditorDialog } from '@/features/library/local/dialogs/OrganizationEditorDialog'
import type { OrganizationEditorTarget } from '@/features/library/local/dialogs/OrganizationEditorDialog'
import { OrganizationNavigation } from './OrganizationNavigation'
import type { OrganizationDeleteTarget } from './OrganizationNavigation'
import { DeleteOrganizationDialog } from '@/features/library/local/dialogs/DeleteOrganizationDialog'
import { PermanentDeleteFolderDialog } from '@/features/library/local/dialogs/PermanentDeleteFolderDialog'
import { RemoveMissingAssetDialog } from '@/features/library/local/dialogs/RemoveMissingAssetDialog'
import { LocalLibraryExtensionsDialog } from '@/features/library/local/dialogs/LocalLibraryExtensionsDialog'
import { LocalLibrarySidebarDialog } from '@/features/library/local/dialogs/LocalLibrarySidebarDialog'
import { ImageUploadSettingsModal, type UploadSettings } from '@/components/admin/ImageUploadSettingsModal'
import { loadLocalLibraryUploadSettings, normalizeLocalLibraryUploadSettings, saveLocalLibraryUploadSettings } from '@/features/library/local/upload-settings-persistence'
import { RestoreFolderDialog } from '@/features/library/local/dialogs/RestoreFolderDialog'
import { useLocalLibraryStore } from '@/features/library/local/store'
import { isPhotoAsset } from '@/features/library/local/types'
import type { AssetFileOperationPlan, AssetPage, BatchAssetOrganizationUpdate, FolderDeletionPreview, FolderFileOperationPlan, FolderItem, FolderProperties, FolderTrashEntry, LibrarySnapshot, LocalAsset, LocalAssetClip, LocalImageEditResult, LocalLibraryEvent, LocalLibraryImportMode, LocalTag, LocalCollection, CollectionGroup } from '@/features/library/local/types'
import { DEFAULT_IMPORT_MODE, effectiveImportMode, shouldAskImportMode } from '@/features/library/local/types'
import type { LocalLibraryCopy } from '@/features/library/local/copy'

const EMPTY_EXISTING_ASSET_IDS: string[] = []

interface Props {
  copy: LocalLibraryCopy
  snapshot: LibrarySnapshot
  onSnapshot: (snapshot: LibrarySnapshot) => void
  onClose: () => void
  /** 资源库页传入：本工作台是当前可见的「本地」标签页，顶栏 / 标题栏才投放入口。 */
  active?: boolean
  selectionMode?: boolean
  existingAssetIds?: string[]
  onSelectionChange?: (assets: LocalAsset[]) => void
}

import {
  ancestorFolderPaths,
  EMPTY_PAGE,
  FOLDER_DRAG_TYPE,
  INBOX_FOLDER_PATH,
  parentFolderPath,
  runResultsMessage,
  scanLabel,
  SIDEBAR_COLORS,
  type FolderTarget,
} from './workbench-shared'
import { AllAssetsNavContextTarget, FolderContextTarget, FolderRenameInput, StatButton } from './WorkbenchSidebarParts'

/**
 * 「定位文件位置」在左侧栏亮起的时长（毫秒）。Motion 负责淡出，这个计时器负责把
 * 高亮层卸载，两边对齐才不会看到「亮着不动」。原先是 index.css 的 ui-reveal-flash
 * 关键帧，改用 Motion 后由 `RevealFlashOverlay` 承担。
 */
const REVEAL_FLASH_MS = 1800

/**
 * 定位落点的高亮层：铺在整行之上的一层 primary 淡色 + 2px 内描边，只做淡出。
 *
 * 走「半透明覆盖层 + opacity」而不是直接动行的 background-color：行的底色取决于
 * 三态（投放目标 / 选中 / 悬停），直接改底色会和这些类抢优先级，覆盖层则不参与竞争。
 */
function RevealFlashOverlay() {
  const reduceMotion = useReducedMotion()
  if (reduceMotion) {
    // 减弱动效：不淡出，静态亮起到计时器把整层卸掉（反馈不能因为降级就丢掉）。
    return (
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-lg bg-primary/25 ring-2 ring-primary/70 ring-inset opacity-65"
      />
    )
  }
  return (
    <motion.span
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 rounded-lg bg-primary/25 ring-2 ring-primary/70 ring-inset"
      initial={{ opacity: 1 }}
      animate={{ opacity: [1, 0.65, 0] }}
      transition={{ duration: REVEAL_FLASH_MS / 1000, times: [0, 0.55, 1], ease: 'linear' }}
    />
  )
}

/**
 * 左栏的「相似图检查」入口。
 *
 * 与 Live Photo / 人物一样是**扩展项**：默认不进侧栏，用户在「所有资源」右键 →「管理侧栏」
 * 里勾上之后才出现（顺序也在那里调）。点击即切到这一批（打开占满画廊区的覆盖层），
 * 与「视频 / Live Photo / 人物」同构，不再带行内 Switch 开关。
 */
function NearDuplicateNavItem({ label, active, onClick }: { label: string, active: boolean, onClick: () => void }) {
  return (
    <button
      type="button"
      data-local-library-guide="near-duplicates"
      onClick={onClick}
      aria-pressed={active}
      className={`group relative flex min-h-[32px] w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs transition-all duration-150 outline-none focus-visible:ring-1 focus-visible:ring-ring ${
        active
          ? 'bg-primary/10 text-primary font-medium dark:bg-primary/15'
          : 'text-foreground/80 font-normal hover:bg-secondary/70 hover:text-foreground'
      }`}
    >
      <CopyCheck size={16} className={`shrink-0 transition-colors ${active ? 'text-primary' : 'text-muted-foreground/80 group-hover:text-foreground'}`} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </button>
  )
}

/**
 * 左侧栏那几个「范围」入口。它们是一层**互斥**的浏览上下文：一次只看其中一批内容，
 * 所以用一个枚举表示，而不是散开的五个布尔量 —— 散开时每个入口都要自己写一遍
 * 「把别人清零」，漏一个就串味（「缺失」忘了退收藏就查不出东西）。
 */
type LocalLibraryBrowseScope = 'all' | 'favorites' | 'videos' | 'livePhoto' | 'missing' | 'trashed'

/**
 * 两次查询结果是不是「画面上完全一样」的一批。
 *
 * 只比会进画面的几个字段：换栏时垫上来的缓存与随后落地的那次请求，绝大多数情况是同一批资源，
 * 但两次反序列化出来的对象不是同一个引用。若能认定它们等价，就让调用方保留旧数组，memo 过的
 * 卡片整批跳过重渲染 —— 否则每次换栏都要重建几十张卡（连同缩略图 <img> 的解析），一次换栏
 * 变成一整轮无效的栅格化工作。其余字段（大小、时间、标签等）只随文件系统变化，真变了会走
 * refreshKey 重新查询，不靠这里兜底。
 */
function sameAssetBatch(left: LocalAsset[], right: LocalAsset[]): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  if (left.length === 0) return true
  for (let index = 0; index < left.length; index += 1) {
    const current = left[index]
    const incoming = right[index]
    if (current === incoming) continue
    if (current.id !== incoming.id) return false
    if (current.thumbnailUrl !== incoming.thumbnailUrl) return false
    if (current.previewStatus !== incoming.previewStatus) return false
    if (current.availability !== incoming.availability) return false
  }
  return true
}

export function LocalLibraryWorkbench({ copy, snapshot, onSnapshot, onClose, active = false, selectionMode = false, existingAssetIds = EMPTY_EXISTING_ASSET_IDS, onSelectionChange }: Props) {
  const navigate = useNavigate()
  const { token, isAuthenticated } = useAuth()
  // lang 与 t 一起取：视图切换的三种模式（取值 / 图标 / 文案）与云端共用同一份定义
  // （components/ui/library/photo-view-options.ts），文案就从语言自己取，不再走本端 copy。
  const { t, lang } = useLanguage()
  const { addTasks } = useUploadQueue()
  const foldersOpen = useLibrarySections((state) => state.sections.localFolders)
  const colorsOpen = useLibrarySections((state) => state.sections.localColors ?? true)
  const ratingsOpen = useLibrarySections((state) => state.sections.localRatings ?? true)
  const toggleSection = useLibrarySections((state) => state.toggleSection)
  // 本地资源库左侧栏的「扩展选项」（视频 / Live Photo / 人物 / 相似图检查）：由「全部资源」右键
  // 菜单的「管理侧栏」弹窗决定是否显示与顺序；固定项（全部资源 / 收藏）永远排在它们前面。
  // 视频、Live Photo 与相似图检查默认不进侧栏，要用户自己在弹窗里勾上；「人物」由 faces@1 插件
  // 提供，插件可用时按偏好正常显示，插件不可用时连一行都不渲染 —— 这道门禁比另外几个多。
  const sidebarEntryOrder = useLocalLibrarySidebar((state) => state.order)
  const sidebarHiddenEntries = useLocalLibrarySidebar((state) => state.hidden)
  const [facePlugin, setFacePlugin] = useState<FacesPluginStatus | null>(() => readCachedFacePluginStatus())
  const visibleSidebarEntries = sidebarEntryOrder.filter((key) => !sidebarHiddenEntries.includes(key))
  const peopleAvailable = facePlugin?.available === true
  const peopleEntryVisible = peopleAvailable && visibleSidebarEntries.includes('people')
  // 「相似图检查」和人物一样是扩展项，也默认不进侧栏：入口在不在决定面板有没有退路（见下方 effect）。
  const nearDuplicateEntryVisible = visibleSidebarEntries.includes('nearDuplicates')
  // 插件不可用时「人物」连一行都不占：左栏只渲染真的能用的入口，用户为什么看不到它由
  // 「管理侧栏」弹窗解释（那里保留一行禁用态 + 文案），左栏本身不做广告位。
  const renderedSidebarEntries = peopleAvailable
    ? visibleSidebarEntries
    : visibleSidebarEntries.filter((key) => key !== 'people')
  const {
    folder, folders, search, semanticSort, sort, sortDirection, availability, favoritesOnly, tagNames, collectionIds, filters, selectedAsset, previewAsset, expandedFolderPaths,
    setFolder, setFolders, setSearch, setSemanticSort, setSort, setSortDirection, setAvailability, setFavoritesOnly, setTagNames, setCollectionIds, setFilters, clearFilters, selectAsset, setPreviewAsset, toggleFolderExpanded, expandFolderPaths,
  } = useLocalLibraryStore()
  const deferredSearch = useDeferredValue(search.trim())
  // 语义排序的就绪判定（插件 / 模型 / 已有向量），同时决定两件事：开关能不能打开，
  // 以及查询里要不要真的带上 semantic 条件。两件事必须用同一个结论：开关可能是在通道
  // 可用时打开的，之后通道不可用了（插件被停用、换了库），这时不能硬把 semantic 发出去，
  // 否则界面说一套、后端做一套。
  const semanticSortReadiness = useSemanticSortReadiness()
  const semanticSortActive = semanticSort && semanticSortReadiness.ready
  const [page, setPage] = useState<AssetPage>(EMPTY_PAGE)
  // 网格里这批资源属于哪一次查询：与当前查询不一致时它们只是「上一批」，
  // 继续留在原处降级显示（见 LocalAssetGrid 的 stale 入参），
  // 换目录 / 换侧栏 / 改排序筛选都不再先把网格清空成一片空白。
  const [pageQueryKey, setPageQueryKey] = useState('')
  const [loading, setLoading] = useState(true)
  // 后端仍按游标分页返回，前端在首屏之后自动把剩余页续抓完，
  // 不再暴露「加载更多」：网格始终持有当前查询的全部资产。
  const [loadingRest, setLoadingRest] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  // 人物视图是画廊区的一层覆盖面板：侧栏保持可见（入口自己要高亮），
  // 底下的网格继续挂载，关掉面板就回到原来的滚动位置。
  const [peopleOpen, setPeopleOpen] = useState(false)
  const peopleOpenRef = useRef(peopleOpen)
  peopleOpenRef.current = peopleOpen
  const { sourceId: recognitionSourceId, loading: recognitionSourceLoading, selectSource: selectRecognitionSource } = useRecognitionSource(peopleOpen, snapshot.sessionId, peopleCopy[lang].sourceUnavailable)
  // 「相似图检查」和人物一样是画廊区的覆盖层：侧栏入口保持可见，关掉回到原网格。
  const [nearDupOpen, setNearDupOpen] = useState(false)
  // 面板里选中的资源可能不在当前浏览筛选的结果里，页面重拉时不能因此把它从右栏清掉。
  const nearDupOpenRef = useRef(nearDupOpen)
  nearDupOpenRef.current = nearDupOpen
  // 人物视图的「当前」与右栏共用：focusedPersonId 是右栏信息栏显示的那个人；
  // peoplePersonId 是二级详情打开的那个人（一级双击或右栏「打开分组」）。
  // peopleReloadKey 是「别处改了这个分组」的信号：右栏与一级列表都跟着它重拉。
  const [focusedPersonId, setFocusedPersonId] = useState<string | null>(null)
  const [peoplePersonId, setPeoplePersonId] = useState<string | null>(null)
  const [peopleReloadKey, setPeopleReloadKey] = useState(0)
  const [favoriteCount, setFavoriteCount] = useState(0)
  const [livePhotoCount, setLivePhotoCount] = useState(0)
  const [videoCount, setVideoCount] = useState(0)
  const [peopleCount, setPeopleCount] = useState(0)
  const [saving, setSaving] = useState(false)
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve())
  const pendingSaveCountRef = useRef(0)
  const [deleteAsset, setDeleteAsset] = useState<LocalAsset | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [batchDeleteDialogOpen, setBatchDeleteDialogOpen] = useState(false)
  const [batchDeleteBusy, setBatchDeleteBusy] = useState(false)
  const [missingMaintenanceBusy, setMissingMaintenanceBusy] = useState(false)
  const [previewMaintenanceBusy, setPreviewMaintenanceBusy] = useState(false)
  const [extensionsDialogOpen, setExtensionsDialogOpen] = useState(false)
  const [sidebarDialogOpen, setSidebarDialogOpen] = useState(false)
  const [removeMissingAsset, setRemoveMissingAsset] = useState<LocalAsset | null>(null)
  // 「以图搜图」的查询图。它是一条**查询条件**，不是一次性动作：和 folder / search 一样属于
  // 工作台的浏览状态，因此退出方式只有显式清除（工具栏下方横幅上的按钮）——如果点完就消失，
  // 用户没法回头确认自己到底是拿哪张图搜的，也没法在相似结果里再往外走一步。
  // 存 fileName 只为在横幅上写清是拿哪张图搜的。
  const [imageSearch, setImageSearch] = useState<{ assetId: string, fileName: string, mode: 'semantic' | 'phash' } | null>(null)
  const [dropTargetFolder, setDropTargetFolder] = useState<string | null>(null)
  const [assetDropTargetFolder, setAssetDropTargetFolder] = useState<string | null>(null)
  const [draggedFolderPath, setDraggedFolderPath] = useState<string | null>(null)
  const [folderDropTarget, setFolderDropTarget] = useState<string | null>(null)
  const internalDragSessionRef = useRef<string | null>(null)
  const dropMoveBusyRef = useRef(false)
  // 「视频」视图：与 Live Photo/收藏同构的网格视图，只显示可播放的音视频。
  const [videoOnly, setVideoOnly] = useState(false)
  // 视频视图内的「仅显示带片段」筛选。
  const [clipsOnly, setClipsOnly] = useState(false)
  // 从片段入口打开播放器时，限定播放该片段的起止范围。
  const [previewClip, setPreviewClip] = useState<LocalAssetClip | null>(null)
  // 正在编辑的照片；非空时编辑器盖在查看器之上。
  const [editAsset, setEditAsset] = useState<LocalAsset | null>(null)
  const [repaintAsset, setRepaintAsset] = useState<LocalAsset | null>(null)
  // 视图模式是点击切换，直接读写 store。
  // 缩放级别由底部滑杆自己维护（components/ui/library/zoom.ts）：它写 CSS 变量驱动视觉，
  // 并自行按帧合并、防抖持久化。此处不再持有该状态，本组件也就不必为拖动重渲染。
  const viewMode = usePreferences((state) => state.photoViewMode)
  const setViewMode = usePreferences((state) => state.setPhotoViewMode)
  // 右侧信息栏的显示开关：隐藏后浏览区独占整行，网格多出 320px 宽度。
  const detailsVisible = usePreferences((state) => state.libraryDetailsVisible)
  const setDetailsVisible = usePreferences((state) => state.setLibraryDetailsVisible)
  // 以图搜图默认走哪套方案（设置 · 资源库 · 以图搜图）：语义向量 vs 感知哈希。
  const imageSearchScheme = usePreferences((state) => state.libraryImageSearchScheme)
  // 默认勾选：勾选态是「逐层按文件夹浏览」——网格只放当前层自己的文件、子文件夹以导轨
  // 呈现（见 currentChildFolders）。反过来把它默认关掉，等于默认平铺所有子层的文件混在一起。
  const [directFolderOnly, setDirectFolderOnly] = useState(true)
  const [livePhotoOnly, setLivePhotoOnly] = useState(false)
  /**
   * 切换浏览上下文前，先退出当前上下文（收藏 / 视频 / Live Photo / 人物覆盖层）。
   * 这几面各自独立开关，漏退一个就会让人以为「点了没反应」：人物覆盖层开着时 peopleOpen
   * 仍是 true，底下的侧栏条目与文件夹树怎么点都还停在人物上。切换类入口一律先调它。
   */
  const exitBrowseContexts = () => {
    setPeopleOpen(false)
    selectRecognitionSource(null)
    // 人物视图的两层「当前」（右栏聚焦 / 二级详情）也一并收回：从别处切回来时
    // 应该从一级列表重新开始，而不是停在上次那个人的右栏信息上。
    setFocusedPersonId(null)
    setPeoplePersonId(null)
    setFavoritesOnly(false)
    setLivePhotoOnly(false)
    setVideoOnly(false)
    setNearDupOpen(false)
  }

  /**
   * 浏览历史（资源库顶栏的上一步 / 下一步）要能回到「特征识别 / 相似图检查 / 视频与
   * Live Photo 范围 / 以图搜图」这些视图：它们只活在组件里，不在 store 里，所以登记
   * 一个读写适配器（回放时写回），并把每次变化告诉外壳去记一步。
   */
  const navigationViewRef = useRef<LocalLibraryViewState>({
    peopleOpen: false,
    focusedPersonId: null,
    peoplePersonId: null,
    nearDupOpen: false,
    livePhotoOnly: false,
    videoOnly: false,
    clipsOnly: false,
    imageSearch: null,
  })
  navigationViewRef.current = { peopleOpen, focusedPersonId, peoplePersonId, nearDupOpen, livePhotoOnly, videoOnly, clipsOnly, imageSearch }

  useEffect(
    () =>
      registerLocalLibraryViewAdapter({
        get: () => navigationViewRef.current,
        set: (view) => {
          setPeopleOpen(view.peopleOpen)
          setFocusedPersonId(view.focusedPersonId)
          setPeoplePersonId(view.peoplePersonId)
          setNearDupOpen(view.nearDupOpen)
          setLivePhotoOnly(view.livePhotoOnly)
          setVideoOnly(view.videoOnly)
          setClipsOnly(view.clipsOnly)
          setImageSearch(view.imageSearch)
        },
      }),
    [],
  )

  useEffect(() => {
    notifyLocalLibraryViewChanged()
  }, [peopleOpen, focusedPersonId, peoplePersonId, nearDupOpen, livePhotoOnly, videoOnly, clipsOnly, imageSearch])

  /**
   * 左侧栏「范围」入口的唯一实现（所有资源 / 收藏 / 视频 / Live Photo / 缺失 / 回收站）。
   *
   * 以前每个入口都自己写一遍五六个 setter，于是同一件事有几份写法：有的忘退文件夹，
   * 有的忘退收藏（在收藏里点「缺失」就查出一片空），视频栏还得单独记得清 clipsOnly。
   * 这些差异都不是设计，只是「有没有写全」的运气。范围本来就是一个枚举，所以按枚举一次写全，
   * 其余条件一律归零：范围是「看哪一批内容」，不是叠在别处之上的筛选。
   */
  const enterBrowseScope = (scope: LocalLibraryBrowseScope) => {
    exitBrowseContexts()
    setAvailability(scope === 'missing' || scope === 'trashed' ? scope : 'active')
    setFavoritesOnly(scope === 'favorites')
    setLivePhotoOnly(scope === 'livePhoto')
    setVideoOnly(scope === 'videos')
    // 「仅显示带片段」是视频栏内部的一个筛选项，离开视频栏就没有意义，别带着走。
    setClipsOnly(false)
    // 文件夹与相册是「在哪儿看」，不是「筛什么」：换了范围就回到整个库，
    // 否则在某个相册里点「视频」会得到「这个相册里恰好有片段的视频」，看起来像坏了。
    setFolder('')
    // 只在真的有相册条件时才写：`setCollectionIds([])` 每次都造一个新数组，无条件调用会让
    // `query` 每点一次入口就换一次身份，白跑一轮查询（已经在「所有资源」里再点一次也会重拉）。
    if (collectionIds.length > 0) setCollectionIds([])
    // 「在画廊中查看照片」留下的 personId 是人物流程的临时条件：不撤掉的话，接着点「收藏」
    // 查的就是「这个人的收藏」，几乎必然是空的，看起来像点了没反应。personUnnamed 是同一类条件的
    // 另一形态（「所有待命名的人」），一起撤。
    if (filters.personId || filters.personUnnamed) setFilters({ ...filters, personId: undefined, personUnnamed: undefined })
  }

  /**
   * 人物也是左栏的一个范围，只是它画成覆盖层：底下网格保持挂载，关掉面板就回到原来的滚动位置。
   * 所以它走同一份范围重置，区别只在于最后把覆盖层打开。
   */
  const enterPeopleOverlay = () => {
    enterBrowseScope('all')
    setPeopleOpen(true)
  }

  /** 「相似图检查」也是左栏的一个范围，画成覆盖层，与人物面板同构。 */
  const enterNearDuplicateOverlay = () => {
    enterBrowseScope('all')
    setNearDupOpen(true)
  }

  /**
   * 「在画廊中查看照片」：带人物筛选进画廊，并落到这个人的照片所在文件夹。
   *
   * 只设 personId 不够：网格默认「逐层按文件夹浏览」，根目录只列根层文件，而人物
   * 照片多在子文件夹里 —— 跳过去就是一片空白。这里先问一下这个人的资源，取照片
   * 最多的那一层再跳（多文件夹时选主要那一处），并复用文件夹入口那套展开逻辑，
   * 让左侧文件树同步展开、聚焦到那一层。
   */
  const showPeopleInGallery = async (personId: string) => {
    let targetFolder: string | null = null
    try {
      const page = await localLibraryApi.listAssets({ availability: 'active', personId, limit: 200 })
      const counts = new Map<string, number>()
      for (const asset of page.items) {
        const path = parentFolderPath(asset.relativePath)
        counts.set(path, (counts.get(path) ?? 0) + 1)
      }
      let best = ''
      let bestCount = 0
      for (const [path, count] of counts) {
        if (count > bestCount) { best = path; bestCount = count }
      }
      targetFolder = best
    } catch (error) {
      // 查不到就保持当前文件夹：至少人物筛选生效，别把用户甩到一个空目录。
      toast.error(parseLocalLibraryError(error).message)
    }

    setFilters({ ...filters, personId })
    setPeopleOpen(false)
    selectRecognitionSource(null)
    setFocusedPersonId(null)
    setPeoplePersonId(null)
    if (targetFolder === null) return

    const targetFolderItem = folders.find((item) => item.relativePath === targetFolder)
    if (targetFolderItem) openFolderFromContent(targetFolderItem)
    else {
      pendingFolderTreeFocusRef.current = targetFolder
      clearAssetSelection()
      setFolder(targetFolder)
    }
  }

  // 「人物分组变了」的信号：左栏数量 tag、一级列表与右栏都跟着它重拉。
  // 做成稳定引用，免得下游 effect 因为回调每次渲染换身份而重跑。
  const bumpPeopleReload = useCallback(() => setPeopleReloadKey((key) => key + 1), [])

  // 「仅显示照片」是可选筛选项，默认不勾选：默认勾选会让「所有资源」实际只列出照片。
  const photosOnly = filters.photosOnly === true
  const [importBusy, setImportBusy] = useState(false)
  const importBusyRef = useRef(false)
  const [pendingImportPaths, setPendingImportPaths] = useState<string[] | null>(null)
  const [pendingImportDestination, setPendingImportDestination] = useState<string | null>(null)
  // 弹窗的初始选项：沿用上次确认的方式，从未选择过时用内置默认值。
  const [pendingImportMode, setPendingImportMode] = useState<LocalLibraryImportMode>(DEFAULT_IMPORT_MODE)
  // 局域网传输面板：打开即起接收服务，关掉即停；状态放在对话框内部，这里只管开关。
  const mobileTransfer = useMobileTransfer(() => { refreshAssets(); void refreshSnapshot() })
  const activeAssetRequestsRef = useRef(0)
  const assetQueryRequestIdRef = useRef(0)
  // 上一次写进 page 的会话：换资源库时那份资源属于另一个库，必须丢掉而不是当「上一批」继续显示。
  const pageSessionRef = useRef('')
  const previewStatusOverridesRef = useRef(new Map<string, string>())
  // 换范围必须清空网格（见下面的范围切换守卫），但「清空」到「再看到照片」之间那段空白没必要
  // 每次来回切都重演一遍：本地库这条查询几十毫秒就回来了，而用户多半是在几面之间来回跳。
  // 所以把**范围级查询**（没进文件夹、没进相册）的首屏结果按 queryKey 留一份，回到同一面时先用
  // 它原地铺上，随后那次请求落地即覆盖。
  //
  // 只收范围级查询、并给到 12 格的余量，是这一版的关键修正：早先不分查询照单全收（8 格 LRU），
  // 逛文件夹 / 搜关键词那些一次性查询会把侧栏这几面的位置挤掉，于是「刚切过去还是稳的、过一会儿
  // 又闪一下」——挤掉之后又回到「清空 + 垫骨架」的老路。文件夹与相册里的内容本来就在用户眼皮
  // 底下进出，不需要这份垫场；把位置留给会反复回访的那几面。
  const pageCacheRef = useRef(new Map<string, AssetPage>())
  // 上限只防失控：范围级查询的去重键很少（几个面 × 有没有关键词 / 筛选）。
  const PAGE_CACHE_LIMIT = 12
  const [scanBusy, setScanBusy] = useState(false)
  const [createFolderParent, setCreateFolderParent] = useState<FolderTarget | null>(null)
  // 就地改名的目标：右键菜单选「重命名」后，该文件夹行上直接变成输入框（不再弹对话框）。
  const [renamingFolder, setRenamingFolder] = useState<FolderTarget | null>(null)
  const [organizeFolderTarget, setOrganizeFolderTarget] = useState<{ target: FolderTarget, mode: 'rename' | 'move', initialDestinationParent?: string } | null>(null)
  const [folderMovePlan, setFolderMovePlan] = useState<FolderFileOperationPlan>()
  const [pendingCollectionDrop, setPendingCollectionDrop] = useState<{ assetIds: string[]; collectionId: string } | null>(null)
  const [deleteFolderTarget, setDeleteFolderTarget] = useState<FolderTarget | null>(null)
  const [propertiesFolder, setPropertiesFolder] = useState<FolderTarget | null>(null)
  const [folderProperties, setFolderProperties] = useState<FolderProperties | undefined>()
  const [folderDeletionPreview, setFolderDeletionPreview] = useState<FolderDeletionPreview | undefined>()
  const [folderDeletionPreviewLoading, setFolderDeletionPreviewLoading] = useState(false)
  const [folderDeletionPreviewError, setFolderDeletionPreviewError] = useState<string>()
  const [trashedFolders, setTrashedFolders] = useState<FolderTrashEntry[]>([])
  const [trashedFoldersLoading, setTrashedFoldersLoading] = useState(false)
  const [restoreFolderTarget, setRestoreFolderTarget] = useState<FolderTrashEntry | null>(null)
  const [permanentFolderTarget, setPermanentFolderTarget] = useState<FolderTrashEntry | null>(null)
  const [trashFolderBusyId, setTrashFolderBusyId] = useState<string>()
  const [folderOperationBusy, setFolderOperationBusy] = useState(false)
  const [folderPropertiesLoading, setFolderPropertiesLoading] = useState(false)
  const [assetFileOperation, setAssetFileOperation] = useState<{ mode: 'rename', asset: LocalAsset } | { mode: 'move', assetIds: string[] } | null>(null)
  const [assetMoveConflict, setAssetMoveConflict] = useState<{ assetIds: string[], destinationFolder: string, plan: AssetFileOperationPlan } | null>(null)
  const undoSessionRef = useRef<string | null>(snapshot.sessionId)
  const undoToastIds = useRef(new Set<string | number>())
  useLayoutEffect(() => {
    undoSessionRef.current = snapshot.sessionId
    return () => {
      undoSessionRef.current = null
      for (const id of undoToastIds.current) toast.dismiss(id)
      undoToastIds.current.clear()
    }
  }, [snapshot.sessionId])
  const [assetFileOperationBusy, setAssetFileOperationBusy] = useState(false)
  const [storageSources, setStorageSources] = useState<wailsTypes.StorageSourceDTO[]>([])
  const storageSourcesRevision = useDataRevision('storage-sources')
  const [storageSourcesLoading, setStorageSourcesLoading] = useState(isAuthenticated)
  const [cloudSyncBusy, setCloudSyncBusy] = useState(false)
  const storageSourcesLoadingRef = useRef(false)
  const storageSourcesRequestVersionRef = useRef(0)
  const [uploadSettingsAsset, setUploadSettingsAsset] = useState<LocalAsset | null>(null)
  const [batchUploadSettingsOpen, setBatchUploadSettingsOpen] = useState(false)
  const [uploadPreparing, setUploadPreparing] = useState(false)
  const uploadPreparingRef = useRef(false)
  const [quickUploadSettings, setQuickUploadSettings] = useState<UploadSettings>(() => (
    loadLocalLibraryUploadSettings(typeof window === 'undefined' ? undefined : window.localStorage)
  ))
  const [tags, setTags] = useState<LocalTag[]>([])
  // 搜索框的标签候选：只留名字与颜色，直接用库里的标签表，与侧栏同源。
  const tagSearchOptions = useMemo(() => tags.map((tag) => ({ name: tag.name, color: tag.color })), [tags])
  const [collections, setCollections] = useState<LocalCollection[]>([])
  const [collectionGroups, setCollectionGroups] = useState<CollectionGroup[]>([])
  const [organizationEditor, setOrganizationEditor] = useState<OrganizationEditorTarget | null>(null)
  const [organizationDelete, setOrganizationDelete] = useState<OrganizationDeleteTarget | null>(null)
  const [organizationBusy, setOrganizationBusy] = useState(false)
  const [guideOpen, setGuideOpen] = useState(false)
  // 「导入 / 数据库备份 / 关闭资源库」长在资源库页顶栏、「使用引导」长在窗口标题栏上：
  // 两个宿主都在工作台的祖先之外，所以用 portal 投放；槽位不可用（选择模式对话框、标签页
  // 被隐藏、宿主没渲染）时就地画在下面的头部行里，与搬迁前的表现一致。
  const toolbarSlot = usePortalTarget('[data-library-toolbar-slot]', active)
  const titleBarSlot = usePortalTarget('[data-library-title-bar-slot]', active)
  const [selectedAssetIds, setSelectedAssetIds] = useState<string[]>([])
  const [marqueeActive, setMarqueeActive] = useState(false)
  const [batchDetailsOpen, setBatchDetailsOpen] = useState(false)
  const existingAssetIdSet = useMemo(() => new Set(existingAssetIds), [existingAssetIds])
  const selectionAnchorRef = useRef<string | null>(null)
  // 值放宽到 HTMLElement：文件夹树的每一行是 div，而库根目录那一行是 button，
  // 两者都要能登记进来，好让「定位文件位置」把任意一行滚进视野。
  const folderTreeNodeRefs = useRef(new Map<string, HTMLElement>())
  const pendingFolderTreeFocusRef = useRef<string | null>(null)
  /** 「定位文件位置」刚点亮过的文件夹行；'' 是库根目录那一行，null 表示当前没有。 */
  const [revealedFolderPath, setRevealedFolderPath] = useState<string | null>(null)
  const revealFlashTimerRef = useRef<number | null>(null)

  const toggleFolderCollapsed = toggleFolderExpanded

  const query = useMemo(() => ({
    // limit 取后端上限 200：续抓循环要跑完整个查询，页越大往返次数越少。
    // 以图搜图时关键词通道一并清空：一张图的检索里没有关键词的位置，而且后端在
    // semantic.assetId 那条路上**不回落**成关键词（见下面的说明）。
    folder, directFolderOnly, search: imageSearch ? '' : deferredSearch, sort, sortDirection, availability, favoritesOnly, livePhotoOnly, videoOnly, withClipsOnly: videoOnly && clipsOnly, tagNames, collectionIds, ...filters, photosOnly, limit: 200,
    // 语义排序：开关打开、通道就绪、且搜索词非空时，同时带上关键词（search）与语义
    // （semantic.text）两个通道；后端在 Semantic.Text 非空时自动做 RRF 融合，关键词通道
    // 不被替换。关掉开关时这个键是 undefined，JSON 序列化会整键丢掉 —— 默认路径与改动前一致。
    // 以图搜图（semantic.assetId）排在语义排序之前：两者都是「拿一个查询向量去比」，
    // 同时给出来用户分不清结果按哪边排的。它不要求搜索词非空 —— 查询文本就是那张图。
    // 以图搜图：按设置选的方案走语义向量或感知哈希，二者互斥，只会给其中一个。
    semantic: imageSearch && imageSearch.mode === 'semantic' ? { assetId: imageSearch.assetId } : !imageSearch && semanticSortActive && deferredSearch ? { text: deferredSearch } : undefined,
    phashSimilar: imageSearch && imageSearch.mode === 'phash' ? { assetId: imageSearch.assetId } : undefined,
  }), [availability, clipsOnly, collectionIds, deferredSearch, directFolderOnly, favoritesOnly, filters, folder, imageSearch, livePhotoOnly, semanticSortActive, sort, sortDirection, tagNames, videoOnly])
  const queryKey = useMemo(() => JSON.stringify(query), [query])
  // 网格里显示的是不是「当前查询」的结果。是不是、以及该拿它怎么办（降级显示还是铺骨架），
  // 交给网格自己按这一条判：这里只负责把事实传下去，不再替它算「有没有内容」。
  const pagePending = pageQueryKey !== queryKey
  // 冷等待：这一轮查询手上还没有任何落地过的结果（首次进库、换库、换范围时网格被主动清空）。
  // `pageQueryKey` 还记着上一轮查询键时，说明上一批结果（哪怕是个空页）已经落地过 ——
  // 换目录 / 改筛选 / 切换「不显示子文件夹」只是同批资源换种看法，原地保留等结果，不铺骨架。
  const coldPending = pagePending && pageQueryKey === ''
  const activeQueryKeyRef = useRef(queryKey)
  const selectionQueryKeyRef = useRef(queryKey)
  activeQueryKeyRef.current = queryKey

  // 左栏那几面（所有资源 / 收藏 / 视频 / Live Photo / 缺失 / 回收站）是一层**跨查询**的上下文：
  // 收藏里的那批资源与视频里的那批根本不是同一批。换范围时若仍沿用「上一批留在原处降级显示」
  // （`pagePending` 那条路的用意），用户会先看到上一个范围的内容、再被换成新结果 —— 从人物面板
  // 切到收藏 / 视频 / Live Photo 时那一下「闪出一整屏所有资源」就是这么来的。所以范围一变就地
  // 清空网格、回到加载态；而换目录、改排序、改筛选、打关键词仍然降级显示（那才是「同一批资源
  // 换个看法」，先白一下反而更扎眼）。
  const browseScopeSignature = useMemo(
    () => JSON.stringify([availability, favoritesOnly, livePhotoOnly, videoOnly]),
    [availability, favoritesOnly, livePhotoOnly, videoOnly],
  )
  const renderedScopeSignatureRef = useRef(browseScopeSignature)
  useLayoutEffect(() => {
    if (renderedScopeSignatureRef.current === browseScopeSignature) return
    renderedScopeSignatureRef.current = browseScopeSignature
    // 作废在途请求：否则旧范围的首屏 / 续页仍可能落进刚清空的网格里。
    assetQueryRequestIdRef.current += 1
    // 这一面之前看过就先把上次的首屏铺回去（queryKey 取 ref 而不是入参：本 effect 只应在范围变化
    // 时触发，把 queryKey 放进依赖会让每次改排序 / 筛选都把网格清一次）。命中的那份内容属于同一个
    // 查询条件，紧接着的那次请求落地即覆盖，所以用户看到的是「立刻有内容」，而不是「灰块等着」。
    const cached = pageCacheRef.current.get(activeQueryKeyRef.current)
    setPage(cached ?? EMPTY_PAGE)
    setPageQueryKey(cached ? activeQueryKeyRef.current : '')
    setLoading(true)
  }, [browseScopeSignature])

  // 右键「以图搜索」：把这张照片本身当作查询条件。关键词一起清掉——留着只会让用户以为
  // 自己搜的还是刚才那串词，而结果其实完全由这张图决定。
  const searchByImage = useCallback((asset: LocalAsset) => {
    setSearch('')
    setImageSearch({ assetId: asset.id, fileName: asset.fileName, mode: imageSearchScheme })
  }, [setSearch, imageSearchScheme])

  const foldersByParentId = useMemo(() => {
    const map = new Map<string, FolderItem[]>()
    for (const item of folders) {
      const key = item.parentId || ''
      map.set(key, [...(map.get(key) || []), item])
    }
    return map
  }, [folders])

  const foldersById = useMemo(() => new Map(folders.map((item) => [item.id, item])), [folders])

  const folderTreeAssetCounts = useMemo(() => {
    const byId = new Map(folders.map((item) => [item.id, item.assetCount]))
    const deepestFirst = folders.toSorted((left, right) => (
      right.relativePath.split('/').length - left.relativePath.split('/').length
    ))
    for (const item of deepestFirst) {
      const count = byId.get(item.id) || 0
      if (item.parentId) byId.set(item.parentId, (byId.get(item.parentId) || 0) + count)
    }
    return byId
  }, [folders])

  // 显式被排除的文件夹行：标记就挂在文件夹这一行上，所以改名 / 移动后依然跟着走。
  const excludedFolderPaths = useMemo(
    () => new Set(folders.filter((item) => item.excluded).map((item) => item.relativePath)),
    [folders],
  )

  // 有效排除态：祖辈里有一个被排除，这一行（及其整棵子树）的资产同样不会被查询搜到。
  const isFolderExcluded = useCallback(
    (relativePath: string) => ancestorFolderPaths(relativePath).some((path) => excludedFolderPaths.has(path)),
    [excludedFolderPaths],
  )

  const refreshSnapshot = useCallback(async () => {
    const sessionId = snapshot.sessionId
    if (undoSessionRef.current !== sessionId) return
    try {
      const next = await localLibraryApi.snapshot()
      if (undoSessionRef.current === sessionId && next.sessionId === sessionId) onSnapshot(next)
    } catch { /* session may be closing */ }
  }, [onSnapshot, snapshot.sessionId])

  const reloadFolders = useCallback(async () => {
    const sessionId = snapshot.sessionId
    if (undoSessionRef.current !== sessionId) return
    try {
      const next = await localLibraryApi.listFolders()
      if (undoSessionRef.current === sessionId) setFolders(next)
    } catch (error) {
      if (undoSessionRef.current === sessionId) toast.error(parseLocalLibraryError(error).message)
    }
  }, [snapshot.sessionId])

  const reloadFavoriteCount = useCallback(async () => {
    try {
      const result = await localLibraryApi.listAssets({ availability: 'active', favoritesOnly: true, limit: 1 })
      setFavoriteCount(result.total)
    } catch { /* the active asset request reports session errors */ }
  }, [])

  const reloadLivePhotoCount = useCallback(async () => {
    try {
      const result = await localLibraryApi.listAssets({ availability: 'active', livePhotoOnly: true, limit: 1 })
      setLivePhotoCount(result.total)
    } catch { /* the active asset request reports session errors */ }
  }, [])

  const reloadVideoCount = useCallback(async () => {
    try {
      const result = await localLibraryApi.listAssets({ availability: 'active', videoOnly: true, limit: 1 })
      setVideoCount(result.total)
    } catch { /* the active asset request reports session errors */ }
  }, [])

  /**
   * 左栏「人物」的数量 tag。取的是人物面板首屏那一份列表（默认状态 = 已确认 + 待确认，
   * 见 people/api.ts 里 state 为空时不下发 state 的约定），所以 tag 上的数字就是点进去
   * 会看到的人数，隐藏/拒绝的分组不算在内。
   * 插件不可用时直接跳过：那时入口本身不渲染，留着上一次的数字没有意义。
   */
  const reloadPeopleCount = useCallback(async () => {
    if (!peopleAvailable) return
    try {
      setPeopleCount((await listPeopleGroups({ state: '' })).length)
    } catch { /* 人脸能力由插件提供：失败时保持静默，入口的显隐另有 facePluginStatus 决定 */ }
  }, [peopleAvailable])

  const reloadOrganization = useCallback(async () => {
    try {
      const [nextTags, nextGroups, nextCollections] = await Promise.all([localLibraryApi.listTags(), localLibraryApi.listCollectionGroups(), localLibraryApi.listCollections()])
      setTags(nextTags)
      setCollectionGroups(nextGroups)
      setCollections(nextCollections)
    } catch (error) {
      toast.error(parseLocalLibraryError(error).message)
    }
  }, [])

  const refreshAssets = useCallback(() => setRefreshKey((value) => value + 1), [])
  const syncCloud = useCallback(async () => {
    if (!isAuthenticated || cloudSyncBusy) return
    setCloudSyncBusy(true)
    try {
      await localLibraryApi.syncCloud()
      toast.success(copy.cloudSyncDone)
      refreshAssets()
    } catch (error) {
      toast.error(`${copy.cloudSyncFailed}: ${parseLocalLibraryError(error).message}`)
    } finally {
      setCloudSyncBusy(false)
    }
  }, [cloudSyncBusy, copy.cloudSyncDone, copy.cloudSyncFailed, isAuthenticated, refreshAssets])

  const clearAssetSelection = useCallback(() => {
    setSelectedAssetIds([])
    setBatchDetailsOpen(false)
    selectionAnchorRef.current = null
    selectAsset(null)
  }, [selectAsset])

  const openFolderFromContent = useCallback((nextFolder: FolderItem) => {
    const ancestorPaths: string[] = []
    const visitedIds = new Set<string>()
    let parentId = nextFolder.parentId

    while (parentId && !visitedIds.has(parentId)) {
      visitedIds.add(parentId)
      const parent = foldersById.get(parentId)
      if (!parent) break
      ancestorPaths.push(parent.relativePath)
      parentId = parent.parentId
    }

    expandFolderPaths(ancestorPaths)
    pendingFolderTreeFocusRef.current = nextFolder.relativePath
    clearAssetSelection()
    setFolder(nextFolder.relativePath)
  }, [clearAssetSelection, expandFolderPaths, foldersById, setFolder])

  // 面包屑点文件夹名跳转到那一层：复用「从网格进入文件夹」的逻辑，左侧文件夹树照旧展开、
  // 滚到对应行并高亮。空串表示资源库根目录；目标不在当前文件夹列表里（列表过期）就不动。
  const openFolderFromBreadcrumb = useCallback((relativePath: string) => {
    if (relativePath === folder) return
    if (!relativePath) {
      pendingFolderTreeFocusRef.current = ''
      clearAssetSelection()
      setFolder('')
      return
    }
    const target = folders.find((item) => item.relativePath === relativePath)
    if (target) openFolderFromContent(target)
  }, [clearAssetSelection, folder, folders, openFolderFromContent, setFolder])

  const openSelectedFileFolder = useCallback((relativePath: string) => {
    if (relativePath && !folders.some((item) => item.relativePath === relativePath)) return
    setDirectFolderOnly(true)
    if (!foldersOpen) toggleSection('localFolders')
    pendingFolderTreeFocusRef.current = relativePath
    expandFolderPaths(ancestorFolderPaths(relativePath))
    clearAssetSelection()
    openFolderFromBreadcrumb(relativePath)
  }, [clearAssetSelection, expandFolderPaths, folders, foldersOpen, openFolderFromBreadcrumb, toggleSection])

  // 人物面板的退出入口就是侧栏那颗「人物」；面板开着时把「人物」从侧栏隐藏，面板就没有退路了
  // （右键「所有资源」打开管理弹窗并不触发它的点击），所以这里跟着把面板收掉。
  useEffect(() => {
    if (!peopleOpen || peopleEntryVisible) return
    setPeopleOpen(false)
    // 入口没了，面板跟着收掉时要连右栏聚焦与二级详情一起收回，否则下次从别处进来
    // 会先看到上一次的右栏人物信息。
    setFocusedPersonId(null)
    setPeoplePersonId(null)
  }, [peopleOpen, peopleEntryVisible])

  // 同理：相似图检查面板的开关就是侧栏那一行，入口被隐藏（「管理侧栏」里取消勾选）时
  // 面板会失去唯一的切换点，所以跟着收掉。
  useEffect(() => {
    if (!nearDupOpen || nearDuplicateEntryVisible) return
    setNearDupOpen(false)
  }, [nearDupOpen, nearDuplicateEntryVisible])

  // 人脸入口的显隐取决于 faces@1 插件状态（装没装 / 启用没有 / 当前平台能不能跑）。
  // 宿主没有「插件已变更」事件，所以刷新点有三个：挂载、窗口重新获得焦点（用户刚去设置里
  // 启停过插件），以及下面那个——打开侧栏管理弹窗（他打开它，恰恰是为了管这个入口）。
  useEffect(() => {
    let cancelled = false
    const refresh = () => {
      void facePluginStatus()
        .then((next) => { if (!cancelled) setFacePlugin(next) })
        .catch(() => undefined)
    }
    refresh()
    const onFocus = () => refresh()
    window.addEventListener('focus', onFocus)
    return () => {
      cancelled = true
      window.removeEventListener('focus', onFocus)
    }
  }, [])

  useEffect(() => {
    if (!sidebarDialogOpen) return
    let cancelled = false
    void facePluginStatus()
      .then((next) => { if (!cancelled) setFacePlugin(next) })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [sidebarDialogOpen])

  useEffect(() => {
    const targetPath = pendingFolderTreeFocusRef.current
    // 这里不再要求 targetPath === folder：点面包屑切文件夹时两者本来就相等，而
    // 「定位文件位置」刻意不动 folder（右栏画面必须原样），滚动却仍要照做。
    if (targetPath === null || !foldersOpen) return

    const frame = requestAnimationFrame(() => {
      const targetNode = folderTreeNodeRefs.current.get(targetPath)
      if (!targetNode) return
      targetNode.scrollIntoView({ block: 'nearest' })
      pendingFolderTreeFocusRef.current = null
    })

    return () => cancelAnimationFrame(frame)
  }, [expandedFolderPaths, folder, folders, foldersOpen])

  // 定位高亮只是一次性提示：到点自己收掉，免得在左栏留下一个看着像「选中」的状态。
  useEffect(() => () => {
    if (revealFlashTimerRef.current !== null) window.clearTimeout(revealFlashTimerRef.current)
  }, [])

  const selectableAssetIds = useMemo(() => page.items
    .filter((asset) => !selectionMode || (asset.availability === 'active' && isPhotoAsset(asset) && !existingAssetIdSet.has(asset.id)))
    .map((asset) => asset.id), [existingAssetIdSet, page.items, selectionMode])

  const selectGridAsset = useCallback((asset: LocalAsset, intent?: LibrarySelectionIntent) => {
    if (pagePending || !selectableAssetIds.includes(asset.id)) return
    const next = selectLibraryItem(selectableAssetIds, selectedAssetIds, selectionAnchorRef.current, asset.id, intent)
    setSelectedAssetIds(next.selectedIds)
    selectionAnchorRef.current = next.anchorId
    selectAsset(next.selectedIds.includes(asset.id) ? asset : page.items.find((item) => item.id === next.selectedIds.at(-1)) ?? null)
  }, [pagePending, page.items, selectableAssetIds, selectedAssetIds, selectAsset])

  const selectMarqueeAssets = useCallback((ids: string[]) => {
    if (pagePending) return
    const allowed = new Set(selectableAssetIds)
    const next = ids.filter(id => allowed.has(id))
    setSelectedAssetIds(next)
    selectionAnchorRef.current = next.at(-1) ?? null
    selectAsset(page.items.find(asset => asset.id === next.at(-1)) ?? null)
  }, [pagePending, page.items, selectableAssetIds, selectAsset])

  const reloadTrashedFolders = useCallback(async () => {
    setTrashedFoldersLoading(true)
    try { setTrashedFolders(await localLibraryApi.listTrashedFolders()) }
    catch (error) { toast.error(parseLocalLibraryError(error).message) }
    finally { setTrashedFoldersLoading(false) }
  }, [])

  // 首屏返回后立即渲染，随后在同一个请求批次内沿游标把剩余页续抓完，
  // 让网格最终持有当前查询的全部资产（滚动、范围选择、预览翻页都不再受页边界限制）。
  // requestId 让过期查询（换目录/筛选/会话）在任一页之间及时中止。
  useCachedPageEffect(() => {
    const requestId = ++assetQueryRequestIdRef.current
    // 换目录 / 换侧栏 / 改排序筛选时不再清空网格：上一批资源留在原处降级显示到新数据到达，
    // 否则这段往返时间里网格就是一片空白 —— 切换越频繁越显眼。
    // 只有换资源库（会话变了）例外：那批资源属于另一个库，留着就是错的。
    const sessionChanged = pageSessionRef.current !== snapshot.sessionId
    pageSessionRef.current = snapshot.sessionId
    if (sessionChanged) {
      setPage(EMPTY_PAGE)
      // 清空后的空页不属于任何查询：不让它冒充「当前查询已落地」，按冷等待铺骨架。
      setPageQueryKey('')
      setFolderMovePlan(undefined)
      setOrganizeFolderTarget(null)
      setAssetFileOperation(null)
      setAssetMoveConflict(null)
      setRenamingFolder(null)
      setFolderOperationBusy(false)
      setAssetFileOperationBusy(false)
      // 换库了：缓存里那份属于上一个库，键只看查询条件看不出区别，留着会把旧库的照片铺上来。
      pageCacheRef.current.clear()
    }
    setLoading(true)
    setLoadingRest(false)
    activeAssetRequestsRef.current += 1

    const applyOverrides = (items: LocalAsset[]) => {
      const overrides = previewStatusOverridesRef.current
      if (overrides.size === 0) return items
      return items.map((asset) => {
        const previewStatus = overrides.get(asset.id)
        return previewStatus ? { ...asset, previewStatus } : asset
      })
    }

    const drain = async () => {
      let result = await localLibraryApi.listAssets(query)
      if (requestId !== assetQueryRequestIdRef.current) return
      const items = applyOverrides(result.items)
      // 垫场缓存与这次请求常常是同一批结果：逐项比对后仍保留旧数组，让 memo 过的卡片整批跳过
      // 重渲染（否则每次换栏都要把几十张卡重建一遍，缩略图 <img> 也跟着重新解析一次 URL）。
      setPage((current) => ({ ...result, items: sameAssetBatch(current.items, items) ? current.items : items }))
      // 首屏落地即认领这批资源：此后网格不再是「上一批」，降级显示结束。
      setPageQueryKey(queryKey)
      // 只给「范围级查询」留垫场（见 pageCacheRef 的说明）：进文件夹、进相册的查询一概不占位，
      // 否则逛几个文件夹就把侧栏这几面挤掉了 —— 那正是「有时稳、有时又闪」的由来。
      if (query.folder === '' && query.collectionIds.length === 0) {
        const cache = pageCacheRef.current
        cache.delete(queryKey)
        cache.set(queryKey, { ...result, items })
        if (cache.size > PAGE_CACHE_LIMIT) cache.delete(cache.keys().next().value as string)
      }
      const currentStore = useLocalLibraryStore.getState()
      const currentSelection = currentStore.selectedAsset
      if (currentSelection && !nearDupOpenRef.current && !peopleOpenRef.current) {
        currentStore.selectAsset(items.find((item) => item.id === currentSelection.id) ?? null)
      }
      setLoading(false)
      if (!result.nextCursor) return

      setLoadingRest(true)
      while (result.nextCursor) {
        const cursor: string = result.nextCursor
        result = await localLibraryApi.listAssets({ ...query, cursor })
        if (requestId !== assetQueryRequestIdRef.current) return
        const nextItems = applyOverrides(result.items)
        setPage((current) => ({ ...result, items: [...current.items, ...nextItems] }))
      }
    }

    drain().catch((error) => {
      if (requestId === assetQueryRequestIdRef.current) toast.error(parseLocalLibraryError(error).message)
    }).finally(() => {
      activeAssetRequestsRef.current = Math.max(0, activeAssetRequestsRef.current - 1)
      if (activeAssetRequestsRef.current === 0) previewStatusOverridesRef.current.clear()
      if (requestId === assetQueryRequestIdRef.current) {
        setLoading(false)
        setLoadingRest(false)
      }
    })
  }, [query, refreshKey, snapshot.sessionId, snapshot.assetCount === 0]) // also recover a first-batch event emitted before the workbench subscribed

  useEffect(() => {
    if (selectionQueryKeyRef.current === queryKey) return
    selectionQueryKeyRef.current = queryKey
    clearAssetSelection()
  }, [queryKey, clearAssetSelection])

  useEffect(() => {
    if (pagePending || loading || loadingRest) return
    setSelectedAssetIds((current) => {
      const next = current.filter((id) => selectableAssetIds.includes(id))
      return next.length === current.length ? current : next
    })
    if (selectionAnchorRef.current && !selectableAssetIds.includes(selectionAnchorRef.current)) selectionAnchorRef.current = null
  }, [loading, loadingRest, pagePending, selectableAssetIds])

  const selectedAssets = useMemo(() => {
    const selectedIds = new Set(selectedAssetIds)
    return page.items.filter((item) => selectedIds.has(item.id))
  }, [page.items, selectedAssetIds])
  useEffect(() => {
    if (selectionMode && onSelectionChange) onSelectionChange(selectedAssets.filter((asset) => asset.availability === 'active' && isPhotoAsset(asset)))
  }, [onSelectionChange, selectedAssets, selectionMode])
  const selectedCount = selectedAssetIds.length
  const allLoadedSelected = selectableAssetIds.length > 0 && selectableAssetIds.every((id) => selectedAssetIds.includes(id))
  const selectedUploadAssets = selectedAssets.filter((asset) => asset.availability === 'active' && isPhotoAsset(asset))
  const selectedUploadedCount = selectedAssets.filter((asset) => asset.isUploaded).length

  // 「AI 创作」交接：照片作图片附件（预览图地址补成绝对 URL，AI 助手按 URL 取图做视觉理解），
  // id 清单进提示词供 photos_context 查真实拍摄元数据；超过附件上限截断并提示。
  const handoffAiEssay = useCallback((mode: 'one' | 'chat') => {
    const photos = selectedUploadAssets
    if (photos.length === 0) {
      toast.error(copy.aiEssayNoPhotos)
      return
    }
    const limited = photos.slice(0, MAX_ATTACHED_IMAGES)
    if (photos.length > limited.length) {
      toast.warning(copy.aiEssayPartial.replaceAll('{n}', String(limited.length)))
    }
    const images = limited.map(asset => {
      const candidate = asset.previewUrl || asset.originalUrl || asset.thumbnailUrl
      // handoff 的图片参数要求绝对 http(s) 地址；库的 /__local-library/… 是同源相对路径。
      try {
        return new URL(candidate, window.location.origin).toString()
      } catch {
        return candidate
      }
    }).filter(url => /^https?:\/\//.test(url))
    if (images.length === 0) {
      toast.error(copy.aiEssayNoPhotos)
      return
    }
    const ids = limited.map(asset => asset.id).join(', ')
    void (async () => {
      try {
        const scene = await loadAiScene(mode === 'one' ? AI_PROMPT_ESSAY_ONE_CLICK : AI_PROMPT_ESSAY_INTERVIEW)
        const prompt = interpolateAiPrompt(scene.prompt, { n: images.length, ids }).trim()
        navigate(buildWorkbenchHandoffUrl({ prompt, images, model: scene.model }))
      } catch (error) {
        toast.error(getErrorMessage(error))
      }
    })()
  }, [copy, navigate, selectedUploadAssets])
  const selectedFolderBatchCount = new Set(selectedAssets.filter((asset) => asset.trashEntryKind === 'folder').map((asset) => asset.trashEntryId || asset.id)).size

  const selectAllLoaded = useCallback(() => {
    if (pagePending) return
    setSelectedAssetIds(selectableAssetIds)
    selectionAnchorRef.current = selectableAssetIds[0] ?? null
    selectAsset(page.items.find((item) => item.id === selectableAssetIds.at(-1)) ?? null)
  }, [pagePending, page.items, selectableAssetIds, selectAsset])

  const toggleSelectAllLoaded = useCallback(() => {
    if (allLoadedSelected) clearAssetSelection()
    else selectAllLoaded()
  }, [allLoadedSelected, clearAssetSelection, selectAllLoaded])

  // snapshot.sessionId participates in every cached reload: the workbench stays
  // mounted across a close/reopen (<Activity> keeps menu pages alive) and each
  // open mints a new session id, so the cached rows have to be rebuilt then.
  // Asset URLs no longer embed the session — they carry `?library=<libraryId>`
  // and stay readable across a reopen — but the row data itself belongs to the
  // open session.
  useCachedPageEffect(() => { void reloadFolders() }, [reloadFolders, refreshKey, snapshot.sessionId])
  useCachedPageEffect(() => { void reloadFavoriteCount() }, [reloadFavoriteCount, refreshKey, snapshot.sessionId])
  useCachedPageEffect(() => { void reloadLivePhotoCount() }, [reloadLivePhotoCount, refreshKey, snapshot.sessionId])
  useCachedPageEffect(() => { void reloadVideoCount() }, [reloadVideoCount, refreshKey, snapshot.sessionId])
  // 数量 tag 的刷新时机和兄弟项不同：人物分组只在人脸分析或人物面板里改动，跟着资产编辑
  // （refreshKey）重拉没有意义。这里只跟 peopleReloadKey（面板/右栏改了分组）、人物视图的
  // 开合（分析可能在面板关掉后于后台跑完）与换库会话走。
  useCachedPageEffect(() => { void reloadPeopleCount() }, [reloadPeopleCount, snapshot.sessionId, peopleReloadKey, peopleOpen])
  useCachedPageEffect(() => { void reloadOrganization() }, [reloadOrganization, snapshot.sessionId])

  useEffect(() => {
    if (availability === 'trashed') void reloadTrashedFolders()
  }, [availability, refreshKey, reloadTrashedFolders, snapshot.sessionId])

  const reloadStorageSources = useCallback(async () => {
    if (storageSourcesLoadingRef.current) return

    const requestVersion = storageSourcesRequestVersionRef.current
    storageSourcesLoadingRef.current = true
    setStorageSourcesLoading(true)
    try {
      const items = await GetStorageSources()
      if (requestVersion === storageSourcesRequestVersionRef.current) setStorageSources(items || [])
    } catch {
      if (requestVersion === storageSourcesRequestVersionRef.current) setStorageSources([])
    } finally {
      if (requestVersion === storageSourcesRequestVersionRef.current) {
        storageSourcesLoadingRef.current = false
        setStorageSourcesLoading(false)
      }
    }
  }, [])

  useCachedPageEffect(() => {
    storageSourcesRequestVersionRef.current += 1
    storageSourcesLoadingRef.current = false
    void reloadStorageSources()
  }, [reloadStorageSources, storageSourcesRevision])

  useEffect(() => {
    if (!propertiesFolder) {
      setFolderProperties(undefined)
      return
    }
    let disposed = false
    setFolderProperties(undefined)
    setFolderPropertiesLoading(true)
    localLibraryApi.folderProperties(propertiesFolder.relativePath)
      .then((properties) => { if (!disposed) setFolderProperties(properties) })
      .catch((error) => {
        if (!disposed) {
          toast.error(parseLocalLibraryError(error).message)
          setPropertiesFolder(null)
        }
      })
      .finally(() => { if (!disposed) setFolderPropertiesLoading(false) })
    return () => { disposed = true }
  }, [propertiesFolder])

  useEffect(() => {
    if (!deleteFolderTarget || deleteFolderTarget.isRoot) {
      setFolderDeletionPreview(undefined)
      setFolderDeletionPreviewError(undefined)
      return
    }
    let disposed = false
    setFolderDeletionPreview(undefined)
    setFolderDeletionPreviewError(undefined)
    setFolderDeletionPreviewLoading(true)
    localLibraryApi.previewFolderDeletion(deleteFolderTarget.relativePath)
      .then((preview) => { if (!disposed) setFolderDeletionPreview(preview) })
      .catch((error) => { if (!disposed) setFolderDeletionPreviewError(parseLocalLibraryError(error).message) })
      .finally(() => { if (!disposed) setFolderDeletionPreviewLoading(false) })
    return () => { disposed = true }
  }, [deleteFolderTarget])

  useEffect(() => {
    const unsubscribe = Events.On('local-library:event', (event) => {
      const payload = event.data as LocalLibraryEvent | undefined
      if (!payload || payload.sessionId !== snapshot.sessionId) return
      // Extension progress is observed by the extension task view, not the asset grid.
      if (payload.kind === 'extension_task_changed') return
      // 索引进度（语义向量、人脸）与模型安装进度都是「每完成一张就广播一条」的高频事件：
      // 语义索引在 embeddingIndexProgressInterval = 200ms 的节流下发，一轮几千张就是几千条。
      // 它们只改变底栏那一段状态，**不影响网格里的任何数据**；落到最后那句 refreshAssets()
      // 就是每编完一张整页重载一次 —— 用户看到的是资源库一直在闪。
      //
      // 语义索引的状态顺带在这里推进外部存储：宿主是「先起 goroutine 再返回快照」，发起那一刻
      // 读到的还是 idle，靠轮询（只在 running 时才开）会错过刚进入 running 的那一刻；事件是
      // push 的，正好补上这一环。sessionId 上面已经比对过，不会把别的库的进度写进来。
      if (payload.kind === 'embedding_index_status') {
        if (payload.embeddingIndex) publishEmbeddingIndexStatus(payload.embeddingIndex)
        return
      }
      if (
        payload.kind === 'face_index_status' ||
        payload.kind === 'embedding_models_status' ||
        payload.kind === 'face_models_status'
      ) return
      if (payload.state) {
        onSnapshot({
          ...snapshot,
          state: payload.state.state,
          assetCount: payload.state.assetCount,
          missingCount: payload.state.missingCount,
          trashCount: payload.state.trashCount,
          scan: payload.state.scan,
        })
      }
      if (payload.kind === 'asset_preview_updated' && payload.assetId && payload.previewStatus) {
        const assetId = payload.assetId
        const previewStatus = payload.previewStatus
        if (activeAssetRequestsRef.current > 0) {
          previewStatusOverridesRef.current.set(assetId, previewStatus)
        }
        const patchPreviewStatus = (asset: LocalAsset) => asset.id === assetId
          ? { ...asset, previewStatus }
          : asset
        setPage((current) => ({ ...current, items: current.items.map(patchPreviewStatus) }))

        const current = useLocalLibraryStore.getState()
        if (current.selectedAsset?.id === assetId) {
          current.selectAsset(patchPreviewStatus(current.selectedAsset))
        }
        if (current.previewAsset?.id === assetId) {
          current.setPreviewAsset(patchPreviewStatus(current.previewAsset))
        }
        return
      }
      if (payload.kind === 'scan_progress') return
      // A committed scan batch must not restart an in-flight page load. The
      // completion event always refreshes again to pick up the final index.
      if (payload.kind === 'scan_batch_indexed' && activeAssetRequestsRef.current > 0) return
      if (payload.kind === 'assets_imported' && importBusyRef.current) return
      // The AI repaint registration writes a new「AI改图」tag on the produced
      // asset, so the left rail's tag list has to follow the same event that
      // brings the new asset in — refreshing only the grid would leave the tag
      // showing a stale count until the next navigation.
      if (payload.kind === 'organization_updated') void reloadOrganization()
      refreshAssets()
    })
    return unsubscribe
  }, [onSnapshot, refreshAssets, reloadOrganization, snapshot.sessionId])

  const closeGuide = useCallback(() => {
    localStorage.setItem(LOCAL_LIBRARY_GUIDE_SEEN_KEY, '1')
    setGuideOpen(false)
  }, [])

  useEffect(() => {
    if (localStorage.getItem(LOCAL_LIBRARY_GUIDE_SEEN_KEY)) return
    // Let the workbench settle and fetch initial data before spotlighting elements.
    const timer = window.setTimeout(() => setGuideOpen(true), 400)
    return () => window.clearTimeout(timer)
  }, [])

  const runImport = useCallback(async (paths: string[], destinationFolder: string) => {
    const results = await localLibraryApi.importFiles(paths, destinationFolder)
    runResultsMessage(results, copy.imported, copy.importPartial)
    refreshAssets()
    await refreshSnapshot()
  }, [copy.importPartial, copy.imported, refreshAssets, refreshSnapshot])

  const importPaths = useCallback(async (paths: string[], destinationFolder = folder) => {
    if (!paths.length || importBusyRef.current) return
    importBusyRef.current = true
    setImportBusy(true)
    try {
      const preferences = await localLibraryApi.preferences()
      // 「每次询问」开启时每次都弹窗让用户选择；关闭时直接用已保存的默认方式。
      if (shouldAskImportMode(preferences)) {
        setPendingImportMode(effectiveImportMode(preferences))
        setPendingImportPaths(paths)
        setPendingImportDestination(destinationFolder)
        return
      }
      await runImport(paths, destinationFolder)
    } catch (error) {
      toast.error(parseLocalLibraryError(error).message)
    } finally {
      importBusyRef.current = false
      setImportBusy(false)
    }
  }, [folder, runImport])

  /**
   * 弹窗确认。remember 来自「不再询问」复选框：
   * 勾选则把 askEveryTime 置为 false，设置页的开关随之自动关闭。
   */
  const confirmImportMode = useCallback(async (mode: LocalLibraryImportMode, remember: boolean) => {
    if (!pendingImportPaths?.length || importBusyRef.current) return
    const paths = pendingImportPaths
    const destinationFolder = pendingImportDestination ?? folder
    importBusyRef.current = true
    setImportBusy(true)
    try {
      await localLibraryApi.setImportChoice(mode, !remember)
      await runImport(paths, destinationFolder)
      setPendingImportPaths(null)
      setPendingImportDestination(null)
    } catch (error) {
      toast.error(parseLocalLibraryError(error).message)
    } finally {
      importBusyRef.current = false
      setImportBusy(false)
    }
  }, [folder, pendingImportDestination, pendingImportPaths, runImport])

  const closeImportModeDialog = useCallback(() => {
    setPendingImportPaths(null)
    setPendingImportDestination(null)
  }, [])

  const importPathsRef = useRef(importPaths)
  useEffect(() => {
    importPathsRef.current = importPaths
  }, [importPaths])

  useEffect(() => {
    // 事件名见 lib/desktop/file-drop-event.ts：Wails 的 common:WindowFilesDropped 不会到 JS，
    // 由 Go 侧桥接成 app:files-dropped（载荷形状不变）。
    const unsubscribeFileDrop = Events.On(FILE_DROP_EVENT, (event) => {
      const payload = event.data as FileDropEventPayload | undefined
      const x = typeof payload?.x === 'number' ? payload.x : 0
      const y = typeof payload?.y === 'number' ? payload.y : 0
      const paths = fileDropPaths(payload)
      setDropTargetFolder(null)
      const element = document.elementFromPoint(x, y)
      const target = element?.closest<HTMLElement>('[data-local-library-import-folder]')
      if (!target) {
        toast.error(element?.closest('[data-local-library-logical-target]') ? copy.externalDropLogicalRejected : copy.externalDropUnavailable)
        return
      }
      void importPathsRef.current(paths, target.dataset.localLibraryImportFolder || '')
    })
    const hasFiles = (event: globalThis.DragEvent) => Array.from(event.dataTransfer?.types || []).includes('Files')
    const updateDropTarget = (event: globalThis.DragEvent) => {
      const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-local-library-import-folder]')
      event.dataTransfer!.dropEffect = target ? 'copy' : 'none'
      setDropTargetFolder(target ? target.dataset.localLibraryImportFolder || '' : null)
    }
    const enter = (event: globalThis.DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      event.stopPropagation()
      updateDropTarget(event)
    }
    const over = (event: globalThis.DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      event.stopPropagation()
      updateDropTarget(event)
    }
    const leave = (event: globalThis.DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      event.stopPropagation()
      if (event.relatedTarget === null) setDropTargetFolder(null)
    }
    const drop = (event: globalThis.DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      event.stopPropagation()
      setDropTargetFolder(null)
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      unsubscribeFileDrop()
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [copy.externalDropLogicalRejected, copy.externalDropUnavailable])

  /**
   * Ctrl+V / ⌘V：把系统剪贴板里复制的文件导入当前文件夹。
   *
   * 与「导入」按钮、外部投放共用同一条 `importPaths` 链路（含「每次询问」弹窗、结果
   * 提示、忙碌去重），这里只负责认出剪贴板里的东西：
   * - 带磁盘路径的文件（资源管理器 / Finder 里复制的）→ 直接按路径导入。路径只能由
   *   主进程的 `webUtils.getPathForFile` 拿到（见 lib/desktop/clipboard-files.ts）。
   * - 只有图片数据（截图、网页里复制的图）→ 复用上传服务的 `PrepareClipboardUpload`
   *   落成临时文件再导入：它已经做了图片格式白名单、大小上限与 base64 解码。
   * - 纯文本、输入框内的粘贴 → 不接管，交回浏览器默认行为。
   */
  useEffect(() => {
    const readDataURL = (file: File) => new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result ?? ''))
      reader.onerror = () => reject(reader.error ?? new Error('读取剪贴板图片失败'))
      reader.readAsDataURL(file)
    })
    const handlePaste = (event: ClipboardEvent) => {
      if (!active || event.defaultPrevented || importBusyRef.current) return
      if (snapshot.state === 'suspended' || snapshot.state === 'repair_required') return
      const target = event.target instanceof Element ? event.target : null
      // 输入框、可编辑区、弹层里的 Ctrl+V 属于「粘贴文字」或表单操作，不抢。
      if (target?.closest('input, textarea, [contenteditable="true"]')) return
      if (document.querySelector('[data-slot="dialog-content"], [data-slot="alert-dialog-content"]')) return
      const files = pastedFiles(event)
      if (!files.length) return
      event.preventDefault()
      const paths = pastedFilePaths(event)
      if (paths.length) {
        void importPathsRef.current(paths)
        return
      }
      const images = files.filter((file) => file.type.startsWith('image/'))
      if (!images.length) {
        toast.error(copy.pasteNoFiles)
        return
      }
      void (async () => {
        try {
          const names = images.map((file, index) => file.name || `clipboard-${index + 1}.png`)
          const prepared = await PrepareClipboardUpload(names, await Promise.all(images.map(readDataURL)))
          const preparedPaths = prepared.filter((file) => !file.error && file.filePath).map((file) => file.filePath)
          if (!preparedPaths.length) throw new Error(prepared[0]?.error || copy.pasteNoFiles)
          await importPathsRef.current(preparedPaths)
        } catch (error) {
          toast.error(parseLocalLibraryError(error).message)
        }
      })()
    }
    window.addEventListener('paste', handlePaste)
    return () => window.removeEventListener('paste', handlePaste)
  }, [active, copy.pasteNoFiles, snapshot.state])

  const chooseFiles = async () => {
    try { await importPaths(await localLibraryApi.selectImportFiles()) }
    catch (error) { toast.error(parseLocalLibraryError(error).message) }
  }

  const runScanAction = async (action: 'pause' | 'resume' | 'cancel' | 'start') => {
    setScanBusy(true)
    try {
      if (action === 'pause') await localLibraryApi.pauseScan()
      else if (action === 'resume') await localLibraryApi.resumeScan()
      else if (action === 'cancel') await localLibraryApi.cancelScan()
      else await localLibraryApi.startScan()
      await refreshSnapshot()
    } catch (error) {
      toast.error(parseLocalLibraryError(error).message)
    } finally { setScanBusy(false) }
  }

  const saveAsset = useCallback((assetId: string, patch: Pick<LocalAsset, 'displayTitle' | 'notes' | 'rating' | 'colorLabel' | 'isFavorite'>) => {
    pendingSaveCountRef.current += 1
    setSaving(true)

    const operation = saveQueueRef.current.then(async () => {
      await localLibraryApi.updateAsset(assetId, patch.displayTitle || '', patch.notes || '', patch.rating, patch.colorLabel || '', patch.isFavorite)
      const currentSelection = useLocalLibraryStore.getState().selectedAsset
      if (currentSelection?.id === assetId && currentSelection.isFavorite !== patch.isFavorite) {
        setFavoriteCount((count) => Math.max(0, count + (patch.isFavorite ? 1 : -1)))
      }
      setPage((current) => ({
        ...current,
        items: current.items.map((item) => item.id === assetId ? { ...item, ...patch } : item),
      }))
      if (currentSelection?.id === assetId) {
        selectAsset({ ...currentSelection, ...patch })
      }
    })

    saveQueueRef.current = operation.catch(() => undefined)
    return operation.catch((error) => {
      toast.error(parseLocalLibraryError(error).message)
    }).finally(() => {
      pendingSaveCountRef.current -= 1
      if (pendingSaveCountRef.current === 0) setSaving(false)
    })
  }, [selectAsset])

  // 本地组织变动（移动 / 重命名）的成功提示统一带一个「撤销」：这些操作改的是磁盘上的
  // 真实路径，点错一下就得自己去原目录找回来。撤销复用同一套计划接口搬回去 / 改回来，
  // 中途失败只提示，不改动已经恢复的部分。
  const toastUndoable = (sessionId: string, message: string, undo: () => Promise<void>) => {
    if (undoSessionRef.current !== sessionId) return
    const id = toast.success(message, {
      duration: 8000,
      onDismiss: () => undoToastIds.current.delete(id),
      onAutoClose: () => undoToastIds.current.delete(id),
      action: {
        label: copy.undoAction,
        onClick: () => {
          undoToastIds.current.delete(id)
          if (undoSessionRef.current !== sessionId) return
          undo().catch((error) => {
            if (undoSessionRef.current === sessionId) toast.error(parseLocalLibraryError(error).message)
          })
        },
      },
    })
    undoToastIds.current.add(id)
  }

  // 撤销移动：按「原目录」分组搬回去。多选跨目录时一次移动会落到多个来源，
  // 每组单独出计划，冲突（原目录已有同名文件）的组跳过并计入失败。
  const undoAssetMove = async (sessionId: string, moves: Array<{ assetId: string; parent: string }>) => {
    const groups = new Map<string, string[]>()
    for (const move of moves) {
      const ids = groups.get(move.parent) ?? []
      ids.push(move.assetId)
      groups.set(move.parent, ids)
    }
    let failed = 0
    for (const [parent, assetIds] of groups) {
      if (undoSessionRef.current !== sessionId) return
      try {
        const plan = await localLibraryApi.planAssetMove(sessionId, assetIds, parent, 'skip')
        if (plan.conflictCount > 0) {
          failed += plan.conflictCount
          continue
        }
        const execution = await localLibraryApi.executeAssetMovePlan(sessionId, plan.id)
        failed += execution.results.filter((result) => result.status !== 'moved' && result.status !== 'unchanged').length
      } catch {
        failed += assetIds.length
      }
    }
    if (undoSessionRef.current !== sessionId) return
    await Promise.all([reloadFolders(), refreshSnapshot()])
    if (undoSessionRef.current !== sessionId) return
    refreshAssets()
    if (failed > 0) toast.error(copy.undoFailed)
    else toast.success(copy.undoDone)
  }

  const undoAssetRename = async (sessionId: string, assetId: string, previousName: string) => {
    const result = await localLibraryApi.renameAsset(sessionId, assetId, previousName)
    if (undoSessionRef.current !== sessionId) return
    if (result.status === 'failed') {
      toast.error(result.error || copy.undoFailed)
      return
    }
    await Promise.all([reloadFolders(), refreshSnapshot()])
    if (undoSessionRef.current !== sessionId) return
    refreshAssets()
    toast.success(copy.undoDone)
  }

  const createFolder = async (name: string) => {
    if (!createFolderParent) return
    setFolderOperationBusy(true)
    try {
      await localLibraryApi.createFolder(createFolderParent.relativePath, name)
      toast.success(copy.folderCreated)
      setCreateFolderParent(null)
      await reloadFolders()
    } catch (error) {
      toast.error(parseLocalLibraryError(error).message)
    } finally {
      setFolderOperationBusy(false)
    }
  }

  // 右键菜单的「排除」：只在索引里给文件夹这一行打标记，磁盘和缩略图都不动。标记一落，
  // 这个文件夹连同整棵子树就不再出现在任何查询结果里，所以要把素材列表一起刷掉。
  const toggleFolderExcluded = async (target: FolderTarget) => {
    const next = !target.excluded
    setFolderOperationBusy(true)
    try {
      await localLibraryApi.setFolderExcluded(target.relativePath, next)
      toast.success(next ? copy.folderExcluded : copy.folderUnexcluded)
      await reloadFolders()
      refreshAssets()
    } catch (error) {
      toast.error(parseLocalLibraryError(error).message)
    } finally {
      setFolderOperationBusy(false)
    }
  }

  const performFolderMove = async (target: FolderTarget, destinationParent: string, topLevelName: string) => {
    const sessionId = snapshot.sessionId
    setFolderOperationBusy(true)
    try {
      const plan = await localLibraryApi.planFolderMove(sessionId, target.relativePath, destinationParent, topLevelName, 'skip')
      if (undoSessionRef.current !== plan.sessionId) return false
      setFolderMovePlan(plan)
      return true
    } catch (error) {
      if (undoSessionRef.current !== sessionId) return false
      toast.error(parseLocalLibraryError(error).message)
      await Promise.all([reloadFolders(), refreshSnapshot()])
      if (undoSessionRef.current === sessionId) refreshAssets()
      return false
    } finally {
      if (undoSessionRef.current === sessionId) setFolderOperationBusy(false)
    }
  }

  // 执行一份文件夹移动 / 改名计划：完成后同步当前选中的文件夹（改名 / 移动后它的路径变了），
  // 再刷新文件夹树、快照与素材列表。返回是否真的完成了。
  const applyFolderMovePlan = async (plan: FolderFileOperationPlan, target: FolderTarget, mode: 'rename' | 'move') => {
    const sessionId = plan.sessionId
    const result = await localLibraryApi.executeFolderMovePlan(sessionId, plan.id)
    if (undoSessionRef.current !== sessionId) return false
    if (result.status !== 'completed') {
      toast.error(copy.folderMoveConflict)
      return false
    }
    if (folder === target.relativePath || folder.startsWith(`${target.relativePath}/`)) {
      const suffix = folder.slice(target.relativePath.length)
      setFolder(`${result.folder.relativePath}${suffix}`)
    }
    const movedPath = result.folder.relativePath
    const restore = async () => {
      const undoPlan = await localLibraryApi.planFolderMove(sessionId, movedPath, parentFolderPath(target.relativePath), target.name, 'skip')
      if (undoSessionRef.current !== sessionId) return
      if (undoPlan.conflictCount > 0) {
        toast.error(copy.folderMoveConflict)
        return
      }
      const undoExecution = await localLibraryApi.executeFolderMovePlan(sessionId, undoPlan.id)
      if (undoSessionRef.current !== sessionId) return
      if (undoExecution.status !== 'completed') {
        toast.error(copy.folderMoveConflict)
        return
      }
      // 当前正停在被移动的文件夹（或它的子目录）里时，视图跟着退回去。
      const restoredPath = undoExecution.folder.relativePath
      const currentFolder = useLocalLibraryStore.getState().folder
      if (currentFolder === movedPath) setFolder(restoredPath)
      else if (currentFolder.startsWith(`${movedPath}/`)) setFolder(`${restoredPath}${currentFolder.slice(movedPath.length)}`)
      await Promise.all([reloadFolders(), refreshSnapshot()])
      if (undoSessionRef.current !== sessionId) return
      refreshAssets()
      toast.success(copy.undoDone)
    }
    toastUndoable(sessionId, mode === 'rename' ? copy.folderRenamed : copy.folderMoved, restore)
    await Promise.all([reloadFolders(), refreshSnapshot()])
    if (undoSessionRef.current !== sessionId) return false
    refreshAssets()
    return true
  }

  const executeFolderMovePlan = async () => {
    if (!organizeFolderTarget || !folderMovePlan) return
    const sessionId = folderMovePlan.sessionId
    setFolderOperationBusy(true)
    try {
      if (await applyFolderMovePlan(folderMovePlan, organizeFolderTarget.target, organizeFolderTarget.mode)) {
        setFolderMovePlan(undefined)
        setOrganizeFolderTarget(null)
      }
    } catch (error) {
      if (undoSessionRef.current === sessionId) toast.error(parseLocalLibraryError(error).message)
    } finally {
      if (undoSessionRef.current === sessionId) setFolderOperationBusy(false)
    }
  }

  // 文件夹就地改名（右键菜单的「重命名」）：同父目录换名字＝改名，仍然走移动计划接口，
  // 只是省掉「生成计划 → 确认执行」两步 —— 输入框里回车即完成；只有新名字真的与同级文件夹
  // 冲突时才放弃（skip 策略下不会覆盖），并提示改名没发生。
  const renameFolderInline = async (target: FolderTarget, nextName: string) => {
    setRenamingFolder(null)
    if (nextName === target.name) return
    const sessionId = snapshot.sessionId
    const currentParent = target.relativePath.includes('/') ? target.relativePath.slice(0, target.relativePath.lastIndexOf('/')) : ''
    setFolderOperationBusy(true)
    try {
      const plan = await localLibraryApi.planFolderMove(sessionId, target.relativePath, currentParent, nextName, 'skip')
      if (undoSessionRef.current !== plan.sessionId) return
      if (plan.conflictCount > 0) {
        setFolderMovePlan(undefined)
        toast.error(copy.folderMoveConflict)
        return
      }
      await applyFolderMovePlan(plan, target, 'rename')
    } catch (error) {
      if (undoSessionRef.current === sessionId) toast.error(parseLocalLibraryError(error).message)
    } finally {
      if (undoSessionRef.current === sessionId) setFolderOperationBusy(false)
    }
  }

  const organizeFolder = async (destinationParent: string, topLevelName: string) => {
    if (!organizeFolderTarget) return
    const sessionId = snapshot.sessionId
    const { target, mode } = organizeFolderTarget
    const currentParent = target.relativePath.includes('/') ? target.relativePath.slice(0, target.relativePath.lastIndexOf('/')) : ''
    const moved = await performFolderMove(
      target,
      mode === 'rename' ? currentParent : destinationParent,
      topLevelName,
    )
    if (undoSessionRef.current === sessionId && !moved) setFolderMovePlan(undefined)
  }

  const finishActiveFolderRemoval = async (permanent: boolean) => {
    if (!deleteFolderTarget || deleteFolderTarget.isRoot || !folderDeletionPreview) return
    setFolderOperationBusy(true)
    try {
      if (permanent) await localLibraryApi.permanentlyDeleteActiveFolder(deleteFolderTarget.relativePath)
      else await localLibraryApi.deleteFolder(deleteFolderTarget.relativePath)
      if (folder === deleteFolderTarget.relativePath || folder.startsWith(`${deleteFolderTarget.relativePath}/`)) {
        setFolder('')
      }
      toast.success(permanent ? copy.permanentlyDeletedFolder : copy.folderDeleted)
      setDeleteFolderTarget(null)
      await Promise.all([reloadFolders(), refreshSnapshot()])
      refreshAssets()
    } catch (error) {
      toast.error(parseLocalLibraryError(error).message)
      // Direct permanent deletion first moves the directory into library trash.
      // If the second step fails, refresh all views so the UI reflects that recoverable state.
      await Promise.all([reloadFolders(), reloadTrashedFolders(), refreshSnapshot()])
      refreshAssets()
    } finally {
      setFolderOperationBusy(false)
    }
  }

  const restoreFolderBatch = async (destinationParent: string, topLevelName: string) => {
    if (!restoreFolderTarget) return
    setTrashFolderBusyId(restoreFolderTarget.id)
    try {
      await localLibraryApi.restoreFolder(restoreFolderTarget.id, destinationParent, topLevelName)
      toast.success(copy.restoredFolder)
      setRestoreFolderTarget(null)
      selectAsset(null)
      await Promise.all([reloadTrashedFolders(), reloadFolders(), refreshSnapshot()])
      refreshAssets()
    } catch (error) {
      toast.error(parseLocalLibraryError(error).message)
    } finally {
      setTrashFolderBusyId(undefined)
    }
  }

  const permanentlyDeleteFolderBatch = async () => {
    if (!permanentFolderTarget) return
    setTrashFolderBusyId(permanentFolderTarget.id)
    try {
      await localLibraryApi.permanentlyDeleteFolder(permanentFolderTarget.id)
      toast.success(copy.permanentlyDeletedFolder)
      setPermanentFolderTarget(null)
      selectAsset(null)
      await Promise.all([reloadTrashedFolders(), refreshSnapshot()])
      refreshAssets()
    } catch (error) {
      toast.error(parseLocalLibraryError(error).message)
    } finally {
      setTrashFolderBusyId(undefined)
    }
  }

  const copyAssetToClipboard = useCallback(async (asset: LocalAsset) => {
    try {
      await localLibraryApi.copyAssetsToClipboard([asset.id])
      toast.success(copy.copiedToClipboard)
    } catch (error) {
      toast.error(parseLocalLibraryError(error).message)
    }
  }, [copy.copiedToClipboard])

  const uploadAsset = useCallback((asset: LocalAsset) => {
    if (!isAuthenticated || asset.availability !== 'active' || !isPhotoAsset(asset)) return
    useUploadIntentStore.getState().enqueue({ source: 'local-assets', assetIds: [asset.id] })
    toast.success(copy.uploadPrepared)
    navigate('/library?source=cloud&action=upload')
  }, [copy.uploadPrepared, isAuthenticated, navigate])

  const queueSelectedAssetUpload = useCallback(async (settings: UploadSettings) => {
    if (!isAuthenticated || uploadPreparingRef.current || selectedUploadAssets.length === 0) return
    if (!settings.storageSourceId) {
      toast.error(copy.noStorageSources)
      return
    }

    uploadPreparingRef.current = true
    setUploadPreparing(true)
    try {
      const prepared = await PrepareLocalAssetUpload(selectedUploadAssets.map((asset) => asset.id))
      const ready = (prepared || []).filter((file) => file && !file.error)
      const failedCount = Math.max(0, selectedUploadAssets.length - ready.length)
      if (ready.length === 0) {
        toast.error(copy.batchUploadFailed)
        return
      }
      addTasks(ready.map((file) => ({
        filePath: file.filePath,
        assetId: file.assetId,
        fileName: file.fileName,
        fileSize: file.fileSize,
        hash: file.hash,
        exif: file.exif ?? undefined,
        checkDuplicate: true,
      })), {
        title: settings.title || '',
        tags: settings.tags || [],
        albumIds: settings.albumIds,
        storyId: settings.storyId,
        storageSourceId: settings.storageSourceId,
        storagePath: settings.storagePath || '',
        storagePathFull: settings.storagePathFull,
        compressEnabled: settings.compressionMode !== 'none',
        compressionFormat: settings.compressionFormat || 'avif',
        maxSizeMB: settings.maxSizeMB || 0,
        showFlag: settings.showFlag ?? true,
        stripGPS: Boolean(settings.stripGps),
      })
      if (failedCount > 0) toast.warning(copy.batchUploadPartial.replace('{success}', ready.length.toLocaleString()).replace('{failed}', failedCount.toLocaleString()))
      else toast.success(`${copy.uploadQueued} (${ready.length})`)
      clearAssetSelection()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : copy.batchUploadFailed)
    } finally {
      uploadPreparingRef.current = false
      setUploadPreparing(false)
    }
  }, [addTasks, clearAssetSelection, copy.batchUploadFailed, copy.batchUploadPartial, copy.noStorageSources, copy.uploadQueued, isAuthenticated, selectedUploadAssets])

  const uploadSelectedToStorage = useCallback((storageSourceId: string) => {
    void queueSelectedAssetUpload({ ...quickUploadSettings, storageSourceId })
  }, [queueSelectedAssetUpload, quickUploadSettings])

  const openSelectedUploadSettings = useCallback(() => {
    if (!uploadPreparing && selectedUploadAssets.length > 0) setBatchUploadSettingsOpen(true)
  }, [selectedUploadAssets.length, uploadPreparing])

  const confirmSelectedUploadSettings = useCallback((settings: UploadSettings) => {
    const normalizedSettings = normalizeLocalLibraryUploadSettings(settings)
    setQuickUploadSettings(normalizedSettings)
    saveLocalLibraryUploadSettings(typeof window === 'undefined' ? undefined : window.localStorage, normalizedSettings)
    void queueSelectedAssetUpload(normalizedSettings)
  }, [queueSelectedAssetUpload])

  const queueLocalAssetUpload = useCallback(async (asset: LocalAsset, settings: UploadSettings) => {
    if (!isAuthenticated || uploadPreparingRef.current || asset.availability !== 'active' || !isPhotoAsset(asset)) return
    if (!settings.storageSourceId) {
      toast.error(copy.noStorageSources)
      return
    }

    uploadPreparingRef.current = true
    setUploadPreparing(true)
    try {
      const prepared = await PrepareLocalAssetUpload([asset.id])
      const file = prepared?.[0]
      if (!file || file.error) {
        toast.error(file?.error || copy.uploadPrepareFailed)
        return
      }
      addTasks([{
        filePath: file.filePath,
        assetId: file.assetId,
        fileName: file.fileName,
        fileSize: file.fileSize,
        hash: file.hash,
        exif: file.exif ?? undefined,
        checkDuplicate: true,
      }], {
        title: settings.title || '',
        tags: settings.tags || [],
        albumIds: settings.albumIds,
        storyId: settings.storyId,
        storageSourceId: settings.storageSourceId,
        storagePath: settings.storagePath || '',
        storagePathFull: settings.storagePathFull,
        compressEnabled: settings.compressionMode !== 'none',
        compressionFormat: settings.compressionFormat || 'avif',
        maxSizeMB: settings.maxSizeMB || 0,
        showFlag: settings.showFlag ?? true,
        stripGPS: Boolean(settings.stripGps),
      })
      toast.success(copy.uploadQueued)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : copy.uploadPrepareFailed)
    } finally {
      uploadPreparingRef.current = false
      setUploadPreparing(false)
    }
  }, [addTasks, copy.noStorageSources, copy.uploadPrepareFailed, copy.uploadQueued, isAuthenticated])

  const openUploadSettings = useCallback((asset: LocalAsset) => {
    if (!uploadPreparing && asset.availability === 'active' && isPhotoAsset(asset)) setUploadSettingsAsset(asset)
  }, [uploadPreparing])

  const confirmUploadSettings = useCallback((settings: UploadSettings) => {
    const asset = uploadSettingsAsset
    if (!asset) return
    const normalizedSettings = normalizeLocalLibraryUploadSettings(settings)
    setQuickUploadSettings(normalizedSettings)
    saveLocalLibraryUploadSettings(typeof window === 'undefined' ? undefined : window.localStorage, normalizedSettings)
    void queueLocalAssetUpload(asset, normalizedSettings)
  }, [queueLocalAssetUpload, uploadSettingsAsset])

  const uploadAssetToStorage = useCallback((asset: LocalAsset, storageSourceId: string) => {
    void queueLocalAssetUpload(asset, { ...quickUploadSettings, storageSourceId })
  }, [queueLocalAssetUpload, quickUploadSettings])

  const openSystem = async (asset: LocalAsset) => {
    try { await localLibraryApi.openInDefaultApp(asset.id) }
    catch (error) { toast.error(parseLocalLibraryError(error).message) }
  }

  const openRenameAsset = useCallback((asset: LocalAsset) => {
    if (asset.availability === 'active') setAssetFileOperation({ mode: 'rename', asset })
  }, [])

  const openMoveAsset = useCallback((asset: LocalAsset) => {
    if (asset.availability === 'active') {
      setAssetFileOperation({ mode: 'move', assetIds: [asset.id] })
    }
  }, [])

  const openMoveSelectedAssets = useCallback(() => {
    const activeIds = selectedAssetIds.filter((id) => page.items.find((item) => item.id === id)?.availability === 'active')
    if (activeIds.length > 0) {
      setAssetFileOperation({ mode: 'move', assetIds: activeIds })
    }
  }, [page.items, selectedAssetIds])

  const renameAsset = async (fileName: string) => {
    if (!assetFileOperation || assetFileOperation.mode !== 'rename') return
    const asset = assetFileOperation.asset
    const sessionId = snapshot.sessionId
    setAssetFileOperationBusy(true)
    try {
      const result = await localLibraryApi.renameAsset(sessionId, asset.id, fileName)
      if (undoSessionRef.current !== sessionId) return
      if (result.status === 'failed') throw new Error(result.error || copy.undoFailed)
      toastUndoable(sessionId, copy.assetRenamed, () => undoAssetRename(sessionId, asset.id, asset.fileName))
      setAssetFileOperation(null)
      await Promise.all([reloadFolders(), refreshSnapshot()])
      if (undoSessionRef.current === sessionId) refreshAssets()
    } catch (error) {
      if (undoSessionRef.current === sessionId) toast.error(parseLocalLibraryError(error).message)
    } finally {
      if (undoSessionRef.current === sessionId) setAssetFileOperationBusy(false)
    }
  }

  // Plan a move and either execute it right away (no conflicts) or surface a
  // conflict dialog so the user decides before anything moves.
  const moveAssetsTo = async (assetIds: string[], destinationFolder: string) => {
    const sessionId = snapshot.sessionId
    const paths = new Map(page.items.map(asset => [asset.id, asset.relativePath]))
    assetIds = assetIds.filter(id => !paths.has(id) || parentFolderPath(paths.get(id)!) !== destinationFolder)
    if (assetIds.length === 0 || assetFileOperationBusy || folderOperationBusy || isSuspended || isRepairRequired || selectionMode) return
    setAssetFileOperationBusy(true)
    try {
      const plan = await localLibraryApi.planAssetMove(sessionId, assetIds, destinationFolder, 'skip')
      if (undoSessionRef.current !== plan.sessionId) return
      if (plan.conflictCount > 0) {
        setAssetMoveConflict({ assetIds, destinationFolder, plan })
      } else {
        await finishAssetMove(plan)
      }
    } catch (error) {
      if (undoSessionRef.current === sessionId) toast.error(parseLocalLibraryError(error).message)
    } finally {
      if (undoSessionRef.current === sessionId) setAssetFileOperationBusy(false)
    }
  }

  const finishAssetMove = async (plan: AssetFileOperationPlan) => {
    const sessionId = plan.sessionId
    const execution = await localLibraryApi.executeAssetMovePlan(sessionId, plan.id)
    if (undoSessionRef.current !== sessionId) return
    const failures = execution.results.filter((result) => result.status === 'failed')
    if (failures.length > 0) {
      runResultsMessage(execution.results, copy.assetsMoved.replace('{count}', String(execution.results.length)), copy.assetsMovePartial)
    } else {
      // 撤销要按「原目录」搬回去：来源路径只存在于计划项里，执行后就被改写掉了。
      const moved = execution.results
        .filter((result) => result.status === 'moved')
        .map((result) => ({
          assetId: result.assetId,
          parent: parentFolderPath(plan.items.find((item) => item.assetId === result.assetId)?.source ?? ''),
        }))
      if (moved.length > 0) toastUndoable(sessionId, copy.assetsMoved.replace('{count}', String(moved.length)), () => undoAssetMove(sessionId, moved))
      else toast.success(copy.assetsMoved.replace('{count}', String(execution.results.length)))
    }
    setAssetMoveConflict(null)
    setAssetFileOperation(null)
    const failedIds = execution.results.filter((result) => result.status === 'failed').map((result) => result.assetId)
    if (failedIds.length === 0) clearAssetSelection()
    else {
      setSelectedAssetIds(failedIds)
      selectAsset(page.items.find((item) => item.id === failedIds[0]) ?? null)
    }
    await Promise.all([reloadFolders(), refreshSnapshot()])
    if (undoSessionRef.current === sessionId) refreshAssets()
  }

  // Called from the conflict dialog. 'skip' reuses the plan already computed
  // with the skip policy; 'rename' re-plans so conflicts get fresh names.
  const resolveAssetMoveConflict = async (conflictPolicy: 'skip' | 'rename') => {
    if (!assetMoveConflict) return
    const { assetIds, destinationFolder, plan } = assetMoveConflict
    const sessionId = plan.sessionId
    setAssetFileOperationBusy(true)
    try {
      const targetPlan = conflictPolicy === 'rename'
        ? await localLibraryApi.planAssetMove(plan.sessionId, assetIds, destinationFolder, 'rename')
        : plan
      await finishAssetMove(targetPlan)
    } catch (error) {
      if (undoSessionRef.current === sessionId) toast.error(parseLocalLibraryError(error).message)
    } finally {
      if (undoSessionRef.current === sessionId) setAssetFileOperationBusy(false)
    }
  }

  const moveAssets = async (destinationFolder: string) => {
    if (!assetFileOperation || assetFileOperation.mode !== 'move') return
    await moveAssetsTo(assetFileOperation.assetIds, destinationFolder)
  }

  const applyOrganizationDrop = async (assetIds: string[], target: { kind: 'tag' | 'collection' | 'favorite'; id?: string }) => {
    if (assetIds.length === 0) return
    setOrganizationBusy(true)
    try {
      if (target.kind === 'tag' && target.id) {
        await localLibraryApi.batchUpdateAssetOrganization({ assetIds, addTagIds: [target.id] })
      } else if (target.kind === 'collection' && target.id) {
        await localLibraryApi.batchUpdateAssetOrganization({ assetIds, addCollectionIds: [target.id] })
      } else if (target.kind === 'favorite') {
        await localLibraryApi.batchUpdateAssetOrganization({ assetIds, isFavorite: true })
      }
      toast.success(copy.organizationUpdated)
      refreshAssets()
      await reloadOrganization()
    } catch (error) {
      toast.error(parseLocalLibraryError(error).message)
    } finally {
      setOrganizationBusy(false)
    }
  }

  const confirmCollectionDrop = async () => {
    const pending = pendingCollectionDrop
    if (!pending || organizationBusy) return
    try {
      await applyOrganizationDrop(pending.assetIds, { kind: 'collection', id: pending.collectionId })
    } finally {
      setPendingCollectionDrop(null)
    }
  }

  const assetDropHandlers = (onDrop: (assetIds: string[]) => void, dropEffect: 'move' | 'link' = 'move', targetFolder?: string) => ({
    onDragEnter: (event: ReactDragEvent) => {
      if (!event.dataTransfer.types.includes('application/x-mo-gallery-asset-ids')) return
      if (targetFolder !== undefined) setAssetDropTargetFolder(targetFolder)
    },
    onDragOver: (event: ReactDragEvent) => {
      if (!event.dataTransfer.types.includes('application/x-mo-gallery-asset-ids')) return
      event.preventDefault()
      event.dataTransfer.dropEffect = dropEffect
    },
    onDragLeave: (event: ReactDragEvent) => {
      if (targetFolder === undefined || event.currentTarget.contains(event.relatedTarget as Node | null)) return
      setAssetDropTargetFolder((current) => current === targetFolder ? null : current)
    },
    onDrop: (event: ReactDragEvent) => {
      const raw = event.dataTransfer.getData('application/x-mo-gallery-asset-ids')
      if (!raw) return
      event.preventDefault()
      event.stopPropagation()
      setAssetDropTargetFolder(null)
      try {
        const ids = JSON.parse(raw) as unknown
        if (Array.isArray(ids) && ids.every((id): id is string => typeof id === 'string')) onDrop(ids)
      } catch { /* ignore malformed drag payload */ }
    },
  })

  const moveFolderFromDrop = async (source: string, destinationParent: string) => {
    if (!canMoveFolderTo(source, destinationParent) || folderOperationBusy || assetFileOperationBusy || isSuspended || isRepairRequired || selectionMode) return
    const sourceFolder = folders.find(item => item.relativePath === source)
    if (!sourceFolder) return
    const sessionId = snapshot.sessionId
    const target = { relativePath: source, name: sourceFolder.name, isRoot: false }
    setFolderOperationBusy(true)
    try {
      const plan = await localLibraryApi.planFolderMove(sessionId, source, destinationParent, sourceFolder.name, 'skip')
      if (undoSessionRef.current !== plan.sessionId) return
      if (plan.conflictCount > 0) {
        setOrganizeFolderTarget({ target, mode: 'move', initialDestinationParent: destinationParent })
        setFolderMovePlan(plan)
      } else {
        await applyFolderMovePlan(plan, target, 'move')
      }
    } catch (error) {
      if (undoSessionRef.current === sessionId) toast.error(parseLocalLibraryError(error).message)
    } finally {
      if (undoSessionRef.current === sessionId) setFolderOperationBusy(false)
    }
  }

  const folderDropHandlers = (destinationParent: string) => createFolderDropHandlers(destinationParent, {
    folderType: FOLDER_DRAG_TYPE,
    allowed: () => internalDragSessionRef.current === snapshot.sessionId && !selectionMode && !folderOperationBusy && !assetFileOperationBusy && !isSuspended && !isRepairRequired,
    sourceFolder: draggedFolderPath,
    highlight: (kind, path) => kind === 'assets' ? setAssetDropTargetFolder(path) : setFolderDropTarget(path),
    clear: () => { setAssetDropTargetFolder(null); setFolderDropTarget(null); setDraggedFolderPath(null) },
    moveAssets: (ids, destination) => {
      if (dropMoveBusyRef.current) return
      dropMoveBusyRef.current = true
      void moveAssetsTo(ids, destination).finally(() => { dropMoveBusyRef.current = false })
    },
    moveFolder: (source, destination) => {
      if (dropMoveBusyRef.current) return
      dropMoveBusyRef.current = true
      void moveFolderFromDrop(source, destination).finally(() => { dropMoveBusyRef.current = false })
    },
  })
  /**
   * 库根目录行正贴在滚动区顶部时折叠 / 展开文件夹区（点右侧箭头、双击行或方向键）：
   * 文件夹树一收起，分区高度缩到只剩库根行，浏览器会把 scrollTop 夹回新的最大值，
   * 库根行就跟着滚走了；操作后把它重新贴回滚动区顶部。没贴在顶部时不动滚动位置。
   */
  const toggleFoldersRootKeepingPinned = (target: HTMLElement | null) => {
    const row = target?.closest<HTMLElement>('[data-local-library-import-folder]') ?? null
    const pinned = isPinnedAtScrollTop(row)
    toggleSection('localFolders')
    if (pinned) scheduleRepinToScrollTop(row)
  }

  /**
   * 文件夹树的键盘导航：焦点停在任一文件夹行时，↑/↓ 在可见的文件夹行之间上下选择
   * （移动焦点并进入该文件夹），→ 展开（已展开则进入第一个子文件夹），← 折叠
   * （已折叠则回到父文件夹 / 库根）。行按钮带 `data-folder-*` 标记，直接按 DOM 顺序
   * 取当前可见的行，展开 / 折叠后无需另算索引。
   */
  const handleFolderTreeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
    const key = event.key
    if (key !== 'ArrowUp' && key !== 'ArrowDown' && key !== 'ArrowLeft' && key !== 'ArrowRight') return
    const node = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-folder-node]')
    if (!node || !event.currentTarget.contains(node)) return
    event.preventDefault()
    const nodes = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-folder-node]'))
    const index = nodes.indexOf(node)
    if (index < 0) return
    const focusAndSelect = (target: HTMLButtonElement | undefined) => {
      if (!target) return
      target.focus()
      target.click()
    }
    if (key === 'ArrowUp' || key === 'ArrowDown') {
      focusAndSelect(nodes[index + (key === 'ArrowDown' ? 1 : -1)])
      return
    }
    const path = node.dataset.folderPath ?? ''
    const hasChildren = node.dataset.folderHasChildren === 'true'
    const expanded = node.dataset.folderExpanded === 'true'
    const toggle = () => {
      if (path === '') toggleFoldersRootKeepingPinned(node)
      else toggleFolderCollapsed(path)
    }
    if (key === 'ArrowRight') {
      if (!hasChildren) return
      if (!expanded) {
        toggle()
        return
      }
      const firstChild = nodes.slice(index + 1).find((item) => item.dataset.folderParent === (node.dataset.folderId ?? ''))
      focusAndSelect(firstChild)
      return
    }
    if (hasChildren && expanded) {
      toggle()
      return
    }
    const parent = nodes.find((item) => item.dataset.folderId === (node.dataset.folderParent ?? ''))
    // 根行 parent 为空串、自己的 id 也是空串：排除找到自己的情况；根行本身没有父级。
    if (parent && parent !== node) focusAndSelect(parent)
  }

  const renderFolderTree = (parentId = '', depth = 0): ReactNode => {
    const siblings = foldersByParentId.get(parentId)
    if (!siblings?.length) return null
    // 采集箱是固定文件夹（局域网传输的默认落点）：不参与后端的路径排序，根目录这一层
    // 永远钉在第一条，并换用收件箱图标 —— 用户不该在 D/E/F 里翻半天才找到自己刚传进来的文件。
    const ordered = parentId === ''
      ? siblings.toSorted((left, right) => Number(right.relativePath === INBOX_FOLDER_PATH) - Number(left.relativePath === INBOX_FOLDER_PATH))
      : siblings
    return ordered.map((item) => {
      const isInbox = item.relativePath === INBOX_FOLDER_PATH
      const FolderIcon = isInbox ? Inbox : Folder
      const target = { relativePath: item.relativePath, name: item.name, isRoot: false, excluded: Boolean(item.excluded) }
      const children = foldersByParentId.get(item.id) || []
      const collapsed = !expandedFolderPaths.has(item.relativePath)
      const highlighted = assetDropTargetFolder === item.relativePath || folderDropTarget === item.relativePath
      // 标签是叠加在文件夹之上的过滤器，所以它不影响文件夹的选中态。
      const selected = folder === item.relativePath && availability === 'active' && collectionIds.length === 0
      // 「定位文件位置」的落点提示：只亮这一下，不改选中态（定位刻意不切浏览上下文）。
      const revealed = revealedFolderPath === item.relativePath
      // 自己或祖先被排除：整行颜色减淡，提示它已经不参与后续查询。
      const excluded = isFolderExcluded(item.relativePath)
      return (
        <div key={item.id}>
          <div
            draggable={renamingFolder?.relativePath !== item.relativePath}
            onDragStart={(event) => {
              event.dataTransfer.setData(FOLDER_DRAG_TYPE, item.relativePath)
              // WebView2 对纯自定义数据类型支持不稳定，写入标准类型确保文件夹路径能传送到投放目标。
              event.dataTransfer.setData('application/json', item.relativePath)
              event.dataTransfer.effectAllowed = 'move'
              setDraggedFolderPath(item.relativePath)
            }}
            onDragEnd={() => { setDraggedFolderPath(null); setFolderDropTarget(null) }}
            data-local-library-import-folder={item.relativePath}
            data-file-drop-target="drop"
            {...folderDropHandlers(item.relativePath)}
          >
            <FolderContextTarget target={target} copy={copy}
              onCreate={setCreateFolderParent} onOpenInFileManager={(next) => void openFolderInFileManager(next)} onRename={setRenamingFolder} onMove={(next) => setOrganizeFolderTarget({ target: next, mode: 'move' })} onProperties={setPropertiesFolder} onDelete={setDeleteFolderTarget} onToggleExclude={(next) => void toggleFolderExcluded(next)}>
              <div
                ref={(node) => {
                  if (node) folderTreeNodeRefs.current.set(item.relativePath, node)
                  else folderTreeNodeRefs.current.delete(item.relativePath)
                }}
                className={`group relative flex min-h-[28px] w-full items-center rounded-md text-xs transition-all duration-150 has-[button:focus-visible]:outline-2 has-[button:focus-visible]:outline-offset-[-2px] has-[button:focus-visible]:outline-ring ${
                  highlighted
                    ? 'bg-primary text-primary-foreground shadow-xs'
                    : selected
                      ? 'bg-primary/10 text-primary font-medium dark:bg-primary/15'
                      : 'text-foreground/80 hover:bg-secondary/70 hover:text-foreground'
                }${excluded ? ' opacity-50' : ''}`}
              >
                {revealed ? <RevealFlashOverlay /> : null}
                {renamingFolder?.relativePath === item.relativePath ? (
                  <div
                    className="flex min-h-[28px] w-full min-w-0 items-center gap-1.5 py-1 pr-2"
                    style={{ paddingLeft: `${8 + (Math.min(6, depth) + 1) * 14}px` }}
                  >
                    <FolderIcon
                      size={14}
                      className={`shrink-0 transition-colors ${
                        highlighted ? 'text-primary-foreground' : selected ? 'text-primary' : 'text-muted-foreground/80'
                      }`}
                    />
                    <FolderRenameInput
                      initialName={item.name}
                      busy={folderOperationBusy}
                      ariaLabel={copy.renameFolderTitle}
                      onSubmit={(nextName) => void renameFolderInline(target, nextName)}
                      onCancel={() => setRenamingFolder(null)}
                    />
                  </div>
                ) : (
                  /* 单击只进入这个文件夹浏览，不再顺带折叠它的子文件夹；展开 / 收起改为
                     双击整行，或点右侧的折叠箭头（命中区仍是 20px 的小按钮，箭头与计数同列在右侧）。 */
                  <>
                    <button
                      type="button"
                      data-folder-node=""
                      data-folder-id={item.id}
                      data-folder-parent={parentId}
                      data-folder-path={item.relativePath}
                      data-folder-has-children={children.length > 0 ? 'true' : 'false'}
                      data-folder-expanded={!collapsed ? 'true' : 'false'}
                      aria-expanded={children.length > 0 ? !collapsed : undefined}
                      onClick={() => {
                        exitBrowseContexts()
                        setAvailability('active')
                        setFolder(item.relativePath)
                      }}
                      onDoubleClick={() => {
                        if (children.length > 0) toggleFolderCollapsed(item.relativePath)
                      }}
                      className="flex min-h-[28px] min-w-0 flex-1 select-none items-center gap-1.5 rounded-md py-1 pr-1 text-left outline-none focus-visible:outline-none"
                      /* 层级缩进：库根行图标在 8px 处，其下的文件夹从 22px 起、每深一层再加 14px，
                         与主文件夹（库根）拉开明显的层级差。 */
                      style={{ paddingLeft: `${8 + (Math.min(6, depth) + 1) * 14}px` }}
                    >
                      <FolderIcon
                        size={14}
                        className={`shrink-0 transition-colors ${
                          highlighted
                            ? 'text-primary-foreground'
                            : selected
                              ? 'text-primary'
                              : 'text-muted-foreground/80 group-hover:text-foreground'
                        }`}
                      />
                      <span className="min-w-0 flex-1 truncate">{item.name}</span>
                      <span
                        className={`shrink-0 h-3.5 min-w-3.5 px-1 inline-flex items-center justify-center rounded-full text-[10px] font-mono tabular-nums leading-none tracking-tight transition-colors ${
                          highlighted
                            ? 'bg-primary-foreground/20 text-primary-foreground font-semibold'
                            : selected
                              ? 'bg-primary/15 text-primary font-semibold dark:bg-primary/25'
                              : 'bg-muted/70 text-muted-foreground group-hover:bg-muted group-hover:text-foreground'
                        }`}
                      >
                        {folderTreeAssetCounts.get(item.id) || 0}
                      </span>
                    </button>
                    {children.length > 0 ? (
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation()
                          toggleFolderCollapsed(item.relativePath)
                        }}
                        onDoubleClick={(event) => event.stopPropagation()}
                        aria-expanded={!collapsed}
                        aria-label={collapsed ? copy.expand : copy.collapse}
                        title={collapsed ? copy.expand : copy.collapse}
                        className="mr-1 flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground/60 outline-none transition-colors hover:bg-black/5 hover:text-foreground focus-visible:outline-none dark:hover:bg-white/10"
                      >
                        <ChevronRight
                          size={11}
                          className={`transition-transform duration-200 ${!collapsed ? 'rotate-90 text-foreground/75' : ''}`}
                        />
                      </button>
                    ) : <span className="mr-1 size-5 shrink-0" />}
                  </>
                )}
              </div>
            </FolderContextTarget>
          </div>
          <CollapseRegion open={!collapsed && children.length > 0}>
            {!collapsed && children.length > 0 ? renderFolderTree(item.id, depth + 1) : null}
          </CollapseRegion>
        </div>
      )
    })
  }

  /**
   * 打开或切换大图时，右栏选中在同一个事件里一起更新。
   * 放到 effect 里再同步会让右栏比大图慢一帧（甚至因为大图解码占住主线程而更久），
   * 切换时看起来就是两边对不上。
   */
  const showPreviewAsset = useCallback((asset: LocalAsset | null) => {
    setPreviewAsset(asset)
    selectAsset(asset)
  }, [selectAsset, setPreviewAsset])

  // 大图预览中删除当前图后：优先前进到下一张，没有则退到上一张，都没有才关闭预览。
  // 邻居取的是删除前列表里的项（被删的是当前图，邻居必然仍存在）。
  const advancePreviewAfterDelete = (deletedId: string) => {
    if (previewAsset?.id !== deletedId) return
    setPreviewClip(null)
    showPreviewAsset(previewNeighbors.next ?? previewNeighbors.previous ?? null)
  }

  const trashSelected = async () => {
    if (!deleteAsset) return
    setDeleteBusy(true)
    try {
      const results = await localLibraryApi.trashAssets([deleteAsset.id])
      runResultsMessage(results, copy.trashOption, copy.importPartial)
      advancePreviewAfterDelete(deleteAsset.id)
      if (previewAsset?.id !== deleteAsset.id) selectAsset(null)
      setDeleteAsset(null); refreshAssets(); refreshSnapshot()
    } catch (error) { toast.error(parseLocalLibraryError(error).message) }
    finally { setDeleteBusy(false) }
  }

  const executeBatchDelete = async () => {
    if (selectedAssetIds.length === 0 || batchDeleteBusy) return
    const ids = [...selectedAssetIds]
    setBatchDeleteBusy(true)
    try {
      const results = availability === 'trashed'
        ? await localLibraryApi.permanentlyDeleteAssets(ids)
        : availability === 'missing'
          ? await localLibraryApi.removeMissingAssets(ids)
          : await localLibraryApi.trashAssets(ids)
      runResultsMessage(
        results,
        availability === 'trashed' ? copy.batchPermanentDeleted : availability === 'missing' ? copy.batchMissingRemoved : copy.batchTrashed,
        copy.batchDeletePartial,
      )
      const failedIds = results.filter((result) => result.status === 'failed').map((result) => result.assetId)
      setBatchDeleteDialogOpen(false)
      if (failedIds.length === 0) clearAssetSelection()
      else setSelectedAssetIds(failedIds)
      await Promise.all([refreshAssets(), refreshSnapshot()])
    } catch (error) {
      toast.error(parseLocalLibraryError(error).message)
    } finally {
      setBatchDeleteBusy(false)
    }
  }

  const permanentlyDelete = async () => {
    if (!deleteAsset) return
    setDeleteBusy(true)
    try {
      const results = await localLibraryApi.permanentlyDeleteAssets([deleteAsset.id])
      runResultsMessage(results, copy.confirmPermanent, copy.importPartial)
      advancePreviewAfterDelete(deleteAsset.id)
      if (previewAsset?.id !== deleteAsset.id) selectAsset(null)
      setDeleteAsset(null); refreshAssets(); refreshSnapshot()
    } catch (error) { toast.error(parseLocalLibraryError(error).message) }
    finally { setDeleteBusy(false) }
  }

  const deleteCloud = async () => {
    if (!deleteAsset) return
    setDeleteBusy(true)
    try {
      await localLibraryApi.deleteAssetCloud(deleteAsset.id)
      toast.success(copy.cloudDeleted)
      setDeleteAsset(null); selectAsset(null); refreshAssets()
    } catch (error) { toast.error(parseLocalLibraryError(error).message || copy.cloudDeleteFailed) }
    finally { setDeleteBusy(false) }
  }

  const deleteCloudAndLocal = async () => {
    if (!deleteAsset) return
    setDeleteBusy(true)
    try {
      await localLibraryApi.deleteAssetCloudAndLocal(deleteAsset.id)
      toast.success(copy.cloudAndLocalDeleted)
      advancePreviewAfterDelete(deleteAsset.id)
      if (previewAsset?.id !== deleteAsset.id) selectAsset(null)
      setDeleteAsset(null); refreshAssets(); refreshSnapshot()
    } catch (error) { toast.error(parseLocalLibraryError(error).message || copy.cloudDeleteFailed) }
    finally { setDeleteBusy(false) }
  }

  const restoreAsset = async (asset: LocalAsset) => {
    setDeleteBusy(true)
    try {
      await localLibraryApi.restoreAsset(asset.id)
      toast.success(asset.trashEntryKind === 'folder' ? copy.restoredFolder : copy.restore)
      setDeleteAsset((current) => current?.id === asset.id ? null : current)
      selectAsset(null)
      refreshAssets()
      void refreshSnapshot()
    } catch (error) { toast.error(parseLocalLibraryError(error).message) }
    finally { setDeleteBusy(false) }
  }


  const recheckMissing = useCallback(async (asset: LocalAsset) => {
    if (asset.availability !== 'missing') return
    setMissingMaintenanceBusy(true)
    try {
      const [result] = await localLibraryApi.recheckMissingAssets([asset.id])
      if (!result || result.status === 'failed') {
        toast.error(result?.error || copy.stillMissing)
        return
      }
      if (result.status === 'still_missing') {
        toast.info(copy.stillMissing)
      } else if (result.status === 'restored') {
        toast.success(copy.missingRestored)
        selectAsset(null)
      } else {
        toast.error(result.error || copy.stillMissing)
      }
      refreshAssets()
      void refreshSnapshot()
    } catch (error) {
      toast.error(parseLocalLibraryError(error).message)
    } finally {
      setMissingMaintenanceBusy(false)
    }
  }, [copy.missingRestored, copy.stillMissing, refreshAssets, refreshSnapshot, selectAsset])

  const retryPreview = useCallback(async (asset: LocalAsset) => {
    if (asset.availability !== 'active') return
    setPreviewMaintenanceBusy(true)
    try {
      const [result] = await localLibraryApi.retryAssetPreviews([asset.id])
      if (result?.status === 'ready') {
        toast.success(copy.previewRetrySucceeded)
      } else {
        toast.error(result?.error || copy.previewRetryFailed)
      }
      refreshAssets()
    } catch (error) {
      toast.error(parseLocalLibraryError(error).message)
    } finally {
      setPreviewMaintenanceBusy(false)
    }
  }, [copy.previewRetryFailed, copy.previewRetrySucceeded, refreshAssets])

  /* 主色重分析已完成：刷新列表，让网格与信息面板读到新的色值。 */
  const applyReanalyzedColors = useCallback(() => {
    refreshAssets()
  }, [refreshAssets])

  // 保存编辑后刷新数据。覆盖会保留同一个资产 ID，所以直接把新身份补进正在预览
  // 的资产：originalUrl 里的 v 参数一变，WebView 就会重新读取文件而不是复用旧位图。
  const finishImageEdit = useCallback((result: LocalImageEditResult) => {
    const current = useLocalLibraryStore.getState()
    const patch = (asset: LocalAsset): LocalAsset => asset.id === result.assetId
      ? {
        ...asset,
        relativePath: result.relativePath,
        fileName: result.fileName,
        byteSize: result.byteSize,
        modifiedAtNs: result.modifiedAtNs,
        width: result.width,
        height: result.height,
        // 编辑已把 EXIF 定向烘焙进像素，后端记录的方向因此固定为 1。
        orientation: 1,
        previewStatus: result.previewStatus,
        thumbnailUrl: result.thumbnailUrl,
        previewUrl: result.previewUrl,
        originalUrl: result.originalUrl,
      }
      : asset
    if (current.previewAsset?.id === result.assetId) current.setPreviewAsset(patch(current.previewAsset))
    if (current.selectedAsset?.id === result.assetId) current.selectAsset(patch(current.selectedAsset))
    setEditAsset(null)
    toast.success(result.created ? copy.editCopied.replace('{name}', result.fileName) : copy.editSaved)
    refreshAssets()
    void refreshSnapshot()
  }, [copy.editCopied, copy.editSaved, refreshAssets, refreshSnapshot])

  // 改图结果是一个**新资产**（同目录新文件 + 一条派生关系），没有可就地 patch 的
  // 旧身份：刷新网格与快照让它出现即可。面板自己已经提示过保存成功，这里不重复。
  const finishRepaint = useCallback(() => {
    refreshAssets()
    void refreshSnapshot()
  }, [refreshAssets, refreshSnapshot])

  const removeMissingRecord = async () => {
    if (!removeMissingAsset) return
    setMissingMaintenanceBusy(true)
    try {
      const [result] = await localLibraryApi.removeMissingAssets([removeMissingAsset.id])
      if (!result || result.status !== 'removed') {
        toast.error(result?.error || copy.removeMissingRecord)
        return
      }
      toast.success(copy.missingRecordRemoved)
      setRemoveMissingAsset(null)
      selectAsset(null)
      refreshAssets()
      void refreshSnapshot()
    } catch (error) {
      toast.error(parseLocalLibraryError(error).message)
    } finally {
      setMissingMaintenanceBusy(false)
    }
  }

  const saveOrganization = async (value: { name: string, notes: string, parentId?: string, color: string }) => {
    if (!organizationEditor) return
    setOrganizationBusy(true)
    try {
      if (organizationEditor.kind === 'tag') {
        if (organizationEditor.item) await localLibraryApi.updateTag(organizationEditor.item.id, value.name, value.color)
        else await localLibraryApi.createTag(value.name, value.color)
      } else if (organizationEditor.kind === 'collection') {
        if (organizationEditor.item) await localLibraryApi.updateCollection(organizationEditor.item.id, value.parentId, value.name, value.notes, organizationEditor.item.position)
        else await localLibraryApi.createCollection(value.parentId, value.name, value.notes)
      } else {
        await localLibraryApi.updateCollectionGroup(organizationEditor.item.id, value.parentId, value.name, organizationEditor.item.position)
      }
      toast.success(copy.organizationSaved)
      setOrganizationEditor(null)
      await reloadOrganization()
      refreshAssets()
    } catch (error) { toast.error(parseLocalLibraryError(error).message) }
    finally { setOrganizationBusy(false) }
  }

  const deleteOrganization = async (deleteContents: boolean) => {
    if (!organizationDelete) return
    setOrganizationBusy(true)
    try {
      if (organizationDelete.kind === 'tag') await localLibraryApi.deleteTag(organizationDelete.id)
      else if (organizationDelete.kind === 'collection') await localLibraryApi.deleteCollection(organizationDelete.id)
      else await localLibraryApi.deleteCollectionGroup(organizationDelete.id, deleteContents)
      toast.success(copy.organizationDeleted)
      setOrganizationDelete(null)
      // 删掉的标签可能正被筛着（从侧栏或搜索框选的）—— 按名字把它从筛选里摘掉，
      // 否则会留下一个永远查不到结果的幽灵条件。
      if (organizationDelete.kind === 'tag') {
        const removed = organizationDelete.name.toLowerCase()
        setTagNames(tagNames.filter((name) => name.toLowerCase() !== removed))
      }
      if (organizationDelete.kind === 'collection') setCollectionIds(collectionIds.filter((id) => id !== organizationDelete.id))
      await reloadOrganization()
      refreshAssets()
    } catch (error) { toast.error(parseLocalLibraryError(error).message) }
    finally { setOrganizationBusy(false) }
  }

  const batchUpdateOrganization = useCallback(async (update: Omit<BatchAssetOrganizationUpdate, 'assetIds'>) => {
    if (selectedAssetIds.length < 2) return
    setOrganizationBusy(true)
    try {
      await localLibraryApi.batchUpdateAssetOrganization({ assetIds: selectedAssetIds, ...update })
      toast.success(copy.batchUpdated)
      clearAssetSelection()
      refreshAssets()
      await reloadOrganization()
    } catch (error) { toast.error(parseLocalLibraryError(error).message) }
    finally { setOrganizationBusy(false) }
  }, [clearAssetSelection, copy.batchUpdated, refreshAssets, reloadOrganization, selectedAssetIds])

  useEffect(() => {
    if (marqueeActive || (selectedCount === 0 && !selectedAsset)) return
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return
      if (batchDeleteDialogOpen || batchUploadSettingsOpen || createFolderParent || deleteAsset || deleteFolderTarget || guideOpen || organizeFolderTarget || organizationDelete || organizationEditor || pendingImportPaths || pendingCollectionDrop || permanentFolderTarget || previewAsset || propertiesFolder || removeMissingAsset || restoreFolderTarget || assetFileOperation || uploadSettingsAsset || extensionsDialogOpen) return

      if (event.key === 'Escape') {
        if (selectedCount > 0) clearAssetSelection()
        return
      }

      /* 1-5 打星（重复按同一档 = 清零），6 收藏切换。 */
      if (/^[1-6]$/.test(event.key)) {
        const n = Number(event.key)
        if (selectedAssetIds.length > 0) {
          if (selectedAssets.length !== selectedAssetIds.length || selectedAssets.length === 0) return
          event.preventDefault()
          if (selectedAssets.length === 1) {
            const asset = selectedAssets[0]
            void saveAsset(asset.id, {
              displayTitle: asset.displayTitle,
              notes: asset.notes,
              rating: n <= 5 ? (asset.rating === n ? 0 : n) : asset.rating,
              colorLabel: asset.colorLabel,
              isFavorite: n === 6 ? !asset.isFavorite : asset.isFavorite,
            })
          } else if (n <= 5) {
            // 全部命中同一档 ⇒ 清零；混合档位 ⇒ 统一设为该档。
            const allSame = selectedAssets.every((asset) => asset.rating === n)
            void batchUpdateOrganization({ rating: allSame ? 0 : n })
          } else {
            const allFavorite = selectedAssets.every((asset) => asset.isFavorite)
            void batchUpdateOrganization({ isFavorite: !allFavorite })
          }
          return
        }
        // 无多选：作用于当前焦点素材。焦点可能指向网格里未加载的行，取不到就静默忽略。
        const focused = selectedAsset
        if (!focused) return
        event.preventDefault()
        void saveAsset(focused.id, {
          displayTitle: focused.displayTitle,
          notes: focused.notes,
          rating: n <= 5 ? (focused.rating === n ? 0 : n) : focused.rating,
          colorLabel: focused.colorLabel,
          isFavorite: n === 6 ? !focused.isFavorite : focused.isFavorite,
        })
        return
      }

      if (event.key !== 'Delete' || event.defaultPrevented) return
      if (selectedAssetIds.length === 0) return
      if (selectedAssets.length !== selectedAssetIds.length || selectedAssets.length === 0) return
      event.preventDefault()

      if (selectedAssets.length === 1) {
        const asset = selectedAssets[0]
        selectAsset(asset)
        if (asset.availability === 'missing') setRemoveMissingAsset(asset)
        else setDeleteAsset(asset)
      } else {
        setBatchDeleteDialogOpen(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [marqueeActive, assetFileOperation, batchDeleteDialogOpen, batchUpdateOrganization, batchUploadSettingsOpen, clearAssetSelection, createFolderParent, deleteAsset, deleteFolderTarget, guideOpen, organizeFolderTarget, organizationDelete, organizationEditor, pendingImportPaths, pendingCollectionDrop, permanentFolderTarget, previewAsset, propertiesFolder, removeMissingAsset, restoreFolderTarget, saveAsset, selectedAsset, selectedAssetIds, selectedAssets, selectedCount, selectAsset, extensionsDialogOpen, uploadSettingsAsset])

  const setAssetTags = async (assetId: string, ids: string[]) => {
    setOrganizationBusy(true)
    try { await localLibraryApi.setAssetTags(assetId, ids); toast.success(copy.organizationUpdated); refreshAssets(); await reloadOrganization() }
    catch (error) { toast.error(parseLocalLibraryError(error).message) }
    finally { setOrganizationBusy(false) }
  }

  const openAssetInFileManager = async (asset: LocalAsset) => {
    try { await localLibraryApi.openAssetInFileManager(asset.id) }
    catch (error) { toast.error(parseLocalLibraryError(error).message) }
  }

  /**
   * 右键「定位文件位置」：只在左侧栏给出落点反馈，**不动浏览区域**。
   *
   * 它以前走的是「切到那张照片所在的文件夹」这条路（退出其它浏览上下文 → 选中文件夹），
   * 于是右栏画面被整个换掉——用户只是想看一眼「它在哪」，却丢了手上的浏览位置。现在改成
   * 纯提示：folder / availability / 集合 / 标签 / 片段一律不碰，只做三件事，少了任何一件
   * 用户都会觉得「点了没反应」：
   *  1. 目标文件夹由照片的 relativePath 算出来（资源本身不带「属于哪个文件夹」字段）；
   *  2. 祖先路径要展开、文件夹区收起时要先打开，否则那一行在树里根本不存在；
   *  3. 滚到那一行再亮一下。滚动复用既有的 pendingFolderTreeFocusRef 效应（与「点面包屑切
   *     文件夹」共用同一套），库根目录那一行也登记了 ref，所以空串同样能滚到。
   */
  const revealAssetFolder = (asset: LocalAsset) => {
    const folderPath = parentFolderPath(asset.relativePath)
    if (!foldersOpen) toggleSection('localFolders')
    expandFolderPaths(ancestorFolderPaths(folderPath))
    pendingFolderTreeFocusRef.current = folderPath
    setRevealedFolderPath(folderPath)
    if (revealFlashTimerRef.current !== null) window.clearTimeout(revealFlashTimerRef.current)
    revealFlashTimerRef.current = window.setTimeout(() => {
      revealFlashTimerRef.current = null
      setRevealedFolderPath(null)
    }, REVEAL_FLASH_MS)
  }

  const playClipFromDetails = (asset: LocalAsset, clip: LocalAssetClip) => {
    setPreviewClip(clip)
    showPreviewAsset(asset)
  }

  const openFolderInFileManager = async (target: FolderTarget) => {
    try { await localLibraryApi.openFolderInFileManager(target.relativePath) }
    catch (error) { toast.error(parseLocalLibraryError(error).message) }
  }

  const createTagFromDetails = async (name: string) => {
    const existing = tags.find((tag) => tag.name.toLocaleLowerCase() === name.toLocaleLowerCase())
    if (existing) return existing
    setOrganizationBusy(true)
    try {
      const created = await localLibraryApi.createTag(name)
      setTags((current) => [...current, created])
      return created
    } catch (error) {
      toast.error(parseLocalLibraryError(error).message)
      return undefined
    } finally {
      setOrganizationBusy(false)
    }
  }

  const setAssetCollections = async (assetId: string, ids: string[]) => {
    setOrganizationBusy(true)
    try { await localLibraryApi.setAssetCollections(assetId, ids); toast.success(copy.organizationUpdated); refreshAssets(); await reloadOrganization() }
    catch (error) { toast.error(parseLocalLibraryError(error).message) }
    finally { setOrganizationBusy(false) }
  }

  const closeLibrary = async () => {
    try { await localLibraryApi.close(); onClose() }
    catch (error) { toast.error(parseLocalLibraryError(error).message) }
  }

  const previewIndex = previewAsset ? page.items.findIndex((item) => item.id === previewAsset.id) : -1
  const previewNeighbors = useMemo(() => {
    if (previewIndex < 0) return { previous: undefined, next: undefined }
    const previous = page.items.slice(0, previewIndex).reverse().find((item) => item.availability === 'active')
    const next = page.items.slice(previewIndex + 1).find((item) => item.availability === 'active')
    return { previous, next }
  }, [page.items, previewIndex])
  // 全量加载后，预览的上一张/下一张只在已加载列表内移动，不再触发翻页取数。
  const previewNext = useCallback(() => {
    if (previewNeighbors.next) showPreviewAsset(previewNeighbors.next)
  }, [previewNeighbors.next, showPreviewAsset])
  // 当前图一上屏就把左右两张的 src 也读进内存：大图里按方向键翻页时，下一张
  // 已经在缓存里解码过，切过去是即时的，不会看到一次等图的过程。
  // 视频邻居只预取海报（一张 jpg）：把 originalUrl 塞进 Image 会把整个视频文件
  // 拉下来，而 WebView 批量解码 HEVC/4K 会拖垮渲染进程（见 workbench/poster.ts）。
  useEffect(() => {
    if (!previewAsset) return
    for (const neighbor of [previewNeighbors.previous, previewNeighbors.next]) {
      if (!neighbor) continue
      const image = new Image()
      image.src = isPhotoAsset(neighbor) ? neighbor.originalUrl : neighbor.previewUrl
      // 右栏顶部的预览图走 previewUrl，和上面的大图不是同一个地址。不预热的话，
      // 切过去时新挂载的 <img> 要从零取图 + 解码，右栏会闪一下空白。
      if (isPhotoAsset(neighbor)) {
        const detailsPreview = new Image()
        detailsPreview.src = neighbor.previewUrl
      }
    }
  }, [previewAsset, previewNeighbors.previous, previewNeighbors.next])
  const currentPathRootSegments = useMemo(
    () => snapshot.rootPath.split(/[\\/]+/).filter(Boolean).map((segment, index) => index === 0 ? segment.replace(/:$/, '') : segment),
    [snapshot.rootPath],
  )
  const pathIsSelection = !directFolderOnly && !pagePending && availability === 'active' &&
    selectedAsset?.availability === 'active' && page.items.some((item) => item.id === selectedAsset.id)
  const displayedFolder = pathIsSelection ? parentFolderPath(selectedAsset.relativePath) : folder
  const currentPathSegments = useMemo(
    () => [...currentPathRootSegments, ...displayedFolder.split('/').filter(Boolean)],
    [currentPathRootSegments, displayedFolder],
  )
  // 文件夹区第一行就是库根目录本身，它该像别的文件夹那样**显示自己那一级的名字**（磁盘上那个文件夹
  // 的实际名字），而不是「资源库根目录」这句说明 —— 上面小标题已经写着「文件夹」，再说一遍是什么
  // 是多余的一行字；而真正指路的信息（完整路径）留作悬停 title。名字取不到时（rootPath 为空）
  // 才退回那句说明。
  const rootFolderName = useMemo(
    () => snapshot.rootPath.split(/[\\/]+/).filter(Boolean).pop() || copy.root,
    [copy.root, snapshot.rootPath],
  )
  const isSuspended = snapshot.state === 'suspended'
  const isRepairRequired = snapshot.state === 'repair_required'
  const isScanning = snapshot.scan.state === 'running'
  const thumbnailsGenerating = useMemo(() => {
    if (isSuspended || isRepairRequired) return false
    // Prefer event-driven detection (asset_preview_updated with generating/ready)
    // but fall back to previewStatus so the bottom bar still reflects background work.
    return page.items.some((item) => item.availability === 'active' && item.previewStatus === 'generating')
  }, [isRepairRequired, isSuspended, page.items])
  const libraryBrowseRef = useRef<HTMLElement>(null)
  const libraryPageHostRef = useRef<LibraryPageHost | null>(null)
  const libraryPanel = peopleOpen ? 'people' : nearDupOpen ? 'nearDuplicates' : 'assets'
  const libraryViewId = useMemo(() => crypto.randomUUID(), [snapshot.sessionId, queryKey, libraryPanel])
  useLayoutEffect(() => {
    libraryPageHostRef.current = {
      read: () => {
        const root = libraryBrowseRef.current
        if (!active || selectionMode || !root || root.getClientRects().length === 0) return null
        return {
          viewId: libraryViewId,
          library: { sessionId: snapshot.sessionId, libraryId: snapshot.libraryId, name: snapshot.name, rootPath: snapshot.rootPath },
          panel: libraryPanel, query, pending: pagePending, loading: loading || loadingRest,
          total: page.total, assets: page.items,
          visibleIds: libraryPanel === 'assets' && !pagePending && !previewAsset ? visibleLibraryAssetIds(root) : [],
          selectedIds: selectedAssetIds, focusedAsset: selectedAsset, previewAsset,
          collections: collections.map(item => ({ id: item.id, name: item.name })),
        }
      },
      apply: action => {
        if ('assetIds' in action) {
          if (action.action === 'preview') {
            showPreviewAsset(page.items.find(item => item.id === action.assetIds[0])!)
          } else {
            setSelectedAssetIds(action.assetIds)
            selectionAnchorRef.current = action.assetIds.at(-1) ?? null
            selectAsset(action.assetIds.length === 1 ? page.items.find(item => item.id === action.assetIds[0])! : null)
            setBatchDetailsOpen(action.action === 'organize')
          }
        } else if (action.action === 'scope') {
          clearAssetSelection()
          setPreviewAsset(null)
          enterBrowseScope(action.scope)
        } else if (action.action === 'folder') {
          if (action.folder && !folders.some(item => item.relativePath === action.folder)) throw new Error('当前资源库中不存在该文件夹。')
          exitBrowseContexts()
          setAvailability('active')
          setPreviewAsset(null)
          clearAssetSelection()
          openFolderFromBreadcrumb(action.folder)
          setFolder(action.folder)
        } else {
          exitBrowseContexts()
          clearAssetSelection()
          setPreviewAsset(null)
          setAvailability('active')
          setCollectionIds([action.collectionId])
        }
      },
    }
  })
  useEffect(() => {
    if (!active || selectionMode) return
    return registerLibraryPageHost({
      read: () => libraryPageHostRef.current?.read() ?? null,
      apply: action => {
        const current = libraryPageHostRef.current
        if (!current) throw new Error('资源库页面已关闭。')
        current.apply(action)
      },
    })
  }, [active, selectionMode])
  const hasStructuredFilters = Object.values(filters).some((value) => Array.isArray(value) ? value.length > 0 : value !== undefined && value !== '')
  // 标签不参与这个判断：它与文件夹叠加，进了文件夹就被筛掉了，没有理由再把文件夹导轨收起来。
  const canBrowsePhysicalFolders = availability === 'active' && !favoritesOnly && collectionIds.length === 0 && !deferredSearch && !hasStructuredFilters
  const currentChildFolders = useMemo(() => {
    if (!canBrowsePhysicalFolders) return []
    // 这个开关是**两种浏览模式**的切换，导轨只属于其中一种：
    //   勾选「不显示子文件夹」= 逐层浏览。网格只放当前层自己的文件，子文件夹以导轨呈现，
    //     点进去就是下一层，于是"层层按文件夹看内容"（中英文标签也都是这个意思：
    //     不显示子文件夹里的**文件**，只显示文件夹本身）。
    //   不勾选 = 平铺。网格把各子层的文件混在一起一次列出，此时导轨没有意义
    //     （要进某个子文件夹走侧栏的文件夹树）。
    if (!directFolderOnly) return []
    const parentId = folder ? folders.find((item) => item.relativePath === folder)?.id : ''
    if (folder && !parentId) return []
    // 数量沿用左栏文件夹树那套递归口径（folderTreeAssetCounts）：把子文件夹里的资源一并算进来，
    // 不然同一个文件夹在左栏和导轨上会显示两个不同的数。
    return (foldersByParentId.get(parentId || '') || []).map(item => (
      { ...item, assetCount: folderTreeAssetCounts.get(item.id) ?? item.assetCount }
    ))
  }, [canBrowsePhysicalFolders, directFolderOnly, folder, folders, foldersByParentId, folderTreeAssetCounts])
  const canImportIntoCurrentView = canBrowsePhysicalFolders
  const applySidebarFilter = (patch: Partial<typeof filters>) => {
    exitBrowseContexts()
    setAvailability('active')
    setFolder('')
    setCollectionIds([])
    setFilters({ ...filters, ...patch })
  }

  // 顶栏 / 标题栏里的入口。图标与内边距按 48px 顶栏和 36px 标题栏分别调过：顶栏用原来的
  // 尺寸，标题栏那一颗是纯图标按钮（与右侧通知入口同一套 hover / focus 表现）。
  // 「导入」是一个下拉：磁盘文件是原来的主路径，局域网传输给手机用。
  const importAction = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="default" data-local-library-guide="import" disabled={importBusy || isSuspended || isRepairRequired} className="h-auto gap-2 px-3.5 py-2 text-xs font-medium shadow-sm">
          {importBusy ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
          {importBusy ? copy.importing : copy.import}
          {!importBusy && <ChevronDown size={12} className="opacity-70" />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuItem className="items-start gap-2.5 py-2" disabled={importBusy} onSelect={() => void chooseFiles()}>
          <FolderOpen size={14} className="mt-0.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0">
            <span className="block text-xs">{copy.import}</span>
            <span className="mt-0.5 block text-[10px] leading-4 text-muted-foreground">{copy.mobileTransferPickFiles}</span>
          </span>
        </DropdownMenuItem>
        <DropdownMenuItem className="items-start gap-2.5 py-2" disabled={importBusy} onSelect={() => void mobileTransfer.show()}>
          <Smartphone size={14} className="mt-0.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0">
            <span className="block text-xs">{copy.mobileTransfer}</span>
            <span className="mt-0.5 block text-[10px] leading-4 text-muted-foreground">{copy.mobileTransferHint}</span>
          </span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
  const closeAction = (
    <Button type="button" variant="outline" onClick={closeLibrary} className="h-auto bg-background/50 px-3 py-2 text-xs">{copy.close}</Button>
  )
  // 顶栏只留「导入 / 关闭」。数据库备份是低频维护动作，已移到 系统设置 · 资源库 · 本地资源库。
  const toolbarActions = <><MobileTransferIndicator transfer={mobileTransfer} copy={copy} />{importAction}{closeAction}</>
  const guideInTitleBar = titleBarSlot != null
  const guideAction = (
    <Button type="button" variant="ghost" data-local-library-guide="guide" onClick={() => setGuideOpen(true)} title={copy.guide.label} aria-label={copy.guide.label} className="window-no-drag h-full w-10 rounded-none text-muted-foreground hover:bg-secondary hover:text-foreground"><CircleHelp size={15} /></Button>
  )
  // 没有标题栏槽位的宿主（选择模式对话框等）里，引导入口保持原样：带文字、在工作台头部。
  const guideInlineAction = (
    <Button type="button" variant="outline" data-local-library-guide="guide" onClick={() => setGuideOpen(true)} className="h-auto gap-2 bg-background/50 px-3 py-2 text-xs"><CircleHelp size={13} />{copy.guide.label}</Button>
  )

  return (
    <div
      className="relative grid h-full min-h-0 bg-[color-mix(in_srgb,var(--background)_96%,var(--secondary))]"
      style={{
        gridTemplateColumns: '236px minmax(0, 1fr) auto',
        gridTemplateRows: 'auto minmax(0, 1fr)',
      }}
      onDragStartCapture={() => { internalDragSessionRef.current = snapshot.sessionId }}
      onDragEnd={() => { internalDragSessionRef.current = null; setAssetDropTargetFolder(null); setDraggedFolderPath(null); setFolderDropTarget(null) }}
    >
      {/* 动作入口投放到宿主顶栏 / 标题栏之后，这一行只剩「库名 + 状态点」，与宿主标题重复，
          因此不再渲染；只有拿不到槽位的宿主（选择模式对话框等）才就地渲染头部。 */}
      {(!toolbarSlot || !guideInTitleBar) && (
        <header className="col-span-2 col-start-2 row-start-1 shrink-0 bg-card/70 backdrop-blur">
          <div className="flex h-14 items-center gap-4 px-5">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2.5"><h1 className="truncate text-[1.05rem] font-semibold tracking-[-0.02em]">{snapshot.name}</h1><span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: isSuspended || isRepairRequired ? '#d97706' : isScanning ? 'var(--primary)' : '#4f9d69' }} /></div>
            </div>
            {!toolbarSlot && toolbarActions}
            {!guideInTitleBar && guideInlineAction}
          </div>
        </header>
      )}

      {/* 入口投放：三个动作按钮进资源库页顶栏右侧，引导图标进窗口标题栏（最小化按钮左侧）。 */}
      {toolbarSlot && createPortal(toolbarActions, toolbarSlot)}
      {guideInTitleBar && createPortal(guideAction, titleBarSlot)}

      <div className="contents">
        <aside
          className="col-start-1 row-span-2 row-start-1 flex w-[236px] min-h-0 shrink-0 flex-col overflow-hidden border-r border-border/70 bg-card/75 backdrop-blur-md py-3 shadow-[2px_0_12px_-6px_rgba(0,0,0,0.06)]"
          style={{
            width: 236,
            minWidth: 236,
            maxWidth: 236,
          }}
        >
          {/* 上半的浏览入口（全部资源 / 收藏 / 视频 / Live Photo / 特征识别 / 相似图检查）固定不随滚动；
              下面的文件夹、标签 / 集合、颜色、评分才在滚动区里滚。 */}
          <div data-local-library-guide="nav" className="shrink-0 space-y-0.5 px-2 pb-1">
              <AllAssetsNavContextTarget copy={copy} onManageSidebar={() => setSidebarDialogOpen(true)}>
                <LibraryNavItem active={!nearDupOpen && !peopleOpen && availability === 'active' && !favoritesOnly && !livePhotoOnly && !videoOnly && collectionIds.length === 0} icon={Layers} label={copy.allPhotos} count={snapshot.assetCount} onClick={() => enterBrowseScope('all')} />
              </AllAssetsNavContextTarget>
              <div data-local-library-logical-target {...assetDropHandlers((ids) => void applyOrganizationDrop(ids, { kind: 'favorite' }), 'link')}><LibraryNavItem active={!nearDupOpen && !peopleOpen && availability === 'active' && favoritesOnly} icon={Heart} label={copy.favorites} count={favoriteCount} onClick={() => enterBrowseScope('favorites')} /></div>
              {/* 视频 / Live Photo / 人物 / 相似照片检查都是「扩展选项」：默认不出现在这里，由
                  「全部资源」右键菜单 →「管理侧栏」决定是否显示与顺序（顺序来自
                  useLocalLibrarySidebar），固定项（全部资源 / 收藏）永远排在它们前面。
                  视频按设计文档《Desktop-资源库》与另外几个同口径，默认不启用。 */}
              {renderedSidebarEntries.map((key) => {
                if (key === 'videos') return <LibraryNavItem key={key} active={!nearDupOpen && !peopleOpen && availability === 'active' && videoOnly} icon={Film} label={copy.videos} count={videoCount} onClick={() => enterBrowseScope('videos')} />
                if (key === 'livePhoto') return <LibraryNavItem key={key} active={!nearDupOpen && !peopleOpen && availability === 'active' && livePhotoOnly} icon={LivePhotoIcon} label={copy.livePhoto} count={livePhotoCount} onClick={() => enterBrowseScope('livePhoto')} />
                if (key === 'people') {
                  /* 人物是覆盖层，但入口语义与 Live Photo 等左栏项一致：点它就是「切到人物」，
                     重复点保持在人物。它曾做过一次开关（第二下跳回「所有资源」），于是从收藏集
                     点进来的人会被甩到别处——已去掉。 */
                  return (
                    <PeopleNavItem
                      key={key}
                      active={peopleOpen}
                      count={peopleCount}
                      onClick={enterPeopleOverlay}
                    />
                  )
                }
                /* 「相似图检查」：同样是扩展项，与「所有资源 / 收藏 / 视频」同组，用开关切换；
                   打开后占满画廊区。 */
                return <NearDuplicateNavItem key={key} label={copy.nearDuplicates} active={nearDupOpen} onClick={enterNearDuplicateOverlay} />
              })}
            </div>
          {/* 固定分隔线：把上方固定入口与下方滚动区隔开，不随滚动内容滚走。 */}
          <div aria-hidden="true" className="mx-2 mb-1.5 shrink-0 border-t border-border/70" />
          <ScrollArea className="min-h-0 flex-1" contentClassName="px-2 space-y-0.5">
            <div data-local-library-guide="folders" className="space-y-0.5" onKeyDown={handleFolderTreeKeyDown}>
              <div
                data-local-library-import-folder=""
                data-file-drop-target="drop"
                {...folderDropHandlers('')}
                /* 库根目录行同样粘在滚动区顶部：文件夹很多向下滚时根目录固定在顶端，
                   滚到下一个分区（标签 / 集合）时被下一个固定标题顶走。 */
                className="sticky top-0 z-10 rounded-md bg-card/90 backdrop-blur-md"
              >
                <FolderContextTarget
                  target={{ relativePath: '', name: copy.root, isRoot: true }} copy={copy}
                  onCreate={setCreateFolderParent} onOpenInFileManager={(target) => void openFolderInFileManager(target)} onRename={() => undefined} onMove={() => undefined} onProperties={setPropertiesFolder} onDelete={setDeleteFolderTarget} onToggleExclude={() => undefined}
                >
                  {(() => {
                    const isTarget = assetDropTargetFolder === '' || folderDropTarget === ''
                    const isSelected = !peopleOpen && availability === 'active' && !favoritesOnly && !livePhotoOnly && !videoOnly && !folder && collectionIds.length === 0
                    // 库根目录那一行也要能当「定位」的落点：库根照片的 relativePath 切出来是空串。
                    const isRevealed = revealedFolderPath === ''
                    const rootChildren = foldersByParentId.get('')?.length ?? 0
                    return (
                      /* 库根目录这一行：单击只「进入库根」切换浏览上下文，不再顺带折叠文件夹区；
                         展开 / 收起改为双击整行，或点右侧的折叠箭头。整行保留原生 button 语义的行样式与
                         折叠命中区，行内拆成「主按钮（选中）+ 右侧箭头按钮（折叠）」。 */
                      <div
                        ref={(node) => {
                          if (node) folderTreeNodeRefs.current.set('', node)
                          else folderTreeNodeRefs.current.delete('')
                        }}
                        className={`group relative flex min-h-[28px] w-full items-center rounded-md text-xs transition-all duration-150 has-[button:focus-visible]:outline-2 has-[button:focus-visible]:outline-offset-[-2px] has-[button:focus-visible]:outline-ring ${
                          isTarget
                            ? 'bg-primary text-primary-foreground shadow-xs'
                            : isSelected
                              ? 'bg-primary/10 text-primary font-medium dark:bg-primary/15'
                              : 'text-foreground/80 hover:bg-secondary/70 hover:text-foreground'
                        }`}
                      >
                        {isRevealed ? <RevealFlashOverlay /> : null}
                        <button
                          type="button"
                          data-local-library-guide="library"
                          data-folder-node=""
                          data-folder-id=""
                          data-folder-parent=""
                          data-folder-path=""
                          data-folder-has-children={rootChildren > 0 ? 'true' : 'false'}
                          data-folder-expanded={foldersOpen ? 'true' : 'false'}
                          aria-expanded={rootChildren > 0 ? foldersOpen : undefined}
                          onClick={() => {
                            exitBrowseContexts()
                            setAvailability('active')
                            setFolder('')
                          }}
                          onDoubleClick={(event) => {
                            if (rootChildren > 0) toggleFoldersRootKeepingPinned(event.currentTarget)
                          }}
                          className="flex min-h-[28px] min-w-0 flex-1 select-none items-center rounded-md px-2 py-1 text-left outline-none focus-visible:outline-none"
                        >
                          <FolderOpen
                            size={14}
                            className={`shrink-0 transition-colors ${
                              isTarget
                                ? 'text-primary-foreground'
                                : isSelected
                                  ? 'text-primary'
                                  : 'text-muted-foreground/80 group-hover:text-foreground'
                            }`}
                          />
                          <span className="ml-1.5 min-w-0 flex-1 truncate font-medium" title={snapshot.rootPath}>{rootFolderName}</span>
                          <span
                            className={`ml-1.5 shrink-0 h-3.5 min-w-3.5 px-1 inline-flex items-center justify-center rounded-full text-[10px] font-mono tabular-nums leading-none tracking-tight transition-colors ${
                              isTarget
                                ? 'bg-primary-foreground/20 text-primary-foreground font-semibold'
                                : isSelected
                                  ? 'bg-primary/15 text-primary font-semibold dark:bg-primary/25'
                                  : 'bg-muted/70 text-muted-foreground group-hover:bg-muted group-hover:text-foreground'
                            }`}
                          >
                            {snapshot.assetCount}
                          </span>
                        </button>
                        {rootChildren > 0 ? (
                          <button
                            type="button"
                            onClick={(event) => toggleFoldersRootKeepingPinned(event.currentTarget)}
                            aria-expanded={foldersOpen}
                            aria-label={foldersOpen ? copy.collapse : copy.expand}
                            title={foldersOpen ? copy.collapse : copy.expand}
                            className="mr-1 flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground/60 outline-none transition-colors hover:bg-black/5 hover:text-foreground focus-visible:outline-none dark:hover:bg-white/10"
                          >
                            <ChevronRight
                              size={11}
                              className={`transition-transform duration-200 ${foldersOpen ? 'rotate-90 text-foreground/75' : ''}`}
                            />
                          </button>
                        ) : <span className="mr-1 size-5 shrink-0" />}
                      </div>
                    )
                  })()}
                </FolderContextTarget>
              </div>
              <CollapseRegion open={foldersOpen}>
                {foldersOpen ? renderFolderTree() : null}
              </CollapseRegion>
            </div>

            {/* 标签是「在当前浏览上下文里再收窄」的条件，不是切换上下文：只动 tagNames，保留所在文件夹与分栏
                （收藏 / 视频 / Live Photo / 回收站…）。这里以前先调 setAvailability('active')，而 store 的
                setAvailability 会顺带清掉 folder，于是点一下标签就被甩回根目录；集合相反，点集合是打开它，仍清上下文。 */}
            <OrganizationNavigation copy={copy} tags={tags} groups={collectionGroups} collections={collections} selectedTagNames={tagNames} selectedCollectionIds={collectionIds}
              onSelectTags={setTagNames} onSelectCollections={(ids) => { exitBrowseContexts(); setAvailability('active'); setCollectionIds(ids) }}
              onEdit={setOrganizationEditor} onDelete={setOrganizationDelete} onDropAssets={(ids, target) => { if (target.kind === 'collection') setPendingCollectionDrop({ assetIds: ids, collectionId: target.id }); else void applyOrganizationDrop(ids, target) }} />
            <LibrarySidebarSection label={copy.colors} open={colorsOpen} onToggle={() => toggleSection('localColors')}>
              <div className="space-y-0.5">
                {SIDEBAR_COLORS.map((color) => {
                  const active = filters.colorLabels?.includes(color) ?? false
                  return (
                    <button
                      key={color}
                      type="button"
                      onClick={() => applySidebarFilter({ colorLabels: active ? undefined : [color] })}
                      className={`group relative flex min-h-[32px] w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs transition-all duration-150 cursor-pointer select-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${
                        active
                          ? 'bg-primary/10 text-primary font-medium dark:bg-primary/15'
                          : 'text-foreground/80 hover:bg-secondary/70 hover:text-foreground'
                      }`}
                    >
                      <span
                        className="size-2.5 rounded-full shadow-xs ring-1 ring-black/15 dark:ring-white/25 transition-transform group-hover:scale-110 shrink-0"
                        style={{ backgroundColor: color }}
                      />
                      <span className="min-w-0 flex-1 truncate text-left">{copy[color]}</span>
                    </button>
                  )
                })}
              </div>
            </LibrarySidebarSection>
            <LibrarySidebarSection label={copy.ratings} open={ratingsOpen} onToggle={() => toggleSection('localRatings')}>
              <div className="flex items-center justify-between rounded-lg bg-secondary/35 px-2.5 py-1.5 border border-border/40">
                <div className="flex items-center gap-0.5">
                  {Array.from({ length: 5 }, (_, index) => {
                    const rating = index + 1
                    const active = filters.ratingMin === rating && filters.ratingMax === undefined
                    const filled = (filters.ratingMin ?? 0) >= rating
                    return (
                      <Button
                        key={rating}
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        onClick={() => applySidebarFilter(active ? { ratingMin: undefined, ratingMax: undefined } : { ratingMin: rating, ratingMax: undefined })}
                        title={`${rating}+ ${copy.rating}`}
                        aria-label={`${rating}+ ${copy.rating}`}
                        aria-pressed={active}
                        className="size-5 shrink-0 rounded-sm p-0 hover:bg-transparent hover:scale-110"
                      >
                        <Star
                          size={14}
                          fill={filled ? 'currentColor' : 'none'}
                          className={`transition-colors ${filled ? 'text-amber-500 fill-amber-500' : 'text-muted-foreground/50 hover:text-muted-foreground'}`}
                        />
                      </Button>
                    )
                  })}
                </div>
                <Toggle
                  type="button"
                  size="sm"
                  pressed={filters.ratingMin === 0 && filters.ratingMax === 0}
                  onPressedChange={() => applySidebarFilter(filters.ratingMin === 0 && filters.ratingMax === 0 ? { ratingMin: undefined, ratingMax: undefined } : { ratingMin: 0, ratingMax: 0 })}
                  className="h-5 min-w-0 rounded-full bg-muted/60 px-2 text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground data-[state=on]:bg-primary data-[state=on]:font-semibold data-[state=on]:text-primary-foreground data-[state=on]:shadow-xs"
                >
                  {copy.unrated}
                </Toggle>
              </div>
            </LibrarySidebarSection>
          </ScrollArea>
          <div className="mx-2 mt-2.5 shrink-0 rounded-xl border border-border/50 bg-secondary/35 p-1">
            <div className="flex items-center gap-1">
              <StatButton active={!peopleOpen && availability === 'active' && !favoritesOnly && !livePhotoOnly && !videoOnly && collectionIds.length === 0} value={snapshot.assetCount} label={copy.allPhotos} onClick={() => enterBrowseScope('all')} />
              <StatButton active={availability === 'missing'} value={snapshot.missingCount} label={copy.missing} onClick={() => enterBrowseScope('missing')} />
              <StatButton active={availability === 'trashed'} value={snapshot.trashCount} label={copy.inTrash} onClick={() => enterBrowseScope('trashed')} />
            </div>
          </div>
        </aside>
        <main ref={libraryBrowseRef} data-library-browse-region="" data-local-library-import-folder={canImportIntoCurrentView ? folder : undefined} data-file-drop-target={canImportIntoCurrentView ? 'drop' : undefined} className="relative col-start-2 row-start-2 flex min-h-0 min-w-0 flex-col overflow-hidden bg-[color-mix(in_srgb,var(--background)_94%,var(--secondary))]">
          {/* 与云端照片页同一档留白：工具栏下边距收到 4px（原来 py-2 的 8px），
              第一行瓦片紧贴工具栏，不再空出一段底色。inline style 保证结果确定。 */}
          <LibraryToolbar data-local-library-guide="toolbar" style={{ paddingBottom: 4 }}>
            <LibraryTagSearchInput
              className="w-60 max-w-full flex-none"
              value={search}
              onChange={setSearch}
              tagNames={tagNames}
              onTagNamesChange={setTagNames}
              tagOptions={tagSearchOptions}
              placeholder={copy.search}
              tagPlaceholder={copy.searchTagPlaceholder}
              clearLabel={copy.clearSearch}
              removeTagLabel={copy.removeTag}
              tagSectionLabel={copy.tags}
              tagEmptyLabel={copy.searchTagEmpty}
              tagAlreadyLabel={copy.searchTagAlready}
              unknownTagLabel={copy.searchTagUnknown}
              action={<SemanticSearchToggle enabled={semanticSort} ready={semanticSortReadiness.ready} reason={semanticSortReadiness.reason} onChange={setSemanticSort} />}
            />
            {/* 「仅显示带片段」挪进了筛选面板（见 LocalAssetFilters 的 clipsOnly）：它以前只在视频视图
                渲染，会挤掉搜索框（flex-1）的宽度，切视图时整排控件横向抖动。 */}
            <LibraryPaletteFilter
              language={lang}
              value={filters.palette}
              onChange={(palette) => setFilters({ ...filters, palette })}
            />
            <LocalAssetFilters
              copy={copy}
              filters={filters}
              assets={page.items}
              onChange={setFilters}
              onClear={() => setFilters(filters.palette ? { palette: filters.palette } : {})}
              clipsOnly={clipsOnly}
              onClipsOnlyChange={setClipsOnly}
              showClipsOnly={videoOnly}
            />
            <div className="ml-auto flex shrink-0 items-center gap-2">
              <LibraryViewToggle
                value={viewMode}
                onChange={(value) => setViewMode(value as typeof viewMode)}
                options={libraryPhotoViewOptions(lang)}
              />
              <SelectDropdown
                value={sort}
                options={[
                  { value: 'captured', label: copy.captured },
                  { value: 'discovered', label: copy.discovered },
                  { value: 'name', label: copy.name },
                  { value: 'modified', label: copy.modified },
                  { value: 'size', label: copy.size },
                  { value: 'rating', label: copy.rating },
                ]}
                onChange={(value) => setSort(value as typeof sort)}
                className="w-28 shrink-0"
                // 只在这一处把触发器调成与相邻搜索框/筛选同高同底色；SelectDropdown 自身的
                // 默认外观不动，其余三十多处调用照旧（见 triggerClassName 的注释）。
                triggerClassName="h-8 rounded-lg border-input bg-input/40 text-xs hover:bg-muted aria-expanded:bg-muted dark:bg-input/30"
              />
              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={() => setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc')}
                title={sortDirection === 'asc' ? copy.ascending : copy.descending}
                aria-label={sortDirection === 'asc' ? copy.ascending : copy.descending}
                className="size-8 shrink-0 rounded-lg border-input bg-input/40 text-muted-foreground hover:bg-muted hover:text-foreground dark:bg-input/30"
              >
                {sortDirection === 'asc' ? <ArrowUp className="size-3.5" /> : <ArrowDown className="size-3.5" />}
              </Button>
              {/* 右侧信息栏的显示/隐藏：隐藏后浏览区独占整行，给网格腾出宽度。 */}
              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={() => setDetailsVisible(!detailsVisible)}
                title={detailsVisible ? copy.hideDetails : copy.showDetails}
                aria-label={detailsVisible ? copy.hideDetails : copy.showDetails}
                aria-pressed={detailsVisible}
                className="size-8 shrink-0 rounded-lg border-input bg-input/40 text-muted-foreground hover:bg-muted hover:text-foreground dark:bg-input/30"
              >
                {detailsVisible ? <PanelRightClose className="size-3.5" /> : <PanelRightOpen className="size-3.5" />}
              </Button>
            </div>
          </LibraryToolbar>
          {(isSuspended || isRepairRequired) && <div className="border-b px-4 py-2 text-[11px]" style={{ borderColor: 'var(--border)', color: '#b45309', backgroundColor: 'color-mix(in srgb, #f59e0b 10%, var(--card))' }}>{scanLabel(snapshot, copy)}</div>}
          {availability === 'trashed' && <FolderTrashSection entries={trashedFolders} copy={copy} loading={trashedFoldersLoading} busyId={trashFolderBusyId} onRestore={setRestoreFolderTarget} onPermanentDelete={setPermanentFolderTarget} />}
          {/* 以图搜图是一条与目录/筛选并存的查询条件，网格本身看不出「这批结果是拿哪张图搜的」，
              所以状态必须由浏览区明说，并提供唯一的退出按钮。 */}
          {imageSearch && (
            <div className="flex items-center gap-2 border-b px-4 py-1.5 text-[11px]" style={{ borderColor: 'var(--border)', backgroundColor: 'color-mix(in srgb, var(--primary) 8%, var(--card))' }}>
              <ScanSearch size={13} className="shrink-0" />
              <span className="shrink-0">{copy.imageSearchActive}</span>
              <span className="min-w-0 truncate" title={imageSearch.fileName}>{imageSearch.fileName}</span>
              <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium" style={{ backgroundColor: 'color-mix(in srgb, var(--primary) 14%, transparent)', color: 'var(--primary)' }}>{imageSearch.mode === 'phash' ? copy.imageSearchSchemePhash : copy.imageSearchSchemeSemantic}</span>
              <Button type="button" variant="ghost" size="xs" onClick={() => setImageSearch(null)} className="ml-auto shrink-0 text-[11px]">{copy.imageSearchClear}</Button>
            </div>
          )}
          <LocalAssetGrid assets={page.items} folders={currentChildFolders} loading={loading} pending={pagePending} coldPending={coldPending} total={page.total} copy={copy}
            onMarqueeSelection={selectMarqueeAssets} onMarqueeActiveChange={setMarqueeActive} marqueeSelectableIds={selectableAssetIds}
            folderDropTarget={assetDropTargetFolder ?? folderDropTarget}
            folderInteractions={item => ({
              ...folderDropHandlers(item.relativePath),
              draggable: !selectionMode && !folderOperationBusy && !assetFileOperationBusy && !isSuspended && !isRepairRequired,
              onDragStart: event => {
                event.stopPropagation()
                event.dataTransfer.setData(FOLDER_DRAG_TYPE, item.relativePath)
                event.dataTransfer.effectAllowed = 'move'
                setDraggedFolderPath(item.relativePath)
              },
              onDragEnd: () => { setDraggedFolderPath(null); setFolderDropTarget(null); setAssetDropTargetFolder(null) },
            })}
            emptyTitle={availability === 'missing' ? copy.missingEmpty : undefined} emptyHint={availability === 'missing' ? copy.missingEmptyHint : undefined}
            canUpload={isAuthenticated} storageSources={storageSources} storageSourcesLoading={storageSourcesLoading} viewMode={viewMode} pathSegments={currentPathSegments} pathRootCount={currentPathRootSegments.length} pathIsSelection={pathIsSelection} resetKey={`${snapshot.sessionId}:${queryKey}`}
            selectedIds={selectionMode ? [...new Set([...selectedAssetIds, ...existingAssetIds])] : selectedAssetIds} focusedId={selectedAsset?.id} previewId={!peopleOpen && !nearDupOpen ? previewAsset?.id : undefined} directFolderOnly={directFolderOnly} onDirectFolderOnlyChange={setDirectFolderOnly} onSelect={selectGridAsset} onSelectAll={selectAllLoaded} onClearSelection={clearAssetSelection} onOpen={(asset) => { if (asset.availability === 'active') showPreviewAsset(asset) }} onOpenFolder={openFolderFromContent} onOpenFolderPath={pathIsSelection ? openSelectedFileFolder : openFolderFromBreadcrumb}
            onOpenInFileManager={(asset) => void openAssetInFileManager(asset)} onRevealInSidebar={revealAssetFolder} onSearchByImage={searchByImage} imageSearchReason={imageSearchScheme === 'phash' ? undefined : semanticSortReadiness.reason}
            onClipboard={copyAssetToClipboard} onUpload={uploadAsset} onUploadSettings={openUploadSettings} onUploadToStorage={uploadAssetToStorage} onRefreshStorageSources={() => void reloadStorageSources()} onDelete={(asset) => { selectAsset(asset); setDeleteAsset(asset) }} onRename={openRenameAsset} onMove={openMoveAsset} onRestore={restoreAsset}
            onRetryPreview={retryPreview} onRecheckMissing={recheckMissing} onRemoveMissing={(asset) => { selectAsset(asset); setRemoveMissingAsset(asset) }} />
          {selectedCount > 0 && !selectionMode && !marqueeActive && (
            <LocalAssetSelectionToolbar
              copy={copy}
              selectedCount={selectedCount}
              allLoadedSelected={allLoadedSelected}
              busy={batchDeleteBusy || assetFileOperationBusy || uploadPreparing}
              canSelectLoaded={page.items.length > 0}
              canUpload={isAuthenticated && selectedUploadAssets.length > 0 && selectedUploadAssets.length === selectedAssetIds.length}
              canMove={selectedAssets.length > 0 && selectedAssets.length === selectedAssetIds.length && selectedAssets.every((asset) => asset.availability === 'active')}
              canDelete={selectedAssets.length > 0 && selectedAssets.length === selectedAssetIds.length}
              canEdit={selectedCount > 1}
              storageSources={storageSources}
              storageSourcesLoading={storageSourcesLoading}
              onRefreshStorageSources={() => void reloadStorageSources()}
              onUploadSettings={openSelectedUploadSettings}
              onUploadToStorage={uploadSelectedToStorage}
              onToggleSelectLoaded={toggleSelectAllLoaded}
              onMove={openMoveSelectedAssets}
              onDelete={() => setBatchDeleteDialogOpen(true)}
              onEdit={() => setBatchDetailsOpen((open) => !open)}
              onClear={clearAssetSelection}
              onAiEssay={handoffAiEssay}
              canAiEssay={selectedUploadAssets.length > 0}
            />
           )}
          {selectedCount > 1 && batchDetailsOpen && !selectionMode && !marqueeActive && (
            <LocalAssetBatchDetails selectedCount={selectedCount} tags={tags} collections={collections} copy={copy} busy={organizationBusy || assetFileOperationBusy} canMove={selectedAssetIds.every((id) => page.items.find((item) => item.id === id)?.availability === 'active')} onClear={clearAssetSelection} onMove={openMoveSelectedAssets} onUpdate={(update) => void batchUpdateOrganization(update)} floating />
          )}
          <LibraryStatusBar data-local-library-guide="statusbar">
            <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden whitespace-nowrap text-[11px]"><span className={`shrink-0 ${isScanning ? 'animate-pulse' : ''}`} style={{ color: isScanning ? 'var(--primary)' : snapshot.scan.state === 'failed' ? '#b45309' : scanLabel(snapshot, copy) === copy.scanDone ? '#5a8a5f' : 'var(--muted-foreground)' }}>{scanLabel(snapshot, copy)}</span>{loadingRest && <span className="flex shrink-0 items-center gap-1.5" style={{ color: 'var(--muted-foreground)' }}><Loader2 size={11} className="animate-spin" />{copy.loadingAll.replace('{loaded}', page.items.length.toLocaleString()).replace('{total}', page.total.toLocaleString())}</span>}{thumbnailsGenerating && !isScanning && <span className="flex shrink-0 items-center gap-1.5" style={{ color: 'var(--muted-foreground)' }}><Loader2 size={11} className="animate-spin" />{copy.thumbnailsGenerating}</span>}{['running', 'paused'].includes(snapshot.scan.state) && snapshot.scan.lastPath && <span className="min-w-0 flex-1 truncate" style={{ color: 'var(--muted-foreground)' }}>{snapshot.scan.lastPath}</span>}</div>
            {/* 右侧动作区整体成组：`shrink-0` 让整组不被压缩、`whitespace-nowrap` 让组里
                每个按钮的文案都不许断行。这两条以前都没有，于是窗口一窄、左侧状态区之外的
                按钮就被压扁，中文从字符间断成两行，状态栏跟着变高——挤不动左侧状态区时
                应当截断它，而不是让按钮换行。组内 gap-1 取代外层 gap-3：按钮之间的 12px
                对一排六个按钮太宽，省下的宽度正好还给状态文字。 */}
            <div className="flex shrink-0 items-center gap-1 whitespace-nowrap">
            {snapshot.scan.state === 'running' && <><Button variant="ghost" size="xs" disabled={scanBusy} className="h-5 gap-1.5 px-2 text-[10px]" onClick={() => runScanAction('pause')}><Pause size={11} />{copy.pause}</Button><Button variant="ghost" size="xs" disabled={scanBusy} className="h-5 gap-1.5 px-2 text-[10px]" onClick={() => runScanAction('cancel')}><Square size={10} />{copy.cancel}</Button></>}
            {snapshot.scan.state === 'paused' && !isSuspended && !isRepairRequired && <Button variant="ghost" size="xs" disabled={scanBusy} className="h-5 gap-1.5 px-2 text-[10px]" onClick={() => runScanAction('resume')}><Play size={11} />{copy.resume}</Button>}
            {!isSuspended && !isRepairRequired && !['running','paused'].includes(snapshot.scan.state) && <Button variant="ghost" size="xs" disabled={scanBusy} className="h-5 gap-1.5 px-2 text-[10px]" onClick={() => runScanAction('start')}><RefreshCw size={11} />{copy.rescan}</Button>}
            {!isSuspended && !isRepairRequired && <Button variant="ghost" size="xs" disabled={scanBusy} onClick={() => setExtensionsDialogOpen(true)} title={copy.extensions} aria-label={copy.extensions} className="h-5 gap-1.5 px-2 text-[10px]"><Settings2 size={11} />{copy.extensions}</Button>}
            {isAuthenticated && <Button variant="ghost" size="xs" disabled={cloudSyncBusy} onClick={() => void syncCloud()} title={copy.syncCloud} aria-label={copy.syncCloud} className="h-5 gap-1.5 px-2 text-[10px]"><RefreshCw size={11} className={cloudSyncBusy ? 'animate-spin' : undefined} />{cloudSyncBusy ? copy.syncingCloud : copy.syncCloud}</Button>}
            <EmbeddingIndexControl assetCount={snapshot.assetCount} />
            </div>
            <LibraryZoomSlider
              ariaLabel={copy.gridZoom}
              title={copy.gridZoom}
            />
          </LibraryStatusBar>
          {peopleOpen && (
            <div className={previewAsset ? 'hidden' : 'absolute inset-0 z-40 flex flex-col bg-background'}>
              <PeoplePanel
                onClose={() => {
                  setPeopleOpen(false)
                  selectRecognitionSource(null)
                  // 关掉人物视图连它的右栏聚焦与二级详情一起收回，下次进来从一级列表开始。
                  setFocusedPersonId(null)
                  setPeoplePersonId(null)
                }}
                onFocusPersonChange={setFocusedPersonId}
                onSelectSource={selectRecognitionSource}
                openPersonId={peoplePersonId}
                onOpenPersonChange={setPeoplePersonId}
                reloadKey={peopleReloadKey}
                onPersonChanged={bumpPeopleReload}
                onShowInGallery={(personId) => void showPeopleInGallery(personId)}
              />
            </div>
          )}
          {nearDupOpen && (
            // 大图预览属于更低的固定层级，面板打开时若一直盖在上面会把预览挡住：
            // 预览一开就整块隐藏（保持挂载，扫描结果与滚动位置都不丢），关掉预览再显出来。
            <div className={previewAsset ? 'hidden' : 'absolute inset-0 z-40 flex flex-col bg-background'}>
              <NearDuplicatePanel
                onClose={() => setNearDupOpen(false)}
                selectedId={selectedAsset?.id}
                onSelect={selectAsset}
                onOpen={(asset) => { if (asset.availability === 'active') showPreviewAsset(asset) }}
                reloadKey={refreshKey}
                menuProps={{
                  copy,
                  canUpload: isAuthenticated,
                  storageSources,
                  storageSourcesLoading,
                  onOpenInFileManager: (asset) => void openAssetInFileManager(asset),
                  onRevealInSidebar: revealAssetFolder,
                  onSearchByImage: searchByImage,
                  imageSearchReason: imageSearchScheme === 'phash' ? undefined : semanticSortReadiness.reason,
                  onClipboard: copyAssetToClipboard,
                  onUpload: uploadAsset,
                  onUploadSettings: openUploadSettings,
                  onUploadToStorage: uploadAssetToStorage,
                  onRefreshStorageSources: () => void reloadStorageSources(),
                  onDelete: (asset) => { selectAsset(asset); setDeleteAsset(asset) },
                  onRename: openRenameAsset,
                  onMove: openMoveAsset,
                  onRestore: restoreAsset,
                  onRetryPreview: retryPreview,
                  onRecheckMissing: recheckMissing,
                  onRemoveMissing: (asset) => { selectAsset(asset); setRemoveMissingAsset(asset) },
                }}
              />
            </div>
          )}
          {/* 大图 / 播放器预览渲染在浏览区这一列里：设置选「仅浏览区域」时它按
              `absolute inset-0` 铺满这一块，左右两栏仍看得见（见 LocalLibraryPreview）。 */}
          {previewAsset && <LocalLibraryPreview asset={previewAsset} copy={copy} rootPath={snapshot.rootPath} onClose={() => { setPreviewAsset(null); setPreviewClip(null) }} onOpenSystem={openSystem}
            onClipboard={(asset) => void copyAssetToClipboard(asset)}
            onProperties={(asset) => { selectAsset(asset); setPreviewAsset(null); setPreviewClip(null) }}
            onOpenInFileManager={(asset) => void openAssetInFileManager(asset)}
            hasPrevious={Boolean(previewNeighbors.previous)} hasNext={Boolean(previewNeighbors.next)}
            onEdit={setEditAsset} keysEnabled={!editAsset && !repaintAsset && !deleteAsset}
            onRepaint={setRepaintAsset}
            onDelete={(asset) => { selectAsset(asset); setDeleteAsset(asset) }}
            initialClip={previewClip ? { startMs: previewClip.startMs, endMs: previewClip.endMs, title: previewClip.title } : null}
            onPrevious={() => { setPreviewClip(null); if (previewNeighbors.previous) showPreviewAsset(previewNeighbors.previous) }} onNext={() => { setPreviewClip(null); void previewNext() }}
            /* 裁剪是同一块外壳里的另一个视图：不叠新浮层，切过去外壳不动。 */
            overlay={editAsset ? <LocalImageCropView key={editAsset.id} asset={editAsset} copy={copy} placeholderSrc={editAsset.originalUrl} onClose={() => setEditAsset(null)} onSaved={finishImageEdit} /> : undefined} />}
          {/* AI 改图与大图预览同一层级、同一个定位祖先：占位范围跟着「大图浏览」
              那条设置走，收进模式下面板只盖住这一列，不会突然铺满整个应用窗口。 */}
          {repaintAsset && <LocalAssetRepaint key={repaintAsset.id} asset={repaintAsset} copy={copy} t={t} onClose={() => setRepaintAsset(null)} onDerived={finishRepaint} />}
        </main>

        {/* 信息栏：收起时只把这一列的宽度收到 0（内容右对齐、溢出裁掉），而不是卸载 ——
            宽度过渡因此不会丢面板里的状态，收起过程也不会先跳一下再消失。 */}
        <div
          className="col-start-3 row-start-2 hidden min-h-0 items-stretch justify-end overflow-hidden transition-[width] duration-[220ms] ease-linear xl:flex"
          data-library-resize-source=""
          style={{ width: detailsVisible ? 320 : 0 }}
          aria-hidden={!detailsVisible}
          inert={!detailsVisible}
        >
          {/* 人物视图开着且有聚焦人物时，右栏换成人物信息栏：与资源信息栏同一套壳，
              所以「点开一个东西、右栏出信息」这套手感两块里是同一个；聚焦清掉就退回资源信息。 */}
          {peopleOpen && recognitionSourceId && recognitionSourceLoading ? (
            <LibraryDetailsPanel><div className="flex min-h-40 items-center justify-center gap-2 text-xs text-muted-foreground"><Loader2 className="size-4 animate-spin" />{copy.loading}</div></LibraryDetailsPanel>
          ) : peopleOpen && focusedPersonId && !recognitionSourceId ? (
            <PersonDetails
              personId={focusedPersonId}
              copy={peopleCopy[lang]}
              reloadKey={peopleReloadKey}
              onChanged={bumpPeopleReload}
              onGone={() => {
                setFocusedPersonId(null)
                if (peoplePersonId === focusedPersonId) setPeoplePersonId(null)
                bumpPeopleReload()
              }}
              onOpenGroup={(id) => { selectRecognitionSource(null); setPeoplePersonId(id) }}
              onShowInGallery={showPeopleInGallery}
            />
          ) : (
          <LocalAssetDetails asset={selectedAsset} copy={copy} rootPath={snapshot.rootPath} saving={saving} maintenanceBusy={missingMaintenanceBusy || previewMaintenanceBusy} tags={tags} collections={collections} organizationBusy={organizationBusy} onSave={saveAsset}
            onPreview={(asset) => { if (asset.availability !== 'missing') showPreviewAsset(asset) }} onOpenSystem={openSystem} onMove={openMoveAsset} onDelete={setDeleteAsset} onRestore={restoreAsset}
            onPlayClip={playClipFromDetails}
            onColorsUpdated={applyReanalyzedColors}
            onRetryPreview={retryPreview} onRecheckMissing={recheckMissing} onRemoveMissing={(asset) => setRemoveMissingAsset(asset)} onSetTags={setAssetTags} onCreateTag={createTagFromDetails} onSetCollections={setAssetCollections} onUpload={openUploadSettings} />
          )}
        </div>
      </div>

      {dropTargetFolder !== null && <div className="pointer-events-none absolute inset-3 z-50 flex items-center justify-center rounded-xl border-2 border-dashed bg-background/90 backdrop-blur" style={{ borderColor: 'var(--primary)' }}><div className="text-center"><Upload size={30} className="mx-auto mb-3" style={{ color: 'var(--primary)' }} /><p className="text-sm font-medium">{copy.drop}</p><p className="mt-1 text-xs" style={{ color: 'var(--muted-foreground)' }}>{dropTargetFolder || copy.root}</p></div></div>}
      {organizationEditor && <OrganizationEditorDialog target={organizationEditor} groups={collectionGroups} copy={copy} busy={organizationBusy} onClose={() => setOrganizationEditor(null)} onSubmit={(value) => void saveOrganization(value)} />}
      {organizationDelete && <DeleteOrganizationDialog copy={copy} busy={organizationBusy} title={organizationDelete.kind === 'tag' ? copy.deleteTagTitle : organizationDelete.kind === 'collection' ? copy.deleteCollectionTitle : copy.deleteCollectionGroupTitle} body={organizationDelete.kind === 'tag' ? copy.deleteTagBody : organizationDelete.kind === 'collection' ? copy.deleteCollectionBody : organizationDelete.nonEmpty ? copy.deleteCollectionGroupBody : copy.deleteEmptyCollectionGroupBody} dangerousLabel={organizationDelete.kind === 'group' && organizationDelete.nonEmpty ? copy.deleteGroupContents : copy.confirmPermanent} onClose={() => setOrganizationDelete(null)} onConfirm={() => void deleteOrganization(Boolean(organizationDelete.nonEmpty))} />}
      {pendingCollectionDrop && <AddToCollectionConfirmDialog assetCount={pendingCollectionDrop.assetIds.length} collectionName={collections.find((item) => item.id === pendingCollectionDrop.collectionId)?.name ?? ''} copy={copy} busy={organizationBusy} onConfirm={() => void confirmCollectionDrop()} onClose={() => { if (!organizationBusy) setPendingCollectionDrop(null) }} />}
      {pendingImportPaths && <ImportModeDialog copy={copy} initialMode={pendingImportMode} busy={importBusy} onClose={closeImportModeDialog} onConfirm={confirmImportMode} />}
      <MobileTransferDialog key={mobileTransfer.state?.sessionId} transfer={mobileTransfer} copy={copy} folders={folders} librarySessionId={snapshot.sessionId} />
      {removeMissingAsset && <RemoveMissingAssetDialog asset={removeMissingAsset} copy={copy} busy={missingMaintenanceBusy} onClose={() => setRemoveMissingAsset(null)} onConfirm={removeMissingRecord} />}
      <LocalLibraryExtensionsDialog key={`${snapshot.libraryId}:${snapshot.sessionId}`} libraryId={snapshot.libraryId} sessionId={snapshot.sessionId} open={extensionsDialogOpen} copy={copy} onClose={() => setExtensionsDialogOpen(false)} onChanged={() => { refreshAssets(); void refreshSnapshot() }} />
      {sidebarDialogOpen && <LocalLibrarySidebarDialog copy={copy} facePlugin={facePlugin} onClose={() => setSidebarDialogOpen(false)} />}
      {deleteAsset && <DeleteAssetDialog asset={deleteAsset} copy={copy} busy={deleteBusy} onClose={() => setDeleteAsset(null)} onTrash={trashSelected} onRestore={() => void restoreAsset(deleteAsset)} onPermanent={permanentlyDelete} onDeleteCloud={deleteCloud} onDeleteCloudAndLocal={deleteCloudAndLocal} />}
      <DeleteAssetsDialog
        open={batchDeleteDialogOpen}
        availability={availability}
        selectedCount={selectedCount}
        uploadedCount={selectedUploadedCount}
        folderBatchCount={selectedFolderBatchCount}
        busy={batchDeleteBusy}
        copy={copy}
        onClose={() => setBatchDeleteDialogOpen(false)}
        onConfirm={() => void executeBatchDelete()}
      />
      {createFolderParent && <CreateFolderDialog parentName={createFolderParent.name} copy={copy} busy={folderOperationBusy} onClose={() => setCreateFolderParent(null)} onCreate={createFolder} />}
      {organizeFolderTarget && <MoveFolderDialog mode={organizeFolderTarget.mode} relativePath={organizeFolderTarget.target.relativePath} currentName={organizeFolderTarget.target.name} folders={folders} copy={copy} busy={folderOperationBusy} plan={folderMovePlan} initialDestinationParent={organizeFolderTarget.initialDestinationParent} onClose={() => { setFolderMovePlan(undefined); setOrganizeFolderTarget(null) }} onConfirm={organizeFolder} onExecute={() => void executeFolderMovePlan()} />}
      {assetFileOperation && <AssetFileOperationDialog mode={assetFileOperation.mode} asset={assetFileOperation.mode === 'rename' ? assetFileOperation.asset : undefined} selectedCount={assetFileOperation.mode === 'move' ? assetFileOperation.assetIds.length : 1} folders={folders} copy={copy} busy={assetFileOperationBusy} onClose={() => setAssetFileOperation(null)} onRename={renameAsset} onMove={moveAssets} />}
      {assetMoveConflict && <AssetMoveConflictDialog plan={assetMoveConflict.plan} copy={copy} busy={assetFileOperationBusy} onClose={() => { setAssetMoveConflict(null); setAssetFileOperation(null) }} onConfirm={(policy) => void resolveAssetMoveConflict(policy)} />}
      {propertiesFolder && <FolderPropertiesDialog copy={copy} properties={folderProperties} loading={folderPropertiesLoading} onClose={() => setPropertiesFolder(null)} />}
      {deleteFolderTarget && <DeleteFolderDialog name={deleteFolderTarget.name} copy={copy} preview={folderDeletionPreview} loading={folderDeletionPreviewLoading} error={folderDeletionPreviewError} busy={folderOperationBusy} onClose={() => setDeleteFolderTarget(null)} onTrash={() => void finishActiveFolderRemoval(false)} onPermanent={() => void finishActiveFolderRemoval(true)} />}
      {restoreFolderTarget && <RestoreFolderDialog entry={restoreFolderTarget} folders={folders} copy={copy} busy={trashFolderBusyId === restoreFolderTarget.id} onClose={() => setRestoreFolderTarget(null)} onConfirm={restoreFolderBatch} />}
      {permanentFolderTarget && <PermanentDeleteFolderDialog entry={permanentFolderTarget} copy={copy} busy={trashFolderBusyId === permanentFolderTarget.id} onClose={() => setPermanentFolderTarget(null)} onConfirm={permanentlyDeleteFolderBatch} />}
      {uploadSettingsAsset && <ImageUploadSettingsModal isOpen onClose={() => setUploadSettingsAsset(null)} onConfirm={confirmUploadSettings} pendingCount={1} t={t} initialSettings={quickUploadSettings} confirmLabel={copy.uploadNow} />}
      {batchUploadSettingsOpen && <ImageUploadSettingsModal isOpen onClose={() => setBatchUploadSettingsOpen(false)} onConfirm={confirmSelectedUploadSettings} pendingCount={selectedUploadAssets.length} t={t} initialSettings={quickUploadSettings} confirmLabel={copy.uploadNow} />}
      {guideOpen && <LocalLibraryGuide copy={copy} onClose={closeGuide} />}
    </div>
  )
}
