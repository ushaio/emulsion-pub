/**
 * 编辑器素材库「待传素材」的共享契约与本地资源库适配层。
 * 叙事编辑器（文章创作 → 叙事）在用；博客侧若接入同一套素材库可直接复用。
 *
 * 为什么需要它：从本地资源库选中的照片属于「本地来源」，与拖入本地文件同类，
 * 但云端上传必须走本地资源库的**原生链路**，才能在 Go 侧自动回写云关联：
 *
 *   PrepareLocalAssetUpload(assetIds)              → PreparedFile{ assetId, filePath, hash, exif }
 *   addTasks([{ filePath, assetId, hash, exif }])  → UploadLocalAsset()（Go 侧 setLocalAssetCloudLink）
 *
 * 与「本地文件」来源的区别（关键）：
 * - 待传项**不需要 File 对象**：UploadLocalAsset 自己按 assetId 从磁盘读原图；
 * - 预览直接用资源库给出的 URL（见下），不需要把字节搬到前端；
 * - 来源判定只看 `assetId`（UploadQueueContext 也按 assetId 选 UploadLocalAsset）。
 *   `filePath` 只是队列内 hashes/exifs 两张表的键，**不能**当作来源判据：
 *   草稿恢复出来的项若因缺 filePath 被判成「本地文件」，会走 HTTP 直传把空文件传上去。
 *
 * **预览图策略：按资源库与资产身份读取当前版本。**
 * 文章保存不带缓存键的引用
 * （`/__local-library/thumbnail-current/<assetId>?library=<libraryId>`）：
 * 只要该库在 registry 里登记过就能读，**不要求库当前处于打开状态**，也没有会话 ID 参与。
 * 于是：
 * - 导入时从 thumbnailUrl / previewUrl 提取资源库与资产身份，不下载字节；
 * - 预览 URL 随草稿落盘（**仅资源库来源**），恢复时直接使用
 *   ⇒ 「能不能显示」不再取决于当前打开的是哪个库、有没有打开库；
 * - 本地文件来源的 previewUrl 是 `blob:`，只在本会话有效，**不落盘**
 *   （它的原图字节以 `data` 落盘，恢复时重建 blob）；
 * - 迁移前的老草稿里没有 URL：那就是没有缩略图，**不回填、也不请求资源库**。
 */

import {PrepareLocalAssetUpload} from '@/../bindings/mo-gallery-desktop/app'
import type * as image from '@/../bindings/mo-gallery-desktop/image/models'
import type { UploadSettings as QueueUploadSettings, UploadTask } from '@/contexts/UploadQueueContext'
import type { LocalAsset } from '@/features/library/local/types'
import type { DraftFileEntry } from '@/lib/db/client-db'
import type { UploadSettings } from '@/components/admin/ImageUploadSettingsModal'
import { currentLocalAssetPreviewUrl } from './local-asset-preview'

/** Wails 生成的 ExifData 带 convertValues，跨层传递需剔除。 */
export type PreparedExif = Omit<image.ExifData, 'convertValues'>

/**
 * 素材库待传项。两类来源并存：
 *
 * - **本地文件**（拖拽 / 粘贴 / 选择文件）：有 `file`，上传走 HTTP 直传；
 * - **本地资源库**：无 `file`，只有 `assetId` + 原生链路元数据（`filePath`/`hash`/`exif`）。
 *
 * 因此 `file` 可选，展示名一律用 `pendingDisplayName`。
 */
export interface PendingImage {
  id: string
  /** 仅「本地文件」来源存在。恢复出来的项此刻还没有 File，等真正要上传时再按需取。 */
  file?: File
  /** 展示用文件名；本地文件来源等于 file.name。 */
  fileName?: string
  /** 渲染用预览图 URL：资源库来源为库维度长期 URL；本地文件来源为 `/__articles/...`（或本会话的 blob:）。 */
  previewUrl: string
  status: 'pending' | 'uploading' | 'success' | 'failed'
  progress: number
  error?: string
  photoId?: string
  takenAt?: string
  /**
   * 本地文件来源在文章文件夹 `assets/` 里的文件名。
   * 有它就不必在内存里握着 File：预览与上传都按 `/__articles/<key>/<storedName>` 现取。
   */
  storedName?: string
  /** 本地资源库资产 ID：既决定走原生链路，也是上传成功后建立云关联的依据。 */
  assetId?: string
  /**
   * 该素材已上传到云端时记录的照片 ID（草稿里的 `cloudPhotoId`）。
   *
   * 恢复出来的项可能「云端已有照片、本地还没提交进正文」，所以要跟着草稿往返，
   * 否则下一次自动保存会把这层关联抹掉（Go 侧按 entryId 继承，但前端得先带上）。
   */
  cloudPhotoId?: string
  /**
   * 导入时解析出的磁盘路径。
   * 上传时**不读它**（Go 按 assetId 现取）；它只作队列内哈希/EXIF 表的键，
   * 所以草稿恢复出来的项即便暂时没有它也能正常上传。
   */
  filePath?: string
  fileSize?: number
  hash?: string
  exif?: PreparedExif
}

/** 待传项的展示文件名，兼容两类来源。 */
export function pendingDisplayName(pending: Pick<PendingImage, 'fileName' | 'file'>): string {
  return pending.fileName || pending.file?.name || ''
}

/**
 * 是否为「本地资源库」来源（上传走 UploadLocalAsset 原生链路）。
 *
 * 判据只有 `assetId` —— 与 UploadQueueContext 分发 UploadLocalAsset / UploadFile 的口径一致。
 * 不要掺入 `filePath`：草稿恢复出来的项在补路径前没有 filePath，
 * 一旦因此被判成「本地文件」，就会连同不存在的 File 走 HTTP 直传，静默传一个空文件上去。
 */
export function isLocalLibraryPending(pending: Pick<PendingImage, 'assetId'>): boolean {
  return Boolean(pending.assetId)
}

/** addTasks 的入参形状（UploadQueueContext 未导出该别名，就地声明保持类型安全）。 */
export interface UploadTaskInput {
  filePath: string
  assetId?: string
  fileName: string
  fileSize: number
  hash: string
  exif?: PreparedExif
  checkDuplicate?: boolean
}

/** 解析结果：原生上传链路所需的最小字段集 + 预览图。 */
export interface ResolvedLocalAsset {
  assetId: string
  filePath: string
  fileName: string
  fileSize: number
  hash: string
  exif?: PreparedExif
  /** 预览图 URL：资源库来源是库维度的长期 URL，可随草稿落盘。 */
  previewUrl: string
  takenAt?: string
}

export interface ResolveLocalAssetsResult {
  resolved: ResolvedLocalAsset[]
  failed: { assetId: string; fileName: string; error: string }[]
}

/**
 * 把本地资源库资产解析为原生上传链路所需的元数据。
 *
 * 走 Go 的 PrepareLocalAssetUpload：内部 WithOriginalPaths 取磁盘绝对路径，
 * 再复用 UploadService.PrepareUpload 计算 hash 与 EXIF。
 * 预览图由库维度引用读取当前版本，不取字节。
 */
export async function resolveLocalAssetsForUpload(assets: LocalAsset[]): Promise<ResolveLocalAssetsResult> {
  if (assets.length === 0) return { resolved: [], failed: [] }

  const byId = new Map(assets.map((asset) => [asset.id, asset]))
  const prepared = await PrepareLocalAssetUpload(assets.map((asset) => asset.id))

  const resolved: ResolvedLocalAsset[] = []
  const failed: ResolveLocalAssetsResult['failed'] = []

  for (const file of prepared || []) {
    const assetId = file.assetId || ''
    const asset = byId.get(assetId)
    const fileName = file.fileName || asset?.fileName || ''
    if (file.error || !file.filePath) {
      failed.push({ assetId, fileName, error: file.error || '无法读取原图' })
      continue
    }
    resolved.push({
      assetId,
      filePath: file.filePath,
      fileName,
      fileSize: Number(file.fileSize) || asset?.byteSize || 0,
      hash: file.hash,
      exif: file.exif as PreparedExif | undefined,
      previewUrl: asset?.thumbnailUrl || asset?.previewUrl
        ? currentLocalAssetPreviewUrl(assetId, asset.thumbnailUrl || asset.previewUrl)
        : '',
      takenAt: asset?.capturedAt,
    })
  }

  return { resolved, failed }
}

/** 已解析的本地资源库项 → 待传项。 */
export function toPendingImages(items: ResolvedLocalAsset[]): PendingImage[] {
  return items.map((item) => ({
    id: crypto.randomUUID(),
    previewUrl: item.previewUrl,
    fileName: item.fileName,
    status: 'pending' as const,
    progress: 0,
    takenAt: item.takenAt,
    assetId: item.assetId,
    filePath: item.filePath,
    fileSize: item.fileSize,
    hash: item.hash,
    exif: item.exif,
  }))
}

/** 本地文件（拖拽 / 粘贴）→ 待传项。 */
export function toPendingImagesFromFiles(files: File[], takenAt?: (file: File) => string | undefined): PendingImage[] {
  return files.map((file) => ({
    id: crypto.randomUUID(),
    file,
    fileName: file.name,
    previewUrl: URL.createObjectURL(file),
    status: 'pending' as const,
    progress: 0,
    takenAt: takenAt?.(file),
  }))
}

/**
 * 草稿条目 → 待传项（同步，恢复时立即可用，不必等磁盘解析）。
 *
 * 本地资源库项的 assetId / filePath / hash / exif 与**库维度预览 URL**都随草稿落盘
 * （导入时就已解析过一次），所以恢复后即可直接交给上传队列 —— 真正读盘由 Go 按 assetId 现取，
 * 路径挪了也不怕。
 *
 * 预览 URL 直接采用草稿里的值：落盘的就是库维度长期 URL，不依赖资源库当前是否打开。
 * 迁移前的老草稿没有这个字段 —— 那就是没有缩略图，不回填、也不查询资源库。
 *
 * 本地文件来源（拖入的原图）恢复时只有指针（storedName）与 `/__articles/...` 预览地址，
 * 字节留在文章文件夹里：这里刻意**不**同步读盘，否则列表页会为了缩略图把每张原图都拉回来。
 */
export function pendingImagesFromDraftEntries(entries: DraftFileEntry[]): PendingImage[] {
  return entries
    .map((entry): PendingImage | null => {
      if (entry.assetId) {
        return {
          id: entry.id,
          fileName: entry.fileName,
          previewUrl: entry.previewUrl ?? '',
          status: 'pending',
          progress: 0,
          takenAt: entry.takenAt,
          assetId: entry.assetId,
          cloudPhotoId: entry.cloudPhotoId,
          filePath: entry.filePath,
          fileSize: entry.fileSize,
          hash: entry.hash,
          exif: entry.exif as PreparedExif | undefined,
        }
      }
      // 本地文件来源：字节就在草稿里（无原生存储时的 IndexedDB 回退），还原成 blob URL 即可
      const file = entry.file
      if (file) {
        return {
          id: entry.id,
          file,
          fileName: entry.fileName || file.name,
          previewUrl: URL.createObjectURL(file),
          status: 'pending',
          progress: 0,
          takenAt: entry.takenAt,
          cloudPhotoId: entry.cloudPhotoId,
        }
      }
      // 本地文件来源（原生存储）：字节在文章文件夹里，只拿指针与预览地址
      if (entry.storedName && entry.previewUrl) {
        return {
          id: entry.id,
          fileName: entry.fileName,
          previewUrl: entry.previewUrl,
          storedName: entry.storedName,
          status: 'pending',
          progress: 0,
          takenAt: entry.takenAt,
          cloudPhotoId: entry.cloudPhotoId,
        }
      }
      return null
    })
    .filter((item): item is PendingImage => item !== null)
}

/**
 * 取到待传项真正的字节。恢复出来的本地文件项没有 File，按需从 `/__articles/...` 读一次。
 *
 * 只在**上传之前**调用：列表恢复、自动保存都不该为预览读原图。
 */
export async function materializePendingFile(
  pending: Pick<PendingImage, 'file' | 'fileName' | 'previewUrl' | 'storedName'>,
): Promise<File | undefined> {
  if (pending.file) return pending.file
  if (!pending.storedName || !pending.previewUrl) return undefined
  const response = await fetch(pending.previewUrl)
  if (!response.ok) throw new Error(`无法读取草稿素材（HTTP ${response.status}）`)
  const blob = await response.blob()
  const type = blob.type || undefined
  return new File([blob], pending.fileName || pending.storedName, type ? { type } : undefined)
}

/**
 * 待传项 → 草稿条目（写盘方向，与 pendingImagesFromDraftEntries 对称）。
 *
 * 本地资源库项把导入时已解析的 filePath/hash/exif 一并落盘，恢复后即可直接上传；
 * 预览只落**资源库来源**的 URL（库维度、长期有效）。
 *
 * 本地文件来源分两种：本会话拖入的（有 `file`，`encodeDraft` 会把字节写进文章文件夹
 * 并回填指针）与恢复出来的（只有 `storedName`，指针原样带回，不重复写盘）。
 * 后者的 previewUrl 是 `/__articles/...`，长期有效，但它由 `storedName` 现算即可，
 * 无须落盘（`decodeDraft` 会重新算出来）。
 */
export function draftEntriesFromPendingImages(items: PendingImage[]): DraftFileEntry[] {
  return items.map((item) => ({
    id: item.id,
    file: item.file,
    fileName: pendingDisplayName(item),
    takenAt: item.takenAt,
    assetId: item.assetId,
    // 上传成功后待传项带上 photoId ⇒ 落进草稿成为云关联；已有关联的沿用旧值。
    // Go 侧的 links.json 按 entryId 继承这一列，所以自动保存不会把它冲掉。
    ...(item.photoId || item.cloudPhotoId ? { cloudPhotoId: item.photoId ?? item.cloudPhotoId } : {}),
    filePath: item.filePath,
    fileSize: item.fileSize,
    hash: item.hash,
    exif: item.exif,
    storedName: item.storedName,
    ...(item.assetId ? { previewUrl: item.previewUrl } : {}),
  }))
}

/**
 * 把本地资源库待传项交给全局上传队列，由 UploadLocalAsset 完成上传并自动写回云关联。
 * 队列是异步的：结果经 getTasks() 轮询取回（见 waitForTaskOutcome）。
 *
 * `filePath` 缺失不影响正确性：队列按 assetId 选 UploadLocalAsset，
 * 并由 Go 现取磁盘路径；这里的 filePath 只作队列内的键，故缺失时退化为 assetId。
 */
export function queueLocalAssetUploads(
  items: PendingImage[],
  settings: UploadSettings,
  addTasks: (files: UploadTaskInput[], settings: QueueUploadSettings) => UploadTask[],
): UploadTask[] {
  const ready = items.filter(isLocalLibraryPending)
  if (ready.length === 0) return []
  return addTasks(
    ready.map((item) => ({
      filePath: item.filePath || item.assetId || '',
      assetId: item.assetId,
      fileName: pendingDisplayName(item),
      fileSize: item.fileSize || 0,
      hash: item.hash || '',
      exif: item.exif,
    })),
    toQueueSettings(settings),
  )
}

/**
 * 编辑器上传设置 → 队列上传设置。
 *
 * storageSourceId 直接沿用：Desktop 插件源会以**同一个 id** 同步到云端
 * （storage_source_sync.go:41/62/70），所以编辑器从 HTTP 拿到的源 id
 * 与 Go 插件注册表一致，无需换算。
 * storagePluginId 留空即可 —— Go 侧为空时按 storageSourceId 反查
 * （services/upload.go:572），而编辑器拿不到 pluginId。
 */
export function toQueueSettings(settings: UploadSettings) {
  return {
    title: settings.title || '',
    tags: settings.tags || [],
    albumIds: settings.albumIds,
    storyId: settings.storyId,
    storageSourceId: settings.storageSourceId || '',
    storagePath: settings.storagePath || '',
    storagePathFull: settings.storagePathFull,
    compressEnabled: settings.compressionMode !== 'none',
    compressionFormat: settings.compressionFormat || 'avif',
    maxSizeMB: settings.maxSizeMB || 0,
    showFlag: settings.showFlag ?? true,
    stripGPS: Boolean(settings.stripGps),
  }
}

/** 一件任务在这批等待里的最终结论。 */
interface TaskOutcome {
  status: 'completed' | 'failed'
  photoId?: string
  error?: string
  fileName: string
}

/**
 * 等待指定上传任务抵达终态。
 * 队列并发为 3 且任务可能排队，故轮询实时状态（getTasks）而非监听单次事件。
 *
 * 判定「这批是否都有结果」按**本批 id** 计数，不按「队列里还剩几个」：任务会在等待期间
 * 从队列里消失（上传弹窗的「清空已完成」按钮批量移除已完成的，见 UploadQueueContext.clearCompleted；
 * 手动移除走 removeTask）。早先的写法要求队列里仍有任务且全部终态，于是任务一旦被清走，
 * 循环既不返回也不结束，会一路空转到 timeoutMs（默认 10 分钟）——调用方 handleConfirmUpload
 * 的 isUploading 全程为 true、保存/发布按钮禁用，用户看到的就是应用卡死。
 *
 * 消失的任务若此前已露过终态就沿用该结论；没等到终态就被移出队列的按失败计（不能算成功）。
 */
export async function waitForTaskOutcome(
  tasks: UploadTask[],
  getTasks: () => UploadTask[],
  options?: { timeoutMs?: number; intervalMs?: number },
): Promise<{ ok: boolean; photoIds: string[]; error?: string }> {
  const intervalMs = options?.intervalMs ?? 200
  const timeoutMs = options?.timeoutMs ?? 10 * 60 * 1000
  const ids = new Set(tasks.map((task) => task.id))
  if (ids.size === 0) return { ok: true, photoIds: [] }
  const startedAt = Date.now()
  /** 在队列里露过面的 id：只有见过才知道「后来不见了」是被移出队列，而不是还没轮到。 */
  const seen = new Set<string>()
  const outcomes = new Map<string, TaskOutcome>()

  for (;;) {
    const current = getTasks().filter((task) => ids.has(task.id))
    const present = new Set(current.map((task) => task.id))
    for (const task of current) {
      seen.add(task.id)
      if (task.status === 'completed' || task.status === 'failed') {
        outcomes.set(task.id, { status: task.status, photoId: task.photoId, error: task.error, fileName: task.fileName })
      }
    }
    for (const id of seen) {
      if (!present.has(id) && !outcomes.has(id)) {
        outcomes.set(id, { status: 'failed', error: '上传任务已从队列移除', fileName: '' })
      }
    }

    if (outcomes.size === ids.size) {
      const list = [...outcomes.values()]
      const failed = list.filter((outcome) => outcome.status === 'failed')
      return {
        ok: failed.length === 0,
        photoIds: list.map((outcome) => outcome.photoId).filter((id): id is string => Boolean(id)),
        error: failed.length > 0 ? failed.map((outcome) => outcome.error || outcome.fileName).join('; ') : undefined,
      }
    }
    if (Date.now() - startedAt > timeoutMs) {
      return { ok: false, photoIds: [], error: '上传超时' }
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}

/** 释放待传项预览图。只有本地文件来源的预览是 blob:，资源库 URL 无需释放。 */
export function releasePendingPreview(previewUrl: string | undefined) {
  if (previewUrl && previewUrl.startsWith('blob:')) URL.revokeObjectURL(previewUrl)
}
