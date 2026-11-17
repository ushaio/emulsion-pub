/**
 * 文章删除的编排：本地 / 云端 / 两边。
 *
 * 本地文章（文章工作区里的文件夹）与远端副本（个人站点 / MO 云）是两套独立
 * 存储，删一边**不会**自动影响另一边：
 * - 只删本地：云端那份还在（公开的仍然公开），下次「拉取远端」会把它重新
 *   拉回本地 —— 所以这不是「删除文章」，只是「删除这台机器上的副本」。
 * - 只删云端：本地正文留着，但必须把该目标的 `remoteRefs` 基线摘掉，否则
 *   列表继续显示「已发布」，下次发布还会去 PATCH 一个已经不存在的 id。
 *
 * 因此删除范围必须由用户在弹窗里显式选择，这里只负责按选择执行。
 */
import {
  clearBlogDraftFromDB,
  clearDraftFromDB,
  clearStoryEditorDraftFromDB,
  getDraftRecord,
  getAllBlogDraftsFromDB,
  getAllStoryEditorDraftsFromDB,
  saveDraftRecord,
} from '@/lib/db/client-db'
import { bumpDataRevision } from '@/lib/cache/data-revision'
import { deleteRemoteArticle } from './remote'
import {
  QUICK_STORY_KEY,
  getRemoteRef,
  getRemoteRefs,
  type RemoteKind,
  type RemoteRef,
  type RemoteTarget,
} from './types'

export type ArticleDeleteScope = 'local' | 'cloud' | 'both'

const BLOG_DRAFT_PREFIX = 'blog_draft_'
const NEW_BLOG_SUFFIX = 'new'

export interface ArticleDeleteOutcome {
  /** 本地文章是否真的被删掉。 */
  localDeleted: boolean
  /** 云端删除成功的目标。 */
  remoteDeleted: RemoteTarget[]
  /** 云端删除失败的目标（本地操作不受影响，调用方据此提示部分失败）。 */
  remoteFailed: { target: RemoteTarget; error: unknown }[]
}

/**
 * 草稿上的远端基线摊平成数组，顺序固定 site → mo。
 * `remoteRefsOf()` 返回的是对象，UI 需要稳定顺序来渲染多选，故单独给出。
 */
export function remoteRefsList(draft: unknown): RemoteRef[] {
  const refs = getRemoteRefs(draft)
  const out: RemoteRef[] = []
  if (refs.site) out.push(refs.site)
  if (refs.mo) out.push(refs.mo)
  return out
}

/** 按草稿键删本地文章（目录、索引行、关联表一起清，见 Go 侧 DeleteLocalDraft）。 */
export async function deleteLocalArticle(key: string): Promise<void> {
  if (key === QUICK_STORY_KEY) {
    await clearDraftFromDB()
    return
  }
  if (key.startsWith(BLOG_DRAFT_PREFIX)) {
    const rest = key.slice(BLOG_DRAFT_PREFIX.length)
    await clearBlogDraftFromDB(rest && rest !== NEW_BLOG_SUFFIX ? rest : undefined)
    return
  }
  // story_editor_<id>：clearStoryEditorDraftFromDB 接受完整键
  await clearStoryEditorDraftFromDB(key)
}

/** 逐个目标删除远端副本，失败不中断（返回失败清单交给调用方汇总）。 */
export async function deleteRemoteArticles(
  refs: readonly RemoteRef[],
): Promise<{ deleted: RemoteTarget[]; failed: { target: RemoteTarget; error: unknown }[] }> {
  const deleted: RemoteTarget[] = []
  const failed: { target: RemoteTarget; error: unknown }[] = []
  for (const ref of refs) {
    try {
      await deleteRemoteArticle(ref.target, ref.kind, ref.resourceId)
      deleted.push(ref.target)
    } catch (error) {
      failed.push({ target: ref.target, error })
    }
  }
  return { deleted, failed }
}

/**
 * 摘掉本地草稿对某些目标的基线（云端已删、文章保留时用）。
 * 走通用 `saveDraftRecord`，`remoteRefs` 经 Go 侧 `Meta.Extra` 原样往返。
 */
export async function detachRemoteRefs(key: string, targets: readonly RemoteTarget[]): Promise<void> {
  if (targets.length === 0) return
  const record = await getDraftRecord(key)
  if (!record) return
  const refs = getRemoteRefs(record)
  for (const target of targets) delete refs[target]
  await saveDraftRecord(key, { ...record, remoteRefs: refs })
  // 列表要按新的基线重算「已发布 / 仅本地」徽标，否则站点那边删了、本地还挂着旧状态
  bumpDataRevision('article-sync')
}

/**
 * 按范围删除一篇本地文章（`key` 为 null 表示只有云端、没有本地副本）。
 *
 * - `local`：只删本地，不动云端。
 * - `cloud`：只删云端（本地保留时摘掉对应基线）。
 * - `both`：先删云端再删本地；云端部分失败时本地照删，但会把失败目标回传给
 *   调用方提示（本地已没了，远端那篇还在，用户需要知道）。
 */
export async function deleteArticle(
  key: string | null,
  refs: readonly RemoteRef[],
  scope: ArticleDeleteScope,
): Promise<ArticleDeleteOutcome> {
  const outcome: ArticleDeleteOutcome = { localDeleted: false, remoteDeleted: [], remoteFailed: [] }

  if (scope !== 'local') {
    const result = await deleteRemoteArticles(refs)
    outcome.remoteDeleted = result.deleted
    outcome.remoteFailed = result.failed
  }

  if (scope !== 'cloud' && key) {
    await deleteLocalArticle(key)
    outcome.localDeleted = true
  } else if (scope === 'cloud' && key && outcome.remoteDeleted.length > 0) {
    // 云端删掉了、本地文章留着：摘掉基线，避免列表继续显示「已发布」
    await detachRemoteRefs(key, outcome.remoteDeleted)
  }

  if (outcome.localDeleted || outcome.remoteDeleted.length > 0) bumpDataRevision('article-sync')
  return outcome
}

export interface LocalArticleRef {
  /** 本地草稿键（`story_editor_<id>` / `blog_draft_<id>`）。 */
  key: string
  title: string
}

/**
 * 按远端文章反查本地那篇（站点 / 云端的文章列表用它判断「本机是否也有」）。
 * 只读列表，不发起任何远端请求。
 */
export async function findLocalArticleForRemote(
  target: RemoteTarget,
  kind: RemoteKind,
  resourceId: string,
): Promise<LocalArticleRef | null> {
  const drafts: unknown[] =
    kind === 'blog'
      ? ((await getAllBlogDraftsFromDB()) as unknown[])
      : ((await getAllStoryEditorDraftsFromDB()) as unknown[])
  for (const draft of drafts) {
    if (!draft || typeof draft !== 'object') continue
    const ref = getRemoteRef(draft, target)
    if (!ref || ref.resourceId !== resourceId || ref.kind !== kind) continue
    const record = draft as { id?: unknown; title?: unknown }
    if (typeof record.id !== 'string') continue
    return { key: record.id, title: typeof record.title === 'string' ? record.title : '' }
  }
  return null
}
