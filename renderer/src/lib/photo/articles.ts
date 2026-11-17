/**
 * 云端照片 → 关联文章 的反查（「云端资源库」照片右键菜单「信息」用）。
 *
 * 一张照片被两处的文章用到，二者互不知情，所以这里合并两路：
 *
 *  - **本机文章**：文章工作区（/photo-journal）里的本地草稿。关联记录就在这台机器上
 *    （Go 侧 DraftLink 的 cloudPhotoId，落盘后在草稿里表现为 `files[].cloudPhotoId`、
 *    `photoIds`、`coverPhotoId`，以及跨目标发布时写入的 `remotePhotoIds`），无需联网。
 *  - **站点叙事**：个人站点（或 MO 云）上的叙事。`GetStories()` 按当前云服务分派：
 *    自部署走 Go 的 /admin/stories（已带 photos），MO 云那支在 desktop-library 的
 *    moStoryPhotos() 里用 article.photoIds 反查照片补齐同一形状。博客没有这层关联
 *    （BlogDTO 不带 photos），因此站点侧只认叙事。
 *
 * 两路互不牵连：本机读取失败退化成空列表，站点读取失败把原因带回去（未连接站点 /
 * MO 云未登录 / 断网），由弹窗单独提示，本机那组照常显示。
 *
 * 只列**可打开**的草稿：首页照片流留下的临时快速稿（`quick_story_draft`）也可能引用
 * 这张照片，但它在本地草稿列表里本身就是只读、点不开的（DraftListView 给
 * `openable: false` + 「只读」标记），列出来却没有去处，故不收录。
 */
import { getAllDraftsFromDB, type BlogDraftData, type StoryEditorDraftData } from '@/lib/db/client-db'
import { getRemotePhotoIds, type RemoteTarget } from '@/lib/article-sync/types'
import { GetStories } from '@/lib/api/desktop-library'
import type { StoryDTO } from '@/types/service-models'

/** 本机文章的来源：叙事草稿（story_editor_*）或博客草稿（blog_draft_*）。 */
export type LocalArticleKind = 'story' | 'blog'

export interface LocalArticleRef {
  kind: LocalArticleKind
  /** 草稿键：`story_editor_<storyId|draftId>` / `blog_draft_<blogId|new>`，打开编辑器时用它定位。 */
  draftKey: string
  title: string
  isPublished: boolean
  savedAt: number
}

export interface SiteArticleRef {
  id: string
  title: string
  isPublished: boolean
  updatedAt: string
}

export interface PhotoArticles {
  local: LocalArticleRef[]
  site: SiteArticleRef[]
  /** 站点叙事那一路失败的原因；本机那组不受影响。 */
  siteError?: string
}

const REMOTE_TARGETS: RemoteTarget[] = ['site', 'mo']

/**
 * 一份草稿是否用到这张照片。
 *
 * 四种记录都代表真实关联，缺一不可：
 *  - `files[].cloudPhotoId`：文章里的素材条目已上传，拿到过这张照片的 id（最可靠的一条）；
 *  - `photoIds`：正文里插入了这张照片；
 *  - `coverPhotoId`：拿它当封面；
 *  - `remotePhotoIds`：发布到某个远端（站点 / MO 云）时上传过 —— Link.CloudPhotoID 是单值
 *    字段，跨目标的两朵云各自记在这张映射表里，不查就会漏掉「只在 MO 云发过」的文章。
 */
function draftUsesPhoto(draft: unknown, photoId: string): boolean {
  const files = (draft as { files?: Array<{ cloudPhotoId?: string }> }).files ?? []
  if (files.some((file) => file.cloudPhotoId === photoId)) return true
  const photoIds = (draft as { photoIds?: string[] }).photoIds ?? []
  if (photoIds.includes(photoId)) return true
  if ((draft as { coverPhotoId?: string | null }).coverPhotoId === photoId) return true
  return REMOTE_TARGETS.some((target) => Object.values(getRemotePhotoIds(draft, target)).includes(photoId))
}

/** 弹窗里要显示的原因：错误消息优先，其次字符串本身，都没有就留空由调用方兜底。 */
function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string') return error
  return ''
}

/**
 * 反查一张云端照片被哪些文章用到（本机 + 站点并行，互不阻塞）。
 */
export async function findPhotoArticles(photoId: string): Promise<PhotoArticles> {
  const [drafts, site] = await Promise.all([
    getAllDraftsFromDB().catch(() => ({
      storyDraft: null,
      blogDrafts: [] as BlogDraftData[],
      storyEditorDrafts: [] as StoryEditorDraftData[],
    })),
    GetStories().then(
      (list) => ({ ok: true as const, list }),
      (error: unknown) => ({ ok: false as const, error }),
    ),
  ])

  const local: LocalArticleRef[] = []
  for (const draft of drafts.storyEditorDrafts) {
    if (!draftUsesPhoto(draft, photoId)) continue
    local.push({
      kind: 'story',
      draftKey: draft.id,
      title: draft.title,
      isPublished: draft.isPublished,
      savedAt: draft.savedAt,
    })
  }
  for (const draft of drafts.blogDrafts) {
    if (!draftUsesPhoto(draft, photoId)) continue
    local.push({
      kind: 'blog',
      draftKey: draft.id,
      title: draft.title,
      isPublished: draft.isPublished,
      savedAt: draft.savedAt,
    })
  }
  // 最近动过的排前面：同一张照片被多篇用到时，用户多半想找刚编辑过的那篇。
  local.sort((a, b) => b.savedAt - a.savedAt)

  const siteArticles: SiteArticleRef[] = site.ok
    ? site.list
        .filter((story: StoryDTO) => (story.photos ?? []).some((photo) => photo.id === photoId))
        .map((story: StoryDTO) => ({
          id: story.id,
          title: story.title,
          isPublished: story.isPublished,
          updatedAt: story.updatedAt,
        }))
    : []

  return {
    local,
    site: siteArticles,
    siteError: site.ok ? undefined : errorMessage(site.error) || undefined,
  }
}
