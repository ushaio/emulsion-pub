'use client'

import { ScrollArea } from '@/components/ui/scroll-area'
import { useEffect, useMemo, useRef, useState } from 'react'
import { hasEditorContent } from '@mo-gallery/api-client'
import { editorRecordMarkdown } from '@/lib/editor/mo-content'
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Calendar,
  Edit3,
  Eye,
  EyeOff,
  FileText,
  Image as ImageIcon,
  LayoutGrid,
  List,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react'
import { AdminLoading } from '@/components/admin/AdminLoading'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { cn } from '@/lib/utils'
import type { StoryDto } from '@/lib/api/types'
import { resolveAssetUrl } from '@/lib/api/core'
import { countStoryCharacters } from '@/lib/content/story-rich-content'
import { getMilkdownText } from '@mo-gallery/milkdown/media'
import { getStoryCoverImageStyle, getStoryCoverPhoto } from '@/lib/content/story-cover'

type StoryViewMode = 'grid' | 'list'
type StorySortKey = 'updated' | 'createdAt' | 'storyDate'
type StorySortDir = 'asc' | 'desc'

interface StorySortPref {
  key: StorySortKey
  dir: StorySortDir
}

const VIEW_MODE_KEY = 'mo-gallery:journal:story-view'
const SORT_PREF_KEY = 'mo-gallery:journal:story-sort'

function getStoryCharacterCount(story: StoryDto): number {
  if (!hasEditorContent(story, story.editorType)) return 0
  const content = editorRecordMarkdown(story)
  return story.editorType === 'milkdown' || story.editorType === 'mo-editor'
    ? getMilkdownText(content).length
    : countStoryCharacters(content)
}

function readViewMode(): StoryViewMode {
  try {
    return window.localStorage.getItem(VIEW_MODE_KEY) === 'list' ? 'list' : 'grid'
  } catch {
    return 'grid'
  }
}

function readSortPref(): StorySortPref {
  try {
    const raw = window.localStorage.getItem(SORT_PREF_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StorySortPref>
      return {
        key: parsed.key === 'storyDate' ? 'storyDate' : parsed.key === 'createdAt' ? 'createdAt' : 'updated',
        dir: parsed.dir === 'asc' ? 'asc' : 'desc',
      }
    }
  } catch {
    // ignore quota / privacy mode errors
  }
  return { key: 'updated', dir: 'desc' }
}

interface StoryListViewProps {
  stories: StoryDto[]
  loading: boolean
  statusFilter: string
  onStatusFilterChange: (value: string) => void
  selectedStoryId?: string | null
  compact?: boolean
  onCreateStory: () => void
  onEditStory: (story: StoryDto) => void
  onTogglePublish: (story: StoryDto) => void
  onRequestDelete: (storyId: string) => void
  t: (key: string) => string
  cdnDomain?: string
  onRefresh?: () => void
  /** 只读浏览：隐藏发布开关与删除入口（叙事页签降级为服务器现状视图）。 */
  readOnly?: boolean
}

export function StoryListView({
  stories,
  loading,
  statusFilter,
  onStatusFilterChange,
  selectedStoryId,
  compact = false,
  onCreateStory,
  onEditStory,
  onTogglePublish,
  onRequestDelete,
  t,
  cdnDomain,
  onRefresh,
  readOnly = false,
}: StoryListViewProps) {
  const [searchQuery, setSearchQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [sort, setSort] = useState<StorySortPref>(readSortPref)
  const [viewMode, setViewMode] = useState<StoryViewMode>(readViewMode)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)

  const changeViewMode = (mode: StoryViewMode) => {
    setViewMode(mode)
    try {
      window.localStorage.setItem(VIEW_MODE_KEY, mode)
    } catch {
      // ignore quota / privacy mode errors
    }
  }

  const changeSort = (pref: StorySortPref) => {
    setSort(pref)
    try {
      window.localStorage.setItem(SORT_PREF_KEY, JSON.stringify(pref))
    } catch {
      // ignore quota / privacy mode errors
    }
  }

  const toggleSearchOpen = () => {
    setSearchOpen((prev) => {
      if (prev) setSearchQuery('')
      return !prev
    })
  }

  // Ctrl+F / Cmd+F 展开并聚焦搜索框；列表不可见（折叠/编辑态）或焦点在其他
  // 可编辑控件时不劫持按键。列表折叠后仍保持挂载，用 offsetParent 判定可见性。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'f') return
      const root = rootRef.current
      if (!root || root.offsetParent === null) return
      const target = event.target as HTMLElement | null
      const isEditableTarget = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      if (isEditableTarget && !(target && root.contains(target))) return
      event.preventDefault()
      setSearchOpen(true)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus()
  }, [searchOpen])

  const statusOptions = [
    { value: '', label: t('admin.all_status') },
    { value: 'published', label: t('admin.published') },
    { value: 'draft', label: t('admin.draft') },
  ]

  const sortOptions = [
    { value: 'updated', label: t('admin.story_sort_updated') },
    { value: 'createdAt', label: t('admin.story_sort_created') },
    { value: 'storyDate', label: t('admin.story_sort_story_date') },
  ]

  const filteredStories = useMemo(() => {
    const normalizedSearch = searchQuery.trim().toLowerCase()

    const matched = stories.filter((story) => {
      const matchesStatus = (() => {
        if (!statusFilter) return true
        if (statusFilter === 'published') return story.isPublished
        if (statusFilter === 'draft') return !story.isPublished
        return true
      })()

      const matchesSearch =
        !normalizedSearch ||
        (story.title || '').toLowerCase().includes(normalizedSearch)

      return matchesStatus && matchesSearch
    })

    const dir = sort.dir === 'asc' ? 1 : -1
    const timeOf = (story: StoryDto) =>
      new Date(
        sort.key === 'storyDate'
          ? story.storyDate
          : sort.key === 'createdAt'
            ? story.createdAt
            : (story.updatedAt || story.createdAt),
      ).getTime()
    return [...matched].sort((a, b) => dir * (timeOf(a) - timeOf(b)))
  }, [stories, statusFilter, searchQuery, sort])

  const hasActiveFilters = !!statusFilter || !!searchQuery.trim()

  const hasNoStories = stories.length === 0
  const hasNoMatches = stories.length > 0 && filteredStories.length === 0
  // master-detail 窄栏下强制列表视图（grid 卡片在窄栏无意义）
  const effectiveViewMode: StoryViewMode = compact ? 'list' : viewMode

  const timeGroups = useMemo(() => {
    const now = new Date()
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const startOfWeek = new Date(today)
    startOfWeek.setDate(today.getDate() - today.getDay())
    const groups: { today: StoryDto[]; week: StoryDto[]; earlier: StoryDto[] } = { today: [], week: [], earlier: [] }
    for (const story of filteredStories) {
      const date = new Date(story.updatedAt || story.createdAt)
      const day = new Date(date.getFullYear(), date.getMonth(), date.getDate())
      if (day >= today) groups.today.push(story)
      else if (day >= startOfWeek) groups.week.push(story)
      else groups.earlier.push(story)
    }
    return groups
  }, [filteredStories])

  const timeSectionLabels = [
    { key: 'today' as const, label: t('story.today') },
    { key: 'week' as const, label: t('story.this_week') },
    { key: 'earlier' as const, label: t('story.earlier') },
  ]

  const statusBadge = (story: StoryDto) => (
    <Badge
      variant={story.isPublished ? 'secondary' : 'outline'}
      className="absolute right-2 top-1.5 z-10 h-auto shrink-0 px-1.5 py-0.5 text-[10px]"
    >
      {story.isPublished ? t('admin.published') : t('admin.draft')}
    </Badge>
  )

  const searchIconButton = (
    <Button
      variant="outline"
      size="icon-sm"
      onClick={toggleSearchOpen}
      className={cn('shrink-0', (searchQuery || searchOpen) && 'border-primary text-primary')}
      title={t('common.search')}
      aria-pressed={searchOpen}
    >
      <Search className="h-3.5 w-3.5" />
    </Button>
  )

  const sortDirectionButton = (
    <Button
      variant="outline"
      size="icon-sm"
      onClick={() => changeSort({ key: sort.key, dir: sort.dir === 'desc' ? 'asc' : 'desc' })}
      className="shrink-0"
      title={sort.dir === 'desc' ? t('admin.story_sort_desc_hint') : t('admin.story_sort_asc_hint')}
    >
      {sort.dir === 'desc' ? <ArrowDown className="h-3.5 w-3.5" /> : <ArrowUp className="h-3.5 w-3.5" />}
    </Button>
  )

  const renderStoryListItem = (story: StoryDto) => {
    const coverPhoto = getStoryCoverPhoto(story)
    const isSelected = selectedStoryId === story.id
    return (
      <ContextMenu key={story.id}>
        <ContextMenuTrigger asChild>
          <Button
            variant="ghost"
            onClick={() => onEditStory(story)}
            className={`group relative h-auto w-full items-center justify-start gap-3 rounded-lg border text-left transition-colors hover:bg-muted/40 hover:border-primary/50 ${compact ? 'px-3 py-2' : 'px-4 py-3'}`}
            style={{
              borderColor: isSelected ? 'var(--primary)' : 'var(--border)',
              backgroundColor: isSelected
                ? 'color-mix(in srgb, var(--primary) 6%, transparent)'
                : 'var(--card)',
              boxShadow: isSelected ? '0 0 0 1px var(--primary)' : undefined,
            }}
          >
            {statusBadge(story)}
            {/* 封面帧 */}
            <div
              className={`shrink-0 overflow-hidden rounded-md border ${compact ? 'h-11 w-14' : 'h-16 w-24'}`}
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--muted)' }}
            >
              {coverPhoto ? (
                <img
                  src={resolveAssetUrl(coverPhoto.thumbnailUrl || coverPhoto.url, cdnDomain)}
                  alt=""
                  className="h-full w-full object-cover"
                  loading="lazy"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center">
                  <BookOpen className={compact ? 'h-4 w-4' : 'h-5 w-5'} style={{ color: 'var(--muted-foreground)' }} />
                </div>
              )}
            </div>

            <div className="min-w-0 flex-1">
              <div className={`flex items-center gap-2 ${compact ? 'mb-0.5' : 'mb-1'}`}>
                <h4 className={`truncate font-serif transition-colors group-hover:text-primary ${compact ? 'pr-10 text-sm' : 'pr-12 text-lg'}`}>
                  {story.title || t('story.untitled')}
                </h4>
              </div>
              <div
                className={`flex flex-wrap items-center gap-y-1 font-mono text-[10px] uppercase tracking-wide ${compact ? 'gap-x-2.5' : 'gap-x-4'}`}
                style={{ color: 'var(--muted-foreground)' }}
              >
                <span className="flex items-center gap-1.5">
                  <Calendar className="h-3 w-3" />
                  {new Date(story.createdAt).toLocaleDateString()}
                </span>
                {compact ? null : (
                  <span className="flex items-center gap-1.5">
                    <FileText className="h-3 w-3" />
                    {getStoryCharacterCount(story)} {t('admin.characters')}
                  </span>
                )}
                {story.photos && story.photos.length > 0 ? (
                  <span className="flex items-center gap-1.5">
                    <ImageIcon className="h-3 w-3" />
                    {story.photos.length}
                  </span>
                ) : null}
              </div>
            </div>
          </Button>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuLabel className="max-w-56 truncate">
            {story.title || t('story.untitled')}
          </ContextMenuLabel>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={() => onEditStory(story)}>
            <Edit3 className="size-3.5" />
            {readOnly ? t('common.view') : t('common.edit')}
          </ContextMenuItem>
          {readOnly ? null : (
            <ContextMenuItem onSelect={() => onTogglePublish(story)}>
              {story.isPublished ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
              {story.isPublished ? t('story.unpublish') : t('story.publish')}
            </ContextMenuItem>
          )}
          {readOnly ? null : (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem variant="destructive" onSelect={() => onRequestDelete(story.id)}>
                <Trash2 className="size-3.5" />
                {t('common.delete')}
              </ContextMenuItem>
            </>
          )}
        </ContextMenuContent>
      </ContextMenu>
    )
  }

  return (
    <div ref={rootRef} className="flex flex-1 flex-col gap-4 overflow-hidden">
      {/* 窄栏的新增入口位于页面标题栏；宽布局仍保留自身操作区。
          搜索默认只展示图标，点击后在工具行下方展开搜索行。 */}
      <div className={`shrink-0 ${compact ? 'mx-3 pb-3' : 'pb-4'}`}>
        <div className={`flex items-center ${compact ? 'flex-wrap gap-1.5' : 'flex-wrap justify-between gap-3'}`}>
          {compact ? (
            <>
              {/* Radix Select 不接受空字符串项值，'all' 哨兵对应「全部状态」 */}
              <Select
                value={statusFilter || 'all'}
                onValueChange={(value) => onStatusFilterChange(value === 'all' ? '' : value)}
              >
                <SelectTrigger className="h-7 min-w-0 flex-1 text-xs" aria-label={t('admin.all_status')}>
                  <SelectValue placeholder={t('admin.all_status')} />
                </SelectTrigger>
                <SelectContent>
                  {statusOptions.map((option) => (
                    <SelectItem key={option.value || 'all'} value={option.value || 'all'}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select
                value={sort.key}
                onValueChange={(value) => changeSort({ key: value as StorySortKey, dir: sort.dir })}
              >
                <SelectTrigger className="h-7 min-w-0 flex-1 text-xs" aria-label={t('admin.story_sort_updated')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {sortOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {sortDirectionButton}
              {onRefresh && (
                <Button
                  variant="outline"
                  size="icon-sm"
                  onClick={onRefresh}
                  className="shrink-0"
                  title={t('common.refresh')}
                  aria-label={t('common.refresh')}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </Button>
              )}
              {searchIconButton}
            </>
          ) : (
            <>
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3">
                {searchIconButton}
                <Select
                  value={statusFilter || 'all'}
                  onValueChange={(value) => onStatusFilterChange(value === 'all' ? '' : value)}
                >
                  <SelectTrigger className="h-7 w-32 text-xs" aria-label={t('admin.all_status')}>
                    <SelectValue placeholder={t('admin.all_status')} />
                  </SelectTrigger>
                  <SelectContent>
                    {statusOptions.map((option) => (
                      <SelectItem key={option.value || 'all'} value={option.value || 'all'}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select
                  value={sort.key}
                  onValueChange={(value) => changeSort({ key: value as StorySortKey, dir: sort.dir })}
                >
                  <SelectTrigger className="h-7 w-32 text-xs" aria-label={t('admin.story_sort_updated')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {sortOptions.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {sortDirectionButton}
              </div>
              <div className="flex items-center gap-2">
                {onRefresh && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={onRefresh}
                    className="gap-1.5"
                    title={t('common.refresh')}
                    aria-label={t('common.refresh')}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </Button>
                )}
                <div
                  className="flex items-center gap-0.5 rounded-md border p-0.5"
                  style={{ borderColor: 'var(--border)' }}
                >
                  {([
                    { mode: 'grid' as const, icon: LayoutGrid, label: t('admin.grid_view') },
                    { mode: 'list' as const, icon: List, label: t('admin.list_view') },
                  ]).map(({ mode, icon: Icon, label }) => (
                    <Button
                      key={mode}
                      variant={viewMode === mode ? 'secondary' : 'ghost'}
                      size="icon-xs"
                      onClick={() => changeViewMode(mode)}
                      title={label}
                      aria-label={label}
                      aria-pressed={viewMode === mode}
                    >
                      <Icon className="h-3.5 w-3.5" />
                    </Button>
                  ))}
                </div>
                <Button onClick={onCreateStory} size="sm" className="gap-1.5">
                  <Plus className="h-3.5 w-3.5" />
                  {t('ui.create_story')}
                </Button>
              </div>
            </>
          )}
        </div>

        {searchOpen ? (
          <div className="relative mt-2 flex items-center">
            <Search
              size={14}
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2"
              style={{ color: 'var(--muted-foreground)' }}
            />
            <Input
              ref={searchInputRef}
              type="text"
              placeholder={t('admin.search_placeholder')}
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') toggleSearchOpen()
              }}
              className="h-7 rounded-md bg-card pl-8 pr-8 text-xs"
            />
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={toggleSearchOpen}
              className="absolute right-1.5 text-muted-foreground"
              title={t('common.close')}
              aria-label={t('common.close')}
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
        ) : null}
      </div>

      <ScrollArea className="flex-1" contentClassName="px-3">
        {loading ? (
          <AdminLoading text={t('common.loading')} className="min-h-[320px]" />
        ) : hasNoStories || hasNoMatches ? (
          <div
            className="flex flex-col items-center justify-center rounded-lg border border-dashed px-4 py-20 text-center"
            style={{ borderColor: 'var(--border)', backgroundColor: 'color-mix(in srgb, var(--card) 50%, transparent)' }}
          >
            <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-xl border" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--muted)' }}>
              {hasNoStories ? (
                <BookOpen className="h-6 w-6" style={{ color: 'var(--muted-foreground)' }} />
              ) : (
                <Search className="h-6 w-6" style={{ color: 'var(--muted-foreground)' }} />
              )}
            </div>
            {hasNoStories ? (
              <>
                <h3 className="mb-1 text-sm font-semibold">{t('ui.no_story')}</h3>
                <p className="mb-4 text-xs" style={{ color: 'var(--muted-foreground)' }}>
                  {t('admin.no_stories')}
                </p>
                {readOnly ? null : (
                  <Button variant="outline" size="sm" onClick={onCreateStory} className="gap-1.5">
                    <Plus className="h-3.5 w-3.5" />
                    {t('ui.create_story')}
                  </Button>
                )}
              </>
            ) : (
              <>
                <p className="mb-4 text-xs" style={{ color: 'var(--muted-foreground)' }}>
                  {t('admin.no_albums_match_filters') || 'No stories match the current filters'}
                </p>
                {hasActiveFilters && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setSearchQuery('')
                      onStatusFilterChange('')
                    }}
                    className="gap-1.5"
                  >
                    <X className="h-3.5 w-3.5" />
                    {t('admin.clear_filters')}
                  </Button>
                )}
              </>
            )}
          </div>
        ) : effectiveViewMode === 'grid' ? (
          <div className="grid grid-cols-1 gap-4 pb-2 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {filteredStories.map((story) => {
              const coverPhoto = getStoryCoverPhoto(story)
              const isSelected = selectedStoryId === story.id
              return (
                <div
                  key={story.id}
                  // 卡片整体可点开文章，但内部还嵌着发布/编辑/删除三个按钮 —— 嵌套 button 非法，
                  // 故保留带键盘处理的容器（不能用 <Button> 包住它们）
                  role="button"
                  tabIndex={0}
                  onClick={() => onEditStory(story)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      onEditStory(story)
                    }
                  }}
                  className="group cursor-pointer overflow-hidden rounded-lg border transition-colors hover:border-primary/50"
                  style={{
                    borderColor: isSelected ? 'var(--primary)' : 'var(--border)',
                    backgroundColor: isSelected ? 'color-mix(in srgb, var(--primary) 6%, transparent)' : 'var(--card)',
                    boxShadow: isSelected ? '0 0 0 1px var(--primary)' : undefined,
                  }}
                >
                  {/* 封面区：状态角标 + 照片数 + 悬停操作 */}
                  <div className="relative aspect-[3/2] overflow-hidden" style={{ backgroundColor: 'var(--muted)' }}>
                    {coverPhoto ? (
                      <img
                        src={resolveAssetUrl(coverPhoto.thumbnailUrl || coverPhoto.url, cdnDomain)}
                        alt=""
                        loading="lazy"
                        className="h-full w-full object-cover"
                        style={getStoryCoverImageStyle(story)}
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center">
                        <BookOpen className="h-7 w-7" style={{ color: 'var(--muted-foreground)' }} />
                      </div>
                    )}
                    <span
                      className="absolute left-2 top-2"
                    >
                      <Badge
                        variant={story.isPublished ? 'secondary' : 'default'}
                        className="h-auto px-1.5 py-0.5 text-[10px]"
                      >
                        {story.isPublished ? t('admin.published') : t('admin.draft')}
                      </Badge>
                    </span>
                    {story.photos && story.photos.length > 0 ? (
                      <span className="absolute bottom-2 right-2 flex items-center gap-1">
                        <Badge variant="default" className="h-auto gap-1 px-1.5 py-0.5 text-[10px]">
                          <ImageIcon className="h-3 w-3" />
                          {story.photos.length}
                        </Badge>
                      </span>
                    ) : null}
                    <div className="absolute right-2 top-2 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                      {readOnly ? null : (
                        <Button
                          variant="secondary"
                          size="icon-xs"
                          onClick={(event) => {
                            event.stopPropagation()
                            onTogglePublish(story)
                          }}
                          title={story.isPublished ? t('story.unpublish') : t('story.publish')}
                          aria-label={story.isPublished ? t('story.unpublish') : t('story.publish')}
                          className="bg-black/60 text-white hover:bg-black/70 hover:text-white"
                        >
                          {story.isPublished ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                        </Button>
                      )}
                      <Button
                        variant="secondary"
                        size="icon-xs"
                        onClick={(event) => {
                          event.stopPropagation()
                          onEditStory(story)
                        }}
                        title={readOnly ? t('common.view') : t('common.edit')}
                        aria-label={readOnly ? t('common.view') : t('common.edit')}
                        className="bg-black/60 text-white hover:bg-black/70 hover:text-white"
                      >
                        {readOnly ? <Eye className="h-3.5 w-3.5" /> : <Edit3 className="h-3.5 w-3.5" />}
                      </Button>
                      {readOnly ? null : (
                        <Button
                          variant="secondary"
                          size="icon-xs"
                          onClick={(event) => {
                            event.stopPropagation()
                            onRequestDelete(story.id)
                          }}
                          title={t('common.delete')}
                          aria-label={t('common.delete')}
                          className="bg-black/60 text-white hover:bg-black/70 hover:text-white"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>

                  <div className="p-3">
                    <h4 className="truncate font-serif text-base transition-colors group-hover:text-primary">
                      {story.title || t('story.untitled')}
                    </h4>
                    <div
                      className="mt-1.5 flex items-center gap-x-4 font-mono text-[10px] uppercase tracking-wide"
                      style={{ color: 'var(--muted-foreground)' }}
                    >
                      <span className="flex items-center gap-1.5">
                        <Calendar className="h-3 w-3" />
                        {new Date(story.createdAt).toLocaleDateString()}
                      </span>
                      <span className="flex items-center gap-1.5">
                        <FileText className="h-3 w-3" />
                        {getStoryCharacterCount(story)} {t('admin.characters')}
                      </span>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        ) : sort.key === 'updated' ? (
          // 按最近修改排序时保留「今天 / 本周 / 更早」分组，组内遵循当前排序方向
          <div className="space-y-2 pb-2">
            {timeSectionLabels.map(({ key, label }) => {
              const items = timeGroups[key]
              if (items.length === 0) return null
              return (
                <div key={key}>
                  <div className="mb-2 flex items-center gap-2 px-1 pt-1">
                    <span className="text-[10px] font-bold uppercase tracking-[0.2em] text-muted-foreground/60">{label}</span>
                    <div className="h-px flex-1 bg-border/40" />
                  </div>
                  <div className="flex flex-col gap-[2px]">
                    {items.map(renderStoryListItem)}
                  </div>
                </div>
              )
            })}
          </div>
        ) : (
          <div className="flex flex-col gap-[2px] pb-2">
            {filteredStories.map(renderStoryListItem)}
          </div>
        )}
      </ScrollArea>
    </div>
  )
}
