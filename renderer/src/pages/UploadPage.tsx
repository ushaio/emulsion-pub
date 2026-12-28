import { ScrollArea } from '@/components/ui/scroll-area'
import { useState, useCallback, useRef, useEffect, useMemo } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from '@/components/ui/dialog'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { UploadParamsPanel, type UploadParamsSettings } from '@/components/admin/UploadParamsPanel'
import { usePreferences, useUploadSettings } from '@/store/preferences'
import { t } from '@/lib/i18n'
import { calculateFileHashes } from '@/lib/upload/file-hash'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
import { useUploadQueue } from '@/contexts/UploadQueueContext'
import { useUploadIntentStore } from '@/store/upload-intent'
import type { UploadTask } from '@/contexts/UploadQueueContext'
import { LivePhotoIcon } from '@/components/icons/LivePhotoIcon'
import { Events } from '@wailsio/runtime'
import {CheckDuplicates, GetFileThumbnail, PrepareClipboardUpload, PrepareLocalAssetUpload, PrepareUpload, SetLocalAssetCloudLink, SelectFiles} from '@/../bindings/mo-gallery-desktop/app'
import { formatLibraryError } from '@/features/library/local/api'
import { FILE_DROP_EVENT, fileDropPaths, hasNativeFileDropChannel, type FileDropEventPayload } from '@/lib/desktop/file-drop-event'
import type * as services from '@/types/service-models'
import { cloudCapabilities, useCloudService, type CloudService } from '@/store/cloud-service'
import { CLOUD_MAX_FILE_BYTES } from '@/lib/official/cloud'
import { toast } from 'sonner'
import {
  Upload, X, CheckCircle, AlertCircle, Loader2, FileImage,
  Image as ImageIcon, Trash2, CloudUpload, GripVertical,
  Camera, Film, Maximize2,
} from 'lucide-react'

interface PreparedFile {
  assetId?: string
  filePath: string
  fileName: string
  fileSize: number
  hash: string
  exif?: services.PreparedFile['exif']
  isLivePhoto?: boolean
  error?: string
  /**
   * MO云 直传链路的真实字节。自部署链路没有这个字段：字节留在磁盘上，
   * 由 Go 侧按 filePath 读取后上传（见 lib/upload/mo-cloud.ts 的说明）。
   */
  browserFile?: File
  /** MO云 直传的本地预览地址（object URL）；自部署预览走 Go 的 GetFileThumbnail(filePath)。 */
  previewUrl?: string
  /** MO云 直传的浏览器 File 的修改时间：无哈希时的去重键成分（见 pendingFileKeys）。 */
  lastModified?: number
}

/**
 * 待上传列表的去重键（桌面端 / Web 后台 / 官网后台共用同一口径）。返回该文件
 * **所有**能用来认身份的键，命中任意一个就算重复：
 * - `sha256:` 内容哈希 —— 同一张照片改名、复制、重新粘贴后仍认得出来（自部署链路
 *   由 Go 侧 PrepareUpload 给出，MO云 项在收下后补算，见 hashBrowserItems）；
 * - `file:name::size::lastModified` —— 没有哈希时与两头 Web 后台同口径；
 * - `path:` 连路径都没有（预处理报错）时退回磁盘路径，只挡「同一个文件加两次」。
 */
function pendingFileKeys(file: PreparedFile): string[] {
  const keys: string[] = []
  if (file.hash) keys.push(`sha256:${file.hash}`)
  if (file.lastModified !== undefined) keys.push(`file:${file.fileName}::${file.fileSize}::${file.lastModified}`)
  if (keys.length === 0) keys.push(`path:${file.filePath}`)
  return keys
}

/** 用现有待传项建去重键索引；新文件命中任意一个键即视为重复（见 pendingFileKeys）。 */
function pendingKeyIndex(existing: UploadItem[]): Set<string> {
  const keys = new Set<string>()
  for (const item of existing) pendingFileKeys(item.file).forEach((key) => keys.add(key))
  return keys
}

interface UploadItem {
  file: PreparedFile
  status: 'pending' | 'checking' | 'syncing' | 'compressing' | 'uploading' | 'done' | 'error' | 'duplicate'
  progress: number
  error?: string
  photoId?: string
  uploadTaskId?: string
}

interface UploadSettings {
  title: string
  tags: string[]
  albumIds: string[]
  storyId: string
  filmRollId: string
  storageSourceId: string
  storageRuntime: 'web' | 'desktop-plugin'
  storagePluginId: string
  storagePath: string
  compressEnabled: boolean
  compressionFormat: 'webp' | 'avif'
  maxSizeMB: number
  showFlag: boolean
  stripGPS: boolean
}

type UploadType = 'digital' | 'film'

const DEFAULT_UPLOAD_SETTINGS: UploadSettings = {
  title: '',
  tags: [],
  albumIds: [],
  storyId: '',
  filmRollId: '',
  storageSourceId: '',
  storageRuntime: 'desktop-plugin',
  storagePluginId: '',
  storagePath: '',
  compressEnabled: true,
  compressionFormat: 'avif',
  maxSizeMB: 4,
  showFlag: true,
  stripGPS: false,
}

interface UploadPageDraftState {
  items: UploadItem[]
  uploadType: UploadType
  settings: UploadSettings
  selectedIds: string[]
  useCustomPrefix: boolean
}

let uploadPageDraftState: UploadPageDraftState = {
  items: [],
  uploadType: 'digital',
  settings: DEFAULT_UPLOAD_SETTINGS,
  selectedIds: [],
  useCustomPrefix: false,
}

export function UploadPage({ service: serviceProp }: { service?: CloudService } = {}) {
  const pendingIntent = useUploadIntentStore(state => state.pending)
  const { language } = usePreferences()
  // 两朵云共用这一个上传页，链路（字节怎么出去、往哪写元数据）按来源绑定的云服务分派：
  // 自部署 → Go 上传队列（站点/插件，需要站点会话）；MO云 → 前端直传官网（只需官方账号）。
  // 资源库从「自部署 / MO云」页签进来时显式传入 service；独立使用时回落到站点优先默认值。
  const fallbackService = useCloudService((state) => state.service)
  const cloudService = serviceProp ?? fallbackService
  const isMo = cloudService === 'mo'
  // 能力声明与资源库共用：MO云 的照片没有胶片元数据，「数码/胶片」分区随之收起。
  const capabilities = cloudCapabilities(cloudService)
  const { tasks, addTasks, addMoTasks } = useUploadQueue()
  const [items, setItems] = useState<UploadItem[]>(() => uploadPageDraftState.items)
  // 上传参数从持久化 store 恢复（标题属于单次内容不恢复），会话内仍由 draft state 兜底
  const [uploadType, setUploadType] = useState<UploadType>(() => useUploadSettings.getState().uploadType)
  const [settings, setSettings] = useState<UploadSettings>(() => {
    const stored = useUploadSettings.getState()
    return {
      ...DEFAULT_UPLOAD_SETTINGS,
      title: '',
      tags: [...stored.tags],
      albumIds: [...stored.albumIds],
      storyId: stored.storyId,
      filmRollId: stored.filmRollId,
      storageSourceId: stored.storageSourceId,
      storageRuntime: 'desktop-plugin',
      storagePluginId: '',
      storagePath: stored.storagePath,
      compressEnabled: stored.compressEnabled,
      compressionFormat: stored.compressionFormat,
      maxSizeMB: stored.maxSizeMB,
      showFlag: stored.showFlag,
      stripGPS: stored.stripGPS,
    }
  })
  const [preparing, setPreparing] = useState(false)
  const [preparingLabel, setPreparingLabel] = useState('')
  const [isDragging, setIsDragging] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set(uploadPageDraftState.selectedIds))
  const [previewFile, setPreviewFile] = useState<{ path?: string; url?: string; name: string } | null>(null)
  const [useCustomPrefix, setUseCustomPrefix] = useState(() => useUploadSettings.getState().useCustomPrefix)
  const fileInputRef = useRef<HTMLInputElement>(null)
  // 连续点击会重复触发系统文件对话框（原生对话框可叠开），用一个 in-flight 标记
  // 把入口锁住：对话框未关闭前，后续点击直接丢弃。
  const fileDialogInFlightRef = useRef(false)
  const clipboardPasteInFlightRef = useRef(false)
  // MO云 待传项的本地预览地址：object URL 必须显式释放（移除/清空/卸载页面时）。
  const objectUrlsRef = useRef(new Map<string, string>())
  const browserFileSeqRef = useRef(0)
  /**
   * 整页投放面（页签下方的内容区）。Wails v3 只在「指针正好落在带
   * `data-file-drop-target` 的元素内」时才把原生投放转给前端，所以这个面要盖住
   * 用户会拖到的整块页面，而不是只盖右侧那张虚线框——否则拖到左栏、两栏之间或
   * 虚线框边缘就一条事件都不会发，表现就是「拖进去没反应」。
   */
  const dropSurfaceRef = useRef<HTMLDivElement>(null)
  /**
   * 待传列表的最新快照。去重必须读它而不是 `items` 变量：所有入口（拖放 / 粘贴 /
   * 选择文件 / 「上传至」意图）的事件监听与 useCallback 都是**首次渲染那次**注册的
   * 闭包，里面的 `items` 永远是当时那份（通常是空数组），于是「加过一张再加一次」
   * 照样进列表——去重代码看着在跑，实际每次都拿空索引比对。
   */
  const itemsRef = useRef<UploadItem[]>(items)

  useEffect(() => {
    itemsRef.current = items
    uploadPageDraftState = {
      items,
      uploadType,
      settings,
      selectedIds: Array.from(selectedIds),
      useCustomPrefix,
    }
    // 持久化上传参数（标题属于单次内容，不持久化）
    useUploadSettings.getState().setUploadSettings({
      uploadType,
      tags: settings.tags,
      albumIds: settings.albumIds,
      storyId: settings.storyId,
      filmRollId: settings.filmRollId,
      storageSourceId: settings.storageSourceId,
      storagePath: settings.storagePath,
      compressEnabled: settings.compressEnabled,
      compressionFormat: settings.compressionFormat,
      maxSizeMB: settings.maxSizeMB,
      showFlag: settings.showFlag,
      stripGPS: settings.stripGPS,
      useCustomPrefix,
    })
  }, [items, uploadType, settings, selectedIds, useCustomPrefix])

  // MO云 待传项的 object URL 生命周期：条目移除 / 列表清空 / 离开页面时释放。
  useEffect(() => () => {
    objectUrlsRef.current.forEach((url) => URL.revokeObjectURL(url))
    objectUrlsRef.current.clear()
  }, [])

  const releasePreviewUrls = useCallback((keys: Iterable<string>) => {
    for (const key of keys) {
      const url = objectUrlsRef.current.get(key)
      if (!url) continue
      URL.revokeObjectURL(url)
      objectUrlsRef.current.delete(key)
    }
  }, [])

  // 切回本页时恢复的 MO云 草稿项：object URL 在离开页面时已释放，按 File 重新生成，
  // 否则缩略图会全部变成占位图（字节仍在 File 里，上传不受影响）。
  useEffect(() => {
    setItems((prev) => prev.map((item) => {
      const file = item.file.browserFile
      if (!file || objectUrlsRef.current.has(item.file.filePath)) return item
      const url = URL.createObjectURL(file)
      objectUrlsRef.current.set(item.file.filePath, url)
      return { ...item, file: { ...item.file, previewUrl: url } }
    }))
  }, [])

  // 切换云服务：待传项属于上一朵云的链路（自部署是磁盘路径、MO云 是浏览器字节），
  // 换云后无法继续上传，因此连同预览一起清空，避免留下点不动的死项。
  const lastCloudServiceRef = useRef(cloudService)
  useEffect(() => {
    if (lastCloudServiceRef.current === cloudService) return
    lastCloudServiceRef.current = cloudService
    releasePreviewUrls([...objectUrlsRef.current.keys()])
    setItems([])
    setSelectedIds(new Set())
  }, [cloudService, releasePreviewUrls])

  // Wails 原生文件拖放（可获取完整路径）
  useEffect(() => {
    // v3 不再提供 OnFileDrop/OnFileDropOff：放置区由 data-file-drop-target 属性在 DOM
    // 上声明，Go 侧收到原生投放后再桥接成前端事件（见 lib/desktop/file-drop-event.ts）。
    //
    // 关键一：事件名不是 Wails 的 `common:WindowFilesDropped`。beta.34 的 Go 侧
    // handleDragAndDropMessage 只回调 Go 监听者，从不 dispatchWindowEvent，JS 那边
    // 一辈子收不到（见 app_file_drop.go 的说明）；由 Go 的 installFileDropBridge
    // 转发成 app:files-dropped 才到得了这里。
    //
    // 关键二：Wails 还要求投放的指针位置命中带 `data-file-drop-target` 的元素，
    // 否则连 Go 都不会收到（internal/runtime/desktop/@wailsio/runtime/src/window.ts
    // 的 HandlePlatformFileDrop 先做 elementFromPoint().closest()）。所以投放面要
    // 覆盖整页，见 dropSurfaceRef。
    const unsubscribeFileDrop = Events.On(FILE_DROP_EVENT, (event) => {
      // 缓存页（CachedMenuOutlet 的 Activity hidden）同样挂着这条监听：本页不可见时
      // 不要把别处的投放记进上传队列。
      const surface = dropSurfaceRef.current
      if (surface && surface.getClientRects().length === 0) return
      const paths = fileDropPaths(event.data as FileDropEventPayload | undefined)
      if (paths.length > 0) {
        if (isMo) {
          // MO云 直传需要字节，而原生投放只带磁盘路径（浏览器侧读不到文件），
          // 因此明确给出指引，而不是静默什么都不发生。
          toast.error('MO云 上传请用「选择文件」或粘贴：拖拽投递只带路径，无法直传')
        } else {
          processFiles(paths)
        }
      }
      setIsDragging(false)
    })

    // 高亮只在指针真的落在投放面上时点亮：以前 window 上任何 dragover 都点亮右侧
    // 虚线框，「看着能放」的范围比「真能放」大，落空时就是「拖进去没反应」。
    const overSurface = (e: DragEvent) => {
      const surface = dropSurfaceRef.current
      if (!surface) return false
      const element = document.elementFromPoint(e.clientX, e.clientY)
      return !!element && surface.contains(element)
    }
    const handleDragOver = (e: DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      const next = overSurface(e)
      setIsDragging(prev => (prev === next ? prev : next))
    }
    const handleDragLeave = (e: DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (e.relatedTarget === null) setIsDragging(false)
    }
    // DOM 层的 drop：兜住两种情况。
    // ① MO云 直传：字节就在浏览器 File 里，整页任何位置松手都能收（不再要求恰好落在
    //    右侧虚线框上）；
    // ② 自部署且本机 WebView2 没有投放通道（Edge < 111 没有
    //    postMessageWithAdditionalObjects）：原生路径根本走不通，这里必须明说，
    //    否则用户看到的就是「拖进去毫无反应」。
    const handleDrop = (e: DragEvent) => {
      setIsDragging(false)
      // 与 app:files-dropped 同一条可见性守卫：缓存页在别处挂着，屏幕上的投放不该
      // 记进上传队列。
      const surface = dropSurfaceRef.current
      if (surface && surface.getClientRects().length === 0) return
      const files = Array.from(e.dataTransfer?.files ?? [])
      if (files.length === 0) return
      if (isMo) {
        e.preventDefault()
        processBrowserFiles(files)
        return
      }
      if (!hasNativeFileDropChannel()) {
        e.preventDefault()
        toast.error('无法读取拖入文件的路径（本机 WebView2 版本过低）：请用「选择文件」或粘贴导入')
      }
    }
    window.addEventListener('dragover', handleDragOver)
    window.addEventListener('dragenter', handleDragOver)
    window.addEventListener('dragleave', handleDragLeave)
    window.addEventListener('drop', handleDrop)

    return () => {
      unsubscribeFileDrop()
      window.removeEventListener('dragover', handleDragOver)
      window.removeEventListener('dragenter', handleDragOver)
      window.removeEventListener('dragleave', handleDragLeave)
      window.removeEventListener('drop', handleDrop)
    }
  }, [isMo])



  const handleSelectFiles = useCallback((files: File[]) => {
    if (files.length === 0) return
    // MO云 直传用的是浏览器 File 本身（字节就在里面），自部署只认磁盘路径。
    if (isMo) {
      processBrowserFiles(files)
      return
    }
    const paths: string[] = []
    for (const file of files) {
      const path = (file as File & { path?: string }).path
      if (path) paths.push(path)
    }
    if (paths.length === 0) {
      toast.error('无法获取文件路径，请使用"选择文件"按钮')
      return
    }
    void processFiles(paths)
  }, [isMo])

  const handleFileDialog = useCallback(async () => {
    if (fileDialogInFlightRef.current) return
    fileDialogInFlightRef.current = true
    try {
      // MO云 的字节必须在浏览器里拿到 File：原生文件对话框只会回磁盘路径，
      // 因此 MO 模式直接打开 <input type=file>。
      if (isMo) {
        fileInputRef.current?.click()
        return
      }
      try {
        // 用户取消已由 Go 侧 SelectFiles 收成「空结果」（Wails 把取消当 error 抛，
        // 这里若再接住就等于取消后立刻弹一个网页版选择框）；下面的 catch 只兜
        // 原生对话框真的不可用的情况。
        const paths = await SelectFiles()
        if (paths && paths.length > 0) {
          await processFiles(paths)
        }
      } catch {
        fileInputRef.current?.click()
      }
    } finally {
      fileDialogInFlightRef.current = false
    }
  }, [isMo])

  /**
   * MO云 直传的取文件入口：把浏览器 File 直接变成待传项（不做 Go 侧预处理——
   * 哈希/压缩/GPS 剥离都在直传前按最终负载算，见 lib/upload/mo-cloud.ts）。
   */
  const processBrowserFiles = (files: File[]) => {
    // 列表内去重：同一张照片重复进列表只留第一条（照片级的「云端已存在」由上传前
    // 的秒传预检兜底，这里管的是「待上传列表里不该出现两条一样的」）。
    // 浏览器 File 只有 name::size::lastModified 能立刻比对，内容级去重在收下之后
    // 由 hashBrowserItems 补算（见下），与两头 Web 后台同一口径。
    const seen = pendingKeyIndex(itemsRef.current)
    const accepted: PreparedFile[] = []
    let skipped = 0
    for (const file of files) {
      if (!file.type.startsWith('image/')) {
        toast.error(`${file.name}: 仅支持图片文件`)
        continue
      }
      if (file.size > CLOUD_MAX_FILE_BYTES) {
        toast.error(`${file.name}: 超过单图上限 ${formatSize(CLOUD_MAX_FILE_BYTES)}`)
        continue
      }
      const dedupeKey = `file:${file.name}::${file.size}::${file.lastModified}`
      if (seen.has(dedupeKey)) {
        skipped += 1
        continue
      }
      seen.add(dedupeKey)
      browserFileSeqRef.current += 1
      // MO云 没有磁盘路径：这个键只用于列表标识（选中/移除/回写进度），不是真实路径。
      const key = `mo-cloud:${Date.now()}-${browserFileSeqRef.current}`
      const previewUrl = URL.createObjectURL(file)
      objectUrlsRef.current.set(key, previewUrl)
      accepted.push({
        filePath: key,
        fileName: file.name,
        fileSize: file.size,
        hash: '',
        lastModified: file.lastModified,
        browserFile: file,
        previewUrl,
      })
    }
    if (skipped > 0) toast.info(`已忽略 ${skipped} 张重复照片`)
    if (accepted.length === 0) return
    setItems(prev => [...prev, ...accepted.map(file => ({ file, status: 'pending' as const, progress: 0 }))])
    void hashBrowserItems(accepted)
  }

  /**
   * MO云 待传项的内容级去重：`name::size::lastModified` 认不出「改名、复制、
   * 重新粘贴」的同一张照片（粘贴出来的 File 每次 mtime 都不同），所以收下之后在
   * 后台补算 SHA-256，按内容再收一次，并把哈希挂回条目，后续批次直接比对哈希。
   * 只服务列表去重：直传时仍按压缩后的最终负载另算哈希（见 lib/upload/mo-cloud.ts）。
   */
  const hashBrowserItems = async (added: PreparedFile[]) => {
    const candidates = added.filter((file) => file.browserFile)
    if (candidates.length === 0) return
    let hashes: Map<string, string>
    try {
      hashes = await calculateFileHashes(candidates.map((file) => ({ id: file.filePath, file: file.browserFile! })))
    } catch (error) {
      console.error('计算照片哈希失败:', error)
      return
    }
    const seen = pendingKeyIndex(itemsRef.current)
    const dropped = new Set<string>()
    for (const file of candidates) {
      const hash = hashes.get(file.filePath)
      if (!hash) continue
      const key = `sha256:${hash}`
      if (seen.has(key)) {
        dropped.add(file.filePath)
        continue
      }
      seen.add(key)
    }
    if (dropped.size > 0) {
      releasePreviewUrls(dropped)
      toast.info(`已忽略 ${dropped.size} 张重复照片`)
    }
    setItems((prev) => prev.flatMap((item) => {
      if (dropped.has(item.file.filePath)) return []
      const hash = hashes.get(item.file.filePath)
      return [hash ? { ...item, file: { ...item.file, hash } } : item]
    }))
  }

  const appendPreparedFiles = async (prepared: PreparedFile[]) => {
    // 列表内去重（哈希优先，见 pendingFileKeys）：同一批里自带重复，或这张照片
    // 之前已经加过（粘贴/拖拽/「选择文件」重复选中），都只保留第一条，免得列表里
    // 出现两条一样的、点一次上传把同一张照片传两遍。
    const seen = pendingKeyIndex(itemsRef.current)
    const deduped: PreparedFile[] = []
    for (const file of prepared) {
      const keys = pendingFileKeys(file)
      if (keys.some((key) => seen.has(key))) continue
      keys.forEach((key) => seen.add(key))
      deduped.push(file)
    }
    const ignored = prepared.length - deduped.length
    if (ignored > 0) toast.info(`已忽略 ${ignored} 张重复照片`)
    if (deduped.length === 0) return
    const hashes = deduped.filter(f => f.hash).map(f => f.hash)
    let duplicates: Record<string, services.DuplicateInfo> = {}
    setPreparingLabel('查重中')
    if (hashes.length > 0) {
      try {
        const dupResult = await CheckDuplicates(hashes)
        duplicates = definedRecord(dupResult?.duplicates)
      } catch {}
    }
    // A local-library asset that matches an existing cloud photo is already
    // uploaded. Link it immediately so the local projection gets the cloud
    // identity and storage metadata instead of leaving it as a duplicate.
    const linkedDuplicateIds = new Set<string>()
    await Promise.all(deduped.map(async (f) => {
      const duplicate = duplicates[f.hash]
      if (!f.assetId || !duplicate?.id) return
      try {
        await SetLocalAssetCloudLink(f.assetId, duplicate.id, duplicate.url || '')
        linkedDuplicateIds.add(f.filePath)
      } catch (error) {
        console.error('本地资源重复照片关联失败:', error)
      }
    }))
    const newItems: UploadItem[] = deduped.map(f => {
      const duplicate = duplicates[f.hash]
      const linked = linkedDuplicateIds.has(f.filePath)
      return {
        file: f,
        status: f.error ? 'error' : (duplicate ? (linked ? 'done' : 'duplicate') : 'pending'),
        progress: f.error || duplicate ? 100 : 0,
        error: f.error || (duplicate && !linked ? `已存在: ${duplicate.title || ''}` : undefined),
        photoId: linked ? duplicate.id : undefined,
      }
    })
    // 落列表时再按当时的列表收一次：上面那次比对发生在 await CheckDuplicates 之前，
    // 同一批文件在查重期间又被丢进来一次（两批并发）时，两边看到的都是同一份旧列表。
    setItems(prev => {
      const seen = pendingKeyIndex(prev)
      const fresh = newItems.filter((item) => {
        const keys = pendingFileKeys(item.file)
        if (keys.some((key) => seen.has(key))) return false
        keys.forEach((key) => seen.add(key))
        return true
      })
      return fresh.length === 0 ? prev : [...prev, ...fresh]
    })
    setPreparingLabel('')
  }

  const processFiles = async (paths: string[]) => {
    setPreparing(true)
    setPreparingLabel('文件处理中')
    try {
      const prepared: PreparedFile[] = await PrepareUpload(paths)
      await appendPreparedFiles(prepared)
    } catch (err: unknown) {
      console.error('预处理失败:', err)
      toast.error(err instanceof Error ? err.message : '文件预处理失败，请重试')
    } finally {
      setPreparing(false)
      setPreparingLabel('')
    }
  }

  const processLocalAssets = async (assetIds: string[]) => {
    setPreparing(true)
    setPreparingLabel('文件处理中')
    try {
      const prepared: PreparedFile[] = await PrepareLocalAssetUpload(assetIds)
      await appendPreparedFiles(prepared)
    } catch (err: unknown) {
      console.error('本地资源预处理失败:', err)
      toast.error(err instanceof Error ? formatLibraryError(err) : '本地资源预处理失败，请重新检查资源库')
    } finally {
      setPreparing(false)
      setPreparingLabel('')
    }
  }

  const processClipboardFiles = async (files: File[]) => {
    if (clipboardPasteInFlightRef.current) return
    clipboardPasteInFlightRef.current = true
    setPreparing(true)
    setPreparingLabel('正在读取剪贴板图片')
    try {
      if (isMo) {
        // 剪贴板图片本身就是 File：MO云 直接进直传队列，不必绕 Go 落临时文件。
        processBrowserFiles(files)
        toast.success(`已从剪贴板添加 ${files.length} 张图片`)
        return
      }
      const dataURLs = await Promise.all(files.map(readFileAsDataURL))
      const prepared: PreparedFile[] = await PrepareClipboardUpload(
        files.map(file => file.name),
        dataURLs,
      )
      await appendPreparedFiles(prepared)
      toast.success(`已从剪贴板添加 ${prepared.length} 张图片`)
    } catch (err: unknown) {
      console.error('剪贴板图片预处理失败:', err)
      toast.error(err instanceof Error ? err.message : '无法读取剪贴板图片')
    } finally {
      clipboardPasteInFlightRef.current = false
      setPreparing(false)
      setPreparingLabel('')
    }
  }

  useEffect(() => {
    const handlePaste = (event: ClipboardEvent) => {
      if (!dropSurfaceRef.current || dropSurfaceRef.current.getClientRects().length === 0) return
      const imageFiles = Array.from(event.clipboardData?.items || [])
        .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
        .map(item => item.getAsFile())
        .filter((file): file is File => file !== null)
      if (imageFiles.length === 0) return
      event.preventDefault()
      void processClipboardFiles(imageFiles)
    }
    window.addEventListener('paste', handlePaste)
    return () => window.removeEventListener('paste', handlePaste)
    // isMo 进依赖：粘贴的落地方式两朵云不同（Go 落临时文件 vs 浏览器 File 直传），
    // 切换云服务后监听器里的闭包必须换成新的一份。
  }, [isMo])

  useEffect(() => {
    const intent = useUploadIntentStore.getState().consume()
    if (!intent) return
    if (intent.albumId) {
      setSettings((current) => ({ ...current, albumIds: [intent.albumId!] }))
    }
    if (isMo) {
      // 本地资源库/磁盘路径的「上传至」只带资源 id 或路径，而 MO云 直传需要字节
      // （前端读不到磁盘文件）——明确指路，别让用户以为点了没反应。
      if (intent.source === 'local-assets' || intent.paths.length > 0) {
        toast.error('MO云 上传请用「选择文件」或粘贴：本地资源库与磁盘路径无法直传字节')
      }
      return
    }
    if (intent.source === 'local-assets') {
      if (intent.assetIds.length > 0) void processLocalAssets(intent.assetIds)
      return
    }
    if (intent.paths.length > 0) void processFiles(intent.paths)
  }, [isMo, pendingIntent])

  const handleUpload = async () => {
    const pending = items.filter(i => i.status === 'pending')
    if (pending.length === 0) return

    if (isMo) {
      enqueueMoUpload(pending)
      return
    }

    const newTasks = addTasks(
      pending.map(item => ({
        filePath: item.file.filePath,
        assetId: item.file.assetId,
        fileName: item.file.fileName,
        fileSize: item.file.fileSize,
        hash: item.file.hash,
        exif: item.file.exif ?? undefined,
      })),
      {
        title: settings.title,
        tags: settings.tags,
        albumIds: settings.albumIds.length > 0 ? settings.albumIds : undefined,
        storyId: settings.storyId || undefined,
        filmRollId: uploadType === 'film' ? (settings.filmRollId || undefined) : undefined,
        storageSourceId: settings.storageSourceId,
        storageRuntime: settings.storageRuntime,
        storagePluginId: settings.storagePluginId,
        storagePath: settings.storagePath,
        // `/` means the entered path is relative to the bucket root.
        storagePathFull: useCustomPrefix,
        compressEnabled: settings.compressEnabled,
        compressionFormat: settings.compressionFormat,
        maxSizeMB: settings.maxSizeMB,
        showFlag: settings.showFlag,
        stripGPS: settings.stripGPS,
      }
    )

    const taskByPath = new Map(newTasks.map(task => [task.filePath, task]))
    setItems(prev => prev.map(item => {
      const task = taskByPath.get(item.file.filePath)
      return task ? { ...item, status: 'uploading', progress: task.progress, error: undefined, uploadTaskId: task.id } : item
    }))
    setSelectedIds(new Set())
  }

  /**
   * MO云 直传：入队到同一个上传队列（链路在 lib/upload/mo-cloud.ts + UploadQueueContext），
   * 因此与自部署一样有右上角上传进度弹窗、失败重试，且离开本页也会继续传。
   */
  const enqueueMoUpload = (pending: UploadItem[]) => {
    const sources = pending.flatMap(item =>
      item.file.browserFile
        ? [{
            filePath: item.file.filePath,
            fileName: item.file.fileName,
            fileSize: item.file.fileSize,
            file: item.file.browserFile,
          }]
        : [])
    if (sources.length === 0) {
      toast.error('这些待传项没有可直传的字节，请重新选择文件')
      return
    }
    if (sources.length < pending.length) {
      toast.error(`有 ${pending.length - sources.length} 项不是 MO云 直传文件，已跳过`)
    }

    const moTasks = addMoTasks(sources, {
      title: settings.title.trim() || undefined,
      tags: settings.tags,
      albumIds: settings.albumIds,
      storyId: settings.storyId || undefined,
      // 对齐自部署的「在画廊中显示」：MO云 的对应维度是站点元数据 published。
      published: settings.showFlag,
      compressEnabled: settings.compressEnabled,
      compressionFormat: settings.compressionFormat,
      stripGPS: settings.stripGPS,
    })

    // 任务与入参一一对应：挂到列表项上，后续状态/进度由下面的 tasks effect 回写，
    // 与自部署链路完全同一条路径（mapUploadTaskStatus）。
    const taskByPath = new Map(moTasks.map((task, index) => [sources[index].filePath, task]))
    setItems(prev => prev.map(item => {
      const task = taskByPath.get(item.file.filePath)
      return task
        ? { ...item, status: 'uploading', progress: 0, error: undefined, uploadTaskId: task.id, photoId: undefined }
        : item
    }))
    setSelectedIds(new Set())
  }

  useEffect(() => {
    if (tasks.length === 0) return
    const taskById = new Map(tasks.map(task => [task.id, task]))
    setItems(prev => prev.map(item => {
      if (!item.uploadTaskId) return item
      const task = taskById.get(item.uploadTaskId)
      if (!task) return item
      return {
        ...item,
        status: mapUploadTaskStatus(task),
        progress: task.status === 'completed' ? 100 : task.progress,
        error: task.error,
        photoId: task.photoId,
      }
    }))
  }, [tasks])

  const removeItem = (filePath: string) => {
    releasePreviewUrls([filePath])
    setItems(prev => prev.filter(i => i.file.filePath !== filePath))
    setSelectedIds(prev => { const n = new Set(prev); n.delete(filePath); return n })
  }
  const removeSelected = () => {
    releasePreviewUrls(selectedIds)
    setItems(prev => prev.filter(i => !selectedIds.has(i.file.filePath)))
    setSelectedIds(new Set())
  }
  const clearAll = () => {
    releasePreviewUrls([...objectUrlsRef.current.keys()])
    setItems([])
    setSelectedIds(new Set())
  }
  const toggleSelect = (filePath: string) => { setSelectedIds(prev => { const n = new Set(prev); if (n.has(filePath)) n.delete(filePath); else n.add(filePath); return n }) }
  const toggleSelectAll = () => { if (selectedIds.size === items.length) setSelectedIds(new Set()); else setSelectedIds(new Set(items.map(i => i.file.filePath))) }

  // 参数面板交回整份参数：字段名与 UploadSettings 已经对齐（两边都是
  // compressEnabled/stripGPS），只把面板不管的 storageRuntime 留在本页，
  // 并沿用 store 持久化链路。两个回调都用 useCallback/useMemo 稳定引用，
  // 避免面板的汇总 effect 反复重跑。
  const handlePanelSettingsChange = useCallback((next: UploadParamsSettings) => {
    setSettings(prev => ({
      ...prev,
      title: next.title,
      tags: next.tags,
      albumIds: next.albumIds,
      storyId: next.storyId,
      filmRollId: next.filmRollId,
      storageSourceId: next.storageSourceId,
      storagePluginId: next.storagePluginId,
      storagePath: next.storagePath,
      compressEnabled: next.compressEnabled,
      compressionFormat: next.compressionFormat,
      maxSizeMB: next.maxSizeMB,
      showFlag: next.showFlag,
      stripGPS: next.stripGPS,
    }))
    setUseCustomPrefix(next.storagePathFull)
  }, [])

  const panelInitialSettings = useMemo<Partial<UploadParamsSettings>>(() => ({
    title: settings.title,
    tags: settings.tags,
    albumIds: settings.albumIds,
    storyId: settings.storyId,
    filmRollId: settings.filmRollId,
    storageSourceId: settings.storageSourceId,
    storagePluginId: settings.storagePluginId,
    storagePath: settings.storagePath,
    storagePathFull: useCustomPrefix,
    compressEnabled: settings.compressEnabled,
    compressionFormat: settings.compressionFormat,
    maxSizeMB: settings.maxSizeMB,
    showFlag: settings.showFlag,
    stripGPS: settings.stripGPS,
  }), [settings, useCustomPrefix])

  const pendingCount = items.filter(i => i.status === 'pending').length
  const doneCount = items.filter(i => i.status === 'done').length

  return (
    <>
      {/* 上传目标（自部署 / MO云 官方）作为角标挂在资源库顶栏标题右侧（见 ResourceLibrary），
          这里只保留自部署的数码 / 胶片切换；MO云 没有胶片元数据，整条收起。 */}
      {capabilities.photoTypeFilter && (
        <div className="flex shrink-0 items-center border-b border-border/70 px-6 py-2">
          <SegmentedTabs
            size="sm"
            fill={false}
            ariaLabel={language === 'zh' ? '照片类型' : 'Photo type'}
            value={uploadType}
            onChange={setUploadType}
            options={[
              { value: 'digital' as const, label: t('admin.photos_type_digital', language), icon: Camera },
              { value: 'film' as const, label: t('admin.photos_type_film', language), icon: Film },
            ]}
          />
        </div>
      )}

      <ScrollArea viewportRef={dropSurfaceRef} data-file-drop-target="drop" className="flex-1 min-h-0" orientation="both">
        <div className="grid grid-cols-1 gap-8 p-6 max-w-[1600px] lg:h-full lg:min-h-0 lg:grid-cols-12">
          {/* 左侧：上传设置。窄屏跟随文档滚动；宽屏时两列锁在可视区内，这一列自己滚 */}
          <ScrollArea className="lg:col-span-5 lg:min-h-0 ">
            <div className="space-y-4">
              <div className="rounded-xl border p-5 space-y-4" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}>
                <h3 className="text-xs font-bold uppercase tracking-widest" style={{ color: 'var(--muted-foreground)' }}>上传设置</h3>

                {/* 参数表单与「文章创作 → 上传设置」弹窗共用同一份实现
                    （components/admin/UploadParamsPanel.tsx）：选项数据与存储源取数都在面板内，
                    本页只把面板交回的参数映射成 UploadSettings 并持久化草稿。 */}
                <UploadParamsPanel
                  service={cloudService}
                  mode={isMo ? 'digital' : uploadType}
                  fileCount={items.length}
                  onSettingsChange={handlePanelSettingsChange}
                  initialSettings={panelInitialSettings}
                  showStorage={!isMo}
                  titleRequired
                  galleryVisibilityLabel={isMo ? '在站点中展示' : undefined}
                />
              </div>

              {/* 上传按钮：自部署必须先选存储源（目标位置），MO云 直传官网云相册无需选源 */}
              <Button onClick={handleUpload}
                disabled={pendingCount === 0 || (!isMo && !settings.storageSourceId)}
                className="h-auto w-full gap-2 rounded-xl px-4 py-3 text-sm font-medium disabled:opacity-40"
                style={{ backgroundColor: 'var(--primary)', color: 'var(--primary-foreground)' }}>
                <CloudUpload size={16} className="size-4" />
                {isMo
                  ? `上传 ${pendingCount} 个文件到 MO云`
                  : (!settings.storageSourceId ? '请先选择存储源' : `上传 ${pendingCount} 个文件到站点云`)}
              </Button>
            </div>
          </ScrollArea>

          {/* 右侧：文件列表。宽屏下卡片吃满列高、不随文件数变高：表头与「继续添加」
              固定在卡片上下两端，只有中间的列表滚动（`lg:min-h-0` 抵掉窄屏的
              600px 最小高度，窗口再矮也不会把卡片顶出可视区）。 */}
          <div className="lg:col-span-7 lg:flex lg:min-h-0 lg:flex-col">
            <div
              className={`flex min-h-[600px] flex-col rounded-xl border-2 border-dashed transition-all lg:min-h-0 lg:flex-1 ${isDragging ? 'border-primary bg-primary/5' : ''}`}
              data-file-drop-target="drop"
              style={{ borderColor: isDragging ? undefined : 'var(--border)' } as React.CSSProperties}
              // MO云 直传的字节只能来自浏览器 File：投放由窗口级 drop 监听统一接住
              // （整页任意位置都收），这里只负责悬停高亮。
              // 自部署模式不接管——原生投放经 Go 桥接的 app:files-dropped 回来（带路径）。
              onDragOver={isMo ? (e) => { e.preventDefault(); setIsDragging(true) } : undefined}
              onDragLeave={isMo ? (e) => { e.preventDefault(); if (e.currentTarget === e.target) setIsDragging(false) } : undefined}
            >
              {items.length > 0 ? (
                <div className="flex min-h-0 flex-1 flex-col p-5">
                  <div className="flex items-center justify-between shrink-0 mb-4 pb-3 border-b" style={{ borderColor: 'var(--border)' }}>
                    <div className="flex items-center gap-3">
                      <Checkbox checked={items.length > 0 && selectedIds.size === items.length}
                        onCheckedChange={() => toggleSelectAll()} className="rounded" />
                      <span className="text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>
                        {selectedIds.size > 0 ? `已选 ${selectedIds.size} 项` : `${items.length} 个文件`}
                      </span>
                      {selectedIds.size > 0 && (
                        <Button variant="ghost" size="icon-sm" onClick={removeSelected} className="rounded-md text-destructive hover:bg-destructive/10 hover:text-destructive">
                          <Trash2 size={14} className="size-3.5" />
                        </Button>
                      )}
                    </div>
                    <Button variant="ghost" onClick={clearAll} className="h-auto px-0 text-xs font-normal text-muted-foreground hover:bg-transparent hover:underline">清空全部</Button>
                  </div>

                  {/* 列表是唯一的滚动区：文件再多也只在这里滚，卡片高度不变 */}
                  <ScrollArea className="min-h-0 flex-1" contentClassName="space-y-0.5 pr-1">
                    {items.map(item => (
                      <FileItem key={item.file.filePath} item={item}
                        selected={selectedIds.has(item.file.filePath)}
                        onSelect={() => toggleSelect(item.file.filePath)}
                        onRemove={() => removeItem(item.file.filePath)}
                        onPreview={() => setPreviewFile(
                          item.file.previewUrl
                            ? { url: item.file.previewUrl, name: item.file.fileName }
                            : { path: item.file.filePath, name: item.file.fileName },
                        )} />
                    ))}
                  </ScrollArea>

                  <Button variant="outline" onClick={handleFileDialog}
                    className="mt-4 h-auto w-full shrink-0 flex-col gap-0 rounded-xl border-2 border-dashed py-6 text-center font-normal hover:border-solid">
                    <Upload className="mx-auto mb-1.5 size-5 text-muted-foreground/30" />
                    <p className="text-xs font-normal text-muted-foreground">{preparingLabel || (isMo ? '点击或粘贴图片以继续添加（拖拽投递只带路径，无法直传）' : '点击、拖拽或粘贴图片以继续添加')}</p>
                  </Button>
                </div>
              ) : (
                <Button variant="ghost" onClick={handleFileDialog}
                  className="h-full min-h-[600px] w-full flex-col gap-0 rounded-xl font-normal hover:bg-transparent lg:min-h-0">
                  <div className="relative mb-6">
                    <div className="w-20 h-20 rounded-2xl flex items-center justify-center bg-muted">
                      <ImageIcon className="size-8 text-muted-foreground" />
                    </div>
                    {preparing && (
                      <div className="absolute -bottom-1 -right-1 w-6 h-6 rounded-full flex items-center justify-center border-2 border-border bg-background">
                        <Loader2 className="size-3 animate-spin" />
                      </div>
                    )}
                  </div>
                  <p className="text-sm font-medium mb-1.5">{preparingLabel || (isMo ? '粘贴照片到此处，或点击选择文件' : '拖拽、粘贴照片到此处，或点击选择文件')}</p>
                  <p className="text-xs font-normal text-muted-foreground">
                    {isMo
                      ? `直传 MO云空间 · JPG、PNG、WebP 等 · 单图上限 ${formatSize(CLOUD_MAX_FILE_BYTES)}`
                      : '支持 JPG、PNG、WebP、AVIF、TIFF 格式'}
                  </p>
                </Button>
              )}
            </div>
          </div>
        </div>
      </ScrollArea>

      <input ref={fileInputRef} type="file" multiple accept="image/*" className="hidden"
        // MO云 直传走的就是这个浏览器 FileList，必须清掉 value 才能再次选同一批文件。
        onChange={e => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ''
          handleSelectFiles(files)
        }} />

      {/* 图片预览弹窗 */}
      {previewFile && (
        <PreviewModal
          filePath={previewFile.path}
          srcUrl={previewFile.url}
          fileName={previewFile.name}
          onClose={() => setPreviewFile(null)}
        />
      )}
    </>
  )
}

// ─── PreviewModal ─────────────────────────────────────

function PreviewModal({ filePath, srcUrl, fileName, onClose }: { filePath?: string; srcUrl?: string; fileName: string; onClose: () => void }) {
  const [src, setSrc] = useState<string | null>(srcUrl ?? null)
  const [loading, setLoading] = useState(!srcUrl)

  useCachedPageEffect(() => {
    // MO云 待传项已有 object URL，直接展示；自部署按磁盘路径向 Go 要大图。
    if (srcUrl || !filePath) return
    setLoading(true)
    void GetFileThumbnail(filePath)
      .then((dataUrl: string) => { setSrc(dataUrl); setLoading(false) })
      .catch(() => setLoading(false))
  }, [filePath, srcUrl])

  // Escape 关闭、点遮罩关闭由 Dialog 提供，原来的 window.keydown 监听已删除
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        showCloseButton={false}
        className="z-50 flex max-h-[90vh] w-auto sm:max-w-[90vw] flex-col gap-0 overflow-hidden rounded-lg bg-black/80 p-0 text-white shadow-none ring-0 border-0 backdrop-blur-sm"
      >
        <DialogTitle className="sr-only">{fileName}</DialogTitle>
        <div className="flex items-center justify-between px-4 py-2 text-white">
          <span className="text-sm truncate">{fileName}</span>
          <Button variant="ghost" size="icon-sm" onClick={onClose}
            className="rounded-lg text-white hover:bg-white/10 hover:text-white">
            <X className="size-4" />
          </Button>
        </div>
        <div className="flex-1 flex items-center justify-center overflow-hidden">
          {loading ? (
            <Loader2 className="size-8 text-white animate-spin" />
          ) : src ? (
            <img src={src} alt={fileName} className="max-w-full max-h-[80vh] object-contain rounded-lg" />
          ) : (
            <p className="text-white/60">无法加载图片</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function mapUploadTaskStatus(task: UploadTask): UploadItem['status'] {
  if (task.status === 'completed') return 'done'
  if (task.status === 'failed') return 'error'
  if (task.status === 'checking') return 'checking'
  if (task.status === 'syncing') return 'syncing'
  if (task.status === 'compressing') return 'compressing'
  return task.status
}

// ─── FileItem ─────────────────────────────────────────

function FileItem({ item, selected, onSelect, onRemove, onPreview }: {
  item: UploadItem; selected: boolean; onSelect: () => void; onRemove: () => void; onPreview: () => void
}) {
  const [localThumbnail, setLocalThumbnail] = useState<string | null>(null)

  useCachedPageEffect(() => {
    // MO云 直传项没有磁盘路径：缩略图直接用 File 的 object URL（见 processBrowserFiles）。
    if (item.file.previewUrl) return
    void GetFileThumbnail(item.file.filePath)
      .then((dataUrl: string) => setLocalThumbnail(dataUrl))
      .catch(() => {})
  }, [item.file.filePath, item.file.previewUrl])

  const thumbnail = item.file.previewUrl ?? localThumbnail

  const statusIcon = {
    pending: <FileImage size={14} style={{ color: 'var(--muted-foreground)' }} />,
    checking: <Loader2 size={14} className="animate-spin text-sky-500" />,
    syncing: <Loader2 size={14} className="animate-spin text-sky-500" />,
    compressing: <Loader2 size={14} className="animate-spin text-amber-500" />,
    uploading: <Loader2 size={14} className="animate-spin" />,
    done: <CheckCircle size={14} className="text-green-500" />,
    error: <AlertCircle size={14} style={{ color: 'var(--destructive)' }} />,
    duplicate: <AlertCircle size={14} className="text-yellow-500" />,
  }[item.status]

  const progress = Math.max(0, Math.min(100, item.progress ?? 0))
  const progressColor = {
    pending: 'transparent',
    checking: 'color-mix(in srgb, #0ea5e9 18%, transparent)',
    syncing: 'color-mix(in srgb, #0ea5e9 18%, transparent)',
    compressing: 'color-mix(in srgb, #f59e0b 18%, transparent)',
    uploading: 'color-mix(in srgb, var(--primary) 22%, transparent)',
    done: 'rgba(34, 197, 94, 0.18)',
    error: 'color-mix(in srgb, var(--destructive) 18%, transparent)',
    duplicate: 'rgba(234, 179, 8, 0.18)',
  }[item.status]

  return (
    <div className={`group relative overflow-hidden flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all ${selected ? 'bg-primary/5' : 'hover:bg-muted/30'}`}>
      {progress > 0 && (
        <div
          className="absolute inset-y-0 left-0 pointer-events-none transition-all duration-300"
          style={{ width: `${progress}%`, backgroundColor: progressColor }}
        />
      )}
      <GripVertical size={12} style={{ color: 'var(--muted-foreground)' }} className="relative z-10 opacity-0 group-hover:opacity-40 transition-opacity shrink-0 cursor-grab" />
      <Checkbox checked={selected} onCheckedChange={() => onSelect()} className="relative z-10 shrink-0" />

      <div className="relative z-10 w-10 h-10 rounded-md overflow-hidden shrink-0 group/thumb" style={{ backgroundColor: 'var(--muted)' }}>
        {thumbnail ? <img src={thumbnail} alt="" className="w-full h-full object-cover" /> : <div className="w-full h-full flex items-center justify-center"><ImageIcon size={14} style={{ color: 'var(--muted-foreground)' }} className="opacity-30" /></div>}
        {item.file.isLivePhoto && (
          <div className="absolute top-0.5 right-0.5 z-20">
            <LivePhotoIcon size={10} className="text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.6)]" />
          </div>
        )}
        <Button variant="ghost" size="icon-xs" onClick={onPreview} aria-label={item.file.fileName}
          className="absolute inset-0 size-auto rounded-md bg-black/40 opacity-0 backdrop-blur-none transition-opacity hover:bg-black/40 group-hover/thumb:opacity-100">
          <Maximize2 className="size-3 text-white" />
        </Button>
      </div>

      <div className="relative z-10 flex-1 min-w-0">
        <p className="text-sm truncate">{item.file.fileName}</p>
        <p className="text-[11px] font-mono" style={{ color: 'var(--muted-foreground)' }}>
          {formatSize(item.file.fileSize)}
          {item.status === 'checking' && ' · 查重中'}
          {item.status === 'syncing' && ' · 信息同步中'}
          {item.status === 'compressing' && ' · 压缩中'}
          {item.status === 'uploading' && ` · 上传中 ${progress}%`}
          {item.file.exif?.cameraModel && ` · ${item.file.exif.cameraModel}`}
          {item.file.exif?.focalLength && ` · ${item.file.exif.focalLength}`}
          {item.file.exif?.aperture && ` · ${item.file.exif.aperture}`}
          {item.file.exif?.iso && ` · ISO ${item.file.exif.iso}`}
        </p>
        {item.error && <p className="text-[11px] mt-0.5" style={{ color: item.status === 'duplicate' ? '#eab308' : 'var(--destructive)' }}>{item.error}</p>}
      </div>

      <div className="relative z-10 flex items-center gap-1.5 shrink-0">
        {statusIcon}
        <Button variant="ghost" size="icon-xs" onClick={onRemove} aria-label="移除"
          className="rounded p-1 text-muted-foreground opacity-0 transition-all hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100">
          <X className="size-3" />
        </Button>
      </div>
    </div>
  )
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
}

function readFileAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string'
      ? resolve(reader.result)
      : reject(new Error('无法读取剪贴板图片'))
    reader.onerror = () => reject(reader.error || new Error('无法读取剪贴板图片'))
    reader.readAsDataURL(file)
  })
}
import { definedRecord } from '@/lib/desktop/wails-contracts'
