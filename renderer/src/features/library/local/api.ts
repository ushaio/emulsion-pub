import {FindLocalLibraryNearDuplicates, BatchUpdateLocalAssetOrganization, BatchUpdateLocalAssetOrganizationByQuery, ApplyLocalAssetImageEdit, CancelLocalLibraryScan, CloseLocalLibrary, CreateLocalLibraryBackup, CreateLocalLibraryCollection, CreateLocalLibraryTag, CopyLocalAssetsToClipboard, DeleteLocalAssetCloud, DeleteLocalAssetCloudAndLocal, DeleteLocalLibraryBackup, CreateLocalLibrary, CreateLocalLibraryFolder, DeleteLocalLibraryFolder, DeleteLocalLibraryCollection, DeleteLocalLibraryCollectionGroup, DeleteLocalLibraryTag, GetLocalAssetOriginalPaths, GetLocalLibraryEntryState, GetLocalLibraryBackups, GetLocalLibraryFFmpegStatus, GetLocalLibraryFolderProperties, GetLocalLibraryPreferences, GetLocalLibrarySnapshot, ImportLocalLibraryFiles, InitializeLocalLibrary, ListLocalAssets, CreateLocalAssetQueryToken, ListLocalFolders, ListLocalLibraryCollectionGroups, ListLocalLibraryCollections, ListLocalLibraryTags, ListLocalLibraryTrashedFolders, MoveLocalLibraryFolder, PlanLocalLibraryFolderMove, ExecuteLocalLibraryFolderMovePlan, MoveLocalAssets, PlanLocalAssetMove, ExecuteLocalAssetMovePlan, OpenLocalAssetInDefaultApp, OpenLocalAssetInFileManager, OpenLocalLibraryFolderInFileManager, OpenLocalLibrary, CheckLocalLibraryUpgrade, UpgradeLocalLibrary, PauseLocalLibraryScan, PermanentDeleteLocalAssets, PermanentDeleteActiveLocalLibraryFolder, PermanentDeleteLocalLibraryFolder, PreviewLocalLibraryFolderDeletion, RecheckMissingLocalAssets, ReanalyzeLocalAssetColors, ReanalyzeLocalAssetFaces, RebuildLocalLibraryThumbnails, BackfillLocalLibraryEXIF, GetLocalLibraryEXIFBackfillStatus, CancelLocalLibraryEXIFBackfill, RemoveMissingLocalAssets, RetryLocalAssetPreviews, RemoveRecentLocalLibrary, RenameLocalAsset, RestoreLocalAsset, RestoreLocalLibraryBackup, RestoreLocalLibraryFolder, ResumeLocalLibraryScan, RegisterLocalAssetRepaintResult, ListLocalAssetDerivations, SelectLocalLibraryFolder, SelectLocalLibraryImportFiles, SetLocalLibraryAskEveryTime, SetLocalLibraryFolderExcluded, SetLocalLibraryImportChoice, SetLocalAssetCollections, SetLocalAssetTags, StartLocalLibraryScan, TrashLocalAssets, UpdateLocalAsset, UpdateLocalLibraryCollection, UpdateLocalLibraryCollectionGroup, UpdateLocalLibraryTag, SyncLocalLibraryCloud, CreateLocalAssetClip, DeleteLocalAssetClip, DetectLocalLibraryFFmpeg, ExportLocalAssetClip, InstallLocalLibraryFFmpeg, ListLocalAssetClips, ListLocalLibraryClips, ReportLocalAssetMediaMetadata, UpdateLocalAssetClip, SearchLocalLibraryAssets, ListLocalLibraryScopes, FindLocalLibraryAssetsByIDs, StartMobileTransfer, StopMobileTransfer, GetMobileTransferState, SetMobileTransferDestination} from '@/../bindings/mo-gallery-desktop/app'
import * as wailsLocalLibrary from '@/../bindings/mo-gallery-desktop/local_library/models'
import * as wailsModels from '@/../bindings/mo-gallery-desktop/models'
import type {
  AssetMaintenanceResult,
  AssetMoveResult,
  AssetFileOperationPlan,
  FolderFileOperationPlan,
  AssetFileOperationExecution,
  AssetOperationResult,
  AssetPage,
  NearDuplicateGroup,
  NearDuplicateReport,
  LibraryAssetScope,
  LibraryAssetSearchRequest,
  LibraryAssetSearchResult,
  AssetQuery,
  AssetQueryToken,
  AssetUploadStatus,
  BatchAssetOrganizationUpdate,
  BackupInfo,
  BackupOverview,
  EntryState,
  FolderDeletionPreview,
  FolderItem,
  FolderProperties,
  FolderTrashEntry,
  ImportResult,
  LibrarySnapshot,
  LibraryUpgradeInfo,
  LocalImageEditInput,
  LocalImageEditResult,
  RegisterRepaintInput,
  LocalLibraryError,
  LocalLibraryImportMode,
  LocalLibraryPreferences,
  LocalTag,
  LocalCollection,
  CollectionGroup,
  LocalAsset,
  LocalAssetClip,
  LocalClipExportProgress,
  LocalClipPage,
  LocalClipQuery,
  ScanStatus,
  MobileTransferState,
} from './types'

type SnapshotSource = Partial<Omit<LibrarySnapshot, 'scan'>> & { scan?: Partial<wailsLocalLibrary.ScanStatus> }
type BackupSource = Partial<BackupInfo> & { createdAt?: unknown }
type EntryStateSource = {
  active?: unknown
  snapshot?: SnapshotSource
  recent?: Array<Record<string, unknown>>
  upgrade?: Record<string, unknown>
}

function asIsoTime(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (value instanceof Date) return value.toISOString()
  return undefined
}

function normalizeSnapshot(source: SnapshotSource): LibrarySnapshot {
  return {
    sessionId: String(source?.sessionId ?? ''),
    libraryId: String(source?.libraryId ?? ''),
    name: String(source?.name ?? ''),
    rootPath: String(source?.rootPath ?? ''),
    state: String(source?.state ?? 'open'),
    assetCount: Number(source?.assetCount ?? 0),
    missingCount: Number(source?.missingCount ?? 0),
    trashCount: Number(source?.trashCount ?? 0),
    scan: {
      state: String(source?.scan?.state ?? 'idle'),
      phase: source?.scan?.phase ? String(source.scan.phase) : undefined,
      current: Number(source?.scan?.current ?? 0),
      total: source?.scan?.total == null ? undefined : Number(source.scan.total),
      thumbnailCurrent: Number(source?.scan?.thumbnailCurrent ?? 0),
      thumbnailTotal: source?.scan?.thumbnailTotal == null ? undefined : Number(source.scan.thumbnailTotal),
      lastPath: source?.scan?.lastPath || undefined,
      error: source?.scan?.error || undefined,
      startedAt: asIsoTime(source?.scan?.startedAt),
      finishedAt: asIsoTime(source?.scan?.finishedAt),
    },
  }
}

function normalizeBackup(source: BackupSource): BackupInfo {
  const schemaVersion = Number(source?.schemaVersion ?? 0)
  const assetCount = Number(source?.assetCount ?? 0)
  const note = source?.note ? String(source.note) : ''
  return {
    id: String(source?.id ?? ''),
    kind: String(source?.kind ?? ''),
    createdAt: asIsoTime(source?.createdAt) || new Date(0).toISOString(),
    sizeBytes: Number(source?.sizeBytes ?? 0),
    appVersion: source?.appVersion ? String(source.appVersion) : undefined,
    schemaVersion: schemaVersion > 0 ? schemaVersion : undefined,
    assetCount: assetCount > 0 ? assetCount : undefined,
    note: note || undefined,
  }
}

function normalizeUpgradeInfo(source: Record<string, unknown> | undefined): LibraryUpgradeInfo {
  return {
    rootPath: String(source?.rootPath ?? ''),
    currentVersion: Number(source?.currentVersion ?? 0),
    targetVersion: Number(source?.targetVersion ?? 0),
    required: Boolean(source?.required),
  }
}

/**
 * 本地资源库导入偏好。askEveryTime 保持 undefined 语义（后端省略该字段），
 * 交由 shouldAskImportMode 决定是否需要询问，避免把旧配置误判成「每次询问」。
 */
function normalizePreferences(source: { importMode?: string; askEveryTime?: boolean | null } | undefined): LocalLibraryPreferences {
  const importMode = source?.importMode
  return {
    importMode: importMode === 'copy' || importMode === 'move' ? importMode : undefined,
    askEveryTime: typeof source?.askEveryTime === 'boolean' ? source.askEveryTime : undefined,
  }
}

/** 局域网传输会话：后端返回的字段逐个收口，缺字段不往界面里传 undefined 之外的东西。 */
function normalizeMobileTransfer(source: unknown): MobileTransferState {
  const raw = (source ?? {}) as Record<string, unknown>
  const rawItems = Array.isArray(raw.items) ? raw.items : []
  return {
    sessionId: String(raw.sessionId ?? ''),
    librarySessionId: String(raw.librarySessionId ?? ''),
    libraryName: String(raw.libraryName ?? ''),
    pendingCount: Number(raw.pendingCount ?? 0),
    active: Boolean(raw.active),
    url: typeof raw.url === 'string' ? raw.url : '',
    port: Number(raw.port ?? 0),
    addresses: Array.isArray(raw.addresses) ? raw.addresses.map(value => String(value)) : [],
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : '',
    expiresAt: typeof raw.expiresAt === 'string' ? raw.expiresAt : '',
    maxBytes: Number(raw.maxBytes ?? 0),
    destination: typeof raw.destination === 'string' && raw.destination ? raw.destination : '采集箱',
    items: rawItems.map(item => {
      const row = (item ?? {}) as Record<string, unknown>
      return {
        id: String(row.id ?? ''),
        batchId: String(row.batchId ?? ''),
        name: String(row.name ?? ''),
        status: String(row.status ?? 'failed'),
        assetId: row.assetId ? String(row.assetId) : undefined,
        destination: row.destination ? String(row.destination) : undefined,
        error: row.error ? String(row.error) : undefined,
        bytes: Number(row.bytes ?? 0),
        receivedAt: String(row.receivedAt ?? ''),
        device: row.device ? String(row.device) : undefined,
      }
    }),
    warnings: Array.isArray(raw.warnings) ? raw.warnings.map(value => String(value)) : [],
  }
}

function normalizeAssetUploadStatus(value: unknown, cloudPhotoId: unknown): AssetUploadStatus {
  if (value === 'uploaded' || value === 'pending-registration' || value === 'failed' || value === 'not-uploaded') {
    return value
  }
  return cloudPhotoId ? 'uploaded' : 'not-uploaded'
}

/**
 * 从任意错误文本里抠出 Go 侧 AppError 的 {code, message, details}。
 *
 * 直连 Wails 时 error.message 就是那段 JSON；走 Electron IPC 时会包一层
 * `Error invoking remote method 'emulsion:call': Error: {...}`，整段 JSON.parse
 * 会失败，所以再退一步取第一个 `{` 到最后一个 `}` 的子串。
 */
function parseEmbeddedAppError(text: string): Partial<LocalLibraryError> | null {
  const trimmed = text.trim()
  try {
    const parsed = JSON.parse(trimmed) as Partial<LocalLibraryError>
    if (parsed && typeof parsed.message === 'string') return parsed
  } catch {
    // 落到下面的子串解析
  }
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(trimmed.slice(start, end + 1)) as Partial<LocalLibraryError>
      if (parsed && typeof parsed.message === 'string') return parsed
    } catch {
      return null
    }
  }
  return null
}

export function parseLocalLibraryError(error: unknown): LocalLibraryError {
  const fallback = { code: 'UNKNOWN', message: '\u672c\u5730\u8d44\u6e90\u5e93\u64cd\u4f5c\u5931\u8d25' }
  const candidates: unknown[] = [error]
  if (error instanceof Error) candidates.unshift(error.message)
  if (typeof error === 'object' && error && 'message' in error) {
    candidates.unshift((error as { message?: unknown }).message)
  }
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue
    const parsed = parseEmbeddedAppError(candidate)
    if (parsed) {
      return { code: parsed.code || 'UNKNOWN', message: parsed.message as string, details: parsed.details }
    }
    if (candidate.trim()) return { code: 'UNKNOWN', message: candidate }
  }
  return fallback
}

/**
 * 把本地资源库 API 的错误转成可直接展示的文案。
 *
 * Go 侧的 AppError 会把 code/message/details 一起序列化成 JSON 交给前端，直接把
 * error.message toast 出来就会看到 `{"code":"NO_ACTIVE_LIBRARY","message":"..."}` 这种原文。
 * 这里统一走 parseLocalLibraryError 取出其中的 message。
 */
export function formatLibraryError(error: unknown): string {
  return parseLocalLibraryError(error).message
}

/**
 * 把 Wails 返回的 AssetDTO（class 实例）摊成前端用的 LocalAsset：数字字段兜底、可选字段
 * 用 undefined、EXIF / 标签 / 集合逐项收敛。单库 `listAssets` 与跨库 `searchAcrossLibraries`
 * 共用这一份，避免两处映射各自漂移。
 */
function normalizeAsset(item: wailsLocalLibrary.AssetDTO): LocalAsset {
  return {
    ...(item as unknown as LocalAsset),
    id: String(item.id),
    byteSize: Number(item.byteSize ?? 0),
    category: String(item.category ?? 'file'),
    modifiedAtNs: Number(item.modifiedAtNs ?? 0),
    durationMs: Number(item.durationMs ?? 0) || undefined,
    width: Number(item.width ?? 0),
    height: Number(item.height ?? 0),
    orientation: Number(item.orientation ?? 1),
    isAnimated: Boolean(item.isAnimated),
    isLivePhoto: Boolean(item.isLivePhoto),
    livePhotoVideoMime: item.livePhotoVideoMime || undefined,
    livePhotoVideoUrl: item.livePhotoVideoUrl || undefined,
    livePhotoVideoLength: Number(item.livePhotoVideoLength ?? 0) || undefined,
    trashEntryId: item.trashEntryId || undefined,
    trashEntryKind: item.trashEntryKind || undefined,
    cloudPhotoId: item.cloudPhotoId || undefined,
    cloudPath: item.cloudPath || undefined,
    cloudThumbPath: item.cloudThumbPath || undefined,
    cloudStorageSourceId: item.cloudStorageSourceId || undefined,
    cloudStoragePluginId: item.cloudStoragePluginId || undefined,
    cloudUrlType: item.cloudUrlType || undefined,
    cloudRemoteUpdatedAt: asIsoTime(item.cloudRemoteUpdatedAt),
    cloudLinkedAt: asIsoTime(item.cloudLinkedAt),
    cloudSyncState: item.cloudSyncState || undefined,
    cloudSyncError: item.cloudSyncError || undefined,
    uploadStatus: normalizeAssetUploadStatus(item.uploadStatus, item.cloudPhotoId),
    isUploaded: Boolean(item.isUploaded || item.cloudPhotoId),
    previewError: item.previewError || undefined,
    /**
     * 相机参数与 GPS 分成两个形状，是因为它们喂给的是**两个不同的消费者**：
     *
     * - 上半截是本地资源库自己的展示模型（`LocalAssetExif`，扁平的快门秒数 / 焦距毫米），
     *   界面上的 EXIF 面板与 AI 工具按它读。
     * - 下半截 `gps` 是 **Go 侧 `image.ExifData` 的形状**，上传时原样透传给 Wails
     *   `addTasks` → `UploadFile`。Go 那边只认嵌套的 `gps: { latitude, longitude }`，
     *   平的 `latitude` 它读不到 —— 那会让本地上传的照片在站点上一律没有 GPS。
     *
     * 两个都要给：漏掉 `gps` 不会报错，只是定位信息静悄悄地丢在上传路上。
     */
    exif: item.exif ? {
      cameraMake: item.exif.cameraMake || undefined,
      cameraModel: item.exif.cameraModel || undefined,
      lensModel: item.exif.lensModel || undefined,
      iso: item.exif.iso == null ? undefined : Number(item.exif.iso),
      aperture: item.exif.aperture == null ? undefined : Number(item.exif.aperture),
      shutterSeconds: item.exif.shutterSeconds == null ? undefined : Number(item.exif.shutterSeconds),
      focalLengthMm: item.exif.focalLengthMm == null ? undefined : Number(item.exif.focalLengthMm),
      latitude: item.exif.latitude == null ? undefined : Number(item.exif.latitude),
      longitude: item.exif.longitude == null ? undefined : Number(item.exif.longitude),
      ...(item.exif.latitude != null && item.exif.longitude != null
        ? { gps: { latitude: Number(item.exif.latitude), longitude: Number(item.exif.longitude) } }
        : {}),
    } : undefined,
    tags: Array.isArray(item.tags) ? item.tags.map((tag) => ({
      id: String(tag.id ?? ''), name: String(tag.name ?? ''), color: tag.color ? String(tag.color) : undefined, assetCount: Number(tag.assetCount ?? 0),
    })) : [],
    collections: Array.isArray(item.collections) ? item.collections.map((collection) => ({
      id: String(collection.id ?? ''), name: String(collection.name ?? ''),
    })) : [],
    rating: Number(item.rating ?? 0),
    frameCount: Number(item.frameCount ?? 1),
    clipCount: Number(item.clipCount ?? 0) || undefined,
    capturedAt: asIsoTime(item.capturedAt),
    discoveredAt: asIsoTime(item.discoveredAt),
  }
}

export const localLibraryApi = {
  async entryState(): Promise<EntryState> {
    const source = await GetLocalLibraryEntryState() as EntryStateSource
    return {
      active: Boolean(source?.active),
      snapshot: source?.snapshot ? normalizeSnapshot(source.snapshot) : undefined,
      upgrade: source?.upgrade ? normalizeUpgradeInfo(source.upgrade) : undefined,
      recent: Array.isArray(source?.recent) ? source.recent.map((item) => ({
        libraryId: String(item?.libraryId ?? ''),
        name: String(item?.name ?? ''),
        path: String(item?.path ?? ''),
        lastOpenedAt: asIsoTime(item?.lastOpenedAt),
        available: Boolean(item?.available),
        reason: typeof item?.reason === 'string' ? item.reason : undefined,
      })) : [],
    }
  },
  async snapshot() { return normalizeSnapshot(await GetLocalLibrarySnapshot()) },
  async syncCloud() {
    const source = await SyncLocalLibraryCloud()
    return {
      cursor: source?.cursor || '',
      lastSuccessAt: asIsoTime(source?.lastSuccessAt),
    }
  },
  async backups(): Promise<BackupOverview> {
    const source = await GetLocalLibraryBackups()
    return {
      libraryName: String(source?.libraryName ?? ''),
      libraryRoot: String(source?.libraryRoot ?? ''),
      backups: (source?.backups || []).map(normalizeBackup),
    }
  },
  createBackup: async () => normalizeBackup(await CreateLocalLibraryBackup()),
  deleteBackup: async (id: string) => { await DeleteLocalLibraryBackup(id) },
  restoreBackup: async (id: string) => normalizeSnapshot(await RestoreLocalLibraryBackup(id)),
  selectFolder: (title: string) => SelectLocalLibraryFolder(title),
  selectImportFiles: () => SelectLocalLibraryImportFiles(),
  async preferences(): Promise<LocalLibraryPreferences> {
    return normalizePreferences(await GetLocalLibraryPreferences())
  },
  /** 设置页「每次询问」开关。 */
  async setAskEveryTime(askEveryTime: boolean): Promise<LocalLibraryPreferences> {
    return normalizePreferences(await SetLocalLibraryAskEveryTime(askEveryTime))
  },
  /**
   * 导入弹窗确认。askEveryTime 即「每次询问」开关状态，等于「不再询问」复选框取反：
   * 勾选复选框传 false，开关随之关闭。
   */
  async setImportChoice(importMode: LocalLibraryImportMode, askEveryTime: boolean): Promise<LocalLibraryPreferences> {
    return normalizePreferences(await SetLocalLibraryImportChoice(importMode, askEveryTime))
  },
  async create(root: string, name: string) { return normalizeSnapshot(await CreateLocalLibrary(root, name)) },
  async initialize(root: string, name: string) { return normalizeSnapshot(await InitializeLocalLibrary(root, name)) },
  async open(root: string) { return normalizeSnapshot(await OpenLocalLibrary(root)) },
  async checkUpgrade(root: string): Promise<LibraryUpgradeInfo> {
    return normalizeUpgradeInfo(await CheckLocalLibraryUpgrade(root) as Record<string, unknown>)
  },
  async upgrade(root: string): Promise<LibraryUpgradeInfo> {
    return normalizeUpgradeInfo(await UpgradeLocalLibrary(root) as Record<string, unknown>)
  },
  close: () => CloseLocalLibrary(),
  removeRecent: (root: string) => RemoveRecentLocalLibrary(root),
  async listAssets(query: AssetQuery): Promise<AssetPage> {
    const source = await ListLocalAssets(query)
    return {
      items: Array.isArray(source?.items) ? source.items.map(normalizeAsset) : [],
      nextCursor: source?.nextCursor || undefined,
      total: Number(source?.total ?? 0),
      isComplete: Boolean(source?.isComplete),
      scan: normalizeSnapshot({ scan: source?.scan }).scan,
    }
  },
  /**
   * 跨资源库的只读检索：一次查询所有已登记的资源库（或 `library` 指定的那一个），
   * 不切换用户当前打开的库。AI 对话的 library_search_assets 工具走这条路。
   */
  /**
   * 按素材 id 在**所有已登记的资源库**里找（不要求库是打开着的）。
   * `photos_context` 用它兜底：对话里拿到的 id 可能属于另一个没打开的库。
   */
  async findAssetsByIds(ids: string[]): Promise<LibraryAssetSearchResult> {
    if (ids.length === 0) return { libraries: [], items: [], total: 0, truncated: false }
    const source = await FindLocalLibraryAssetsByIDs(ids)
    return {
      libraries: Array.isArray(source?.libraries) ? source.libraries.map((scope) => ({
        libraryId: String(scope.libraryId ?? ''),
        name: String(scope.name ?? ''),
        root: String(scope.root ?? ''),
        open: Boolean(scope.open),
        assetCount: Number(scope.assetCount ?? 0),
        missingCount: Number(scope.missingCount ?? 0) || undefined,
        matched: Number(scope.matched ?? 0),
        returned: Number(scope.returned ?? 0),
        scanState: scope.scanState || undefined,
        error: scope.error || undefined,
      })) : [],
      items: Array.isArray(source?.items) ? source.items.map((hit) => ({
        libraryId: String(hit.libraryId ?? ''),
        libraryName: String(hit.libraryName ?? ''),
        libraryOpen: Boolean(hit.libraryOpen),
        asset: normalizeAsset(hit.asset),
      })) : [],
      total: Number(source?.total ?? 0),
      truncated: Boolean(source?.truncated),
    }
  },
  /**
   * 感知哈希（pHash）近重复检测：返回当前打开资源库里视觉上几乎相同的照片分组。
   * 它和 embedding 语义检索并存、互不替代——不依赖向量模型与索引，只比较 64 位指纹。
   * threshold 为 0 时后端用默认值（8）。
   */
  async findNearDuplicates(threshold?: number): Promise<NearDuplicateReport> {
    const source = await FindLocalLibraryNearDuplicates(threshold ?? 0)
    return {
      groups: Array.isArray(source?.groups) ? source.groups.map((group) => ({
        maxDistance: Number(group.maxDistance ?? 0),
        assets: Array.isArray(group.assets) ? group.assets.map((asset) => normalizeAsset(asset)) : [],
      })) : [],
      scanned: Number(source?.scanned ?? 0),
      threshold: Number(source?.threshold ?? 0),
      pending: Number(source?.pending ?? 0),
    }
  },
  async searchAcrossLibraries(request: LibraryAssetSearchRequest): Promise<LibraryAssetSearchResult> {
    const source = await SearchLocalLibraryAssets(request as unknown as wailsLocalLibrary.LibraryAssetSearchRequest)
    return {
      libraries: Array.isArray(source?.libraries) ? source.libraries.map((scope) => ({
        libraryId: String(scope.libraryId ?? ''),
        name: String(scope.name ?? ''),
        root: String(scope.root ?? ''),
        open: Boolean(scope.open),
        assetCount: Number(scope.assetCount ?? 0),
        missingCount: Number(scope.missingCount ?? 0) || undefined,
        matched: Number(scope.matched ?? 0),
        returned: Number(scope.returned ?? 0),
        scanState: scope.scanState || undefined,
        error: scope.error || undefined,
      })) : [],
      items: Array.isArray(source?.items) ? source.items.map((hit) => ({
        libraryId: String(hit.libraryId ?? ''),
        libraryName: String(hit.libraryName ?? ''),
        libraryOpen: Boolean(hit.libraryOpen),
        asset: normalizeAsset(hit.asset),
      })) : [],
      total: Number(source?.total ?? 0),
      truncated: Boolean(source?.truncated),
    }
  },
  /** 每个已登记资源库的概况（名称 / 根路径 / 素材数 / 是否当前打开）。不切换当前库。 */
  async libraryScopes(): Promise<LibraryAssetScope[]> {
    const source = await ListLocalLibraryScopes()
    return (Array.isArray(source) ? source : []).map((scope) => ({
      libraryId: String(scope.libraryId ?? ''),
      name: String(scope.name ?? ''),
      root: String(scope.root ?? ''),
      open: Boolean(scope.open),
      assetCount: Number(scope.assetCount ?? 0),
      missingCount: Number(scope.missingCount ?? 0) || undefined,
      matched: Number(scope.matched ?? 0),
      returned: Number(scope.returned ?? 0),
      scanState: scope.scanState || undefined,
      error: scope.error || undefined,
    }))
  },
  batchUpdateAssetOrganization: (update: BatchAssetOrganizationUpdate) => BatchUpdateLocalAssetOrganization(update),
  async createAssetQueryToken(query: AssetQuery): Promise<AssetQueryToken> {
    const source = await CreateLocalAssetQueryToken(query)
    return { token: String(source.token), total: Number(source.total ?? 0), expiresAt: asIsoTime(source.expiresAt) ?? '' }
  },
  batchUpdateAssetOrganizationByQuery: (token: string, update: Omit<BatchAssetOrganizationUpdate, 'assetIds'>) => BatchUpdateLocalAssetOrganizationByQuery(token, { assetIds: [], ...update }),
  async planAssetMove(sessionId: string, assetIds: string[], destinationFolder: string, conflictPolicy: 'skip' | 'rename' = 'skip'): Promise<AssetFileOperationPlan> {
    const source = await PlanLocalAssetMove(sessionId, assetIds, destinationFolder, conflictPolicy)
    return { ...source, conflictPolicy: source?.conflictPolicy === 'rename' ? 'rename' : 'skip', createdAt: asIsoTime(source?.createdAt) ?? '' }
  },
  executeAssetMovePlan: (sessionId: string, planId: string): Promise<AssetFileOperationExecution> => ExecuteLocalAssetMovePlan(sessionId, planId),
  async listTags(): Promise<LocalTag[]> {
    const source = await ListLocalLibraryTags()
    return (source || []).map((item) => ({ id: String(item.id), name: String(item.name), color: item.color || undefined, assetCount: Number(item.assetCount ?? 0) }))
  },
  async createTag(name: string, color = ''): Promise<LocalTag> {
    const item = await CreateLocalLibraryTag(name, color)
    return { id: String(item.id), name: String(item.name), color: item.color || undefined, assetCount: Number(item.assetCount ?? 0) }
  },
  async updateTag(id: string, name: string, color = ''): Promise<LocalTag> {
    const item = await UpdateLocalLibraryTag(id, name, color)
    return { id: String(item.id), name: String(item.name), color: item.color || undefined, assetCount: Number(item.assetCount ?? 0) }
  },
  deleteTag: (id: string) => DeleteLocalLibraryTag(id),
  setAssetTags: (id: string, tagIds: string[]) => SetLocalAssetTags(id, tagIds),
  async listCollectionGroups(): Promise<CollectionGroup[]> {
    const source = await ListLocalLibraryCollectionGroups()
    return (source || []).map((item) => ({ id: String(item.id), parentId: item.parentId || undefined, name: String(item.name), position: Number(item.position ?? 0) }))
  },
  async updateCollectionGroup(id: string, parentId: string | undefined, name: string, position: number): Promise<CollectionGroup> {
    const item = await UpdateLocalLibraryCollectionGroup(id, parentId || null, name, position)
    return { id: String(item.id), parentId: item.parentId || undefined, name: String(item.name), position: Number(item.position ?? 0) }
  },
  deleteCollectionGroup: (id: string, deleteContents: boolean) => DeleteLocalLibraryCollectionGroup(id, deleteContents),
  async listCollections(): Promise<LocalCollection[]> {
    const source = await ListLocalLibraryCollections()
    return (source || []).map((item) => ({ id: String(item.id), groupId: item.groupId || undefined, name: String(item.name), notes: item.notes || undefined, position: Number(item.position ?? 0), assetCount: Number(item.assetCount ?? 0) }))
  },
  async createCollection(groupId: string | undefined, name: string, notes = ''): Promise<LocalCollection> {
    const item = await CreateLocalLibraryCollection(groupId || null, name, notes)
    return { id: String(item.id), groupId: item.groupId || undefined, name: String(item.name), notes: item.notes || undefined, position: Number(item.position ?? 0), assetCount: Number(item.assetCount ?? 0) }
  },
  async updateCollection(id: string, groupId: string | undefined, name: string, notes: string, position: number): Promise<LocalCollection> {
    const item = await UpdateLocalLibraryCollection(id, groupId || null, name, notes, position)
    return { id: String(item.id), groupId: item.groupId || undefined, name: String(item.name), notes: item.notes || undefined, position: Number(item.position ?? 0), assetCount: Number(item.assetCount ?? 0) }
  },
  deleteCollection: (id: string) => DeleteLocalLibraryCollection(id),
  setAssetCollections: (id: string, collectionIds: string[]) => SetLocalAssetCollections(id, collectionIds),
  async listFolders(): Promise<FolderItem[]> {
    await GetLocalLibraryEntryState()
    const source = await ListLocalFolders()
    return (source || []).map((item) => ({
      id: String(item.id),
      parentId: item.parentId || undefined,
      relativePath: String(item.relativePath ?? ''),
      name: String(item.name ?? ''),
      assetCount: Number(item.assetCount ?? 0),
      excluded: Boolean(item.excluded),
    }))
  },
  async createFolder(parentRelative: string, name: string): Promise<FolderItem> {
    const item = await CreateLocalLibraryFolder(parentRelative, name)
    return {
      id: String(item.id),
      parentId: item.parentId || undefined,
      relativePath: String(item.relativePath ?? ''),
      name: String(item.name ?? ''),
      assetCount: Number(item.assetCount ?? 0),
      excluded: Boolean(item.excluded),
    }
  },
  // 排除只落在文件夹索引上（改名 / 移动后跟着那一行走），磁盘和缩略图都不动；
  // 但排除会让这个文件夹及其子树从所有查询里消失，所以调用方要顺带刷新素材列表。
  async setFolderExcluded(relative: string, excluded: boolean): Promise<FolderItem> {
    const item = await SetLocalLibraryFolderExcluded(relative, excluded)
    return {
      id: String(item.id),
      parentId: item.parentId || undefined,
      relativePath: String(item.relativePath ?? ''),
      name: String(item.name ?? ''),
      assetCount: Number(item.assetCount ?? 0),
      excluded: Boolean(item.excluded),
    }
  },
  async moveFolder(sessionId: string, relative: string, destinationParent: string, topLevelName: string): Promise<FolderItem> {
    const plan = await localLibraryApi.planFolderMove(sessionId, relative, destinationParent, topLevelName, 'skip')
    const execution = await localLibraryApi.executeFolderMovePlan(sessionId, plan.id)
    if (execution.status !== 'completed') throw new Error('目标位置存在同名文件夹，已跳过移动')
    const item = execution.folder
    return {
      id: String(item.id),
      parentId: item.parentId || undefined,
      relativePath: String(item.relativePath ?? ''),
      name: String(item.name ?? ''),
      assetCount: Number(item.assetCount ?? 0),
      excluded: Boolean(item.excluded),
    }
  },
  async folderProperties(relative: string): Promise<FolderProperties> {
    const item = await GetLocalLibraryFolderProperties(relative)
    return {
      relativePath: String(item.relativePath ?? ''),
      absolutePath: String(item.absolutePath ?? ''),
      name: String(item.name ?? ''),
      fileCount: Number(item.fileCount ?? 0),
      byteSize: Number(item.byteSize ?? 0),
      modifiedAt: asIsoTime(item.modifiedAt) || new Date(0).toISOString(),
      isRoot: Boolean(item.isRoot),
    }
  },
  async previewFolderDeletion(relative: string): Promise<FolderDeletionPreview> {
    const item = await PreviewLocalLibraryFolderDeletion(relative)
    return {
      relativePath: String(item.relativePath ?? ''),
      name: String(item.name ?? ''),
      managedAssetCount: Number(item.managedAssetCount ?? 0),
      otherFileCount: Number(item.otherFileCount ?? 0),
      directoryCount: Number(item.directoryCount ?? 0),
      totalBytes: Number(item.totalBytes ?? 0),
    }
  },
  deleteFolder: (relative: string) => DeleteLocalLibraryFolder(relative),
  permanentlyDeleteActiveFolder: (relative: string) => PermanentDeleteActiveLocalLibraryFolder(relative),
  async listTrashedFolders(): Promise<FolderTrashEntry[]> {
    const source = await ListLocalLibraryTrashedFolders()
    return (source || []).map((item) => ({
      id: String(item.id ?? ''),
      originalPath: String(item.originalPath ?? ''),
      name: String(item.name ?? ''),
      managedAssetCount: Number(item.managedAssetCount ?? 0),
      otherFileCount: Number(item.otherFileCount ?? 0),
      directoryCount: Number(item.directoryCount ?? 0),
      totalBytes: Number(item.totalBytes ?? 0),
      trashedAt: asIsoTime(item.trashedAt) || new Date(0).toISOString(),
    }))
  },
  restoreFolder: (trashId: string, destinationParent: string, topLevelName: string) =>
    RestoreLocalLibraryFolder(trashId, destinationParent, topLevelName),
  permanentlyDeleteFolder: (trashId: string) => PermanentDeleteLocalLibraryFolder(trashId),
  originalPaths: (ids: string[]) => GetLocalAssetOriginalPaths(ids) as Promise<string[]>,
  copyAssetsToClipboard: (ids: string[]) => CopyLocalAssetsToClipboard(ids, false),
  startScan: () => StartLocalLibraryScan(),
  pauseScan: () => PauseLocalLibraryScan(),
  resumeScan: () => ResumeLocalLibraryScan(),
  cancelScan: () => CancelLocalLibraryScan(),
  importFiles: (paths: string[], destination: string) => ImportLocalLibraryFiles(paths, destination) as Promise<ImportResult[]>,
  /** 局域网传输：打开手机接收页，返回的 url 就是二维码内容；重复调用复用当前会话。 */
  async startMobileTransfer(transferSessionId: string): Promise<MobileTransferState> {
    return normalizeMobileTransfer(await StartMobileTransfer(transferSessionId))
  },
  async stopMobileTransfer(transferSessionId: string, force: boolean): Promise<{ requiresConfirmation: boolean; state: MobileTransferState }> {
    const result = await StopMobileTransfer(transferSessionId, force)
    return { requiresConfirmation: result.requiresConfirmation, state: normalizeMobileTransfer(result.state) }
  },
  /** 面板重开时恢复现场（含已接收列表）。 */
  async mobileTransferState(): Promise<MobileTransferState> {
    return normalizeMobileTransfer(await GetMobileTransferState())
  },
  /** 切换落点文件夹；只接受资源库里已存在的目录，「采集箱」由导入流程按需创建。 */
  async setMobileTransferDestination(transferSessionId: string, destination: string): Promise<void> {
    await SetMobileTransferDestination(transferSessionId, destination)
  },
  updateAsset: (id: string, title: string, notes: string, rating: number, color: string, favorite: boolean) =>
    UpdateLocalAsset(id, title, notes, rating, color, favorite),
  /**
   * Writes a crop/rotate/flip edit back to the library: either replacing the
   * original file or creating a numbered sibling copy in the same folder.
   * angleDeg is a free rotation on top of the quarter turns.
   */
  async editImage(input: LocalImageEditInput): Promise<LocalImageEditResult> {
    // The generated model nests ImageCropRect, so it carries a convertValues
    // helper of its own and has to be built through createFrom rather than
    // handed a plain object literal.
    return await ApplyLocalAssetImageEdit(wailsLocalLibrary.ApplyImageEditInput.createFrom({
      assetId: input.assetId,
      mode: input.mode,
      rotation: input.rotation,
      angleDeg: input.angleDeg,
      flipH: input.flipH,
      flipV: input.flipV,
      crop: input.crop ? wailsLocalLibrary.ImageCropRect.createFrom(input.crop) : undefined,
    }))
  },
  /**
   * Registers an AI repaint result as a derived asset of the source: a new file
   * is written next to the source and a derivation edge is recorded, so the
   * library can answer "where did this picture come from" later. The host
   * downloads `imageUrl` itself, so a failed generation never reaches here.
   */
  registerRepaintResult(input: RegisterRepaintInput): Promise<wailsLocalLibrary.RepaintResultDTO> {
    return RegisterLocalAssetRepaintResult(wailsModels.RegisterLocalAssetRepaintResultParams.createFrom({
      sourceAssetId: input.sourceAssetId,
      imageUrl: input.imageUrl,
      sourceName: input.sourceName,
      provider: input.provider,
      model: input.model,
      prompt: input.prompt,
      imageSize: input.imageSize,
    }))
  },
  /** The assets produced from this one, plus the source it itself came from. */
  listAssetDerivations: (id: string) => ListLocalAssetDerivations(id),
  renameAsset: (sessionId: string, id: string, fileName: string) => RenameLocalAsset(sessionId, id, fileName) as Promise<AssetMoveResult>,
  async moveAssets(sessionId: string, ids: string[], destinationFolder: string): Promise<AssetMoveResult[]> {
    const plan = await PlanLocalAssetMove(sessionId, ids, destinationFolder, 'skip')
    const execution = await ExecuteLocalAssetMovePlan(sessionId, plan.id)
    return execution.results
  },
  async planFolderMove(sessionId: string, relative: string, destinationParent: string, topLevelName: string, conflictPolicy: 'skip' | 'rename' = 'skip'): Promise<FolderFileOperationPlan> {
    const source = await PlanLocalLibraryFolderMove(sessionId, relative, destinationParent, topLevelName, conflictPolicy)
    return { ...source, conflictPolicy: source?.conflictPolicy === 'rename' ? 'rename' : 'skip', createdAt: asIsoTime(source?.createdAt) ?? '' }
  },
  executeFolderMovePlan: (sessionId: string, planId: string) => ExecuteLocalLibraryFolderMovePlan(sessionId, planId),
  trashAssets: (ids: string[]) => TrashLocalAssets(ids) as Promise<AssetOperationResult[]>,
  permanentlyDeleteAssets: (ids: string[]) => PermanentDeleteLocalAssets(ids) as Promise<AssetOperationResult[]>,
  deleteAssetCloud: (id: string, force = false) => DeleteLocalAssetCloud(id, force),
  deleteAssetCloudAndLocal: (id: string, force = false) => DeleteLocalAssetCloudAndLocal(id, force),
  recheckMissingAssets: (ids: string[]) => RecheckMissingLocalAssets(ids) as Promise<AssetMaintenanceResult[]>,
  retryAssetPreviews: (ids: string[]) => RetryLocalAssetPreviews(ids) as Promise<AssetMaintenanceResult[]>,
  reanalyzeAssetColors: (id: string) => ReanalyzeLocalAssetColors(id) as Promise<string[]>,
  /** 强制重跑单张照片的人脸分析，返回这次算出的人脸数。 */
  reanalyzeAssetFaces: (id: string) => ReanalyzeLocalAssetFaces(id) as Promise<number>,
  rebuildThumbnails: (mode: 'missing' | 'all') => RebuildLocalLibraryThumbnails(mode) as Promise<number>,
  /** 重新解析库里没有 EXIF 记录的照片并回填；文件本身没有 EXIF 的会被跳过。 */
  backfillMissingExif: () => BackfillLocalLibraryEXIF() as Promise<wailsLocalLibrary.EXIFBackfillStatus>,
  /** 读补充扫描的进度快照（不触发任何工作），运行期间用来画进度条。 */
  exifBackfillStatus: () => GetLocalLibraryEXIFBackfillStatus() as Promise<wailsLocalLibrary.EXIFBackfillStatus>,
  cancelExifBackfill: () => CancelLocalLibraryEXIFBackfill(),
  removeMissingAssets: (ids: string[]) => RemoveMissingLocalAssets(ids) as Promise<AssetMaintenanceResult[]>,
  restoreAsset: (id: string) => RestoreLocalAsset(id),
  openInDefaultApp: (id: string) => OpenLocalAssetInDefaultApp(id),
  openAssetInFileManager: (id: string) => OpenLocalAssetInFileManager(id),
  openFolderInFileManager: (relative: string) => OpenLocalLibraryFolderInFileManager(relative),

  // ─── Clips (logical media segments) ───────────────
  async listAssetClips(assetId: string): Promise<LocalAssetClip[]> {
    const source = await ListLocalAssetClips(assetId)
    return (source || []).map(normalizeClip)
  },
  async createAssetClip(input: { assetId: string, title: string, startMs: number, endMs: number, notes?: string, colorLabel?: string }): Promise<LocalAssetClip> {
    return normalizeClip(await CreateLocalAssetClip(input))
  },
  async updateAssetClip(id: string, patch: { title?: string, notes?: string, startMs?: number, endMs?: number, colorLabel?: string, rating?: number }): Promise<LocalAssetClip> {
    return normalizeClip(await UpdateLocalAssetClip(id, patch))
  },
  deleteAssetClip: (id: string) => DeleteLocalAssetClip(id),
  async listLibraryClips(query: LocalClipQuery = {}): Promise<LocalClipPage> {
    const source = await ListLocalLibraryClips(query)
    return {
      items: (source?.items || []).map(normalizeClip),
      nextCursor: source?.nextCursor || undefined,
      total: Number(source?.total ?? 0),
    }
  },
  reportAssetMediaMetadata: (id: string, durationMs: number, width: number, height: number) =>
    ReportLocalAssetMediaMetadata(id, durationMs, width, height),
  detectFFmpeg: () => DetectLocalLibraryFFmpeg() as Promise<string>,
  ffmpegStatus: () => GetLocalLibraryFFmpegStatus() as Promise<wailsLocalLibrary.FFmpegStatus>,
  installFFmpeg: () => InstallLocalLibraryFFmpeg() as Promise<wailsLocalLibrary.FFmpegStatus>,
  exportAssetClip: (clipId: string) => ExportLocalAssetClip(clipId) as Promise<LocalClipExportProgress>,
}

function normalizeClip(source: unknown): LocalAssetClip {
  const item = source as Record<string, unknown>
  return {
    id: String(item.id ?? ''),
    assetId: String(item.assetId ?? ''),
    title: String(item.title ?? ''),
    notes: (item.notes as string) || undefined,
    startMs: Number(item.startMs ?? 0),
    endMs: Number(item.endMs ?? 0),
    colorLabel: (item.colorLabel as string) || undefined,
    rating: Number(item.rating ?? 0),
    createdAt: asIsoTime(item.createdAt),
    updatedAt: asIsoTime(item.updatedAt),
    assetFileName: (item.assetFileName as string) || undefined,
    assetRelativePath: (item.assetRelativePath as string) || undefined,
    assetFormat: (item.assetFormat as string) || undefined,
    assetCategory: (item.assetCategory as string) || undefined,
    assetDurationMs: Number(item.assetDurationMs ?? 0) || undefined,
    thumbnailUrl: (item.thumbnailUrl as string) || undefined,
  }
}

export { normalizeSnapshot }
