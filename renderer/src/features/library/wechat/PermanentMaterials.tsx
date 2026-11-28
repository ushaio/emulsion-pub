import { ScrollArea } from '@/components/ui/scroll-area'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowDown, ArrowUp, Film, Image as ImageIcon, LayoutGrid, List, Mic, RefreshCw, SearchX, ShieldAlert, ShieldCheck, Upload } from 'lucide-react'
import type { WeChatMaterialCapability, WeChatMaterialItem } from '@/types/service-models'
import {
  LibraryCardCaption,
  LibraryCardCaptionBelow,
  LibraryCardBadge,
  LibraryCardFocusRing,
  LibraryCardMediaStack,
  LibraryCountBar,
  LibraryEmptyState,
  LibraryJustifiedRows,
  LibrarySearchInput,
  LibraryStatusBar,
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
  formatMaterialTime,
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

const VIEW_MODE_KEY = 'mo-gallery:wechat-permanent:view-mode'
const SORT_KEY = 'mo-gallery:wechat-permanent:sort'

const TYPE_ICONS = {
  image: ImageIcon,
  voice: Mic,
  video: Film,
} as const

interface PermanentMaterialsProps {
  active: boolean
  /** 外部写操作（上传 / 删除）后自增，用来触发重新拉取。 */
  revision: number
  selectedId: string | null
  onSelect: (item: WeChatMaterialItem) => void
  materialType: WeChatMaterialType
  onUpload: () => void
  capability: WeChatMaterialCapability | null
  capabilityError: string | null
  capabilityChecking: boolean
  onRefreshCapability: () => void
  /** 中栏共用的搜索词（微信没有素材搜索接口，这里只在已拉取的素材里按名称过滤）。 */
  searchQuery: string
  onSearchQueryChange: (value: string) => void
}

/**
 * 永久素材（中栏）。
 *
 * 微信的永久素材按类型分栏、可分页拉取（offset / count，count 上限 20），所以这里是
 * 「图片网格 + 加载更多」；类型的切换在左侧栏的「类型」分组里（与其他资源库一致）。
 * 三处刻意与普通列表不同（design.md §5、§6）：
 *   ① 分页靠滚动到底自动续拉，同时留一个显式「加载更多」按钮兜底；
 *   ② 空态分三种：还没有素材 / 请求被微信拒绝（errcode 原样显示）/ 后端也说不清；
 *   ③ 底栏摆「能力自检」状态（与其他资源库共用 LibraryStatusBar），把 `get_materialcount`
 *      的真实 errcode 原样摆出来 —— 个人主体未认证订阅号没有永久素材权限时，用户看到的
 *      是微信的理由，不是「加载失败」。
 *   ④ 顶部有搜索框：微信没有素材搜索接口（服务端也只能在一页里过滤），所以按名称在
 *      已拉取的素材里做客户端过滤（与云端胶卷库同款），「加载更多」继续拉后面的页来扩大范围。
 *   ⑤ 「上传」不在中栏里，投放到资源库页顶栏右侧（与其他资源库的页面级主操作一致）。
 *   ⑥ 工具栏带视图切换（网格 / 列表）与排序（更新时间 / 名称 + 升降序），与云端胶卷页
 *      同款同位；微信接口没有服务端排序，排序同样只作用于已拉取的素材，两值都记进 localStorage。
 */
export function PermanentMaterials({
  active,
  revision,
  selectedId,
  onSelect,
  materialType,
  onUpload,
  capability,
  capabilityError,
  capabilityChecking,
  onRefreshCapability,
  searchQuery,
  onSearchQueryChange,
}: PermanentMaterialsProps) {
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
  /* 上传是这一页的主操作，投放到资源库页顶栏右侧的槽位（与云端胶卷页的「新建胶卷」、
     本地资源库的「导入」同处一行）；永久 / 临时两栏共用同一个槽位，按 active 抢占。 */
  const toolbarSlot = usePortalTarget('[data-library-toolbar-slot]', active)
  const { elementRef: scrollRef, width } = useElementWidth<HTMLDivElement>()
  // 缩放变量只写这个滚动容器子树（只含素材卡片），避免拖动时整份文档重算。
  useLibraryTileRoot(scrollRef)
  const loadedKeyRef = useRef<string | null>(null)
  const loadingRef = useRef(false)
  const requestIdRef = useRef(0)

  // 视图与排序像云端胶卷页一样记进 localStorage（按栏分 key，切回来还在）。
  const [viewMode, setViewMode] = useState<MaterialViewMode>(() => readMaterialViewMode(VIEW_MODE_KEY, 'grid'))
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
        const page = await getWeChatMaterials(
          'permanent',
          materialType,
          nextOffset,
          WECHAT_MATERIAL_PAGE_SIZE,
        )
        if (requestId !== requestIdRef.current) return
        setItems((previous) => (append ? [...previous, ...page.items] : page.items))
        setTotal(page.total)
        setHasMore(page.hasMore)
        setErrorText(null)
      } catch (error) {
        if (requestId !== requestIdRef.current) return
        setErrorText(
          toWeChatMaterialError(
            error,
            t('admin.wechat_materials_load_failed', language),
          ).message,
        )
        if (!append) {
          setItems([])
          setTotal(0)
          setHasMore(false)
        }
      } finally {
        loadingRef.current = false
        if (requestId === requestIdRef.current) {
          setLoading(false)
          setLoadingMore(false)
        }
      }
    },
    [language, materialType],
  )

  // 首次进入 / 换类型 / 上游写操作后各拉一次首页；切来源回来命中同一个 key 就不再打扰后端。
  useCachedPageEffect(() => {
    if (!active) return
    const key = `${materialType}:${revision}`
    if (loadedKeyRef.current === key) return
    loadedKeyRef.current = key
    void loadPage(0, false)
  }, [active, loadPage, materialType, revision])

  const loadMore = useCallback(() => {
    if (!hasMore || loadingRef.current) return
    void loadPage(items.length, true)
  }, [hasMore, items.length, loadPage])

  const handleScroll = useCallback(() => {
    const element = scrollRef.current
    if (!element || !hasMore || loadingRef.current) return
    if (element.scrollHeight - element.scrollTop - element.clientHeight < 320) loadMore()
  }, [hasMore, loadMore, scrollRef])

  // 搜索只在已拉取的素材里按名称过滤（微信没有素材搜索接口，服务端也只能在一页里过滤）；
  // 「加载更多」继续把后面的页拉进来，命中集因此会随分页一起扩大 —— 与云端胶卷库同一套做法。
  // 排序同口径：微信接口固定按更新时间倒序出页，没有服务端排序，这里只排已拉取的部分。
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

  // 微信明确拒绝了这次请求（能力自检 !ok）时，空态要说「没有权限」而不是「加载失败」，
  // 但无论哪一种，description 里的原始 error 都要原样显示 —— 那里面才有 errcode。
  const permissionDenied = capability !== null && !capability.ok
  const emptyVisible = !loading && items.length === 0
  // 拉回来了素材、但这一页没有一条命中关键词：这是搜索的结果，不是「还没有素材」。
  const searchEmptyVisible =
    searching && !loading && items.length > 0 && visibleItems.length === 0
  const emptyTitle =
    errorText === null
      ? t('admin.wechat_materials_empty', language)
      : permissionDenied
        ? t('admin.wechat_materials_no_permission', language)
        : t('admin.wechat_materials_load_failed', language)
  const emptyDescription =
    errorText === null
      ? t('admin.wechat_materials_empty_desc', language)
      : permissionDenied && capability
        ? t('admin.wechat_materials_no_permission_desc', language, {
            errcode: capability.errcode,
            errmsg: capability.errmsg || errorText,
          })
        : errorText

  // 自检还没跑过 → 转圈；跑过且 ok → 绿；其余（微信明确拒绝 / 请求本身失败）→ 红。
  // 底栏与其他资源库一致，用「图标 + 文字」直排（图标 11px、语义色直接上文字），不上
  // LibraryStatusPill —— 那是工具栏右侧状态位 / 卡片角标的样式（自带 ml-auto、带底色的
  // 小号胶囊），放进左对齐的底栏还得再包一层去抵消 ml-auto，凭空多出一层 flex 嵌套。
  const capabilityStatus = capability?.ok
    ? { icon: ShieldCheck, color: '#16A34A', label: t('admin.wechat_materials_capability_ok', language) }
    : capabilityChecking && !capability
      ? { icon: RefreshCw, color: 'var(--muted-foreground)', label: t('admin.wechat_materials_capability_checking', language) }
      : { icon: ShieldAlert, color: 'var(--destructive)', label: t('admin.wechat_materials_capability_failed', language) }
  const CapabilityStatusIcon = capabilityStatus.icon

  // 搜索把整页都滤掉时列表是空的、滚不到底，靠滚动续拉就失效了；这时把「加载更多」显式
  // 留在空态下面，用户还能自己往后翻，把命中集扩大。
  const loadMoreButton = hasMore ? (
    <div className="flex items-center justify-center py-3">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={loadMore}
        disabled={loadingMore}
        className="px-4 text-xs font-medium text-muted-foreground"
      >
        {loadingMore
          ? t('admin.wechat_materials_loading_more', language)
          : t('admin.wechat_materials_load_more', language)}
      </Button>
    </div>
  ) : null

  /* 顶栏按钮：尺寸与云端胶卷页的「新建胶卷」、本地资源库的「导入」对齐（顶栏行高 h-12）。 */
  const uploadAction = (
    <Button type="button" size="default" onClick={onUpload} className="gap-1.5 px-3.5 text-xs shadow-sm">
      <Upload className="size-3.5" />
      {t('admin.wechat_materials_upload', language)}
    </Button>
  )

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {toolbarSlot && createPortal(uploadAction, toolbarSlot)}

      {/* 搜索框与计数条与其他资源库同一套壳：LibraryToolbar 玻璃材质带（min-h-13、
          py-2，云端胶卷 / 云照片 / 本地工作台都是它）+ 滚动区内的 sticky 计数条。
          视图切换与排序对齐云端胶卷页：类型筛选只在左侧栏（那是这一栏的类型分组），
          微信没有标签 / 品牌维度，工具栏里放可行的两项。 */}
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

      <ScrollArea
        viewportRef={scrollRef}
        onScroll={handleScroll}
        className="min-h-0 flex-1" contentClassName="px-3 pb-3"
      >
        <LibraryCountBar
          icon={TYPE_ICONS[materialType]}
          title={materialTypeLabel(materialType, language)}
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
            icon={errorText === null ? TYPE_ICONS[materialType] : ShieldAlert}
            title={emptyTitle}
            description={emptyDescription}
            actionLabel={
              errorText === null
                ? undefined
                : t('admin.wechat_materials_retry', language)
            }
            onAction={errorText === null ? undefined : () => void loadPage(0, false)}
          />
        ) : viewMode === 'grid' ? (
          <>
            <LibraryJustifiedRows
              items={visibleItems}
              ratios={ratios}
              containerWidth={containerWidth}
              scrollRef={scrollRef}
              layoutKey={`wechat-permanent-${materialType}`}
              renderItem={(item) => {
                const expired = isMaterialExpired(item, now)
                const typeLabel = materialTypeLabel(item.type, language)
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
                            meta={expired ? t('admin.wechat_materials_expired', language) : typeLabel}
                          />
                        }
                        image={
                          <MaterialThumb
                            mediaId={item.mediaId}
                            kind="permanent"
                            materialType={item.type}
                            label={item.name}
                            icon={materialTypeIcon(item.type)}
                          />
                        }
                      />
                      {!captionBelow && (
                        <LibraryCardCaption
                          name={item.name}
                          meta={expired ? t('admin.wechat_materials_expired', language) : typeLabel}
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
          <>
            <div className="flex flex-col gap-0.5">
              {visibleItems.map((item) => (
                <MaterialListRow
                  key={item.mediaId}
                  item={item}
                  kind="permanent"
                  language={language}
                  now={now}
                  selected={selectedId === item.mediaId}
                  onSelect={onSelect}
                />
              ))}
            </div>

            {loadMoreButton}
          </>
        )}
      </ScrollArea>

      {/* 能力自检摆在中栏底栏 —— 与云端照片库共用同一条 LibraryStatusBar（左侧状态/计数、
          右侧动作按钮），中栏顶部因此只剩「上传」与计数条。微信的业务错误不会抛异常，
          而是回在 errcode / errmsg 里，这里原样摆出来，不静默吞掉。 */}
      <LibraryStatusBar>
        <div
          className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden whitespace-nowrap text-[11px]"
          style={{ color: 'var(--muted-foreground)' }}
          title={t('admin.wechat_materials_capability_hint', language)}
        >
          {/* 能力自检状态：与其他资源库底栏同款 —— 图标 + 11px 文字直排（PeoplePanel /
              本地工作台的扫描状态条同一写法），不再套工具栏的胶囊。 */}
          <span
            className="flex shrink-0 items-center gap-1.5"
            style={{ color: capabilityStatus.color }}
          >
            <CapabilityStatusIcon
              size={11}
              className={capabilityChecking && !capability ? 'animate-spin' : undefined}
            />
            {capabilityStatus.label}
          </span>

          {capability?.ok && (
            <span>
              {t('admin.wechat_materials_capability_counts', language, {
                image: capability.counts?.image ?? 0,
                voice: capability.counts?.voice ?? 0,
                video: capability.counts?.video ?? 0,
              })}
              {' · '}
              {t('admin.wechat_materials_capability_checked_at', language, {
                time: formatMaterialTime(capability.checkedAt, language),
              })}
            </span>
          )}

          {capability && !capability.ok && (
            <span>
              {`errcode ${capability.errcode}${capability.errmsg ? ` ${capability.errmsg}` : ''}`}
            </span>
          )}

          {!capability && capabilityError && (
            <span className="truncate" title={capabilityError}>
              {capabilityError}
            </span>
          )}
        </div>

        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={onRefreshCapability}
          disabled={capabilityChecking}
          className="shrink-0 gap-1.5 px-2 text-[10px] disabled:cursor-wait"
        >
          <RefreshCw size={11} className={capabilityChecking ? 'animate-spin' : undefined} />
          {t('admin.wechat_materials_capability_refresh', language)}
        </Button>
      </LibraryStatusBar>
    </div>
  )
}
