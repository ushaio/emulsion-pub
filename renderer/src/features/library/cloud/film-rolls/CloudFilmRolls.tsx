import { ScrollArea } from '@/components/ui/scroll-area'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { toast } from 'sonner'
import { ArrowDown, ArrowUp, Film, LayoutGrid, List, Loader2, Plus, RefreshCw, Save } from 'lucide-react'

import { SimpleDeleteDialog } from '@/components/admin/SimpleDeleteDialog'
import { LibrarySearchInput, LibraryStatusBar, LibraryToolbar, LibraryViewToggle } from '@/components/ui/library/index'
import { Button } from '@/components/ui/button'
import { SelectDropdown } from '@/components/ui/SelectDropdown'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { invalidateDesktopCache } from '@/lib/cache/app-cache'
import { loadSiteScopedResource } from '@/lib/cache/persistent-cache'
import { useCloudScope } from '@/features/library/cloud/cloud-scope'
import { useDataRevision } from '@/hooks/useDataRevision'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
import { usePortalTarget } from '@/hooks/usePortalTarget'
import { t } from '@/lib/i18n'
import { usePreferences } from '@/store/preferences'

import {
  appApi,
  currentFormat,
  DEFAULT_SORT,
  errorMessage,
  newDraftRoll,
  normalizeRoll,
  parseSort,
  readLocal,
  SORT_FIELD_OPTIONS,
  SORT_KEY,
  VIEW_MODE_KEY,
  writeLocal,
} from './helpers'
import { RollGridCard, RollRow } from './RollListItems'
import { OverviewTab, PhotoSelector, PhotosTab } from './RollDetailTabs'
import type {
  DetailTab,
  FilmPhotoDTO,
  FilmRollDTO,
  FilmRollPayload,
  PhotoDTO,
  PhotoTypeFilter,
  ViewMode,
} from './types'

export function CloudFilmRolls() {
  const { language } = usePreferences()
  const cloudService = useCloudScope()
  // 云身份变化信号：云服务切换 / MO 会话 scope 轮换后驱动胶卷与照片重拉。
  const cloudScopeRevision = useDataRevision('cloud-scope')
  const [rolls, setRolls] = useState<FilmRollDTO[]>([])
  const [photos, setPhotos] = useState<PhotoDTO[]>([])
  const [loading, setLoading] = useState(true)
  const [loadingCurrentRoll, setLoadingCurrentRoll] = useState(false)
  const [saving, setSaving] = useState(false)
  const [currentRoll, setCurrentRoll] = useState<FilmRollDTO | null>(null)
  const [activeTab, setActiveTab] = useState<DetailTab>('overview')
  const [showPhotoSelector, setShowPhotoSelector] = useState(false)
  const [selectedPhotoIds, setSelectedPhotoIds] = useState<Set<string>>(new Set())
  const [pendingDelete, setPendingDelete] = useState<FilmRollDTO | null>(null)
  const [viewMode, setViewMode] = useState<ViewMode>(() => readLocal(VIEW_MODE_KEY, 'list') === 'grid' ? 'grid' : 'list')
  const [searchQuery, setSearchQuery] = useState('')
  const [filterBrand, setFilterBrand] = useState('')
  const [sort, setSort] = useState(() => {
    const stored = readLocal(SORT_KEY, DEFAULT_SORT)
    const { field, order } = parseSort(stored)
    return `${field}:${order}`
  })
  const [photoSelectorSearch, setPhotoSelectorSearch] = useState('')
  const [photoTypeFilter, setPhotoTypeFilter] = useState<PhotoTypeFilter>('film')
  const currentRollRequestIdRef = useRef(0)
  const didAutoSelectRef = useRef(false)

  useEffect(() => {
    writeLocal(VIEW_MODE_KEY, viewMode)
  }, [viewMode])

  useEffect(() => {
    writeLocal(SORT_KEY, sort)
  }, [sort])

  const fetchRolls = useCallback(async (force = false) => {
    // 胶卷数据经 desktop-library 按作用域云服务分派（MO云 写官网站点接口）。
    // 持久缓存只按自部署站点身份分域，MO云 直连不落（见 loadSiteScopedResource）。
    setLoading(true)
    try {
      const data = await loadSiteScopedResource(cloudService, 'film-rolls', () => appApi().GetFilmRolls(cloudService), { force })
      setRolls((data ?? []).map(normalizeRoll))
    } catch (error) {
      toast.error(errorMessage(error, t('common.error', language)))
    } finally {
      setLoading(false)
    }
  }, [cloudService, language])

  const fetchPhotos = useCallback(async () => {
    try {
      setPhotos(await appApi().GetAllPhotos(cloudService))
    } catch (error) {
      toast.error(errorMessage(error, t('common.error', language)))
    }
  }, [cloudService, language])

  useCachedPageEffect(() => {
    void fetchRolls()
    void fetchPhotos()
  }, [cloudScopeRevision, fetchPhotos, fetchRolls])

  const openRoll = useCallback(async (roll: FilmRollDTO, tab: DetailTab = 'photos') => {
    const requestId = ++currentRollRequestIdRef.current
    setCurrentRoll(normalizeRoll(roll))
    setActiveTab(tab)
    setShowPhotoSelector(false)
    setSelectedPhotoIds(new Set())
    setPhotoSelectorSearch('')
    setPhotoTypeFilter('film')
    if (tab === 'photos') {
      setLoadingCurrentRoll(true)
      try {
        const full = await appApi().GetFilmRoll(roll.id, cloudService)
        if (requestId === currentRollRequestIdRef.current) setCurrentRoll(normalizeRoll(full))
      } catch (error) {
        toast.error(errorMessage(error, t('common.error', language)))
      } finally {
        if (requestId === currentRollRequestIdRef.current) setLoadingCurrentRoll(false)
      }
    }
  }, [cloudService, language])

  const handleCreateRoll = useCallback(() => {
    currentRollRequestIdRef.current += 1
    setCurrentRoll(newDraftRoll())
    setActiveTab('overview')
    setShowPhotoSelector(false)
    setSelectedPhotoIds(new Set())
    setPhotoSelectorSearch('')
    setPhotoTypeFilter('film')
    setLoadingCurrentRoll(false)
  }, [])

  const handleSave = useCallback(async () => {
    if (!currentRoll) return
    const name = currentRoll.name.trim()
    const brand = currentRoll.brand.trim()
    if (!name) {
      toast.error(t('admin.film_roll_name_required', language))
      return
    }
    if (!brand) {
      toast.error(t('admin.film_roll_brand_required', language))
      return
    }

    setSaving(true)
    try {
      const payload: FilmRollPayload = {
        name,
        brand,
        format: currentFormat(currentRoll),
        iso: currentRoll.iso,
        frameCount: currentRoll.frameCount,
        notes: currentRoll.notes?.trim() || null,
        shootDate: currentRoll.shootDate || null,
        endDate: currentRoll.endDate || null,
      }
      const result = currentRoll.id
        ? await appApi().UpdateFilmRoll(currentRoll.id, payload, cloudService)
        : await appApi().CreateFilmRoll(payload, cloudService)
      const full = await appApi().GetFilmRoll(result.id, cloudService)
      setCurrentRoll(normalizeRoll(full))
      setActiveTab('photos')
      toast.success(t(currentRoll.id ? 'admin.film_roll_updated' : 'admin.film_roll_created', language))
      await fetchRolls(true)
      invalidateDesktopCache(['overview'])
    } catch (error) {
      toast.error(errorMessage(error, t('common.error', language)))
    } finally {
      setSaving(false)
    }
  }, [cloudService, currentRoll, fetchRolls, language])

  const handleDelete = useCallback(async () => {
    if (!pendingDelete) return
    const photoCount = pendingDelete.photoCount ?? pendingDelete.filmPhotos?.length ?? 0
    if (photoCount > 0) {
      toast.error(t('admin.film_roll_delete_not_empty', language))
      setPendingDelete(null)
      return
    }

    try {
      await appApi().DeleteFilmRoll(pendingDelete.id, cloudService)
      toast.success(t('common.deleted', language))
      if (currentRoll?.id === pendingDelete.id) {
        const next = rolls.find(roll => roll.id !== pendingDelete.id)
        setCurrentRoll(null)
        if (next) void openRoll(next)
      }
      setPendingDelete(null)
      await fetchRolls(true)
      invalidateDesktopCache(['overview'])
    } catch (error) {
      toast.error(errorMessage(error, t('common.error', language)))
      setPendingDelete(null)
    }
  }, [cloudService, currentRoll?.id, fetchRolls, language, openRoll, pendingDelete, rolls])

  const handleAddPhotos = useCallback(async () => {
    if (!currentRoll?.id || selectedPhotoIds.size === 0) return
    setSaving(true)
    try {
      const updated = await appApi().AddPhotosToFilmRoll(currentRoll.id, Array.from(selectedPhotoIds), cloudService)
      setCurrentRoll(normalizeRoll(updated))
      setSelectedPhotoIds(new Set())
      setShowPhotoSelector(false)
      setPhotoSelectorSearch('')
      setPhotoTypeFilter('film')
      toast.success(t('admin.photos_added', language))
      await fetchRolls(true)
      await fetchPhotos()
      invalidateDesktopCache(['photos'])
    } catch (error) {
      toast.error(errorMessage(error, t('common.error', language)))
    } finally {
      setSaving(false)
    }
  }, [cloudService, currentRoll?.id, fetchPhotos, fetchRolls, language, selectedPhotoIds])

  const handleRemovePhoto = useCallback(async (photoId: string) => {
    if (!currentRoll?.id) return
    try {
      const updated = await appApi().RemovePhotoFromFilmRoll(currentRoll.id, photoId, cloudService)
      setCurrentRoll(normalizeRoll(updated))
      toast.success(t('admin.photo_removed', language))
      await fetchRolls(true)
      await fetchPhotos()
      invalidateDesktopCache(['photos'])
    } catch (error) {
      toast.error(errorMessage(error, t('common.error', language)))
    }
  }, [cloudService, currentRoll?.id, fetchPhotos, fetchRolls, language])

  const handleReorderFrames = useCallback(async () => {
    if (!currentRoll?.id) return
    setSaving(true)
    try {
      setCurrentRoll(normalizeRoll(await appApi().ReorderFilmRollFrames(currentRoll.id, cloudService)))
      toast.success(t('admin.film_roll_frames_reordered', language))
    } catch (error) {
      toast.error(errorMessage(error, t('common.error', language)))
    } finally {
      setSaving(false)
    }
  }, [cloudService, currentRoll?.id, language])

  // 拖拽排序：先乐观更新本地顺序，再提交到后端；失败时回滚重载
  const handleReorderByDrag = useCallback(async (orderedIds: string[]) => {
    if (!currentRoll?.id) return
    const currentPhotos = currentRoll.filmPhotos ?? []
    const byId = new Map(currentPhotos.map(fp => [fp.id, fp]))
    const ordered = orderedIds.map(id => byId.get(id)).filter((fp): fp is FilmPhotoDTO => Boolean(fp))
    if (ordered.length === currentPhotos.length) {
      setCurrentRoll({ ...currentRoll, filmPhotos: ordered })
    }
    setSaving(true)
    try {
      const updated = await appApi().SetFilmRollFrameOrder(currentRoll.id, orderedIds, cloudService)
      setCurrentRoll(normalizeRoll(updated))
      toast.success(t('admin.film_roll_frames_reordered', language))
      await fetchRolls(true)
    } catch (error) {
      toast.error(errorMessage(error, t('common.error', language)))
      try {
        setCurrentRoll(normalizeRoll(await appApi().GetFilmRoll(currentRoll.id, cloudService)))
      } catch {
        // 回滚失败时保留本地状态，等待用户手动刷新
      }
    } finally {
      setSaving(false)
    }
  }, [cloudService, currentRoll, fetchRolls, language])

  const brands = useMemo(() => Array.from(new Set(rolls.map(roll => roll.brand))).sort(), [rolls])
  const filteredRolls = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()
    return rolls.filter(roll => {
      const matchesQuery = !query || roll.name.toLowerCase().includes(query) || roll.brand.toLowerCase().includes(query)
      return matchesQuery && (!filterBrand || roll.brand === filterBrand)
    })
  }, [filterBrand, rolls, searchQuery])

  // 排序状态仍是 `字段:方向`（持久化在 localStorage）：下拉只改字段、箭头按钮只改方向。
  const { field: sortField, order: sortOrder } = parseSort(sort)
  const sortOrderLabel = sortOrder === 'asc' ? (language === 'zh' ? '升序' : 'Ascending') : language === 'zh' ? '降序' : 'Descending'

  const sortedRolls = useMemo(() => {
    return [...filteredRolls].sort((left, right) => {
      const leftTime = new Date(left[sortField] || 0).getTime()
      const rightTime = new Date(right[sortField] || 0).getTime()
      return sortOrder === 'asc' ? leftTime - rightTime : rightTime - leftTime
    })
  }, [filteredRolls, sortField, sortOrder])

  const totalFrames = useMemo(() => filteredRolls.reduce((sum, roll) => sum + (roll.photoCount ?? roll.filmPhotos?.length ?? 0), 0), [filteredRolls])

  const currentFilmPhotos = useMemo(() => currentRoll?.filmPhotos ?? [], [currentRoll?.filmPhotos])

  // 首次加载完成后自动选中第一卷（桌面资源管理器习惯）
  useEffect(() => {
    if (didAutoSelectRef.current || loading) return
    if (currentRoll) {
      didAutoSelectRef.current = true
      return
    }
    if (sortedRolls.length === 0) return
    didAutoSelectRef.current = true
    void openRoll(sortedRolls[0])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, sortedRolls, currentRoll])

  const rollPhotoIds = useMemo(() => new Set(currentFilmPhotos.map(item => item.photoId)), [currentFilmPhotos])
  const availablePhotos = useMemo(() => {
    const query = photoSelectorSearch.trim().toLowerCase()
    return photos.filter(photo => {
      if (rollPhotoIds.has(photo.id)) return false
      if (photo.filmRollId && photo.filmRollId !== currentRoll?.id) return false
      const resolvedType = photo.photoType ?? (photo.filmRollId ? 'film' : 'digital')
      if (photoTypeFilter !== 'all' && resolvedType !== photoTypeFilter) return false
      if (!query) return true
      return [photo.title, photo.tags].some(value => value?.toLowerCase().includes(query))
    })
  }, [currentRoll?.id, photoSelectorSearch, photoTypeFilter, photos, rollPhotoIds])

  const clearFilters = useCallback(() => {
    setSearchQuery('')
    setFilterBrand('')
  }, [])

  /* 顶栏动作槽位：宿主外壳（ResourceLibrary）在每个标签页上方预留的空 div，
     本地资源库的「导入 / 数据库备份 / 关闭」也投放在这里。 */
  const toolbarSlot = usePortalTarget('[data-library-toolbar-slot]')

  /* 新建胶卷是这一页的主操作，原本长在 PageHeader 的标题带里；
     标题带删掉后投放到顶栏右侧，样式与本地资源库的「导入」对齐。 */
  const createRollAction = (
    <Button size="sm" onClick={handleCreateRoll} className="shadow-sm transition">
      <Plus /> {t('admin.new_film_roll', language)}
    </Button>
  )

  return (
    <>
      {toolbarSlot && createPortal(createRollAction, toolbarSlot)}

      {/* 内容工具栏：与照片库保持一致的位置与样式 */}
      <LibraryToolbar>
        <LibrarySearchInput
          className="max-w-sm"
          value={searchQuery}
          onChange={setSearchQuery}
          placeholder={`${t('admin.film_roll_name', language)} / ${t('admin.film_roll_brand', language)}`}
          clearLabel={t('common.close', language)}
        />
        <SelectDropdown
          value={filterBrand}
          options={brands.map(brand => ({ value: brand, label: brand }))}
          onChange={value => setFilterBrand(String(value))}
          placeholder={t('common.all', language)}
          clearLabel={t('common.all', language)}
          ariaLabel={t('admin.film_roll_brand', language)}
          className="w-32 shrink-0"
        />
        <LibraryViewToggle
          value={viewMode}
          onChange={(value) => setViewMode(value as ViewMode)}
          options={[
            { value: 'grid', icon: LayoutGrid, title: language === 'zh' ? '网格视图' : 'Grid view' },
            { value: 'list', icon: List, title: language === 'zh' ? '列表视图' : 'List view' },
          ]}
        />
        {/* 与「全部照片」页一致：下拉只选排序字段，升 / 降序是旁边独立的箭头按钮。 */}
        <SelectDropdown
          value={sortField}
          options={SORT_FIELD_OPTIONS.map(option => ({ value: option.value, label: t(option.labelKey, language) }))}
          onChange={value => setSort(`${String(value)}:${sortOrder}`)}
          ariaLabel={language === 'zh' ? '排序' : 'Sort'}
          className="w-28 shrink-0"
        />
        <Button
          variant="outline"
          size="icon"
          onClick={() => setSort(`${sortField}:${sortOrder === 'asc' ? 'desc' : 'asc'}`)}
          title={sortOrderLabel}
          aria-label={sortOrderLabel}
          className="shrink-0 bg-input"
        >
          {sortOrder === 'asc' ? <ArrowUp /> : <ArrowDown />}
        </Button>
      </LibraryToolbar>

      {/* 主区域：左侧胶卷列表 + 右侧详情（桌面 master-detail） */}
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-80 shrink-0 flex-col overflow-hidden border-r bg-card" style={{ borderColor: 'var(--border)' }}>
          {/* 列表标题条（「胶卷列表」+ 数量徽标）已移除：标题与左侧导航重复，
              数量在底部状态栏与筛选结果里都有。 */}
          <ScrollArea className="min-h-0 flex-1" contentClassName="pl-2 pr-1.5 py-2">
            {loading ? (
              Array.from({ length: 6 }, (_, index) => (
                <div key={index} className="mb-2 flex items-center gap-2.5 rounded-lg px-2 py-2">
                  <div className="h-10 w-14 shrink-0 animate-pulse rounded-md" style={{ backgroundColor: 'var(--muted)' }} />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="h-3 w-3/4 animate-pulse rounded" style={{ backgroundColor: 'var(--muted)' }} />
                    <div className="h-2 w-1/2 animate-pulse rounded" style={{ backgroundColor: 'var(--muted)' }} />
                    <div className="h-1 w-full animate-pulse rounded" style={{ backgroundColor: 'var(--muted)' }} />
                  </div>
                </div>
              ))
            ) : rolls.length === 0 ? (
              <div className="flex flex-col items-center gap-3 p-6 text-center">
                <span className="flex size-12 items-center justify-center rounded-lg" style={{ backgroundColor: 'var(--muted)' }}><Film size={20} style={{ color: 'var(--muted-foreground)' }} /></span>
                <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>{t('admin.no_film_rolls', language)}</p>
                <Button variant="outline" size="sm" onClick={handleCreateRoll}>
                  <Plus /> {t('admin.create_first_film_roll', language)}
                </Button>
              </div>
            ) : filteredRolls.length === 0 ? (
              <div className="flex flex-col items-center gap-2 p-6 text-center">
                <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>{t('admin.no_film_rolls_match_filters', language)}</p>
                <Button variant="link" size="sm" onClick={clearFilters} className="text-muted-foreground">{t('common.reset', language)}</Button>
              </div>
            ) : viewMode === 'grid' ? (
              <div className="grid grid-cols-2 gap-2">
                {sortedRolls.map(roll => (
                  <RollGridCard
                    key={roll.id}
                    roll={roll}
                    selected={currentRoll?.id === roll.id}
                    language={language}
                    onClick={() => void openRoll(roll)}
                    onEdit={() => void openRoll(roll, 'overview')}
                    onDelete={() => setPendingDelete(roll)}
                  />
                ))}
              </div>
            ) : (
              <div className="space-y-0.5">
                {sortedRolls.map(roll => (
                  <RollRow
                    key={roll.id}
                    roll={roll}
                    selected={currentRoll?.id === roll.id}
                    language={language}
                    onClick={() => void openRoll(roll)}
                    onEdit={() => void openRoll(roll, 'overview')}
                    onDelete={() => setPendingDelete(roll)}
                  />
                ))}
              </div>
            )}
          </ScrollArea>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {!currentRoll ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6" style={{ color: 'var(--muted-foreground)' }}>
              <span className="flex size-14 items-center justify-center rounded-lg" style={{ backgroundColor: 'var(--muted)' }}><Film size={24} /></span>
              <p className="text-sm">{t('admin.film_roll_select_hint', language)}</p>
              <Button variant="outline" size="sm" onClick={handleCreateRoll}>
                <Plus /> {t('admin.new_film_roll', language)}
              </Button>
            </div>
          ) : (
            <>
              {/* 详情头部：胶卷信息 + 上下文操作 */}
              <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b px-5" style={{ borderColor: 'var(--border)' }}>
                {/* 参数行（品牌 · 格式 · ISO · 拍摄日期）已移除：同样的内容在左栏列表行的副标题里、
                    以及「概览」页签的表单字段里都能看到，详情头部只留胶卷名与上下文操作。 */}
                <h2 className="min-w-0 truncate font-serif text-base font-medium">{currentRoll.name || t('admin.new_film_roll', language)}</h2>
                <div className="flex shrink-0 items-center gap-2">
                  {activeTab === 'overview' ? (
                    <Button size="sm" onClick={handleSave} disabled={saving}>
                      {saving ? <RefreshCw className="animate-spin" /> : <Save />}
                      {t('common.save', language)}
                    </Button>
                  ) : (
                    <>
                      <Button variant="outline" size="sm" onClick={handleReorderFrames} disabled={saving || currentFilmPhotos.length === 0} className="text-muted-foreground">
                        <RefreshCw /> {t('admin.reorder_frames', language)}
                      </Button>
                      <Button size="sm" onClick={() => setShowPhotoSelector(true)}>
                        <Plus /> {t('admin.add_photos', language)}
                      </Button>
                    </>
                  )}
                </div>
              </header>

              {/* 详情页签：改用 Nova Tabs（line 变体 = 底部指示条，密度与原先手写的页签一致） */}
              <Tabs value={activeTab} onValueChange={value => setActiveTab(value as DetailTab)} className="min-h-0 flex-1 gap-0">
                <TabsList variant="line" className="h-10 w-full shrink-0 justify-start gap-1 rounded-none border-b px-3" style={{ borderColor: 'var(--border)' }}>
                  <TabsTrigger value="overview" className="flex-none px-3 text-xs">
                    {t('admin.overview', language)}
                  </TabsTrigger>
                  <TabsTrigger value="photos" className="flex-none px-3 text-xs">
                    {t('admin.associate_photos', language)}
                    {currentRoll.id && (
                      <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
                        {currentFilmPhotos.length}/{currentRoll.frameCount}
                      </span>
                    )}
                  </TabsTrigger>
                </TabsList>

                <TabsContent scrollable value="overview" className="min-h-0 flex-1 p-5">
                  <OverviewTab roll={currentRoll} onChange={setCurrentRoll} language={language} />
                </TabsContent>

                <TabsContent scrollable value="photos" className="min-h-0 flex-1 p-5">
                  {loadingCurrentRoll ? (
                    <div className="flex h-full min-h-48 flex-col items-center justify-center gap-3" style={{ color: 'var(--muted-foreground)' }}>
                      <Loader2 size={22} className="animate-spin" />
                      <p className="text-xs">{t('common.loading', language)}</p>
                    </div>
                  ) : showPhotoSelector ? (
                    <PhotoSelector
                      photos={availablePhotos}
                      selectedIds={selectedPhotoIds}
                      search={photoSelectorSearch}
                      typeFilter={photoTypeFilter}
                      saving={saving}
                      language={language}
                      onSearchChange={setPhotoSelectorSearch}
                      onTypeFilterChange={setPhotoTypeFilter}
                      onToggle={(id) => setSelectedPhotoIds(prev => {
                        const next = new Set(prev)
                        if (next.has(id)) next.delete(id)
                        else next.add(id)
                        return next
                      })}
                      onConfirm={handleAddPhotos}
                      onClose={() => { setShowPhotoSelector(false); setSelectedPhotoIds(new Set()); setPhotoSelectorSearch(''); setPhotoTypeFilter('film') }}
                    />
                  ) : (
                    <PhotosTab
                      roll={currentRoll}
                      language={language}
                      saving={saving}
                      onRemovePhoto={handleRemovePhoto}
                      onReorderFrames={handleReorderByDrag}
                    />
                  )}
                </TabsContent>
              </Tabs>
            </>
          )}
        </div>
      </div>

      {/* 底部状态栏：与照片库一致 */}
      <LibraryStatusBar>
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden whitespace-nowrap text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
          <span>{filteredRolls.length} {t('admin.film_roll_unit', language)}</span>
          <span className="opacity-60">·</span>
          <span>{totalFrames} {t('admin.film_roll_frames', language)}</span>
          {(searchQuery || filterBrand) && filteredRolls.length !== rolls.length && (
            <>
              <span className="opacity-60">·</span>
              <span>{rolls.length} {t('admin.film_roll_unit', language)}</span>
            </>
          )}
        </div>
        <Button variant="ghost" size="sm" disabled={loading} onClick={() => void fetchRolls(true)} className="h-6 px-2 text-[10px]">
          <RefreshCw className={loading ? 'animate-spin' : ''} />{t('common.refresh', language)}
        </Button>
      </LibraryStatusBar>

      <SimpleDeleteDialog
        isOpen={!!pendingDelete}
        title={t('admin.delete_film_roll', language)}
        message={pendingDelete ? `${t('admin.film_roll_delete_confirm', language)}：${pendingDelete.name}` : ''}
        onConfirm={handleDelete}
        onCancel={() => setPendingDelete(null)}
        t={(key) => t(key, language)}
      />
    </>
  )
}
