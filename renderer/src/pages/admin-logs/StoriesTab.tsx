import { useSetImmersive } from './shared/immersive-context'
/**
 * 故事管理标签页 - 图文故事的创建、编辑、照片关联及发布管理
 */
'use client'

import { hasEditorContent } from '@mo-gallery/api-client'
import { convertToMilkdown } from '@mo-gallery/milkdown/migration'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  type PhotoDto,
  type StoryDto,
} from '@/lib/api'
import { ImageUploadSettingsModal, type UploadSettings } from '@/components/admin/ImageUploadSettingsModal'
import { SimpleDeleteDialog } from '@/components/admin/SimpleDeleteDialog'
import { UnsavedChangesDialog } from '@/components/admin/UnsavedChangesDialog'
import { DraftRestoreDialog } from '@/components/admin/DraftRestoreDialog'
import { StoryPreviewContent } from '@/components/admin/StoryPreviewContent'
import { ArticlePreviewFloat } from '@/pages/admin-logs/shared/ArticlePreviewFloat'
import { WechatPreviewBody } from '@/components/wechat-preview/WechatPreviewBody'
import { StoryCoverCropModal } from '@/components/admin/StoryCoverCropModal'
import { PhotoLibraryDialog, type LibrarySource } from '@/components/zine/PhotoLibraryDialog'
import { StoryPhotoPanel, type PendingImage } from '@/components/admin/StoryPhotoPanel'
import type { NarrativeMilkdownEditorHandle } from '@/components/NarrativeMilkdownEditor'
import { pendingDisplayName, releasePendingPreview, resolveLocalAssetsForUpload, toPendingImages } from '@/lib/editor/pending-import'
import { getMilkdownPhotoIds, hasPendingMilkdownUploads } from '@mo-gallery/milkdown/media'
import { getStoryCoverCrop, getStoryCoverPhoto, normalizeStoryCoverCrop, toStoryCoverCropValue } from '@/lib/content/story-cover'
import { normalizeCompressionFormat, normalizeCompressionMode } from '@/lib/upload/compress'
import { cn } from '@/lib/utils'
import { useDataRevision } from '@/hooks/useDataRevision'
import { useAdmin } from './layout'
import {
  STORY_PHOTO_PANEL_COLLAPSED_KEY,
  STORY_UPLOAD_SETTINGS_KEY,
  STORY_PASTE_UPLOAD_SETTINGS_KEY,
} from '@/pages/admin-logs/stories/constants'
import { StoryEditorView } from '@/pages/admin-logs/stories/StoryEditorView'
import { StoryListView } from '@/pages/admin-logs/stories/StoryListView'
import type { StoriesTabProps } from '@/pages/admin-logs/stories/types'
import { useStoryDraftState } from '@/pages/admin-logs/stories/useStoryDraftState'
import { collectReferencedPhotoIds, useStoryPhotoAdoption } from '@/pages/admin-logs/stories/useStoryPhotoAdoption'
import { useStoryEditorActions } from '@/pages/admin-logs/stories/useStoryEditorActions'
import { useStoryPhotoDnD } from '@/pages/admin-logs/stories/useStoryPhotoDnD'
import { applySavedOrder, isStoryEditorReady } from '@/pages/admin-logs/stories/utils'
import { editorRecordMarkdown, liveContentToMarkdown, withEditorMarkdown } from '@/lib/editor/mo-content'
import { ArticleOpeningState } from '@/pages/admin-logs/shared/ArticleOpeningState'
import { CollapsibleListPane } from '@/pages/admin-logs/shared/CollapsibleListPane'
import { CollapsibleSidePane } from '@/pages/admin-logs/shared/CollapsibleSidePane'
import { useDirtyLeaveGuard, useSaveShortcut } from '@/pages/admin-logs/shared/useDirtyLeaveGuard'
import { registerUnsavedFlush } from '@/lib/desktop/app-close-guard'
import { registerArticlePageContext, registerArticlePageWriter } from '@/lib/ai-assistant/page/context'
import { detachRemoteRefs, findLocalArticleForRemote, isPublishedOn, registerPendingUploadsRunner } from '@/lib/article-sync/index'
import { GetArticleFolderPath } from '@/../bindings/mo-gallery-desktop/app'
import {DeleteStory, GetAllPhotos, GetStories, UpdateStory} from '@/lib/api/desktop-library'
import type * as services from '@/types/service-models'
import type { LocalAsset } from '@/features/library/local/types'
import type { Photo } from '@/types/index'

const DEFAULT_UPLOAD_SETTINGS: UploadSettings = {
  maxSizeMB: 0,
  compressionMode: 'compress',
  compressionFormat: 'avif',
  showFlag: true,
  storageProvider: 'local',
  tags: [],
  albumIds: [],
  stripGps: false,
}

const DEFAULT_PASTE_UPLOAD_SETTINGS: UploadSettings = {
  maxSizeMB: 0,
  compressionMode: 'compress',
  compressionFormat: 'avif',
  showFlag: true,
  storageProvider: 'local',
  tags: [],
  albumIds: [],
  stripGps: false,
}

export function StoriesTab({ token, t, notify, editStoryId, editSource = 'prompt', editFromDraft, onDraftConsumed, onDraftSaved, onEditorClosed, refreshKey, createRequestKey = 0, newStoryPhotoIds, listPaneCollapsed = false, onToggleListPane, hideListPane = false, active = true, readOnly = false, onPublish }: StoriesTabProps) {
  const setIsImmersiveMode = useSetImmersive()
  const navigate = useNavigate()
  const location = useLocation()
  const { settings, tags } = useAdmin()
  // 云身份变化信号：云服务切换 / MO 会话 scope 轮换后驱动叙事列表重拉。
  const cloudScopeRevision = useDataRevision('cloud-scope')


  const [stories, setStories] = useState<StoryDto[]>([])
  const [loading, setLoading] = useState(true)
  const [currentStory, setCurrentStory] = useState<StoryDto | null>(null)
  const [storyEditMode, setStoryEditMode] = useState<'list' | 'editor'>('list')
  const [saving, setSaving] = useState(false)
  const [allPhotos, setAllPhotos] = useState<PhotoDto[]>([])
  const [pendingImages, setPendingImages] = useState<PendingImage[]>([])
  const [materialLibrarySource, setMaterialLibrarySource] = useState<LibrarySource | null>(null)
  const [pendingCoverId, setPendingCoverId] = useState<string | null>(null)
  const [deleteStoryId, setDeleteStoryId] = useState<string | null>(null)
  const [statusFilter, setStatusFilter] = useState('')
  const [useCustomDate, setUseCustomDate] = useState(false)
  const [isPhotoPanelCollapsed, setIsPhotoPanelCollapsed] = useState(false)
  const [showPreview, setShowPreview] = useState(false)
  // 预览模式：web = 发布页效果；wechat = 公众号排版效果
  const [previewMode, setPreviewMode] = useState<'web' | 'wechat'>('web')
  const [previewPhotoIndex, setPreviewPhotoIndex] = useState<number | null>(null)
  const [showCoverCropEditor, setShowCoverCropEditor] = useState(false)
  const [isAiTaskLocked, setIsAiTaskLocked] = useState(false)

  const lastLoadKeyRef = useRef<string | null>(null)
  const savingRef = useRef(false)
  const handledEditStoryIdRef = useRef<string | null>(null)
  const pendingPhotoIdsRef = useRef<string[] | null>(null)
  /**
   * 编辑器句柄由本组件持有并传给 useStoryEditorActions（两处共用同一个 ref）。
   * 原因：上传替换正文占位发生在 handleConfirmUpload 内部，而 doSaveStory 读取的是闭包里的
   * currentStory —— setCurrentStory 不会回溯改写**已在执行中**的闭包，若沿用闭包内容保存，
   * 存到云端的会是替换前的占位卡。故保存时以编辑器实时内容为准。
   */
  const editorRef = useRef<NarrativeMilkdownEditorHandle | null>(null)

  const loadStories = useCallback(async () => {
    // 未连接站点：叙事列表是云端内容，跳过加载（草稿编辑不受影响）
    if (!token) {
      setStories([])
      setLoading(false)
      return
    }
    try {
      setLoading(true)
      const data = await GetStories() as unknown as StoryDto[]
      setStories(applySavedOrder(data || []))
    } catch (error) {
      console.error('Failed to load stories:', error)
      notify(t('story.load_failed'), 'error')
    } finally {
      setLoading(false)
    }
  }, [notify, t, token])

  // 返回拉到的列表：保存前要拿它反查「正文引用了、图库里确实有这个 id」的照片
  const loadAllPhotos = useCallback(async (): Promise<PhotoDto[]> => {
    if (!token) return []
    try {
      const data = await GetAllPhotos() as unknown as PhotoDto[]
      setAllPhotos(data || [])
      return data || []
    } catch (error) {
      console.error('Failed to load photos:', error)
      return []
    }
  }, [token])

  const {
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
    acceptSavedStory,
    saveDraft,
    resetDraftState,
  } = useStoryDraftState({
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
  })

  const doSaveStory = useCallback(async () => {
    // 本地优先（R1 / AC2）：素材上传完成后触发的「保存」也只落本地。
    // 远端文章只在用户点「发布」（显式目标 + 可见性）时写。
    await saveDraft()
  }, [saveDraft])

  // 跨文章复制粘贴：正文里带过来的 photoId 不在本文素材库时，从图库/其它文章的素材
  // 快照里补进 `currentStory.photos` —— 右侧素材库立刻能看到这几张图，保存时也不再误报。
  const { adoptReferencedPhotos } = useStoryPhotoAdoption({
    currentStory,
    setCurrentStory,
    library: allPhotos,
    stories,
    loadLibrary: loadAllPhotos,
    onAdopted: (photos) => notify(`已把正文引用的 ${photos.length} 张素材补进素材库`, 'info'),
    enabled: !readOnly,
  })

  const {
    showUploadSettings,
    setShowUploadSettings,
    showPasteUploadSettings,
    setShowPasteUploadSettings,
    isUploading,
    uploadProgress,
    pendingPasteFilesRef,
    uploadSettings,
    pasteUploadSettings,
    handlePhotoPanelDrop,
    handleRemovePendingImage,
    handleConfirmUpload,
    handleRetryFailedUploads,
    handlePasteFiles,
    handleConfirmPasteUpload,
    handleInsertPhotoMarkdown,
    handleInsertGalleryMarkdown,
    handleInsertPendingPlaceholder,
    restorePasteUploadSettings,
    restoreUploadSettings,
  } = useStoryEditorActions({
    token,
    currentStory,
    allPhotos,
    stories,
    pendingImages,
    cdnDomain: settings?.cdn_domain,
    initialUploadSettings: DEFAULT_UPLOAD_SETTINGS,
    initialPasteUploadSettings: DEFAULT_PASTE_UPLOAD_SETTINGS,
    pendingPhotoIdsRef,
    editorRef,
    setCurrentStory,
    setAllPhotos,
    setPendingImages,
    notify,
    t,
    onRequestSave: doSaveStory,
  })

  const {
    draggedItemId,
    draggedItemType,
    dragOverItemId,
    isDraggingOver,
    openMenuPhotoId,
    openMenuPendingId,
    setOpenMenuPhotoId,
    setOpenMenuPendingId,
    handlePhotoPanelDragOver,
    handlePhotoPanelDragLeave,
    handleItemDragStart,
    handleItemDragEnd,
    handleItemDragOver,
    handleItemDragLeave,
    handleItemDrop,
    setIsDraggingOver,
  } = useStoryPhotoDnD({
    currentStory,
    pendingImages,
    setCurrentStory,
    setPendingImages,
  })

  // 文档内容修订号：整篇内容被替换（草稿恢复/跳转）时递增，驱动编辑器重挂载
  const [editorRevision, setEditorRevision] = useState(0)

  const handleConvertToMilkdown = useCallback(() => {
    if (!currentStory) return
    const hasMilkdownContent = hasEditorContent(currentStory, 'milkdown')
    if (currentStory.editorType === 'mo-editor') {
      // 当前生效的是 mo-editor 记录：转换成 Markdown 写进 milkContent
      const milkContent = editorRef.current?.getValue() ?? editorRecordMarkdown(currentStory)
      const now = new Date().toISOString()
      setCurrentStory((previous) => previous?.id === currentStory.id ? {
        ...previous,
        editorType: 'milkdown',
        contentEditorTypes: previous.contentEditorTypes.includes('milkdown')
          ? previous.contentEditorTypes
          : [...previous.contentEditorTypes, 'milkdown'],
        contentUpdatedAt: { ...(previous.contentUpdatedAt ?? {}), milkdown: now },
        milkContent,
      } : previous)
      setEditorRevision((revision) => revision + 1)
      markConversionPendingSave()
      return
    }
    if (!hasMilkdownContent && !hasEditorContent(currentStory, 'tiptap')) return

    try {
      const milkContent = hasMilkdownContent
        ? currentStory.milkContent ?? ''
        : convertToMilkdown(currentStory)
      const now = new Date().toISOString()
      setCurrentStory((previous) => previous?.id === currentStory.id ? {
        ...previous,
        editorType: 'milkdown',
        contentEditorTypes: previous.contentEditorTypes.includes('milkdown')
          ? previous.contentEditorTypes
          : [...previous.contentEditorTypes, 'milkdown'],
        contentUpdatedAt: { ...(previous.contentUpdatedAt ?? {}), milkdown: now },
        milkContent,
      } : previous)
      setEditorRevision((revision) => revision + 1)
      // 格式转换后的结果需用户手动保存，禁止自动保存兜底
      markConversionPendingSave()
    } catch (error) {
      notify(error instanceof Error ? error.message : t('story.operation_failed'), 'error')
    }
  }, [currentStory, markConversionPendingSave, notify, t])

  const handleDraftRestoreWithRevision = useCallback(() => {
    setEditorRevision((r) => r + 1)
    handleDraftRestore()
  }, [handleDraftRestore])

  const handleDraftDiscardWithRevision = useCallback(() => {
    setEditorRevision((r) => r + 1)
    handleDraftDiscard()
  }, [handleDraftDiscard])

  useEffect(() => {
    if (editFromDraft) setEditorRevision((r) => r + 1)
  }, [editFromDraft])

  const resetEditorState = useCallback(() => {    pendingImages.forEach((image) => releasePendingPreview(image.previewUrl))
    setPendingImages([])
    setPendingCoverId(null)
    setUseCustomDate(false)
    setPreviewPhotoIndex(null)
    setShowPreview(false)
    setStoryEditMode('list')
    setCurrentStory(null)
    resetDraftState()
    setIsDraggingOver(false)
    // 退出编辑时自动展开左栏列表（编辑态可能已收起）
    if (listPaneCollapsed) onToggleListPane?.()
    onEditorClosed?.()
    if (location.search.includes('editStory=')) {
      navigate('/photo-journal', { replace: true })
    }
  }, [listPaneCollapsed, location.search, onEditorClosed, onToggleListPane, pendingImages, resetDraftState, navigate, setIsDraggingOver])

  // 有未保存修改时退出编辑器要先问一句：退出会清空 currentStory 与待传项，
  // 而 2 秒防抖的自动保存随 storyEditMode 一起被 cleanup —— 不问就是把最后几秒的输入丢掉。
  const [editorLeaveOpen, setEditorLeaveOpen] = useState(false)
  const [editorLeaveSaving, setEditorLeaveSaving] = useState(false)

  const requestEditorClose = useCallback(() => {
    if (!isDirty) {
      resetEditorState()
      return
    }
    setEditorLeaveOpen(true)
  }, [isDirty, resetEditorState])

  const handleEditorLeaveSave = useCallback(async () => {
    // 保存必须已设置封面（与保存按钮同一道闸）：缺封面时留在编辑器里并提示。
    if (currentStory && !currentStory.coverPhotoId && !pendingCoverId) {
      notify(t('story.cover_required'), 'error')
      return
    }
    setEditorLeaveSaving(true)
    try {
      const saved = await saveDraft(undefined, true)
      if (!saved) {
        // 保存没成功就不走：留在这里内容还在，走了才真没了。
        notify(t('story.save_failed'), 'error')
        return
      }
      setEditorLeaveOpen(false)
      resetEditorState()
    } finally {
      setEditorLeaveSaving(false)
    }
  }, [currentStory, notify, pendingCoverId, resetEditorState, saveDraft, t])

  const handleEditorLeaveDiscard = useCallback(() => {
    setEditorLeaveOpen(false)
    resetEditorState()
  }, [resetEditorState])

  // 关闭应用 / 切页签时的兜底落盘：注册回调只跑一次，所以经 ref 拿最新状态，避免闭包过期。
  const draftGuardRef = useRef<{ dirty: boolean; save: () => Promise<boolean> }>({
    dirty: false,
    save: async () => false,
  })
  draftGuardRef.current = {
    // isDirty 本身已经包含「在编辑态 + 有 currentStory 与 initialStory」的条件
    dirty: isDirty,
    save: saveDraft,
  }

  useEffect(
    () =>
      registerUnsavedFlush(async () => {
        const { dirty, save } = draftGuardRef.current
        if (!dirty) return { hadChanges: false, failed: false }
        const saved = await save()
        return { hadChanges: true, failed: !saved }
      }),
    [],
  )

  // StoriesTab 卸载（切页签 / 换路由）时把还没落盘的改动补存一次。
  useEffect(
    () => () => {
      const { dirty, save } = draftGuardRef.current
      if (dirty) void save()
    },
    [],
  )

  // 本地优先（R1 / AC2）：编辑器「保存」只写本地文章，不再写远端文章 ——
  // 远端只在点「发布」（显式目标 + 可见性）时写。未连接站点也能保存。
  // 素材库里的图片上传仍走既有链路（那是站点图库，不是文章发布）。
  const handleSaveStory = useCallback(async () => {
    if (!currentStory || !isStoryEditorReady(currentStory)) return
    if (savingRef.current) return
    if (!currentStory.title.trim()) {
      notify(t('blog.enter_title'), 'error')
      return
    }
    // 叙事保存必须已设置封面（相册里选一张已上传照片，或待传图片里选一张作封面）。
    if (!currentStory.coverPhotoId && !pendingCoverId) {
      notify(t('story.cover_required'), 'error')
      return
    }

    // 与 doSaveStory 同源：以编辑器实时内容为准，避免刚插入占位就保存时读到旧正文。
    // 编辑器输出：TipTap 是 HTML，Milkdown / mo-editor 是 Markdown；按当前 editorType 写回自己的记录。
    const liveContent = editorRef.current?.getValue()
      ?? (currentStory.editorType === 'tiptap' ? currentStory.tiptapContent ?? '' : editorRecordMarkdown(currentStory))

    // 保存本地一律放行：未上传的素材不再构成前置条件 —— 编辑时看到什么，存下来就是什么。
    // 正文里的占位卡与素材面板里的待传项都随草稿原样落盘：待传项连字节写进文章文件夹
    // （draftEntriesFromPendingImages / encodeDraft），占位卡只记 uploadId，恢复时由还原
    // 出来的待传项按同一 id 现取预览（会话级 URL 从不进正文，见 milkdown 的 media.ts）。
    // 自动保存本来就没有这道检查，手动保存此前拦的是「有未上传项就不给存」，
    // 而非任何数据安全问题。
    //
    // 真正要求图片已就绪的是**发布**：正文里还留着未解析的占位卡会被远端渲染成裂图，
    // 那道闸放在 lib/article-sync/publish.ts，与本地保存无关。
    //
    // 但「正文引用了图库里根本不存在的 photoId」确实不能放过：那种内容发出去必然是裂图。
    // 跨文章复制粘贴正好会走到这里 —— 正文带着源文章的 photoId 过来，本文素材库还没登记
    // 它们，报「未关联的图库图片」其实是误伤。先按正文把素材补齐进素材库，只有图库里真
    // 的查不到（照片被删了）才拦下来。
    const referencedPhotoIds = new Set(collectReferencedPhotoIds(liveContent))
    const availablePhotoIds = new Set((currentStory.photos || []).map((photo) => photo.id))
    const invalidPhotoIds = Array.from(referencedPhotoIds).filter((photoId) => !availablePhotoIds.has(photoId))

    savingRef.current = true
    setSaving(true)
    try {
      // 记录当前编辑器实时正文到它自己的字段（tiptapContent / milkContent / moContent），再落盘
      let storyToSave = withEditorMarkdown(currentStory, liveContent)
      if (invalidPhotoIds.length > 0) {
        // fetchLibrary：编辑器里的图库可能还没加载完（或照片是别处新加的），现取一次
        const { adopted, missing } = await adoptReferencedPhotos(liveContent, { fetchLibrary: true })
        if (missing.length > 0) {
          notify(`正文中引用了图库里已不存在的图片：${missing.slice(0, 3).join(', ')}`, 'error')
          return
        }
        // 用补齐后的素材库落盘：saveDraft 读的是闭包里的 currentStory，拿不到刚才的 setState
        storyToSave = { ...storyToSave, photos: [...(currentStory.photos || []), ...adopted] }
      }
      const saved = await saveDraft(storyToSave, true)
      notify(saved ? t('admin.notify_log_saved') : t('story.save_failed'), saved ? 'success' : 'error')
      // 落盘成功才通知左栏重载：列表卡片拿的是快照，不重载就还是保存前的标题 / 时间 / 封面
      if (saved) onDraftSaved?.()
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }, [adoptReferencedPhotos, currentStory, notify, onDraftSaved, pendingCoverId, pendingImages, saveDraft, setShowUploadSettings, t])

  const handleImportMaterials = useCallback((photos: Photo[]) => {
    const importedPhotos: PhotoDto[] = photos.map(toArticlePhoto)
    setCurrentStory((prev) => {
      if (!prev) return prev
      const existingIds = new Set((prev.photos || []).map((photo) => photo.id))
      const newPhotos = importedPhotos.filter((photo) => !existingIds.has(photo.id))
      return {
        ...prev,
        photos: [...(prev.photos || []), ...newPhotos],
      }
    })
    setAllPhotos((prev) => {
      const existingIds = new Set(prev.map((photo) => photo.id))
      return [...prev, ...importedPhotos.filter((photo) => !existingIds.has(photo.id))]
    })
    setMaterialLibrarySource(null)
  }, [])

  // 本地资源库来源：解析为原生上传链路的待传项，随草稿落盘，确认上传时走 UploadLocalAsset
  const handleImportLocalMaterials = useCallback(async (assets: LocalAsset[]) => {
    try {
      const { resolved, failed } = await resolveLocalAssetsForUpload(assets)
      if (failed.length > 0) {
        console.error('Failed to resolve local assets:', failed)
        notify(`${failed.length} 张图片无法读取，已跳过`, 'info')
      }
      if (resolved.length === 0) {
        notify(t('common.error'), 'error')
        return
      }
      setPendingImages((prev) => [...prev, ...toPendingImages(resolved)])
    } catch (error) {
      console.error('Failed to import local assets:', error)
      notify(t('common.error'), 'error')
    }
  }, [notify, t])

  const handleRemovePhoto = useCallback((photoId: string) => {
    setCurrentStory((prev) => {
      if (!prev) return prev

      const nextPhotos = prev.photos?.filter((photo) => photo.id !== photoId) || []
      const removedCover = prev.coverPhotoId === photoId

      return {
        ...prev,
        photos: nextPhotos,
        ...(removedCover
          ? {
              coverPhotoId: undefined,
              coverCrop: null,
            }
          : {}),
      }
    })
  }, [])

  const handleSetCover = useCallback((photoId: string) => {
    setCurrentStory((prev) => {
      if (!prev) return prev
      const shouldResetCrop = prev.coverPhotoId !== photoId
      return {
        ...prev,
        coverPhotoId: photoId,
        ...(shouldResetCrop
          ? {
              coverCrop: null,
            }
          : {}),
      }
    })
    setPendingCoverId(null)
    setShowCoverCropEditor(true)
  }, [])

  const handleSetPendingCover = useCallback((id: string) => {
    setPendingCoverId(id)
    setCurrentStory((prev) => (prev ? {
      ...prev,
      coverPhotoId: undefined,
      coverCrop: null,
    } : prev))
  }, [])

  const handleSetPhotoDate = useCallback((takenAt: string) => {
    setCurrentStory((prev) => (prev ? { ...prev, storyDate: takenAt } : prev))
    setUseCustomDate(true)
  }, [])

  const handleApplyCoverCrop = useCallback((crop: { x: number; y: number; width: number; height: number } | null) => {
    setCurrentStory((prev) => {
      if (!prev) return prev
      const normalized = crop ? normalizeStoryCoverCrop(crop) : null
      return {
        ...prev,
        coverCrop: toStoryCoverCropValue(normalized),
      }
    })
    setShowCoverCropEditor(false)
  }, [])

  const handleTogglePublish = useCallback(async (story: StoryDto) => {
    try {
      await UpdateStory(story.id, { isPublished: !story.isPublished } as unknown as services.UpdateStoryParams)
      notify(story.isPublished ? t('story.unpublished') : t('story.published'), 'success')
      await loadStories()
    } catch (error) {
      console.error('Failed to toggle publish:', error)
      notify(t('story.operation_failed'), 'error')
    }
  }, [loadStories, notify, t])

  const confirmDeleteStory = useCallback(async () => {
    if (!deleteStoryId) return

    try {
      await DeleteStory(deleteStoryId)
      // 云端删掉了、本机那篇文章还在：摘掉它的 site 基线，否则本地列表继续显示「已发布」，
      // 下次发布还会去 PATCH 一个已经不存在的 id。
      const local = await findLocalArticleForRemote('site', 'story', deleteStoryId)
      if (local) await detachRemoteRefs(local.key, ['site'])
      notify(t('story.deleted'), 'success')
      await loadStories()
    } catch (error) {
      console.error('Failed to delete story:', error)
      notify(t('story.delete_failed'), 'error')
    } finally {
      setDeleteStoryId(null)
    }
  }, [deleteStoryId, loadStories, notify, t])

  const handleCreateStory = useCallback(async () => {
    // 切换选中前先落盘当前草稿；但切换编辑器后尚未手动保存的转换结果不会被自动落盘
    if (conversionPendingSave) notify('编辑器切换后的内容尚未手动保存，本次转换结果将不被保留。', 'info')
    if (isDirty) void saveDraft()
    await createStoryWithDraftCheck()
  }, [conversionPendingSave, createStoryWithDraftCheck, isDirty, notify, saveDraft])

  const handledCreateRequestRef = useRef(0)
  useEffect(() => {
    if (createRequestKey <= 0 || handledCreateRequestRef.current === createRequestKey) return
    handledCreateRequestRef.current = createRequestKey
    void handleCreateStory()
  }, [createRequestKey, handleCreateStory])

  // 首页照片流「写叙事」交接：新建一篇叙事并预置选中的照片
  const handledNewStoryPhotosRef = useRef('')
  const photoHandoffLoadRef = useRef(false)
  useEffect(() => {
    const ids = (newStoryPhotoIds ?? []).filter(Boolean)
    const handoffKey = ids.join(',')
    if (ids.length === 0 || handledNewStoryPhotosRef.current === handoffKey) return
    if (allPhotos.length === 0) {
      // 照片库还没加载，先拉取一次，等数据到位后本 effect 会重跑
      if (!photoHandoffLoadRef.current) {
        photoHandoffLoadRef.current = true
        void loadAllPhotos()
      }
      return
    }
    handledNewStoryPhotosRef.current = handoffKey
    pendingPhotoIdsRef.current = ids
    void (async () => {
      if (isDirty) void saveDraft()
      await createStoryWithDraftCheck()
      const photoMap = new Map(allPhotos.map(photo => [photo.id, photo]))
      const picked = ids
        .map(id => photoMap.get(id))
        .filter((photo): photo is PhotoDto => Boolean(photo))
      setCurrentStory(current => {
        if (!current) return current
        const existing = new Set((current.photos ?? []).map(photo => photo.id))
        return { ...current, photos: [...(current.photos ?? []), ...picked.filter(photo => !existing.has(photo.id))] }
      })
    })()
  }, [newStoryPhotoIds, allPhotos, createStoryWithDraftCheck, isDirty, saveDraft, setCurrentStory, loadAllPhotos])

  const handleEditStory = useCallback(async (story: StoryDto) => {
    // 切换选中前先落盘当前草稿；未手动保存的编辑器转换结果不会被自动落盘
    if (conversionPendingSave) notify('编辑器切换后的内容尚未手动保存，本次转换结果将不被保留。', 'info')
    if (isDirty) void saveDraft()
    await editStoryWithDraftCheck(story)
  }, [conversionPendingSave, editStoryWithDraftCheck, isDirty, notify, saveDraft])

  const currentPhotoIds = currentStory?.photos?.map((photo) => photo.id) || []
  const currentCoverPhoto = currentStory ? getStoryCoverPhoto(currentStory) : null
  const currentCoverCrop = currentStory ? getStoryCoverCrop(currentStory) : null

  /**
   * 待传项 id → 本地预览图，供正文占位卡**插入后立刻回显图片**。
   * 本地文件来源是 blob URL；资源库来源是库维度的缩略图 URL（`?library=`，与"库是否打开"
   * 无关，但不属于云端资源）。只用于渲染，绝不写进正文——正文会进草稿与云端。
   */
  const pendingPreviews = useMemo(() => {
    const previews = new Map<string, string>()
    for (const image of pendingImages) {
      if (image.previewUrl) previews.set(image.id, image.previewUrl)
    }
    return previews
  }, [pendingImages])

  /**
   * 预览表变化时通知编辑器重渲染既有媒体卡（不修改文档）。
   * 必要性：草稿恢复时缩略图是**异步**按 assetId 现取回来的，贴回待传项后
   * 正文里已存在的占位卡不会自己重画 —— 必须主动触发一次，否则那批卡片一直停在文字占位。
   */
  useEffect(() => {
    editorRef.current?.refreshUploadPreviews()
  }, [pendingPreviews])

  /**
   * 预览（web / 公众号）里的待传项：与素材库面板同一顺序，排在已上传照片之后，
   * 索引口径也因此与面板一致。只收有本地预览图的项，没图的待传项在画廊里无从渲染。
   */
  const previewPendingPhotos = useMemo(
    () => pendingImages.filter((image) => Boolean(image.previewUrl)),
    [pendingImages],
  )
  /** 预览画廊总数 = 已上传照片 + 待传项；灯箱上一个/下一个按同一口径回绕 */
  const previewGalleryCount = (currentStory?.photos?.length ?? 0) + previewPendingPhotos.length

  const handlePrevPhoto = useCallback(() => {
    if (previewPhotoIndex === null || previewGalleryCount <= 1) return
    setPreviewPhotoIndex(previewPhotoIndex > 0 ? previewPhotoIndex - 1 : previewGalleryCount - 1)
  }, [previewPhotoIndex, previewGalleryCount])

  const handleNextPhoto = useCallback(() => {
    if (previewPhotoIndex === null || previewGalleryCount <= 1) return
    setPreviewPhotoIndex(previewPhotoIndex < previewGalleryCount - 1 ? previewPhotoIndex + 1 : 0)
  }, [previewPhotoIndex, previewGalleryCount])

  useEffect(() => {
    // token（自部署站点会话 / MO 哨兵值）与 cloudScope 任一变化都视为「数据源变了」：
    // 切换云服务、官方账号重登轮换 scope 后都要按新源重新加载；
    // 用 loadKey 记住上次真正加载的源，避免仅因 loadStories 闭包身份变化而重拉。
    const loadKey = `${token ?? ''}|${cloudScopeRevision}`
    if (lastLoadKeyRef.current === loadKey) return
    lastLoadKeyRef.current = loadKey
    void loadStories()
  }, [cloudScopeRevision, loadStories, token])

  useEffect(() => {
    if (storyEditMode !== 'editor' || !active) {
      setIsImmersiveMode(false)
    }
  }, [active, setIsImmersiveMode, storyEditMode])

  useEffect(() => () => setIsImmersiveMode(false), [setIsImmersiveMode])

  // 手动刷新（refreshKey 递增）只应在 refreshKey 真正变化时触发一次：
  // loadStories 闭包身份会随云上下文变化（token / cloudScopeRevision）而改变，
  // 若仍以 `refreshKey > 0` 作为条件，用户双击刷新过一次后（refreshKey > 0 长期成立），
  // 切云时本 effect 会与上面的云上下文守卫 effect 在同一 commit 双双触发，列表被请求两次（违反 AC6）。
  // 用 ref 记住已处理的 refreshKey，只在它实际递增时刷新；0 表示从未请求过。
  const handledRefreshKeyRef = useRef(0)
  useEffect(() => {
    const key = refreshKey ?? 0
    if (key <= handledRefreshKeyRef.current) return
    handledRefreshKeyRef.current = key
    void loadStories()
  }, [loadStories, refreshKey])

  useEffect(() => {
    if (typeof window === 'undefined') return
    setIsPhotoPanelCollapsed(window.localStorage.getItem(STORY_PHOTO_PANEL_COLLAPSED_KEY) === 'true')

    const raw = window.localStorage.getItem(STORY_PASTE_UPLOAD_SETTINGS_KEY)
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as UploadSettings
        if (parsed.compressionMode) parsed.compressionMode = normalizeCompressionMode(parsed.compressionMode)
        parsed.compressionFormat = normalizeCompressionFormat(parsed.compressionFormat)
        restorePasteUploadSettings({ ...DEFAULT_PASTE_UPLOAD_SETTINGS, ...parsed })
      } catch (error) {
        console.error('Failed to restore paste upload settings:', error)
      }
    }

    const uploadRaw = window.localStorage.getItem(STORY_UPLOAD_SETTINGS_KEY)
    if (!uploadRaw) return

    try {
      const parsed = JSON.parse(uploadRaw) as UploadSettings
      if (parsed.compressionMode) parsed.compressionMode = normalizeCompressionMode(parsed.compressionMode)
      parsed.compressionFormat = normalizeCompressionFormat(parsed.compressionFormat)
      restoreUploadSettings({ ...DEFAULT_UPLOAD_SETTINGS, ...parsed })
    } catch (error) {
      console.error('Failed to restore upload settings:', error)
    }
  }, [restorePasteUploadSettings, restoreUploadSettings])

  useEffect(() => {
    if (!editStoryId) {
      handledEditStoryIdRef.current = null
      return
    }

    const editRequestKey = `${editStoryId}:${editSource}`
    if (handledEditStoryIdRef.current === editRequestKey) {
      return
    }

    const story = stories.find((item) => item.id === editStoryId)
    if (!story) {
      return
    }

    if (editSource === 'prompt' && storyEditMode === 'editor' && currentStory?.id === editStoryId) {
      handledEditStoryIdRef.current = editRequestKey
      return
    }

    handledEditStoryIdRef.current = editRequestKey
    void editStoryWithDraftCheck(story, editSource)
  }, [currentStory?.id, editSource, editStoryId, editStoryWithDraftCheck, stories, storyEditMode])

  const togglePhotoPanelCollapse = useCallback(() => {
    setIsPhotoPanelCollapsed((prev) => {
      const next = !prev
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(STORY_PHOTO_PANEL_COLLAPSED_KEY, String(next))
      }
      return next
    })
  }, [])

  // 离开保护 + Ctrl+S（仅编辑态生效；只读浏览不参与）
  useDirtyLeaveGuard(isDirty && storyEditMode === 'editor' && !readOnly, storyEditMode === 'editor' && !readOnly)
  useSaveShortcut(() => void handleSaveStory(), storyEditMode === 'editor' && !readOnly)

  // 发布目标键：本地文章存储的键（与 client-db 的叙事草稿键同口径）。
  // 从本地草稿进入编辑时优先用草稿键；否则按当前 story id 合成（拉取入库/新建都一致）。
  const publishKey = editFromDraft?.id ?? (currentStory ? `story_editor_${currentStory.id}` : '')
  const publishDisabled = readOnly || !onPublish || !currentStory || !currentStory.title.trim()
  /**
   * 顶栏状态徽章的「真实」公开状态：编辑本地草稿时看 remoteRefs（远端多目标的真值），
   * 只读浏览时看远端 DTO。原先编辑器里的「发布/草稿」开关只改本地布尔、不发起发布，
   * 已随顶栏瘦身删除；可见性统一在发布面板里逐目标决定。
   */
  const editorPublished = editFromDraft
    ? isPublishedOn(editFromDraft, 'site') || isPublishedOn(editFromDraft, 'mo')
    : currentStory?.isPublished ?? false

  // publish 从本地磁盘读取正文，必须先落盘再发布，否则会发出尚未保存的旧版本。
  const handlePublishClick = useCallback(() => {
    if (!onPublish || !currentStory) return
    // 发布前同样要求已设置封面（与保存同一道闸）
    if (!currentStory.coverPhotoId && !pendingCoverId) {
      notify(t('story.cover_required'), 'error')
      return
    }
    // 切换编辑器后转换结果尚未手动保存：不允许发布前自动落盘（避免错误转换被带进发布）
    if (conversionPendingSave) {
      notify('编辑器切换后的内容尚未保存，请先手动保存再发布。', 'info')
      return
    }
    const key = publishKey
    if (!key) return
    void (async () => {
      if (isDirty) await saveDraft()
      onPublish(key)
    })()
  }, [conversionPendingSave, currentStory, isDirty, notify, onPublish, pendingCoverId, publishKey, saveDraft, t])

  // 悬浮球「带上当前文章」的上下文：球挂在 App 上（路由之外），读不到这里的编辑器，
  // 所以由本页注册一个「按需取快照」的函数 —— 用户点那一下时才被调用，
  // 拿到的是编辑器里的实时正文，而不是某个渲染时刻的副本。
  useEffect(() => {
    if (readOnly || !publishKey || !currentStory) return
    const liveRaw = editorRef.current?.getValue()
      ?? (currentStory.editorType === 'tiptap' ? currentStory.tiptapContent ?? '' : editorRecordMarkdown(currentStory))
    return registerArticlePageContext(async () => ({
      key: publishKey,
      title: currentStory.title ?? '',
      // AI 上下文统一给 Markdown：TipTap 的实时正文是 HTML，先转换
      markdown: currentStory.editorType === 'tiptap' ? liveContentToMarkdown('tiptap', liveRaw) : liveRaw,
      // 还没落盘的文章（新建、没保存过）没有文件夹，取到空串时正文里只写「暂时没有对应文件」。
      folderPath: await GetArticleFolderPath(publishKey).catch(() => ''),
      photos: currentStory.photos ?? [],
      cdnDomain: settings?.cdn_domain,
      // 素材面板待传项连同可定位引用一起交给 AI：库项带 assetId（photos_context 可查）
      // 与磁盘绝对路径（CLI 可直读），文件项带落盘指针——模型不再面对一个读不到的数字。
      pendingAssets: pendingImages.map(image => ({
        assetId: image.assetId,
        fileName: pendingDisplayName(image),
        filePath: image.filePath,
        storedName: image.storedName,
        cloudPhotoId: image.cloudPhotoId,
        previewUrl: image.assetId ? image.previewUrl : undefined,
      })),
    }))
  }, [currentStory, pendingImages, publishKey, readOnly, settings?.cdn_domain])

  // 同一座桥的写半边：悬浮球里的 AI 要「直接改正文」时走这里，真正动手的是编辑器句柄上的
  // applyTextEdit —— 它在调用那一刻定位（不信任任何缓存位置）、弹出差异浮窗、用户点确认后
  // 才写一次事务。所以这里只负责把当前编辑器交出去，不做任何位置计算。
  useEffect(() => {
    if (readOnly || !publishKey || !currentStory) return
    return registerArticlePageWriter(async (edit) => {
      const editor = editorRef.current
      if (!editor) return { ok: false, reason: '编辑器还没有就绪，稍后再试。' }
      return editor.applyTextEdit(edit)
    })
  }, [currentStory, publishKey, readOnly])

  // 发布时正文里还留着未上传的占位卡 → 发布弹窗改问「现在上传并继续发布」：
  // 弹窗挂在文章页上（路由之外），既拿不到编辑器句柄也拿不到素材库待传项，所以沿用上面
  // 同一套做法，按 publishKey 注册一个按需执行的补传入口 —— 用户点那一下时才真正上传。
  //
  // 直接复用 handleConfirmUpload：它已经负责分流「本地资源库」与「本地文件」两条上传链、
  // 把正文里的占位卡**原位替换**成正式图片，并在全部成功后再落一次草稿（onRequestSave），
  // 所以上传完的正文就是发布要读的那份。这里只把「还有没有占位卡」这个结果回报给弹窗，
  // 以编辑器实时内容为准，而不是某个渲染时刻的快照。
  const runPendingUploadsForPublish = useCallback(async () => {
    if (!editorRef.current) return false
    await handleConfirmUpload(uploadSettings)
    return !hasPendingMilkdownUploads(editorRef.current.getValue() ?? '')
  }, [handleConfirmUpload, uploadSettings])

  useEffect(() => {
    if (readOnly || !publishKey || !currentStory) return
    return registerPendingUploadsRunner(publishKey, runPendingUploadsForPublish)
  }, [currentStory, publishKey, readOnly, runPendingUploadsForPublish])

  // 左栏只有「右侧真的开着编辑器」时才允许折叠：列表态右侧是空态（请选择一篇叙事），
  // 再收成一条 56px 窄栏就整屏什么都没有了。折叠状态本身由页面级 state 持有，这里只做推导。
  const listPaneEffectiveCollapsed = listPaneCollapsed && storyEditMode === 'editor' && !!currentStory

  return (
    <div className={cn('flex h-full min-h-0 overflow-hidden', storyEditMode === 'editor' ? 'gap-0' : 'gap-4')}>
      {/* 左栏：叙事列表（可折叠；从草稿进入编辑时隐藏，左栏由草稿列表提供） */}
      {hideListPane ? null : (
      <CollapsibleListPane
        collapsed={listPaneEffectiveCollapsed}
        onToggle={() => onToggleListPane?.()}
        t={t}
        showCollapsedRail={storyEditMode !== 'editor'}
      >
        <StoryListView
          stories={stories}
          loading={loading}
          statusFilter={statusFilter}
          onStatusFilterChange={setStatusFilter}
          selectedStoryId={currentStory?.id}
          onCreateStory={() => void handleCreateStory()}
          onEditStory={(story) => void handleEditStory(story)}
          onTogglePublish={(story) => void handleTogglePublish(story)}
          onRequestDelete={setDeleteStoryId}
          t={t}
          cdnDomain={settings?.cdn_domain}
          onRefresh={() => void loadStories()}
          compact
          readOnly={readOnly}
        />
      </CollapsibleListPane>
      )}

      {/* 右栏：编辑器 + 素材库（无间隙） */}
      <div className="flex min-w-0 flex-1 overflow-hidden">
        <main className={cn('relative min-w-0 flex-1 overflow-hidden', storyEditMode === 'editor' && '-ml-px')}>
          <div className="h-full" inert={Boolean(editFromDraft)}>
          {storyEditMode === 'editor' && currentStory ? (
          <StoryEditorView
           sidePanel={
            <CollapsibleSidePane
              open={storyEditMode === 'editor' && !!currentStory && !isPhotoPanelCollapsed && !readOnly}
              className="-ml-px"
              innerClassName="w-[340px] xl:w-[390px]"
            >
           {storyEditMode === 'editor' && currentStory ? (
          <StoryPhotoPanel
            disabled={isAiTaskLocked || !isStoryEditorReady(currentStory)}
            currentStory={currentStory}
            editorContent={currentStory.editorType === 'tiptap' ? currentStory.tiptapContent ?? '' : editorRecordMarkdown(currentStory)}
            pendingImages={pendingImages}
            pendingCoverId={pendingCoverId}
            cdnDomain={settings?.cdn_domain}
            isUploading={isUploading}
            uploadProgress={uploadProgress}
            isDraggingOver={isDraggingOver}
            draggedItemId={draggedItemId}
            draggedItemType={draggedItemType}
            dragOverItemId={dragOverItemId}
            openMenuPhotoId={openMenuPhotoId}
            openMenuPendingId={openMenuPendingId}
            t={t}
            notify={notify}
            onAddPhotos={() => setMaterialLibrarySource(token ? 'cloud' : 'local-library')}
            onInsertGalleryMarkdown={handleInsertGalleryMarkdown}
            onOpenPasteUploadSettings={() => setShowPasteUploadSettings(true)}
            onUploadPending={() => setShowUploadSettings(true)}
            onRemovePhoto={handleRemovePhoto}
            onRemovePendingImage={handleRemovePendingImage}
            onSetCover={handleSetCover}
            onSetPendingCover={handleSetPendingCover}
            onSetPhotoDate={handleSetPhotoDate}
            onRetryFailedUploads={handleRetryFailedUploads}
            onPhotoPanelDragOver={handlePhotoPanelDragOver}
            onPhotoPanelDragLeave={handlePhotoPanelDragLeave}
            onPhotoPanelDrop={async (event) => {
              handlePhotoPanelDragLeave(event)
              await handlePhotoPanelDrop(event)
            }}
            onItemDragStart={handleItemDragStart}
            onItemDragEnd={handleItemDragEnd}
            onItemDragOver={handleItemDragOver}
            onItemDragLeave={handleItemDragLeave}
            onItemDrop={handleItemDrop}
            onOpenMenuPhoto={setOpenMenuPhotoId}
            onOpenMenuPending={setOpenMenuPendingId}
          />
           ) : null}
            </CollapsibleSidePane>
          }
          previewOverlay={showPreview && currentStory ? (
            previewMode === 'wechat' ? (
              <ArticlePreviewFloat title={t('admin.preview_wechat')} variant="wechat" onClose={() => setShowPreview(false)} t={t}>
                <WechatPreviewBody
                  title={currentStory.title}
                  editorType={currentStory.editorType}
                  tiptapContent={currentStory.tiptapContent}
                  milkContent={currentStory.milkContent}
                  moContent={currentStory.moContent}
                  photos={currentStory.photos}
                  pendingPhotos={previewPendingPhotos}
                  cdnDomain={settings?.cdn_domain}
                  publishedAt={new Date(currentStory.storyDate || currentStory.createdAt).getTime()}
                />
              </ArticlePreviewFloat>
            ) : (
              <ArticlePreviewFloat title={t('admin.preview_web')} variant="web" onClose={() => setShowPreview(false)} t={t}>
                <StoryPreviewContent
                  story={currentStory}
                  cdnDomain={settings?.cdn_domain}
                  pendingPhotos={previewPendingPhotos}
                  pendingCoverId={pendingCoverId}
                  previewPhotoIndex={previewPhotoIndex}
                  onClose={() => setShowPreview(false)}
                  onPhotoClick={setPreviewPhotoIndex}
                  onPhotoClose={() => setPreviewPhotoIndex(null)}
                  onPrevPhoto={handlePrevPhoto}
                  onNextPhoto={handleNextPhoto}
                  t={t}
                />
              </ArticlePreviewFloat>
            )
          ) : null}

          token={token}
          currentStory={currentStory}
          editorSessionId={editorSessionId}
          editorRevision={editorRevision}
          pendingImages={pendingImages}
          pendingCoverId={pendingCoverId}
          pendingPreviews={pendingPreviews}
          saving={saving}
          saveTitle={token ? undefined : t('admin.save_offline_hint')}
          draftSaved={draftSaved}
          lastSavedAt={lastSavedAt}
          listPaneCollapsed={listPaneCollapsed}
          onToggleListPane={() => onToggleListPane?.()}
          useCustomDate={useCustomDate}
          setUseCustomDate={setUseCustomDate}
          isPhotoPanelCollapsed={isPhotoPanelCollapsed}
          togglePhotoPanelCollapse={togglePhotoPanelCollapse}
          isAiTaskLocked={isAiTaskLocked}
          onAiTaskLockChange={setIsAiTaskLocked}
          settingsCdnDomain={settings?.cdn_domain}
          isUploading={isUploading}
          uploadProgress={uploadProgress}
          isDraggingOver={isDraggingOver}
          draggedItemId={draggedItemId}
          draggedItemType={draggedItemType}
          dragOverItemId={dragOverItemId}
          openMenuPhotoId={openMenuPhotoId}
          openMenuPendingId={openMenuPendingId}
          showPreview={() => { setPreviewMode('web'); setShowPreview(true) }}
          showWechatPreview={() => { setPreviewMode('wechat'); setShowPreview(true) }}
          onClose={requestEditorClose}
          onSave={() => void handleSaveStory()}
          readOnly={readOnly}
          onPublish={onPublish ? handlePublishClick : undefined}
            published={editorPublished}
          publishDisabled={publishDisabled}
          onConvertToMilkdown={handleConvertToMilkdown}
          conversionPendingSave={conversionPendingSave}
          onConversionPendingSave={markConversionPendingSave}
          onPasteFiles={handlePasteFiles}
          onOpenMaterialLibrary={() => setMaterialLibrarySource(token ? 'cloud' : 'local-library')}
          onInsertPhotoMarkdown={handleInsertPhotoMarkdown}
          onInsertPendingPlaceholder={handleInsertPendingPlaceholder}
          onInsertGalleryMarkdown={handleInsertGalleryMarkdown}
          onOpenPasteUploadSettings={() => setShowPasteUploadSettings(true)}
          onRemovePhoto={handleRemovePhoto}
          onRemovePendingImage={handleRemovePendingImage}
          onSetCover={handleSetCover}
          onSetPendingCover={handleSetPendingCover}
          onSetPhotoDate={handleSetPhotoDate}
          onRetryFailedUploads={handleRetryFailedUploads}
          onPhotoPanelDragOver={handlePhotoPanelDragOver}
          onPhotoPanelDragLeave={handlePhotoPanelDragLeave}
          onPhotoPanelDrop={async (event) => {
            handlePhotoPanelDragLeave(event)
            await handlePhotoPanelDrop(event)
          }}
          onItemDragStart={handleItemDragStart}
          onItemDragEnd={handleItemDragEnd}
          onItemDragOver={handleItemDragOver}
          onItemDragLeave={handleItemDragLeave}
          onItemDrop={handleItemDrop}
          onOpenMenuPhoto={setOpenMenuPhotoId}
          onOpenMenuPending={setOpenMenuPendingId}
          editorRef={editorRef}
          t={t}
          notify={notify}
          setCurrentStory={setCurrentStory}
        />
      ) : (
        hideListPane || loading ? <ArticleOpeningState phase={hideListPane ? 'preparing' : 'reading'} t={t} /> : null
      )}
          </div>
          {editFromDraft && <ArticleOpeningState phase="preparing" title={editFromDraft.title} t={t} className="absolute inset-0 z-20" />}
      </main>
      </div>


      {/* 素材库：云端与本地资源库两个入口并存，弹窗内切换。
          云端需连接站点；本地资源库任意时刻可用（离线也能选图）。 */}
      <PhotoLibraryDialog
        source={materialLibrarySource}
        sources={token ? ['cloud', 'local-library'] : ['local-library']}
        onSourceChange={setMaterialLibrarySource}
        existingPhotoIds={currentPhotoIds}
        onClose={() => setMaterialLibrarySource(null)}
        onImportPhotos={handleImportMaterials}
        onImportLocalAssets={(assets) => void handleImportLocalMaterials(assets)}
      />
      <ImageUploadSettingsModal isOpen={showUploadSettings} onClose={() => setShowUploadSettings(false)} onConfirm={handleConfirmUpload} pendingCount={pendingImages.filter((image) => image.status === 'pending' || image.status === 'failed').length} t={t} initialSettings={uploadSettings} currentStoryId={currentStory?.id} />
      <ImageUploadSettingsModal
        isOpen={showPasteUploadSettings}
        onClose={() => {
          setShowPasteUploadSettings(false)
          pendingPasteFilesRef.current = null
        }}
        onConfirm={handleConfirmPasteUpload}
        pendingCount={pendingPasteFilesRef.current?.length || 0}
        t={t}
        initialSettings={pasteUploadSettings}
        confirmLabel={t('admin.save_and_process_pasted_images')}
        currentStoryId={currentStory?.id}
      />
      <SimpleDeleteDialog
        isOpen={!!deleteStoryId}
        title={t('admin.story_delete_title')}
        message={
          deleteStoryId
            ? t('admin.story_delete_named_confirm').replace(
                '{name}',
                stories.find((item) => item.id === deleteStoryId)?.title?.trim() || t('story.untitled'),
              )
            : ''
        }
        onConfirm={confirmDeleteStory}
        onCancel={() => setDeleteStoryId(null)}
        t={t}
      />
      <UnsavedChangesDialog
        isOpen={editorLeaveOpen}
        busy={editorLeaveSaving}
        t={t}
        onSaveAndLeave={() => void handleEditorLeaveSave()}
        onDiscardAndLeave={handleEditorLeaveDiscard}
        onCancel={() => setEditorLeaveOpen(false)}
      />
      <DraftRestoreDialog isOpen={draftRestoreDialog.isOpen} draftTime={draftRestoreDialog.draft?.savedAt || 0} onRestore={handleDraftRestoreWithRevision} onDiscard={handleDraftDiscardWithRevision} onCancel={handleDraftCancel} t={t} />
      {showCoverCropEditor && currentCoverPhoto ? (
        <StoryCoverCropModal
          photo={currentCoverPhoto}
          cdnDomain={settings?.cdn_domain}
          initialCrop={currentCoverCrop}
          onClose={() => setShowCoverCropEditor(false)}
          onApply={handleApplyCoverCrop}
          t={t}
        />
      ) : null}
    </div>
  )
}
import { toArticlePhoto } from '@/lib/api/desktop-library'
