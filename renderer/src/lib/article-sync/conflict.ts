/**
 * 三方比对（基线 / 本地 / 远端）与冲突解决。
 *
 * 判定规则（design §3.1）：
 *
 *   remoteUpdatedAt 变了? | 本地 savedAt != syncedLocalSavedAt? | 结论
 *   ---------------------|-----------------------------------|----------------
 *   否                   | 否                                | none
 *   是                   | 否                                | remoteNewer
 *   否                   | 是                                | localNewer
 *   是                   | 是                                | conflict
 *
 * 远端版本戳不可靠（updatedAt 为空）时退回正文内容哈希比对。
 */
import {
  type DraftRecord,
  type LocalFileEntry,
  type RemoteArticle,
  type RemoteRef,
  type RemoteTarget,
  getRemoteRefs,
} from './types'

export type CompareState = 'none' | 'remoteNewer' | 'localNewer' | 'conflict'

export interface CompareResult {
  state: CompareState
  /** 远端相对基线是否变化（版本戳或内容哈希判定）。 */
  remoteChanged: boolean
  /** 本地相对基线是否变化（savedAt 判定）。 */
  localChanged: boolean
}

/** 一条待用户裁决的冲突。 */
export interface ConflictItem {
  key: string
  target: RemoteTarget
  ref?: RemoteRef
  local: DraftRecord
  remote: RemoteArticle
}

export type ConflictResolution = 'keepLocal' | 'takeRemote' | 'saveAsCopy'

export interface ResolutionResult {
  /** 被就地修改的本地草稿（keepLocal / takeRemote）。 */
  updated?: DraftRecord
  /** 另存为副本时新建的草稿（key 为新草稿键，不改原文章）。 */
  created?: { key: string; draft: DraftRecord }
}

export type DraftWithContent = DraftRecord & {
  title?: string
  editorType?: string
  contentEditorTypes?: string[]
  tiptapContent?: string
  tiptapContentJson?: unknown
  milkContent?: string | null
  category?: string
  tags?: string
  isPublished?: boolean
  createdAt?: string
  /** 叙事日期（ISO）。与 createdAt 可能不同：编辑器允许单独填更早的拍摄日。 */
  storyDate?: string | null
  coverPhotoId?: string | null
  coverCrop?: unknown
  photoIds?: string[]
  cloudSynced?: boolean
  blogId?: string
  storyId?: string
  files?: LocalFileEntry[]
}

/** 稳定内容指纹，供远端戳不可靠时降级比对（crypto.subtle 不可用时退到 djb2）。 */
export async function contentHash(text: string): Promise<string> {
  try {
    if (globalThis.crypto?.subtle) {
      const bytes = new TextEncoder().encode(text)
      const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
      return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('')
    }
  } catch {
    // 退到下面的纯 JS 哈希。
  }
  let hash = 5381
  for (let i = 0; i < text.length; i += 1) hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0
  return hash.toString(16).padStart(8, '0')
}

/** 远端文章的正文字段拼接，供内容哈希降级比对。 */
export function remoteText(article: RemoteArticle): string {
  return [article.title, article.tiptapContent, article.milkContent ?? ''].join('\u0000')
}

/**
 * 判断远端相对基线是否变化。
 * 优先比较 updatedAt；任一侧缺失时用内容哈希（`remoteHash` 由调用方按需预计算）。
 */
export function remoteChanged(ref: RemoteRef | undefined, remote: RemoteArticle, remoteHash?: string): boolean {
  if (!ref) return true
  if (ref.remoteUpdatedAt && remote.updatedAt) return ref.remoteUpdatedAt !== remote.updatedAt
  if (remoteHash) return (ref.remoteContentHash ?? '') !== remoteHash
  // 两侧都没有可靠戳：无法判定远端变化，按未变处理以避免误判冲突。
  return false
}

/**
 * 本地相对某条基线是否动过（savedAt 与同步那一刻记下的 savedAt 不同）。
 * 没有基线（从未发布 / 拉取到该目标）时返回 false：无从比较。
 *
 * 已知口径：发布到 A 会刷新草稿 savedAt，只对齐 A 的基线；此后 B 的基线也会判成
 * 「本地已改」—— 对 B 而言远端确实还停在旧版本，按「需要重新发布」理解。
 */
export function localChangedSince(draft: { savedAt?: number } | undefined, ref: RemoteRef | undefined): boolean {
  if (!ref || !draft) return false
  return (draft.savedAt ?? 0) !== ref.syncedLocalSavedAt
}

/**
 * 三方比对核心。`ref` 缺省表示远端文章尚无本地基线（首次拉取）。
 * `remoteHash` 只在戳不可靠时才用到。
 */
export function compareDraft(
  draft: DraftRecord,
  remote: RemoteArticle,
  ref: RemoteRef | undefined,
  remoteHash?: string,
): CompareResult {
  const localChanged = localChangedSince(draft, ref)
  const changed = remoteChanged(ref, remote, remoteHash)
  if (!ref) return { state: 'remoteNewer', remoteChanged: true, localChanged }
  if (changed && localChanged) return { state: 'conflict', remoteChanged: changed, localChanged }
  if (changed) return { state: 'remoteNewer', remoteChanged: changed, localChanged }
  if (localChanged) return { state: 'localNewer', remoteChanged: changed, localChanged }
  return { state: 'none', remoteChanged: changed, localChanged }
}

/**
 * 用远端文章的正文字段覆盖/构造一份本地草稿。
 * `key` 保留调用方给定的键（takeRemote 用原键、saveAsCopy 用副本键）。
 * 返回的草稿不含 `files`（素材关联由拉取层按远端 photoIds 补齐）。
 */
export function draftFromRemote(remote: RemoteArticle, key: string, withRef?: RemoteRef): DraftWithContent {
  const draft: DraftWithContent = {
    id: key,
    title: remote.title,
    editorType: remote.editorType || 'tiptap',
    contentEditorTypes: remote.contentEditorTypes.length > 0 ? remote.contentEditorTypes : [remote.editorType || 'tiptap'],
    tiptapContent: remote.tiptapContent,
    tiptapContentJson: remote.tiptapContentJson ?? null,
    milkContent: remote.milkContent ?? null,
    isPublished: remote.isPublished,
    savedAt: Date.now(),
    cloudSynced: false,
    remoteRefs: withRef ? { [withRef.target]: withRef } : {},
  }
  if (remote.kind === 'blog') {
    // 保留远端 id 作为业务关联，与既有编辑/发布链路一致（键 = blog_draft_<id>）。
    draft.blogId = remote.id
    if (remote.category !== undefined) draft.category = remote.category
    if (remote.tags !== undefined) draft.tags = remote.tags
  } else {
    draft.storyId = remote.id
    draft.createdAt = remote.createdAt ?? ''
    draft.storyDate = remote.storyDate ?? remote.createdAt ?? ''
    draft.photoIds = [...remote.photoIds]
    if (remote.coverPhotoId !== undefined) draft.coverPhotoId = remote.coverPhotoId
    if (remote.coverCrop !== undefined) draft.coverCrop = remote.coverCrop
  }
  return draft
}

/** 副本键：在原键后追加 `_copy_<ts>`，与原文章解耦。 */
export function copyKeyFor(key: string, now: number = Date.now()): string {
  return `${key}_copy_${now}`
}

/**
 * 应用一次冲突解决。
 *
 * - keepLocal：刷新基线（remoteUpdatedAt 跟到远端），本地 savedAt 不动，
 *   syncedLocalSavedAt 置为当前 savedAt —— 表明「用户拍板本地为准，下次发布覆盖」。
 * - takeRemote：用远端正文覆盖本地，刷新基线。
 * - saveAsCopy：远端版本写成一篇文章（键加副本后缀、清空 remoteRefs），原本地文章不动。
 */
export function applyResolution(
  draft: DraftRecord,
  conflict: ConflictItem,
  resolution: ConflictResolution,
  now: number = Date.now(),
): ResolutionResult {
  const { ref, remote, target } = conflict
  const local = draft as DraftWithContent
  if (resolution === 'keepLocal') {
    const nextRef: RemoteRef = {
      target,
      resourceId: remote.id,
      kind: remote.kind,
      remoteUpdatedAt: remote.updatedAt,
      isPublished: ref?.isPublished ?? remote.isPublished,
      syncedLocalSavedAt: local.savedAt ?? now,
      syncedAt: now,
    }
    // 「图片从哪来」是上一次发布的事实，裁决冲突只换基线，不该顺手把它丢掉 ——
    // 丢了之后画布上的「备份」关系就无从判断了。
    if (ref?.imageSource) nextRef.imageSource = ref.imageSource
    return { updated: { ...local, remoteRefs: { ...getRemoteRefs(local), [target]: nextRef } } as DraftRecord }
  }

  if (resolution === 'takeRemote') {
    const updated = draftFromRemote(remote, local.id)
    // 覆盖正文即视为已与远端对齐：savedAt 用刚写入的时间，基线对齐到同一时间，
    // 否则下一次拉取会立刻把「刚采用远端」误判成本地已改。
    updated.savedAt = now
    // 只替换**本次裁决的目标**的基线：另一目标的 ref / 照片映射必须保留，
    // 否则在其中一个目标上采用远端会顺手抹掉另一个目标的关联（R3 / AC4 双目标互不覆盖）。
    updated.remoteRefs = {
      ...getRemoteRefs(local),
      [target]: {
        target,
        resourceId: remote.id,
        kind: remote.kind,
        remoteUpdatedAt: remote.updatedAt,
        isPublished: remote.isPublished,
        syncedLocalSavedAt: now,
        syncedAt: now,
        ...(ref?.imageSource ? { imageSource: ref.imageSource } : {}),
      },
    }
    const localPhotoIds = (local as { remotePhotoIds?: unknown }).remotePhotoIds
    if (localPhotoIds && typeof localPhotoIds === 'object') {
      updated.remotePhotoIds = localPhotoIds as typeof updated.remotePhotoIds
    }
    return { updated: updated as DraftRecord }
  }

  // saveAsCopy：远端版本成为独立本地文章，原本地文章保持不动。
  const copyKey = copyKeyFor(local.id, now)
  const copy = draftFromRemote(remote, copyKey)
  // 副本是独立文章，不再与原文章共享基线：remoteRefs 清空、业务 id 也清掉，
  // 让它成为「本地新建草稿」，后续各自独立同步。
  delete copy.blogId
  delete copy.storyId
  return { created: { key: copyKey, draft: copy as DraftRecord } }
}
