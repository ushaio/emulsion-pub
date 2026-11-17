import * as App from '@/../bindings/mo-gallery-desktop/app'
import { CreateEditorAiConversation, GetAiHttpPort, GetAiImageDataURL } from './editor-ai-bridge'
import { CreateAlbumParams, CreateFriendParams, ListPhotosParams } from '@/types/service-models'
import type { AlbumDTO, PhotoDTO, FilmRollDTO as WireFilmRoll, BlogDTO, StoryDTO, CommentDTO as WireComment, FriendDTO as WireFriend, OverviewDTO as WireOverview, PaginatedResponse as WirePaginated, ListCommentsParams, UpdateFriendParams, ReorderFriendItem } from '@/types/service-models'
import type { Album, Photo, FriendLink } from '@/types/index'
import type { PhotoDto } from './types'
import type { FilmRollDTO, PhotoDTO as FilmPhotoDTO } from '@/features/library/cloud/film-rolls/types'
import { requireWailsResult } from '@/lib/desktop/wails-contracts'
import { useCloudService } from '@/store/cloud-service'
import {
  listCloudAlbums,
  getCloudAlbum,
  createCloudAlbum,
  updateCloudAlbum,
  deleteCloudAlbum,
  addCloudAlbumPhotos,
  removeCloudAlbumPhoto,
  setCloudAlbumCover,
  listCloudFilmRolls,
  getCloudFilmRoll,
  createCloudFilmRoll,
  updateCloudFilmRoll,
  deleteCloudFilmRoll,
  addCloudFilmRollPhotos,
  removeCloudFilmRollPhoto,
  setCloudFilmRollOrder,
  listCloudArticles,
  createCloudArticle,
  updateCloudArticle,
  deleteCloudArticle,
  listCloudSiteTags,
  listAllCloudPhotos,
  listCloudComments,
  updateCloudCommentStatus,
  deleteCloudComment,
  listCloudFriends,
  createCloudFriend,
  updateCloudFriend,
  deleteCloudFriend,
  reorderCloudFriends,
  getCloudOverview,
  generateCloudImage,
  editCloudImage,
  uploadCloudImage,
  OfficialCloudError,
  type CloudArticleKind,
  type CloudCommentStatus,
  type CloudImageItem,
  type CloudOverview,
} from '@/lib/official/cloud'


/**
 * 云端资源库的统一数据入口：按云服务（自部署 / MO云）分派到对应后端，
 * 返回统一的本地模型形状。调用方（相册/胶卷/文章组件）不感知后端差异（R13）。
 */
function isMo() {
  return useCloudService.getState().service === 'mo'
}

export function normalizeDesktopPhoto(photo: PhotoDTO | Photo): Photo {
  return {
    ...photo,
    storagePluginId: photo.storagePluginId ?? undefined,
    storageSourceId: photo.storageSourceId ?? undefined,
    path: photo.path ?? undefined,
    thumbPath: photo.thumbPath ?? undefined,
    storageUrlExpiresAt: photo.storageUrlExpiresAt ?? undefined,
    size: photo.size ?? undefined,
    fileHash: photo.fileHash ?? undefined,
    cameraId: photo.cameraId ?? undefined,
    lensId: photo.lensId ?? undefined,
    camera: photo.camera ?? undefined,
    lens: photo.lens ?? undefined,
    cameraMake: photo.cameraMake ?? undefined,
    cameraModel: photo.cameraModel ?? undefined,
    lensModel: photo.lensModel ?? undefined,
    focalLength: photo.focalLength ?? undefined,
    aperture: photo.aperture ?? undefined,
    shutterSpeed: photo.shutterSpeed ?? undefined,
    iso: photo.iso ?? undefined,
    takenAt: photo.takenAt ?? undefined,
    orientation: photo.orientation ?? undefined,
    software: photo.software ?? undefined,
    gps: photo.gps ?? undefined,
    filmRollId: photo.filmRollId ?? undefined,
    filmRollName: photo.filmRollName ?? undefined,
  }
}

function articleEquipment(source: Photo['camera']): PhotoDto['camera'] {
  if (!source) return undefined
  const displayName = 'displayName' in source && typeof source.displayName === 'string' ? source.displayName : source.name
  return { id: source.id, name: source.name, displayName }
}

export function toArticlePhoto(source: PhotoDTO | Photo): PhotoDto {
  const photo = normalizeDesktopPhoto(source)
  return {
    ...photo,
    camera: articleEquipment(photo.camera),
    lens: articleEquipment(photo.lens),
    photoType: photo.photoType === 'digital' ? 'digital' : photo.photoType === 'film' ? 'film' : undefined,
    originFlag: photo.originFlag === 'web' || photo.originFlag === 'mobile' || photo.originFlag === 'desktop' ? photo.originFlag : undefined,
    storageRuntime: photo.storageRuntime === 'web' ? 'web' : photo.storageRuntime === 'desktop-plugin' ? 'desktop-plugin' : undefined,
  }
}

function album(source: AlbumDTO): Album {
  return { ...source, coverUrl: source.coverUrl ?? undefined, location: source.location ?? undefined, photos: source.photos?.map(normalizeDesktopPhoto) }
}

function filmPhoto(photo: PhotoDTO): FilmPhotoDTO {
  return { ...photo, thumbnailUrl: photo.thumbnailUrl ?? undefined, photoType: photo.photoType === 'digital' || photo.photoType === 'film' ? photo.photoType : undefined }
}

function filmRoll(source: WireFilmRoll): FilmRollDTO {
  return {
    ...source,
    format: source.format === '120' ? '120' : '135',
    filmPhotos: source.filmPhotos?.map(frame => ({ ...frame, photo: frame.photo ? filmPhoto(frame.photo) : undefined })),
  }
}

// ── MO云 映射 ──

function moFilmRoll(source: {
  id: string; name: string; brand: string; format: string; iso: number
  frameCount: number; notes: string | null; shootDate: string | null; endDate: string | null
  photoCount: number; photoIds: string[]; createdAt: string; updatedAt: string
  photos?: Photo[]
}): FilmRollDTO {
  const photos = source.photos ?? []
  return {
    id: source.id, name: source.name, brand: source.brand,
    format: source.format === '120' ? '120' : '135',
    iso: source.iso, frameCount: source.frameCount,
    notes: source.notes, shootDate: source.shootDate ?? undefined, endDate: undefined,
    createdAt: source.createdAt, updatedAt: source.updatedAt,
    photoCount: source.photoCount,
    filmPhotos: photos.map((photo, index) => ({
      id: `${source.id}:${photo.id}`,
      filmRollId: source.id,
      photoId: photo.id,
      frameNumber: index + 1,
      photo: filmPhoto(photo as unknown as PhotoDTO),
    })),
  }
}

function moStoryPhotos(articles: Array<Record<string, unknown>>, photos: Photo[]) {
  const byId = new Map(photos.map((photo) => [photo.id, photo]))
  return articles.map((article) => {
    const photoIds = (article.photoIds as string[] | undefined) ?? []
    const storyPhotos = photoIds.map((id) => byId.get(id)).filter((photo): photo is Photo => Boolean(photo))
    return { ...article, photos: storyPhotos.map((photo) => toArticlePhoto(photo)) }
  })
}

// ── 照片 ──

export async function GetAllPhotos() {
  if (isMo()) return listAllCloudPhotos()
  return (await App.GetAllPhotos()).map(normalizeDesktopPhoto)
}

export async function GetFilmPhotos() {
  if (isMo()) return listAllCloudPhotos().then(photos => photos.map(filmPhoto as unknown as (photo: Photo) => FilmPhotoDTO)) as unknown as FilmPhotoDTO[]
  return (await App.GetAllPhotos()).map(filmPhoto)
}

export async function GetPhotos(params: Partial<ListPhotosParams>) {
  const page = requireWailsResult(await App.GetPhotos(new ListPhotosParams(params)), 'GetPhotos')
  return { ...page, data: page.data.map(normalizeDesktopPhoto) }
}

export async function GetTags(): Promise<string[]> {
  if (isMo()) return listCloudSiteTags().then(rows => rows.map(row => row.tag))
  return App.GetTags()
}

// ── 相册 ──

export async function GetAlbums(): Promise<Album[]> {
  if (isMo()) return await listCloudAlbums() as unknown as Album[]
  return (await App.GetAlbums()).map(album)
}

export async function CreateAlbum(params: Partial<CreateAlbumParams>): Promise<Album> {
  if (isMo()) {
    return await createCloudAlbum({
      name: params.name ?? '',
      description: params.description ?? null,
      location: params.location ?? null,
      isPublished: params.isPublished ?? true,
      sortOrder: params.sortOrder ?? 0,
    }) as unknown as Album
  }
  return album(requireWailsResult(await App.CreateAlbum(new CreateAlbumParams(params)), 'CreateAlbum'))
}

export async function GetAlbum(...args: Parameters<typeof App.GetAlbum>): Promise<Album> {
  if (isMo()) {
    const result = await getCloudAlbum(args[0])
    if (!result) throw new Error('相册不存在或已被删除')
    return result as unknown as Album
  }
  return album(requireWailsResult(await App.GetAlbum(...args), 'GetAlbum'))
}

export async function UpdateAlbum(...args: Parameters<typeof App.UpdateAlbum>): Promise<Album> {
  if (isMo()) {
    const [id, params] = args
    const { coverUrl: _coverUrl, ...patch } = (params ?? {}) as unknown as Record<string, unknown>
    return await updateCloudAlbum(id, patch) as unknown as Album
  }
  return album(requireWailsResult(await App.UpdateAlbum(...args), 'UpdateAlbum'))
}

export async function AddPhotosToAlbum(...args: Parameters<typeof App.AddPhotosToAlbum>): Promise<Album> {
  if (isMo()) {
    const [id, photoIds] = args
    return await addCloudAlbumPhotos(id, photoIds) as unknown as Album
  }
  return album(requireWailsResult(await App.AddPhotosToAlbum(...args), 'AddPhotosToAlbum'))
}

export async function RemovePhotoFromAlbum(...args: Parameters<typeof App.RemovePhotoFromAlbum>): Promise<Album> {
  if (isMo()) {
    const [albumId, photoId] = args
    return await removeCloudAlbumPhoto(albumId, photoId) as unknown as Album
  }
  return album(requireWailsResult(await App.RemovePhotoFromAlbum(...args), 'RemovePhotoFromAlbum'))
}

export async function SetAlbumCover(...args: Parameters<typeof App.SetAlbumCover>): Promise<Album> {
  if (isMo()) {
    const [albumId, photoId] = args
    return await setCloudAlbumCover(albumId, photoId) as unknown as Album
  }
  return album(requireWailsResult(await App.SetAlbumCover(...args), 'SetAlbumCover'))
}

// DeleteAlbum / DeleteFilmRoll / GetTags 的直通导出需要按服务分派，因此包装。
export async function DeleteAlbum(id: string): Promise<void> {
  if (isMo()) return deleteCloudAlbum(id)
  await App.DeleteAlbum(id)
}

// ── 胶卷 ──

export async function GetFilmRolls(): Promise<FilmRollDTO[]> {
  if (isMo()) return (await listCloudFilmRolls()).map(moFilmRoll)
  return (await App.GetFilmRolls()).map(filmRoll)
}

export async function GetFilmRoll(...args: Parameters<typeof App.GetFilmRoll>): Promise<FilmRollDTO> {
  if (isMo()) {
    const result = await getCloudFilmRoll(args[0])
    if (!result) throw new Error('胶卷不存在或已被删除')
    return moFilmRoll(result)
  }
  return filmRoll(requireWailsResult(await App.GetFilmRoll(...args), 'GetFilmRoll'))
}

export async function CreateFilmRoll(...args: Parameters<typeof App.CreateFilmRoll>): Promise<FilmRollDTO> {
  if (isMo()) {
    const [params] = args
    const created = await createCloudFilmRoll({
      name: params?.name ?? '',
      brand: params?.brand ?? '',
      format: params?.format ?? '',
      iso: params?.iso ?? 0,
      notes: params?.notes ?? null,
      shootDate: params?.shootDate ?? null,
    })
    return moFilmRoll(created)
  }
  return filmRoll(requireWailsResult(await App.CreateFilmRoll(...args), 'CreateFilmRoll'))
}

export async function UpdateFilmRoll(...args: Parameters<typeof App.UpdateFilmRoll>): Promise<FilmRollDTO> {
  if (isMo()) {
    const [id, params] = args
    const { frameCount: _frameCount, ...patch } = (params ?? {}) as Record<string, unknown>
    return moFilmRoll(await updateCloudFilmRoll(id, patch))
  }
  return filmRoll(requireWailsResult(await App.UpdateFilmRoll(...args), 'UpdateFilmRoll'))
}

export async function DeleteFilmRoll(id: string): Promise<void> {
  if (isMo()) return deleteCloudFilmRoll(id)
  await App.DeleteFilmRoll(id)
}

export async function AddPhotosToFilmRoll(...args: Parameters<typeof App.AddPhotosToFilmRoll>): Promise<FilmRollDTO> {
  if (isMo()) {
    const [id, photoIds] = args
    return moFilmRoll(await addCloudFilmRollPhotos(id, photoIds))
  }
  return filmRoll(requireWailsResult(await App.AddPhotosToFilmRoll(...args), 'AddPhotosToFilmRoll'))
}

export async function RemovePhotoFromFilmRoll(...args: Parameters<typeof App.RemovePhotoFromFilmRoll>): Promise<FilmRollDTO> {
  if (isMo()) {
    const [rollId, photoId] = args
    return moFilmRoll(await removeCloudFilmRollPhoto(rollId, photoId))
  }
  return filmRoll(requireWailsResult(await App.RemovePhotoFromFilmRoll(...args), 'RemovePhotoFromFilmRoll'))
}

// MO云 的帧序由 photoIds 有序数组表达；「按拍摄时间重排」在 MO云 等价于
// 读取当前序（客户端随后可用 SetFilmRollFrameOrder 提交新顺序）。
export async function ReorderFilmRollFrames(...args: Parameters<typeof App.ReorderFilmRollFrames>): Promise<FilmRollDTO> {
  if (isMo()) {
    const result = await getCloudFilmRoll(args[0])
    if (!result) throw new Error('胶卷不存在或已被删除')
    return moFilmRoll(result)
  }
  return filmRoll(requireWailsResult(await App.ReorderFilmRollFrames(...args), 'ReorderFilmRollFrames'))
}

export async function SetFilmRollFrameOrder(...args: Parameters<typeof App.SetFilmRollFrameOrder>): Promise<FilmRollDTO> {
  if (isMo()) {
    const [id, photoIds] = args
    return moFilmRoll(await setCloudFilmRollOrder(id, photoIds))
  }
  return filmRoll(requireWailsResult(await App.SetFilmRollFrameOrder(...args), 'SetFilmRollFrameOrder'))
}

// ── 文章 / 故事 ──

export async function GetBlogs(): Promise<BlogDTO[]> {
  if (isMo()) return await listCloudArticles('blog') as unknown as BlogDTO[]
  return App.GetBlogs()
}

export async function CreateBlog(...args: Parameters<typeof App.CreateBlog>): Promise<BlogDTO> {
  if (isMo()) {
    const [params] = args
    return await createCloudArticle('blog', { ...(params ?? {}) }) as unknown as BlogDTO
  }
  return requireWailsResult(await App.CreateBlog(...args), 'CreateBlog')
}

export async function UpdateBlog(...args: Parameters<typeof App.UpdateBlog>): Promise<BlogDTO> {
  if (isMo()) {
    const [id, params] = args
    try {
      return await updateCloudArticle(id, 'blog', { ...(params ?? {}) }) as unknown as BlogDTO
    } catch (error) {
      // 本地草稿（从未同步云端）恢复后首次保存：blogId 是草稿 UUID，官网没有
      // 这篇文章（404）——回落创建，语义即「首次保存到云」。
      if (error instanceof OfficialCloudError && error.status === 404) {
        return await createCloudArticle('blog', { ...(params ?? {}) }) as unknown as BlogDTO
      }
      throw error
    }
  }
  return requireWailsResult(await App.UpdateBlog(...args), 'UpdateBlog')
}

export async function DeleteBlog(id: string): Promise<void> {
  if (isMo()) return deleteCloudArticle(id)
  await App.DeleteBlog(id)
}

export async function GetStories(): Promise<StoryDTO[]> {
  if (isMo()) {
    const articles = await listCloudArticles('story')
    const needsPhotos = articles.some((article) => (article as { photoIds?: string[] }).photoIds?.length)
    const photos = needsPhotos ? await listAllCloudPhotos() : []
    return moStoryPhotos(articles as unknown as Array<Record<string, unknown>>, photos) as unknown as StoryDTO[]
  }
  return App.GetStories()
}

export async function CreateStory(...args: Parameters<typeof App.CreateStory>): Promise<StoryDTO> {
  if (isMo()) {
    const [params] = args
    const { photoIds, ...rest } = (params ?? {}) as unknown as Record<string, unknown>
    return await createCloudArticle('story', { ...rest, ...(photoIds ? { photoIds } : {}) }) as unknown as StoryDTO
  }
  return requireWailsResult(await App.CreateStory(...args), 'CreateStory')
}

export async function UpdateStory(...args: Parameters<typeof App.UpdateStory>): Promise<StoryDTO> {
  if (isMo()) {
    const [id, params] = args
    const { photoIds: _ignored, ...patch } = (params ?? {}) as unknown as Record<string, unknown>
    try {
      return await updateCloudArticle(id, 'story', patch) as unknown as StoryDTO
    } catch (error) {
      // 同 UpdateBlog：本地草稿恢复后首次保存，官网无此 id 时回落创建。
      if (error instanceof OfficialCloudError && error.status === 404) {
        return await createCloudArticle('story', patch) as unknown as StoryDTO
      }
      throw error
    }
  }
  return requireWailsResult(await App.UpdateStory(...args), 'UpdateStory')
}

export async function ReorderStoryPhotos(...args: Parameters<typeof App.ReorderStoryPhotos>): Promise<StoryDTO> {
  if (isMo()) {
    const [storyId, photoIds] = args
    return await updateCloudArticle(storyId, 'story', { photoIds }) as unknown as StoryDTO
  }
  return requireWailsResult(await App.ReorderStoryPhotos(...args), 'ReorderStoryPhotos')
}

export async function DeleteStory(id: string): Promise<void> {
  if (isMo()) return deleteCloudArticle(id)
  await App.DeleteStory(id)
}

// ── 评论审核 / 友链 / 概览（按云服务分派） ──
// 自部署走 Wails 绑定（Go 代理 /api/admin/*，services/comment.go、friend.go、
// overview.go）；MO云 走官网 owner 契约（§3.2：/api/site/comments、/api/site/friends、
// /api/site/overview）。两朵云的 DTO 折算成同一形状，页面组件不感知后端差异。

function normalizeCommentStatus(value: string): CloudCommentStatus {
  const text = value.toLowerCase()
  return text === 'approved' ? 'approved' : text === 'rejected' ? 'rejected' : 'pending'
}

function moCommentToWire(comment: {
  id: string; photoId: string; photoTitle: string | null; author: string
  authorUserId: string | null; content: string; status: CloudCommentStatus
  ip: string | null; createdAt: string
}): WireComment {
  return {
    id: comment.id,
    photoId: comment.photoId,
    author: comment.author,
    email: null,
    avatarUrl: null,
    content: comment.content,
    status: comment.status,
    ip: comment.ip,
    createdAt: comment.createdAt,
    updatedAt: comment.createdAt,
  } as WireComment
}

function moFriendToWire(friend: {
  id: string; name: string; url: string; description: string | null
  avatarUrl: string | null; featured: boolean; isActive: boolean
  sortOrder: number; createdAt: string; updatedAt: string
}): FriendLink {
  return {
    id: friend.id,
    name: friend.name,
    url: friend.url,
    description: friend.description ?? undefined,
    avatar: friend.avatarUrl ?? undefined,
    featured: friend.featured,
    sortOrder: friend.sortOrder,
    isActive: friend.isActive,
    createdAt: friend.createdAt,
    updatedAt: friend.updatedAt,
  }
}

/** 评论审核列表。self 走站点代理；MO 走官网 /api/site/comments，折算成分页包络。 */
export async function GetComments(params: Partial<ListCommentsParams> | { status?: string; photoId?: string; page?: number; limit?: number }): Promise<WirePaginated<WireComment> | null> {
  if (isMo()) {
    const page = Math.max(1, Math.floor(params.page ?? 1))
    const limit = Math.min(50, Math.max(1, Math.floor(params.limit ?? 20)))
    const status = normalizeCommentStatus(String(params.status ?? '')) as CloudCommentStatus
    const result = await listCloudComments({
      status: params.status ? status : '',
      photoId: params.photoId || undefined,
      page,
      pageSize: limit,
    })
    return {
      data: result.items.map(moCommentToWire),
      meta: { total: result.total, page: result.page, pageSize: result.pageSize, totalPages: Math.ceil(result.total / limit), hasMore: result.page * limit < result.total },
    } as unknown as WirePaginated<WireComment>
  }
  return requireWailsResult(await App.GetComments(params as ListCommentsParams), 'GetComments')
}

/** 审核一条评论（通过 / 拒绝）。 */
export async function UpdateCommentStatus(id: string, status: string): Promise<void> {
  if (isMo()) return updateCloudCommentStatus(id, normalizeCommentStatus(status))
  await App.UpdateCommentStatus(id, status)
}

/** 删除一条评论。 */
export async function DeleteComment(id: string): Promise<void> {
  if (isMo()) return deleteCloudComment(id)
  await App.DeleteComment(id)
}

/** 友链列表（按 sortOrder 排序由各自后端保证；MO 侧官网按 [userId, sortOrder] 索引）。 */
export async function GetFriends(): Promise<FriendLink[]> {
  if (isMo()) {
    const friends = await listCloudFriends()
    return friends.map(moFriendToWire).sort((left, right) => left.sortOrder - right.sortOrder)
  }
  return (await App.GetFriends()).map(friend => ({
    ...friend,
    description: friend.description ?? undefined,
    avatar: friend.avatar ?? undefined,
  }))
}

/** 新建友链。MO 契约的头像字段名是 avatarUrl，这里从自部署的 avatar 折算。 */
export async function CreateFriend(params: Partial<CreateFriendParams>): Promise<FriendLink> {
  if (isMo()) {
    const created = await createCloudFriend({
      name: params.name ?? '',
      url: params.url ?? '',
      description: params.description ? params.description : null,
      avatarUrl: params.avatar ? params.avatar : null,
      featured: params.featured ?? false,
      isActive: params.isActive ?? true,
      sortOrder: params.sortOrder ?? 0,
    })
    return moFriendToWire(created)
  }
  const created = requireWailsResult(await App.CreateFriend(new CreateFriendParams(params)), 'CreateFriend')
  if (!created) throw new Error('未返回创建的友链')
  return { ...created, description: created.description ?? undefined, avatar: created.avatar ?? undefined }
}

export async function UpdateFriend(...args: Parameters<typeof App.UpdateFriend>): Promise<FriendLink> {
  const [id, params] = args
  if (isMo()) {
    const patch = (params ?? {}) as UpdateFriendParams
    const updated = await updateCloudFriend(id, {
      ...(patch.name !== undefined && patch.name !== null ? { name: patch.name } : {}),
      ...(patch.url !== undefined && patch.url !== null ? { url: patch.url } : {}),
      ...(patch.description !== undefined ? { description: patch.description || null } : {}),
      ...(patch.avatar !== undefined ? { avatarUrl: patch.avatar || null } : {}),
      ...(patch.featured !== undefined && patch.featured !== null ? { featured: patch.featured } : {}),
      ...(patch.isActive !== undefined && patch.isActive !== null ? { isActive: patch.isActive } : {}),
      ...(patch.sortOrder !== undefined && patch.sortOrder !== null ? { sortOrder: patch.sortOrder } : {}),
    })
    return moFriendToWire(updated)
  }
  const updated = requireWailsResult(await App.UpdateFriend(...args), 'UpdateFriend')
  if (!updated) throw new Error('未返回更新后的友链')
  return { ...updated, description: updated.description ?? undefined, avatar: updated.avatar ?? undefined }
}

export async function DeleteFriend(id: string): Promise<void> {
  if (isMo()) return deleteCloudFriend(id)
  await App.DeleteFriend(id)
}

/**
 * 友链批量排序。官网没有批量端点，reorderCloudFriends 会逐条 PATCH sortOrder；
 * 中途失败会抛错，由调用方（FriendsPage）重拉列表恢复真实顺序。
 */
export async function ReorderFriends(items: ReorderFriendItem[]): Promise<void> {
  if (isMo()) return reorderCloudFriends(items.map(item => ({ id: item.id, sortOrder: item.sortOrder })))
  await App.ReorderFriends(items)
}

/** MO 概览聚合 → 自部署 OverviewDTO 形状（缺的字段按 0 折算，空数组占位）。 */
function moOverviewToWire(overview: CloudOverview): WireOverview {
  const num = (value: number | undefined) => value ?? 0
  const draft = (total: number | undefined, published: number | undefined) =>
    overview.draftAlbums !== undefined || overview.draftStories !== undefined || overview.draftBlogs !== undefined
      ? undefined
      : Math.max(0, num(total) - num(published))
  return {
    photoCount: num(overview.photoCount),
    digitalCount: 0,
    filmCount: 0,
    albumCount: num(overview.albumCount),
    storyCount: num(overview.storyCount),
    blogCount: num(overview.blogCount),
    filmRollCount: num(overview.filmRollCount),
    friendCount: num(overview.friendCount),
    commentCount: num(overview.commentCount),
    cameraCount: 0,
    lensCount: 0,
    tagCount: 0,
    featuredCount: num(overview.featuredCount),
    hiddenCount: num(overview.hiddenCount),
    pendingComments: num(overview.pendingComments),
    approvedComments: 0,
    rejectedComments: 0,
    totalSize: num(overview.totalSize),
    publishedAlbums: num(overview.publishedAlbums),
    draftAlbums: overview.draftAlbums ?? draft(overview.albumCount, overview.publishedAlbums) ?? 0,
    publishedStories: num(overview.publishedStories),
    draftStories: overview.draftStories ?? draft(overview.storyCount, overview.publishedStories) ?? 0,
    publishedBlogs: num(overview.publishedBlogs),
    draftBlogs: overview.draftBlogs ?? draft(overview.blogCount, overview.publishedBlogs) ?? 0,
    recentPhotos: (overview.recentPhotos ?? []) as unknown as WireOverview['recentPhotos'],
    recentStories: (overview.recentStories ?? []) as unknown as WireOverview['recentStories'],
    recentBlogs: (overview.recentBlogs ?? []) as unknown as WireOverview['recentBlogs'],
    photosThisMonth: num(overview.photosThisMonth),
    photosThisYear: 0,
    monthlyPhotos: [],
    photoActivityYear: overview.photoActivityYear,
    dailyPhotos: overview.dailyPhotos,
  } as unknown as WireOverview
}

/**
 * 站点概览聚合。self 走站点代理（services/overview.go）；MO 走官网
 * /api/site/overview（官网版本较旧时请求 404，由调用方降级到配额接口）。
 */
export async function GetOverview(): Promise<WireOverview | null> {
  if (isMo()) return moOverviewToWire(await getCloudOverview())
  return requireWailsResult(await App.GetOverview(), 'GetOverview')
}

/**
 * 按年份拉取概览聚合（首页活动图的年份选择）。self 走站点代理
 * （services/overview.go GetOverviewYear）；MO 走官网
 * /api/site/overview?year=N。服务器对非法/未来年份回退到当前年份。
 */
export async function GetOverviewYear(year: number): Promise<WireOverview | null> {
  if (isMo()) return moOverviewToWire(await getCloudOverview(year))
  return requireWailsResult(await App.GetOverviewYear(year), 'GetOverviewYear')
}

// ── AI 生图（按云服务分派，决策 D7）──

export interface AiImageGenerationResult {
  /** 可展示的图片地址：自部署是本地 editor-ai 的 data URL；MO云 是会话隔离的云资产 URL。 */
  url: string
  /** MO云 命中时携带：产物已由官网落成当前账号的 CloudImage（计入配额），可直接进云图库。 */
  cloudImage?: CloudImageItem
}

/**
 * 生图面板的统一生成入口。两张输入图的角色由调用方按模式决定（见 AiImagePage）：
 * **目标图**是要被按照提示词修改的那张底图，**参考图**只提供风格 / 构图。
 *
 * - self：本地 editor-ai 服务（127.0.0.1 HTTP + SSE，provider 由本地 AI 配置
 *   决定），产物存本地 editor-ai.db，经 GetAiImageDataURL 展示；
 * - MO：官网 POST /api/ai/image-generations（provider 由管理员配置），产物
 *   直接落 R2 为该账号的 CloudImage 并计配额——不再依赖自部署生图通道，
 *   也不经本地 editor-ai（决策 D7）。官网未部署该端点（旧版本 404）时给出
 *   可理解的提示，而不是裸的错误码。
 */
export async function GenerateAiImage(params: {
  prompt: string
  /** 本地会话标题（生图面板用于把生成记录挂到会话上）；MO 模式忽略。 */
  conversationTitle?: string
  /**
   * 生图模型（`provider:model`）。self 走本地 editor-ai 的 imageModel；MO 模式
   * provider 由官网管理员统一配置，忽略该字段（界面上是锁定项）。省略时两端
   * 都回退到各自配置的默认图像模型。
   */
  imageModel?: string
  /** 生图尺寸（1024x1024 / 1024x1792 / 1792x1024）；两端都支持，省略则由服务端定。 */
  imageSize?: string
  /**
   * 目标图（**要被按照提示词修改的那张底图**）：本地通道的 data URL。可选 —— 不给就是
   * 纯文字生图；给了它，本地 `/ai/generate` 就把它排在 `images` 首位交给 provider。
   */
  targetImageUrl?: string
  /**
   * 参考图（**只提供风格 / 构图**，自己不是改图对象）：本地通道的 data URL。
   * 只有「目标图 + 参考图」两张一起给才是图生图；单独一张参考图无意义，会被直接拒绝。
   */
  referenceImageUrl?: string
  /**
   * MO云 的目标图：必须是当前账号已有的一张云图 id —— 官网自己从对象存储取字节转发给
   * provider，桌面端不传图，因此不受请求体大小限制（POST /api/ai/image-edits，产物是
   * 新的 CloudImage，计入配额且不改动源图）。不给就是纯文字生图。
   */
  targetCloudImageId?: string
  /** MO云 的参考图：另一张本人已有的云图 id，随目标图一起交给官网（同一个 image-edits）。 */
  referenceCloudImageId?: string
  /**
   * 局部重绘蒙版（PNG 的 data URL），仅 self 通道支持。按 `/images/edits` 的约定，
   * 蒙版里**透明**的像素才是要重绘的区域；它必须与 `targetImageUrl` 解码后的像素尺寸
   * 完全一致，否则 provider 会拒绝。因此这个字段只在正好一张图（目标图）时有意义 ——
   * 局部重绘不接受参考图。
   *
   * MO云 通道暂不支持蒙版（官网 `/api/ai/image-edits` 还没有 mask 契约），传了会直接
   * 报错而不是静默降级成整图重绘。
   */
  maskDataUrl?: string
  /**
   * 生成过程中的进度文案。self 通道来自本地 `/ai/generate` 的 `status` 帧；
   * MO云 通道是一次性请求，没有中间态，只报「已提交」这一个阶段。
   */
  onStatus?: (stage: string) => void
  /** 取消信号：只对 self 通道有效（fetch 可直接中断）；MO云 请求一旦发出就撤不回来。 */
  signal?: AbortSignal
}): Promise<AiImageGenerationResult> {
  // 参考图必须与目标图一起给：单独一张参考图会被下游当成底图（本地）或静默忽略
  // （官网），两种结果都与用户预期相反，宁可在这里直接报错。
  if ((params.referenceImageUrl && !params.targetImageUrl)
    || (params.referenceCloudImageId && !params.targetCloudImageId)) {
    throw new Error('参考图需要与目标图一起提交')
  }
  if (isMo()) {
    // 宁可报错也不要静默降级：官网端点会忽略不认识的字段，蒙版发不出去就变成整图重绘，
    // 用户看到的是「涂抹完全没起作用」却又烧了一次配额。
    if (params.maskDataUrl) {
      throw new OfficialCloudError('MASK_UNSUPPORTED', 'MO云 通道暂不支持局部重绘，请切换到自部署模式后重试', 400)
    }
    try {
      // 有目标图才走官网改图端点（参考图搭车一起发）；没有就是纯文字生图。
      params.onStatus?.('已提交 MO云，等待生成结果…')
      const result = params.targetCloudImageId
        ? await editCloudImage({
          sourceImageId: params.targetCloudImageId,
          referenceImageId: params.referenceCloudImageId,
          prompt: params.prompt,
          size: params.imageSize,
        })
        : await generateCloudImage({ prompt: params.prompt, size: params.imageSize })
      return { url: result.image.url, cloudImage: result.image }
    } catch (error: unknown) {
      if (error instanceof OfficialCloudError && error.status === 404) {
        throw new OfficialCloudError('UPGRADE_REQUIRED', '当前官网版本尚未支持 MO云 AI 生图，请等待官网升级', 404)
      }
      throw error
    }
  }

  const conversation = await CreateEditorAiConversation({
    scopeId: 'ai-image',
    title: params.conversationTitle || 'AI 生图',
  })
  const port = await GetAiHttpPort()
  if (!port) throw new Error('AI 服务未启动')
  // 顺序即语义：目标图必须在第一张（provider 按它当底图，蒙版也按它对齐），参考图在后。
  const images = [params.targetImageUrl, params.referenceImageUrl].filter((url): url is string => !!url)
  const response = await fetch(`http://127.0.0.1:${port}/ai/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: params.signal,
    body: JSON.stringify({
      conversationId: conversation.id,
      generateImage: true,
      prompt: params.prompt,
      userPrompt: params.prompt,
      imageModel: params.imageModel,
      imageSize: params.imageSize,
      images: images.length ? images : undefined,
      mask: params.maskDataUrl,
    }),
  })
  if (!response.ok || !response.body) throw new Error(await response.text().catch(() => '生成失败'))
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let messageId = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const parts = buffer.split('\n\n')
    buffer = parts.pop() || ''
    for (const part of parts) {
      const event = part.match(/^event:\s*(.+)$/m)?.[1]
      const data = part.match(/^data:\s*(.+)$/m)?.[1] || ''
      if (event === 'status') params.onStatus?.(data)
      if (event === 'done') {
        try { messageId = JSON.parse(data).messageId || '' } catch { /* ignore */ }
      }
      if (event === 'error') throw new Error(data)
    }
  }
  if (!messageId) throw new Error('生成结果不可用')
  return { url: await GetAiImageDataURL(messageId) }
}

/**
 * 把一张「只有地址」的 AI 生图产物保存到**当前云服务**的云端资源库。
 *
 * 两条云路径的差别不是偏好，是接口形态决定的：
 * - 自部署：产物是本地 editor-ai 的 data URL，交给 Go 侧（`SaveAiImageURLToAlbum`）取回字节
 *   再走常规上传链路 —— 与「保存到本地资源库」（`SaveMessageImageToLocalLibrary`）完全对称；
 * - MO云：官网只收 multipart 文件，所以这里先把地址读成 Blob 再上传。直连生成的那类产物在
 *   生成时就已经由官网落库了（见上面 `GenerateAiImage` 的 `cloudImage`），调用方应据此标成
 *   「已保存」而不是再存一遍，否则相册里会多出一张一模一样的图并再占一次配额。
 */
export async function SaveAiImageToCloudLibrary(imageUrl: string, title: string): Promise<void> {
  if (isMo()) {
    const response = await fetch(imageUrl)
    if (!response.ok) throw new Error('读取图片失败')
    const blob = await response.blob()
    const type = blob.type.startsWith('image/') ? blob.type : 'image/png'
    await uploadCloudImage(new File([blob], aiImageUploadFileName(title, type), { type }))
    return
  }
  await App.SaveAiImageURLToAlbum(imageUrl, title)
}

/** 上传到官网要带一个文件名：从记录标题里取一段可用的，退化到时间戳。 */
function aiImageUploadFileName(title: string, mimeType: string): string {
  const base = title.replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
  const extension = mimeType === 'image/jpeg' ? 'jpg' : mimeType.split('/')[1] || 'png'
  return `${base || `ai-image-${Date.now()}`}.${extension}`
}
