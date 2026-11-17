'use client'

import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { getEditorContent } from '@mo-gallery/api-client/editor-content'
import {
  ArrowDownUp,
  BookOpen,
  BookText,
  Calendar,
  Cloud,
  CloudAlert,
  CloudOff,
  CloudUpload,
  Edit3,
  FileArchive,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Image as ImageIcon,
  Inbox,
  Layers,
  Lock,
  Pencil,
  Plus,
  Search,
  Trash2,
  UploadCloud,
  X,
  type LucideIcon,
} from 'lucide-react'
import { AdminLoading } from '@/components/admin/AdminLoading'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import type { PhotoDto } from '@/lib/api'
import { resolveAssetUrl } from '@/lib/api/core'
import { useLocalArticleFolders, type LocalArticleFolder } from '@/store/local-article-folders'
import { getStoryCoverImageStyle } from '@/lib/content/story-cover'
import { cn } from '@/lib/utils'
import {
  hasLocalChangesOn,
  publishKindForKey,
  remoteRefsOf,
  type RemoteRefs,
  type RemoteTarget,
} from '@/lib/article-sync/index'
import type { BlogDraftData, StoryDraftData, StoryEditorDraftData } from '@/lib/db/client-db'

/**
 * 叙事上传草稿（含待上传图片的本地预览 URL）。
 * `file` 可缺：本地资源库来源的待传项没有字节（上传时由 Go 按 assetId 读盘）。
 */
export interface LocalStoryDraft extends Omit<StoryDraftData, 'files'> {
  files: { id: string; file?: File; preview: string }[]
}

type LocalDraftSortKey = 'savedAt' | 'createdAt' | 'storyDate' | 'title'
type LocalDraftSortDir = 'asc' | 'desc'

interface LocalDraftSortPref {
  key: LocalDraftSortKey
  dir: LocalDraftSortDir
}

const SORT_PREF_KEY = 'mo-gallery:journal:local-sort'

function readSortPref(): LocalDraftSortPref {
  try {
    const raw = window.localStorage.getItem(SORT_PREF_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LocalDraftSortPref>
      return {
        key: parsed.key === 'title'
          ? 'title'
          : parsed.key === 'createdAt'
            ? 'createdAt'
            : parsed.key === 'storyDate'
              ? 'storyDate'
              : 'savedAt',
        dir: parsed.dir === 'asc' ? 'asc' : 'desc',
      }
    }
  } catch {
    // ignore quota / privacy mode errors
  }
  return { key: 'savedAt', dir: 'desc' }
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
 * 列表的「文件夹范围」哨兵值。
 * `ALL_FOLDERS` 不过滤；`UNFILED` 只显示还没归类的文章；其余值就是文件夹 id。
 * 用不可能与 id 撞的字符串，避免把用户数据当控制值用。
 */
const ALL_FOLDERS = '\u0000all'
const UNFILED = '\u0000unfiled'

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
  time: number
  /** 创建日期（毫秒）。叙事编辑草稿取 createdAt，其余本地稿回落 savedAt。 */
  createdAt: number
  /** 叙事日期（毫秒）。取草稿里单独保存的 storyDate，老草稿回落创建日期。 */
  storyDate: number
  photoCount: number
  coverUrl: string | null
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
  /** 跳到「设置 → 本地 → 文章」改存放目录（不必先去设置里翻） */
  onOpenStorageSettings?: () => void
  onCreateStory: () => void
  onCreateBlog: () => void
  /** 发布入口（右键菜单「发布」，打开发布确认弹窗）。 */
  onPublish?: (key: string) => void
  /** 存在待裁决冲突的本地文章键（article-sync store）。 */
  conflictKeys?: string[]
  /** 固定在列表滚动区下方的底栏（同步状态栏）。 */
  footer?: ReactNode
  t: (key: string) => string
}

/** 叙事编辑草稿封面：优先待上传本地图片，其次云端图库照片（应用草稿的封面裁剪） */
function storyEditorDraftCover(
  draft: StoryEditorDraftData,
  objectCovers: Record<string, string>,
  photos: PhotoDto[],
  cdnDomain?: string,
): { url: string | null; style?: CSSProperties } {
  const style = getStoryCoverImageStyle({ coverCrop: draft.coverCrop ?? null })
  const localObjectUrl = objectCovers[draft.id]
  if (localObjectUrl) return { url: localObjectUrl, style }
  const photoId = draft.coverPhotoId || draft.photoIds?.[0]
  if (!photoId) return { url: null, style }
  const photo = photos.find((item) => item.id === photoId)
  if (!photo) return { url: null, style }
  return { url: resolveAssetUrl(photo.thumbnailUrl || photo.url, cdnDomain), style }
}


/**
 * 本地文档列表（左栏）：结构与交互对齐叙事列表 StoryListView（compact），
 * 行内为封面帧 + 衬线标题 + mono 元信息，右键菜单提供编辑/删除；
 * 按时间排序时按「今天 / 本周 / 更早」分段，同样对齐叙事列表的列表视图。
 */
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
  onOpenStorageSettings,
  onCreateStory,
  onCreateBlog,
  onPublish,
  conflictKeys,
  footer,
  t,
}: DraftListViewProps) {
  const conflictSet = useMemo(() => new Set(conflictKeys ?? []), [conflictKeys])
  const [searchQuery, setSearchQuery] = useState('')
  const [typeFilter, setTypeFilter] = useState('')
  const [sort, setSort] = useState<LocalDraftSortPref>(readSortPref)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)

  // ── 逻辑文件夹（只存在于 localStorage，不映射磁盘目录）────────────────────
  const folders = useLocalArticleFolders((state) => state.folders)
  const assignments = useLocalArticleFolders((state) => state.assignments)
  const createFolder = useLocalArticleFolders((state) => state.createFolder)
  const renameFolder = useLocalArticleFolders((state) => state.renameFolder)
  const deleteFolder = useLocalArticleFolders((state) => state.deleteFolder)
  const assignDraft = useLocalArticleFolders((state) => state.assignDraft)

  /**
   * 当前选中的文件夹：'' = 全部（不过滤），UNFILED = 未分类，其余是文件夹 id。
   * 用字符串而不是 null 联合，是为了和既有的 `typeFilter` 一套写法保持一致。
   */
  const [folderFilter, setFolderFilter] = useState<string>(ALL_FOLDERS)
  /** 正在重命名的文件夹与其草稿名（null 表示没有在编辑）。 */
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null)
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const folderNameInputRef = useRef<HTMLInputElement | null>(null)

  // 新建 / 重命名文件夹时自动聚焦（同一枚输入框在两处复用）
  useEffect(() => {
    if (!creatingFolder && !renaming) return
    folderNameInputRef.current?.focus()
    folderNameInputRef.current?.select()
  }, [creatingFolder, renaming])

  /**
   * 选中的文件夹不存在了就退回「全部」。
   *
   * 两个来源都会踩到这里：文件夹被删掉（`folderFilter` 还指着旧 id），以及面板
   * 重新挂载时 `folderFilter` 从初始值恢复成 ALL —— 后者靠下面的判断兜住的是
   * 反方向：只要 id 不在现有文件夹里就必须离开，否则列表会一直对着一个空集合。
   */
  useEffect(() => {
    if (folderFilter === ALL_FOLDERS || folderFilter === UNFILED) return
    if (folders.some((folder) => folder.id === folderFilter)) return
    setFolderFilter(ALL_FOLDERS)
  }, [folderFilter, folders])

  const changeSort = (pref: LocalDraftSortPref) => {
    setSort(pref)
    try {
      window.localStorage.setItem(SORT_PREF_KEY, JSON.stringify(pref))
    } catch {
      // ignore quota / privacy mode errors
    }
  }

  // Ctrl+F / Cmd+F 聚焦常驻搜索框（列表不可见或焦点在列表外可编辑控件时不劫持）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'f') return
      const root = rootRef.current
      if (!root || root.offsetParent === null) return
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
  ]

  const rows = useMemo<LocalDraftRow[]>(() => {
    const normalizedSearch = searchQuery.trim().toLowerCase()
    const items: LocalDraftRow[] = []

    const matches = (title: string, content: string | undefined) =>
      !normalizedSearch ||
      title.toLowerCase().includes(normalizedSearch) ||
      (content || '').toLowerCase().includes(normalizedSearch)

    // 文件夹范围先于搜索生效：它决定「看哪一摞」，搜索只在那一摞里找。
    // 归属标注可能指向已被删掉的文件夹（`assignments` 是独立索引），这种情况
    // 一律按「未分类」处理，不会让文章凭空消失。
    const liveFolderIds = new Set(folders.map((folder) => folder.id))
    const inScope = (draftKey: string) => {
      if (folderFilter === ALL_FOLDERS) return true
      const assignedTo = assignments[draftKey]
      const folderId = assignedTo && liveFolderIds.has(assignedTo) ? assignedTo : null
      return folderFilter === UNFILED ? folderId === null : folderId === folderFilter
    }

    if (typeFilter !== 'blog' && storyDraft && inScope(storyDraft.id)) {
      const content = getEditorContent(storyDraft)
      if (matches(storyDraft.title || '', content)) {
        items.push({
          key: storyDraft.id,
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
          coverUrl: storyDraft.files?.find((file) => file.preview)?.preview || null,
        })
      }
    }

    if (typeFilter !== 'blog') {
      for (const draft of storyEditorDrafts) {
        if (!inScope(draft.id)) continue
        const content = getEditorContent(draft)
        if (!matches(draft.title || '', content)) continue
        const cover = storyEditorDraftCover(draft, storyEditorCovers, photos, cdnDomain)
        items.push({
          key: draft.id,
          title: draft.title || t('story.untitled'),
          icon: Edit3,
          status: deriveStatus(draft, remoteRefsOf(draft), conflictSet.has(draft.id), t),
          openable: true,
          onOpen: () => onOpenStoryEditor(draft),
          onDelete: () => onDeleteStoryEditorDraft(draft.id),
          onPublish: onPublish && publishKindForKey(draft.id) ? () => onPublish(draft.id) : undefined,
          time: draft.savedAt,
          createdAt: localCreatedAt(draft.createdAt, draft.savedAt),
          storyDate: localStoryDate(draft.storyDate, localCreatedAt(draft.createdAt, draft.savedAt)),
          photoCount: (draft.photoIds?.length || 0) + (draft.files?.length || 0),
          coverUrl: cover.url,
          coverStyle: cover.style,
        })
      }
    }

    if (typeFilter !== 'story') {
      for (const draft of blogDrafts) {
        if (!inScope(draft.id)) continue
        const content = getEditorContent(draft)
        if (!matches(draft.title || '', content)) continue
        items.push({
          key: draft.id,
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
          photoCount: 0,
          coverUrl: null,
        })
      }
    }

    const dir = sort.dir === 'asc' ? 1 : -1
    return items.sort((left, right) =>
      sort.key === 'title'
        ? dir * left.title.localeCompare(right.title)
        : sort.key === 'createdAt'
          ? dir * (left.createdAt - right.createdAt)
          : sort.key === 'storyDate'
            ? dir * (left.storyDate - right.storyDate)
            : dir * (left.time - right.time),
    )
  }, [
    assignments,
    blogDrafts,
    cdnDomain,
    conflictSet,
    folderFilter,
    folders,
    onDeleteBlogDraft,
    onDeleteStoryDraft,
    onDeleteStoryEditorDraft,
    onOpenBlog,
    onOpenStoryEditor,
    onPublish,
    photos,
    searchQuery,
    sort,
    storyDraft,
    storyEditorCovers,
    storyEditorDrafts,
    t,
    typeFilter,
  ])

  // 时间分组：仅按时间排序时按「今天 / 本周 / 更早」分段（对齐叙事列表的列表视图）
  const timeGroups = useMemo(() => {
    const now = new Date()
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const startOfWeek = new Date(today)
    startOfWeek.setDate(today.getDate() - today.getDay())
    const groups: { today: LocalDraftRow[]; week: LocalDraftRow[]; earlier: LocalDraftRow[] } = { today: [], week: [], earlier: [] }
    for (const row of rows) {
      const date = new Date(row.time)
      const day = new Date(date.getFullYear(), date.getMonth(), date.getDate())
      if (day >= today) groups.today.push(row)
      else if (day >= startOfWeek) groups.week.push(row)
      else groups.earlier.push(row)
    }
    return groups
  }, [rows])

  const timeSectionLabels = [
    { key: 'today' as const, label: t('story.today') },
    { key: 'week' as const, label: t('story.this_week') },
    { key: 'earlier' as const, label: t('story.earlier') },
  ]

  /**
   * 文件夹栏的计数：**只统计真实存在的文章**（不受搜索 / 类型筛选影响，否则
   * 数字会随着打字跳动，看起来像文件夹在丢东西）。悬空的归属标注在这里被忽略，
   * 与 `inScope` 的判定同源。
   */
  const folderCounts = useMemo(() => {
    const liveFolderIds = new Set(folders.map((folder) => folder.id))
    const keyToFolder = new Map<string, string | null>()
    const allKeys: string[] = []
    if (storyDraft) allKeys.push(storyDraft.id)
    for (const draft of storyEditorDrafts) allKeys.push(draft.id)
    for (const draft of blogDrafts) allKeys.push(draft.id)
    for (const key of allKeys) {
      const assignedTo = assignments[key]
      keyToFolder.set(key, assignedTo && liveFolderIds.has(assignedTo) ? assignedTo : null)
    }
    const byFolder = new Map<string, number>()
    let unfiled = 0
    for (const folderId of keyToFolder.values()) {
      if (folderId === null) unfiled += 1
      else byFolder.set(folderId, (byFolder.get(folderId) ?? 0) + 1)
    }
    return { all: allKeys.length, unfiled, byFolder }
  }, [assignments, blogDrafts, folders, storyDraft, storyEditorDrafts])

  const countAll = folderCounts.all
  const countUnfiled = folderCounts.unfiled
  const countByFolder = folderCounts.byFolder

  const hasAnyDrafts = countAll > 0
  const inFolderScope = folderFilter !== ALL_FOLDERS
  const hasActiveFilters = typeFilter !== '' || searchQuery.trim() !== '' || inFolderScope
  const hasNoMatches = hasAnyDrafts && rows.length === 0
  // 「一篇文章都没有」和「这摞里没有」是两件事：前者给新建入口，后者给清筛选。
  // 库里一篇文章都没有时，无论当前选的是哪个文件夹都给新建入口 —— 空库里的
  // 文件夹必然是空的，让用户先面对一片空白没有意义。
  const showEmptyLibrary = !hasAnyDrafts
  const sortLabel = sortOptions.find((option) => option.value === sort.key)?.label ?? ''
  const sortDirLabel = sort.dir === 'desc' ? t('admin.articleSync.sort_desc') : t('admin.articleSync.sort_asc')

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

  const renderRow = (row: LocalDraftRow) => {
    const Icon = row.icon
    const isSelected = !!selectedDraftId && selectedDraftId === row.key
    return (
      <ContextMenu key={row.key}>
        <ContextMenuTrigger asChild>
          <div
            // 行内含标题等块级内容，<button> 里不能放 <h4>，故保留带键盘处理的 role=button 容器
            role={row.openable ? 'button' : undefined}
            tabIndex={row.openable ? 0 : undefined}
            aria-label={row.openable ? row.title : undefined}
            onClick={row.openable ? row.onOpen : undefined}
            onKeyDown={(event) => {
              if (!row.openable || !row.onOpen) return
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                row.onOpen()
              }
            }}
            // 选中环用 `outline`（沿 border 外扩 1px）而不是 `ring`：ring 是 box-shadow，
            // 会落在行自身盒外，被左栏滚动容器的 clip 边和相邻行的背景切掉；outline
            // 与 border 同心，行间距（gap-[3px]，即相邻两行边框之间 2px）恰好容得下，
            // 上下左右都不会被遮住。
            className={cn(
              'group relative flex items-center gap-3 rounded-lg border px-3 py-2 outline-none transition-colors hover:border-primary/50 focus-visible:ring-2 focus-visible:ring-ring/50',
              isSelected ? 'border-primary bg-primary/5 outline-1 outline-offset-1 outline-primary' : 'border-border bg-card',
              row.openable && 'cursor-pointer',
            )}
          >
            {/* 封面帧 */}
            <div className="h-11 w-14 shrink-0 overflow-hidden rounded-md border border-border bg-muted">
              {row.coverUrl ? (
                <img src={row.coverUrl} alt="" loading="lazy" className="h-full w-full object-cover" style={row.coverStyle} />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                  <Icon size={16} />
                </div>
              )}
            </div>

            <div className="min-w-0 flex-1">
              <div className="mb-0.5 flex items-center gap-2">
                <h4 className={cn('min-w-0 flex-1 truncate font-serif text-sm transition-colors', row.openable && 'group-hover:text-primary')}>
                  {row.title}
                </h4>
                {renderStatusIcon(row.status)}
              </div>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-caption uppercase tracking-wide text-muted-foreground">
                <span className="flex items-center gap-1.5">
                  <Calendar className="size-3" />
                  {new Date(row.time).toLocaleDateString()}
                </span>
                {row.photoCount > 0 ? (
                  <span className="flex items-center gap-1.5">
                    <ImageIcon className="size-3" />
                    {row.photoCount}
                  </span>
                ) : null}
                {!row.openable ? (
                  <span className="flex items-center gap-1.5 normal-case tracking-normal">
                    <Lock className="size-3" />
                    {t('admin.read_only')}
                  </span>
                ) : null}
              </div>
            </div>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuLabel className="max-w-56 truncate">{row.title}</ContextMenuLabel>
          <ContextMenuSeparator />
          {row.openable && row.onOpen ? (
            <ContextMenuItem onSelect={row.onOpen}>
              <Edit3 className="size-3.5" />
              {t('common.edit')}
            </ContextMenuItem>
          ) : null}
          {row.onPublish ? (
            <ContextMenuItem onSelect={row.onPublish}>
              <UploadCloud className="size-3.5" />
              {t('admin.articleSync.publish')}
            </ContextMenuItem>
          ) : null}
          {/* 移到文件夹：子菜单里列现有文件夹 + 「未分类」；指向当前所在文件夹的那一项
              不显示（点它等于什么也没做）。
              **这里不提供「新建文件夹」入口**：文件夹一律由用户自己在文件夹栏里建，
              归类动作不顺手替用户造分类 —— 那样会冒出「新建文件夹」这种名字的文件夹，
              再让用户去改。还没有任何文件夹时整项隐藏（没有可移入的目标，子菜单
              只剩禁用项，不如不出现）。 */}
          {folders.length > 0 && (
            <ContextMenuSub>
              <ContextMenuSubTrigger>
                <Folder className="size-3.5" />
                {t('admin.local_folder_move')}
              </ContextMenuSubTrigger>
              <ContextMenuSubContent className="w-44">
                {folders
                  .filter((folder) => assignments[row.key] !== folder.id)
                  .map((folder) => (
                    <ContextMenuItem key={folder.id} onSelect={() => assignDraft(row.key, folder.id)}>
                      <Folder className="size-3.5" />
                      <span className="truncate">{folder.name}</span>
                    </ContextMenuItem>
                  ))}
                {assignments[row.key] ? (
                  <>
                    <ContextMenuSeparator />
                    <ContextMenuItem onSelect={() => assignDraft(row.key, null)}>
                      <X className="size-3.5" />
                      {t('admin.local_folder_unfiled')}
                    </ContextMenuItem>
                  </>
                ) : null}
              </ContextMenuSubContent>
            </ContextMenuSub>
          )}
          {onRevealInFolder ? (
            <ContextMenuItem onSelect={() => onRevealInFolder(row.key)}>
              <FolderOpen className="size-3.5" />
              {t('common.open_in_folder')}
            </ContextMenuItem>
          ) : null}
          {onOpenStorageSettings ? (
            <ContextMenuItem onSelect={onOpenStorageSettings}>
              <HardDrive className="size-3.5" />
              {t('common.storage_location')}
            </ContextMenuItem>
          ) : null}
          <ContextMenuItem variant="destructive" onSelect={row.onDelete}>
            <Trash2 className="size-3.5" />
            {t('common.delete')}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    )
  }

  return (
    <TooltipProvider delayDuration={300}>
      <div ref={rootRef} className="flex flex-1 flex-col overflow-hidden">
        {/* 工具栏：常驻搜索 + 类型筛选 + 排序菜单（字段与方向合并） */}
        <div className="mx-3 shrink-0 space-y-2 pb-3">
          <div className="relative flex items-center">
            <Search
              size={14}
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              ref={searchInputRef}
              type="text"
              placeholder={t('admin.search_placeholder')}
              aria-label={t('common.search')}
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && searchQuery) {
                  event.preventDefault()
                  setSearchQuery('')
                }
              }}
              className="h-7 rounded-md bg-card pl-8 pr-8 text-xs"
            />
            {searchQuery ? (
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={() => {
                  setSearchQuery('')
                  searchInputRef.current?.focus()
                }}
                className="absolute right-1.5 text-muted-foreground"
                title={t('admin.clear_filters')}
                aria-label={t('admin.clear_filters')}
              >
                <X />
              </Button>
            ) : null}
          </div>
          <div className="flex items-center gap-1.5">
            <Select
              value={typeFilter || 'all'}
              onValueChange={(value) => setTypeFilter(value === 'all' ? '' : value)}
            >
              <SelectTrigger className="h-7 min-w-0 flex-1 text-xs" aria-label={t('admin.local_all_types')}>
                <SelectValue placeholder={t('admin.local_all_types')} />
              </SelectTrigger>
              <SelectContent>
                {typeOptions.map((option) => (
                  <SelectItem key={option.value || 'all'} value={option.value || 'all'}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <DropdownMenu>
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="outline"
                      size="icon-sm"
                      className="shrink-0"
                      aria-label={`${t('admin.articleSync.sort_menu')}: ${sortLabel} · ${sortDirLabel}`}
                    >
                      <ArrowDownUp />
                    </Button>
                  </DropdownMenuTrigger>
                </TooltipTrigger>
                <TooltipContent side="top">{`${sortLabel} · ${sortDirLabel}`}</TooltipContent>
              </Tooltip>
              <DropdownMenuContent align="end" className="w-44">
                <DropdownMenuLabel>{t('admin.articleSync.sort_menu')}</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={sort.key}
                  onValueChange={(value) => changeSort({ key: value as LocalDraftSortKey, dir: sort.dir })}
                >
                  {sortOptions.map((option) => (
                    <DropdownMenuRadioItem key={option.value} value={option.value}>
                      {option.label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
                <DropdownMenuSeparator />
                <DropdownMenuRadioGroup
                  value={sort.dir}
                  onValueChange={(value) => changeSort({ key: sort.key, dir: value === 'asc' ? 'asc' : 'desc' })}
                >
                  <DropdownMenuRadioItem value="desc">{t('admin.articleSync.sort_desc')}</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="asc">{t('admin.articleSync.sort_asc')}</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            {/* 新建文件夹就排在这一行：它跟「类型 / 排序」一样是「怎么看待这批文章」
                的操作，本来就该在同一排，而不是另起一行加个分区标题。原先那一行
                标题只为了放这一枚按钮，白白吃掉一整行高度（左栏只有 340px 宽，
                纵向更金贵）。 */}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="outline"
                  size="icon-sm"
                  className="shrink-0"
                  onClick={() => {
                    setRenaming(null)
                    setNewFolderName('')
                    setCreatingFolder(true)
                  }}
                  aria-label={t('admin.local_folder_new')}
                >
                  <FolderPlus />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top">{t('admin.local_folder_new')}</TooltipContent>
            </Tooltip>
          </div>
        </div>

        {/* ── 逻辑文件夹栏 ──────────────────────────────────────────────────
            「全部 / 未分类 / 各文件夹」三档，单选切换（不是树：本地文章的分类本来
            就浅，「哪一摞」一个维度就够，做嵌套只会让拖拽与计数变复杂）。
            文件夹只存在 localStorage 索引里，跟磁盘目录无关 —— 见 store 顶部注释。
            编辑态（新建 / 重命名）复用同一枚输入框，两者互斥。
            没有分区标题：入口（新建）已经并进上面那排工具栏，文件夹名自己就说明
            了这是什么，再挂一行「文件夹」只会重复。
            间距也一并收紧（原先是 pb-3 之后再 mb-2），让「工具栏 / 文件夹 / 文章」
            三段读起来是一叠，而不是三个各自为政的块。 */}
        <div className="mx-3 mb-3 shrink-0 space-y-0.5">
          {creatingFolder && (
            <div className="flex items-center gap-1 px-1 py-0.5">
              <Folder size={14} className="shrink-0 text-muted-foreground" />
              <Input
                ref={folderNameInputRef}
                type="text"
                value={newFolderName}
                placeholder={t('admin.local_folder_name_placeholder')}
                aria-label={t('admin.local_folder_new')}
                onChange={(event) => setNewFolderName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    setCreatingFolder(false)
                    setNewFolderName('')
                    return
                  }
                  if (event.key !== 'Enter') return
                  event.preventDefault()
                  const name = newFolderName.trim()
                  if (!name) return
                  // 刻意**不**自动切到新文件夹：刚建好的文件夹必然是空的，切过去
                  // 只会看到「没有匹配的结果」。留在原地，用户用右键「移动到文件夹」
                  // 把文章放进去之后它会自己出现在那一摞里。
                  createFolder(name)
                  setCreatingFolder(false)
                  setNewFolderName('')
                }}
                className="h-6 flex-1 rounded bg-card px-1.5 text-xs"
              />
              <Button
                variant="ghost"
                size="icon-xs"
                className="shrink-0 text-muted-foreground"
                onClick={() => {
                  setCreatingFolder(false)
                  setNewFolderName('')
                }}
                aria-label={t('common.cancel')}
              >
                <X />
              </Button>
            </div>
          )}

          {/* 文件夹多了不能把文章列表挤没：上限 28vh 后自己滚（左栏总高有限） */}
          <div className="custom-scrollbar flex max-h-[28vh] flex-col overflow-y-auto">
            {[
              { id: ALL_FOLDERS, label: t('admin.local_folder_all'), count: countAll },
              { id: UNFILED, label: t('admin.local_folder_unfiled'), count: countUnfiled },
              ...folders.map((folder) => ({
                id: folder.id,
                label: folder.name,
                count: countByFolder.get(folder.id) ?? 0,
              })),
            ].map((entry) => {
              const active = folderFilter === entry.id
              const folder = folders.find((item) => item.id === entry.id)
              return (
                <div key={entry.id} className="group/folder relative flex items-center">
                  {renaming?.id === entry.id ? (
                    <div className="flex w-full items-center gap-1 px-1 py-0.5">
                      <Folder size={14} className="shrink-0 text-muted-foreground" />
                      <Input
                        ref={folderNameInputRef}
                        type="text"
                        value={renaming.name}
                        aria-label={t('admin.local_folder_rename')}
                        onChange={(event) => setRenaming({ id: entry.id, name: event.target.value })}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape') {
                            event.preventDefault()
                            setRenaming(null)
                            return
                          }
                          if (event.key !== 'Enter') return
                          event.preventDefault()
                          const ok = renameFolder(entry.id, renaming.name)
                          if (!ok) return
                          setRenaming(null)
                        }}
                        onBlur={() => setRenaming(null)}
                        className="h-6 flex-1 rounded bg-card px-1.5 text-xs"
                      />
                    </div>
                  ) : (
                    <ContextMenu>
                      <ContextMenuTrigger asChild>
                        <button
                          type="button"
                          onClick={() => setFolderFilter(entry.id)}
                          onDoubleClick={() => {
                            if (!folder) return
                            setRenaming({ id: folder.id, name: folder.name })
                          }}
                          className={cn(
                            'flex min-w-0 flex-1 items-center gap-1.5 rounded px-1.5 py-1 text-left text-xs transition-colors',
                            active ? 'bg-primary/10 font-medium text-primary' : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
                          )}
                        >
                          {/* 图标要能区分「范围」和「容器」：真实文件夹用文件夹图标；
                              「全部文章」用堆叠、 「未分类」用收件匣 —— 两者都不是文件夹，
                              用同一枚会发现它们看起来像两个同级文件夹。原先这里用
                              FileArchive，又正好与文章行「只读」那枚图标撞脸。 */}
                          {folder
                            ? <Folder size={14} className="shrink-0" />
                            : entry.id === UNFILED
                              ? <Inbox size={14} className="shrink-0" />
                              : <Layers size={14} className="shrink-0" />}
                          <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                          <span className="shrink-0 font-mono text-caption tabular-nums opacity-70">{entry.count}</span>
                        </button>
                      </ContextMenuTrigger>
                      {/* 改名 / 删除走右键菜单，而不是 hover 才出现的「…」按钮：
                          悬停显现的图标在键盘操作与触屏上等于不存在，文件夹行本来就窄、
                          再塞一枚按钮会把名字挤掉。双击也能直接改名（与文件管理器同惯例）。 */}
                      {folder && (
                        <ContextMenuContent className="w-40">
                          <ContextMenuItem onSelect={() => setRenaming({ id: folder.id, name: folder.name })}>
                            <Pencil className="size-3.5" />
                            {t('admin.local_folder_rename')}
                          </ContextMenuItem>
                          <ContextMenuSeparator />
                          <ContextMenuItem
                            variant="destructive"
                            onSelect={() => {
                              deleteFolder(folder.id)
                              if (folderFilter === folder.id) setFolderFilter(ALL_FOLDERS)
                            }}
                          >
                            <Trash2 className="size-3.5" />
                            {t('admin.local_folder_delete')}
                          </ContextMenuItem>
                        </ContextMenuContent>
                      )}
                    </ContextMenu>
                  )}
                </div>
              )
            })}
          </div>
        </div>

        <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto px-3">
          {loading ? (
            <AdminLoading text={t('common.loading')} className="min-h-[320px]" />
          ) : hasNoMatches ? (
            <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-border bg-card/50 px-4 py-20 text-center">
              <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-xl border border-border bg-muted text-muted-foreground">
                <Search size={20} />
              </div>
              <p className="mb-4 text-xs text-muted-foreground">
                {t('admin.no_drafts_match_filters')}
              </p>
              {hasActiveFilters && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setSearchQuery('')
                    setTypeFilter('')
                    setFolderFilter(ALL_FOLDERS)
                  }}
                  className="gap-1.5"
                >
                  <X />
                  {t('admin.clear_filters')}
                </Button>
              )}
            </div>
          ) : showEmptyLibrary ? (
            <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-border bg-card/50 px-4 py-20 text-center">
              <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-xl border border-border bg-muted text-muted-foreground">
                <FileArchive size={20} />
              </div>
              <h3 className="mb-1 text-sm font-semibold">{t('admin.local_drafts')}</h3>
              <p className="mb-4 text-xs text-muted-foreground">
                {t('admin.drafts_hint')}
              </p>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" onClick={onCreateStory} className="gap-1.5">
                  <BookOpen />
                  {t('ui.create_story')}
                </Button>
                <Button variant="outline" size="sm" onClick={onCreateBlog} className="gap-1.5">
                  <BookText />
                  {t('ui.create_blog')}
                </Button>
              </div>
            </div>
          ) : sort.key === 'savedAt' ? (
            // 按最近保存排序时保留「今天 / 本周 / 更早」分组，组内遵循当前排序方向（对齐叙事列表）
            <div className="space-y-2 pb-2">
              {timeSectionLabels.map(({ key, label }) => {
                const items = timeGroups[key]
                if (items.length === 0) return null
                return (
                  <div key={key}>
                    <div className="mb-2 flex items-center gap-2 px-1 pt-1">
                      <span className="text-caption font-bold uppercase tracking-[0.2em] text-muted-foreground/60">{label}</span>
                      <div className="h-px flex-1 bg-border/40" />
                    </div>
                    {/* 行间距是 3px 而不是 2px：选中环沿边框再外扩 1px，
                        间距太小会让相邻两行的环贴在一起、看起来被对方压掉一半。 */}
                    <div className="flex flex-col gap-[3px]">
                      {items.map(renderRow)}
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="flex flex-col gap-[3px] pb-2">{rows.map(renderRow)}</div>
          )}
        </div>

        {footer ? <div className="shrink-0">{footer}</div> : null}
      </div>
    </TooltipProvider>
  )
}
