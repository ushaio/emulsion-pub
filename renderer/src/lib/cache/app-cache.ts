import { broadcastDataRevision, bumpDataRevision, type DataRevisionKey } from './data-revision'
import {
  clearPersistentCache,
  getPersistentCache,
  getPersistentCacheSnapshot,
  PERSISTENT_CACHE_TTL_MS,
  setPersistentCache,
  type PersistentCacheResource,
} from './persistent-cache'
import type { Photo } from '@/types/index'
import type * as services from '@/types/service-models'

type OverviewDTO = services.OverviewDTO
export type EquipmentKind = 'camera' | 'lens'
export type EquipmentItem = services.CameraDTO | services.LensDTO
export interface PhotosPageCache {
  filterKey: string
  photos: Photo[]
  total: number
  hasMore: boolean
  page: number
  scrollTop: number
  loaded: boolean
}

export type DesktopCacheDomain =
  | 'overview'
  | 'equipment'
  | 'photos'
  | 'albums'
  | 'tags'
  | 'film-rolls'
  | 'stories'
  | 'friends'
  | 'storage-sources'
  | 'settings'
  | 'local-library'

let overviewCache: OverviewDTO | null = null
let overviewCachedAt = 0
let photosPageCache: PhotosPageCache | null = null
let photosPageCacheGeneration = 0
const equipmentItemsCache: Record<EquipmentKind, EquipmentItem[]> = { camera: [], lens: [] }
const equipmentLoadedCache: Record<EquipmentKind, boolean> = { camera: false, lens: false }
const equipmentCachedAt: Record<EquipmentKind, number> = { camera: 0, lens: 0 }

function equipmentResource(kind: EquipmentKind): PersistentCacheResource {
  return kind === 'camera' ? 'equipment-camera' : 'equipment-lens'
}

function hydrateOverviewCache() {
  if (overviewCache) return
  const cached = getPersistentCache<OverviewDTO>('overview')
  if (!cached) return
  overviewCache = cached.data
  overviewCachedAt = cached.savedAt
}

function hydrateEquipmentCache(kind: EquipmentKind) {
  if (equipmentLoadedCache[kind]) return
  const cached = getPersistentCache<EquipmentItem[]>(equipmentResource(kind))
  if (!cached) return
  equipmentItemsCache[kind] = cached.data
  equipmentLoadedCache[kind] = true
  equipmentCachedAt[kind] = cached.savedAt
}

export function getOverviewCache() {
  hydrateOverviewCache()
  return overviewCache
}

export function isOverviewCacheFresh() {
  hydrateOverviewCache()
  return overviewCache !== null && Date.now() - overviewCachedAt <= PERSISTENT_CACHE_TTL_MS.overview
}

export function setOverviewCache(data: OverviewDTO | null) {
  overviewCache = data
  overviewCachedAt = data === null ? 0 : Date.now()
  if (data === null) clearPersistentCache(['overview'])
  else setPersistentCache('overview', data)
}

export function getEquipmentItemsCache(kind: EquipmentKind) {
  hydrateEquipmentCache(kind)
  return equipmentItemsCache[kind]
}

export function setEquipmentItemsCache(kind: EquipmentKind, items: EquipmentItem[]) {
  equipmentItemsCache[kind] = items
  equipmentLoadedCache[kind] = true
  equipmentCachedAt[kind] = Date.now()
  setPersistentCache(equipmentResource(kind), items)
}

export function isEquipmentCacheLoaded(kind: EquipmentKind) {
  hydrateEquipmentCache(kind)
  return equipmentLoadedCache[kind]
}

export function isEquipmentCacheFresh(kind: EquipmentKind) {
  hydrateEquipmentCache(kind)
  return equipmentLoadedCache[kind]
    && Date.now() - equipmentCachedAt[kind] <= PERSISTENT_CACHE_TTL_MS[equipmentResource(kind)]
}

export function getPhotosPageCache() {
  return photosPageCache
}

export function getPhotosPageCacheGeneration() {
  return photosPageCacheGeneration
}

export function setPhotosPageCache(cache: PhotosPageCache | null, generation = photosPageCacheGeneration) {
  if (generation !== photosPageCacheGeneration) return
  photosPageCache = cache
}

// 数据清理与版本号递增分开：导出的 clearX 保留「清理 + bump」的旧行为，
// 供 CacheTab / OfficialAuthContext 等零散调用；invalidateDesktopCache（以及
// 它上面的 invalidateCloudData 统一入口）改用不 bump 的 *Data 版本，
// 一次失效只在末尾统一 bump 一次，避免同一列表被连续触发两轮重载。
function clearOverviewPageCacheData() {
  overviewCache = null
  overviewCachedAt = 0
  clearPersistentCache(['overview'])
}

export function clearOverviewPageCache() {
  clearOverviewPageCacheData()
  bumpDataRevision('overview')
}

function clearEquipmentCacheData() {
  equipmentItemsCache.camera = []
  equipmentItemsCache.lens = []
  equipmentLoadedCache.camera = false
  equipmentLoadedCache.lens = false
  equipmentCachedAt.camera = 0
  equipmentCachedAt.lens = 0
  clearPersistentCache(['equipment-camera', 'equipment-lens'])
}

export function clearEquipmentCache() {
  clearEquipmentCacheData()
  bumpDataRevision('equipment')
}

function clearCloudLibraryPageCacheData() {
  photosPageCacheGeneration += 1
  photosPageCache = null
}

export function clearCloudLibraryPageCache() {
  clearCloudLibraryPageCacheData()
  bumpDataRevision('photos')
}

export function invalidateDesktopCache(
  domains: DesktopCacheDomain[],
  options: { broadcast?: boolean; extraRevisions?: readonly DataRevisionKey[] } = {},
) {
  const persistentResources: PersistentCacheResource[] = []
  const revisionKeys: DataRevisionKey[] = []
  for (const domain of domains) {
    // overview / equipment / photos 的清理 helper 分为「只清数据」与「清理 + bump」两版。
    // 这里用前者，但域键必须照常记入 —— 否则这三个域的缓存被清掉却没有任何版本号变化，
    // 依赖它们重载的页面永远不会重新拉取（overview 更是在每个写操作失效域清单里）。
    if (domain === 'overview') {
      clearOverviewPageCacheData()
      revisionKeys.push('overview')
    } else if (domain === 'equipment') {
      clearEquipmentCacheData()
      revisionKeys.push('equipment')
    } else if (domain === 'photos') {
      clearCloudLibraryPageCacheData()
      revisionKeys.push('photos')
    } else if (domain === 'storage-sources' || domain === 'settings' || domain === 'local-library') {
      revisionKeys.push(domain)
    } else {
      persistentResources.push(domain)
      revisionKeys.push(domain)
    }
  }
  if (persistentResources.length > 0) {
    clearPersistentCache(persistentResources)
  }
  // 菜单页常驻缓存后不会因重新显示而重新加载，用失效计数通知它们下次显示时重新加载一次。
  // 同一 tick 内一次性 bump 全部键 = 一次渲染，不会让同一列表连续重载两轮。
  const allRevisions = [...revisionKeys, ...(options.extraRevisions ?? [])]
  if (allRevisions.length > 0) {
    const bump = options.broadcast ? broadcastDataRevision : bumpDataRevision
    bump(...allRevisions)
  }
}

// ── 写操作 → 缓存域映射 ──────────────────────────────────────────────
//
// 刻意用「显式规则表」而不是靠方法名前缀猜。旧实现只有
// `^(Create|Update|Delete|Toggle|Batch|Add|Remove|Set|Reorder|Upload)` 一道
// 前缀门禁，凡是以其它动词开头的写操作都被静默跳过 —— 本机侧的
// MoveLocalAssets / RenameLocalAsset / TrashLocalAssets / ImportLocalLibraryFiles /
// ApplyLocalAssetImageEdit / RestoreLocalAsset，以及云端的
// MoveDesktopPluginPhotos / SaveAiImageToAlbum / SaveMessageImageToAlbum /
// SaveMessageImageToLocalLibrary 等，都会把缓存留在脏状态。
//
// 新增写方法时要在这里补规则；开发模式下未命中的写方法会打 console.warn，
// 避免再次出现静默遗漏。

type DomainBundle = readonly DesktopCacheDomain[]

/** 照片及其所属内容的批量变更：影响面最广。 */
const PHOTO_MUTATION_DOMAINS: DomainBundle = ['overview', 'equipment', 'photos', 'albums', 'tags', 'film-rolls', 'stories']
const ALBUM_MUTATION_DOMAINS: DomainBundle = ['overview', 'photos', 'albums']
const FILM_ROLL_MUTATION_DOMAINS: DomainBundle = ['overview', 'photos', 'film-rolls']
const STORY_MUTATION_DOMAINS: DomainBundle = ['overview', 'photos', 'stories']
const FRIEND_MUTATION_DOMAINS: DomainBundle = ['overview', 'friends']
const STORAGE_SOURCE_MUTATION_DOMAINS: DomainBundle = ['overview', 'storage-sources']
const SETTINGS_MUTATION_DOMAINS: DomainBundle = ['overview', 'settings']
/** 博客 / 评论只影响工作台的统计。 */
const TEXT_MUTATION_DOMAINS: DomainBundle = ['overview']
/**
 * 本机资源库的写方法。本地数据不入 persistent-cache（那层以站点+用户为 scope，
 * 离线时本就取不到），所以这里只让 'local-library' 版本号递增，
 * 页面下次显示时重读一次本地 SQLite。
 */
const LOCAL_LIBRARY_MUTATION_DOMAINS: DomainBundle = ['local-library']

const LOCAL_LIBRARY_MUTATION_METHODS: ReadonlySet<string> = new Set([
  // 库本身
  'CreateLocalLibrary', 'InitializeLocalLibrary', 'OpenLocalLibrary', 'UpgradeLocalLibrary',
  'CloseLocalLibrary', 'RemoveRecentLocalLibrary', 'SyncLocalLibraryCloud',
  // 导入 / 素材元数据 / 文件操作
  'ImportLocalLibraryFiles', 'UpdateLocalAsset', 'RenameLocalAsset', 'MoveLocalAssets',
  'ExecuteLocalAssetMovePlan', 'TrashLocalAssets', 'PermanentDeleteLocalAssets', 'RestoreLocalAsset',
  'ApplyLocalAssetImageEdit', 'SetLocalAssetTags', 'BatchUpdateLocalAssetOrganization',
  'BatchUpdateLocalAssetOrganizationByQuery', 'SetLocalAssetCollections',
  'SetLocalAssetCloudLink', 'ClearLocalAssetCloudLink', 'DeleteLocalAssetCloud',
  'DeleteLocalAssetCloudAndLocal', 'SaveMessageImageToLocalLibrary', 'CopyLocalAssetsToClipboard',
  // 标签 / 文件夹 / 收藏夹
  'CreateLocalLibraryTag', 'UpdateLocalLibraryTag', 'DeleteLocalLibraryTag',
  'CreateLocalLibraryFolder', 'MoveLocalLibraryFolder', 'ExecuteLocalLibraryFolderMovePlan',
  'DeleteLocalLibraryFolder', 'PermanentDeleteActiveLocalLibraryFolder',
  'RestoreLocalLibraryFolder', 'PermanentDeleteLocalLibraryFolder',
  'CreateLocalLibraryCollection', 'UpdateLocalLibraryCollection', 'DeleteLocalLibraryCollection',
  'UpdateLocalLibraryCollectionGroup', 'DeleteLocalLibraryCollectionGroup',
  // 片段 / 派生图 / 维护
  'CreateLocalAssetClip', 'UpdateLocalAssetClip', 'DeleteLocalAssetClip',
  'RemoveMissingLocalAssets', 'RecheckMissingLocalAssets', 'RetryLocalAssetPreviews',
  'ReanalyzeLocalAssetColors', 'ReportLocalAssetMediaMetadata',
  'RebuildLocalLibraryThumbnails', 'ClearLocalLibraryPreviewCache',
  // 备份 / 导入偏好 / 扫描
  'CreateLocalLibraryBackup', 'RestoreLocalLibraryBackup', 'DeleteLocalLibraryBackup',
  'SetLocalLibraryImportChoice', 'SetLocalLibraryAskEveryTime',
  'StartLocalLibraryScan', 'PauseLocalLibraryScan', 'ResumeLocalLibraryScan', 'CancelLocalLibraryScan',
  // 交给外部程序打开：用户可能就地改动或删除原文件
  'OpenLocalAssetInDefaultApp', 'OpenLocalAssetInFileManager', 'OpenLocalLibraryFolderInFileManager',
])

/**
 * 确实是写操作，但与本层缓存无关：日志、插件目录、以及草稿 / Zine / 画布项目
 * （后三者由 lib/zine/project/store.ts、lib/design-canvas/project.ts 各自 bump 版本号）。
 * 列在这里只是让下面的开发期"漏规则"提醒保持安静。
 */
const MUTATION_METHODS_WITHOUT_CACHE_IMPACT: ReadonlySet<string> = new Set([
  'ClearLogs', 'OpenLogDir', 'OpenDownloadedUpdate', 'StartUpdateDownload',
  'ImportAgentMCPServers', 'SaveAgentMCPServer', 'CancelAgentMCPTool', 'ClearEditorAiConversation',
  'SaveLocalDraft', 'SaveZineProject', 'SaveZineAssetBlob',
  'SaveDesignCanvasProject', 'SaveDesignCanvasAssetBlob',
  'OpenDesktopStoragePluginLocation', 'OpenDesktopSystemPluginLocation',
])

/** Wails 方法名 → 缓存域，按顺序取首个匹配。 */
const METHOD_MUTATION_RULES: ReadonlyArray<{ match: RegExp; domains: DomainBundle }> = [
  // 名字里没有通用关键字、或影响面比名字更大的写操作：必须显式列出，且排在通用规则之前。
  { match: /^SaveAiImageToAlbum$|^SaveMessageImageToAlbum$/, domains: PHOTO_MUTATION_DOMAINS },
  // 通用族
  { match: /Photo|Upload/, domains: PHOTO_MUTATION_DOMAINS },
  { match: /Album/, domains: ALBUM_MUTATION_DOMAINS },
  { match: /FilmRoll/, domains: FILM_ROLL_MUTATION_DOMAINS },
  { match: /Story/, domains: STORY_MUTATION_DOMAINS },
  { match: /Friend/, domains: FRIEND_MUTATION_DOMAINS },
  { match: /StorageSource/, domains: STORAGE_SOURCE_MUTATION_DOMAINS },
  { match: /Settings/, domains: SETTINGS_MUTATION_DOMAINS },
  { match: /Blog|Comment/, domains: TEXT_MUTATION_DOMAINS },
]

/** 请求路径 → 缓存域，按顺序取首个匹配（服务端契约变更时同步这里）。 */
const PATH_MUTATION_RULES: ReadonlyArray<{ match: RegExp; domains: DomainBundle }> = [
  { match: /\/photos(?:\/|$)|\/upload(?:\/|$)/, domains: PHOTO_MUTATION_DOMAINS },
  { match: /\/albums(?:\/|$)/, domains: ALBUM_MUTATION_DOMAINS },
  { match: /\/film-rolls(?:\/|$)/, domains: FILM_ROLL_MUTATION_DOMAINS },
  { match: /\/stories(?:\/|$)/, domains: STORY_MUTATION_DOMAINS },
  { match: /\/friends(?:\/|$)/, domains: FRIEND_MUTATION_DOMAINS },
  { match: /\/storage-sources(?:\/|$)/, domains: STORAGE_SOURCE_MUTATION_DOMAINS },
  { match: /\/settings(?:\/|$)/, domains: SETTINGS_MUTATION_DOMAINS },
  { match: /\/blogs(?:\/|$)|\/comments(?:\/|$)/, domains: TEXT_MUTATION_DOMAINS },
]

/**
 * 写方法的动词。用它把读方法挡在外面 —— 否则 GetSettings / ListAlbums / GetStories
 * 这类查询会命中下面的关键字规则，每次读取都白白清一次缓存。
 */
const WRITE_METHOD_HINT =
  /^(Create|Update|Delete|Remove|Rename|Move|Trash|Restore|Set|Add|Batch|Toggle|Reorder|Import|Apply|Start|Pause|Resume|Cancel|Rebuild|Clear|Close|Upgrade|Initialize|Sync|Copy|Save|Permanent)/

export function invalidateDesktopCacheForMutation(methodName: string) {
  if (LOCAL_LIBRARY_MUTATION_METHODS.has(methodName)) {
    invalidateDesktopCache([...LOCAL_LIBRARY_MUTATION_DOMAINS])
    return
  }

  const rule = METHOD_MUTATION_RULES.find(candidate => candidate.match.test(methodName))
  if (rule) {
    invalidateDesktopCache([...rule.domains])
    return
  }

  // 读方法不触发失效；写方法没命中规则属于遗漏，开发期出声提醒。
  if (MUTATION_METHODS_WITHOUT_CACHE_IMPACT.has(methodName)) return
  if (import.meta.env.DEV && WRITE_METHOD_HINT.test(methodName)) {
    console.warn(
      `[app-cache] 写方法 ${methodName} 没有对应的缓存失效规则，相关缓存可能变脏。` +
        '请在 METHOD_MUTATION_RULES 或 LOCAL_LIBRARY_MUTATION_METHODS 中补一条。',
    )
  }
}

export function invalidateDesktopCacheForApiRequest(path: string, method = 'GET') {
  const normalizedMethod = method.toUpperCase()
  if (normalizedMethod === 'GET' || normalizedMethod === 'HEAD' || normalizedMethod === 'OPTIONS') return

  const rule = PATH_MUTATION_RULES.find(candidate => candidate.match.test(path))
  if (rule) invalidateDesktopCache([...rule.domains])
}

export function getDesktopCacheSnapshot() {
  const overviewBytes = estimateBytes(getOverviewCache())
  const cameraItems = getEquipmentItemsCache('camera')
  const lensItems = getEquipmentItemsCache('lens')
  const cameraBytes = estimateBytes(cameraItems)
  const lensBytes = estimateBytes(lensItems)
  const photosBytes = estimateBytes(photosPageCache)
  const overviewPageBytes = overviewBytes + cameraBytes + lensBytes
  const persistent = getPersistentCacheSnapshot()

  return {
    overviewLoaded: overviewCache !== null,
    overviewBytes,
    cameraLoaded: equipmentLoadedCache.camera,
    cameraCount: cameraItems.length,
    cameraBytes,
    lensLoaded: equipmentLoadedCache.lens,
    lensCount: lensItems.length,
    lensBytes,
    overviewPageBytes,
    photosLoaded: photosPageCache?.loaded === true,
    photosCount: photosPageCache?.photos.length ?? 0,
    photosBytes,
    persistentResourceCount: persistent.resourceCount,
    persistentBytes: persistent.bytes,
    totalBytes: overviewPageBytes + photosBytes + persistent.bytes,
  }
}

export function clearDesktopRuntimeCache() {
  overviewCache = null
  overviewCachedAt = 0
  equipmentItemsCache.camera = []
  equipmentItemsCache.lens = []
  equipmentLoadedCache.camera = false
  equipmentLoadedCache.lens = false
  equipmentCachedAt.camera = 0
  equipmentCachedAt.lens = 0
  clearCloudLibraryPageCache()
  bumpDataRevision('overview', 'equipment', 'albums', 'tags', 'film-rolls', 'stories', 'friends', 'storage-sources', 'settings', 'local-library')
}

function estimateBytes(value: unknown) {
  if (value === null || value === undefined) return 0
  try {
    return new Blob([JSON.stringify(value)]).size
  } catch {
    return 0
  }
}
