import { ScrollArea } from '@/components/ui/scroll-area'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowDown, ArrowUp, Clock, LayoutGrid, List, RefreshCw, SearchX, Upload } from 'lucide-react'
import type { WeChatMaterialItem } from '@/types/service-models'
import {
  LibraryCardBadge,
  LibraryCardCaption,
  LibraryCardCaptionBelow,
  LibraryCardFocusRing,
  LibraryCardMediaStack,
  LibraryCountBar,
  LibraryEmptyState,
  LibraryJustifiedRows,
  LibrarySearchInput,
  LibraryToolbar,
  LibraryViewToggle,
  libraryJustifiedTileStyle,
  useLibraryTileRoot,
} from '@/components/ui/library/index'
import { SelectDropdown } from '@/components/ui/SelectDropdown'
import { Button } from '@/components/ui/button'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
import { usePortalTarget } from '@/hooks/usePortalTarget'
import { usePreferences } from '@/store/preferences'
import { t } from '@/lib/i18n'
import {
  getWeChatMaterials,
  toWeChatMaterialError,
  WECHAT_MATERIAL_PAGE_SIZE,
  type WeChatMaterialType,
} from '@/lib/api/wechat-materials'
import { MaterialThumb } from './MaterialThumb'
import { MaterialListRow } from './MaterialListRow'
import { useElementWidth } from './useElementWidth'
import {
  formatRemaining,
  GRID_INLINE_PADDING,
  isMaterialExpired,
  materialTypeIcon,
  materialTypeLabel,
  readMaterialSort,
  readMaterialViewMode,
  useNow,
  writeMaterialSort,
  writeMaterialViewMode,
  type MaterialSortField,
  type MaterialSortOrder,
  type MaterialViewMode,
} from './shared'

const VIEW_MODE_KEY = 'mo-gallery:wechat-temporary:view-mode'
const SORT_KEY = 'mo-gallery:wechat-temporary:sort'

interface TemporaryMaterialsProps {
  active: boolean
  revision: number
  selectedId: string | null
  onSelect: (item: WeChatMaterialItem) => void
  /** 临时素材列表与上传都按当前类型过滤（Go 侧会把 type 送到服务端校验），与永久素材共用这个状态。 */
  materialType: WeChatMaterialType
  onUpload: () => void
  /** 把条数回传给外层侧栏徽标。 */
  onTotalChange: (total: number) => void
  /** 中栏共用的搜索词（只在已拉取的记录里按名称过滤，微信没有素材搜索接口）。 */
  searchQuery: string
  onSearchQueryChange: (value: string) => void
}

/**
 * 临时素材（中栏）。
 *
 * 微信没有「列出临时素材」的接口，所以这里的列表来自**服务端自建的索引**，只包含
 * 通过本服务端上传过的记录（design.md §2 服务端契约 §3），并跟随左侧栏的「类型」过滤。
 * 两处必须让用户看明白：
 *   ① 列表不是微信侧的全量 —— 顶部文案直说只有本机上传过的记录；
 *   ② 临时素材 3 天（72h）后由微信回收且不可逆 —— 每行给出剩余有效期倒计时，
 *      过期打标，此时「保存到本地」也不可用（design.md §6③）。
 *   ③ 顶部搜索框与永久素材共用同一个关键词，按名称在已拉取的索引记录里客户端过滤。
 *   ④ 「上传」不在中栏里，投放到资源库页顶栏右侧（与其他资源库的页面级主操作一致）。
 *   ⑤ 工具栏带视图切换（网格 / 列表，默认列表）与排序（上传时间 / 名称 + 升降序），
 *      与云端胶卷页同款；排序同样只在已拉取的记录里做，两值都记进 localStorage。
 */
export function TemporaryMaterials({
  active,
  revision,
  selectedId,
  onSelect,
  materialType,
  onUpload,
  onTotalChange,
  searchQuery,
  onSearchQueryChange,
}: TemporaryMaterialsProps) {
  const language = usePreferences((state) => state.language)
  // 文件名落点是整个资源库共用的偏好（设置 → 资源库 → 个性化），微信素材网格同样跟随。
  const captionBelow = usePreferences((state) => state.libraryCaptionPlacement) === 'below'
  const [items, setItems] = useState<WeChatMaterialItem[]>([])
  const [total, setTotal] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)

  const now = useNow()
  /* 「上传」投放到资源库页顶栏右侧（与永久素材共用同一槽位，按 active 抢占）。 */
  const toolbarSlot = usePortalTarget('[data-library-toolbar-slot]', active)
  const { elementRef: scrollRef, width } = useElementWidth<HTMLDivElement>()
  // 缩放变量只写这个滚动容器子树（只含素材卡片），避免拖动时整份文档重算。
  useLibraryTileRoot(scrollRef)
  const loadedKeyRef = useRef<string | null>(null)
  const loadingRef = useRef(false)
  const requestIdRef = useRef(0)

  // 视图与排序记进 localStorage（与永久素材栏同一套 helpers，各持一份 key）；
  // 临时栏默认列表 —— 它原本就是列表形态，网格是这次补齐的另一半。
  const [viewMode, setViewMode] = useState<MaterialViewMode>(() => readMaterialViewMode(VIEW_MODE_KEY, 'list'))
  const [sort, setSort] = useState(() => readMaterialSort(SORT_KEY))
  useEffect(() => {
    writeMaterialViewMode(VIEW_MODE_KEY, viewMode)
  }, [viewMode])
  useEffect(() => {
    writeMaterialSort(SORT_KEY, sort.field, sort.order)
  }, [sort])

  const loadPage = useCallback(
    async (nextOffset: number, append: boolean) => {
      if (loadingRef.current) return
      loadingRef.current = true
      const requestId = requestIdRef.current + 1
      requestIdRef.current = requestId
      if (append) setLoadingMore(true)
      else setLoading(true)
      try {
        // 临时素材同样按左边栏选中的类型过滤（服务端在自建索引上过滤，不分页键）。
        const page = await getWeChatMaterials('temporary', materialType, nextOffset, WECHAT_MATERIAL_PAGE_SIZE)
        if (requestId !== requestIdRef.current) return
        setItems((previous) => (append ? [...previous, ...page.items] : page.items))
        setTotal(page.total)
        setHasMore(page.hasMore)
        setErrorText(null)
        onTotalChange(page.total)
      } catch (error) {
        if (requestId !== requestIdRef.current) return
        setErrorText(
          toWeChatMaterialError(error, t('admin.wechat_materials_load_failed', language)).message,
        )
        if (!append) {
          setItems([])
          setTotal(0)
          setHasMore(false)
          onTotalChange(0)
        }
      } finally {
        loadingRef.current = false
        if (requestId === requestIdRef.current) {
          setLoading(false)
          setLoadingMore(false)
        }
      }
    },
    [language, materialType, onTotalChange],
  )

  useCachedPageEffect(() => {
    if (!active) return
    const key = `${materialType}:${revision}`
    if (loadedKeyRef.current === key) return
    loadedKeyRef.current = key
    void loadPage(0, false)
  }, [active, loadPage, materialType, revision])

  const emptyVisible = !loading && items.length === 0

  // 搜索与永久素材同款：只在已拉取的记录里按名称过滤（微信没有素材搜索接口）。
  // 排序同口径：服务端索引按上传时间出页，没有服务端排序，这里只排已拉取的部分。
  const query = searchQuery.trim().toLowerCase()
  const searching = query !== ''
  const visibleItems = useMemo(() => {
    const matched = searching
      ? items.filter((item) => item.name.toLowerCase().includes(query))
      : items
    const direction = sort.order === 'asc' ? 1 : -1
    return [...matched].sort((left, right) => {
      if (sort.field === 'name') return direction * left.name.localeCompare(right.name)
      const leftTime = new Date(left.updateTime || left.uploadedAt || 0).getTime() || 0
      const rightTime = new Date(right.updateTime || right.uploadedAt || 0).getTime() || 0
      return direction * (leftTime - rightTime)
    })
  }, [items, query, searching, sort])
  const ratios = useMemo(() => visibleItems.map(() => 1), [visibleItems])
  const containerWidth = Math.max(1, width - GRID_INLINE_PADDING)
  const searchEmptyVisible =
    searching && !loading && items.length > 0 && visibleItems.length === 0

  // 搜索结果为空时列表滚不动，靠滚动续拉会失效，所以「加载更多」在空态下也要留着。
  const loadMoreButton = hasMore ? (
    <div className="flex items-center justify-center py-3">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => void loadPage(items.length, true)}
        disabled={loadingMore}
        className="px-4 text-xs font-medium text-muted-foreground"
      >
        {loadingMore
          ? t('admin.wechat_materials_loading_more', language)
          : t('admin.wechat_materials_load_more', language)}
      </Button>
    </div>
  ) : null

  /* 顶栏按钮：与永久素材栏、云端胶卷页的页面级主操作同款同位置。 */
  const uploadAction = (
    <Button type="button" size="default" onClick={onUpload} className="gap-1.5 px-3.5 text-xs shadow-sm">
      <Upload className="size-3.5" />
      {t('admin.wechat_materials_upload', language)}
    </Button>
  )

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {toolbarSlot && createPortal(uploadAction, toolbarSlot)}

      {/* 与其他资源库同一套工具栏壳（LibraryToolbar 玻璃材质带，min-h-13、py-2）——
          此前是裸 px-3 pt-3 行，比云端 / 本地矮 8px 且没有材质带，切来源就错位。
          视图切换与排序对齐云端胶卷页 / 永久素材栏。 */}
      <LibraryToolbar>
        <LibrarySearchInput
          className="max-w-sm"
          value={searchQuery}
          onChange={onSearchQueryChange}
          placeholder={t('admin.wechat_materials_search_placeholder', language)}
          clearLabel={t('admin.wechat_materials_search_clear', language)}
        />
        <LibraryViewToggle
          value={viewMode}
          onChange={(value) => setViewMode(value as MaterialViewMode)}
          options={[
            { value: 'grid', icon: LayoutGrid, title: t('admin.wechat_materials_view_grid', language) },
            { value: 'list', icon: List, title: t('admin.wechat_materials_view_list', language) },
          ]}
        />
        <SelectDropdown
          value={sort.field}
          options={[
            { value: 'time', label: t('admin.wechat_materials_sort_time', language) },
            { value: 'name', label: t('admin.wechat_materials_sort_name', language) },
          ]}
          onChange={(value) => setSort((current) => ({ ...current, field: value === 'name' ? 'name' : 'time' }))}
          ariaLabel={t('admin.wechat_materials_sort_aria', language)}
          className="w-28 shrink-0"
        />
        <Button
          type="button"
          variant="outline"
          size="icon"
          onClick={() => setSort((current) => ({ ...current, order: current.order === 'asc' ? 'desc' : 'asc' }))}
          title={sort.order === 'asc' ? t('admin.wechat_materials_sort_asc', language) : t('admin.wechat_materials_sort_desc', language)}
          aria-label={sort.order === 'asc' ? t('admin.wechat_materials_sort_asc', language) : t('admin.wechat_materials_sort_desc', language)}
          className="shrink-0 bg-input"
        >
          {sort.order === 'asc' ? <ArrowUp className="size-3.5" /> : <ArrowDown className="size-3.5" />}
        </Button>
      </LibraryToolbar>

      {/* 微信侧没有临时素材列表接口，这个列表是服务端自建索引 —— 必须说清楚，否则用户会以为素材丢了。 */}
      <p className="shrink-0 px-3 pt-2 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
        {t('admin.wechat_materials_temporary_hint', language)}
      </p>
      <p className="shrink-0 px-3 pt-1 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
        {t('admin.wechat_materials_temporary_expiry_hint', language)}
      </p>

      {/* 计数条与云端 / 本地一致，放回滚动区内部（sticky top-0 只有贴在滚动容器上才生效）。 */}
      <ScrollArea viewportRef={scrollRef} className="min-h-0 flex-1" contentClassName="px-3 pb-3">
        <LibraryCountBar
          icon={Clock}
          title={t('admin.wechat_materials_nav_temporary', language)}
          count={
            searching
              ? t('admin.wechat_materials_search_matched', language, {
                  matched: visibleItems.length,
                  loaded: items.length,
                })
              : t('admin.wechat_materials_total', language, { count: total })
          }
        />

        {loading && items.length === 0 ? (
          <p className="py-10 text-center text-xs" style={{ color: 'var(--muted-foreground)' }}>
            {t('common.loading', language)}
          </p>
        ) : searchEmptyVisible ? (
          <>
            <LibraryEmptyState
              className="py-10"
              icon={SearchX}
              title={t('admin.wechat_materials_search_empty', language)}
              description={t('admin.wechat_materials_search_empty_desc', language)}
            />
            {loadMoreButton}
          </>
        ) : emptyVisible ? (
          <LibraryEmptyState
            className="py-10"
            icon={errorText === null ? Clock : RefreshCw}
            title={errorText === null
              ? t('admin.wechat_materials_temporary_empty', language)
              : t('admin.wechat_materials_load_failed', language)}
            description={errorText ?? t('admin.wechat_materials_temporary_empty_desc', language)}
            actionLabel={errorText === null ? undefined : t('admin.wechat_materials_retry', language)}
            onAction={errorText === null ? undefined : () => void loadPage(0, false)}
          />
        ) : viewMode === 'grid' ? (
          <>
            <LibraryJustifiedRows
              items={visibleItems}
              ratios={ratios}
              containerWidth={containerWidth}
              scrollRef={scrollRef}
              layoutKey={`wechat-temporary-${materialType}`}
              renderItem={(item) => {
                const expired = isMaterialExpired(item, now)
                return (
                  <div
                    key={item.mediaId}
                    className="group relative overflow-hidden rounded-md"
                    style={libraryJustifiedTileStyle(1)}
                  >
                    {/* 整块封面即点击目标、需铺满瓦片：ghost 变体 + h-full/p-0 覆写掉 Button 的
                        固定高度与内边距，block 覆写掉 inline-flex，封面才能满幅。 */}
                    <Button
                      type="button"
                      variant="ghost"
                      title={item.name}
                      onClick={() => onSelect(item)}
                      className="relative block h-full w-full overflow-hidden rounded-md p-0 hover:bg-transparent"
                    >
                      <LibraryCardMediaStack
                        captionBelow={captionBelow}
                        caption={
                          <LibraryCardCaptionBelow
                            name={item.name}
                            meta={
                              item.expiresAt
                                ? formatRemaining(item.expiresAt, now, language)
                                : materialTypeLabel(item.type, language)
                            }
                          />
                        }
                        image={
                          <MaterialThumb
                            mediaId={item.mediaId}
                            kind="temporary"
                            materialType={item.type}
                            label={item.name}
                            icon={materialTypeIcon(item.type)}
                          />
                        }
                      />
                      {!captionBelow && (
                        <LibraryCardCaption
                          name={item.name}
                          meta={
                            item.expiresAt
                              ? formatRemaining(item.expiresAt, now, language)
                              : materialTypeLabel(item.type, language)
                          }
                        />
                      )}
                      {expired && (
                        <span className="absolute right-2 top-2 z-20">
                          <LibraryCardBadge warn>
                            {t('admin.wechat_materials_expired', language)}
                          </LibraryCardBadge>
                        </span>
                      )}
                    </Button>
                    <LibraryCardFocusRing active={selectedId === item.mediaId} />
                  </div>
                )
              }}
            />

            {loadMoreButton}
          </>
        ) : (
          <div className="flex flex-col gap-1">
            {visibleItems.map((item) => (
              <MaterialListRow
                key={item.mediaId}
                item={item}
                kind="temporary"
                language={language}
                now={now}
                selected={selectedId === item.mediaId}
                onSelect={onSelect}
              />
            ))}
            {loadMoreButton}
          </div>
        )}
      </ScrollArea>
    </div>
  )
}
