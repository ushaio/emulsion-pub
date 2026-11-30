'use client'

import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from 'react'
import { toast } from 'sonner'
import { Browser } from '@wailsio/runtime'
import { getEditorContent } from '@mo-gallery/api-client/editor-content'
import {
  ArrowDownUp,
  BookOpen,
  BookText,
  ChevronRight,
  Cloud,
  CloudAlert,
  CloudOff,
  CloudUpload,
  Edit3,
  ExternalLink,
  Eye,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Lock,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Trash2,
  UploadCloud,
  X,
  type LucideIcon,
} from 'lucide-react'
import { AdminLoading } from '@/components/admin/AdminLoading'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { CollapseRegion } from '@/components/ui/CollapseRegion'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import type { PhotoDto } from '@/lib/api'
import { useLocalArticleFolders, type LocalArticleFolder } from '@/store/local-article-folders'
import { cn } from '@/lib/utils'
import {
  hasLocalChangesOn,
  publishKindForKey,
  remoteRefsOf,
  type RemoteRefs,
  type RemoteTarget,
} from '@/lib/article-sync/index'
import type { BlogDraftData, StoryDraftData, StoryEditorDraftData } from '@/lib/db/client-db'
import { publishedArticleLinks, type ArticlePublicLink, type ArticlePublicSites } from '@/lib/article-sync/public-links'
import { DraftArticleHoverPreview, type DraftArticleHoverPreviewHandle } from './DraftArticleHoverPreview'
import { getDraftStoryCover } from './draft-cover'
import './draft-sidebar.css'

/**
 * 叙事上传草稿（含待上传图片的本地预览 URL）。
 * `file` 可缺：本地资源库来源的待传项没有字节（上传时由 Go 按 assetId 读盘）。
 */
export interface LocalStoryDraft extends Omit<StoryDraftData, 'files'> {
  files: { id: string; file?: File; preview: string }[]
}

type LocalDraftSortKey = 'savedAt' | 'createdAt' | 'storyDate' | 'title' | 'custom'
type LocalDraftSortDir = 'asc' | 'desc'

interface LocalDraftSortPref {
  key: LocalDraftSortKey
  dir: LocalDraftSortDir
}

const SORT_PREF_KEY = 'mo-gallery:journal:local-sort'
/**
 * 自定义顺序：`{ 父节点: [token…] }`。父节点是文件夹 id，根目录用空串；
 * token 是文章 key 或 `folder:<id>`（文件夹也参与同一层的先后）。只存在本机，
 * 与逻辑文件夹（localStorage）同属「渲染层自己的组织方式」，不动磁盘草稿。
 */
const ORDER_KEY = 'mo-gallery:journal:local-order'
type LocalDraftOrderMap = Record<string, string[]>

/**
 * 单个文件夹自己的排序（`{ 文件夹 id: 排序字段 }`）。没登记的层级跟随工具栏里的全局排序，
 * 所以右键某个文件夹把它单独切成「自定义顺序」时，其他文件夹不受影响。
 */
const FOLDER_SORT_KEY = 'mo-gallery:journal:local-folder-sort'
type LocalFolderSortMap = Record<string, LocalDraftSortKey>

const ARTICLE_DRAG_TYPE = 'application/x-emulsion-article'
const FOLDER_DRAG_TYPE = 'application/x-emulsion-article-folder'
const ROOT_DROP_TARGET = 'article-root'

function readSortPref(): LocalDraftSortPref {
  try {
    const raw = window.localStorage.getItem(SORT_PREF_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LocalDraftSortPref>
      const key: LocalDraftSortKey = parsed.key === 'title'
        ? 'title'
        : parsed.key === 'createdAt'
          ? 'createdAt'
          : parsed.key === 'storyDate'
            ? 'storyDate'
            : parsed.key === 'custom'
              ? 'custom'
              : 'savedAt'
      return { key, dir: parsed.dir === 'asc' ? 'asc' : 'desc' }
    }
  } catch {
    // ignore quota / privacy mode errors
  }
  return { key: 'savedAt', dir: 'desc' }
}

function readOrderMap(): LocalDraftOrderMap {
  try {
    const raw = window.localStorage.getItem(ORDER_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const result: LocalDraftOrderMap = {}
    for (const [parent, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(value)) result[parent] = value.filter((item): item is string => typeof item === 'string')
    }
    return result
  } catch {
    // ignore quota / privacy mode errors
  }
  return {}
}

/** 文件夹在自定义顺序里也占一格，用前缀和文章 key 区分开。 */
const folderOrderToken = (id: string) => `folder:${id}`
/** 根目录没有 id，用空串当父节点键。 */
const orderParentKey = (parentId?: string) => parentId ?? ''

function readFolderSortMap(): LocalFolderSortMap {
  try {
    const raw = window.localStorage.getItem(FOLDER_SORT_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const result: LocalFolderSortMap = {}
    for (const [folderId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (value === 'savedAt' || value === 'createdAt' || value === 'storyDate' || value === 'title' || value === 'custom') {
        result[folderId] = value
      }
    }
    return result
  } catch {
    // ignore quota / privacy mode errors
  }
  return {}
}

/**
 * 本地文章的创建日期：只有叙事编辑草稿带 createdAt；快速叙事稿与博客草稿只记录 savedAt，故回落到它。
 */
function localCreatedAt(createdAt: string | undefined | null, savedAt: number): number {
  const parsed = createdAt ? Date.parse(createdAt) : NaN
  return Number.isFinite(parsed) ? parsed : savedAt
}

/**
 * 本地文章的叙事日期：编辑器里可以单独填一个更早的拍摄日，保存草稿时随 `storyDate` 落盘。
 * 老草稿没有这个字段（以及快速叙事稿 / 博客草稿本就没有叙事日期），回落到创建日期。
 */
function localStoryDate(storyDate: string | undefined | null, createdAt: number): number {
  const parsed = storyDate ? Date.parse(storyDate) : NaN
  return Number.isFinite(parsed) ? parsed : createdAt
}

type LocalDraftStatusTone = 'local' | 'synced' | 'published' | 'invisible' | 'conflict' | 'modified' | 'readonly'

/**
 * 行状态图标：标题右侧一个小云图标 + 语义色，完整文字放 Tooltip / aria-label。
 * 已发布用绿、不可见用琥珀（与 Web / 官网详情页的不可见标签同色系），改用工具类而非硬编码 hex。
 */
const LOCAL_DRAFT_STATUS_ICON: Record<LocalDraftStatusTone, { icon: LucideIcon; className: string }> = {
  local: { icon: CloudOff, className: 'text-muted-foreground' },
  synced: { icon: Cloud, className: 'text-muted-foreground' },
  published: { icon: Cloud, className: 'text-emerald-600 dark:text-emerald-400' },
  invisible: { icon: Cloud, className: 'text-amber-600 dark:text-amber-400' },
  conflict: { icon: CloudAlert, className: 'text-destructive' },
  modified: { icon: CloudUpload, className: 'text-primary' },
  readonly: { icon: Lock, className: 'text-muted-foreground' },
}

/**
 * 「本地」tab 的行状态（R4）：从 remoteRefs 派生，冲突优先于发布状态。
 * 冲突状态由 `conflictKeys`（article-sync store 的待裁决队列）决定，其余来自本地
 * 文章的每目标基线 —— 不在这里做任何远端请求。
 *
 * 已推到远端但 `isPublished === false` 的文章（发布时选了「不可见」）不再笼统
 * 显示成「已缓存」：它确实已经在线上，只是访客看不到 —— 两个目标的可见性可能不同，
 * 因此逐个目标分别标「已发布·X」或「不可见·X」。
 *
 * 已发布且本地保存时间晚于该目标基线（`hasLocalChangesOn`）时标为「本地有改动」，
 * 提示需要再次发布；判断规则与冲突检测的 localChanged 同源。
 */
function deriveStatus(
  draft: unknown,
  refs: RemoteRefs,
  isConflict: boolean,
  t: (key: string) => string,
): { label: string; tone: LocalDraftStatusTone } {
  if (isConflict) return { label: t('admin.articleSync.status_conflict'), tone: 'conflict' }
  const targets = Object.keys(refs) as RemoteTarget[]
  const modifiedTargets = targets.filter((target) => refs[target] && hasLocalChangesOn(draft, target))
  if (modifiedTargets.length > 0) {
    const label = [
      ...targets.map((target) => {
        const ref = refs[target]
        if (!ref) return null
        if (target === 'mo') return ref.isPublished ? t('admin.articleSync.status_published_mo') : t('admin.articleSync.status_invisible_mo')
        return ref.isPublished ? t('admin.articleSync.status_published_site') : t('admin.articleSync.status_invisible_site')
      }).filter(Boolean),
      t('admin.articleSync.local_modified'),
    ].join(' · ')
    return { label, tone: 'modified' }
  }
  const publishedTargets = targets.filter((target) => refs[target]?.isPublished)
  const invisibleTargets = targets.filter((target) => refs[target] && !refs[target]?.isPublished)
  if (publishedTargets.length > 0 || invisibleTargets.length > 0) {
    const label = [
      ...publishedTargets.map((target) => target === 'mo' ? t('admin.articleSync.status_published_mo') : t('admin.articleSync.status_published_site')),
      ...invisibleTargets.map((target) => target === 'mo' ? t('admin.articleSync.status_invisible_mo') : t('admin.articleSync.status_invisible_site')),
    ].join(' · ')
    return { label, tone: publishedTargets.length > 0 ? 'published' : 'invisible' }
  }
  const cachedTargets = targets.filter((target) => refs[target])
  if (cachedTargets.length > 0) return { label: t('admin.articleSync.status_cached'), tone: 'synced' }
  return { label: t('admin.articleSync.status_local'), tone: 'local' }
}

interface LocalDraftRow {
  key: string
  title: string
  icon: LucideIcon
  /** 行状态（仅本地 / 已同步 / 已发布·X / 不可见·X / 本地有改动 / 冲突 / 只读），渲染成标题旁的小图标。 */
  status?: { label: string; tone: LocalDraftStatusTone }
  /** 只读行（叙事上传草稿）不可进入编辑器 */
  openable: boolean
  onOpen?: () => void
  onDelete: () => void
  /** 发布入口（右键菜单；本地优先：把本地文章显式发到站点 / MO 云）。 */
  onPublish?: () => void
  publicLinks: ArticlePublicLink[]
  time: number
  /** 创建日期（毫秒）。叙事编辑草稿取 createdAt，其余本地稿回落 savedAt。 */
  createdAt: number
  /** 叙事日期（毫秒）。取草稿里单独保存的 storyDate，老草稿回落创建日期。 */
  storyDate: number
  photoCount: number
  coverUrl?: string
  coverStyle?: CSSProperties
}

interface DraftListViewProps {
  storyDraft: LocalStoryDraft | null
  storyEditorDrafts: StoryEditorDraftData[]
  blogDrafts: BlogDraftData[]
  /** 叙事编辑草稿的待上传封面图 object URL（draftId → url） */
  storyEditorCovers: Record<string, string>
  photos: PhotoDto[]
  cdnDomain?: string
  loading: boolean
  selectedDraftId?: string | null
  onOpenStoryEditor: (draft: StoryEditorDraftData) => void
  onOpenBlog: (draft: BlogDraftData) => void
  onDeleteStoryDraft: () => void
  onDeleteStoryEditorDraft: (id: string) => void
  onDeleteBlogDraft: (blogId?: string) => void
  /** 在系统文件管理器里定位这篇文章的文件夹（本地文件化存储后，一篇文章就是一个目录） */
  onRevealInFolder?: (key: string) => void
  onCreateStory: () => void
  onCreateBlog: () => void
  /** 发布入口（右键菜单「发布」，打开发布确认弹窗）。 */
  onPublish?: (key: string) => void
  publicSites?: ArticlePublicSites
  /** 存在待裁决冲突的本地文章键（article-sync store）。 */
  conflictKeys?: string[]
  boardActive: boolean
  timelineActive: boolean
  t: (key: string) => string
}

export function DraftListView({
  storyDraft,
  storyEditorDrafts,
  blogDrafts,
  storyEditorCovers,
  photos,
  cdnDomain,
  loading,
  selectedDraftId,
  onOpenStoryEditor,
  onOpenBlog,
  onDeleteStoryDraft,
  onDeleteStoryEditorDraft,
  onDeleteBlogDraft,
  onRevealInFolder,
  onCreateStory,
  onCreateBlog,
  onPublish,
  publicSites,
  conflictKeys,
  boardActive,
  timelineActive,
  t,
}: DraftListViewProps) {
  const conflictSet = useMemo(() => new Set(conflictKeys ?? []), [conflictKeys])
  const [searchQuery, setSearchQuery] = useState('')
  const [typeFilter, setTypeFilter] = useState('')
  const [sort, setSort] = useState<LocalDraftSortPref>(readSortPref)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const sectionId = useId()
  // 文件夹默认收起：这里记的是「被用户展开过的」，不是反过来的收起列表。
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set())
  const [draggingKey, setDraggingKey] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  // 自定义顺序下拖到某篇文章的上/下半边：只影响一条插入指示线，不改变鼠标形状。
  const [dropPosition, setDropPosition] = useState<{ key: string; edge: 'before' | 'after' } | null>(null)
  const [orderMap, setOrderMap] = useState<LocalDraftOrderMap>(readOrderMap)
  // 单个文件夹的排序覆盖（右键菜单里设置）；没登记的层级跟随工具栏里的全局排序。
  const [folderSortMap, setFolderSortMap] = useState<LocalFolderSortMap>(readFolderSortMap)
  const previewRef = useRef<DraftArticleHoverPreviewHandle | null>(null)
  const draggedArticle = useRef<string | null>(null)
  const draggedFolder = useRef<string | null>(null)
  const [draggingFolderId, setDraggingFolderId] = useState<string | null>(null)
  const suppressOpen = useRef(false)

  // ── 逻辑文件夹（只存在于 localStorage，不映射磁盘目录）────────────────────
  const folders = useLocalArticleFolders((state) => state.folders)
  const assignments = useLocalArticleFolders((state) => state.assignments)
  const createFolder = useLocalArticleFolders((state) => state.createFolder)
  const renameFolder = useLocalArticleFolders((state) => state.renameFolder)
  const moveFolder = useLocalArticleFolders((state) => state.moveFolder)
  const deleteFolder = useLocalArticleFolders((state) => state.deleteFolder)
  const assignDraft = useLocalArticleFolders((state) => state.assignDraft)

  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null)
  const [creating, setCreating] = useState<{ parentId?: string } | null>(null)
  // 删除文件夹先确认：它会把子文件夹和文章移到上一级，误点一次就会改变整棵树的层级。
  const [folderToDelete, setFolderToDelete] = useState<LocalArticleFolder | null>(null)
  const [newFolderName, setNewFolderName] = useState('')
  const folderNameInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!creating && !renaming) return
    folderNameInputRef.current?.focus()
    folderNameInputRef.current?.select()
  }, [creating, renaming?.id])

  useEffect(() => {
    if (!selectedDraftId) return
    const parents = new Set<string>()
    let parentId: string | undefined = assignments[selectedDraftId]
    while (parentId) {
      parents.add(parentId)
      parentId = folders.find(folder => folder.id === parentId)?.parentId
    }
    setExpandedFolders(current => new Set([...current, ...parents]))
  }, [selectedDraftId, assignments, folders])

  const changeSort = (pref: LocalDraftSortPref) => {
    // 从其他排序切到自定义：先把此刻看到的一屏顺序落成初始顺序，
    // 否则列表会因为它还没有顺序而整体跳到后面。
    if (pref.key === 'custom' && sort.key !== 'custom') saveOrder(snapshotOrders())
    setSort(pref)
    try {
      window.localStorage.setItem(SORT_PREF_KEY, JSON.stringify(pref))
    } catch {
      // ignore quota / privacy mode errors
    }
  }

  const saveOrder = (next: LocalDraftOrderMap) => {
    setOrderMap(next)
    try {
      window.localStorage.setItem(ORDER_KEY, JSON.stringify(next))
    } catch {
      // ignore quota / privacy mode errors
    }
  }

  const saveFolderSort = (next: LocalFolderSortMap) => {
    setFolderSortMap(next)
    try {
      window.localStorage.setItem(FOLDER_SORT_KEY, JSON.stringify(next))
    } catch {
      // ignore quota / privacy mode errors
    }
  }

  /** 空串 = 取消这一层的覆盖、跟随工具栏里的全局排序。 */
  const updateFolderSort = (folderId: string, key: LocalDraftSortKey | '') => {
    const next = { ...folderSortMap }
    if (key === '') delete next[folderId]
    else next[folderId] = key
    // 切成自定义之前先记下这一层现在看到的顺序，否则会整体跳到末尾。
    if (key === 'custom') snapshotLevel(folderId)
    saveFolderSort(next)
  }

  // Ctrl+F / Cmd+F 聚焦常驻搜索框（列表不可见或焦点在列表外可编辑控件时不劫持）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'f') return
      const root = rootRef.current
      if (!root || root.offsetParent === null || root.closest('[inert]')) return
      const target = event.target as HTMLElement | null
      const isEditableTarget = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      if (isEditableTarget && !(target && root.contains(target))) return
      event.preventDefault()
      searchInputRef.current?.focus()
      searchInputRef.current?.select()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const typeOptions = [
    { value: '', label: t('admin.local_all_types') },
    { value: 'story', label: t('nav.story') },
    { value: 'blog', label: t('admin.blog') },
  ]

  const sortOptions = [
    { value: 'savedAt', label: t('admin.story_sort_updated') },
    { value: 'createdAt', label: t('admin.story_sort_created') },
    { value: 'storyDate', label: t('admin.story_sort_story_date') },
    { value: 'title', label: t('admin.sort_title') },
    { value: 'custom', label: t('admin.story_sort_custom') },
  ]

  const rows = useMemo<LocalDraftRow[]>(() => {
    const normalizedSearch = searchQuery.trim().toLowerCase()
    const items: LocalDraftRow[] = []

    const matches = (title: string, content: string | undefined) =>
      !normalizedSearch ||
      title.toLowerCase().includes(normalizedSearch) ||
      (content || '').toLowerCase().includes(normalizedSearch)

    if (typeFilter !== 'blog' && storyDraft) {
      const content = getEditorContent(storyDraft)
      if (matches(storyDraft.title || '', content)) {
        items.push({
          key: storyDraft.id,
          publicLinks: publishedArticleLinks(remoteRefsOf(storyDraft), publicSites ?? {}),
          title: storyDraft.title || t('story.untitled'),
          icon: BookOpen,
          // 快速叙事稿（上传向导里攒的稿）不进编辑器：明确说明只读原因，而不是看起来点不动。
          status: { label: t('admin.articleSync.readonly_quick_story'), tone: 'readonly' },
          openable: false,
          onDelete: onDeleteStoryDraft,
          // R7：快速稿本就本地优先、不参与远端拉取，但复用新的发布能力。
          onPublish: onPublish && publishKindForKey(storyDraft.id) ? () => onPublish(storyDraft.id) : undefined,
          time: storyDraft.savedAt,
          createdAt: localCreatedAt(undefined, storyDraft.savedAt),
          storyDate: localStoryDate(undefined, storyDraft.savedAt),
          photoCount: storyDraft.files?.length || 0,
          coverUrl: storyDraft.files[0]?.preview || undefined,
        })
      }
    }

    if (typeFilter !== 'blog') {
      for (const draft of storyEditorDrafts) {
        const content = getEditorContent(draft)
        if (!matches(draft.title || '', content)) continue
        items.push({
          key: draft.id,
          publicLinks: publishedArticleLinks(remoteRefsOf(draft), publicSites ?? {}),
          title: draft.title || t('story.untitled'),
          icon: FileText,
          status: deriveStatus(draft, remoteRefsOf(draft), conflictSet.has(draft.id), t),
          openable: true,
          onOpen: () => onOpenStoryEditor(draft),
          onDelete: () => onDeleteStoryEditorDraft(draft.id),
          onPublish: onPublish && publishKindForKey(draft.id) ? () => onPublish(draft.id) : undefined,
          time: draft.savedAt,
          createdAt: localCreatedAt(draft.createdAt, draft.savedAt),
          storyDate: localStoryDate(draft.storyDate, localCreatedAt(draft.createdAt, draft.savedAt)),
          photoCount: (draft.photoIds?.length || 0) + (draft.files?.length || 0),
          ...getDraftStoryCover(draft, storyEditorCovers, photos, cdnDomain),
        })
      }
    }

    if (typeFilter !== 'story') {
      for (const draft of blogDrafts) {
        const content = getEditorContent(draft)
        if (!matches(draft.title || '', content)) continue
        items.push({
          key: draft.id,
          publicLinks: publishedArticleLinks(remoteRefsOf(draft), publicSites ?? {}),
          title: draft.title || t('admin.untitled'),
          icon: BookText,
          status: deriveStatus(draft, remoteRefsOf(draft), conflictSet.has(draft.id), t),
          openable: true,
          onOpen: () => onOpenBlog(draft),
          onDelete: () => onDeleteBlogDraft(draft.blogId),
          onPublish: onPublish && publishKindForKey(draft.id) ? () => onPublish(draft.id) : undefined,
          time: draft.savedAt,
          createdAt: localCreatedAt(undefined, draft.savedAt),
          storyDate: localStoryDate(undefined, draft.savedAt),
          photoCount: (draft.photoIds?.length ?? 0) + (draft.files?.length ?? 0),
        })
      }
    }

    return items
  }, [
    blogDrafts,
    storyEditorCovers,
    photos,
    cdnDomain,
    conflictSet,
    onDeleteBlogDraft,
    onDeleteStoryDraft,
    onDeleteStoryEditorDraft,
    onOpenBlog,
    onOpenStoryEditor,
    onPublish,
    publicSites,
    searchQuery,
    storyDraft,
    storyEditorDrafts,
    t,
    typeFilter,
  ])

  // ── 自定义顺序 ───────────────────────────────────────────────────────────
  // 每一层（根目录 / 某个文件夹）各自按 `orderMap[父节点]` 里的 token 先后排列，
  // 没排过的条目（新建的文章 / 文件夹、外面导入的草稿）落到该层末尾，再按标题兜底。

  type TreeEntry = { kind: 'folder'; folder: LocalArticleFolder; children: TreeEntry[] } | { kind: 'article'; row: LocalDraftRow }
  const entryToken = (entry: TreeEntry): string =>
    entry.kind === 'folder' ? folderOrderToken(entry.folder.id) : entry.row.key

  const entriesAt = (parentId?: string): TreeEntry[] => [
    ...rows.filter(row => assignments[row.key] === parentId).map(row => ({ kind: 'article' as const, row })),
    ...folders.filter(folder => folder.parentId === parentId).map(folder => ({ kind: 'folder' as const, folder, children: [] as TreeEntry[] })),
  ]

  const sortEntriesForLevel = (entries: TreeEntry[], parentId?: string): TreeEntry[] => {
    const levelKey: LocalDraftSortKey = parentId ? (folderSortMap[parentId] ?? sort.key) : sort.key
    const title = (entry: TreeEntry) => entry.kind === 'folder' ? entry.folder.name : entry.row.title
    const time = (entry: TreeEntry) => entry.kind === 'folder'
      ? entry.folder.createdAt
      : levelKey === 'createdAt' ? entry.row.createdAt : levelKey === 'storyDate' ? entry.row.storyDate : entry.row.time
    // 自定义顺序不分升/降：升序降序按钮在这档里不显示，免得按了一次看不出任何变化。
    if (levelKey === 'custom') {
      const order = orderMap[orderParentKey(parentId)] ?? []
      const index = (entry: TreeEntry) => {
        const at = order.indexOf(entryToken(entry))
        return at < 0 ? Number.MAX_SAFE_INTEGER : at
      }
      return [...entries].sort((a, b) => index(a) - index(b) || title(a).localeCompare(title(b)))
    }
    return [...entries].sort((a, b) => (sort.dir === 'asc' ? 1 : -1) * (levelKey === 'title' ? title(a).localeCompare(title(b)) : time(a) - time(b)))
  }

  /** 某一层当前是否按自定义顺序渲染——拖动插入位只在这一层允许。 */
  const isCustomLevel = (parentId?: string) =>
    (parentId ? (folderSortMap[parentId] ?? sort.key) : sort.key) === 'custom'

  /** 把某一层此刻渲染出来的先后存成它的自定义顺序（切到自定义之前先做，列表才不会跳）。 */
  const snapshotLevel = (parentId?: string) => {
    const entries = sortEntriesForLevel(entriesAt(parentId), parentId)
    saveOrder({ ...orderMap, [orderParentKey(parentId)]: entries.map(entryToken) })
  }

  /** 把「此刻每一层渲染出来的先后」整体存成自定义顺序，用于切换到自定义时做初始顺序。 */
  const snapshotOrders = (): LocalDraftOrderMap => {
    const result: LocalDraftOrderMap = { ...orderMap }
    const visit = (parentId?: string) => {
      const entries = sortEntriesForLevel(entriesAt(parentId), parentId)
      result[orderParentKey(parentId)] = entries.map(entryToken)
      for (const entry of entries) if (entry.kind === 'folder') visit(entry.folder.id)
    }
    visit()
    return result
  }

  const folderPaths = useMemo(() => {
    const result = new Map<string, { label: string; ancestors: string[] }>()
    const visit = (parentId: string | undefined, names: string[], ancestors: string[]) => {
      for (const folder of folders.filter(folder => folder.parentId === parentId)) {
        const path = [...names, folder.name]
        result.set(folder.id, { label: path.join(' / '), ancestors })
        visit(folder.id, path, [...ancestors, folder.id])
      }
    }
    visit(undefined, [], [])
    return result
  }, [folders])

  useEffect(() => {
    previewRef.current?.close()
  }, [rows, expandedFolders, boardActive, timelineActive])

  const tree = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()
    const build = (parentId?: string): TreeEntry[] => {
      const entries: TreeEntry[] = rows.filter(row => assignments[row.key] === parentId).map(row => ({ kind: 'article', row }))
      for (const folder of folders.filter(folder => folder.parentId === parentId)) {
        const children = build(folder.id)
        if (!query || children.length > 0 || folder.name.toLowerCase().includes(query)) {
          entries.push({ kind: 'folder', folder, children })
        }
      }
      return sortEntriesForLevel(entries, parentId)
    }
    return build()
  }, [rows, folders, assignments, searchQuery, sort, orderMap])

  const sortLabel = sortOptions.find(option => option.value === sort.key)?.label
  const sortDirLabel = sort.dir === 'desc' ? t('admin.articleSync.sort_desc') : t('admin.articleSync.sort_asc')
  const customSort = sort.key === 'custom'
  const searching = searchQuery.trim() !== ''
  const filtered = searching || typeFilter !== ''
  const hasDocuments = !!storyDraft || storyEditorDrafts.length > 0 || blogDrafts.length > 0

  const expandAncestors = (id?: string) => {
    const expanded = id ? [...folderPaths.get(id)!.ancestors, id] : []
    setExpandedFolders(current => new Set([...current, ...expanded]))
  }

  const startFolderCreation = (parentId?: string) => {
    expandAncestors(parentId)
    setRenaming(null)
    setNewFolderName('')
    setCreating({ parentId })
  }

  const moveArticle = (key: string, folderId: string | null) => {
    if (assignDraft(key, folderId)) expandAncestors(folderId ?? undefined)
  }

  /**
   * 在文件夹里新建文章：新稿要等编辑器第一次落盘才有 key，没法当场归档。
   * 先记下目标文件夹和此刻已知的草稿 key，等新 key 出现时再把它归进去（超时则作废）。
   */
  const pendingCreateRef = useRef<{ folderId: string; known: Set<string>; expiresAt: number } | null>(null)
  const createArticleInFolder = (folderId: string, kind: 'story' | 'blog') => {
    pendingCreateRef.current = {
      folderId,
      known: new Set([
        ...(storyDraft ? [storyDraft.id] : []),
        ...storyEditorDrafts.map(draft => draft.id),
        ...blogDrafts.map(draft => draft.id),
      ]),
      expiresAt: Date.now() + 10 * 60 * 1000,
    }
    if (kind === 'story') onCreateStory()
    else onCreateBlog()
  }

  useEffect(() => {
    const pending = pendingCreateRef.current
    if (!pending) return
    if (Date.now() > pending.expiresAt) {
      pendingCreateRef.current = null
      return
    }
    const fresh = [
      ...(storyDraft ? [{ key: storyDraft.id, savedAt: storyDraft.savedAt }] : []),
      ...storyEditorDrafts.map(draft => ({ key: draft.id, savedAt: draft.savedAt })),
      ...blogDrafts.map(draft => ({ key: draft.id, savedAt: draft.savedAt })),
    ].filter(item => !pending.known.has(item.key))
    if (fresh.length === 0) return
    const newest = fresh.reduce((left, right) => (right.savedAt > left.savedAt ? right : left))
    pendingCreateRef.current = null
    moveArticle(newest.key, pending.folderId)
  }, [storyDraft, storyEditorDrafts, blogDrafts, assignDraft, expandAncestors])

  /** 把某个 token（文章 key 或 `folder:<id>`）插到同层另一个 token 的前/后。 */
  const insertInOrder = (parentId: string | undefined, token: string, targetToken: string, edge: 'before' | 'after') => {
    const parentKey = orderParentKey(parentId)
    const tokens = orderMap[parentKey]
      ?? sortEntriesForLevel(entriesAt(parentId), parentId).map(entryToken)
    const remaining = tokens.filter(item => item !== token)
    const at = remaining.indexOf(targetToken)
    if (at < 0) remaining.push(token)
    else remaining.splice(edge === 'before' ? at : at + 1, 0, token)
    saveOrder({ ...orderMap, [parentKey]: remaining })
  }

  /**
   * 自定义顺序下把文章放到另一篇文章的前/后：同一层只调顺序，跨层顺便移进目标那层。
   * 顺序表里没有这一层时，先按当前渲染顺序铺一遍再插，避免只存了半层。
   */
  const reorderArticle = (key: string, targetKey: string, edge: 'before' | 'after') => {
    if (key === targetKey) return
    const targetParent = assignments[targetKey]
    if (assignments[key] !== targetParent) {
      if (!assignDraft(key, targetParent ?? null)) {
        toast.error(t('admin.local_article_move_failed'))
        return
      }
      expandAncestors(targetParent)
    }
    insertInOrder(targetParent, key, targetKey, edge)
  }

  const clearDropTarget = () => {
    setDropTarget(null)
    setDropPosition(null)
  }

  const finishDrag = () => {
    clearDropTarget()
    draggedArticle.current = null
    draggedFolder.current = null
    setDraggingKey(null)
    setDraggingFolderId(null)
  }

  /** 拖文件夹：只允许在同一层里换位置，跨层不替用户搬家（那是「移动到文件夹」菜单的事）。 */
  const folderDragParent = (folderId: string) => folders.find(folder => folder.id === folderId)?.parentId

  /** 插入位判定：鼠标落在行的上半边算前、下半边算后。 */
  const dropEdgeAt = (event: DragEvent<HTMLElement>): 'before' | 'after' => {
    const rect = event.currentTarget.getBoundingClientRect()
    return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
  }

  /** 拖到某篇文章上方 / 下方：只有目标那一层是「自定义顺序」时才当插入位，其他排序里顺序由字段决定。 */
  const dragOverArticle = (event: DragEvent<HTMLElement>, row: LocalDraftRow) => {
    const folderKey = draggedFolder.current
    if (folderKey) {
      // 文件夹只在同一层的兄弟之间排序（文章行也算这一层的插入位）。
      if (!isCustomLevel(assignments[row.key]) || folderDragParent(folderKey) !== assignments[row.key]) return
      if (!event.dataTransfer.types.includes(FOLDER_DRAG_TYPE)) return
    } else {
      if (!isCustomLevel(assignments[row.key])) return
      const key = draggedArticle.current
      if (!key || key === row.key || !event.dataTransfer.types.includes(ARTICLE_DRAG_TYPE)) return
    }
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    // 拖到行上时把文件夹高亮收掉，避免两套插入反馈同时出现。
    if (dropTarget !== null) clearDropTarget()
    const edge = dropEdgeAt(event)
    setDropPosition(prev => (prev && prev.key === row.key && prev.edge === edge ? prev : { key: row.key, edge }))
  }

  const leaveArticle = (event: DragEvent<HTMLElement>, rowKey: string) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
    setDropPosition(prev => (prev && prev.key === rowKey ? null : prev))
  }

  const dropOnArticle = (event: DragEvent<HTMLElement>, row: LocalDraftRow) => {
    const folderKey = draggedFolder.current
    const key = draggedArticle.current
    if (!isCustomLevel(assignments[row.key]) || !dropPosition || dropPosition.key !== row.key) return
    if (folderKey) {
      if (folderDragParent(folderKey) !== assignments[row.key]) return
      if (event.dataTransfer.getData(FOLDER_DRAG_TYPE) !== folderKey) return
      event.preventDefault()
      event.stopPropagation()
      const edge = dropPosition.edge
      finishDrag()
      insertInOrder(assignments[row.key], folderOrderToken(folderKey), row.key, edge)
      return
    }
    if (!key) return
    if (event.dataTransfer.getData(ARTICLE_DRAG_TYPE) !== key) return
    event.preventDefault()
    event.stopPropagation()
    const edge = dropPosition.edge
    finishDrag()
    reorderArticle(key, row.key, edge)
  }

  const dragOverFolder = (event: DragEvent<HTMLElement>, folderId: string | null) => {
    // 拖文件夹时不走「拖进文件夹」：那条路径只服务于文章。
    if (draggedFolder.current) return
    if (!draggedArticle.current || !event.dataTransfer.types.includes(ARTICLE_DRAG_TYPE)) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    // 只高亮目标，不替用户展开文件夹：拖过收起的分组时列表突然铺开既打断判断，
    // 也让后面要落的位置一直在变。展开留到放下之后（`dropArticle` 里再收拢到该层）。
    setDropTarget(folderId ?? ROOT_DROP_TARGET)
  }

  /** 文件夹行同时接受两种拖动：拖文章进来 = 归入该文件夹；拖文件夹过来 = 同层换位置。 */
  const dragOverFolderRow = (event: DragEvent<HTMLElement>, folder: LocalArticleFolder) => {
    const folderKey = draggedFolder.current
    if (!folderKey) {
      dragOverFolder(event, folder.id)
      return
    }
    if (folderKey === folder.id) return
    if (!isCustomLevel(folder.parentId) || folderDragParent(folderKey) !== folder.parentId) return
    if (!event.dataTransfer.types.includes(FOLDER_DRAG_TYPE)) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    if (dropTarget !== null) clearDropTarget()
    const edge = dropEdgeAt(event)
    const token = folderOrderToken(folder.id)
    setDropPosition(prev => (prev && prev.key === token && prev.edge === edge ? prev : { key: token, edge }))
  }

  const dropOnFolderRow = (event: DragEvent<HTMLElement>, folder: LocalArticleFolder) => {
    const folderKey = draggedFolder.current
    if (!folderKey) {
      dropArticle(event, folder.id)
      return
    }
    if (!dropPosition || dropPosition.key !== folderOrderToken(folder.id)) return
    if (event.dataTransfer.getData(FOLDER_DRAG_TYPE) !== folderKey) return
    event.preventDefault()
    event.stopPropagation()
    const edge = dropPosition.edge
    finishDrag()
    insertInOrder(folder.parentId, folderOrderToken(folderKey), folderOrderToken(folder.id), edge)
  }

  const leaveDropTarget = (event: DragEvent<HTMLElement>) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
    clearDropTarget()
  }

  const dropArticle = (event: DragEvent<HTMLElement>, folderId: string | null) => {
    if (draggedFolder.current) return
    const key = draggedArticle.current
    if (!key || event.dataTransfer.getData(ARTICLE_DRAG_TYPE) !== key) return
    event.preventDefault()
    event.stopPropagation()
    finishDrag()
    if (!rows.some(row => row.key === key) || assignments[key] === (folderId ?? undefined)) return
    if (!assignDraft(key, folderId)) {
      toast.error(t('admin.local_article_move_failed'))
      return
    }
    toast.success(t('admin.local_article_moved').replace('{folder}', folderId ? folderPaths.get(folderId)!.label : t('admin.local_root')))
  }

  const renderStatusIcon = (status: LocalDraftRow['status']) => {
    if (!status) return null
    const { icon: StatusIcon, className } = LOCAL_DRAFT_STATUS_ICON[status.tone]
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span role="img" aria-label={status.label} className={cn('inline-flex shrink-0', className)}>
            <StatusIcon size={14} />
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">{status.label}</TooltipContent>
      </Tooltip>
    )
  }

  const renderRowActions = (row: LocalDraftRow, dropdown: boolean) => {
    const Item = dropdown ? DropdownMenuItem : ContextMenuItem
    const Label = dropdown ? DropdownMenuLabel : ContextMenuLabel
    const Separator = dropdown ? DropdownMenuSeparator : ContextMenuSeparator
    const Sub = dropdown ? DropdownMenuSub : ContextMenuSub
    const SubTrigger = dropdown ? DropdownMenuSubTrigger : ContextMenuSubTrigger
    const SubContent = dropdown ? DropdownMenuSubContent : ContextMenuSubContent
    return <>
      <Label className="max-w-56 truncate">{row.title}</Label>
      <Separator />
      {row.openable && row.onOpen && <Item onSelect={row.onOpen}><Edit3 />{t('common.edit')}</Item>}
      {row.onPublish && <Item onSelect={row.onPublish}><UploadCloud />{t('admin.articleSync.publish')}</Item>}
      <Sub>
        <SubTrigger disabled={row.publicLinks.length === 0}><Eye />{t('admin.articleSync.view')}</SubTrigger>
        <SubContent className="min-w-40">
          {row.publicLinks.map(link => <Item
            key={link.target}
            disabled={!link.url}
            title={link.url || t('admin.articleSync.view_unavailable')}
            onSelect={() => {
              if (link.url) void Browser.OpenURL(link.url).catch(() => toast.error(t('admin.articleSync.view_failed')))
            }}
          ><ExternalLink />{t(link.target === 'site' ? 'admin.articleSync.view_site' : 'admin.articleSync.node_mo')}</Item>)}
        </SubContent>
      </Sub>
      {folders.length > 0 && <Sub>
        <SubTrigger><Folder />{t('admin.local_folder_move')}</SubTrigger>
        <SubContent className="w-64">
          <Item disabled={!assignments[row.key]} onSelect={() => moveArticle(row.key, null)}>
            <FileText />{t('admin.local_root')}
          </Item>
          <Separator />
          {[...folderPaths].map(([id, path]) => <Item key={id} disabled={assignments[row.key] === id} onSelect={() => moveArticle(row.key, id)}>
            <Folder /><span className="truncate" title={path.label}>{path.label}</span>
          </Item>)}
        </SubContent>
      </Sub>}
      {onRevealInFolder && <Item onSelect={() => onRevealInFolder(row.key)}><FolderOpen />{t('common.open_in_folder')}</Item>}
      <Separator />
      <Item variant="destructive" onSelect={row.onDelete}><Trash2 />{t('common.delete')}</Item>
    </>
  }

  const renderRow = (row: LocalDraftRow, depth: number) => {
    const Icon = row.icon
    const selected = !boardActive && !timelineActive && selectedDraftId === row.key
    return <li key={row.key} data-article-key={row.key}>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            className="draft-sidebar-row group/draft pr-1"
            data-active={selected}
            data-dragging={draggingKey === row.key}
            data-drop-position={isCustomLevel(assignments[row.key]) && dropPosition?.key === row.key ? dropPosition.edge : undefined}
            onDragOver={event => dragOverArticle(event, row)}
            onDragLeave={event => leaveArticle(event, row.key)}
            onDrop={event => dropOnArticle(event, row)}
          >
            <button
              type="button"
              onPointerEnter={event => {
                if (event.pointerType === 'touch' || draggedArticle.current) return
                previewRef.current?.enter({ ...row, savedAt: row.time, status: row.status?.label, onOpen: row.openable ? row.onOpen : undefined }, event.currentTarget)
              }}
              onPointerMove={event => previewRef.current?.move(event.currentTarget)}
              onPointerLeave={() => previewRef.current?.leave()}
              onFocus={event => {
                if (event.currentTarget.matches(':focus-visible')) previewRef.current?.enter({ ...row, savedAt: row.time, status: row.status?.label, onOpen: row.openable ? row.onOpen : undefined }, event.currentTarget, true)
              }}
              onKeyDown={event => {
                if (event.key === 'Tab' && !event.shiftKey && previewRef.current?.focusTitle(event.currentTarget)) event.preventDefault()
              }}
              onBlur={() => previewRef.current?.leave()}
              aria-current={selected ? 'page' : undefined}
              aria-disabled={!row.openable || undefined}
              draggable
              onPointerDown={() => { suppressOpen.current = false }}
              onDragStart={event => {
                event.dataTransfer.setData(ARTICLE_DRAG_TYPE, row.key)
                event.dataTransfer.effectAllowed = 'move'
                draggedArticle.current = row.key
                suppressOpen.current = true
                previewRef.current?.close()
                setDraggingKey(row.key)
              }}
              onDragEnd={finishDrag}
              onClick={event => {
                if (suppressOpen.current && event.detail > 0) return
                if (row.openable) row.onOpen?.()
              }}
              className="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-[5px] py-1.5 text-left"
              style={{ paddingInlineStart: 28 + depth * 14 }}
            >
              <Icon size={16} aria-hidden="true" className="shrink-0 text-muted-foreground" />
              <span className="min-w-0 truncate">{row.title}</span>
              <span className="sr-only">{row.status?.label}</span>
            </button>
            {renderStatusIcon(row.status)}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-xs" className="draft-sidebar-menu size-6 shrink-0 text-muted-foreground" aria-label={`${t('admin.local_article_actions')}: ${row.title}`}>
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" side="right" className="w-52">{renderRowActions(row, true)}</DropdownMenuContent>
            </DropdownMenu>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-52">{renderRowActions(row, false)}</ContextMenuContent>
      </ContextMenu>
    </li>
  }

  const renderFolderActions = (folder: LocalArticleFolder, dropdown: boolean) => {
    const Item = dropdown ? DropdownMenuItem : ContextMenuItem
    const Separator = dropdown ? DropdownMenuSeparator : ContextMenuSeparator
    const Sub = dropdown ? DropdownMenuSub : ContextMenuSub
    const SubTrigger = dropdown ? DropdownMenuSubTrigger : ContextMenuSubTrigger
    const SubContent = dropdown ? DropdownMenuSubContent : ContextMenuSubContent
    const RadioGroup = dropdown ? DropdownMenuRadioGroup : ContextMenuRadioGroup
    const RadioItem = dropdown ? DropdownMenuRadioItem : ContextMenuRadioItem
    const moveTo = (parentId?: string) => {
      if (!moveFolder(folder.id, parentId)) {
        toast.error(t('admin.local_folder_move_failed'))
        return
      }
      expandAncestors(parentId)
    }
    return <>
      <Item onSelect={() => startFolderCreation(folder.id)}><FolderPlus />{t('admin.local_subfolder_new')}</Item>
      {/* 新建文章按体裁收进二级菜单：文件夹菜单本来就长，两个入口平铺会挤掉排序/移动 */}
      <Sub>
        <SubTrigger><Plus />{t('admin.articleSync.new_article')}</SubTrigger>
        <SubContent className="w-44">
          <Item onSelect={() => createArticleInFolder(folder.id, 'story')}><Edit3 />{t('ui.create_story')}</Item>
          <Item onSelect={() => createArticleInFolder(folder.id, 'blog')}><BookText />{t('ui.create_blog')}</Item>
        </SubContent>
      </Sub>
      <Item onSelect={() => {
        setCreating(null)
        setRenaming({ id: folder.id, name: folder.name })
      }}><Pencil />{t('admin.local_folder_rename')}</Item>
      {/* 只作用于这个文件夹这一层：选「自定义顺序」后就能在它内部拖动排位置，其他层级不受影响 */}
      <Sub>
        <SubTrigger><ArrowDownUp />{t('admin.local_folder_sort')}</SubTrigger>
        <SubContent className="w-48">
          <RadioGroup
            value={folderSortMap[folder.id] ?? 'inherit'}
            onValueChange={value => updateFolderSort(folder.id, value === 'inherit' ? '' : value as LocalDraftSortKey)}
          >
            <RadioItem value="inherit">{t('admin.local_folder_sort_inherit')}</RadioItem>
            {sortOptions.map(option => <RadioItem key={option.value} value={option.value}>{option.label}</RadioItem>)}
          </RadioGroup>
        </SubContent>
      </Sub>
      <Sub>
        <SubTrigger><Folder />{t('admin.local_folder_move')}</SubTrigger>
        <SubContent className="w-64">
          <Item disabled={!folder.parentId} onSelect={() => moveTo()}><FileText />{t('admin.local_root')}</Item>
          <Separator />
          {[...folderPaths].filter(([id, path]) => id !== folder.id && !path.ancestors.includes(folder.id)).map(([id, path]) => (
            <Item key={id} disabled={folder.parentId === id} onSelect={() => moveTo(id)}>
              <Folder /><span className="truncate" title={path.label}>{path.label}</span>
            </Item>
          ))}
        </SubContent>
      </Sub>
      <Separator />
      <Item variant="destructive" onSelect={() => setFolderToDelete(folder)}><Trash2 />{t('admin.local_folder_delete_keep')}</Item>
    </>
  }

  const renderCreateFolder = (parentId: string | undefined, depth: number) => creating && creating.parentId === parentId ? (
    <li key="create-folder">
      <form className="flex min-h-8 items-center gap-1 pr-1" style={{ paddingInlineStart: 28 + depth * 14 }} onSubmit={event => {
        event.preventDefault()
        const id = createFolder(newFolderName, parentId)
        if (!id) {
          toast.error(t('admin.local_folder_invalid_name'))
          return
        }
        setCreating(null)
        setNewFolderName('')
        setSearchQuery('')
        requestAnimationFrame(() => rootRef.current?.querySelector<HTMLButtonElement>(`[data-folder-button="${id}"]`)?.focus())
      }}>
        <Folder size={15} aria-hidden="true" className="shrink-0 text-muted-foreground" />
        <Input ref={folderNameInputRef} value={newFolderName} onChange={event => setNewFolderName(event.target.value)} placeholder={t('admin.local_folder_name_placeholder')} aria-label={t('admin.local_folder_new')} className="h-7 min-w-0 bg-background px-1.5 text-xs" onKeyDown={event => {
          if (event.key === 'Escape') setCreating(null)
        }} />
        <Button type="button" variant="ghost" size="icon-xs" className="size-6 shrink-0" onClick={() => setCreating(null)} aria-label={t('common.cancel')}><X /></Button>
      </form>
    </li>
  ) : null

  const renderTree = (entries: TreeEntry[], parentId: string | undefined, depth: number): ReactNode => <>
    {renderCreateFolder(parentId, depth)}
    {entries.map(entry => {
      if (entry.kind === 'article') return renderRow(entry.row, depth)
      const { folder, children } = entry
      const expanded = searching || expandedFolders.has(folder.id)
      const toggle = () => setExpandedFolders(current => {
        const next = new Set(current)
        if (next.has(folder.id)) next.delete(folder.id)
        else next.add(folder.id)
        return next
      })
      return <li key={folder.id} data-folder-id={folder.id}>
        {renaming?.id === folder.id ? (
          <form className="flex min-h-8 items-center gap-2 pr-1" style={{ paddingInlineStart: 28 + depth * 14 }} onSubmit={event => {
            event.preventDefault()
            if (!renameFolder(folder.id, renaming.name)) {
              toast.error(t('admin.local_folder_invalid_name'))
              return
            }
            setRenaming(null)
            requestAnimationFrame(() => rootRef.current?.querySelector<HTMLButtonElement>(`[data-folder-button="${folder.id}"]`)?.focus())
          }}>
            <Folder size={15} aria-hidden="true" className="shrink-0 text-muted-foreground" />
            <Input ref={folderNameInputRef} value={renaming.name} aria-label={t('admin.local_folder_rename')} onChange={event => setRenaming({ id: folder.id, name: event.target.value })} onKeyDown={event => {
              if (event.key === 'Escape') setRenaming(null)
            }} className="h-7 min-w-0 bg-background px-1.5 text-xs" />
          </form>
        ) : <ContextMenu>
          <ContextMenuTrigger asChild>
            <div
              className="draft-sidebar-row gap-1 pr-1"
              data-drop-folder={folder.id}
              data-drop-active={dropTarget === folder.id}
              data-dragging={draggingFolderId === folder.id}
              data-drop-position={dropPosition?.key === folderOrderToken(folder.id) ? dropPosition.edge : undefined}
              onDragOver={event => dragOverFolderRow(event, folder)}
              onDragLeave={leaveDropTarget}
              onDrop={event => dropOnFolderRow(event, folder)}
            >
              <button
                type="button"
                data-folder-button={folder.id}
                aria-expanded={expanded}
                disabled={searching}
                aria-controls={`${sectionId}-${folder.id}`}
                className="flex min-h-8 min-w-0 flex-1 items-center gap-1.5 rounded-[5px] py-1 text-left"
                style={{ paddingInlineStart: 8 + depth * 14 }}
                // 只有这一层已经是「自定义顺序」时才让文件夹可拖：其他排序里拖动改的顺序看不见效果。
                draggable={isCustomLevel(folder.parentId)}
                onDragStart={event => {
                  event.dataTransfer.setData(FOLDER_DRAG_TYPE, folder.id)
                  event.dataTransfer.effectAllowed = 'move'
                  draggedFolder.current = folder.id
                  suppressOpen.current = true
                  previewRef.current?.close()
                  setDraggingFolderId(folder.id)
                }}
                onDragEnd={finishDrag}
                onPointerDown={() => { suppressOpen.current = false }}
                onClick={event => {
                  if (suppressOpen.current && event.detail > 0) return
                  toggle()
                }}
                onKeyDown={event => {
                  if (event.key === 'ArrowRight') {
                    event.preventDefault()
                    if (!expanded) toggle()
                    else document.getElementById(`${sectionId}-${folder.id}`)?.querySelector<HTMLButtonElement>('button')?.focus()
                  }
                  if (event.key === 'ArrowLeft') {
                    event.preventDefault()
                    if (expanded && !searching) toggle()
                    else if (folder.parentId) rootRef.current?.querySelector<HTMLButtonElement>(`[data-folder-button="${folder.parentId}"]`)?.focus()
                  }
                }}
              >
                <ChevronRight size={14} aria-hidden="true" className={cn('shrink-0', expanded && 'rotate-90')} />
                {expanded ? <FolderOpen size={16} aria-hidden="true" className="shrink-0" /> : <Folder size={16} aria-hidden="true" className="shrink-0" />}
                <span className="min-w-0 truncate" title={folderPaths.get(folder.id)?.label}>{folder.name}</span>
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon-xs" className="draft-sidebar-menu size-6 shrink-0 text-muted-foreground" aria-label={`${t('admin.local_folder_actions')}: ${folder.name}`}><MoreHorizontal /></Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" side="right" className="w-64" onCloseAutoFocus={event => {
                  if (folderNameInputRef.current?.isConnected) {
                    event.preventDefault()
                    folderNameInputRef.current.focus()
                  }
                }}>{renderFolderActions(folder, true)}</DropdownMenuContent>
              </DropdownMenu>
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent className="w-64" onCloseAutoFocus={event => {
            if (folderNameInputRef.current?.isConnected) {
              event.preventDefault()
              folderNameInputRef.current.focus()
            }
          }}>{renderFolderActions(folder, false)}</ContextMenuContent>
        </ContextMenu>}
        <CollapseRegion open={expanded} animate={!searching}>
          {expanded ? (
            <ul id={`${sectionId}-${folder.id}`} className="space-y-0.5">
              {renderTree(children, folder.id, depth + 1)}
              {children.length === 0 && creating?.parentId !== folder.id && <li className="py-1.5 text-xs text-muted-foreground" style={{ paddingInlineStart: 28 + (depth + 1) * 14 }}>{t('admin.local_folder_empty')}</li>}
            </ul>
          ) : null}
        </CollapseRegion>
      </li>
    })}
  </>

  return <TooltipProvider delayDuration={300}>
    <div
      ref={rootRef}
      className="draft-sidebar flex min-h-0 flex-1 flex-col overflow-hidden"
      onPointerDownCapture={event => {
        if (event.currentTarget.contains(event.target as Node)) previewRef.current?.close()
      }}
      onContextMenuCapture={event => {
        if (event.currentTarget.contains(event.target as Node)) previewRef.current?.close()
      }}
      onKeyDownCapture={event => {
        if (event.key === 'Escape' && event.currentTarget.contains(event.target as Node)) previewRef.current?.close()
      }}
    >
      <div className="shrink-0 px-2 pb-2 pt-3">
        <div className="flex items-center gap-0.5">
          <div className="relative min-w-0 flex-1">
            <Search size={14} aria-hidden="true" className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input ref={searchInputRef} type="search" placeholder={t('admin.local_search_articles')} aria-label={t('admin.local_search_articles')} value={searchQuery} onChange={event => setSearchQuery(event.target.value)} onKeyDown={event => {
              if (event.key === 'Escape') setSearchQuery('')
            }} className="h-8 rounded-md border-transparent bg-transparent pl-7 pr-7 text-xs shadow-none hover:bg-background/60 focus-visible:border-border focus-visible:bg-background [&::-webkit-search-cancel-button]:appearance-none" />
            {searchQuery && <Button variant="ghost" size="icon-xs" className="absolute right-0.5 top-1 size-6" onClick={() => setSearchQuery('')} aria-label={t('admin.clear_filters')}><X /></Button>}
          </div>
          <Button variant="ghost" size="icon-sm" onClick={onCreateStory} aria-label={t('ui.create_story')} title={t('ui.create_story')}><Edit3 /></Button>
          <Button variant="ghost" size="icon-sm" onClick={() => startFolderCreation()} aria-label={t('admin.local_folder_new')} title={t('admin.local_folder_new')}><FolderPlus /></Button>
              <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" className={cn('shrink-0 text-muted-foreground', typeFilter && 'bg-accent text-accent-foreground')} aria-label={`${t('admin.local_view_options')}: ${sortLabel}${customSort ? '' : ` · ${sortDirLabel}`}`}><ArrowDownUp /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="right" className="w-48">
              <DropdownMenuLabel>{t('admin.local_all_types')}</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={typeFilter || 'all'} onValueChange={value => setTypeFilter(value === 'all' ? '' : value)}>
                {typeOptions.map(option => <DropdownMenuRadioItem key={option.value || 'all'} value={option.value || 'all'}>{option.label}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>{t('admin.articleSync.sort_menu')}</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={sort.key} onValueChange={value => changeSort({ key: value as LocalDraftSortKey, dir: sort.dir })}>
                {sortOptions.map(option => <DropdownMenuRadioItem key={option.value} value={option.value}>{option.label}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
              {/* 自定义顺序由拖动决定，升降序对它没有意义：这一档不显示方向 */}
              {!customSort && <>
                <DropdownMenuSeparator />
                <DropdownMenuRadioGroup value={sort.dir} onValueChange={value => changeSort({ key: sort.key, dir: value === 'asc' ? 'asc' : 'desc' })}>
                  <DropdownMenuRadioItem value="desc">{t('admin.articleSync.sort_desc')}</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="asc">{t('admin.articleSync.sort_asc')}</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </>}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {typeFilter && <button type="button" onClick={() => setTypeFilter('')} className="mt-1 flex min-h-6 items-center gap-1 rounded px-2 text-xs text-muted-foreground hover:bg-accent" aria-label={`${t('admin.clear_filters')}: ${typeOptions.find(option => option.value === typeFilter)?.label}`}>
          {typeOptions.find(option => option.value === typeFilter)?.label}<X size={12} aria-hidden="true" />
        </button>}
      </div>

      <ScrollArea className="draft-sidebar-scroll min-h-0 flex-1" contentClassName="px-2 pb-3" onScroll={() => previewRef.current?.close()}>
        <nav aria-label={t('admin.local_drafts')} aria-busy={loading}>
          {loading ? <AdminLoading text={t('common.loading')} className="min-h-32" /> : <>
            <ul className="space-y-0.5">{renderTree(tree, undefined, 0)}</ul>
            {tree.length === 0 && !creating && <div className="px-4 py-6 text-xs leading-relaxed text-muted-foreground">
              <p>{filtered ? t('admin.no_drafts_match_filters') : t('admin.no_drafts')}</p>
              {filtered ? <Button variant="ghost" size="sm" className="mt-3" onClick={() => { setSearchQuery(''); setTypeFilter('') }}>{t('admin.clear_filters')}</Button> : !hasDocuments && <div className="mt-3 flex flex-wrap gap-1">
                <Button variant="ghost" size="sm" onClick={onCreateStory}><Plus />{t('ui.create_story')}</Button>
                <Button variant="ghost" size="sm" onClick={onCreateBlog}><BookText />{t('ui.create_blog')}</Button>
              </div>}
            </div>}
          </>}
        </nav>
      </ScrollArea>

      <div className="relative shrink-0">
        {draggingKey && <div
          className="draft-sidebar-root-drop absolute inset-x-2 bottom-full mb-2 flex min-h-9 items-center justify-center gap-2 rounded-md border border-dashed bg-popover px-2 text-xs text-popover-foreground shadow-sm"
          data-drop-folder={ROOT_DROP_TARGET}
          data-drop-active={dropTarget === ROOT_DROP_TARGET}
          onDragOver={event => dragOverFolder(event, null)}
          onDragLeave={leaveDropTarget}
          onDrop={event => dropArticle(event, null)}
        ><FolderOpen size={14} aria-hidden="true" />{t('admin.local_drop_root')}</div>}
      </div>
      <DraftArticleHoverPreview ref={previewRef} sidebarRef={rootRef} t={t} />
      <AlertDialog open={!!folderToDelete} onOpenChange={open => { if (!open) setFolderToDelete(null) }}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader icon={Trash2} tone="destructive">
            <AlertDialogTitle>
              {t('admin.local_folder_delete_confirm_title').replace('{name}', folderToDelete?.name ?? '')}
            </AlertDialogTitle>
            <AlertDialogDescription>{t('admin.local_folder_delete_confirm_body')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => {
              const target = folderToDelete
              setFolderToDelete(null)
              if (!target) return
              if (!deleteFolder(target.id)) {
                toast.error(t('admin.local_folder_delete_conflict'))
                return
              }
              // 这个文件夹自己的排序偏好与自定义顺序一起清掉，别给以后同 id 的文件夹留下旧设置。
              if (folderSortMap[target.id]) {
                const next = { ...folderSortMap }
                delete next[target.id]
                saveFolderSort(next)
              }
              if (orderMap[target.id]) {
                const next = { ...orderMap }
                delete next[target.id]
                saveOrder(next)
              }
            }}>{t('common.delete')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  </TooltipProvider>
}
