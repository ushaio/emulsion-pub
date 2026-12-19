import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { bumpDataRevision } from '@/lib/cache/data-revision'
import { getDraftRecord, saveDraftRecord } from '@/lib/db/client-db'
import {
  type ConflictItem,
  type ConflictResolution,
  type DraftRecord,
  type PullProgress,
  type PublishResult,
  type RemoteTarget,
  type Visibility,
  applyResolution,
  getRemoteArticle,
  getRemoteRef,
  publish,
  publishKindForKey,
  pullTarget,
} from '@/lib/article-sync/index'

/**
 * 文章「本地优先」同步的运行时镜像（zustand）。
 *
 * 只持有**过程状态**——拉取进度、冲突队列、发布进度；真正的真相仍在本地
 * 文章存储（`client-db`）与远端。拉取/发布/冲突解决完成后统一 bump
 * `article-sync` 域版本号，让本地文档列表按既有失效模型重新加载（不引入 react-query）。
 *
 * 拉取**只由用户显式触发**（左栏同步状态栏的「拉取远端」按钮），没有自动拉取入口。
 *
 * 唯一持久化的字段是 `lastPulledAt`（每目标上次成功拉取的时间，供同步状态栏显示），
 * 键名 `mo-gallery-article-sync`；冲突队列含整篇本地/远端文章，不落盘。
 */
interface ArticleSyncState {
  pulling: boolean
  progress: PullProgress | null
  /** 待用户裁决的冲突（去重，按 target + key）。 */
  conflicts: ConflictItem[]
  lastError: string | null
  publishBusy: boolean
  publishProgress: { done: number; total: number } | null
  /** 每目标上次拉取完成（未抛异常）的时间戳（毫秒）。 */
  lastPulledAt: Partial<Record<RemoteTarget, number>>

  /** 拉取一个目标（手动触发；重复点击会串行排队，不会并发跑两次）。 */
  runPull: (target: RemoteTarget) => Promise<void>
  /** 发布前的冲突门禁命中的远端文章并入冲突队。 */
  surfacePublishConflict: (key: string, target: RemoteTarget) => Promise<ConflictItem | null>
  resolveConflict: (conflict: ConflictItem, resolution: ConflictResolution) => Promise<void>
  removeConflict: (target: RemoteTarget, key: string) => void
  /** 文章被删掉后清掉它残留的冲突（不再对不存在的本地文章提裁决）。 */
  dropConflictsForKey: (key: string) => void
  clearConflicts: () => void
  /** 发布本地文章到显式目标；进度写进 store。 */
  publishDraft: (key: string, options: { target: RemoteTarget; visibility: Visibility; moImageSource?: 'own' | 'site' }) => Promise<PublishResult>
}

function conflictId(item: ConflictItem): string {
  return `${item.target}:${item.key}`
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// 拉取串行化：一次手动拉取会依次覆盖站点与 MO 云，`pullTarget` 不是并发安全的，
// 用一个模块级 promise 链把两次拉取排队执行（后一次排队而不是并发跑）。
let pullChain: Promise<void> = Promise.resolve()

export const useArticleSync = create<ArticleSyncState>()(persist((set, get) => ({
  pulling: false,
  progress: null,
  conflicts: [],
  lastError: null,
  publishBusy: false,
  publishProgress: null,
  lastPulledAt: {},

  runPull: async (target) => {
    const task = pullChain.then(async () => {
      set({ pulling: true, lastError: null, progress: { target, kind: 'story', done: 0, total: 0 } })
      try {
        const result = await pullTarget(target, (progress) => set({ progress }))
        if (result.pulled > 0) bumpDataRevision('article-sync')
        if (result.conflicts.length > 0) {
          const existing = new Set(get().conflicts.map(conflictId))
          const merged = [...get().conflicts]
          for (const conflict of result.conflicts) {
            if (!existing.has(conflictId(conflict))) merged.push(conflict)
          }
          set({ conflicts: merged })
        }
        if (result.errors.length > 0) {
          set({ lastError: result.errors.map((entry) => entry.message).join('；') })
        }
        set({ lastPulledAt: { ...get().lastPulledAt, [target]: Date.now() } })
      } catch (error) {
        set({ lastError: errorText(error) })
      } finally {
        set({ pulling: false, progress: null })
      }
    })
    // 链上不允许 rejection 逃逸（内部已 try/catch），保持链可继续。
    pullChain = task.catch(() => undefined)
    await task
  },

  surfacePublishConflict: async (key, target) => {
    const record = await getDraftRecord(key)
    if (!record) return null
    const kind = publishKindForKey(key)
    if (!kind) return null
    const ref = getRemoteRef(record, target)
    if (!ref) return null
    const remote = await getRemoteArticle(target, kind, ref.resourceId)
    if (!remote) return null
    const conflict: ConflictItem = { key, target, ref, local: record as DraftRecord, remote }
    const merged = get().conflicts.filter((item) => conflictId(item) !== conflictId(conflict))
    merged.push(conflict)
    set({ conflicts: merged })
    return conflict
  },

  resolveConflict: async (conflict, resolution) => {
    const record = await getDraftRecord(conflict.key)
    const resolution_result = applyResolution((record ?? conflict.local) as DraftRecord, conflict, resolution)
    if (resolution_result.updated) {
      await saveDraftRecord(conflict.key, resolution_result.updated as unknown as Record<string, unknown>)
    }
    if (resolution_result.created) {
      await saveDraftRecord(
        resolution_result.created.key,
        resolution_result.created.draft as unknown as Record<string, unknown>,
      )
    }
    get().removeConflict(conflict.target, conflict.key)
    bumpDataRevision('article-sync')
  },

  removeConflict: (target, key) => {
    set({ conflicts: get().conflicts.filter((item) => conflictId(item) !== `${target}:${key}`) })
  },

  dropConflictsForKey: (key) => {
    set({ conflicts: get().conflicts.filter((item) => item.key !== key) })
  },

  clearConflicts: () => set({ conflicts: [] }),

  publishDraft: async (key, options) => {
    set({ publishBusy: true, publishProgress: null })
    try {
      const result = await publish(key, {
        target: options.target,
        visibility: options.visibility,
        moImageSource: options.moImageSource,
        onUploadProgress: (done, total) => set({ publishProgress: { done, total } }),
      })
      bumpDataRevision('article-sync')
      return result
    } finally {
      set({ publishBusy: false, publishProgress: null })
    }
  },
}), {
  name: 'mo-gallery-article-sync',
  version: 1,
  partialize: (state) => ({ lastPulledAt: state.lastPulledAt }),
}))
