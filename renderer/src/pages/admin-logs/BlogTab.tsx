/**
 * 博客管理（master-detail）：左栏列表 + 右栏编辑器。
 * 选中行即编辑；切换/退出前先落盘草稿（桌面 SQLite/浏览器 IndexedDB 兜底）；
 * 保存后留在编辑态并标记草稿已与云端同步。草稿恢复/删除对话框与自动保存逻辑沿用原实现。
 */
'use client'

import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import type { PhotoDto, BlogDto } from '@/lib/api/types'
import type { Photo } from '@/types/index'
import { createBlogDraftDocumentId, resolveBlogDocumentId, rotateBlogDraftDocumentId } from '@/lib/content/blog-draft-document'
import type { DesktopBlogSaveApi } from '@/lib/content/blog-save'
import { useAuth } from '@/contexts/AuthContext'
import { useOfficialAuth } from '@/contexts/OfficialAuthContext'
import { useCloudService } from '@/store/cloud-service'
import { useDataRevision } from '@/hooks/useDataRevision'
import {
  saveBlogDraftToDB,
  getBlogDraftFromDB,
  type BlogDraftData
} from '@/lib/db/client-db'
import { SimpleDeleteDialog } from '@/components/admin/SimpleDeleteDialog'
import { UnsavedChangesDialog } from '@/components/admin/UnsavedChangesDialog'
import { DraftRestoreDialog } from '@/components/admin/DraftRestoreDialog'
import { BlogListView } from './BlogListView'
import { BlogEditorView, type BlogFormData, type BlogEditorHandle } from './BlogEditorView'
import { BlogPhotoPanel, BLOG_PHOTO_PANEL_COLLAPSED_KEY } from '@/pages/admin-logs/shared/BlogPhotoPanel'
import { PhotoLibraryDialog } from '@/components/zine/PhotoLibraryDialog'
import { EditorEmptyState } from '@/pages/admin-logs/shared/EditorEmptyState'
import { CollapsibleListPane } from '@/pages/admin-logs/shared/CollapsibleListPane'
import { CollapsibleSidePane } from '@/pages/admin-logs/shared/CollapsibleSidePane'
import { useDirtyLeaveGuard, useSaveShortcut } from '@/pages/admin-logs/shared/useDirtyLeaveGuard'
import { useImmersiveMode } from '@/pages/admin-logs/shared/useImmersiveMode'
import { cn } from '@/lib/utils'
import { buildMediaMarkdown, getMilkdownPhotoIds } from '@mo-gallery/milkdown/media'
import { getStoryReferencedPhotoIds } from '@/lib/content/story-rich-content'
import { BookText } from 'lucide-react'

const AUTO_SAVE_DELAY = 2000 // 自动保存防抖延迟（毫秒）

interface BlogTabProps {
  photos: PhotoDto[]
  settings: Record<string, string> | null
  t: (key: string) => string
  notify: (message: string, type?: 'success' | 'error' | 'info') => void
  refreshKey?: number
  createRequestKey?: number
  editBlogFromDraft?: BlogDraftData | null
  editBlogId?: string
  editSource?: 'draft' | 'database'
  onDraftConsumed?: () => void
  /** 编辑器**显式保存**（保存按钮 / Ctrl+S）成功后回调，用于让左栏草稿列表跟上磁盘。 */
  onDraftSaved?: () => void
  /** 编辑器关闭后回调（未连接站点时用于切回草稿页签） */
  onEditorClosed?: () => void
  listPaneCollapsed?: boolean
  onToggleListPane?: () => void
  /** 隐藏自带左栏列表（从草稿页签进入编辑时，左栏由草稿列表提供） */
  hideListPane?: boolean
  /** 当前子页签是否可见（沉浸模式仅在编辑器可见时保持） */
  active?: boolean
  isImmersiveMode: boolean
  setIsImmersiveMode: React.Dispatch<React.SetStateAction<boolean>>
  /** 远端只读浏览（博客页签降级为服务器现状视图）：禁用编辑保存，不再作为编辑入口。 */
  readOnly?: boolean
  /** 发布本地文章到显式目标（本地优先）；未提供时不渲染发布按钮。 */
  onPublish?: (key: string) => void
}

interface DesktopBlogApp extends DesktopBlogSaveApi {
  GetBlogs: () => Promise<BlogDto[]>
  DeleteBlog: (id: string) => Promise<void>
}

import { GetBlogs, CreateBlog, UpdateBlog, DeleteBlog, toArticlePhoto } from '@/lib/api/desktop-library'
import { CreateBlogParams, type BlogDTO } from '@/types/service-models'
import { requireWailsResult } from '@/lib/desktop/wails-contracts'
import { registerUnsavedFlush } from '@/lib/desktop/app-close-guard'
import { detachRemoteRefs, findLocalArticleForRemote, isPublishedOn } from '@/lib/article-sync/index'

function blogEditorType(value: string): BlogDto['editorType'] {
  if (value !== 'milkdown' && value !== 'tiptap') throw new Error(`未知博客编辑器类型: ${value}`)
  return value
}

function normalizeBlog(source: BlogDTO): BlogDto {
  return { ...source, editorType: blogEditorType(source.editorType), contentEditorTypes: source.contentEditorTypes.map(blogEditorType) }
}

function getDesktopBlogApp(): DesktopBlogApp {
  // desktop-library 按云服务分派：MO云 写官网站点文章，自部署走 Wails 绑定。
  return {
    GetBlogs: async () => (await GetBlogs()).map(normalizeBlog),
    DeleteBlog: DeleteBlog,
    CreateBlog: async data => normalizeBlog(await CreateBlog({ ...data, milkContent: data.milkContent ?? undefined }) as unknown as BlogDTO),
    UpdateBlog: async (id, data) => normalizeBlog(await UpdateBlog(id, data) as unknown as BlogDTO),
  }
}

function sameBlogContent(left: BlogFormData, right: BlogFormData) {
  return left.title === right.title && left.editorType === right.editorType &&
    left.milkContent === right.milkContent && left.tiptapContent === right.tiptapContent &&
    JSON.stringify(left.tiptapContentJson ?? null) === JSON.stringify(right.tiptapContentJson ?? null) &&
    [...left.contentEditorTypes].sort().join(',') === [...right.contentEditorTypes].sort().join(',') &&
    left.category === right.category && left.tags === right.tags && left.isPublished === right.isPublished &&
    [...getBlogPhotoIds(left)].sort().join(',') === [...getBlogPhotoIds(right)].sort().join(',')
}

function getBlogPhotoIds(blog: Pick<BlogFormData, 'milkContent' | 'tiptapContent' | 'photoIds'>): string[] {
  if (blog.photoIds) return [...new Set(blog.photoIds)]
  return [...new Set([
    ...getMilkdownPhotoIds(blog.milkContent ?? ''),
    ...getStoryReferencedPhotoIds(blog.tiptapContent ?? ''),
  ])]
}

export function BlogTab({ photos, settings, t, notify, refreshKey, createRequestKey = 0, editBlogFromDraft, editBlogId, editSource = 'draft', onDraftConsumed, onDraftSaved, onEditorClosed, listPaneCollapsed = false, onToggleListPane, hideListPane = false, active = true, isImmersiveMode, setIsImmersiveMode, readOnly = false, onPublish }: BlogTabProps) {
  const { token: siteToken } = useAuth()
  // MO云 模式以官方账号在线作为「已连接」门控（哨兵 token，不作为凭证）。
  const { user: officialUser } = useOfficialAuth()
  const cloudService = useCloudService((state) => state.service)
  const token = cloudService === 'mo' ? (officialUser ? 'mo-session' : null) : siteToken
  // 云身份变化信号：云服务切换 / MO 会话 scope 轮换后驱动博客列表重拉。
  const cloudScopeRevision = useDataRevision('cloud-scope')
  const [blogs, setBlogs] = useState<BlogDto[]>([])
  const [loading, setLoading] = useState(true)
  const [currentBlog, setCurrentBlog] = useState<BlogFormData | null>(null)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const [isAiTaskLocked, setIsAiTaskLocked] = useState(false)
  const [draftDocumentId, setDraftDocumentId] = useState(createBlogDraftDocumentId)
  const [editorSessionId, setEditorSessionId] = useState<string>(createBlogDraftDocumentId)
  const editorSessionRef = useRef<string>(editorSessionId)
  const [writingSessionId, setWritingSessionId] = useState(() => crypto.randomUUID())
  const draftWritesRef = useRef<Promise<void>>(Promise.resolve())
  const draftCloudIdsRef = useRef(new Map<string, string>())
  const handledCreateRequestRef = useRef(0)
  const startEditorSession = useCallback((id: string) => {
    setWritingSessionId(crypto.randomUUID())
    editorSessionRef.current = id
    setEditorSessionId(id)
  }, [])
  const enqueueDraftWrite = useCallback((operation: () => Promise<void>) => {
    const write = draftWritesRef.current.then(operation)
    draftWritesRef.current = write.catch(() => undefined)
    return write
  }, [])

  // 自动保存状态
  const [draftSaved, setDraftSaved] = useState(false)
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null)
  const autoSaveTimerRef = useRef<NodeJS.Timeout | null>(null)
  const handledEditBlogIdRef = useRef<string | null>(null)
  // 记录上次真正加载云端博客列表时的「数据源」标识（token + 云身份版本）。
  const lastLoadKeyRef = useRef<string | null>(null)

  // 记录初始状态，用于脏检查
  const [isDirty, setIsDirty] = useState(false)
  const initialBlogRef = useRef<BlogFormData | null>(null)

  // 删除确认对话框状态
  const [deleteBlogId, setDeleteBlogId] = useState<string | null>(null)

  // 发布状态筛选
  const [statusFilter, setStatusFilter] = useState('')

  // 文档内容修订号：整篇内容被替换（草稿恢复/跳转）时递增，驱动编辑器重挂载
  const [editorRevision, setEditorRevision] = useState(0)

  // 草稿恢复对话框状态
  const [draftRestoreDialog, setDraftRestoreDialog] = useState<{
    isOpen: boolean
    draft: BlogDraftData | null
    blog: BlogDto | null
    isNew: boolean
  }>({ isOpen: false, draft: null, blog: null, isNew: false })

  const editing = currentBlog !== null

  const blogEditorRef = useRef<BlogEditorHandle>(null)
  const [materialLibraryOpen, setMaterialLibraryOpen] = useState(false)
  const [importedPhotos, setImportedPhotos] = useState<PhotoDto[]>([])
  const [isPhotoPanelCollapsed, setIsPhotoPanelCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem(BLOG_PHOTO_PANEL_COLLAPSED_KEY) === 'true'
    } catch {
      return false
    }
  })

  const togglePhotoPanelCollapse = () => {
    setIsPhotoPanelCollapsed((prev) => {
      const next = !prev
      try {
        window.localStorage.setItem(BLOG_PHOTO_PANEL_COLLAPSED_KEY, String(next))
      } catch {
      }
      return next
    })
  }

  const resolvedCdnDomain = settings?.cdn_domain?.trim() || undefined
  const availablePhotos = useMemo(() => {
    const byId = new Map<string, PhotoDto>()
    for (const photo of [...photos, ...importedPhotos, ...(currentBlog?.photos ?? [])]) byId.set(photo.id, photo)
    return byId
  }, [currentBlog?.photos, importedPhotos, photos])
  const currentBlogPhotos = useMemo(
    () => (currentBlog ? getBlogPhotoIds(currentBlog).map((id) => availablePhotos.get(id)).filter((photo): photo is PhotoDto => Boolean(photo)) : []),
    [availablePhotos, currentBlog],
  )

  const handleImportBlogPhotos = useCallback((selected: Photo[]) => {
    const imported = selected.map(toArticlePhoto)
    setImportedPhotos((previous) => {
      const byId = new Map(previous.map((photo) => [photo.id, photo]))
      for (const photo of imported) byId.set(photo.id, photo)
      return [...byId.values()]
    })
    setCurrentBlog((previous) => previous ? {
      ...previous,
      photoIds: [...new Set([...getBlogPhotoIds(previous), ...imported.map((photo) => photo.id)])],
      photos: [...new Map([...(previous.photos ?? []), ...imported].map((photo) => [photo.id, photo])).values()],
    } : previous)
    setMaterialLibraryOpen(false)
  }, [])

  const handleRemoveBlogPhoto = useCallback((photoId: string) => {
    setCurrentBlog((previous) => previous ? {
      ...previous,
      photoIds: getBlogPhotoIds(previous).filter((id) => id !== photoId),
      photos: previous.photos?.filter((photo) => photo.id !== photoId),
    } : previous)
  }, [])

  const handleInsertPhoto = useCallback((photo: PhotoDto) => {
    if (isAiTaskLocked) return
    if (!photo.url) {
      notify(t('common.error'), 'error')
      return
    }
    const markdown = buildMediaMarkdown({
      kind: 'image',
      src: photo.url,
      title: photo.title,
      photoId: photo.id,
    })
    blogEditorRef.current?.insertMarkdown(markdown)
    notify(t('admin.notify_photo_inserted'), 'info')
  }, [isAiTaskLocked, t, notify])

  // 沉浸全屏/Esc 放在稳定的页签层持有：切换文章时编辑器不再重挂载
  // （内容经 contentVersion 原地重置），若放在编辑器内会反复退/进全屏，表现为页面刷新。
  useImmersiveMode(isImmersiveMode, () => setIsImmersiveMode(false))

  useEffect(() => {
    if (!currentBlog || !active) setIsImmersiveMode(false)
  }, [active, currentBlog, setIsImmersiveMode])

  // 离开保护 + Ctrl+S
  useDirtyLeaveGuard(isDirty && editing && !readOnly, editing && !readOnly)

  const fetchBlogs = useCallback(async () => {
    // 未连接站点：博客列表是云端内容，跳过加载（草稿编辑不受影响）
    if (!token) {
      setBlogs([])
      setLoading(false)
      return
    }
    setLoading(true)
    try {
      const data = await getDesktopBlogApp().GetBlogs()
      setBlogs(data || [])
    } catch (error) {
      notify(t('common.error'), 'error')
      console.error('Failed to fetch blogs:', error)
    } finally {
      setLoading(false)
    }
  }, [notify, t, token])

  useEffect(() => {
    // token（自部署站点会话 / MO 哨兵值）与 cloudScope 任一变化都视为「数据源变了」：
    // 切换云服务、官方账号重登轮换 scope 后都要按新源重新加载；
    // 用 loadKey 记住上次真正加载的源，避免仅因 fetchBlogs 闭包身份变化而重拉。
    const loadKey = `${token ?? ''}|${cloudScopeRevision}`
    if (lastLoadKeyRef.current === loadKey) return
    lastLoadKeyRef.current = loadKey
    void fetchBlogs()
  }, [cloudScopeRevision, fetchBlogs, token])

  // 手动刷新（refreshKey 递增）只应在 refreshKey 真正变化时触发一次：
  // fetchBlogs 闭包身份会随云上下文变化（token / cloudScopeRevision）而改变，
  // 若仍以 `refreshKey > 0` 作为条件，用户双击刷新过一次后（refreshKey > 0 长期成立），
  // 切云时本 effect 会与上面的云上下文守卫 effect 在同一 commit 双双触发，列表被请求两次（违反 AC6）。
  // 用 ref 记住已处理的 refreshKey，只在它实际递增时刷新；0 表示从未请求过。
  const handledRefreshKeyRef = useRef(0)
  useEffect(() => {
    const key = refreshKey ?? 0
    if (key <= handledRefreshKeyRef.current) return
    handledRefreshKeyRef.current = key
    void fetchBlogs()
  }, [fetchBlogs, refreshKey])

  // 进入编辑模式时加载草稿
  const loadDraftForBlog = useCallback(async (blogId?: string) => {
    try {
      const draft = await getBlogDraftFromDB(blogId)
      if (draft) {
        setLastSavedAt(draft.savedAt)
        return draft
      }
    } catch (e) {
      console.error('Failed to load blog draft', e)
    }
    return null
  }, [])

  // 保存草稿到本地存储（返回是否成功：关闭应用前的兜底落盘要据此回报失败）
  const saveDraft = useCallback(async (manual = false): Promise<boolean> => {
    if (!currentBlog) return false

    try {
      await enqueueDraftWrite(async () => {
        await saveBlogDraftToDB({
          blogId: draftCloudIdsRef.current.get(editorSessionId) ?? currentBlog.id,
          title: currentBlog.title,
          editorType: currentBlog.editorType,
          contentEditorTypes: currentBlog.contentEditorTypes,
          tiptapContent: currentBlog.tiptapContent,
          tiptapContentJson: currentBlog.tiptapContentJson ?? null,
          milkContent: currentBlog.milkContent ?? null,
          category: currentBlog.category,
          tags: currentBlog.tags,
          isPublished: currentBlog.isPublished,
          photoIds: getBlogPhotoIds(currentBlog),
          photos: currentBlog.photos,
        }, { kind: manual ? 'save' : 'auto', sessionId: writingSessionId })
      })
      setLastSavedAt(Date.now())
      setDraftSaved(true)
      setTimeout(() => setDraftSaved(false), 2000)
      // 落盘成功即刷新脏检查基线（initialBlogRef 表示「磁盘上已有的样子」）。
      // 不刷新的话自动保存完成后仍然算「有未保存改动」，关闭编辑器会白问一次。
      // 这里只记「刚写下去的那份内容」，正在输入的新内容由下面的脏检查 effect
      // 按最新 currentBlog 重算，所以边写边存不会把改动判成已保存。
      initialBlogRef.current = {
        title: currentBlog.title,
        editorType: currentBlog.editorType,
        contentEditorTypes: currentBlog.contentEditorTypes,
        tiptapContent: currentBlog.tiptapContent,
        tiptapContentJson: currentBlog.tiptapContentJson ?? null,
        milkContent: currentBlog.milkContent ?? null,
        category: currentBlog.category,
        tags: currentBlog.tags,
        isPublished: currentBlog.isPublished,
        photoIds: getBlogPhotoIds(currentBlog),
        photos: currentBlog.photos,
      }
      return true
    } catch (e) {
      console.error('Failed to save blog draft', e)
      return false
    }
  }, [currentBlog, editorSessionId, enqueueDraftWrite, writingSessionId])

  // 检查内容是否变更（脏检查）。lastSavedAt 也是依赖：本地自动保存成功后
  // 基线（initialBlogRef）会刷新，但 currentBlog 没变，必须靠这次变化重算一遍，
  // 否则「已保存」之后 isDirty 会一直停在 true 上。
  useEffect(() => {
    if (!currentBlog || !initialBlogRef.current) {
      setIsDirty(false)
      return
    }

    setIsDirty(!sameBlogContent(currentBlog, initialBlogRef.current))
  }, [currentBlog, lastSavedAt])

  // 内容变更时自动保存草稿（仅在有修改时）
  useEffect(() => {
    if (isAiTaskLocked || !currentBlog || !isDirty) return

    // 清除已有定时器
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current)
    }

    // 设置新的自动保存定时器
    autoSaveTimerRef.current = setTimeout(() => {
      saveDraft()
    }, AUTO_SAVE_DELAY)

    return () => {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current)
      }
    }
  }, [currentBlog?.title, currentBlog?.editorType, currentBlog?.tiptapContent, currentBlog?.tiptapContentJson, currentBlog?.milkContent, currentBlog?.category, currentBlog?.tags, currentBlog?.isPublished, currentBlog?.photoIds, saveDraft, isAiTaskLocked, isDirty])

  // 将草稿应用到当前博客
  const applyDraft = useCallback((draft: BlogDraftData, blogId?: string) => {
    const normalized: BlogFormData = {
      id: blogId,
      title: draft.title,
      editorType: draft.editorType,
      contentEditorTypes: draft.contentEditorTypes,
      tiptapContent: draft.tiptapContent,
      tiptapContentJson: draft.tiptapContentJson ?? null,
      milkContent: draft.milkContent ?? null,
      category: draft.category || t('blog.uncategorized'),
      tags: draft.tags || '',
      isPublished: draft.isPublished,
      photoIds: draft.photoIds,
      photos: draft.photos as PhotoDto[] | undefined,
    }
    setCurrentBlog(normalized)
    setLastSavedAt(draft.savedAt)
    // 更新初始引用以匹配恢复的草稿（不视为脏数据）
    initialBlogRef.current = {
      title: normalized.title,
      editorType: normalized.editorType,
      contentEditorTypes: normalized.contentEditorTypes,
      tiptapContent: normalized.tiptapContent,
      tiptapContentJson: normalized.tiptapContentJson,
      milkContent: normalized.milkContent,
      category: normalized.category,
      tags: normalized.tags,
      isPublished: normalized.isPublished,
      photoIds: normalized.photoIds,
      photos: normalized.photos,
    }
    notify(t('admin.restored_from_draft'), 'info')
  }, [t, notify])

  // 草稿恢复对话框 - 确认恢复
  const handleDraftRestore = useCallback(() => {
    setEditorRevision((r) => r + 1)
    if (draftRestoreDialog.draft) {
      applyDraft(draftRestoreDialog.draft, draftRestoreDialog.blog?.id)
    }
    setDraftRestoreDialog({ isOpen: false, draft: null, blog: null, isNew: false })
  }, [draftRestoreDialog, applyDraft])

  // 草稿恢复对话框 - 丢弃草稿
  const handleDraftDiscard = useCallback(() => {
    setEditorRevision((r) => r + 1)
    if (draftRestoreDialog.isNew) {
      setCurrentBlog({
        title: '',
        editorType: 'milkdown',
        contentEditorTypes: ['milkdown'],
        tiptapContent: '',
        tiptapContentJson: null,
        milkContent: '',
        category: t('blog.uncategorized'),
        tags: '',
        isPublished: false,
      })
    } else if (draftRestoreDialog.blog) {
      setCurrentBlog({
        id: draftRestoreDialog.blog.id,
        title: draftRestoreDialog.blog.title,
        editorType: draftRestoreDialog.blog.editorType,
        contentEditorTypes: draftRestoreDialog.blog.contentEditorTypes,
        tiptapContent: draftRestoreDialog.blog.tiptapContent,
        tiptapContentJson: draftRestoreDialog.blog.tiptapContentJson ?? null,
        milkContent: draftRestoreDialog.blog.milkContent ?? null,
        category: draftRestoreDialog.blog.category || t('blog.uncategorized'),
        tags: draftRestoreDialog.blog.tags || '',
        isPublished: draftRestoreDialog.blog.isPublished,
      })
    }
    setLastSavedAt(null)
    setDraftRestoreDialog({ isOpen: false, draft: null, blog: null, isNew: false })
  }, [draftRestoreDialog, t])

  // 草稿恢复对话框 - 取消（关闭不操作，回到空选择态）
  const handleDraftCancel = useCallback(() => {
    setDraftRestoreDialog({ isOpen: false, draft: null, blog: null, isNew: false })
    setCurrentBlog(null)
  }, [])

  // 切换选中前先落盘当前草稿（毫秒级，无感）
  const flushCurrentDraft = useCallback(() => {
    if (currentBlog && isDirty) {
      void saveDraft()
    }
  }, [currentBlog, isDirty, saveDraft])

  const handleCreateBlog = useCallback(async () => {
    startEditorSession(createBlogDraftDocumentId())
    setDraftDocumentId(rotateBlogDraftDocumentId)
    flushCurrentDraft()
    // 设置脏检查的初始状态
    initialBlogRef.current = {
      title: '',
      editorType: 'milkdown',
      contentEditorTypes: ['milkdown'],
      tiptapContent: '',
      tiptapContentJson: null,
      milkContent: '',
      category: t('blog.uncategorized'),
      tags: '',
      isPublished: false,
    }

    // 检查是否存在新博客的草稿
    const draft = await loadDraftForBlog(undefined)
    if (draft && !draft.cloudSynced && (draft.title || draft.milkContent || draft.tiptapContent)) {
      // 弹出对话框询问用户是否恢复草稿
      setCurrentBlog({
        title: '',
        editorType: 'milkdown',
        contentEditorTypes: ['milkdown'],
        tiptapContent: '',
        tiptapContentJson: null,
        milkContent: '',
        category: t('blog.uncategorized'),
        tags: '',
        isPublished: false,
      })
      setDraftRestoreDialog({ isOpen: true, draft, blog: null, isNew: true })
      return
    }

    setCurrentBlog({
      title: '',
      editorType: 'milkdown',
      contentEditorTypes: ['milkdown'],
      tiptapContent: '',
      tiptapContentJson: null,
      milkContent: '',
      category: t('blog.uncategorized'),
      tags: '',
      isPublished: false,
    })
  }, [flushCurrentDraft, loadDraftForBlog, startEditorSession, t])

  useEffect(() => {
    if (createRequestKey > 0 && handledCreateRequestRef.current !== createRequestKey) {
      handledCreateRequestRef.current = createRequestKey
      void handleCreateBlog()
    }
  }, [createRequestKey, handleCreateBlog])

  const handleEditBlog = async (blog: BlogDto) => {
    startEditorSession(blog.id)
    flushCurrentDraft()
    // 设置脏检查的初始状态
    initialBlogRef.current = {
      title: blog.title,
      editorType: blog.editorType,
      contentEditorTypes: blog.contentEditorTypes,
      tiptapContent: blog.tiptapContent,
      tiptapContentJson: blog.tiptapContentJson ?? null,
      milkContent: blog.milkContent ?? null,
      category: blog.category || t('blog.uncategorized'),
      tags: blog.tags || '',
      isPublished: blog.isPublished,
    }

    // 检查是否存在该博客的草稿
    const draft = await loadDraftForBlog(blog.id)
    if (draft && !draft.cloudSynced && draft.savedAt > new Date(blog.updatedAt).getTime()) {
      // 草稿比已保存版本更新，弹出对话框
      setCurrentBlog({
        id: blog.id,
        title: blog.title,
        editorType: blog.editorType,
        contentEditorTypes: blog.contentEditorTypes,
        tiptapContent: blog.tiptapContent,
        tiptapContentJson: blog.tiptapContentJson ?? null,
        milkContent: blog.milkContent ?? null,
        category: blog.category || t('blog.uncategorized'),
        tags: blog.tags || '',
        isPublished: blog.isPublished,
      })
      setDraftRestoreDialog({ isOpen: true, draft, blog, isNew: false })
      return
    }

    setCurrentBlog({
      id: blog.id,
      title: blog.title,
      editorType: blog.editorType,
      contentEditorTypes: blog.contentEditorTypes,
      tiptapContent: blog.tiptapContent,
      tiptapContentJson: blog.tiptapContentJson ?? null,
      milkContent: blog.milkContent ?? null,
      category: blog.category || t('blog.uncategorized'),
      tags: blog.tags || '',
      isPublished: blog.isPublished,
    })
    setLastSavedAt(null)
  }

  useEffect(() => {
    if (!editBlogId) {
      handledEditBlogIdRef.current = null
      return
    }
    const editRequestKey = `${editBlogId}:${editSource}`
    if (handledEditBlogIdRef.current === editRequestKey) return
    const blog = blogs.find((item) => item.id === editBlogId)
    if (!blog) return

    handledEditBlogIdRef.current = editRequestKey
    startEditorSession(blog.id)
    if (editSource === 'database') {
      initialBlogRef.current = {
        title: blog.title,
        editorType: blog.editorType,
        contentEditorTypes: blog.contentEditorTypes,
        tiptapContent: blog.tiptapContent,
        tiptapContentJson: blog.tiptapContentJson ?? null,
        milkContent: blog.milkContent ?? null,
        category: blog.category || t('blog.uncategorized'),
        tags: blog.tags || '',
        isPublished: blog.isPublished,
      }
      setCurrentBlog({ ...initialBlogRef.current, id: blog.id })
      setLastSavedAt(null)
      return
    }

    void loadDraftForBlog(blog.id).then((draft) => {
      if (draft) {
        applyDraft(draft, blog.id)
        return
      }
      initialBlogRef.current = {
        title: blog.title,
        editorType: blog.editorType,
        contentEditorTypes: blog.contentEditorTypes,
        tiptapContent: blog.tiptapContent,
        tiptapContentJson: blog.tiptapContentJson ?? null,
        milkContent: blog.milkContent ?? null,
        category: blog.category || t('blog.uncategorized'),
        tags: blog.tags || '',
        isPublished: blog.isPublished,
      }
      setCurrentBlog({ ...initialBlogRef.current, id: blog.id })
      setLastSavedAt(null)
    })
  }, [applyDraft, blogs, editBlogId, editSource, loadDraftForBlog, startEditorSession, t])

  const confirmDeleteBlog = async () => {
    if (!deleteBlogId) return
    try {
      await getDesktopBlogApp().DeleteBlog(deleteBlogId)
      // 云端删掉了、本机那篇文章还在：摘掉它的 site 基线（理由同 StoriesTab）
      const local = await findLocalArticleForRemote('site', 'blog', deleteBlogId)
      if (local) await detachRemoteRefs(local.key, ['site'])
      // 若删除的是当前编辑中的文章，回到空选择态
      if (currentBlog?.id === deleteBlogId) {
        setCurrentBlog(null)
        setLastSavedAt(null)
        initialBlogRef.current = null
        // 删除当前编辑项即退出编辑，自动展开左栏
        if (listPaneCollapsed) onToggleListPane?.()
      }
      await fetchBlogs()
      notify(t('admin.notify_log_deleted'))
    } catch (error) {
      notify(t('common.error'), 'error')
      console.error('Failed to delete blog:', error)
    } finally {
      setDeleteBlogId(null)
    }
  }

  // 本地优先（R1 / AC2）：编辑器「保存」只写本地文章，不再产生远端写请求 ——
  // 远端只在点「发布」（Escort 显式目标 + 可见性）时写。未连接站点也能保存。
  const handleSaveBlog = async () => {
    if (savingRef.current || isAiTaskLocked || !currentBlog) return
    if (!currentBlog.title.trim()) {
      notify(t('blog.enter_title'), 'error')
      return
    }
    if (currentBlog.editorType !== 'milkdown' || !currentBlog.contentEditorTypes.includes('milkdown')) {
      notify('请先选择或转换 Milkdown 内容。', 'info')
      return
    }

    // 与叙事编辑器同口径：未上传的图片不拦保存 —— 占位卡与待传项都随草稿原样落盘，
    // 「编辑时怎么显示就怎么存」。要求图片已就绪的是发布（见 lib/article-sync/publish.ts）。

    savingRef.current = true
    setSaving(true)
    try {
      const saved = await saveDraft(true)
      notify(saved ? t('admin.notify_log_saved') : t('common.error'), saved ? 'success' : 'error')
      // 落盘成功才通知左栏重载：列表卡片拿的是快照，不重载就还是保存前的标题 / 时间
      if (saved) onDraftSaved?.()
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  useSaveShortcut(() => handleSaveBlog(), !readOnly && editing && !saving && !isAiTaskLocked)

  // 真正退出编辑器：清空当前博客与编辑会话（保存与否由调用方决定）。
  const closeEditorNow = useCallback(() => {
    startEditorSession(createBlogDraftDocumentId())
    setCurrentBlog(null)
    setLastSavedAt(null)
    initialBlogRef.current = null
    setIsDirty(false)
    // 退出编辑时自动展开左栏列表（编辑态可能已收起）
    if (listPaneCollapsed) onToggleListPane?.()
    onEditorClosed?.()
  }, [listPaneCollapsed, onEditorClosed, onToggleListPane, startEditorSession])

  // 有未保存修改时退出编辑器要先问一句：和叙事编辑器同一套确认，避免改动悄悄丢掉。
  const [blogLeaveOpen, setBlogLeaveOpen] = useState(false)
  const [blogLeaveSaving, setBlogLeaveSaving] = useState(false)

  const handleCloseEditor = useCallback(() => {
    if (!isDirty) {
      closeEditorNow()
      return
    }
    setBlogLeaveOpen(true)
  }, [closeEditorNow, isDirty])

  const handleBlogLeaveSave = useCallback(async () => {
    setBlogLeaveSaving(true)
    try {
      const saved = await saveDraft(true)
      if (!saved) {
        // 保存没成功就不走：留在这里内容还在，走了才真没了。
        notify(t('admin.app_close_failed_title'), 'error')
        return
      }
      setBlogLeaveOpen(false)
      closeEditorNow()
    } finally {
      setBlogLeaveSaving(false)
    }
  }, [closeEditorNow, notify, saveDraft, t])

  const handleBlogLeaveDiscard = useCallback(() => {
    setBlogLeaveOpen(false)
    closeEditorNow()
  }, [closeEditorNow])

  // 关闭应用 / 切页签时的兜底落盘：注册回调只跑一次，所以经 ref 拿最新状态，避免闭包过期。
  const blogGuardRef = useRef<{ dirty: boolean; save: () => Promise<boolean> }>({
    dirty: false,
    save: async () => false,
  })
  blogGuardRef.current = {
    dirty: isDirty && editing,
    save: saveDraft,
  }

  useEffect(
    () =>
      registerUnsavedFlush(async () => {
        const { dirty, save } = blogGuardRef.current
        if (!dirty) return { hadChanges: false, failed: false }
        const saved = await save()
        return { hadChanges: true, failed: !saved }
      }),
    [],
  )

  // BlogTab 卸载（切页签 / 换路由）时把还没落盘的改动补存一次。
  useEffect(
    () => () => {
      const { dirty, save } = blogGuardRef.current
      if (dirty) void save()
    },
    [],
  )

  const handleBlogChange = useCallback((patch: Partial<BlogFormData>) => {
    setCurrentBlog((prev) => (prev ? { ...prev, ...patch } : prev))
  }, [])

  // 从草稿页签跳转并应用博客草稿（对齐叙事 editFromDraft 流程）
  useEffect(() => {
    if (!editBlogFromDraft) return
    setEditorRevision((r) => r + 1)

    queueMicrotask(() => {
      startEditorSession(editBlogFromDraft.id)
      const normalized: BlogFormData = {
        id: editBlogFromDraft.blogId,
        title: editBlogFromDraft.title,
        editorType: editBlogFromDraft.editorType,
        contentEditorTypes: editBlogFromDraft.contentEditorTypes,
        tiptapContent: editBlogFromDraft.tiptapContent,
        tiptapContentJson: editBlogFromDraft.tiptapContentJson ?? null,
        milkContent: editBlogFromDraft.milkContent ?? null,
        category: editBlogFromDraft.category || t('blog.uncategorized'),
        tags: editBlogFromDraft.tags || '',
        isPublished: editBlogFromDraft.isPublished,
      }
      initialBlogRef.current = {
        title: normalized.title,
        editorType: normalized.editorType,
        contentEditorTypes: normalized.contentEditorTypes,
        tiptapContent: normalized.tiptapContent,
        tiptapContentJson: normalized.tiptapContentJson,
        milkContent: normalized.milkContent,
        category: normalized.category,
        tags: normalized.tags,
        isPublished: normalized.isPublished,
      }
      setCurrentBlog(normalized)
      setLastSavedAt(editBlogFromDraft.savedAt)
      notify(t('admin.restored_from_draft'), 'info')
      onDraftConsumed?.()
    })
  }, [editBlogFromDraft, notify, onDraftConsumed, startEditorSession, t])

  const blogDocumentId = resolveBlogDocumentId(currentBlog?.id, draftDocumentId)

  // 发布目标键：本地文章存储的键（与 client-db 的 blog 草稿键同口径），
  // 供 article-sync 在本地文章里查 remoteRefs / 写回基线。R4 起博客页签只读浏览，
  // 编辑统一从「本地」页签进入（editBlogFromDraft 携带本地草稿键）。
  const publishKey = editBlogFromDraft?.id
    ?? (currentBlog?.id ? `blog_draft_${currentBlog.id}` : 'blog_draft_new')

  const publishDisabled = readOnly || !onPublish || !currentBlog || !currentBlog.title.trim()
  /** 顶栏状态徽章用的真实公开状态，口径与叙事一致（见 StoriesTab 的同名变量）。 */
  const editorPublished = editBlogFromDraft
    ? isPublishedOn(editBlogFromDraft, 'site') || isPublishedOn(editBlogFromDraft, 'mo')
    : currentBlog?.isPublished ?? false

  // publish 从本地磁盘读取正文，必须先落盘再发布，否则会发出尚未保存的旧版本。
  const handlePublishClick = useCallback(() => {
    if (!onPublish) return
    const key = publishKey
    void (async () => {
      if (isDirty) await saveDraft()
      onPublish(key)
    })()
  }, [isDirty, onPublish, publishKey, saveDraft])

  return (
    // 沉浸模式是整屏布局（无遮罩、无开关语义），不是弹窗外壳，故保留 fixed inset-0 而不作 Dialog 处理
    <div className={cn('flex h-full min-h-0 overflow-hidden', isImmersiveMode ? 'fixed inset-0 z-[45] h-dvh w-screen gap-3 bg-background p-3 sm:p-4' : 'gap-5')}>
      {/* 左栏：博客列表（可折叠；从草稿进入编辑时隐藏，左栏由草稿列表提供）。
          只有右侧开着编辑器才允许折叠 —— 列表态右侧是空态，收成窄栏就没东西可点了。 */}
      {hideListPane ? null : (
      <CollapsibleListPane
        collapsed={listPaneCollapsed && !!currentBlog}
        onToggle={() => onToggleListPane?.()}
        t={t}
        showCollapsedRail={!currentBlog}
      >
        <BlogListView
          blogs={blogs}
          loading={loading}
          statusFilter={statusFilter}
          onStatusFilterChange={setStatusFilter}
          selectedBlogId={currentBlog?.id}
          onCreateBlog={() => void handleCreateBlog()}
          onSelectBlog={(blog) => void handleEditBlog(blog)}
          onRequestDelete={setDeleteBlogId}
          onRefresh={() => void fetchBlogs()}
          t={t}
          readOnly={readOnly}
        />
      </CollapsibleListPane>
      )}

      {/* 右栏：编辑器 + 素材库（无间隙） */}
      <div className={cn('flex min-w-0 flex-1 overflow-hidden', currentBlog && 'gap-0')}>
        <main className={cn('min-w-0 overflow-hidden', currentBlog ? 'flex-1' : 'flex-1')}>
          {currentBlog ? (
          <BlogEditorView
            ref={blogEditorRef}
            blog={currentBlog}
            materialPhotos={currentBlogPhotos}
            onChange={handleBlogChange}
            editorRevision={editorRevision}
            editorSessionId={editorSessionId}
            saving={saving}
            draftSaved={draftSaved}
            lastSavedAt={lastSavedAt}
            isAiTaskLocked={isAiTaskLocked}
            onAiTaskLockChange={setIsAiTaskLocked}
            onSave={() => void handleSaveBlog()}
            onClose={handleCloseEditor}
            token={token}
            documentId={blogDocumentId}
            t={t}
            notify={notify}
            listPaneCollapsed={listPaneCollapsed}
            onToggleListPane={() => onToggleListPane?.()}
            isPhotoPanelCollapsed={isPhotoPanelCollapsed}
            togglePhotoPanelCollapse={togglePhotoPanelCollapse}
            sidePanel={
              <CollapsibleSidePane
                open={!isPhotoPanelCollapsed && !readOnly}
                className="-ml-px"
                innerClassName="w-[340px] xl:w-[390px]"
              >
                <BlogPhotoPanel
                  photos={currentBlogPhotos}
                  editorContent={currentBlog.editorType === 'milkdown' ? currentBlog.milkContent ?? '' : currentBlog.tiptapContent}
                  cdnDomain={resolvedCdnDomain}
                  onAddPhotos={() => setMaterialLibraryOpen(true)}
                  onInsertPhoto={handleInsertPhoto}
                  onRemovePhoto={handleRemoveBlogPhoto}
                  disabled={isAiTaskLocked}
                  notify={notify}
                  t={t}
                />
              </CollapsibleSidePane>
            }
            isImmersiveMode={isImmersiveMode}
            setIsImmersiveMode={setIsImmersiveMode}
            readOnly={readOnly}
            onPublish={onPublish ? handlePublishClick : undefined}
              published={editorPublished}
            publishDisabled={publishDisabled}
          />
        ) : (
          <EditorEmptyState
            icon={BookText}
            title={t('ui.no_blog')}
            hint={t('admin.select_article_hint')}
            actionLabel={t('ui.create_blog')}
            onAction={() => void handleCreateBlog()}
          />
        )}
      </main>

      </div>

      <SimpleDeleteDialog
        isOpen={!!deleteBlogId}
        title={t('admin.blog_delete_title')}
        message={
          deleteBlogId
            ? t('admin.blog_delete_named_confirm').replace(
                '{name}',
                blogs.find((item) => item.id === deleteBlogId)?.title?.trim() || t('admin.untitled'),
              )
            : ''
        }
        onConfirm={confirmDeleteBlog}
        onCancel={() => setDeleteBlogId(null)}
        t={t}
      />
      <UnsavedChangesDialog
        isOpen={blogLeaveOpen}
        busy={blogLeaveSaving}
        t={t}
        onSaveAndLeave={() => void handleBlogLeaveSave()}
        onDiscardAndLeave={handleBlogLeaveDiscard}
        onCancel={() => setBlogLeaveOpen(false)}
      />
      <DraftRestoreDialog
        isOpen={draftRestoreDialog.isOpen}
        draftTime={draftRestoreDialog.draft?.savedAt || 0}
        onRestore={handleDraftRestore}
        onDiscard={handleDraftDiscard}
        onCancel={handleDraftCancel}
        t={t}
      />
      <PhotoLibraryDialog
        source={materialLibraryOpen ? (token ? 'cloud' : 'local-library') : null}
        sources={token ? ['cloud', 'local-library'] : ['local-library']}
        existingPhotoIds={currentBlog ? getBlogPhotoIds(currentBlog) : []}
        onImportPhotos={handleImportBlogPhotos}
        onImportLocalAssets={(assets) => {
          const localPhotos: PhotoDto[] = assets.map((asset) => ({
            id: asset.id,
            title: asset.displayTitle || asset.fileName,
            url: asset.originalUrl,
            thumbnailUrl: asset.thumbnailUrl || asset.previewUrl,
            width: asset.width,
            height: asset.height,
            tags: '',
            isFeatured: false,
            createdAt: new Date(asset.modifiedAtNs / 1_000_000).toISOString(),
          }))
          setImportedPhotos((previous) => {
            const byId = new Map(previous.map((photo) => [photo.id, photo]))
            for (const photo of localPhotos) byId.set(photo.id, photo)
            return [...byId.values()]
          })
          setCurrentBlog((previous) => previous ? {
            ...previous,
            photoIds: [...new Set([...getBlogPhotoIds(previous), ...localPhotos.map((photo) => photo.id)])],
            photos: [...new Map([...(previous.photos ?? []), ...localPhotos].map((photo) => [photo.id, photo])).values()],
          } : previous)
          setMaterialLibraryOpen(false)
        }}
        onClose={() => setMaterialLibraryOpen(false)}
      />
    </div>
  )
}
