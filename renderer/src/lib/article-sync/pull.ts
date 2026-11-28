/**
 * 拉取编排（R1 / R2 / R5 / R8）：把远端文章拉取成本地文章实体。
 *
 * 全量与增量都走同一入口（**只由用户手动触发**，见 PhotoJournalPage 的页头拉取按钮）：
 * 逐篇三方比对（基线 / 本地 / 远端），
 * 只在「远端更新」时覆盖本地并刷新基线；冲突只入队、绝不静默覆盖。
 *
 * 串行 + 进度事件，不做并发池（design §10）：单篇失败不阻断其余，错误逐篇收集。
 */
import { getAllDraftsFromDB, saveDraftRecord } from '@/lib/db/client-db'
import {
  type DraftRecord,
  type RemoteArticle,
  type RemoteKind,
  type RemoteTarget,
  type RemoteRef,
  draftKeyForRemote,
  findLocalDraftByRemote,
  getRemoteRef,
  kindFromKey,
  makeRemoteRef,
} from './types'
import {
  type ConflictItem,
  type DraftWithContent,
  compareDraft,
  contentHash,
  draftFromRemote,
  remoteText,
} from './conflict'
import { cacheRemotePhotoLocally, entryIdForRemotePhoto } from './assets'
import { listRemoteArticles } from './remote'

export interface PullProgress {
  target: RemoteTarget
  kind: RemoteKind
  done: number
  total: number
}

export interface PullResult {
  /** 新建 + 远端更新（覆盖本地）的文章数。 */
  pulled: number
  /** 冲突队列（不写入，交 conflict 面板裁决）。 */
  conflicts: ConflictItem[]
  /** 单篇失败的错误（键 / 原因），不影响已成功项。 */
  errors: { key: string; message: string }[]
}

interface LocalDraftIndex {
  drafts: Map<string, DraftRecord>
}

async function loadLocalDrafts(): Promise<LocalDraftIndex> {
  const { storyDraft, blogDrafts, storyEditorDrafts } = await getAllDraftsFromDB()
  const drafts = new Map<string, DraftRecord>()
  const add = (draft: { id: string } | null | undefined) => {
    if (draft?.id) drafts.set(draft.id, draft as unknown as DraftRecord)
  }
  add(storyDraft)
  blogDrafts.forEach(add)
  storyEditorDrafts.forEach(add)
  return { drafts }
}

function findLocal(index: LocalDraftIndex, target: RemoteTarget, remote: RemoteArticle): DraftRecord | undefined {
  const byRef = findLocalDraftByRemote([...index.drafts.values()], target, remote.id, remote.kind)
  if (byRef) return byRef
  // 没有 ref（首次拉取 / 旧草稿）时按约定键命中，避免重复新建。
  return index.drafts.get(draftKeyForRemote(remote.kind, remote.id))
}

/**
 * 拉取一个目标下的全部文章（blog + story）。
 * `onProgress` 分类型上报，供进度条展示；`signal` 可选，用于取消长任务。
 */
export async function pullTarget(
  target: RemoteTarget,
  onProgress?: (progress: PullProgress) => void,
  signal?: { cancelled: boolean },
): Promise<PullResult> {
  const result: PullResult = { pulled: 0, conflicts: [], errors: [] }
  const kinds: RemoteKind[] = ['blog', 'story']

  for (const kind of kinds) {
    let remoteList: RemoteArticle[] = []
    try {
      remoteList = await listRemoteArticles(target, kind)
    } catch (error) {
      result.errors.push({ key: `${target}:${kind}`, message: errorText(error) })
      continue
    }
    const total = remoteList.length
    let done = 0
    onProgress?.({ target, kind, done, total })

    for (const remote of remoteList) {
      if (signal?.cancelled) return result
      done += 1
      try {
        await pullOne(target, kind, remote, result)
      } catch (error) {
        result.errors.push({ key: draftKeyForRemote(kind, remote.id), message: errorText(error) })
      } finally {
        onProgress?.({ target, kind, done, total })
      }
    }
  }
  return result
}

async function pullOne(target: RemoteTarget, kind: RemoteKind, remote: RemoteArticle, result: PullResult): Promise<void> {
  // 每篇都重读一次索引：并发/长任务期间本地可能有新写入，用最新 savedAt 判定。
  const index = await loadLocalDrafts()
  const existing = findLocal(index, target, remote)
  const ref: RemoteRef | undefined = existing ? getRemoteRef(existing, target) : undefined

  let remoteHash: string | undefined
  if (!remote.updatedAt || (ref && !ref.remoteUpdatedAt)) {
    remoteHash = await contentHash(remoteText(remote))
  }

  if (!existing) {
    await writeRemoteArticle(target, remote, undefined, result, remoteHash)
    return
  }

  const cmp = compareDraft(existing, remote, ref, remoteHash)
  if (cmp.state === 'none' || cmp.state === 'localNewer') {
    // 无变化，或本地已改而远端未动 → 以本地为准，不覆盖。
    return
  }
  if (cmp.state === 'conflict') {
    result.conflicts.push({ key: existing.id, target, ref, local: existing, remote })
    return
  }
  await writeRemoteArticle(target, remote, existing, result, remoteHash)
}

/**
 * 用远端内容写入本地（新建或覆盖），并落地图片字节、刷新基线。
 * 覆盖时保留本地新增、非远端来源的素材（远端正文为真相，本地手工素材不丢）。
 */
async function writeRemoteArticle(
  target: RemoteTarget,
  remote: RemoteArticle,
  existing: DraftRecord | undefined,
  result: PullResult,
  remoteHash?: string,
): Promise<void> {
  const key = existing?.id ?? draftKeyForRemote(remote.kind, remote.id)
  const ref = makeRemoteRef(
    target,
    { id: remote.id, kind: remote.kind, updatedAt: remote.updatedAt, isPublished: remote.isPublished },
    0,
    remoteHash,
  )
  // 覆盖时以本地草稿为基底（保留素材、其它目标 ref 等），再覆写正文为远端版本。
  const base: DraftWithContent = existing
    ? { ...(existing as DraftWithContent) }
    : draftFromRemote(remote, key, ref)

  // 覆盖正文（远端为真相）。
  mergeRemoteBody(base, remote)

  // 图片字节落到本地 assets/，并记该目标 cloudPhotoId（R8）。
  const files = await buildRemoteFiles(key, remote, existing)
  if (files.length > 0) base.files = files

  // 该目标的「素材条目 → 远端照片 id」映射：发布到同目标时据此跳过重传。
  const photoIds: Record<string, string> = {}
  for (const entry of files) {
    if (entry.cloudPhotoId) photoIds[entry.id] = entry.cloudPhotoId
  }
  base.remotePhotoIds = { ...(asDraftWithContent(existing)?.remotePhotoIds), [target]: photoIds }

  base.remoteRefs = { ...(asDraftWithContent(existing)?.remoteRefs), [target]: ref }
  // 覆盖后 savedAt 用「刚写入」的时间，并把基线对齐到这一版（避免立刻被判成本地已改）。
  base.savedAt = Date.now()
  base.remoteRefs[target] = { ...ref, syncedLocalSavedAt: base.savedAt }

  await saveDraftRecord(key, base as unknown as Record<string, unknown>, { kind: 'pull', target })
  result.pulled += 1
}

function asDraftWithContent(draft: DraftRecord | undefined): DraftWithContent | undefined {
  return draft as DraftWithContent | undefined
}

function mergeRemoteBody(draft: DraftWithContent, remote: RemoteArticle): void {
  draft.title = remote.title
  draft.editorType = remote.editorType || 'tiptap'
  draft.contentEditorTypes = remote.contentEditorTypes.length > 0 ? remote.contentEditorTypes : [remote.editorType || 'tiptap']
  draft.tiptapContent = remote.tiptapContent
  draft.tiptapContentJson = remote.tiptapContentJson ?? null
  draft.milkContent = remote.milkContent ?? null
  draft.isPublished = remote.isPublished
  draft.cloudSynced = true
  if (remote.kind === 'blog') {
    draft.blogId = remote.id
    draft.category = remote.category ?? draft.category ?? ''
    draft.tags = remote.tags ?? draft.tags ?? ''
  } else {
    draft.storyId = remote.id
    draft.createdAt = remote.createdAt ?? draft.createdAt ?? ''
    draft.storyDate = remote.storyDate ?? draft.storyDate ?? draft.createdAt
    draft.photoIds = [...remote.photoIds]
    if (remote.coverPhotoId !== undefined) draft.coverPhotoId = remote.coverPhotoId
    if (remote.coverCrop !== undefined) draft.coverCrop = remote.coverCrop
  }
}

/**
 * 由远端照片构造本地 files[]：命中已有本地条目（按 entryId）时沿用其字节，
 * 否则下字节到 assets/；远端已删除的「远端来源」条目不保留，本地新增条目保留。
 */
async function buildRemoteFiles(key: string, remote: RemoteArticle, existing: DraftRecord | undefined): Promise<NonNullable<DraftWithContent['files']>> {
  const localEntries = (existing as unknown as { files?: NonNullable<DraftWithContent['files']> } | undefined)?.files ?? []
  const byEntryId = new Map(localEntries.map((entry) => [entry.id, entry]))
  const out: NonNullable<DraftWithContent['files']> = []
  const remoteEntryIds = new Set<string>()

  for (const photo of remote.photos ?? []) {
    const entryId = entryIdForRemotePhoto(photo.id)
    remoteEntryIds.add(entryId)
    const cached = byEntryId.get(entryId)
    if (cached) {
      out.push({ ...cached, cloudPhotoId: photo.id })
      continue
    }
    try {
      const entry = await cacheRemotePhotoLocally(key, photo)
      if (entry) out.push(entry)
    } catch {
      // 单张图片下载失败不阻断整篇：正文与其余素材照常入库，缺图可在下次拉取补齐。
    }
  }

  // 保留本地新增、非远端来源的素材（用户在本地加过、尚未同步进远端正文）。
  for (const entry of localEntries) {
    if (remoteEntryIds.has(entry.id)) continue
    if (entry.id.startsWith('remote_')) continue
    out.push(entry)
  }
  return out
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 判定某草稿的远端类型（供 UI 派生状态用）。 */
export function draftKind(draft: DraftRecord): RemoteKind | null {
  return kindFromKey(draft.id)
}
