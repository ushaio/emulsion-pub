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
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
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

type LocalDraftSortKey = 'savedAt' | 'createdAt' | 'storyDate' | 'title'
type LocalDraftSortDir = 'asc' | 'desc'

interface LocalDraftSortPref {
  key: LocalDraftSortKey
  dir: LocalDraftSortDir
}

const SORT_PREF_KEY = 'mo-gallery:journal:local-sort'
const ARTICLE_DRAG_TYPE = 'application/x-emulsion-article'
const ROOT_DROP_TARGET = 'article-root'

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
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set())
  const [draggingKey, setDraggingKey] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const previewRef = useRef<DraftArticleHoverPreviewHandle | null>(null)
  const draggedArticle = useRef<string | null>(null)
  const expandTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hoveredFolder = useRef<string | null>(null)
  const suppressOpen = useRef(false)

  useEffect(() => () => {
    if (expandTimer.current) clearTimeout(expandTimer.current)
  }, [])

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
    setCollapsedFolders(current => new Set([...current].filter(id => !parents.has(id))))
  }, [selectedDraftId, assignments, folders])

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
  }, [rows, collapsedFolders, boardActive, timelineActive])

  type TreeEntry = { kind: 'folder'; folder: LocalArticleFolder; children: TreeEntry[] } | { kind: 'article'; row: LocalDraftRow }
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
      const title = (entry: TreeEntry) => entry.kind === 'folder' ? entry.folder.name : entry.row.title
      const time = (entry: TreeEntry) => entry.kind === 'folder' ? entry.folder.createdAt : sort.key === 'createdAt' ? entry.row.createdAt : sort.key === 'storyDate' ? entry.row.storyDate : entry.row.time
      return entries.sort((a, b) => (sort.dir === 'asc' ? 1 : -1) * (sort.key === 'title' ? title(a).localeCompare(title(b)) : time(a) - time(b)))
    }
    return build()
  }, [rows, folders, assignments, searchQuery, sort])

  const sortLabel = sortOptions.find(option => option.value === sort.key)?.label
  const sortDirLabel = sort.dir === 'desc' ? t('admin.articleSync.sort_desc') : t('admin.articleSync.sort_asc')
  const searching = searchQuery.trim() !== ''
  const filtered = searching || typeFilter !== ''
  const hasDocuments = !!storyDraft || storyEditorDrafts.length > 0 || blogDrafts.length > 0

  const expandAncestors = (id?: string) => {
    const expanded = id ? [...folderPaths.get(id)!.ancestors, id] : []
    setCollapsedFolders(current => new Set([...current].filter(key => !expanded.includes(key))))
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

  const clearDropTarget = () => {
    if (expandTimer.current) clearTimeout(expandTimer.current)
    expandTimer.current = null
    hoveredFolder.current = null
    setDropTarget(null)
  }

  const finishDrag = () => {
    clearDropTarget()
    draggedArticle.current = null
    setDraggingKey(null)
  }

  const dragOverFolder = (event: DragEvent<HTMLElement>, folderId: string | null) => {
    if (!draggedArticle.current || !event.dataTransfer.types.includes(ARTICLE_DRAG_TYPE)) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    const target = folderId ?? ROOT_DROP_TARGET
    setDropTarget(target)
    if (hoveredFolder.current === target) return
    if (expandTimer.current) clearTimeout(expandTimer.current)
    hoveredFolder.current = target
    if (folderId && collapsedFolders.has(folderId)) {
      expandTimer.current = setTimeout(() => {
        setCollapsedFolders(current => {
          const next = new Set(current)
          next.delete(folderId)
          return next
        })
        expandTimer.current = null
      }, 600)
    }
  }

  const leaveDropTarget = (event: DragEvent<HTMLElement>) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
    clearDropTarget()
  }

  const dropArticle = (event: DragEvent<HTMLElement>, folderId: string | null) => {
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
    expandAncestors(folderId ?? undefined)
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
          <div className="draft-sidebar-row group/draft pr-1" data-active={selected} data-dragging={draggingKey === row.key}>
            <button
              type="button"
              onPointerEnter={event => {
                if (event.pointerType === 'touch' || draggedArticle.current) return
                previewRef.current?.enter({ ...row, savedAt: row.time, status: row.status?.label }, event.currentTarget)
              }}
              onPointerLeave={() => previewRef.current?.leave()}
              onFocus={event => {
                if (event.currentTarget.matches(':focus-visible')) previewRef.current?.enter({ ...row, savedAt: row.time, status: row.status?.label }, event.currentTarget, true)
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
    const moveTo = (parentId?: string) => {
      if (!moveFolder(folder.id, parentId)) {
        toast.error(t('admin.local_folder_move_failed'))
        return
      }
      expandAncestors(parentId)
    }
    return <>
      <Item onSelect={() => startFolderCreation(folder.id)}><FolderPlus />{t('admin.local_subfolder_new')}</Item>
      <Item onSelect={() => {
        setCreating(null)
        setRenaming({ id: folder.id, name: folder.name })
      }}><Pencil />{t('admin.local_folder_rename')}</Item>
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
      <Item variant="destructive" onSelect={() => {
        if (!deleteFolder(folder.id)) toast.error(t('admin.local_folder_delete_conflict'))
      }}><Trash2 />{t('admin.local_folder_delete_keep')}</Item>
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
      const expanded = searching || !collapsedFolders.has(folder.id)
      const toggle = () => setCollapsedFolders(current => {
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
              onDragOver={event => dragOverFolder(event, folder.id)}
              onDragLeave={leaveDropTarget}
              onDrop={event => dropArticle(event, folder.id)}
            >
              <button
                type="button"
                data-folder-button={folder.id}
                aria-expanded={expanded}
                disabled={searching}
                aria-controls={`${sectionId}-${folder.id}`}
                className="flex min-h-8 min-w-0 flex-1 items-center gap-1.5 rounded-[5px] py-1 text-left"
                style={{ paddingInlineStart: 8 + depth * 14 }}
                onClick={toggle}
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
        <ul id={`${sectionId}-${folder.id}`} hidden={!expanded} className="space-y-0.5">
          {renderTree(children, folder.id, depth + 1)}
          {children.length === 0 && creating?.parentId !== folder.id && <li className="py-1.5 text-xs text-muted-foreground" style={{ paddingInlineStart: 28 + (depth + 1) * 14 }}>{t('admin.local_folder_empty')}</li>}
        </ul>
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
      onKeyDownCapture={event => { if (event.key === 'Escape') previewRef.current?.close() }}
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
              <Button variant="ghost" size="icon-sm" className={cn('shrink-0 text-muted-foreground', typeFilter && 'bg-accent text-accent-foreground')} aria-label={`${t('admin.local_view_options')}: ${sortLabel} · ${sortDirLabel}`}><ArrowDownUp /></Button>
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
              <DropdownMenuSeparator />
              <DropdownMenuRadioGroup value={sort.dir} onValueChange={value => changeSort({ key: sort.key, dir: value === 'asc' ? 'asc' : 'desc' })}>
                <DropdownMenuRadioItem value="desc">{t('admin.articleSync.sort_desc')}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="asc">{t('admin.articleSync.sort_asc')}</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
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
    </div>
  </TooltipProvider>
}
