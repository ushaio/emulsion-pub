import { createContext, useContext, useState, useCallback, useRef, useEffect } from 'react'
import type { ReactNode } from 'react'
import { toast } from 'sonner'
import { addPhotosToAlbum, addPhotosToStory } from '@/lib/api'
import { getErrorMessage, isAuthError } from '@/lib/session/auth-errors'
import { invalidateDesktopCache } from '@/lib/cache/app-cache'
import { isCloudLoginRequired } from '@/lib/official/cloud'
import { uploadMoCloudPhoto, type MoUploadTargets } from '@/lib/upload/mo-cloud'
import { useAuth } from './AuthContext'
import {CheckDuplicates, GetStorageSources, SetLocalAssetCloudLink, UploadFile, UploadLocalAsset} from '@/../bindings/mo-gallery-desktop/app'
import { formatLibraryError } from '@/features/library/local/api'
import * as image from '@/../bindings/mo-gallery-desktop/image/models'
import { Events } from '@wailsio/runtime'

type UploadExifData = Omit<image.ExifData, 'convertValues'>

export type UploadTaskStatus = 'pending' | 'checking' | 'syncing' | 'compressing' | 'uploading' | 'completed' | 'failed'

/**
 * 队列内哈希/EXIF 表的键：本地资源库项优先用 assetId（Go 侧按 assetId 读盘，
 * 草稿恢复出来的项可能还没补上 filePath），其余用文件路径。
 * 与 uploadSingleFile 里选 UploadLocalAsset / UploadFile 的口径保持一致，
 * 否则多个缺路径的项会全部落在空串这一个键上互相覆盖。
 */
function taskSourceKey(task: Pick<UploadTask, 'assetId' | 'filePath'>): string {
  return task.assetId || task.filePath
}

export interface UploadTask {
  id: string
  filePath: string
  assetId?: string
  fileName: string
  fileSize: number
  checkDuplicate?: boolean
  status: UploadTaskStatus
  progress: number
  error?: string
  photoId?: string
  // True only when the task finished by linking a local-library asset to a
  // photo that already existed in the cloud (no bytes were uploaded).
  synced?: boolean
  uploaded?: number
  uploadTotal?: number
  /**
   * 链路来源：缺省 = 自部署（Go 上传管线，字节由 Go 按 filePath/assetId 读盘）；
   * `mo-cloud` = MO云 前端直传官网（字节是内存里的 File，见 lib/upload/mo-cloud.ts）。
   * 两条链路共用这一个队列，因此共用上传进度弹窗、重试与跨页面继续。
   */
  source?: 'site' | 'mo-cloud'
  /** MO云 秒传命中（官网已有同哈希图片，未传输字节）。 */
  deduped?: boolean
  /** MO云 直传任务的本地预览（object URL）；自部署任务由弹窗按 filePath 向 Go 取缩略图。 */
  thumbnailUrl?: string
}

interface UploadQueueContextType {
  tasks: UploadTask[]
  isUploading: boolean
  addTasks: (files: Array<{ filePath: string; assetId?: string; fileName: string; fileSize: number; hash: string; exif?: UploadExifData; checkDuplicate?: boolean }>, settings: UploadSettings) => UploadTask[]
  /**
   * 入队一批 MO云 直传任务（字节随任务一起交给队列，因此离开上传页也不会中断）。
   * 返回的任务与入参一一对应，调用方据此把本地列表项挂到任务上。
   */
  addMoTasks: (files: Array<{ filePath: string; fileName: string; fileSize: number; file: File }>, targets: MoUploadTargets) => UploadTask[]
  retryTask: (taskId: string) => void
  retryAllFailed: () => void
  removeTask: (taskId: string) => void
  /** 只清「成功」的任务。等待上传结果的模块依赖这个收窄语义，不要扩大。 */
  clearCompleted: () => void
  /** 收走整个浮窗：成功与失败的都移除，进行中的留下继续传。 */
  dismissFinished: () => void
  /**
   * 读取队列的实时权威状态（tasksRef），而非渲染用的 tasks state。
   * 调用方在异步流程里需要「当前」进度时（例如等待本批任务终态后再插入 Markdown）
   * 必须用这个：闭包捕获的 tasks 会停留在派发那一刻，永远看不到后续状态迁移。
   */
  getTasks: () => UploadTask[]
}

/** 队列内的上传设置形状（编辑器的「待传素材」经 toQueueSettings 换算成它）。 */
export interface UploadSettings {
  title: string
  tags: string[]
  albumIds?: string[]
  storyId?: string
  filmRollId?: string
  storageSourceId: string
  storageRuntime?: 'web' | 'desktop-plugin'
  storagePluginId?: string
  storagePath: string
  compressEnabled: boolean
  compressionFormat?: 'webp' | 'avif'
  maxSizeMB: number
  showFlag: boolean
  stripGPS: boolean
  storagePathFull?: boolean
}

const CONCURRENCY = 3

const UploadQueueContext = createContext<UploadQueueContextType | null>(null)

export function useUploadQueue() {
  const ctx = useContext(UploadQueueContext)
  if (!ctx) throw new Error('useUploadQueue must be used within UploadQueueProvider')
  return ctx
}

export function UploadQueueProvider({ children }: { children: ReactNode }) {
  const { token } = useAuth()
  const [tasks, setTasks] = useState<UploadTask[]>([])
  const [isUploading, setIsUploading] = useState(false)
  // tasksRef 是队列状态的唯一权威来源；tasks state 仅用于渲染。
  // processQueue 的副作用（启动上传）绝不能放进 setTasks 的 updater：
  // React 会在 StrictMode/并发渲染下重复调用 updater，导致同一文件被上传两次。
  const tasksRef = useRef<UploadTask[]>([])
  const activeCountRef = useRef(0)
  const startedIdsRef = useRef<Set<string>>(new Set())
  // 设置按任务绑定：后加入的批次可能带不同设置（showFlag/标签/存储等），
  // 共用一个全局设置会让上一批还在排队的任务用新批次的设置上传。
  const taskSettingsRef = useRef<Map<string, UploadSettings>>(new Map())
  const hashesRef = useRef<Map<string, string>>(new Map())
  const exifsRef = useRef<Map<string, UploadExifData>>(new Map())
  const tokenRef = useRef('')

  // ── MO云 直传任务（前端链路）──
  // 字节（浏览器 File）进不了 Go 队列，因此随任务存在这里：任务被移除/清空前一直保留，
  // 于是「重试」和「离开上传页继续传」都不需要用户重新选文件。
  const moFilesRef = useRef<Map<string, File>>(new Map())
  const moTargetsRef = useRef<Map<string, MoUploadTargets>>(new Map())
  const moObjectUrlsRef = useRef<Map<string, string>>(new Map())
  const moActiveCountRef = useRef(0)

  const releaseMoTask = useCallback((taskId: string) => {
    moFilesRef.current.delete(taskId)
    moTargetsRef.current.delete(taskId)
    const url = moObjectUrlsRef.current.get(taskId)
    if (url) {
      URL.revokeObjectURL(url)
      moObjectUrlsRef.current.delete(taskId)
    }
  }, [])

  useEffect(() => {
    tokenRef.current = token || ''
  }, [token])

  const patchTasks = useCallback((updater: (prev: UploadTask[]) => UploadTask[]) => {
    tasksRef.current = updater(tasksRef.current)
    setTasks(tasksRef.current)
  }, [])

  const updateTask = useCallback((id: string, patch: Partial<UploadTask>) => {
    patchTasks(prev => prev.map(t => t.id === id ? { ...t, ...patch } : t))
  }, [patchTasks])

  // Subscribe to the phase events emitted by the Go upload pipeline so the queue
  // reflects the real "compressing" vs "uploading" state instead of a timer.
  useEffect(() => {
    const unsubscribe = Events.On('upload:progress', (event) => {
      const payload = event.data as {
        taskId?: string
        phase?: string
        progress?: number
        uploaded?: number
        total?: number
      } | undefined
      const taskId = payload?.taskId
      if (!taskId) return
      const task = tasksRef.current.find(t => t.id === taskId)
      if (!task || task.status === 'completed' || task.status === 'failed') return
      if (payload.phase === 'compressing') {
        updateTask(taskId, { status: 'compressing', progress: 0, error: undefined })
      } else if (payload.phase === 'uploading') {
        // The backend reports real byte-based progress per transfer chunk.
        // Clamp monotonically so a fresh event after a quiet phase (thumbnail
        // encode, server registration) can never drag the bar backwards.
        const incoming = typeof payload.progress === 'number' ? payload.progress : 5
        updateTask(taskId, {
          status: 'uploading',
          progress: Math.max(task.progress ?? 0, incoming),
          uploaded: payload.uploaded,
          uploadTotal: payload.total,
          error: undefined,
        })
      }
    })
    return () => { unsubscribe() }
  }, [updateTask])

  const uploadSingleFile = useCallback(async (task: UploadTask, settings: UploadSettings) => {
    const hash = hashesRef.current.get(taskSourceKey(task)) || ''
    try {
      if (task.checkDuplicate && hash) {
        updateTask(task.id, { status: 'checking', progress: 0, error: undefined })
        const duplicateResult = await CheckDuplicates([hash])
        const duplicate = duplicateResult?.duplicates?.[hash]
        if (duplicate) {
          // For local library assets, update the cloud link even when the
          // photo already exists on the server, so the local asset reflects
          // its uploaded state.
          if (task.assetId) {
            updateTask(task.id, { status: 'syncing', progress: 50, error: undefined })
            try {
              await SetLocalAssetCloudLink(task.assetId, duplicate.id, '')
            } catch {
              // Cloud link update is best-effort; the periodic cloud sync
              // will repair it later.
            }
          }
          updateTask(task.id, task.assetId
            ? { status: 'completed', progress: 100, error: undefined, photoId: duplicate.id, synced: true }
            : { status: 'completed', progress: 100, error: `已存在: ${duplicate.title || ''}` })
          activeCountRef.current--
          processQueue()
          return
        }
      }

      // Baseline phase before the blocking upload call. The Go pipeline emits
      // "upload:progress" events that refine this to the real phase.
      if (settings.compressEnabled) {
        updateTask(task.id, { status: 'compressing', progress: 0, error: undefined })
      } else {
        updateTask(task.id, { status: 'uploading', progress: 5 })
      }
    } catch (err: unknown) {
      if (isAuthError(err)) {
        tokenRef.current = ''
        startedIdsRef.current.delete(task.id)
        updateTask(task.id, { status: 'pending', progress: 0, error: undefined })
        activeCountRef.current--
        processQueue()
        return
      }
      updateTask(task.id, { status: 'failed', progress: 0, error: formatLibraryError(err) })
      activeCountRef.current--
      processQueue()
      return
    }

    const progressTimer = window.setInterval(() => {
      patchTasks(prev => prev.map(t => {
        if (t.id !== task.id || t.status !== 'uploading') return t
        return { ...t, progress: Math.min(95, t.progress + Math.max(1, Math.round((95 - t.progress) * 0.08))) }
      }))
    }, 500)
    try {
      // 存储源兜底：调用方可能没带存储源（故事编辑器「发布并上传」的补传、草稿恢复出来的
      // 本地库待传项等），而 Go 侧会直接以「桌面存储源不能为空」失败。这里与上传参数面板
      // 同一口径，退回第一个「插件已安装且已启用」的存储源；一个都没有时才给出可读提示。
      let storageSourceId = settings.storageSourceId
      if (!storageSourceId) {
        try {
          const sources = await GetStorageSources()
          const first = (sources || []).find(source => source.pluginInstalled !== false && source.pluginEnabled !== false)
          storageSourceId = first?.id || ''
        } catch {
          // 清单取不到时保持为空，交给下面的可读报错
        }
        if (!storageSourceId) {
          updateTask(task.id, { status: 'failed', progress: 0, error: '暂无可用存储源，请先在设置中启用存储源后重试' })
          return
        }
      }
      const exif = new image.ExifData(exifsRef.current.get(taskSourceKey(task)) || {})
      // 本地资源库资产：assetId 只在「某个已打开的库」里有意义，而队列项可能在该库被关闭、
      // 或换成别的库之后才真正执行。所以连同这张图的原始文件路径一起交给 Go——由它按路径
      // 反查这张图所属的资源库并自动打开，而不是以 NO_ACTIVE_LIBRARY 直接失败。
      const uploadSettings: Parameters<typeof UploadFile>[1] = {
        taskId: task.id,
        title: settings.title || task.fileName,
        tags: settings.tags,
        filmRollId: settings.filmRollId || '',
        storageRuntime: 'desktop-plugin',
        storagePluginId: settings.storagePluginId || '',
        storageSourceId,
        storageProvider: '',
        storagePath: settings.storagePath || '',
        storagePathFull: Boolean(settings.storagePathFull),
        compressEnabled: settings.compressEnabled,
        compressionFormat: settings.compressionFormat || 'avif',
        maxSizeMB: settings.maxSizeMB,
        showFlag: settings.showFlag,
        stripGPS: settings.stripGPS,
        originFlag: 'desktop',
      }
      const result = task.assetId
        ? await UploadLocalAsset(task.assetId, task.filePath, uploadSettings, hash, exif)
        : await UploadFile(task.filePath, uploadSettings, hash, exif)

      if (result?.isDuplicate) {
        const existingPhotoId = result.existing?.id
        updateTask(task.id, task.assetId && existingPhotoId
          ? { status: 'completed', progress: 100, error: undefined, photoId: existingPhotoId, synced: true }
          : { status: 'completed', progress: 100, error: `已存在: ${result.existing?.title || ''}` })
      } else if (result?.success && result.photo?.id) {
        const photoId = result.photo.id
        updateTask(task.id, { status: 'completed', progress: 100, photoId })
        invalidateDesktopCache(['overview', 'equipment', 'photos', 'albums', 'tags', 'film-rolls', 'stories'])

        // ── 补偿调用：关联相册/故事 ──────────────────────────────────
        // Go UploadSettings 不包含 albumIds/storyId，所以在此处通过 HTTP
        // 直连 Web API 完成关联（模式参考故事编辑器 useStoryEditorActions.ts:323）
        const compensationToken = tokenRef.current
        if (compensationToken) {
          // 关联到相册（失败不影响上传成功状态，提示用户手动补救）
          if (settings.albumIds?.length) {
            for (const albumId of settings.albumIds) {
              try {
                await addPhotosToAlbum(compensationToken, albumId, [photoId])
              } catch (err) {
                if (isAuthError(err)) {
                  tokenRef.current = ''
                  return
                }
                console.error(`关联相册 ${albumId} 失败:`, err)
                // 把服务端的原因一并带出来。只说「失败」等于什么都不说 ——
                // 相册不存在、照片不存在、参数格式不对，用户能做的补救完全不同，
                // 而这些信息全都在 getErrorMessage(err) 里。
                toast.error(`「${task.fileName}」已上传，但添加到相册失败：${getErrorMessage(err)}。请到相册页手动添加`)
              }
            }
          }

          // 关联到故事
          if (settings.storyId) {
            try {
              await addPhotosToStory(compensationToken, settings.storyId, [photoId])
            } catch (err) {
              if (isAuthError(err)) {
                tokenRef.current = ''
                return
              }
              console.error(`关联故事 ${settings.storyId} 失败:`, err)
              toast.error(`「${task.fileName}」已上传，但关联故事失败：${getErrorMessage(err)}。请到故事编辑器手动添加`)
            }
          }
        }
      } else {
        updateTask(task.id, { status: 'failed', progress: 0, error: result?.error || '上传失败' })
      }
    } catch (err: unknown) {
      if (isAuthError(err)) {
        tokenRef.current = ''
        startedIdsRef.current.delete(task.id)
        updateTask(task.id, { status: 'pending', progress: 0, error: undefined })
        return
      }
      updateTask(task.id, { status: 'failed', progress: 0, error: formatLibraryError(err) })
    } finally {
      window.clearInterval(progressTimer)
      activeCountRef.current--
      processQueue()
    }
  }, [updateTask, patchTasks])

  /**
   * 执行一件 MO云 直传任务。与自部署任务的差别只在「谁读字节」：这里字节就在
   * File 里，压缩/GPS/哈希/秒传/直传全在前端完成（见 lib/upload/mo-cloud.ts）。
   */
  const uploadMoTask = useCallback(async (task: UploadTask) => {
    const file = moFilesRef.current.get(task.id)
    const targets = moTargetsRef.current.get(task.id)
    if (!file || !targets) {
      updateTask(task.id, { status: 'failed', progress: 0, error: '内部错误：缺少直传文件' })
      return
    }
    try {
      const result = await uploadMoCloudPhoto(file, targets, (patch) => {
        if (patch.status === 'processing') {
          updateTask(task.id, { status: 'compressing', progress: 0, error: undefined })
        } else if (patch.status === 'uploading') {
          updateTask(task.id, {
            status: 'uploading',
            progress: Math.round((patch.progress ?? 0) * 100),
            error: undefined,
          })
        }
      })
      updateTask(task.id, {
        status: 'completed',
        progress: 100,
        error: undefined,
        photoId: result.photoId,
        deduped: result.deduped,
      })
      invalidateDesktopCache(['overview', 'photos', 'albums', 'tags', 'film-rolls', 'stories'])
    } catch (err: unknown) {
      if (isCloudLoginRequired(err)) {
        // 官方会话失效：任务退回待传，重新登录后点重试即可（与站点会话失效同构）。
        startedIdsRef.current.delete(task.id)
        updateTask(task.id, { status: 'pending', progress: 0, error: '官方登录已过期，请重新登录后重试' })
        return
      }
      updateTask(task.id, { status: 'failed', progress: 0, error: getErrorMessage(err) })
    } finally {
      moActiveCountRef.current -= 1
      processMoQueue()
    }
  }, [updateTask])

  const processQueue = useCallback(() => {
    if (!tokenRef.current) {
      // 站点会话不在不影响 MO云 直传任务：只有两条链路都空闲才算整队结束。
      if (moActiveCountRef.current === 0) setIsUploading(false)
      return
    }

    const pending = tasksRef.current.filter(
      t => t.source !== 'mo-cloud' && t.status === 'pending' && !startedIdsRef.current.has(t.id)
    )
    const slots = CONCURRENCY - activeCountRef.current
    if (slots <= 0 || pending.length === 0) {
      if (
        activeCountRef.current === 0
        && moActiveCountRef.current === 0
        && tasksRef.current.every(t => t.status !== 'pending')
      ) {
        setIsUploading(false)
      }
      return
    }

    for (const task of pending.slice(0, slots)) {
      const settings = taskSettingsRef.current.get(task.id)
      if (!settings) {
        updateTask(task.id, { status: 'failed', progress: 0, error: '内部错误：缺少上传设置' })
        continue
      }
      startedIdsRef.current.add(task.id)
      activeCountRef.current++
      uploadSingleFile(task, settings)
    }
  }, [uploadSingleFile, updateTask])

  /**
   * 推进 MO云 直传任务：与自部署任务共用同一个队列与并发上限，只是执行器不同
   * （uploadMoTask 在前端读 File 直传，uploadSingleFile 调 Go 上传管线）。
   */
  const processMoQueue = useCallback(() => {
    const pending = tasksRef.current.filter(
      t => t.source === 'mo-cloud' && t.status === 'pending' && !startedIdsRef.current.has(t.id)
    )
    const slots = CONCURRENCY - moActiveCountRef.current
    if (slots <= 0 || pending.length === 0) {
      if (
        moActiveCountRef.current === 0
        && activeCountRef.current === 0
        && tasksRef.current.every(t => t.status !== 'pending')
      ) {
        setIsUploading(false)
      }
      return
    }

    for (const task of pending.slice(0, slots)) {
      startedIdsRef.current.add(task.id)
      moActiveCountRef.current++
      void uploadMoTask(task)
    }
  }, [uploadMoTask])

  const addMoTasks = useCallback((files: Array<{ filePath: string; fileName: string; fileSize: number; file: File }>, targets: MoUploadTargets) => {
    const newTasks: UploadTask[] = files.map(f => {
      const thumbnailUrl = URL.createObjectURL(f.file)
      const task: UploadTask = {
        id: crypto.randomUUID(),
        filePath: f.filePath,
        fileName: f.fileName,
        fileSize: f.fileSize,
        status: 'pending' as const,
        progress: 0,
        source: 'mo-cloud' as const,
        thumbnailUrl,
      }
      moFilesRef.current.set(task.id, f.file)
      moTargetsRef.current.set(task.id, targets)
      moObjectUrlsRef.current.set(task.id, thumbnailUrl)
      return task
    })

    patchTasks(prev => [...prev, ...newTasks])
    setIsUploading(true)
    setTimeout(processMoQueue, 0)
    return newTasks
  }, [patchTasks, processMoQueue])

  const addTasks = useCallback((files: Array<{ filePath: string; assetId?: string; fileName: string; fileSize: number; hash: string; exif?: UploadExifData; checkDuplicate?: boolean }>, settings: UploadSettings) => {
    const newTasks: UploadTask[] = files.map(f => {
      const sourceKey = f.assetId || f.filePath
      hashesRef.current.set(sourceKey, f.hash)
      if (f.exif) exifsRef.current.set(sourceKey, f.exif)
      const task: UploadTask = {
        id: crypto.randomUUID(),
        filePath: f.filePath,
        assetId: f.assetId,
        fileName: f.fileName,
        fileSize: f.fileSize,
        checkDuplicate: f.checkDuplicate,
        status: 'pending' as const,
        progress: 0,
      }
      taskSettingsRef.current.set(task.id, settings)
      return task
    })

    patchTasks(prev => [...prev, ...newTasks])
    setIsUploading(true)
    setTimeout(processQueue, 0)
    return newTasks
  }, [patchTasks, processQueue])

  const retryTask = useCallback((taskId: string) => {
    startedIdsRef.current.delete(taskId)
    patchTasks(prev => prev.map(t => t.id === taskId ? { ...t, status: 'pending' as const, progress: 0, error: undefined } : t))
    // 两条链路都可能持有这个任务，各自推进一次（与来源无关，多余的一侧会自行空转）。
    setTimeout(() => { processQueue(); processMoQueue() }, 0)
  }, [patchTasks, processQueue, processMoQueue])

  const retryAllFailed = useCallback(() => {
    patchTasks(prev => prev.map(t => {
      if (t.status !== 'failed') return t
      startedIdsRef.current.delete(t.id)
      return { ...t, status: 'pending' as const, progress: 0, error: undefined }
    }))
    setTimeout(() => { processQueue(); processMoQueue() }, 0)
  }, [patchTasks, processQueue, processMoQueue])

  const removeTask = useCallback((taskId: string) => {
    startedIdsRef.current.delete(taskId)
    taskSettingsRef.current.delete(taskId)
    releaseMoTask(taskId)
    patchTasks(prev => prev.filter(t => t.id !== taskId))
  }, [patchTasks, releaseMoTask])

  const clearCompleted = useCallback(() => {
    patchTasks(prev => prev.filter(t => {
      if (t.status !== 'completed') return true
      startedIdsRef.current.delete(t.id)
      taskSettingsRef.current.delete(t.id)
      releaseMoTask(t.id)
      return false
    }))
  }, [patchTasks, releaseMoTask])

  /**
   * 关掉整个上传队列浮窗：把**已终结**的任务（成功 + 失败）一起收走。
   *
   * 与 `clearCompleted` 是两件事，别合并：那个是「清空已完成」，只动成功项，被
   * `pending-import.waitForTaskOutcome` 当作「任务会从队列里消失」的依据，扩大它的
   * 删除范围会改变别人等待逻辑的假设。
   *
   * 这个才是浮窗上那个 × 想要的语义 ——「我不再看这批了」。只删终结态，进行中 /
   * 排队的留在队列里继续跑（否则关个浮窗等于悄悄取消上传）。
   */
  const dismissFinished = useCallback(() => {
    patchTasks(prev => prev.filter(t => {
      const finished = t.status === 'completed' || t.status === 'failed'
      if (!finished) return true
      startedIdsRef.current.delete(t.id)
      taskSettingsRef.current.delete(t.id)
      releaseMoTask(t.id)
      return false
    }))
  }, [patchTasks, releaseMoTask])

  const getTasks = useCallback(() => tasksRef.current, [])

  return (
    <UploadQueueContext.Provider value={{ tasks, isUploading, addTasks, addMoTasks, retryTask, retryAllFailed, removeTask, clearCompleted, dismissFinished, getTasks }}>
      {children}
    </UploadQueueContext.Provider>
  )
}
