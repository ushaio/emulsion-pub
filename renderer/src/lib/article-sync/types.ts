/**
 * 文章「本地优先」同步的数据契约。
 *
 * 本地文章存储是唯一编辑源，远端（个人站点 / MO 云）只是发布目标。
 * 每篇本地文章在每个远端目标上各持一条 `RemoteRef` 基线，用来做三方比对
 * （基线 / 本地 / 远端）与冲突判定，见 conflict.ts。
 *
 * `remoteRefs` 存放在草稿 JSON 顶层，经 Go 侧 `articles.Meta.Extra` 原样往返
 * （articles/article.go:359-377、DraftJSON 732-737），无需改 Go 结构。
 */

export type RemoteTarget = 'site' | 'mo'

export type RemoteKind = 'blog' | 'story'

/** 一个远端目标上的基线引用。 */
export interface RemoteRef {
  target: RemoteTarget
  /** 远端博客 / 叙事 id。 */
  resourceId: string
  kind: RemoteKind
  /** 拉取 / 发布时远端返回的 updatedAt —— 基线版本戳。 */
  remoteUpdatedAt: string
  /** updatedAt 不可靠时的降级指纹（正文内容哈希）。 */
  remoteContentHash?: string
  /** 该目标上的可见性（公开 / 不可见）。 */
  isPublished: boolean
  /** 同步那一刻本地的 savedAt —— 判断「本地是否动过」。 */
  syncedLocalSavedAt: number
  /** 本条 ref 最后一次与远端对齐的时间（毫秒）。 */
  syncedAt: number
  /**
   * 官网那一份的图片从哪来：`own` = 官网图床（「只发官网」/「两边都发」），
   * `site` = 复用个人站点的图片（「个人站点 + 官网备份」，官网侧不存图）。
   *
   * 只有 `target: 'mo'` 上有值 —— 站点那一份的图永远在站点自己。这个字段是发布时**写死的事实**，
   * 不是推断出来的：画布要区分「站点 → 官网」的派生关系与「两边各自独立」，只能靠它。
   * 拿「官网侧有没有 photoIds」去猜是不成立的：纯文字稿两边都没有图，那也会被误判成备份。
   * 早于该字段的老记录没有值，界面上退回按 `remotePhotoIds` 推断（见 PublishDialog）。
   */
  imageSource?: 'own' | 'site'
}

export type RemoteRefs = Partial<Record<RemoteTarget, RemoteRef>>

/**
 * 每个目标上的「本地素材条目 → 远端照片 id」映射。
 *
 * `Link.CloudPhotoID` 是单值字段，无法同时表达两朵云各自的照片 id；跨目标发布
 * （R9）需要知道某目标是否已上传过某条素材，因此把该映射按目标分别存在草稿顶层
 * `remotePhotoIds`（同样经 Extra 往返），与 remoteRefs 正交。
 */
export type RemotePhotoIds = Partial<Record<RemoteTarget, Record<string, string>>>

/**
 * 每个目标上的「本地素材条目 → 上传后的远端地址」映射。
 *
 * 正文里指向本地素材的地址（`/__articles/...`）发布时要换成远端地址；而补传是
 * 一次性的（第二次发布时 `remotePhotoIds` 已有值、不会重复上传），所以地址必须
 * 跟着草稿记住，否则重复发布会把本地地址带到远端。与 `remotePhotoIds` 一样经
 * Extra 原样往返。
 */
export type RemotePhotoUrls = Partial<Record<RemoteTarget, Record<string, string>>>

/**
 * 本地草稿的最小形状（其余字段原样透传）。
 * 只声明同步层真正读写的字段，避免和 client-db 的具体草稿类型耦合。
 */
export interface DraftRecord {
  id: string
  savedAt?: number
  remoteRefs?: RemoteRefs
  remotePhotoIds?: RemotePhotoIds
  remotePhotoUrls?: RemotePhotoUrls
  [key: string]: unknown
}

/**
 * 草稿 `files[]` 条目的同步层视图（与 client-db 的 DraftFileEntry 结构兼容）。
 *
 * 定义在此（而非 import client-db）是为了避免循环依赖：client-db 反向 import
 * 本文件取 RemoteRefs 类型。
 */
export interface LocalFileEntry {
  id: string
  file?: File
  fileName?: string
  takenAt?: string
  assetId?: string
  filePath?: string
  fileSize?: number
  hash?: string
  exif?: Record<string, unknown>
  previewUrl?: string
  /** 本地文件来源在文章文件夹 assets/ 里的文件名。 */
  storedName?: string
  /** 已上传到云端的照片 ID（该目标映射的兼容单值）。 */
  cloudPhotoId?: string
  /** 浏览器回退路径下内联的 base64 字节。 */
  data?: string
}

/** 远端文章的统一归一形状（站点 DTO / MO 云 DTO 折算后）。 */
export interface RemoteArticle {
  id: string
  kind: RemoteKind
  title: string
  editorType: string
  contentEditorTypes: string[]
  tiptapContent: string
  tiptapContentJson?: unknown
  milkContent?: string | null
  category?: string
  tags?: string
  coverPhotoId?: string | null
  coverCrop?: unknown
  storyDate?: string | null
  photoIds: string[]
  isPublished: boolean
  createdAt?: string
  updatedAt: string
  /** 站点叙事会带出照片明细（含 url），供拉取资产时定位字节。 */
  photos?: RemotePhoto[]
}

export interface RemotePhoto {
  id: string
  url?: string
  thumbnailUrl?: string | null
}

export function isRemoteTarget(value: unknown): value is RemoteTarget {
  return value === 'site' || value === 'mo'
}

function isRemoteKind(value: unknown): value is RemoteKind {
  return value === 'blog' || value === 'story'
}

/** 从草稿键推断远端类型（与 articles.KindFor 同口径）。 */
export function kindFromKey(key: string): RemoteKind | null {
  if (key.startsWith('blog_draft_')) return 'blog'
  if (key.startsWith('story_editor_')) return 'story'
  return null
}

/** 本地快捷稿键（quick_story）：本就本地优先、不参与远端拉取，但可复用发布能力（R7）。 */
export const QUICK_STORY_KEY = 'quick_story_draft'

/**
 * 发布时判定远端类型：快捷稿按叙事发布（R7「复用新的发布能力」），
 * 其余非 blog/叙事键返回 null（不可发布）。
 */
export function publishKindForKey(key: string): RemoteKind | null {
  if (key === QUICK_STORY_KEY) return 'story'
  return kindFromKey(key)
}

/** 拉取入库时按远端类型生成草稿键（复用现有前缀，让 KindFor / rekey 生效）。 */
export function draftKeyForRemote(kind: RemoteKind, resourceId: string): string {
  return kind === 'blog' ? `blog_draft_${resourceId}` : `story_editor_${resourceId}`
}

function isRemoteRef(value: unknown): value is RemoteRef {
  if (!value || typeof value !== 'object') return false
  const ref = value as Record<string, unknown>
  return isRemoteTarget(ref.target)
    && typeof ref.resourceId === 'string'
    && isRemoteKind(ref.kind)
    && typeof ref.remoteUpdatedAt === 'string'
}

/** 读取草稿上的远端引用表（校验后只保留合法条目）。 */
export function getRemoteRefs(draft: unknown): RemoteRefs {
  if (!draft || typeof draft !== 'object') return {}
  const raw = (draft as { remoteRefs?: unknown }).remoteRefs
  if (!raw || typeof raw !== 'object') return {}
  const out: RemoteRefs = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (isRemoteTarget(key) && isRemoteRef(value)) out[key] = value
  }
  return out
}

export function getRemoteRef(draft: unknown, target: RemoteTarget): RemoteRef | undefined {
  return getRemoteRefs(draft)[target]
}

/** 返回一份写入了新 ref 的浅拷贝（纯函数，不改原对象）。 */
export function setRemoteRef<T extends DraftRecord>(draft: T, ref: RemoteRef): T {
  return { ...draft, remoteRefs: { ...getRemoteRefs(draft), [ref.target]: ref } } as T
}

/** 返回一份清掉了某目标 ref 的浅拷贝（纯函数）。 */
export function clearRemoteRef<T extends DraftRecord>(draft: T, target: RemoteTarget): T {
  const refs = { ...getRemoteRefs(draft) }
  delete refs[target]
  return { ...draft, remoteRefs: refs } as T
}

/** 读取某目标上的「素材条目 → 远端照片 id」映射。 */
export function getRemotePhotoIds(draft: unknown, target: RemoteTarget): Record<string, string> {
  if (!draft || typeof draft !== 'object') return {}
  const raw = (draft as { remotePhotoIds?: unknown }).remotePhotoIds
  if (!raw || typeof raw !== 'object') return {}
  const perTarget = (raw as Record<string, unknown>)[target]
  if (!perTarget || typeof perTarget !== 'object') return {}
  const out: Record<string, string> = {}
  for (const [entryId, photoId] of Object.entries(perTarget as Record<string, unknown>)) {
    if (typeof photoId === 'string' && photoId) out[entryId] = photoId
  }
  return out
}

/** 返回一份写入了某素材远端照片 id 的浅拷贝（纯函数）。 */
export function setRemotePhotoId<T extends DraftRecord>(draft: T, target: RemoteTarget, entryId: string, photoId: string): T {
  const current = (draft as { remotePhotoIds?: RemotePhotoIds }).remotePhotoIds ?? {}
  const perTarget = { ...(current[target] ?? {}), [entryId]: photoId }
  return { ...draft, remotePhotoIds: { ...current, [target]: perTarget } } as T
}

/** 读取某目标上的「素材条目 → 远端地址」映射（发布时替换正文里的本地地址）。 */
export function getRemotePhotoUrls(draft: unknown, target: RemoteTarget): Record<string, string> {
  if (!draft || typeof draft !== 'object') return {}
  const raw = (draft as { remotePhotoUrls?: unknown }).remotePhotoUrls
  if (!raw || typeof raw !== 'object') return {}
  const perTarget = (raw as Record<string, unknown>)[target]
  if (!perTarget || typeof perTarget !== 'object') return {}
  const out: Record<string, string> = {}
  for (const [entryId, url] of Object.entries(perTarget as Record<string, unknown>)) {
    if (typeof url === 'string' && url) out[entryId] = url
  }
  return out
}

/** 返回一份写入了某素材远端地址的浅拷贝（纯函数）。 */
export function setRemotePhotoUrl<T extends DraftRecord>(draft: T, target: RemoteTarget, entryId: string, url: string): T {
  const current = (draft as { remotePhotoUrls?: RemotePhotoUrls }).remotePhotoUrls ?? {}
  const perTarget = { ...(current[target] ?? {}), [entryId]: url }
  return { ...draft, remotePhotoUrls: { ...current, [target]: perTarget } } as T
}

/** 构造一条基线引用；`remoteUpdatedAt` 缺失时用内容指纹兜底。 */
export function makeRemoteRef(
  target: RemoteTarget,
  article: { id: string; kind: RemoteKind; updatedAt: string; isPublished: boolean },
  syncedLocalSavedAt: number,
  remoteContentHash?: string,
  now: number = Date.now(),
): RemoteRef {
  const ref: RemoteRef = {
    target,
    resourceId: article.id,
    kind: article.kind,
    remoteUpdatedAt: article.updatedAt ?? '',
    isPublished: article.isPublished,
    syncedLocalSavedAt,
    syncedAt: now,
  }
  if (!article.updatedAt && remoteContentHash) ref.remoteContentHash = remoteContentHash
  return ref
}

/**
 * 按远端引用反查本地文章：扫 `remoteRefs`，匹配 target + resourceId。
 * 命中则复用，避免同一远端文章被另一目标二次拉取时重复新建。
 */
export function findLocalDraftByRemote<T extends DraftRecord>(
  drafts: T[],
  target: RemoteTarget,
  resourceId: string,
  kind?: RemoteKind,
): T | undefined {
  return drafts.find((draft) => {
    const ref = getRemoteRef(draft, target)
    if (!ref || ref.resourceId !== resourceId) return false
    return kind ? ref.kind === kind : true
  })
}
