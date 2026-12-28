import { ScrollArea } from '@/components/ui/scroll-area'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  ChevronLeft,
  Eye,
  EyeOff,
  Image as ImageIcon,
  MapPin,
  Plus,
  RefreshCw,
  Save,
  Trash2,
} from 'lucide-react'

import { CardGridSkeleton, ListSkeleton } from '@/components/admin/Skeleton'
import { PageHeader } from '@/components/layout/PageHeader'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { resolveAssetUrl } from '@/lib/api'
import { invalidateDesktopCache } from '@/lib/cache/app-cache'
import { loadSiteScopedResource } from '@/lib/cache/persistent-cache'
import { useCloudScope } from '@/features/library/cloud/cloud-scope'
import { useDataRevision } from '@/hooks/useDataRevision'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
import { usePreferences } from '@/store/preferences'
import { t } from '@/lib/i18n'
import type { Album, Photo } from '@/types/index'

import {
  appApi,
  errorMessage,
  newDraftAlbum,
  normalizeAlbum,
  type AlbumPayload,
  type DetailTab,
} from './helpers'
import { AlbumOverview } from './AlbumOverview'
import { AlbumPhotoSelector, AlbumPhotos } from './AlbumPhotos'

interface CloudAlbumsProps {
  initialAlbumId?: string | null
  initialTab?: DetailTab
  createMode?: boolean
  /** 首页照片流「建相册」交接：逗号分隔的照片 id，相册保存后自动加入 */
  handoffPhotoIds?: string
  onBackToBrowser?: () => void
  onAlbumsChanged?: () => void
}

export function CloudAlbums({
  initialAlbumId = null,
  initialTab = 'photos',
  createMode = false,
  handoffPhotoIds = '',
  onBackToBrowser,
  onAlbumsChanged,
}: CloudAlbumsProps = {}) {
  const { language } = usePreferences()
  const cloudService = useCloudScope()
  // 云身份变化信号：云服务切换 / MO 会话 scope 轮换后驱动相册与照片重拉。
  const cloudScopeRevision = useDataRevision('cloud-scope')
  const [albums, setAlbums] = useState<Album[]>([])
  const [photos, setPhotos] = useState<Photo[]>([])
  const [loading, setLoading] = useState(true)
  const [loadingCurrentAlbum, setLoadingCurrentAlbum] = useState(false)
  const [saving, setSaving] = useState(false)
  const [currentAlbum, setCurrentAlbum] = useState<Album | null>(null)
  const [activeTab, setActiveTab] = useState<DetailTab>('overview')
  const [showPhotoSelector, setShowPhotoSelector] = useState(false)
  const [selectedPhotoIds, setSelectedPhotoIds] = useState<Set<string>>(new Set())
  const [photoSelectorSearch, setPhotoSelectorSearch] = useState('')
  const currentAlbumRequestIdRef = useRef(0)
  const handledExternalIntentRef = useRef('')
  const handoffConsumedKeyRef = useRef('')
  const pendingHandoffPhotoIdsRef = useRef<string[] | null>(null)

  // 记录交接照片，待相册创建成功后自动加入
  useEffect(() => {
    const ids = handoffPhotoIds ? handoffPhotoIds.split(',').filter(Boolean) : []
    if (!createMode || ids.length === 0) {
      handoffConsumedKeyRef.current = ''
      pendingHandoffPhotoIdsRef.current = null
      return
    }
    const key = ids.join(',')
    if (handoffConsumedKeyRef.current === key) return
    handoffConsumedKeyRef.current = key
    pendingHandoffPhotoIdsRef.current = ids
  }, [createMode, handoffPhotoIds])

  const fetchAlbums = useCallback(async (force = false) => {
    // 相册数据经 desktop-library 按作用域云服务分派（MO云 写官网站点接口）。
    // 持久缓存只按自部署站点身份分域，MO云 直连不落（见 loadSiteScopedResource）。
    setLoading(true)
    try {
      const result = await loadSiteScopedResource(cloudService, 'albums', () => appApi().GetAlbums(cloudService), { force })
      setAlbums((result ?? []).map(normalizeAlbum))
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
    void fetchAlbums()
    void fetchPhotos()
  }, [cloudScopeRevision, fetchAlbums, fetchPhotos])

  const openAlbum = useCallback(async (album: Album, tab: DetailTab = 'photos') => {
    const requestId = ++currentAlbumRequestIdRef.current
    setCurrentAlbum(normalizeAlbum(album))
    setActiveTab(tab)
    setShowPhotoSelector(false)
    setSelectedPhotoIds(new Set())
    setPhotoSelectorSearch('')
    setLoadingCurrentAlbum(true)

    try {
      const fullAlbum = normalizeAlbum(await appApi().GetAlbum(album.id, cloudService))
      if (requestId !== currentAlbumRequestIdRef.current) return
      setCurrentAlbum(fullAlbum)
      setAlbums(current => current.map(item => item.id === fullAlbum.id ? fullAlbum : item))
    } catch (error) {
      if (requestId !== currentAlbumRequestIdRef.current) return
      toast.error(errorMessage(error, t('common.error', language)))
    } finally {
      if (requestId === currentAlbumRequestIdRef.current) setLoadingCurrentAlbum(false)
    }
  }, [cloudService, language])

  const handleCreateAlbum = useCallback(() => {
    currentAlbumRequestIdRef.current += 1
    setCurrentAlbum(newDraftAlbum(albums.length))
    setActiveTab('overview')
    setShowPhotoSelector(false)
    setSelectedPhotoIds(new Set())
    setPhotoSelectorSearch('')
    setLoadingCurrentAlbum(false)
  }, [albums.length])

  // 「新建相册」的意图不等相册列表加载：此前它挤在下面的 effect 里且被 loading 闸住，
  // 挂载后先画出一帧相册浏览页/骨架屏、等 GetAlbums 返回才切到表单——侧栏点「新建」
  // 看起来就是「先中转了一个不知道干嘛的页面」。改用 layout effect 在首帧绘制前把
  // 草稿建好，直达新建表单。
  useLayoutEffect(() => {
    if (!createMode || handledExternalIntentRef.current === 'create') return
    handledExternalIntentRef.current = 'create'
    handleCreateAlbum()
  }, [createMode, handleCreateAlbum])

  useEffect(() => {
    // createMode 的意图已由上面的 layout effect 即刻处理；这里只负责「管理某相册」。
    // 意图清空也只在非 create 时做，免得把已消费的 create 标记提前抹掉。
    if (createMode) return
    const intentKey = initialAlbumId ? `${initialAlbumId}:${initialTab}` : ''
    if (!intentKey) {
      handledExternalIntentRef.current = ''
      return
    }
    if (loading || handledExternalIntentRef.current === intentKey) return

    handledExternalIntentRef.current = intentKey
    const target = albums.find(album => album.id === initialAlbumId)
    if (target) void openAlbum(target, initialTab)
  }, [albums, createMode, initialAlbumId, initialTab, loading, openAlbum])

  const handleBackToList = useCallback(() => {
    const isUnsavedDraft = !currentAlbum?.id && Boolean(
      currentAlbum?.name.trim() || currentAlbum?.description?.trim() || currentAlbum?.location?.trim(),
    )
    if (isUnsavedDraft && !confirm(t('admin.discard_album_confirm', language))) return
    currentAlbumRequestIdRef.current += 1
    setCurrentAlbum(null)
    if (onBackToBrowser) onBackToBrowser()
    else void fetchAlbums()
  }, [currentAlbum, fetchAlbums, language, onBackToBrowser])

  const handleSave = useCallback(async () => {
    if (!currentAlbum) return
    const name = currentAlbum.name.trim()
    if (!name) {
      toast.error(t('admin.album_name_required', language))
      return
    }

    setSaving(true)
    try {
      const wasExisting = Boolean(currentAlbum.id)
      const payload: AlbumPayload = {
        name,
        description: currentAlbum.description?.trim() || undefined,
        coverUrl: currentAlbum.coverUrl || undefined,
        location: currentAlbum.location?.trim() || '',
        isPublished: currentAlbum.isPublished,
        // 新相册排到队尾：草稿在相册列表加载完成前就已建好（见上方 layout effect），
        // draft.sortOrder 可能还是初始 0，保存时按已加载的数量取值
        sortOrder: wasExisting ? currentAlbum.sortOrder : albums.length,
      }
      const saved = wasExisting
        ? await appApi().UpdateAlbum(currentAlbum.id, payload, cloudService)
        : await appApi().CreateAlbum(payload, cloudService)
      let fullAlbum = normalizeAlbum(await appApi().GetAlbum(saved.id, cloudService))

      // 首页「建相册」交接：新建成功后把选中照片自动加入
      const handoffIds = pendingHandoffPhotoIdsRef.current
      if (!wasExisting && handoffIds?.length) {
        pendingHandoffPhotoIdsRef.current = null
        try {
          fullAlbum = normalizeAlbum(await appApi().AddPhotosToAlbum(fullAlbum.id, handoffIds, cloudService))
          invalidateDesktopCache(['photos'])
          toast.success(t('admin.photos_added', language))
        } catch (error) {
          toast.error(errorMessage(error, t('common.error', language)))
        }
      }

      setCurrentAlbum(fullAlbum)
      setActiveTab('photos')
      toast.success(t(wasExisting ? 'admin.album_updated' : 'admin.album_created', language))
      await fetchAlbums(true)
      invalidateDesktopCache(['overview'])
      onAlbumsChanged?.()
    } catch (error) {
      toast.error(errorMessage(error, t('common.error', language)))
    } finally {
      setSaving(false)
    }
  }, [albums.length, cloudService, currentAlbum, fetchAlbums, language, onAlbumsChanged])

  const handleDelete = useCallback(async (album: Album) => {
    if (!confirm(t('admin.album_delete_confirm', language))) return
    try {
      await appApi().DeleteAlbum(album.id, cloudService)
      if (currentAlbum?.id === album.id) setCurrentAlbum(null)
      toast.success(t('common.deleted', language))
      await fetchAlbums(true)
      invalidateDesktopCache(['overview', 'photos'])
    } catch (error) {
      toast.error(errorMessage(error, t('common.error', language)))
    }
  }, [cloudService, currentAlbum?.id, fetchAlbums, language])

  const togglePublished = useCallback(async (album: Album) => {
    try {
      const updated = normalizeAlbum(await appApi().UpdateAlbum(album.id, { isPublished: !album.isPublished }, cloudService))
      await fetchAlbums(true)
      invalidateDesktopCache(['overview'])
      if (currentAlbum?.id === updated.id) {
        setCurrentAlbum(current => current ? { ...current, isPublished: updated.isPublished } : current)
      }
    } catch (error) {
      toast.error(errorMessage(error, t('common.error', language)))
    }
  }, [cloudService, currentAlbum?.id, fetchAlbums, language])

  const handleAddPhotos = useCallback(async () => {
    if (!currentAlbum?.id || selectedPhotoIds.size === 0) return
    setSaving(true)
    try {
      const updated = normalizeAlbum(await appApi().AddPhotosToAlbum(currentAlbum.id, Array.from(selectedPhotoIds), cloudService))
      setCurrentAlbum(updated)
      setSelectedPhotoIds(new Set())
      setShowPhotoSelector(false)
      setPhotoSelectorSearch('')
      await fetchAlbums(true)
      invalidateDesktopCache(['photos'])
      toast.success(t('admin.photos_added', language))
      onAlbumsChanged?.()
    } catch (error) {
      toast.error(errorMessage(error, t('common.error', language)))
    } finally {
      setSaving(false)
    }
  }, [cloudService, currentAlbum?.id, fetchAlbums, language, onAlbumsChanged, selectedPhotoIds])

  const handleRemovePhoto = useCallback(async (photoId: string) => {
    if (!currentAlbum?.id) return
    try {
      const updated = normalizeAlbum(await appApi().RemovePhotoFromAlbum(currentAlbum.id, photoId, cloudService))
      setCurrentAlbum(updated)
      await fetchAlbums(true)
      invalidateDesktopCache(['photos'])
      toast.success(t('admin.photo_removed', language))
      onAlbumsChanged?.()
    } catch (error) {
      toast.error(errorMessage(error, t('common.error', language)))
    }
  }, [cloudService, currentAlbum?.id, fetchAlbums, language, onAlbumsChanged])

  const handleSetCover = useCallback(async (photoId: string) => {
    if (!currentAlbum?.id) return
    try {
      const updated = normalizeAlbum(await appApi().SetAlbumCover(currentAlbum.id, photoId, cloudService))
      setCurrentAlbum(updated)
      await fetchAlbums(true)
      toast.success(t('admin.cover_set', language))
      onAlbumsChanged?.()
    } catch (error) {
      toast.error(errorMessage(error, t('common.error', language)))
    }
  }, [cloudService, currentAlbum?.id, fetchAlbums, language, onAlbumsChanged])

  const availablePhotos = useMemo(() => {
    const currentPhotoIds = new Set(currentAlbum?.photos?.map(photo => photo.id) ?? [])
    const query = photoSelectorSearch.trim().toLowerCase()
    return photos.filter(photo => {
      if (currentPhotoIds.has(photo.id)) return false
      if (!query) return true
      return [photo.title, photo.tags].some(value => value?.toLowerCase().includes(query))
    })
  }, [currentAlbum?.photos, photoSelectorSearch, photos])

  if (currentAlbum) {
    return (
      <>
        <PageHeader
          title={currentAlbum.name || t('admin.new_album', language)}
          description={`${currentAlbum.photoCount} ${t('admin.photos', language)}`}
          actions={
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" onClick={handleBackToList} className="text-muted-foreground">
                <ChevronLeft /> {t('admin.back_list', language)}
              </Button>
              {activeTab === 'overview' && (
                <Button size="sm" onClick={handleSave} disabled={saving || !currentAlbum.name.trim()}>
                  {saving ? <RefreshCw className="animate-spin" /> : <Save />}
                  {t('common.save', language)}
                </Button>
              )}
            </div>
          }
        />

        <ScrollArea className="flex-1" contentClassName="p-6" orientation="both">
          {/* 页签：改用 Nova Tabs（line 变体 = 底部指示条，视觉密度与原手写页签一致） */}
          <Tabs value={activeTab} onValueChange={value => setActiveTab(value as DetailTab)} className="gap-0">
            <TabsList variant="line" className="mb-6 h-auto w-full justify-start gap-4 rounded-none border-b p-0" style={{ borderColor: 'var(--border)' }}>
              <TabsTrigger value="overview" className="h-auto flex-none px-0 pb-2 text-sm">
                {t('admin.overview', language)}
              </TabsTrigger>
              <TabsTrigger value="photos" className="h-auto flex-none px-0 pb-2 text-sm">
                {t('admin.manage_photos', language)}
              </TabsTrigger>
            </TabsList>

            <TabsContent value="overview">
              <AlbumOverview album={currentAlbum} onChange={setCurrentAlbum} language={language} autoFocus={!currentAlbum.id} />
            </TabsContent>

            <TabsContent value="photos">
              {!currentAlbum.id ? (
                <div className="flex flex-col items-center justify-center h-56 border border-dashed rounded-lg" style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}>
                  <ImageIcon size={32} className="mb-3 opacity-40" />
                  <p className="text-sm mb-4">{t('admin.save_first_hint', language)}</p>
                  <Button size="sm" onClick={handleSave} disabled={saving || !currentAlbum.name.trim()}>
                    <Save /> {t('common.save', language)}
                  </Button>
                </div>
              ) : loadingCurrentAlbum ? (
                <ListSkeleton count={4} />
              ) : showPhotoSelector ? (
                <AlbumPhotoSelector
                  photos={availablePhotos}
                  selectedIds={selectedPhotoIds}
                  search={photoSelectorSearch}
                  saving={saving}
                  onSearchChange={setPhotoSelectorSearch}
                  onToggle={photoId => setSelectedPhotoIds(current => {
                    const next = new Set(current)
                    if (next.has(photoId)) next.delete(photoId)
                    else next.add(photoId)
                    return next
                  })}
                  onConfirm={handleAddPhotos}
                  onClose={() => {
                    setShowPhotoSelector(false)
                    setSelectedPhotoIds(new Set())
                    setPhotoSelectorSearch('')
                  }}
                  language={language}
                />
              ) : (
                <AlbumPhotos
                  album={currentAlbum}
                  onRemovePhoto={handleRemovePhoto}
                  onSetCover={handleSetCover}
                  onShowSelector={() => setShowPhotoSelector(true)}
                  language={language}
                />
              )}
            </TabsContent>
          </Tabs>
        </ScrollArea>
      </>
    )
  }

  return (
    <>
      <PageHeader
        title={t('admin.page_albums', language)}
        description={`${albums.length} albums`}
        actions={
          <Button size="sm" onClick={handleCreateAlbum}>
            <Plus /> {t('admin.create_album', language)}
          </Button>
        }
      />

      <ScrollArea className="flex-1" contentClassName="p-6" orientation="both">
        {loading ? (
          <CardGridSkeleton count={8} cols={4} />
        ) : albums.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-64 border border-dashed rounded-lg" style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}>
            <ImageIcon size={32} className="mb-3 opacity-40" />
            <p className="text-sm mb-4">{t('admin.no_albums', language)}</p>
            <Button variant="outline" size="sm" onClick={handleCreateAlbum}>
              <Plus /> {t('admin.create_first_album', language)}
            </Button>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            {albums.map(album => (
              <div
                key={album.id}
                role="button"
                tabIndex={0}
                onClick={() => void openAlbum(album)}
                onKeyDown={event => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    void openAlbum(album)
                  }
                }}
                className="rounded-lg border overflow-hidden group cursor-pointer transition-opacity hover:opacity-90"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}
              >
                <div className="aspect-video relative"
                  style={{ backgroundColor: 'var(--muted)' }}>
                  {album.coverUrl ? (
                    <img src={resolveAssetUrl(album.coverUrl)} alt="" className="w-full h-full object-cover" />
                  ) : (
                    <div className="flex items-center justify-center h-full" style={{ color: 'var(--muted-foreground)' }}><ImageIcon size={28} /></div>
                  )}
                </div>
                <div className="p-3">
                  <div className="flex items-center justify-between mb-1">
                    <h3 className="text-sm font-medium truncate">{album.name}</h3>
                    <span className="text-xs px-1.5 py-0.5 rounded"
                      style={{
                        backgroundColor: album.isPublished ? 'var(--accent)' : 'var(--muted)',
                        color: album.isPublished ? 'var(--accent-foreground)' : 'var(--muted-foreground)',
                      }}>
                      {album.isPublished ? t('admin.albums_status_published', language) : t('admin.albums_status_draft', language)}
                    </span>
                  </div>
                  {album.location && (
                    <p className="mb-1 flex items-center gap-1 text-xs" style={{ color: 'var(--muted-foreground)' }}>
                      <MapPin size={12} className="shrink-0" />
                      <span className="truncate">{album.location}</span>
                    </p>
                  )}
                  <p className="text-xs mb-2" style={{ color: 'var(--muted-foreground)' }}>
                    {album.photoCount} {t('admin.photos', language)}
                  </p>
                  <div className="flex items-center gap-1">
                    <Button variant="ghost" size="icon-sm" onClick={event => { event.stopPropagation(); void togglePublished(album) }} title={t('admin.publish', language)} aria-label={t('admin.publish', language)} className="text-muted-foreground">
                      {album.isPublished ? <EyeOff /> : <Eye />}
                    </Button>
                    <Button variant="ghost" size="icon-sm" onClick={event => { event.stopPropagation(); void handleDelete(album) }} title={t('common.delete', language)} aria-label={t('common.delete', language)} className="text-destructive hover:text-destructive">
                      <Trash2 />
                    </Button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </ScrollArea>
    </>
  )
}
