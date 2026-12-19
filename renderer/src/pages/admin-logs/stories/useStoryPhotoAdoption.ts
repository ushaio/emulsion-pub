/**
 * 正文引用到的图库素材，自动补进当前文章的素材库。
 *
 * 场景是**跨文章复制粘贴**：milkdown 的 media 指令把照片写成了
 * `:::media{photoId="…" src="…"}`，粘到另一篇文章时正文照抄过来了，但那篇文章的
 * `photos`（右侧素材面板的数据源）里没有这些照片，于是：
 *   - 右侧素材库看不到正文里已有的图，面板和正文对不上；
 *   - 保存被「正文中引用了未关联的图库图片」拦下，而内容其实是完全合法的。
 *
 * 正文里的 `photoId` 才是权威引用：缺的从「全局图库 + 其它文章的素材快照」里补回来即可。
 * 两边都没有时（例如只从云端资源库选进正文、或图片已不在当前站点图库里），
 * 再用正文 `::media` 里的地址兜底，保证素材库至少能看见正文用到的每一张图。
 */
'use client'

import { useCallback, useEffect, useRef } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { editorRecordMarkdown } from '@/lib/editor/mo-content'
import { getMilkdownMedia, getMilkdownPhotoIds } from '@mo-gallery/milkdown/media'
import type { PhotoDto, StoryDto } from '@/lib/api'
import { getStoryReferencedPhotoIds } from '@/lib/content/story-rich-content'

/** 输入停稳多久之后入册：正文解析是整篇级的，不能跟着每个按键跑。 */
const ADOPTION_DEBOUNCE_MS = 320

export interface PhotoAdoptionSources {
  /** 全局图库（进入编辑器时加载的那份）。 */
  library: readonly PhotoDto[]
  /** 其它文章的素材快照 —— 也就是源文章的素材库。 */
  stories: readonly Pick<StoryDto, 'photos'>[]
}

/** 正文里所有 photoId 引用：milkdown media 指令（含拼图里的每一格）+ 遗留 HTML 的 data-photo-id。 */
export function collectReferencedPhotoIds(content: string): string[] {
  if (!content) return []
  const ids = getMilkdownPhotoIds(content)
  for (const id of getStoryReferencedPhotoIds(content)) ids.add(id)
  return Array.from(ids)
}

/** 正文引用了、但目标文章素材库里还没有的 photoId（保持正文出现顺序）。 */
export function missingPhotoIds(content: string, knownIds: ReadonlySet<string>): string[] {
  return collectReferencedPhotoIds(content).filter((id) => !knownIds.has(id))
}

/** 按 id 反查照片：先全局图库、后各文章素材快照，同一张照片以先命中者为准。 */
export function indexPhotosById({ library, stories }: PhotoAdoptionSources): Map<string, PhotoDto> {
  const index = new Map<string, PhotoDto>()
  const remember = (photo: PhotoDto | null | undefined) => {
    if (photo?.id && !index.has(photo.id)) index.set(photo.id, photo)
  }
  for (const photo of library) remember(photo)
  for (const story of stories) for (const photo of story.photos ?? []) remember(photo)
  return index
}

/**
 * 图库和文章快照都查不到时，用正文里的引用本身兜底：
 * 从 `::media{photoId src title}` 拼一张只带地址的 PhotoDto，右侧素材库才看得见这张图。
 * 典型场景是图片只存在于云端资源库、或者已经不在当前站点的图库里 —— 正文照样能显示，
 * 素材库却因为拿不到元数据而整片空白。
 */
export function referencedPhotosFromBody(content: string): Map<string, PhotoDto> {
  const index = new Map<string, PhotoDto>()
  const remember = (id: string | undefined, src: string | undefined | null, title?: string | null) => {
    if (!id || !src || index.has(id)) return
    // 只认绝对地址：相对路径离开站点上下文后拼不出可显示的图
    if (!/^https?:\/\//.test(src)) return
    index.set(id, {
      id,
      title: title || '',
      tags: '',
      url: src,
      thumbnailUrl: src,
      width: 0,
      height: 0,
      isFeatured: false,
      createdAt: '',
    })
  }
  for (const media of getMilkdownMedia(content)) {
    remember(media.photoId, media.src, media.title)
    for (const image of media.images ?? []) remember(image.photoId, image.src, image.alt)
  }
  return index
}

export interface AdoptedPhotos {
  /** 正文引用、已从图库/其它文章补进素材库的照片。 */
  adopted: PhotoDto[]
  /** 补齐之后图库里依然找不到的 photoId（照片被删了）。 */
  missing: string[]
}

export interface UseStoryPhotoAdoptionParams {
  currentStory: StoryDto | null
  setCurrentStory: Dispatch<SetStateAction<StoryDto | null>>
  library: readonly PhotoDto[]
  stories: readonly StoryDto[]
  /** 现取一次完整图库：编辑器里的图库可能还没加载完，或照片是别处新加的。 */
  loadLibrary: () => Promise<PhotoDto[]>
  /** 真的补进素材库之后回调一次（给用户一句提示）。 */
  onAdopted?: (photos: PhotoDto[]) => void
  /** 只读预览时不要动素材库。 */
  enabled?: boolean
}

export interface StoryPhotoAdoption {
  adoptReferencedPhotos: (content: string, options?: { fetchLibrary?: boolean }) => Promise<AdoptedPhotos>
}

export function useStoryPhotoAdoption({
  currentStory,
  setCurrentStory,
  library,
  stories,
  loadLibrary,
  onAdopted,
  enabled = true,
}: UseStoryPhotoAdoptionParams): StoryPhotoAdoption {
  // 这些值每 render 都在变，而 adoptReferencedPhotos 的标识必须稳定 —— 它是下面防抖
  // effect 的依赖，引用一变就重置计时器，粘贴完永远等不到入册。
  const latestRef = useRef({ currentStory, library, stories, loadLibrary, onAdopted, enabled })
  latestRef.current = { currentStory, library, stories, loadLibrary, onAdopted, enabled }

  const adoptReferencedPhotos = useCallback(async (
    content: string,
    options?: { fetchLibrary?: boolean },
  ): Promise<AdoptedPhotos> => {
    const latest = latestRef.current
    const story = latest.currentStory
    if (!latest.enabled || !story || !content) return { adopted: [], missing: [] }

    const knownIds = new Set((story.photos ?? []).map((photo) => photo.id))
    const index = indexPhotosById({ library: latest.library, stories: latest.stories })
    let missing = missingPhotoIds(content, knownIds)

    if (missing.length > 0 && options?.fetchLibrary) {
      const fetched = await latest.loadLibrary()
      for (const [id, photo] of indexPhotosById({ library: fetched, stories: [] })) {
        if (!index.has(id)) index.set(id, photo)
      }
      missing = missingPhotoIds(content, knownIds)
    }

    // 图库、其它文章都没有的引用（例如只从云端资源库选进正文的图），用正文自己的地址兜底，
    // 否则素材库整片空白、保存还会被「图库里已不存在」拦下。
    const bodyOnly = new Set<string>()
    if (missing.length > 0) {
      for (const [id, photo] of referencedPhotosFromBody(content)) {
        if (!index.has(id)) {
          index.set(id, photo)
          bodyOnly.add(id)
        }
      }
    }

    const adopted = missing
      .map((id) => index.get(id))
      .filter((photo): photo is PhotoDto => Boolean(photo))
    if (adopted.length === 0) return { adopted: [], missing }

    setCurrentStory((prev) => {
      if (!prev) return prev
      const existing = new Set((prev.photos ?? []).map((photo) => photo.id))
      const additions = adopted.filter((photo) => !existing.has(photo.id))
      // 一张都不缺就原样返回 prev：这里每次返回新对象的话，脏检查与自动保存会跟着空转。
      return additions.length > 0 ? { ...prev, photos: [...(prev.photos ?? []), ...additions] } : prev
    })
    // 只有从图库/其它文章真正补到的才提示；正文兜底的每次打开都会重新入册，静默处理即可。
    const fromLibrary = adopted.filter((photo) => !bodyOnly.has(photo.id))
    if (fromLibrary.length > 0) latest.onAdopted?.(fromLibrary)
    return { adopted, missing: missing.filter((id) => !index.has(id)) }
  }, [setCurrentStory])

  // 正文一变就挂一个计时器：粘贴一落定就把引用的素材补进右侧素材库，不必等保存。
  const content = currentStory ? editorRecordMarkdown(currentStory) : ''
  useEffect(() => {
    // 绝大多数输入过程里正文没有 photoId，连解析都省掉
    if (!enabled || !content.includes('photoId')) return
    const timer = window.setTimeout(() => {
      void adoptReferencedPhotos(content)
    }, ADOPTION_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [adoptReferencedPhotos, content, enabled])

  return { adoptReferencedPhotos }
}
