import type { EmbeddingIndexStatus, EmbeddingModelsStatus } from '@/../bindings/mo-gallery-desktop/local_library/models'

export type ScanState = 'idle' | 'running' | 'paused' | 'cancelled' | 'completed' | 'failed' | 'suspended'
export type AssetAvailability = 'active' | 'missing' | 'trashed'
export type AssetUploadStatus = 'not-uploaded' | 'uploaded' | 'pending-registration' | 'failed'
export type AssetSort = 'captured' | 'discovered' | 'name' | 'modified' | 'size' | 'rating'
export type AssetSortDirection = 'asc' | 'desc'

export type LocalLibraryImportMode = 'copy' | 'move'

/** 从未确认过弹窗选择时的内置回退方式，需与后端 DefaultImportMode 保持一致。 */
export const DEFAULT_IMPORT_MODE: LocalLibraryImportMode = 'copy'

export interface LocalLibraryPreferences {
  /** 最近一次在弹窗中确认的方式，也是「每次询问」关闭时实际执行的方式。 */
  importMode?: LocalLibraryImportMode
  /**
   * 「每次询问」开关。undefined 与 true 同义：全新配置没有该字段时应当询问；
   * 旧配置只存了 importMode，视为用户已经确认过，不再询问。
   */
  askEveryTime?: boolean
}

/** 本次导入前是否需要弹窗选择导入方式。 */
export function shouldAskImportMode(preferences: LocalLibraryPreferences): boolean {
  if (preferences.askEveryTime !== undefined) return preferences.askEveryTime
  return !preferences.importMode
}

/** 「每次询问」关闭时实际使用的导入方式。 */
export function effectiveImportMode(preferences: LocalLibraryPreferences): LocalLibraryImportMode {
  return preferences.importMode ?? DEFAULT_IMPORT_MODE
}

export interface LocalLibraryError {
  code: string
  message: string
  details?: Record<string, unknown>
}

export interface RecentLibrary {
  libraryId: string
  name: string
  path: string
  lastOpenedAt?: string
  available: boolean
  reason?: string
}

export interface ScanStatus {
  state: ScanState | string
  phase?: 'discovering' | 'indexing' | 'live-photo' | 'reconciling' | 'thumbnails' | string
  /** Progress for the current phase; total is absent until it is known. */
  current: number
  total?: number
  thumbnailCurrent?: number
  thumbnailTotal?: number
  lastPath?: string
  error?: string
  startedAt?: string
  finishedAt?: string
}

export interface LibrarySnapshot {
  sessionId: string
  libraryId: string
  name: string
  rootPath: string
  state: string
  assetCount: number
  missingCount: number
  trashCount: number
  scan: ScanStatus
}

export type BackupKind = 'daily' | 'upgrade' | 'manual' | 'pre-restore'

export interface BackupInfo {
  id: string
  kind: BackupKind | string
  createdAt: string
  sizeBytes: number
  appVersion?: string
  schemaVersion?: number
  assetCount?: number
  note?: string
}

export interface BackupOverview {
  libraryName: string
  libraryRoot: string
  backups: BackupInfo[]
}

export interface EntryState {
  active: boolean
  recent: RecentLibrary[]
  snapshot?: LibrarySnapshot
  upgrade?: LibraryUpgradeInfo
}

export interface LibraryUpgradeInfo {
  rootPath: string
  currentVersion: number
  targetVersion: number
  required: boolean
}

export interface FolderItem {
  id: string
  parentId?: string
  relativePath: string
  name: string
  assetCount: number
  /** 只表示这一行自己被标记了排除，不含从父级继承来的排除状态（用 ancestorFolderPaths 推导）。 */
  excluded?: boolean
}

export interface FolderProperties {
  relativePath: string
  absolutePath: string
  name: string
  fileCount: number
  byteSize: number
  modifiedAt: string
  isRoot: boolean
}

export interface FolderDeletionPreview {
  relativePath: string
  name: string
  managedAssetCount: number
  otherFileCount: number
  directoryCount: number
  totalBytes: number
}

export interface FolderTrashEntry {
  id: string
  originalPath: string
  name: string
  managedAssetCount: number
  otherFileCount: number
  directoryCount: number
  totalBytes: number
  trashedAt: string
}

export interface LocalTag {
  id: string
  name: string
  color?: string
  assetCount: number
}

export interface CollectionGroup {
  id: string
  parentId?: string
  name: string
  position: number
}

export interface LocalCollection {
  id: string
  groupId?: string
  name: string
  notes?: string
  position: number
  assetCount: number
}

export interface AssetCollection {
  id: string
  name: string
}

export interface LocalAssetExif {
  cameraMake?: string
  cameraModel?: string
  lensModel?: string
  iso?: number
  aperture?: number
  shutterSeconds?: number
  focalLengthMm?: number
  latitude?: number
  longitude?: number
  /**
   * Go 侧 `image.ExifData.gps` 的形状。
   *
   * 与上面扁平的 `latitude` / `longitude` **并存**，不是二选一：扁平那对是本地界面的
   * 展示字段，`gps` 是交给 Go 上传链路的结构。Go 只认这个嵌套形态，少了它，
   * 本地上传的照片在站点上就没有定位信息（而且不会报错，最难查的那种）。
   */
  gps?: { latitude: number; longitude: number; altitude?: number; dateStamp?: string } | null
}

export interface LocalAsset {
  id: string
  relativePath: string
  fileName: string
  extension: string
  format: string
  mimeType: string
  /** File extension without the dot, e.g. "jpg", "3fr". */
  fileType: string
  /** Derived category: "image" | "video" | "audio" | "file". */
  category: string
  byteSize: number
  modifiedAtNs: number
  durationMs?: number
  width: number
  height: number
  orientation: number
  isAnimated: boolean
  frameCount: number
  isLivePhoto: boolean
  livePhotoVideoMime?: string
  livePhotoVideoUrl?: string
  livePhotoVideoLength?: number
  availability: AssetAvailability | string
  trashEntryId?: string
  trashEntryKind?: 'asset' | 'folder' | string
  previewStatus: string
  previewError?: string
  metadataStatus: string
  dominantColors?: string[]
  displayTitle?: string
  notes?: string
  rating: number
  colorLabel?: string
  isFavorite: boolean
  capturedAt?: string
  exif?: LocalAssetExif
  discoveredAt?: string
  thumbnailUrl: string
  previewUrl: string
  originalUrl: string
  cloudPhotoId?: string
  cloudPath?: string
  cloudThumbPath?: string
  cloudStorageSourceId?: string
  cloudStoragePluginId?: string
  cloudUrlType?: string
  cloudRemoteUpdatedAt?: string
  /** When this asset was linked to its cloud copy (drives the「上传时间」field). */
  cloudLinkedAt?: string
  cloudSyncState?: 'synced' | 'pending' | 'conflict' | 'deleted_remote' | 'error' | string
  cloudSyncError?: string
  uploadStatus: AssetUploadStatus
  isUploaded: boolean
  tags: LocalTag[]
  collections: AssetCollection[]
  /** Number of logical media segments marked on this asset. */
  clipCount?: number
}

export interface AssetPage {
  items: LocalAsset[]
  nextCursor?: string
  total: number
  isComplete: boolean
  scan: ScanStatus
}

/**
 * 一个已登记资源库的概况。桌面端可以同时登记多个库（`local-libraries.json`），但同一时刻
 * 只有一个库是「打开」的；`open` 说的就是这一件事，与「能不能查」无关。
 */
export interface LibraryAssetScope {
  libraryId: string
  name: string
  root: string
  open: boolean
  /** 活跃素材数（不含已丢失 / 回收站）。 */
  assetCount: number
  missingCount?: number
  /** 本次检索在该库命中的总数。 */
  matched: number
  /** 本次检索从该库实际取回的条数。 */
  returned: number
  /** 只有打开着的库才有扫描状态（扫描状态挂在会话上）。 */
  scanState?: string
  /** 非空表示这个库这次没读成（盘不可用、需要升级…），其余库照常。 */
  error?: string
}

/** 跨库检索的一条命中：素材本身 + 它来自哪个库。 */
export interface LibraryAssetHit {
  libraryId: string
  libraryName: string
  libraryOpen: boolean
  asset: LocalAsset
}

export interface LibraryAssetSearchRequest {
  query: AssetQuery
  /** 库 id / 名称 / 根路径；留空表示所有已登记的资源库。 */
  library?: string
  /** 合并后返回的条数上限。 */
  limit?: number
}

export interface LibraryAssetSearchResult {
  libraries: LibraryAssetScope[]
  items: LibraryAssetHit[]
  /** 各库命中数之和（可能大于 items.length）。 */
  total: number
  /** 合并后按 limit 截断过。 */
  truncated: boolean
}

export interface AssetStructuredFilters {
  palette?: import('@mo-gallery/image-pipeline/colors').PaletteFilter
  uploadStatus?: 'all' | 'uploaded' | 'not-uploaded'
  photosOnly?: boolean
  ratingMin?: number
  ratingMax?: number
  colorLabels?: string[]
  formats?: string[]
  previewStatuses?: string[]
  capturedFromMs?: number
  capturedToMs?: number
  discoveredFromMs?: number
  discoveredToMs?: number
  cameraMakes?: string[]
  cameraModels?: string[]
  lensModels?: string[]
  isoMin?: number
  isoMax?: number
  apertureMin?: number
  apertureMax?: number
  focalLengthMin?: number
  focalLengthMax?: number
  orientation?: 'landscape' | 'portrait' | 'square'
  widthMin?: number
  widthMax?: number
  heightMin?: number
  heightMax?: number
  /**
   * 按画面比例筛选（如 `['16:9', '4:3']`，多选为「任一命中」）。
   * 后端把 width/height 折算成比值后带 ±2% 容差匹配，取代旧的宽/高数值区间。
   */
  aspectRatios?: string[]
  /**
   * 按人物分组筛选。被移出该人物（tombstone）的人脸不算命中，
   * 所以同一张照片里另一个人物仍能正常筛出来。
   */
  personId?: string
  /**
   * 取所有「还没起名」的人物分组，是 `personId` 的并按。
   *
   * 每个未命名分组在人物视图里各自待命名（它们是不同的簇，要逐个命名/合并），
   * 但在筛选面板里它们同叫「待命名」、没有可分辨的身份，逐条列出只会是一排一样的按钮，
   * 所以筛选按这一整类来收窄，而不是按某一个分组 id。
   */
  personUnnamed?: boolean
}

/**
 * 语义检索条件，字段与宿主 `local_library.SemanticQuery` 对齐（`text` 与 `assetId`
 * 二选一，其余可选）。
 *
 * `text` 非空时后端自动走「关键词（FTS5）+ 语义向量」的 RRF 融合排序，`search` 那个
 * 关键词通道**不被替换**；语义通道不可用时（插件没装/没启用、模型没下、库里还没有
 * 向量空间）后端静默回落成纯 FTS5 —— 前端拿不到「这一次到底用没用语义」的返回值，
 * 所以界面只能按「开启后会尝试融合、不可用时自动只用关键词」的口径描述。
 *
 * `assetId`（以图搜图）非空时，语义通道的查询向量改由这张图自身现编，`text` 不参与；
 * 这张图不会出现在结果里，而且**不回落**：摘掉语义条件后剩下的是一条不带关键词的全库
 * 列表，看起来像「搜出了一整库」，所以通道不可用时后端直接报错，界面要说明原因。
 * `dim` / `modelId` / `modelVersion` 是向量空间定义，留空即「用当前默认空间」。
 */
export interface SemanticQuery {
  text?: string
  assetId?: string
  dim?: number
  modelId?: string
  modelVersion?: string
}

/**
 * 按感知哈希（pHash）找相似的条件：给一张库内照片的 id，在既有筛选的候选集内按 64 位
 * 指纹的汉明距离升序返回。它是 embedding 以图搜图（`SemanticQuery.assetId`）的轻量替代，
 * 专门命中「同一张图的副本 / 再压缩 / 不同尺寸导出」这类近重复，不需要向量模型与索引。
 * 两者语义不同、互不替代。
 */
export interface PHashSimilarQuery {
  assetId?: string
  /** 允许的最大汉明距离（0 = 后端默认 8，上限 16）。位差越小越像。 */
  threshold?: number
}

export interface AssetQuery extends AssetStructuredFilters {
  cursor?: string
  limit?: number
  /** 按资产标识直接取行（编辑器素材库恢复草稿中的待传项时用）。 */
  ids?: string[]
  folder?: string
  directFolderOnly?: boolean
  search?: string
  /** 语义排序条件；与 `search` 同时非空时后端才做混合排序（见 SemanticQuery）。 */
  semantic?: SemanticQuery
  /** 感知哈希以图搜图条件；与 `semantic.assetId` 互斥（见 PHashSimilarQuery）。 */
  phashSimilar?: PHashSimilarQuery
  availability?: AssetAvailability
  uploadStatus?: 'all' | 'uploaded' | 'not-uploaded'
  favoritesOnly?: boolean
  photosOnly?: boolean
  livePhotoOnly?: boolean
  videoOnly?: boolean
  withClipsOnly?: boolean
  /**
   * 标签筛选，多个标签之间是「并且」。以名字而非 id 表达：搜索框允许直接键入库里
   * 还不存在的标签名（结果自然为空），那种标签没有 id 可传。名字在库内唯一。
   */
  tagNames?: string[]
  collectionIds?: string[]
  sort?: AssetSort
  sortDirection?: AssetSortDirection
}

export const PHOTO_FORMATS = new Set(['jpeg', 'png', 'bmp', 'gif', 'webp', 'tiff', 'heif', 'avif', 'cr2', 'cr3', 'nef', 'arw', 'dng', 'raf', 'rw2', '3fr'])
export const VIDEO_FORMATS = new Set(['mp4', 'mov'])
export const AUDIO_FORMATS = new Set(['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg'])

/** True when the asset is a photo that supports an image preview (vs. a generic file). */
export function isPhotoAsset(asset: Pick<LocalAsset, 'category' | 'format'>): boolean {
  if (asset.category === 'file') return false
  if (asset.category === 'image') return true
  // Fallback for assets reported by an older backend that does not emit category.
  return PHOTO_FORMATS.has(asset.format.toLowerCase())
}

/** True for playable video assets (mp4 / mov). */
export function isVideoAsset(asset: Pick<LocalAsset, 'category' | 'format'>): boolean {
  if (asset.category === 'video') return true
  if (asset.category === 'image' || asset.category === 'audio' || asset.category === 'file') return false
  return VIDEO_FORMATS.has(asset.format.toLowerCase())
}

/** True for playable audio assets (mp3 / m4a / aac / wav / flac / ogg). */
export function isAudioAsset(asset: Pick<LocalAsset, 'category' | 'format'>): boolean {
  if (asset.category === 'audio') return true
  if (asset.category === 'image' || asset.category === 'video' || asset.category === 'file') return false
  return AUDIO_FORMATS.has(asset.format.toLowerCase())
}

/** True for playable media that supports the clip marker (video or audio). */
export function isPlayableAsset(asset: Pick<LocalAsset, 'category' | 'format'>): boolean {
  return isVideoAsset(asset) || isAudioAsset(asset)
}

const EDITABLE_FORMATS = new Set(['jpeg', 'png', 'webp', 'avif'])

/**
 * True for photos the backend can re-encode in their own format. HEIC, TIFF,
 * GIF and RAW are excluded on purpose: the Go toolchain decodes them but has no
 * matching encoder, so rewriting one would leave the file's extension and MIME
 * type lying about its contents. This must stay in sync with
 * editableImageFormat in local_library/image_edit.go.
 */
export function isEditableImageAsset(asset: Pick<LocalAsset, 'category' | 'format'>): boolean {
  if (asset.category === 'video' || asset.category === 'audio' || asset.category === 'file') return false
  return EDITABLE_FORMATS.has(asset.format.toLowerCase())
}

/**
 * Normalized crop rectangle: fractions of the image the rectangle applies to,
 * which is the original after its EXIF orientation and the requested rotation
 * and flips have been applied.
 */
export interface LocalImageCropRect {
  x: number
  y: number
  width: number
  height: number
}

export type LocalImageEditMode = 'overwrite' | 'copy'

export interface LocalImageEditInput {
  assetId: string
  mode: LocalImageEditMode
  /** Clockwise quarter turns: 0, 90, 180 or 270. */
  rotation: number
  /**
   * A clockwise free rotation in degrees on top of the quarter turns, applied
   * about the centre of the frame the quarter turns produced. The backend
   * resamples for it and insets the crop so the corners it opens up are cut
   * away, so leaving it at zero keeps the whole edit on the lossless integer
   * path.
   */
  angleDeg: number
  flipH: boolean
  flipV: boolean
  crop?: LocalImageCropRect
}

/**
 * The refreshed asset identity after a write. modifiedAtNs plus byteSize are
 * what the derivative cache key is derived from, and the URLs already carry the
 * rebuilt key, so the renderer can refresh without a second round trip.
 */
export interface LocalImageEditResult {
  assetId: string
  relativePath: string
  fileName: string
  byteSize: number
  modifiedAtNs: number
  width: number
  height: number
  previewStatus: string
  thumbnailUrl: string
  previewUrl: string
  originalUrl: string
  /** True when a sibling copy was written instead of overwriting the original. */
  created: boolean
}

/**
 * Registers an already-generated image (an AI repaint result) as a derived asset
 * of a library asset: the bytes are written as a new file next to the source and
 * a derivation edge records where it came from.
 *
 * The image is passed as a URL — the host downloads it into a temp file and
 * sniffs the real content type — so the renderer never has to ship bytes over
 * the binding.
 */
export interface RegisterRepaintInput {
  sourceAssetId: string
  /** The source asset's file name; the result is named after it. */
  sourceName: string
  imageUrl: string
  provider?: string
  model?: string
  prompt?: string
  imageSize?: string
}

/** One logical media segment: a database record of mark-in / mark-out points. */
export interface LocalAssetClip {
  id: string
  assetId: string
  title: string
  notes?: string
  startMs: number
  endMs: number
  colorLabel?: string
  rating: number
  createdAt?: string
  updatedAt?: string
  assetFileName?: string
  assetRelativePath?: string
  assetFormat?: string
  assetCategory?: string
  assetDurationMs?: number
  thumbnailUrl?: string
}

export interface LocalClipPage {
  items: LocalAssetClip[]
  nextCursor?: string
  total: number
}

export interface LocalClipQuery {
  assetId?: string
  limit?: number
  cursor?: string
}

export interface LocalClipExportProgress {
  clipId: string
  state: 'started' | 'progress' | 'completed' | 'failed' | 'cancelled' | string
  percent?: number
  outputPath?: string
  error?: string
}

/** ffmpeg 探测与按需下载的状态快照，字段与后端 local_library.FFmpegStatus 对齐。 */
export interface LocalFFmpegStatus {
  available: boolean
  installable: boolean
  state: 'idle' | 'downloading' | 'extracting' | 'verifying' | 'installed' | 'failed' | string
  path?: string
  version?: string
  receivedBytes?: number
  totalBytes?: number
  error?: string
  hint?: string
}

/** Format milliseconds as m:ss or h:mm:ss. Pass showTenths for a trimming-grade timecode. */
export function formatTimecode(ms: number, showTenths = false): string {
  const totalSeconds = Math.max(0, ms / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = Math.floor(totalSeconds % 60)
  const base = hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
    : `${minutes}:${String(seconds).padStart(2, '0')}`
  if (!showTenths) return base
  const tenths = Math.floor((totalSeconds - Math.floor(totalSeconds)) * 10)
  return `${base}.${tenths}`
}

export interface BatchAssetOrganizationUpdate {
  assetIds: string[]
  rating?: number
  colorLabel?: string
  isFavorite?: boolean
  addTagIds?: string[]
  removeTagIds?: string[]
  addCollectionIds?: string[]
  removeCollectionIds?: string[]
}

export interface ImportResult {
  source: string
  destination?: string
  assetId?: string
  status: string
  error?: string
}

export interface AssetOperationResult {
  assetId: string
  status: string
  error?: string
}

export interface AssetMoveResult {
  assetId: string
  source?: string
  destination?: string
  status: 'moved' | 'unchanged' | 'failed' | string
  error?: string
}

export interface AssetQueryToken {
  token: string
  total: number
  expiresAt: string
}

export interface AssetFileOperationItem {
  assetId: string
  source: string
  destination: string
  conflict: boolean
  warning?: string
}

export interface AssetFileOperationPlan {
  id: string
  sessionId: string
  version: number
  kind: string
  destinationFolder: string
  conflictPolicy: 'skip' | 'rename'
  items: AssetFileOperationItem[]
  conflictCount: number
  totalBytes: number
  createdAt: string
}

export interface AssetFileOperationExecution {
  planId: string
  status: 'completed' | 'partial' | string
  results: AssetMoveResult[]
}

export interface FolderFileOperationExecution {
  planId: string
  status: string
  folder: FolderItem
}

export interface FolderFileOperationPlan {
  id: string
  sessionId: string
  version: number
  kind: string
  source: string
  destination: string
  conflictPolicy: 'skip' | 'rename'
  items: Array<{ source: string, destination: string, kind: string, conflict: boolean }>
  managedAssetCount: number
  otherFileCount: number
  directoryCount: number
  totalBytes: number
  conflictCount: number
  createdAt: string
}

export interface AssetMaintenanceResult {
  assetId: string
  status: 'restored' | 'still_missing' | 'removed' | 'failed' | string
  error?: string
}

export interface LocalLibraryEventState {
  state: LibrarySnapshot['state']
  assetCount: number
  missingCount: number
  trashCount: number
  scan: ScanStatus
}

export interface LocalLibraryEvent {
  sessionId: string
  kind: string
  state?: LocalLibraryEventState
  assetId?: string
  previewStatus?: string
  /**
   * 只在 kind = embedding_models_status 时出现：向量模型安装 / 校验进度。
   * 载荷由宿主的 LocalLibraryEvent 下发（Go 侧 json 标签就是 embeddingModels），
   * 所以这里必须原样声明，否则消费方拿不到（事件里有、类型上没有）。
   */
  embeddingModels?: EmbeddingModelsStatus
  /**
   * 只在 kind = embedding_index_status 时出现：语义向量批处理进度（宿主每处理完一张就广播一条，
   * 200ms 节流）。底栏那一段靠它 push 更新 —— 宿主是「先起 goroutine 再返回快照」，发起那一刻
   * 读到的还是空闲态，只看轮询会错过刚进入 running 的那一刻。
   */
  embeddingIndex?: EmbeddingIndexStatus
}

/**
 * NearDuplicateGroup 是一组视觉上几乎相同的照片（pHash 汉明距离聚成一簇）。
 * maxDistance 是簇内任意两张指纹的最大汉明距离，0 表示完全相同。
 */
export interface NearDuplicateGroup {
  assets: LocalAsset[]
  maxDistance: number
}

/**
 * NearDuplicateReport 是一次感知哈希（pHash）近重复扫描的结果。
 * 它与 embedding 语义检索并存、互不替代：不依赖向量模型和索引，只比较 64 位指纹。
 */
export interface NearDuplicateReport {
  groups: NearDuplicateGroup[]
  scanned: number
  threshold: number
  /** 还有多少张已就绪的缩略图等待补算指纹；非 0 表示再跑一次能覆盖更多。 */
  pending: number
}

/**
 * 局域网传输的单条接收记录：手机上传一个文件就对应一条。
 * status 包括 waiting / uploading / importing，以及导入结果 imported / duplicate / failed。
 */
export interface MobileTransferItem {
  id: string
  batchId: string
  name: string
  status: string
  assetId?: string
  destination?: string
  error?: string
  bytes: number
  /** RFC3339，收到这张的时间。 */
  receivedAt: string
  device?: string
}

/** 局域网传输会话：结束接收后二维码失效。 */
export interface MobileTransferState {
  sessionId: string
  librarySessionId: string
  libraryName: string
  pendingCount: number
  active: boolean
  url: string
  port: number
  addresses: string[]
  startedAt: string
  expiresAt: string
  maxBytes: number
  items: MobileTransferItem[]
  /** 当前落点文件夹（相对资源库根），默认「采集箱」。 */
  destination: string
  /** 后端跳过了哪些地址（例如代理虚拟网卡），原样展示给用户。 */
  warnings: string[]
}
