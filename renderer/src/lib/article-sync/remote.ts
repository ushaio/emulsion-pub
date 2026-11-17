/**
 * 远端文章访问器：把自部署站点与 MO 云两套 DTO 归一成 `RemoteArticle`，
 * 并集中构造发布体 / 判定缺图。pull.ts 与 publish.ts 共用，避免各自再写一份映射
 * （code-reuse：同一契约只有一个 owner）。
 *
 * 目标由调用方**显式**给出（'site' | 'mo'），不再读全局云服务开关 —— 发布目标
 * 必须每次确认（R3/R6），而全局开关只决定浏览/图库上下文看哪朵云。
 */
import * as App from '@/../bindings/mo-gallery-desktop/app'
import {
  cloudAssetUrl,
  createCloudArticle,
  deleteCloudArticle,
  getCloudArticle,
  listAllCloudPhotos,
  listCloudArticles,
  updateCloudArticle,
  type CloudArticleDto,
} from '@/lib/official/cloud'
import type { PhotoDTO, StoryDTO, BlogDTO } from '@/types/service-models'
import {
  type RemoteArticle,
  type RemoteKind,
  type RemoteTarget,
} from './types'
import type { DraftWithContent } from './conflict'

/** 站点 BlogDTO → RemoteArticle。 */
function fromSiteBlog(blog: BlogDTO): RemoteArticle {
  return {
    id: blog.id,
    kind: 'blog',
    title: blog.title,
    editorType: blog.editorType || 'tiptap',
    contentEditorTypes: blog.contentEditorTypes ?? [],
    tiptapContent: blog.tiptapContent ?? '',
    tiptapContentJson: blog.tiptapContentJson ?? null,
    milkContent: blog.milkContent ?? null,
    category: blog.category,
    tags: blog.tags,
    photoIds: [],
    isPublished: blog.isPublished,
    createdAt: blog.createdAt,
    updatedAt: blog.updatedAt,
  }
}

/** 站点 StoryDTO → RemoteArticle（带照片明细，供拉取资产字节）。 */
function fromSiteStory(story: StoryDTO): RemoteArticle {
  const photos = (story.photos ?? []) as unknown as PhotoDTO[]
  return {
    id: story.id,
    kind: 'story',
    title: story.title,
    editorType: story.editorType || 'tiptap',
    contentEditorTypes: story.contentEditorTypes ?? [],
    tiptapContent: story.tiptapContent ?? '',
    tiptapContentJson: story.tiptapContentJson ?? null,
    milkContent: story.milkContent ?? null,
    coverPhotoId: story.coverPhotoId ?? null,
    coverCrop: story.coverCrop ?? null,
    storyDate: story.storyDate ?? null,
    photoIds: photos.map((photo) => photo.id),
    photos: photos.map((photo) => ({ id: photo.id, url: photo.url ?? undefined, thumbnailUrl: photo.thumbnailUrl ?? null })),
    isPublished: story.isPublished,
    createdAt: story.createdAt,
    updatedAt: story.updatedAt,
  }
}

/** MO 云 CloudArticleDto → RemoteArticle（照片字节地址在远端 url 映射里补齐）。 */
function fromCloudArticle(row: CloudArticleDto, photoUrls: Map<string, string>): RemoteArticle {
  const photoIds = row.photoIds ?? []
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    editorType: row.editorType || 'tiptap',
    contentEditorTypes: row.contentEditorTypes ?? [],
    tiptapContent: row.tiptapContent ?? '',
    tiptapContentJson: row.tiptapContentJson ?? null,
    milkContent: row.milkContent ?? null,
    category: row.category,
    tags: row.tags,
    coverPhotoId: row.coverPhotoId ?? null,
    coverCrop: row.coverCrop ?? null,
    storyDate: row.storyDate ?? null,
    photoIds,
    photos: photoIds.map((id) => ({ id, url: photoUrls.get(id) })),
    isPublished: row.isPublished,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/** 拉取一个目标下某类文章的完整列表（正文 + 照片元数据）。 */
export async function listRemoteArticles(target: RemoteTarget, kind: RemoteKind): Promise<RemoteArticle[]> {
  if (target === 'site') {
    if (kind === 'blog') return (await App.GetBlogs()).map(fromSiteBlog)
    return (await App.GetStories()).map(fromSiteStory)
  }
  const rows = await listCloudArticles(kind)
  // 叙事正文引用的照片需要 url 才能下字节；只在确有用到时拉一次全量照片。
  const needsPhotos = rows.some((row) => (row.photoIds?.length ?? 0) > 0)
  const photoUrls = new Map<string, string>()
  if (needsPhotos) {
    for (const photo of await listAllCloudPhotos()) {
      // 字节一律走本机会话代理：同源、带 Bearer，且不依赖对象存储桶的 CORS 配置
      // （自定义域名一般没配 CORS，跨域 fetch 会被浏览器拦下；直链只用于 <img> 展示）。
      const url = photo.cloudScope ? cloudAssetUrl(photo.id, photo.cloudScope) : photo.url
      if (url) photoUrls.set(photo.id, url)
    }
  }
  return rows.map((row) => fromCloudArticle(row, photoUrls))
}

/** 取单篇远端文章（发布前冲突门禁用，避免每次都拉全量列表）。不存在时返回 null。 */
export async function getRemoteArticle(target: RemoteTarget, kind: RemoteKind, resourceId: string): Promise<RemoteArticle | null> {
  if (target === 'site') {
    if (kind === 'blog') {
      const blog = await App.GetBlog(resourceId)
      return blog ? fromSiteBlog(blog) : null
    }
    const story = await App.GetStory(resourceId)
    return story ? fromSiteStory(story) : null
  }
  const row = await getCloudArticle(resourceId)
  return row ? fromCloudArticle(row, new Map()) : null
}

export type Visibility = 'public' | 'draft'

/**
 * 就地把草稿字段拼成发布体（与既有编辑器的字段口径一致）。
 *
 * 站点校验按 `editorType` **二选一**：tiptap 只接受 tiptap 正文，milkdown 只接受
 * milkContent；同时带上另一种编辑器的字段会被 400 拒绝
 * （`server/lib/article-content.ts` 的 `validateArticleContent`）。因此这里只发当前
 * 编辑器那一路的正文，绝不把未使用的字段填成空串/null 一起发出去。
 */
export function buildRemoteBody(
  draft: DraftWithContent,
  kind: RemoteKind,
  photoIds: string[],
  visibility: Visibility,
): Record<string, unknown> {
  const editorType = draft.editorType === 'milkdown' ? 'milkdown' : 'tiptap'
  const body: Record<string, unknown> = {
    title: draft.title ?? '',
    editorType,
    isPublished: visibility === 'public',
  }
  if (editorType === 'milkdown') {
    body.milkContent = draft.milkContent ?? ''
  } else {
    body.tiptapContent = draft.tiptapContent ?? ''
    body.tiptapContentJson = draft.tiptapContentJson ?? null
  }
  if (kind === 'blog') {
    body.category = draft.category ?? ''
    body.tags = draft.tags ?? ''
  } else {
    body.photoIds = photoIds
    if (draft.coverPhotoId !== undefined) body.coverPhotoId = draft.coverPhotoId ?? null
    if (draft.coverCrop !== undefined) body.coverCrop = draft.coverCrop ?? null
    // 叙事日期优先用草稿里单独存的 storyDate（编辑器可改成更早的拍摄日），老草稿回落创建日期
    const storyDate = draft.storyDate ?? draft.createdAt
    if (storyDate) body.storyDate = storyDate
  }
  return body
}

export interface RemoteWriteResult {
  id: string
  updatedAt: string
  isPublished: boolean
}

/** 新建一篇文章（显式目标）。 */
export async function createRemoteArticle(
  target: RemoteTarget,
  kind: RemoteKind,
  body: Record<string, unknown>,
): Promise<RemoteWriteResult> {
  if (target === 'site') {
    if (kind === 'blog') {
      const created = await App.CreateBlog(body as unknown as Parameters<typeof App.CreateBlog>[0])
      if (!created) throw new Error('站点未返回创建结果')
      return { id: created.id, updatedAt: created.updatedAt, isPublished: created.isPublished }
    }
    const created = await App.CreateStory(body as unknown as Parameters<typeof App.CreateStory>[0])
    if (!created) throw new Error('站点未返回创建结果')
    return { id: created.id, updatedAt: created.updatedAt, isPublished: created.isPublished }
  }
  const created = await createCloudArticle(kind, body)
  return { id: created.id, updatedAt: created.updatedAt, isPublished: created.isPublished }
}

/**
 * 更新一篇文章（显式目标）。站点走 Wails 绑定；MO 云走官网 PATCH，官网对
 * 从未同步的草稿 id 返回 404 时回落创建（与 desktop-library 的兼容口径一致）。
 *
 * 站点叙事的照片顺序：`UpdateStoryParams` 不接受 photoIds，需在更新正文后再走
 * `ReorderStoryPhotos`（与既有 `StoriesTab.doSaveStory` 同一口径）。
 */
export async function updateRemoteArticle(
  target: RemoteTarget,
  kind: RemoteKind,
  resourceId: string,
  body: Record<string, unknown>,
): Promise<RemoteWriteResult> {
  if (target === 'site') {
    if (kind === 'story') {
      const { photoIds, ...rest } = body
      const updated = await App.UpdateStory(resourceId, rest as unknown as Parameters<typeof App.UpdateStory>[1])
      if (!updated) throw new Error('站点未返回更新结果')
      let result = updated
      if (Array.isArray(photoIds) && photoIds.length > 0) {
        const reordered = await App.ReorderStoryPhotos(resourceId, photoIds as string[])
        if (reordered) result = reordered
      }
      return { id: result.id, updatedAt: result.updatedAt, isPublished: result.isPublished }
    }
    const updated = await App.UpdateBlog(resourceId, body as unknown as Parameters<typeof App.UpdateBlog>[1])
    if (!updated) throw new Error('站点未返回更新结果')
    return { id: updated.id, updatedAt: updated.updatedAt, isPublished: updated.isPublished }
  }
  try {
    const updated = await updateCloudArticle(resourceId, kind, body)
    return { id: updated.id, updatedAt: updated.updatedAt, isPublished: updated.isPublished }
  } catch (error) {
    if (isOfficialNotFound(error)) {
      const created = await createCloudArticle(kind, body)
      return { id: created.id, updatedAt: created.updatedAt, isPublished: created.isPublished }
    }
    throw error
  }
}

function isOfficialNotFound(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'status' in error && (error as { status?: unknown }).status === 404)
}

/**
 * 删除一篇文章（显式目标）。
 *
 * 远端已经不存在时视为删除成功：MO 云对未知 id 返回 404，站点删除一个已被
 * 别处删掉的 id 也应按幂等处理，否则用户会在不该报错的地方看到失败提示。
 * 站点侧其余错误（断网、鉴权失效）照常抛出，由调用方汇总。
 */
export async function deleteRemoteArticle(
  target: RemoteTarget,
  kind: RemoteKind,
  resourceId: string,
): Promise<void> {
  if (target === 'site') {
    if (kind === 'blog') {
      await App.DeleteBlog(resourceId)
      return
    }
    await App.DeleteStory(resourceId)
    return
  }
  try {
    await deleteCloudArticle(resourceId)
  } catch (error) {
    if (isOfficialNotFound(error)) return
    throw error
  }
}
