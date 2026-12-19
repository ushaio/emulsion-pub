/**
 * 发布编排（R3 / R6 / R9）：用户**显式**选目标 + 可见性，把本地文章写回远端。
 *
 * 发布 = 唯一产生远端写的动作；编辑期不写远端（R1）。
 * 冲突门禁：发布前若远端 updatedAt 与基线不符，先抛冲突，交由 conflict 面板裁决，
 * 绝不静默覆盖。
 *
 * 目标客户端复用既有两套：站点走 `uploadPhotoWithProgress` / Wails 绑定；
 * MO 云走 `uploadCloudImage`。不新建第二套远端客户端。
 */
import { resolveAssetUrl, uploadPhotoWithProgress } from '@/lib/api'
import { uploadCloudImage } from '@/lib/official/cloud'
import { getSiteToken } from '@/lib/session/site-session'
import { getDraftRecord, saveDraftRecord } from '@/lib/db/client-db'
import { getStoryReferencedPhotoIds } from '@/lib/content/story-rich-content'
import { getMilkdownPhotoIds, getMilkdownUploadIds, hasPendingMilkdownUploads } from '@mo-gallery/milkdown/media'
import { moContentToMarkdown } from '@/lib/editor/mo-content'
import {
  type DraftWithContent,
  localChangedSince,
} from './conflict'
import {
  listLocalAssets,
  rewriteLocalAssetUrls,
  uploadMissingPhotos,
  type LocalAsset,
  type UploadedPhoto,
} from './assets'
import {
  type DraftRecord,
  type RemoteKind,
  type RemoteRef,
  type RemoteTarget,
  getRemotePhotoIds,
  getRemotePhotoUrls,
  getRemoteRef,
  getRemoteRefs,
  makeRemoteRef,
  publishKindForKey,
  setRemotePhotoId,
  setRemotePhotoUrl,
} from './types'
import {
  type Visibility,
  buildRemoteBody,
  createRemoteArticle,
  getRemoteArticle,
  updateRemoteArticle,
} from './remote'

export { type Visibility } from './remote'

export interface PublishOptions {
  target: RemoteTarget
  visibility: Visibility
  /**
   * 发布到官网时「官网那一份」的图片来源（仅 `target === 'mo'` 有意义）：
   * - `'site'`：复用自部署站点的图片——正文里保留站点上的完整图片链接，官网不存图；
   * - `'own'`（默认）：图片上传到官网图床，官网文章自带图片。
   */
  moImageSource?: 'own' | 'site'
  /** 缺图补传进度（done / total）。 */
  onUploadProgress?: (done: number, total: number) => void
  /** 供 UI 请求取消补传（检查到置位即停止）。 */
  shouldCancel?: () => boolean
}

export interface PublishResult {
  target: RemoteTarget
  resourceId: string
  updatedAt: string
  isPublished: boolean
}

/** 发布前的冲突门禁：远端已被别处改过（updatedAt 与基线不符）时抛冲突。 */
export class PublishConflictError extends Error {
  readonly target: RemoteTarget
  readonly resourceId: string
  readonly baseline?: string
  readonly remote?: string
  constructor(target: RemoteTarget, resourceId: string, baseline?: string, remote?: string) {
    super('远端文章已被修改，请先处理冲突再发布')
    this.name = 'PublishConflictError'
    this.target = target
    this.resourceId = resourceId
    this.baseline = baseline
    this.remote = remote
  }
}

/**
 * 正文里还留着未上传的占位卡，发布被拦下。
 *
 * 带上待传项的 id（= 占位卡的 uploadId）是为了让发布弹窗能把这条错误变成一句可回答的提问 ——
 * 「现在上传并继续发布」。真正的上传由编辑器注册的 runner 负责（见 `pending-uploads.ts`）：
 * 占位卡对应的字节、待传项状态、编辑器句柄都在编辑器手里，lib 层拿不到。
 */
export class PendingUploadsError extends Error {
  /** 正文里占位卡的 uploadId（与编辑器素材库的待传项 id 同源）。 */
  readonly uploadIds: string[]
  constructor(uploadIds: string[]) {
    super('正文中还有未上传的图片占位：请先在编辑器素材库上传这些图片（或移除对应占位卡片）再发布')
    this.name = 'PendingUploadsError'
    this.uploadIds = uploadIds
  }
}

/**
 * 发布本地文章到指定目标。
 *
 * 流程（design §6）：
 *   1. 冲突门禁：有基线时拉远端确认 updatedAt 未变；
 *   2. 补传缺图：按该目标映射判定，从本地字节上传并回填；
 *   3. 组装发布体（isPublished = visibility === 'public'）；
 *   4. create / update 远端；
 *   5. 回写 remoteRefs[target] 并保存本地。
 */
/**
 * 明确属于另一个目标的照片 id。
 *
 * 同一篇本地文章可以发布到站点或 MO 云，两边的照片 id 不互通，把站点的 id 发给 MO 云
 * （或反之）会让远端写直接报错。`remotePhotoIds` 按目标分开记账，所以「别的目标那份
 * 映射里的 id」就是可判定的外来者。
 */
function foreignPhotoIds(draft: DraftWithContent, target: RemoteTarget): Set<string> {
  const foreign = new Set<string>()
  for (const other of ['site', 'mo'] as RemoteTarget[]) {
    if (other === target) continue
    for (const photoId of Object.values(getRemotePhotoIds(draft, other))) foreign.add(photoId)
  }
  return foreign
}

/**
 * 素材库里选中的照片 id（素材库面板顺序）。
 *
 * `draft.photoIds` 就是叙事编辑器的素材库快照（`client-db.ts` 的
 * `StoryEditorData.photoIds`）：里面既有插进正文的照片，也有**只挑进素材库、正文里一张
 * 都没用**的照片 —— 后台素材库面板的「未使用」那一栏就是后者。发布体此前只带 links.json
 * 素材映射与正文引用，这些照片在远端「故事 ↔ 照片」关联里因此没有记录：网页素材库面板的
 * 「未使用」栏在桌面端发过的文章上永远是空的，站点详情页的「影像档案」也只能看到插进
 * 正文的那几张。
 *
 * 与 `contentReferencedPhotoIds` 同一条目标隔离规则：排除明确属于另一个目标的 id。
 */
function materialLibraryPhotoIds(draft: DraftWithContent, kind: RemoteKind, target: RemoteTarget): string[] {
  if (kind !== 'story' || !draft.photoIds?.length) return []
  const foreign = foreignPhotoIds(draft, target)
  return foreign.size === 0 ? draft.photoIds : draft.photoIds.filter((photoId) => !foreign.has(photoId))
}

/**
 * 正文里引用的照片 id（按正文出现顺序）。
 *
 * 在编辑器里直接上传插入的图片只把 `photoId` 写进正文（milkdown 的
 * `::media{… photoId="…"}` / tiptap 的 `<img data-photo-id="…">`），既没有进
 * `draft_assets`，也没有 links.json 里的远端映射 —— 于是远端叙事虽然挂着这些照片，
 * 照片表上却没有一条关联，站点详情页的「影像档案」区域整块不显示。
 *
 * 只认正文里的 id，并**排除明确属于另一个目标**的 id（见上）；这种情况下宁可维持
 * 「发正文、不连照片」的旧行为，也不要把发布变成失败。
 */
function contentReferencedPhotoIds(draft: DraftWithContent, kind: RemoteKind, target: RemoteTarget): string[] {
  if (kind !== 'story') return []
  const isMoEditor = draft.editorType === 'mo-editor'
  const ids = draft.editorType === 'milkdown' || isMoEditor
    ? [...getMilkdownPhotoIds(isMoEditor ? moContentToMarkdown(draft.moContent) : draft.milkContent ?? '')]
    : [...getStoryReferencedPhotoIds(draft.tiptapContent ?? '')]
  if (ids.length === 0) return []
  const foreign = foreignPhotoIds(draft, target)
  return foreign.size === 0 ? ids : ids.filter((photoId) => !foreign.has(photoId))
}

/**
 * 官网备份故事的封面地址（站点上的绝对 URL）。
 *
 * 封面优先取草稿的 `coverPhotoId`（素材库照片），其次是 `pendingCoverId`（待传图封面）：
 * 先查这次发布已映射到的站点图片地址表（`remoteUrls`），查不到再回读站点已发布的故事，
 * 按 id 找到封面照片的 url / thumbnailUrl 并补成绝对地址。找不到返回 null。
 */
async function resolveBackupCoverUrl(
  draft: DraftWithContent,
  remoteUrls: Record<string, string>,
): Promise<string | null> {
  const record = draft as DraftWithContent & { pendingCoverId?: string | null }
  const coverKey = (typeof record.coverPhotoId === 'string' && record.coverPhotoId)
    || (typeof record.pendingCoverId === 'string' && record.pendingCoverId)
    || ''
  if (!coverKey) return null
  const mapped = remoteUrls[coverKey] || getRemotePhotoUrls(draft, 'site')[coverKey]
  if (mapped) return resolveAssetUrl(mapped)
  const siteRef = getRemoteRef(draft, 'site')
  if (!siteRef || siteRef.kind !== 'story') return null
  const siteStory = await getRemoteArticle('site', 'story', siteRef.resourceId).catch(() => null)
  const cover = siteStory?.photos?.find((photo) => photo.id === coverKey)
  const url = cover?.url || cover?.thumbnailUrl
  return url ? resolveAssetUrl(url) : null
}

export async function publish(key: string, options: PublishOptions): Promise<PublishResult> {
  const { target, visibility, moImageSource, onUploadProgress, shouldCancel } = options
  const record = await getDraftRecord(key)
  if (!record) throw new Error(`本地文章不存在：${key}`)
  const draft = record as DraftWithContent
  const kind = publishKindForKey(key)
  if (!kind) throw new Error(`无法判定文章类型：${key}`)

  // 正文里还留着未解析的上传占位（kind='upload'）就是坏正文：占位卡只有 uploadId，
  // 远端既没有这场编辑会话也没有对应的本地素材，发过去只会渲染成裂图。
  // 保存本地不拦（草稿可以原样存，见 StoriesTab 的保存处理），发布必须拦 ——
  // 而且要拦在「补传缺图」之前：那一步会上传字节并回填远端照片 id，属于有副作用的动作。
  // 这里抛带 id 的类型化错误：发布弹窗据此询问「要不要现在上传」，而不是只把错误甩给用户。
  const pendingUploadIds = pendingUploadIdsOf(draft)
  if (pendingUploadIds.length > 0) {
    throw new PendingUploadsError(pendingUploadIds)
  }

  const ref = getRemoteRef(draft, target)

  // 1. 冲突门禁。
  if (ref) {
    const remote = await getRemoteArticle(target, kind, ref.resourceId)
    if (remote && remote.updatedAt !== ref.remoteUpdatedAt) {
      throw new PublishConflictError(target, ref.resourceId, ref.remoteUpdatedAt, remote.updatedAt)
    }
  }

  // 2. 补传缺图并回填「图片来源目标」的 cloudPhotoId，同时记住远端地址（供正文替换本地地址）。
  //    - 官网备份（target='mo' 且 moImageSource='site'）：图片上传到**自部署站点**，正文复用
  //      站点上的完整图片链接；官网本身不存图、不建任何 Assets 行，只落一篇文章。
  //    - 其余情况：图片上传到发布目标那朵云（个人站点，或官网图床）。
  const backup = target === 'mo' && moImageSource === 'site'
  const uploadTarget: RemoteTarget = backup ? 'site' : target
  let working: DraftRecord = draft
  const assets = await listLocalAssets(key)
  let remoteUrls = getRemotePhotoUrls(draft, uploadTarget)
  if (assets.length > 0) {
    const perTarget = getRemotePhotoIds(draft, uploadTarget)
    const upload = makeUploader(uploadTarget)
    const uploaded = await uploadMissingPhotos(
      key,
      assets,
      perTarget,
      upload,
      (done, total) => {
        onUploadProgress?.(done, total)
      },
    )
    for (const [entryId, photoId] of Object.entries(uploaded.photoIds)) {
      working = setRemotePhotoId(working, uploadTarget, entryId, photoId)
    }
    for (const [entryId, url] of Object.entries(uploaded.urls)) {
      working = setRemotePhotoUrl(working, uploadTarget, entryId, url)
      remoteUrls = { ...remoteUrls, [entryId]: url }
    }
    if (shouldCancel?.()) return finishCancelled()
  }
  // 官网备份要的是「完整链接」：站点上传回来的地址可能只是站内相对路径（站点没配公开域名
  // 时是 `/uploads/...`），官网读不到，统一补成站点绝对地址；本来就是绝对地址的原样保留。
  if (backup) {
    remoteUrls = Object.fromEntries(
      Object.entries(remoteUrls).map(([entryId, url]) => [entryId, resolveAssetUrl(url)]),
    )
  }

  // 3. 组装发布体 photoIds：
  //    - 官网备份不往官网塞任何照片 id —— 照片只在站点那一份，官网文章里的图片由正文的
  //      站点链接直接引用；官网侧 photoIds 留空，自然也不会产生悬空引用。
  //    - 其余目标照旧三份 id 去重相加（素材库快照 / links.json 映射 / 正文引用）。
  const photoIds: string[] = []
  if (!backup) {
    const seenPhotoIds = new Set<string>()
    const pushPhotoId = (photoId: string | undefined) => {
      if (!photoId || seenPhotoIds.has(photoId)) return
      seenPhotoIds.add(photoId)
      photoIds.push(photoId)
    }
    for (const photoId of materialLibraryPhotoIds(working as DraftWithContent, kind, target)) {
      pushPhotoId(photoId)
    }
    for (const asset of assets) {
      pushPhotoId(getRemotePhotoIds(working, target)[asset.entryId])
    }
    for (const photoId of contentReferencedPhotoIds(working as DraftWithContent, kind, target)) {
      pushPhotoId(photoId)
    }
  }
  // 正文里的图片地址此时仍是文章文件夹的本地地址（`/__articles/...`），远端读不到；
  // 发布体里换成上传后的地址（官网备份时即站点上的地址），本地稿保持不动（下次还能直接改）。
  // mo-editor 发布：先把 moContent（原生文档 JSON）转成 Markdown，按 milkdown 身份组装发布体。
  // 只改「发布副本」，本地记录仍保留 editorType: 'mo-editor' 与 moContent 原样不动。
  const source = working as DraftWithContent
  const isMoEditor = source.editorType === 'mo-editor'
  const baseMilkContent = isMoEditor ? moContentToMarkdown(source.moContent) : source.milkContent
  const publishing: DraftWithContent = {
    ...source,
    ...(isMoEditor ? { editorType: 'milkdown' } : {}),
    milkContent: rewriteLocalAssetUrls(baseMilkContent, key, assets, remoteUrls),
    tiptapContent: rewriteLocalAssetUrls(source.tiptapContent, key, assets, remoteUrls) ?? undefined,
  }
  // 官网备份：正文里还有一类站点图是编辑器直接插进正文、只存了站点相对路径（`/uploads/...`，
  // 站点没配公开域名时常见）的——它们不在 links.json，上一步替换不到；这里统一补成站点绝对地址，
  // 否则官网按自己的域名去解析 `/uploads/...` 会 404。已经是绝对地址的不受影响。
  if (backup) {
    const absolutizeSitePaths = (value: string): string =>
      value.replace(/(["'(])(\/uploads\/)/g, (_match, lead: string, path: string) => lead + resolveAssetUrl(path))
    if (publishing.milkContent) publishing.milkContent = absolutizeSitePaths(publishing.milkContent)
    if (publishing.tiptapContent) publishing.tiptapContent = absolutizeSitePaths(publishing.tiptapContent)
    if (typeof publishing.tiptapContentJson === 'string') {
      publishing.tiptapContentJson = absolutizeSitePaths(publishing.tiptapContentJson)
    }
  }
  const body = buildRemoteBody(publishing, kind, photoIds, visibility)
  // 官网备份没有官网端封面图可引用（官网不存图）：不用悬空的 photo id，改把封面在站点上的
  // 绝对地址作为 coverUrl 一并写进官网文章，官网列表与详情页用它在官网展示封面（裁剪沿用本地）。
  // 只有真取不到封面地址时才维持清空。
  if (backup && kind === 'story') {
    const coverUrl = await resolveBackupCoverUrl(working, remoteUrls)
    body.coverPhotoId = null
    if (coverUrl) {
      body.coverUrl = coverUrl
    } else {
      body.coverCrop = null
    }
  }

  // 4. create / update。
  const written = ref
    ? await updateRemoteArticle(target, kind, ref.resourceId, body)
    : await createRemoteArticle(target, kind, body)

  // 5. 回写基线并保存。
  const savedAt = Date.now()
  const nextRef = makeRemoteRef(
    target,
    { id: written.id, kind, updatedAt: written.updatedAt, isPublished: written.isPublished },
    savedAt,
  )
  // 官网那一份把「图从哪来」写进基线：`site` = 这次是「站点 + 官网备份」（正文引用站点图），
  // `own` = 官网图床。以前没落这个字段，界面只能靠「官网侧有没有 photoIds」猜，
  // 纯文字稿那种两边都空的情况就猜错；画布上的「备份」箭头直接读它。
  if (target === 'mo') nextRef.imageSource = backup ? 'site' : 'own'
  working = {
    ...working,
    savedAt,
    cloudSynced: true,
    remoteRefs: { ...getRemoteRefs(working), [target]: nextRef } as Record<string, RemoteRef>,
  }
  await saveDraftRecord(key, working as unknown as Record<string, unknown>, { kind: 'publish', target })

  return {
    target,
    resourceId: written.id,
    updatedAt: written.updatedAt,
    isPublished: written.isPublished,
  }
}

function finishCancelled(): never {
  throw new Error('发布已取消')
}

/** 按目标构造「本地字节 → 远端照片身份（id + 地址）」的上传函数。 */
function makeUploader(target: RemoteTarget): (file: File, asset: LocalAsset) => Promise<UploadedPhoto> {
  if (target === 'mo') {
    return async (file) => {
      const result = await uploadCloudImage(file)
      // 优先公开地址：`url` 在未开直链时是本机代理地址，远端文章读不到。
      const url = result.image.publicUrl || result.image.directUrl || result.image.url
      return { photoId: result.image.id, url: url || undefined }
    }
  }
  return async (file, asset) => {
    const token = await getSiteToken()
    if (!token) throw new Error('未连接个人站点，无法上传图片')
    const photo = await uploadPhotoWithProgress({
      token,
      file,
      title: asset.fileName.replace(/\.[^/.]+$/, ''),
      tags: [],
      origin_flag: 'desktop',
      onProgress: () => undefined,
    })
    return { photoId: photo.id, url: photo.url ?? undefined }
  }
}

/**
 * 正文里还没上传的占位图（uploadId 列表）—— 与 `publish` 拦截 `PendingUploadsError`
 * 是同一条判定，发布弹窗打开时据此预先提示「上传 N 张图并发布」。
 */
export function pendingUploadIdsOf(draft: unknown): string[] {
  const record = draft as DraftWithContent | undefined
  const isMoEditor = record?.editorType === 'mo-editor'
  const milkContent = isMoEditor ? moContentToMarkdown(record?.moContent) : record?.milkContent ?? ''
  if (!hasPendingMilkdownUploads(milkContent)) return []
  return [...getMilkdownUploadIds(milkContent)]
}

/** 本地相对该目标上次同步 / 发布是否有改动（无基线时为 false）。 */
export function hasLocalChangesOn(draft: unknown, target: RemoteTarget): boolean {
  return localChangedSince(draft as DraftRecord | undefined, getRemoteRef(draft, target))
}

/** 该草稿是否在指定目标上已发布（供 UI 派生状态用）。 */
export function isPublishedOn(draft: unknown, target: RemoteTarget): boolean {
  return getRemoteRef(draft, target)?.isPublished ?? false
}

/** 供 UI 读取：草稿的所有远端基线。 */
export function remoteRefsOf(draft: unknown): ReturnType<typeof getRemoteRefs> {
  return getRemoteRefs(draft)
}

export type { RemoteKind, RemoteTarget }
