'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import type { PhotoDto, StoryDto } from '@/lib/api/types'
import { STORY_EDITOR_DRAFT_PREFIX, type StoryEditorDraftData } from '@/lib/db/client-db'
import { getStoryEditorDraftFromDB, markStoryEditorDraftSynced, rekeyStoryEditorDraft, saveStoryEditorDraftToDB } from '@/lib/db/client-db'
import type { PendingImage } from '@/components/admin/StoryPhotoPanel'
import { draftEntriesFromPendingImages, pendingImagesFromDraftEntries, releasePendingPreview } from '@/lib/editor/pending-import'
import { AUTO_SAVE_DELAY } from './constants'
import type { DraftRestoreDialogState, StorySnapshot } from './types'
import { createEmptyStory } from './utils'

interface UseStoryDraftStateParams {
  allPhotos: PhotoDto[]
  currentStory: StoryDto | null
  pendingImages: PendingImage[]
  pendingCoverId: string | null
  stories: StoryDto[]
  storyEditMode: 'list' | 'editor'
  editFromDraft?: StoryEditorDraftData | null
  onDraftConsumed?: () => void
  /** 返回拉到的照片列表：调用方要拿它当场反查（见 useStoryPhotoAdoption）。 */
  loadAllPhotos: () => Promise<PhotoDto[]>
  setCurrentStory: Dispatch<SetStateAction<StoryDto | null>>
  setPendingImages: Dispatch<SetStateAction<PendingImage[]>>
  setPendingCoverId: Dispatch<SetStateAction<string | null>>
  setStoryEditMode: Dispatch<SetStateAction<'list' | 'editor'>>
}

interface UseStoryDraftStateResult {
  editorSessionId: string
  draftSaved: boolean
  lastSavedAt: number | null
  initialStory: StorySnapshot | null
  isDirty: boolean
  draftRestoreDialog: DraftRestoreDialogState
  createStoryWithDraftCheck: () => Promise<void>
  editStoryWithDraftCheck: (story: StoryDto, source?: 'prompt' | 'draft' | 'database') => Promise<void>
  handleDraftRestore: () => void
  handleDraftDiscard: () => void
  handleDraftCancel: () => void
  markDraftSynced: (snapshot: StoryDto, storyId: string) => Promise<void>
  rekeySavedDraft: (oldDraftId: string, storyId: string) => Promise<void>
  /**
   * 返回是否真的落盘成功：退出编辑器前的确认、关闭应用前的兜底都要据此决定放不放行。
   *
   * 可选传入一份「比 currentStory 更新」的快照：调用方刚把正文引用的图库素材补进
   * 素材库时，setState 还没回流，读闭包里的 currentStory 会把那几个 photoId 存丢。
   */
  /** 切换编辑器已完成格式转换、但尚未手动保存：为 true 时禁止一切自动保存。 */
  conversionPendingSave: boolean
  markConversionPendingSave: () => void
  saveDraft: (storyOverride?: StoryDto, manual?: boolean) => Promise<boolean>
  resetDraftState: () => void
  acceptSavedStory: (story: StoryDto, sessionId: string) => boolean
}

function createSnapshot(story: StoryDto): StorySnapshot {
  return {
    title: story.title,
    editorType: story.editorType,
    contentEditorTypes: [...story.contentEditorTypes],
    tiptapContent: story.tiptapContent,
    tiptapContentJson: story.tiptapContentJson ?? null,
    milkContent: story.milkContent ?? null,
    moContent: story.moContent ?? null,
    contentUpdatedAt: story.contentUpdatedAt ?? null,
    isPublished: story.isPublished,
    createdAt: story.createdAt,
    storyDate: story.storyDate,
    photoIds: story.photos?.map((photo) => photo.id) || [],
    coverPhotoId: story.coverPhotoId,
    coverCrop: story.coverCrop ?? null,
  }
}

function getNewStoryIdFromDraft(draft: StoryEditorDraftData): string {
  if (draft.storyId) return draft.storyId
  if (draft.id.startsWith(STORY_EDITOR_DRAFT_PREFIX)) {
    const draftId = draft.id.slice(STORY_EDITOR_DRAFT_PREFIX.length)
    if (draftId && draftId !== 'new') return draftId
  }
  return crypto.randomUUID()
}

/**
 * 最后一次落盘时的内容基线：正文/元数据快照 + 那一刻的待传项。
 *
 * 待传项按**集合**记，而且只在「有新项」或「待传封面换成了另一个非空值」时算改动：
 * 上传成功后待传项会被移出列表、待传封面会被清空，那是「已经存好了」而不是「又有改动」，
 * 用严格相等判断会让用户刚保存完就被问一次要不要保存。
 */
interface SavedBaseline {
  story: StorySnapshot
  pendingIds: Set<string>
  pendingCoverId: string | null
}

export function useStoryDraftState({
  allPhotos,
  currentStory,
  pendingImages,
  pendingCoverId,
  stories,
  storyEditMode,
  editFromDraft,
  onDraftConsumed,
  loadAllPhotos,
  setCurrentStory,
  setPendingImages,
  setPendingCoverId,
  setStoryEditMode,
}: UseStoryDraftStateParams): UseStoryDraftStateResult {
  const [editorSessionId, setEditorSessionId] = useState(() => crypto.randomUUID())
  const editorSessionRef = useRef(editorSessionId)
  const draftWritesRef = useRef<Promise<void>>(Promise.resolve())
  const draftCloudIdsRef = useRef(new Map<string, string>())
  // 离线续写时图库（allPhotos）为空，无法解析的 photoId 记录在此，
  // 自动保存时合并回草稿，避免本地编辑把已关联照片冲掉
  const preservedPhotoIdsRef = useRef<Set<string>>(new Set())
  const [draftSaved, setDraftSaved] = useState(false)
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null)
  const [initialStory, setInitialStory] = useState<StorySnapshot | null>(null)
  /**
   * 最后一次**落盘**时的内容基线，只服务于脏检查。
   *
   * 刻意不复用 initialStory：那个是「云端已有的样子」，云端保存要靠它判断
   * storyDate / 照片有没有变化；拿它当脏检查基线，中途的自动保存会让这两项算成
   * 「没变」从而漏发。脏检查要问的是「磁盘上已经是什么」，所以单独记一份。
   */
  const [savedBaseline, setSavedBaseline] = useState<SavedBaseline | null>(null)
  const [draftRestoreDialog, setDraftRestoreDialog] = useState<DraftRestoreDialogState>({ isOpen: false, draft: null, story: null })
  /**
   * 切换编辑器完成了格式转换、但还没被用户手动保存。
   * 转换结果可能因格式差异出错，必须经用户确认（手动保存）才能落盘；
   * 这期间任何自动保存（防抖自动存、切文章补存、关窗兜底落盘）都被拦下。
   */
  const [conversionPendingSave, setConversionPendingSave] = useState(false)
  const conversionPendingSaveRef = useRef(false)
  const clearConversionPendingSave = useCallback(() => {
    conversionPendingSaveRef.current = false
    setConversionPendingSave(false)
  }, [])
  const markConversionPendingSave = useCallback(() => {
    conversionPendingSaveRef.current = true
    setConversionPendingSave(true)
  }, [])
  // 图库是否已尝试加载（离线/空库时 allPhotos 恒为空，不能无限等待，否则编辑器打不开）
  const [photosHydrated, setPhotosHydrated] = useState(false)
  /**
   * 已提交的待传项快照。
   * 用途只有一个：整批替换（切草稿/恢复）前释放上一批的预览 blob。
   * **刻意不在 setState 的 updater 里做释放** —— updater 会被 StrictMode 重复调用、
   * 也可能在并发渲染中被丢弃，副作用放在那里会误释放仍被引用的 URL。
   */
  const pendingImagesRef = useRef<PendingImage[]>([])
  pendingImagesRef.current = pendingImages

  const enqueueDraftWrite = useCallback((operation: () => Promise<void>) => {
    const write = draftWritesRef.current.then(operation)
    draftWritesRef.current = write.catch(() => undefined)
    return write
  }, [])

  /**
   * 草稿 → 待传项。
   *
   * 本地资源库项的元数据与预览 URL 都随草稿落盘 ⇒ 同步即可还原，恢复时不看资源库是否打开。
   * 迁移前的老草稿缺 URL 就是没有缩略图，不回填、也不请求资源库。
   */
  const restorePendingImages = useCallback((files: StoryEditorDraftData['files'] | undefined): PendingImage[] => {
    const pending = pendingImagesFromDraftEntries(files ?? [])
    // 整批替换前释放上一批：本地文件来源的预览是 blob，不释放会留下一批无人引用的 URL
    pendingImagesRef.current.forEach((image) => releasePendingPreview(image.previewUrl))
    return pending
  }, [])

  const rekeySavedDraft = useCallback((oldDraftId: string, storyId: string) => {
    // Resolve queued autosaves to the cloud ID before moving the latest old row.
    draftCloudIdsRef.current.set(oldDraftId, storyId)
    draftCloudIdsRef.current.set(storyId, storyId)
    return enqueueDraftWrite(() => rekeyStoryEditorDraft(oldDraftId, storyId))
  }, [enqueueDraftWrite])

  const beginEditorSession = useCallback(() => {
    const sessionId = crypto.randomUUID()
    editorSessionRef.current = sessionId
    setEditorSessionId(sessionId)
    clearConversionPendingSave()
  }, [clearConversionPendingSave])

  /**
   * 记录「磁盘上已经是什么」。
   *
   * 载入草稿、新建、切换文章，以及每次保存成功之后都要调它 —— 否则「有没有未落盘的
   * 改动」失去参照，自动保存完退出时还会再问一次要不要保存。
   *
   * photoIds 取 story.photos 的 id（与下面的比较口径一致），而不是草稿里记录的
   * 全部 id：图库未加载时解析不到的那些照片不在 currentStory 里，拿它们当基线会让
   * 刚刚载入、一个字都没改的文章直接判成脏。
   */
  const takeSavedBaseline = useCallback((
    story: StoryDto,
    pending: { images?: PendingImage[]; coverId?: string | null } = {},
  ) => {
    setSavedBaseline({
      story: createSnapshot(story),
      pendingIds: new Set((pending.images ?? []).map((image) => image.id)),
      pendingCoverId: pending.coverId ?? null,
    })
  }, [])

  const acceptSavedStory = useCallback((story: StoryDto, sessionId: string) => {
    if (editorSessionRef.current !== sessionId) return false
    clearConversionPendingSave()
    setInitialStory(createSnapshot(story))
    // 这次云端保存写下去的正是 story 这份内容 ⇒ 落盘基线一并跟上，
    // 否则「刚保存完就退出」还会被判成有未保存改动
    takeSavedBaseline(story, { images: pendingImages, coverId: pendingCoverId })
    return true
  }, [clearConversionPendingSave, pendingCoverId, pendingImages, takeSavedBaseline])

  const isDirty = !!(
    storyEditMode === 'editor' &&
    currentStory &&
    savedBaseline &&
    (
      currentStory.title !== savedBaseline.story.title ||
      currentStory.editorType !== savedBaseline.story.editorType ||
      JSON.stringify([...currentStory.contentEditorTypes].sort()) !== JSON.stringify([...savedBaseline.story.contentEditorTypes].sort()) ||
      (currentStory.milkContent ?? null) !== savedBaseline.story.milkContent ||
      (currentStory.moContent ?? null) !== savedBaseline.story.moContent ||
      JSON.stringify(currentStory.contentUpdatedAt ?? null) !== JSON.stringify(savedBaseline.story.contentUpdatedAt ?? null) ||
      currentStory.tiptapContent !== savedBaseline.story.tiptapContent ||
      JSON.stringify(currentStory.tiptapContentJson ?? null) !== JSON.stringify(savedBaseline.story.tiptapContentJson ?? null) ||
      currentStory.isPublished !== savedBaseline.story.isPublished ||
      currentStory.storyDate !== savedBaseline.story.storyDate ||
      currentStory.coverPhotoId !== savedBaseline.story.coverPhotoId ||
      JSON.stringify(currentStory.coverCrop ?? null) !== JSON.stringify(savedBaseline.story.coverCrop ?? null) ||
      JSON.stringify(currentStory.photos?.map((photo) => photo.id) || []) !== JSON.stringify(savedBaseline.story.photoIds) ||
      // 待传项：只有「新加进来的项」和「换成的另一个待传封面」才需要再存一次
      pendingImages.some((image) => !savedBaseline.pendingIds.has(image.id)) ||
      (pendingCoverId !== null && pendingCoverId !== savedBaseline.pendingCoverId)
    )
  )

  const resetDraftState = useCallback(() => {
    beginEditorSession()
    preservedPhotoIdsRef.current.clear()
    setInitialStory(null)
    setSavedBaseline(null)
    setLastSavedAt(null)
    setDraftRestoreDialog({ isOpen: false, draft: null, story: null })
  }, [beginEditorSession])

  /**
   * 把当前故事写成本地草稿。返回值表示是否真的落盘成功 —— 关窗守卫要在退出前
   * 确认这一点（保存失败还照旧退出就是丢内容）。
   */
  const saveDraft = useCallback(async (storyOverride?: StoryDto, manual = false): Promise<boolean> => {
    // 切换编辑器后的转换结果必须由用户手动保存：自动保存一律拦下，避免错误转换被静默落盘
    if (!manual && conversionPendingSaveRef.current) return false
    // storyOverride 优先：它带着调用方刚补齐的素材（正文引用的图库图片），比 state 新。
    const story = storyOverride ?? currentStory
    if (!story) return false

    const existingStory = stories.find((entry) => entry.id === story.id)

    try {
      await enqueueDraftWrite(async () => {
        const cloudId = draftCloudIdsRef.current.get(story.id)
        const photoIds = Array.from(new Set([
          ...story.photos?.map((photo) => photo.id) || [],
          ...preservedPhotoIdsRef.current,
        ]))
        await saveStoryEditorDraftToDB({
          storyId: cloudId ?? (existingStory ? story.id : undefined),
          draftId: cloudId || existingStory ? undefined : story.id,
          title: story.title,
          editorType: story.editorType,
          contentEditorTypes: story.contentEditorTypes,
          tiptapContent: story.tiptapContent,
          tiptapContentJson: story.tiptapContentJson ?? null,
          milkContent: story.milkContent ?? null,
          moContent: story.moContent ?? null,
          contentUpdatedAt: story.contentUpdatedAt ?? null,
          isPublished: story.isPublished,
          createdAt: story.createdAt,
          storyDate: story.storyDate,
          coverPhotoId: story.coverPhotoId,
          coverCrop: story.coverCrop ?? null,
          pendingCoverId,
          photoIds,
          // 本地资源库项只落元数据（assetId/filePath/hash/exif），字节仍留在磁盘
          files: draftEntriesFromPendingImages(pendingImages),
        }, { kind: manual ? 'save' : 'auto', sessionId: editorSessionId })
      })
      setLastSavedAt(Date.now())
      setDraftSaved(true)
      window.setTimeout(() => setDraftSaved(false), 2000)
      // 用户手动保存成功 ⇒ 转换结果已被确认，解除自动保存门禁
      if (manual) clearConversionPendingSave()
      // 落盘成功 ⇒ 基线跟到这次写下去的内容：从现在起 isDirty 只表示「又有改动还没写进文件」
      takeSavedBaseline(story, { images: pendingImages, coverId: pendingCoverId })
      return true
    } catch (error) {
      console.error('Failed to save draft:', error)
      return false
    }
  }, [clearConversionPendingSave, currentStory, editorSessionId, enqueueDraftWrite, pendingCoverId, pendingImages, stories, takeSavedBaseline])

  const markDraftSynced = useCallback(async (snapshot: StoryDto, storyId: string) => {
    await enqueueDraftWrite(async () => {
      const draft = await getStoryEditorDraftFromDB(storyId)
      if (!draft) {
        // 本地记录缺失（例如新建后 2 秒内直接保存，防抖自动保存还没落盘）：
        // 用已保存的快照补齐本地记录并直接标记已同步，保持本地与云端 1:1 对应
        await saveStoryEditorDraftToDB({
          storyId,
          title: snapshot.title,
          editorType: snapshot.editorType,
          contentEditorTypes: snapshot.contentEditorTypes,
          tiptapContent: snapshot.tiptapContent,
          tiptapContentJson: snapshot.tiptapContentJson ?? null,
          milkContent: snapshot.milkContent ?? null,
          moContent: snapshot.moContent ?? null,
          contentUpdatedAt: snapshot.contentUpdatedAt ?? null,
          isPublished: snapshot.isPublished,
          createdAt: snapshot.createdAt,
          storyDate: snapshot.storyDate,
          coverPhotoId: snapshot.coverPhotoId,
          coverCrop: snapshot.coverCrop ?? null,
          pendingCoverId: null,
          photoIds: snapshot.photos?.map((photo) => photo.id) || [],
          files: [],
          cloudSynced: true,
        })
        return
      }
      if (draft.title !== snapshot.title || draft.editorType !== snapshot.editorType
        || (draft.milkContent ?? null) !== (snapshot.milkContent ?? null)
        || (draft.moContent ?? null) !== (snapshot.moContent ?? null)
        || JSON.stringify(draft.contentUpdatedAt ?? null) !== JSON.stringify(snapshot.contentUpdatedAt ?? null)
        || draft.tiptapContent !== snapshot.tiptapContent
        || JSON.stringify(draft.tiptapContentJson ?? null) !== JSON.stringify(snapshot.tiptapContentJson ?? null)
        || draft.isPublished !== snapshot.isPublished
        // 老草稿没有 storyDate，按 createdAt 折算后再比，别把它误判成「有改动」而漏掉已同步标记
        || (draft.storyDate ?? draft.createdAt) !== snapshot.storyDate
        || (draft.coverPhotoId ?? null) !== (snapshot.coverPhotoId ?? null)
        || JSON.stringify(draft.coverCrop ?? null) !== JSON.stringify(snapshot.coverCrop ?? null)
        || JSON.stringify(draft.photoIds) !== JSON.stringify(snapshot.photos.map((photo) => photo.id))
        || (draft.files?.length ?? 0) > 0 || draft.pendingCoverId) return
      await markStoryEditorDraftSynced(storyId, draft.savedAt)
    })
  }, [enqueueDraftWrite])

  const applyDraft = useCallback((draft: StoryEditorDraftData, baseStory: StoryDto) => {
    beginEditorSession()
    const restoredPhotos = draft.photoIds
      .map((id) => allPhotos.find((photo) => photo.id === id) || baseStory.photos?.find((photo) => photo.id === id))
      .filter((photo): photo is PhotoDto => Boolean(photo))
    // 图库未加载（离线）时记录未解析的 photoId，防止自动保存把它们从草稿里冲掉
    const restoredIds = new Set(restoredPhotos.map((photo) => photo.id))
    preservedPhotoIdsRef.current = new Set(draft.photoIds.filter((id) => !restoredIds.has(id)))

    const restoredStory: StoryDto = {
      ...baseStory,
      title: draft.title,
      editorType: draft.editorType,
      contentEditorTypes: [...draft.contentEditorTypes],
      tiptapContent: draft.tiptapContent,
      tiptapContentJson: draft.tiptapContentJson ?? null,
      milkContent: draft.milkContent ?? null,
      moContent: draft.moContent ?? null,
      contentUpdatedAt: draft.contentUpdatedAt ?? null,
      isPublished: draft.isPublished,
      createdAt: draft.createdAt || baseStory.createdAt,
      storyDate: draft.storyDate || draft.createdAt || baseStory.storyDate,
      coverPhotoId: draft.coverPhotoId ?? baseStory.coverPhotoId,
      coverCrop: draft.coverCrop ?? baseStory.coverCrop ?? null,
      photos: restoredPhotos,
    }
    const restoredPending = restorePendingImages(draft.files)
    const restoredCoverId = draft.pendingCoverId || null
    setCurrentStory(restoredStory)
    setPendingImages(restoredPending)
    setPendingCoverId(restoredCoverId)
    setLastSavedAt(draft.savedAt)
    setInitialStory({ ...createSnapshot(restoredStory), photoIds: draft.photoIds })
    // 草稿刚载入 ⇒ 磁盘上就是这份内容，基线按 currentStory 的口径取，别把解析不到的 id 算成改动
    takeSavedBaseline(restoredStory, { images: restoredPending, coverId: restoredCoverId })
  }, [allPhotos, beginEditorSession, restorePendingImages, setCurrentStory, setPendingCoverId, setPendingImages, takeSavedBaseline])

  const createStoryWithDraftCheck = useCallback(async () => {
    beginEditorSession()
    preservedPhotoIdsRef.current.clear()
    const newStory = createEmptyStory()
    setInitialStory(createSnapshot(newStory))
    takeSavedBaseline(newStory)
    setPendingImages([])
    setPendingCoverId(null)
    setCurrentStory(newStory)
    setStoryEditMode('editor')
  }, [beginEditorSession, setCurrentStory, setPendingCoverId, setPendingImages, setStoryEditMode, takeSavedBaseline])

  const editStoryWithDraftCheck = useCallback(async (
    story: StoryDto,
    source: 'prompt' | 'draft' | 'database' = 'prompt',
  ) => {
    beginEditorSession()
    preservedPhotoIdsRef.current.clear()
    const editableStory = { ...story }
    setInitialStory(createSnapshot(editableStory))

    if (source === 'database') {
      setPendingImages([])
      setPendingCoverId(null)
      setCurrentStory(editableStory)
      takeSavedBaseline(editableStory)
      setStoryEditMode('editor')
      return
    }

    try {
      const draft = await getStoryEditorDraftFromDB(story.id)
      if (source === 'draft' && draft) {
        applyDraft(draft, story)
        setStoryEditMode('editor')
        return
      }
      if (source === 'prompt' && draft && !draft.cloudSynced && draft.savedAt && draft.savedAt > new Date(story.updatedAt).getTime()) {
        setCurrentStory(editableStory)
        setDraftRestoreDialog({ isOpen: true, draft, story: editableStory })
        return
      }
    } catch (error) {
      console.error('Failed to check draft:', error)
    }

    setPendingImages([])
    setPendingCoverId(null)
    setCurrentStory(editableStory)
    takeSavedBaseline(editableStory)
    setStoryEditMode('editor')
  }, [applyDraft, beginEditorSession, setCurrentStory, setPendingCoverId, setPendingImages, setStoryEditMode, takeSavedBaseline])

  const handleDraftRestore = useCallback(() => {
    if (draftRestoreDialog.draft && draftRestoreDialog.story) {
      applyDraft(draftRestoreDialog.draft, draftRestoreDialog.story)
    }
    setDraftRestoreDialog({ isOpen: false, draft: null, story: null })
    setStoryEditMode('editor')
  }, [applyDraft, draftRestoreDialog, setStoryEditMode])

  const handleDraftDiscard = useCallback(() => {
    if (draftRestoreDialog.story) {
      setCurrentStory(draftRestoreDialog.story)
      setPendingImages([])
      setPendingCoverId(null)
      // 放弃草稿 = 当前内容就是云端那一份，没什么等着落盘
      takeSavedBaseline(draftRestoreDialog.story)
    }
    setDraftRestoreDialog({ isOpen: false, draft: null, story: null })
    setStoryEditMode('editor')
  }, [draftRestoreDialog.story, setCurrentStory, setPendingCoverId, setPendingImages, setStoryEditMode, takeSavedBaseline])

  const handleDraftCancel = useCallback(() => {
    beginEditorSession()
    setDraftRestoreDialog({ isOpen: false, draft: null, story: null })
    setCurrentStory(null)
    setStoryEditMode('list')
  }, [beginEditorSession, setCurrentStory, setStoryEditMode])

  useEffect(() => {
    if (!editFromDraft) {
      // 草稿消费后重置，下一份草稿重新尝试加载图库（期间可能已连接站点）
      if (photosHydrated) setPhotosHydrated(false)
      return
    }
    if (allPhotos.length === 0 && !photosHydrated) {
      void loadAllPhotos().finally(() => setPhotosHydrated(true))
    }
  }, [allPhotos.length, editFromDraft, loadAllPhotos, photosHydrated])

  useEffect(() => {
    if (storyEditMode === 'editor' && allPhotos.length === 0) {
      void loadAllPhotos()
    }
  }, [allPhotos.length, loadAllPhotos, storyEditMode])

  useEffect(() => {
    if (storyEditMode !== 'editor' || !currentStory || !isDirty) return
    // 切换编辑器后的转换结果必须由用户手动保存：这里不做防抖自动保存
    if (conversionPendingSave) return

    const timer = window.setTimeout(() => {
      void saveDraft()
    }, AUTO_SAVE_DELAY)

    return () => window.clearTimeout(timer)
  }, [conversionPendingSave, currentStory, isDirty, pendingImages.length, saveDraft, storyEditMode])

  useEffect(() => {
    if (!editFromDraft || (editFromDraft.photoIds.length > 0 && allPhotos.length === 0 && !photosHydrated)) return

    let cancelled = false
    queueMicrotask(() => {
      if (cancelled) return
      beginEditorSession()
      const milkContent = editFromDraft.milkContent ?? null
      const moContent = editFromDraft.moContent ?? null
      const contentUpdatedAt = editFromDraft.contentUpdatedAt ?? null
      const restoredPhotos = editFromDraft.photoIds
        .map((id) => allPhotos.find((photo) => photo.id === id))
        .filter((photo): photo is PhotoDto => Boolean(photo))
      // 图库未加载（离线）时记录未解析的 photoId，防止自动保存把它们从草稿里冲掉
      const restoredIds = new Set(restoredPhotos.map((photo) => photo.id))
      preservedPhotoIdsRef.current = new Set(editFromDraft.photoIds.filter((id) => !restoredIds.has(id)))

      const restoredStory: StoryDto = {
        id: getNewStoryIdFromDraft(editFromDraft),
        title: editFromDraft.title,
        editorType: editFromDraft.editorType,
        contentEditorTypes: [...editFromDraft.contentEditorTypes],
        tiptapContent: editFromDraft.tiptapContent,
        tiptapContentJson: editFromDraft.tiptapContentJson ?? null,
        milkContent,
        moContent,
        contentUpdatedAt,
        isPublished: editFromDraft.isPublished,
        storyDate: editFromDraft.storyDate || editFromDraft.createdAt,
        createdAt: editFromDraft.createdAt,
        updatedAt: new Date().toISOString(),
        coverPhotoId: editFromDraft.coverPhotoId ?? undefined,
        coverCrop: editFromDraft.coverCrop ?? null,
        photos: restoredPhotos,
      }
      const restoredPending = restorePendingImages(editFromDraft.files)
      const restoredCoverId = editFromDraft.pendingCoverId || null
      setCurrentStory(restoredStory)
      setPendingImages(restoredPending)
      setPendingCoverId(restoredCoverId)
      setLastSavedAt(editFromDraft.savedAt)
      // 刚打开的草稿没有任何未落盘的改动：基线按 currentStory 的口径取
      takeSavedBaseline(restoredStory, { images: restoredPending, coverId: restoredCoverId })
      setInitialStory({
        title: editFromDraft.title,
        editorType: editFromDraft.editorType,
        contentEditorTypes: [...editFromDraft.contentEditorTypes],
        tiptapContent: editFromDraft.tiptapContent,
        tiptapContentJson: editFromDraft.tiptapContentJson ?? null,
        milkContent,
        moContent,
        contentUpdatedAt,
        isPublished: editFromDraft.isPublished,
        createdAt: editFromDraft.createdAt,
        storyDate: editFromDraft.storyDate || editFromDraft.createdAt,
        photoIds: editFromDraft.photoIds,
        coverPhotoId: editFromDraft.coverPhotoId ?? undefined,
        coverCrop: editFromDraft.coverCrop ?? null,
      })
      setStoryEditMode('editor')
      onDraftConsumed?.()
    })
    return () => { cancelled = true }
  }, [allPhotos, beginEditorSession, editFromDraft, onDraftConsumed, photosHydrated, restorePendingImages, setCurrentStory, setPendingCoverId, setPendingImages, setStoryEditMode, takeSavedBaseline])

  return {
    editorSessionId,
    draftSaved,
    lastSavedAt,
    initialStory,
    isDirty,
    conversionPendingSave,
    markConversionPendingSave,
    draftRestoreDialog,
    createStoryWithDraftCheck,
    editStoryWithDraftCheck,
    handleDraftRestore,
    handleDraftDiscard,
    handleDraftCancel,
    markDraftSynced,
    rekeySavedDraft,
    saveDraft,
    resetDraftState,
    acceptSavedStory,
  }
}
