import { LibraryPreviewFocus } from '@/components/ui/library/LibraryPreviewFocus'
import { observeLayoutSize } from '@/lib/ui/observe-layout-size'
import { selectLibraryItem, type LibrarySelectionIntent } from '@/lib/library/selection'
import { clearLibrarySelectionOnBackground, handleLibrarySelectionKey } from '@/components/ui/library/selection-events'
import { LibraryPaletteFilter } from '@/components/ui/library/LibraryPaletteFilter'
import {
  useState,
  useEffect,
  useCallback,
  useRef,
  useLayoutEffect,
  useMemo,
} from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { SelectDropdown } from "@/components/ui/SelectDropdown";
import { PhotoInfoSidebar } from "@/components/admin/PhotoInfoSidebar";
import { PhotoPreviewOverlay } from "@/components/admin/PhotoPreviewOverlay";
import { CloudAssetRepaint } from "./CloudAssetRepaint";
import { useOfficialAuth } from "@/contexts/OfficialAuthContext";
import { MoCloudAccessCard } from "./MoCloudAccessCard";
import { useAuth } from "@/contexts/AuthContext";
import { usePreferences, usePhotoFilters } from "@/store/preferences";
import { t } from "@/lib/i18n";
import { resolveAssetUrl, type PhotoDto } from "@/lib/api";
import { normalizePhotoTags } from "@/lib/photo/tags";
import { loadPersistentResource } from "@/lib/cache/persistent-cache";
import {
  type DesktopCacheDomain,
  getPhotosPageCache,
  getPhotosPageCacheGeneration,
  invalidateDesktopCache,
  setPhotosPageCache,
} from "@/lib/cache/app-cache";
import { useCachedPageEffect } from "@/hooks/useCachedPageEffect";
import { useDataRevision } from "@/hooks/useDataRevision";
import type { Album, Photo, PaginatedResponse } from "@/types/index";
import { useCloudScope } from "@/features/library/cloud/cloud-scope";
import { librarySourceForCloudService } from "@/features/library/source";
import {
  listCloudImages,
  deleteCloudImage,
  listCloudSitePhotos,
  listCloudSiteTags,
  backfillCloudPhotoSites,
  updateCloudSitePhoto,
  mapCloudImageToPhoto,
  OfficialCloudError,
  type CloudImageItem,
} from "@/lib/official/cloud";

import { toast } from "sonner";
import {BatchDeletePhotos, BatchUpdateShowFlag, CheckCloudDownloadConflictByFileName, DeletePhoto, GetDesktopStorageSources, GetPhotos, ToggleFeatured, ToggleShowFlag, UpdatePhoto} from '@/../bindings/mo-gallery-desktop/app';
import { GetAlbum, GetTags } from '@/lib/api/desktop-library';
import * as services from '@/types/service-models'
import * as storage_plugins from '@/../bindings/mo-gallery-desktop/storage_plugins/models';
import { getErrorMessage } from "@/lib/session/auth-errors";
import { SimpleDeleteDialog } from "@/components/admin/SimpleDeleteDialog";
import { StorageMoveDialog } from "@/components/admin/StorageMoveDialog";
import {
  localLibraryApi,
  parseLocalLibraryError,
} from "@/features/library/local/api";
import type { RecentLibrary } from "@/features/library/local/types";
import { LocalLibrarySaveDialog } from "@/components/ai/image/LibrarySaveDialog";
import {
  DownloadConflictDialog,
  type DownloadConflictPolicy,
} from "@/components/admin/DownloadConflictDialog";
import { BatchDownloadToDropdown } from "@/components/admin/BatchDownloadToDropdown";
import { useDownloadQueue } from "@/contexts/DownloadQueueContext";
import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  Trash2,
  Loader2,
  FolderInput,
  RefreshCw,
  X,
  CheckSquare,
  ImageOff,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
} from "lucide-react";
import {
  LibraryEmptyStateBlock,
  LibraryScrollArea,
  LibraryGridContent,
  useLibraryGridWidth,
  LibraryGridRows,
  LibraryJustifiedRows,
  LibraryMasonryColumns,
  LIBRARY_TILE_GAP,
  layoutLibraryMasonryColumns,
  libraryPhotoViewOptions,
  LibraryTagSearchInput,
  LibrarySelectionBar,
  LibrarySelectionButton,
  LibraryStatusBar,
  LibraryToolbar,
  LibraryViewToggle,
  LibraryZoomSlider,
  useLibraryTileDerived,
  useLibraryTileRoot,
} from "@/components/ui/library/index";

import { PAGE_SIZE } from "./constants";
import {
  filterAndSortAlbumPhotos,
  photoAspectRatio,
} from "./helpers";
import { CloudPhotoFilters } from "./CloudPhotoFilters";
import { PhotoArticlesDialog } from "./PhotoArticlesDialog";
import { PhotoGridCard } from "./PhotoGridCard";
import { CloudBatchOrganizePanel } from "./CloudBatchOrganizePanel";

/**
 * MO云 图片是否已由官网「云照片直链」直接返回（对象存储公开源地址）。
 * 此时 `photo.url` 不是本机会话隔离代理（`/__mo-cloud/…`），图片本就公开可访问，
 * 「外部访问」开关对源地址不产生任何影响——信息栏里不必再显示这个开关。
 */
function isDirectCloudSourceUrl(url: string | null | undefined): boolean {
  return typeof url === "string" && url.length > 0 && !url.includes("/__mo-cloud/");
}

interface CloudPhotosProps {
  selectionMode?: boolean;
  existingPhotoIds?: string[];
  onSelectionChange?: (photos: Photo[]) => void;
}

export function CloudPhotos(props: CloudPhotosProps = {}) {
  const service = useCloudScope();
  const { cloudScope } = useOfficialAuth();
  if (service === "mo" && !cloudScope) return <div className="p-6 text-sm text-muted-foreground">正在恢复 MO云会话…</div>;
  return <CloudPhotosContent key={service + ":" + (service === "mo" ? cloudScope : "site")} {...props} />;
}

function CloudPhotosContent({
  selectionMode = false,
  existingPhotoIds = [],
  onSelectionChange,
}: CloudPhotosProps = {}) {
  const {
    language,
    photoViewMode: viewMode,
    setPhotoViewMode: setViewMode,
    libraryCaptionPlacement,
    libraryTileCorners,
  } = usePreferences();
  // 文件名落点是整个资源库共用的偏好（设置 → 资源库 → 个性化），本地库与云端照片库同吃。
  const captionBelow = libraryCaptionPlacement === "below";
  // 右侧信息栏的显示开关与本地资源库共用同一份偏好：两端工具栏最右侧是同一个按钮。
  const detailsVisible = usePreferences((state) => state.libraryDetailsVisible);
  const setDetailsVisible = usePreferences((state) => state.setLibraryDetailsVisible);
  // 瓦片尺寸不再放在本组件的 state 里：它由底部滑杆直接写入共享的 CSS 变量与外部 store
  // （components/ui/library/zoom.ts），本组件只订阅它推导出的列数，拖动时才不会整页重渲染。
  const filters = usePhotoFilters();
  const { token, logout } = useAuth();
  const navigate = useNavigate();
  const cloudService = useCloudScope();
  const { cloudScope } = useOfficialAuth();
  // 云身份变化信号：切换云服务 / MO 会话 scope 轮换后触发列表重建。
  // 外层用 key 强制重挂载已能覆盖大部分场景，但重挂载后若 filterKey 未变，
  // 首次挂载会命中旧的页缓存；把版本号并入 filterKey，确保失效后一定走新源。
  const cloudScopeRevision = useDataRevision("cloud-scope");
  const filterKey = JSON.stringify([
    cloudScopeRevision,
    cloudService,
    cloudService === "mo" ? cloudScope : "site",
    filters.tags,
    filters.search,
    filters.photoType,
    filters.fileFormats,
    filters.channel,
    filters.albumId,
    filters.cameraId,
    filters.lensId,
    filters.featured,
    filters.colorLabels,
    filters.palette,
    filters.ratingMin,
    filters.ratingMax,
    filters.sortBy,
    filters.sortOrder,
  ]);
  const photosPageCache = getPhotosPageCache();
  const cacheGenerationRef = useRef(getPhotosPageCacheGeneration());
  const invalidateAfterLocalMutation = useCallback(
    (domains: Parameters<typeof invalidateDesktopCache>[0]) => {
      invalidateDesktopCache(domains);
      cacheGenerationRef.current = getPhotosPageCacheGeneration();
    },
    [],
  );
  const cacheHitRef = useRef(
    photosPageCache !== null &&
      photosPageCache.loaded &&
      photosPageCache.filterKey === filterKey,
  );

  const [photos, setPhotos] = useState<Photo[]>(() =>
    cacheHitRef.current ? photosPageCache!.photos : [],
  );
  const [total, setTotal] = useState(() =>
    cacheHitRef.current ? photosPageCache!.total : 0,
  );
  const [hasMore, setHasMore] = useState(() =>
    cacheHitRef.current ? photosPageCache!.hasMore : true,
  );
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const existingPhotoIdSet = useMemo(
    () => new Set(existingPhotoIds),
    [existingPhotoIds],
  );
  const [tags, setTags] = useState<string[]>([]);
  // 搜索框的标签候选：云端标签只有名字，无色卡。
  const tagSearchOptions = useMemo(() => tags.map((name) => ({ name })), [tags]);
  // 站点元数据回填：进入 MO云 资源库时分批为存量图补齐，完成后刷新一次。
  const [backfillPending, setBackfillPending] = useState(0);
  const [backfillRefreshTick, setBackfillRefreshTick] = useState(0);
  const siteApiAvailableRef = useRef(true);
  const backfillRunningRef = useRef(false);
  // 自动回填每个云服务会话只跑一次。服务端两个信号可能长期不一致（照片列表持续返回
  // backfillPending>0，backfill 接口却返回 processed:0/remaining:0），若允许反复自动触发，
  // 每次刷新都会把 pending 重新拉回来，形成「刷新按钮一直转圈」的死循环。
  const backfillAttemptedRef = useRef(false);
  const [deletingIds, setDeletingIds] = useState<Set<string>>(new Set());
  const [deleteTarget, setDeleteTarget] = useState<Photo | null>(null);
  const [batchDeleting, setBatchDeleting] = useState(false);
  const [batchDeleteDialogOpen, setBatchDeleteDialogOpen] = useState(false);
  const [batchUpdating, setBatchUpdating] = useState(false);
  // 「设为展示 / 设为隐藏」是批量写操作：先确认再提交，不随点击即刻改库。
  const [showFlagConfirm, setShowFlagConfirm] = useState<boolean | null>(null);
  // 批量整理浮动面板（多选工具栏的「批量整理」按钮开关）
  const [batchOrganizeOpen, setBatchOrganizeOpen] = useState(false);
  const [detailPhoto, setDetailPhoto] = useState<Photo | null>(null);
  // 右键菜单「信息」：列出用到这张照片的文章（本机文章 / 站点叙事）
  const [infoPhoto, setInfoPhoto] = useState<Photo | null>(null);
  // R2 存储源（桌面插件）照片的「移动到」功能
  const [storageSources, setStorageSources] = useState<storage_plugins.SourceDTO[]>([]);
  const [moveOpen, setMoveOpen] = useState(false);
  // 大图预览（双击卡片/点击侧栏缩略图打开）
  const [previewPhoto, setPreviewPhoto] = useState<Photo | null>(null);
  /** AI 改图的源照片；非 null 时面板叠在预览之上（预览暂停消费 Esc / 方向键）。 */
  const [repaintPhoto, setRepaintPhoto] = useState<Photo | null>(null);
  // 搜索输入本地回显，300ms 防抖后才写入筛选（避免每键一次全量请求）
  const [searchInput, setSearchInput] = useState(filters.search);
  const { gridRef, gridWidth: photoGridWidth } = useLibraryGridWidth();
  // 滚动视口的可见高度：瀑布流的窗口计算要用。
  const [photoGridHeight, setPhotoGridHeight] = useState(600);
  // 下载至本地资源库：选择目标库后打开保存位置对话框，选择后关闭弹窗并在下载队列中显示进度
  const [downloadTargetPhoto, setDownloadTargetPhoto] = useState<Photo | null>(null);
  const [batchDownloadPhotos, setBatchDownloadPhotos] = useState<Photo[] | null>(null);
  const [downloadLibrary, setDownloadLibrary] = useState<RecentLibrary | null>(null);
  const [batchDownloadConflict, setBatchDownloadConflict] = useState<{
    photos: Photo[];
    conflictingNames: string[];
    library: RecentLibrary;
    destination: string;
  } | null>(null);
  const [downloadConflict, setDownloadConflict] = useState<{
    photo: Photo;
    library: RecentLibrary;
    destination: string;
    fileName: string;
  } | null>(null);
  const [conflictBusy, setConflictBusy] = useState(false);
  const { startDownload, startFolderDownload } = useDownloadQueue();

  const pageRef = useRef(cacheHitRef.current ? photosPageCache!.page : 1);
  const scrollRef = useRef<HTMLDivElement>(null);
  // 缩放变量只写这个滚动容器子树（只含照片卡片），避免拖动时整份文档重算。
  useLibraryTileRoot(scrollRef);
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null);
  const autoFillAttemptPageRef = useRef<number | null>(null);
  const fetchingRef = useRef(false);
  const fetchRequestIdRef = useRef(0);
  const hasLoadedInitialPageRef = useRef(cacheHitRef.current);
  const appliedFilterKeyRef = useRef(cacheHitRef.current ? filterKey : null);
  const lastScrollTopRef = useRef(0);
  const scrollRafPendingRef = useRef(false);
  // Shift 范围选择的锚点（最近一次勾选的照片）
  const anchorIdRef = useRef<string | null>(null);

  // 渲染期同步最新状态，供卸载写缓存和稳定回调（滚动/键盘）读取
  const latestRef = useRef({ photos, total, hasMore, filterKey });
  latestRef.current = { photos, total, hasMore, filterKey };

  // 加载存储源，识别 R2 源（桌面插件照片的「移动到」仅对 R2 可用）
  useEffect(() => {
    let active = true;
    void GetDesktopStorageSources()
      .then((result) => {
        if (active) setStorageSources(result || []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const r2SourceIds = useMemo(
    () =>
      new Set(
        storageSources
          .filter((source) => {
            const endpoint = (source.config?.endpoint || "").toLowerCase();
            return (
              endpoint.includes("r2.cloudflarestorage.com") ||
              endpoint.includes(".r2.cloudflare")
            );
          })
          .map((source) => source.id),
      ),
    [storageSources],
  );

  const moveablePhotos = useMemo(
    () =>
      photos.filter(
        (p) =>
          selected.has(p.id) &&
          p.storageRuntime === "desktop-plugin" &&
          Boolean(p.storageSourceId) &&
          r2SourceIds.has(p.storageSourceId as string),
      ),
    [photos, selected, r2SourceIds],
  );

  // 与本地资源库（features/library/local/workbench/LocalAssetGrid.tsx）同一套列几何：
  // 列数由共享的瓦片尺寸派生，列宽 = (内容宽 − 列间距) / 列数，行高 = 列宽取整 + 行距。
  // 裁切填充分行与瀑布流分列共用这一组列数 / 列宽，两者随缩放同步换列。
  const columns = useLibraryTileDerived(
    useCallback(
      (tile: number) => Math.max(1, Math.floor(photoGridWidth / tile)),
      [photoGridWidth],
    ),
  );
  const columnWidth = Math.max(
    1,
    (photoGridWidth - Math.max(0, columns - 1) * LIBRARY_TILE_GAP) / columns,
  );
  // 行高含行距（= 列宽取整 + 间距），交给按行虚拟化去估计行尺寸。
  const rowHeight = Math.round(columnWidth) + LIBRARY_TILE_GAP;
  // 两个按窗口渲染的视图都需要「与卡片同源」的比例序列（见 helpers.photoAspectRatio）；
  // 只在确实要用的视图里才算，其余视图这次 O(N) 的 map 是白花的。
  const photoRatios = useMemo(
    () =>
      viewMode === "fit" || viewMode === "masonry"
        ? photos.map(photoAspectRatio)
        : [],
    [photos, viewMode],
  );
  // 只有瀑布流视图才需要分列；其余视图这份按最短列贪心的开销是白花的。
  // 分列结果里带每张照片的列内偏移，按列虚拟化用它当占位高度（见 masonry-layout.ts）。
  const masonryColumns = useMemo(
    () =>
      viewMode === "masonry"
        ? layoutLibraryMasonryColumns(photoRatios, {
            columnCount: columns,
            columnWidth,
          })
        : [],
    [columnWidth, columns, photoRatios, viewMode],
  );
  // 两个虚拟化视图共用的「上方内容高度」重量键（云端的滚动容器里只有一条计数栏）。
  const gridLayoutKey = `${viewMode}:${photoGridWidth}:${photos.length}`;

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;

    const updateGridHeight = () => {
      const height = element.clientHeight;
      if (!(height >= 1)) return;
      setPhotoGridHeight((current) =>
        Math.abs(current - height) < 0.5 ? current : height,
      );
    };

    updateGridHeight();
    return observeLayoutSize(element, updateGridHeight);
  }, []);

  useLayoutEffect(() => {
    if (cacheHitRef.current && photosPageCache && scrollRef.current) {
      scrollRef.current.scrollTop = photosPageCache.scrollTop;
      lastScrollTopRef.current = photosPageCache.scrollTop;
    }
  }, []);

  useEffect(
    () => () => {
      // Activity 隐藏页面时也会执行 cleanup，不能在这里作废在途请求；否则切回时
      // cached effect 不会重跑，而首屏请求也永远无法完成。只缓存已经完成的结果。
      if (!hasLoadedInitialPageRef.current) return;
      setPhotosPageCache(
        {
          filterKey: latestRef.current.filterKey,
          photos: latestRef.current.photos,
          total: latestRef.current.total,
          hasMore: latestRef.current.hasMore,
          page: pageRef.current,
          scrollTop: lastScrollTopRef.current,
          loaded: true,
        },
        cacheGenerationRef.current,
      );
    },
    [],
  );

  // 全部照片使用分页接口；选中相册后直接读取相册管理详情接口中的 photos。
  const fetchPhotos = useCallback(
    async (pageNum: number, append: boolean) => {
      if (append && (fetchingRef.current || filters.albumId)) return;

      const requestId = ++fetchRequestIdRef.current;
      fetchingRef.current = true;
      if (!append) hasLoadedInitialPageRef.current = false;

      if (append) setLoadingMore(true);
      else setLoading(true);

      try {
        if (cloudService === "mo") {
          // 站点 API 与自部署 GetPhotos 同一筛选语义（服务端过滤，分页计数一致）；
          // 官网版本较旧时回退旧列表接口（仅客户端搜索过滤）。
          let items: CloudImageItem[] = [];
          let total = 0;
          if (siteApiAvailableRef.current) {
            try {
              const result = await listCloudSitePhotos({
                page: pageNum,
                pageSize: PAGE_SIZE,
                tags: filters.tags.length ? filters.tags : undefined,
                featured: filters.featured === true ? true : undefined,
                search: filters.search || undefined,
                colorLabels: filters.colorLabels.length ? filters.colorLabels : undefined,
                palette: filters.palette,
                ratingMin: filters.ratingMin ?? undefined,
                ratingMax: filters.ratingMax ?? undefined,
              });
              if (requestId !== fetchRequestIdRef.current) return;
              items = result.items || [];
              total = result.total;
              if (!append) setBackfillPending(result.backfillPending);
            } catch (error) {
              if (error instanceof OfficialCloudError && error.status === 404) {
                siteApiAvailableRef.current = false;
              } else {
                throw error;
              }
            }
          }
          if (!siteApiAvailableRef.current) {
            if (filters.palette) throw new Error("云端暂不支持画面颜色筛选，请更新服务端");
            const result = await listCloudImages({
              page: pageNum,
              pageSize: PAGE_SIZE,
            });
            if (requestId !== fetchRequestIdRef.current) return;
            items = result.items || [];
            total = result.total;
          }

          let rawItems = items;
          if (!siteApiAvailableRef.current && filters.search) {
            const q = filters.search.trim().toLowerCase();
            rawItems = rawItems.filter((it) =>
              it.fileName.toLowerCase().includes(q),
            );
          }

          const newData = rawItems.map(mapCloudImageToPhoto);
          // 官网接口把 pageSize 夹到最大 50（见 lib/official/cloud.ts 的 Math.min(50, ...)），
          // 而本页 PAGE_SIZE=100 —— 因此服务端「满页」其实只回 50 条。若仍按「满页才算
          // 还有下一页」判断，首屏 50 条就会被误判成最后一页，剩余的照片（如 67 张里的
          // 17 张）永远不加载，底部计数停在「50 / 67」。这里改为按累计条数与服务端 total
          // 比较：已有条数用 latestRef（append 时是追加前的已加载数）。
          const alreadyLoaded = append ? latestRef.current.photos.length : 0;
          const loadedCount = alreadyLoaded + newData.length;
          setPhotos((prev) => (append ? [...prev, ...newData] : newData));
          setTotal(total);
          setHasMore(
            total > 0 ? loadedCount < total : newData.length >= 50,
          );
          pageRef.current = pageNum;
          if (!append) hasLoadedInitialPageRef.current = true;
          setLoadError(null);
          return;
        }
        if (filters.albumId) {
          const album = (await GetAlbum(filters.albumId, cloudService)) as unknown as Album;
          if (requestId !== fetchRequestIdRef.current) return;

          const albumPhotos = filterAndSortAlbumPhotos(
            album?.photos || [],
            filters,
          );
          setPhotos(albumPhotos);
          setTotal(albumPhotos.length);
          setHasMore(false);
          pageRef.current = 1;
          hasLoadedInitialPageRef.current = true;
          setLoadError(null);
          return;
        }

        const result = (await GetPhotos({
          // 多枚标签在服务端取交集；空数组即「不限」。
          tags: filters.tags,
          search: filters.search,
          photoType: filters.photoType ?? undefined,
          formats: filters.fileFormats,
          channel: filters.channel ?? undefined,
          albumId: "",
          cameraId: filters.cameraId ?? "",
          lensId: filters.lensId ?? "",
          featured: filters.featured ?? undefined,
          colorLabels: filters.colorLabels,
          paletteColor: filters.palette?.color,
          paletteTolerance: filters.palette?.tolerance.toString(),
          ratingMin: filters.ratingMin ?? undefined,
          ratingMax: filters.ratingMax ?? undefined,
          showFlag: undefined,
          sortBy: filters.sortBy,
          sortOrder: filters.sortOrder,
          page: pageNum,
          pageSize: PAGE_SIZE,
          all: false,
        } as unknown as services.ListPhotosParams)) as unknown as PaginatedResponse<Photo>;
        if (requestId !== fetchRequestIdRef.current) return;

        const newData = result.data || [];
        setPhotos((prev) => (append ? [...prev, ...newData] : newData));
        if (result.meta?.total === undefined) {
          setTotal((prev) => (append ? prev + newData.length : newData.length));
        } else {
          setTotal(result.meta.total);
        }
        // 某些旧服务响应可能不含 meta；满页时继续尝试下一页，空页后自然停止。
        setHasMore(result.meta?.hasMore ?? newData.length >= PAGE_SIZE);
        pageRef.current = pageNum;
        if (!append) hasLoadedInitialPageRef.current = true;
        setLoadError(null);
      } catch (err: unknown) {
        if (requestId !== fetchRequestIdRef.current) return;
        console.error("获取照片失败:", err);
        setLoadError(getErrorMessage(err) || "加载照片失败，请检查网络连接");
        if (append) {
          if (autoFillAttemptPageRef.current === pageNum)
            autoFillAttemptPageRef.current = null;
          toast.error(getErrorMessage(err) || "加载更多失败");
        }
      } finally {
        if (requestId === fetchRequestIdRef.current) {
          setLoading(false);
          setLoadingMore(false);
          fetchingRef.current = false;
        }
      }
    },
    // cloudService 必须进依赖：它决定这次请求打到哪一个后端（MO云 直连官网 / 自部署走 Go 代理）。
    // 只把它放进 filterKey 是不够的 —— filterKey 只负责触发下面的 effect 重跑，
    // 而这个 useCallback 会把旧闭包原样交回去，于是界面已经换源、图片仍来自旧源。
    [filters, cloudService],
  );

  // 滚动/键盘等稳定回调通过 ref 调用最新的 fetchPhotos
  const fetchPhotosRef = useRef(fetchPhotos);
  fetchPhotosRef.current = fetchPhotos;

  // 搜索防抖：停止输入 300ms 后才更新筛选条件
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (searchInput !== filters.search) filters.setSearch(searchInput);
    }, 300);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput]);

  // 筛选变化时重置列表；命中模块缓存的首次挂载跳过（沿用缓存数据）
  useEffect(() => {
    if (appliedFilterKeyRef.current === filterKey) {
      cacheHitRef.current = false;
      return;
    }
    appliedFilterKeyRef.current = filterKey;
    pageRef.current = 1;
    autoFillAttemptPageRef.current = null;
    setHasMore(true);
    setPhotos([]);
    setDetailPhoto(null);
    setSelected(new Set());
    anchorIdRef.current = null;
    scrollRef.current?.scrollTo({ top: 0 });
    fetchPhotos(1, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey]);

  // 加载标签。标签是自部署站点的概念（MO云 只有扁平图片），MO云 模式下既没有标签可展示，
  // 也不该带着站点会话去打站点接口；把 cloudService 放进依赖，切回自部署时再取一次。
  useCachedPageEffect(() => {
    if (cloudService === "mo") {
      // MO云 标签来自站点元数据聚合（/api/site/photos/tags）；旧版官网回退空列表。
      listCloudSiteTags()
        .then((rows) => setTags(rows.map((row) => row.tag)))
        .catch((error) => {
          if (error instanceof OfficialCloudError && error.status === 404) {
            setTags([]);
            return;
          }
          console.warn("加载 MO云 标签失败:", error);
          setTags([]);
        });
      return;
    }
    (async () => {
      try {
        const result = await loadPersistentResource("tags", async () =>
          normalizePhotoTags(await GetTags(cloudService)),
        );
        setTags(result);
      } catch (error) {
        console.warn("加载照片标签失败:", error);
      }
    })();
  }, [cloudService]);

  // 切换云服务时允许对新服务重新跑一次自动回填。
  useEffect(() => {
    backfillAttemptedRef.current = false;
  }, [cloudService]);

  // 存量回填：为未提取站点元数据的云图片分批跑共享管线，完成后刷新当前筛选。
  //
  // 只在一个云服务会话里自动跑一次（backfillAttemptedRef）。真实反馈「底部刷新按钮一直
  // 转圈」的根因就在这里：服务端两个信号可能长期不一致——照片列表持续返回
  // backfillPending>0（实测 53），而 backfill 接口却返回 { processed: 0, remaining: 0 }。
  // 旧逻辑把 remaining===0 当作「回填完成、重拉展示」，刷新又会拿到新的 backfillPending>0，
  // 于是 刷新 → 回填 → 刷新 每约 2 秒无限循环，状态栏的 RefreshCw 随之一直转。下面的
  // 一次性标记 + 进度判断保证这个循环必然终止。
  useEffect(() => {
    if (cloudService !== "mo" || backfillPending <= 0 || backfillRunningRef.current) return;
    if (backfillAttemptedRef.current) return;
    backfillAttemptedRef.current = true;
    backfillRunningRef.current = true;
    let cancelled = false;
    (async () => {
      try {
        let remaining = backfillPending;
        let processedTotal = 0;
        let rounds = 0;
        while (remaining > 0 && !cancelled) {
          const result = await backfillCloudPhotoSites(20);
          processedTotal += result.processed;
          // 处理不动、或剩余数没有下降（服务端无法继续收敛）时退出，避免内部空转。
          if (result.processed === 0 || result.remaining >= remaining) {
            remaining = result.remaining;
            break;
          }
          remaining = result.remaining;
          if (++rounds >= 100) break;
        }
        if (!cancelled) {
          setBackfillPending(remaining);
          // 只有本轮确实回填了内容才刷新一次；什么都没处理时刷新只会把服务端仍报的
          // pending 再次拉回来、重新触发回填——正是死循环的来源。
          if (processedTotal > 0 && remaining === 0)
            setBackfillRefreshTick((tick) => tick + 1);
        }
      } catch (error) {
        console.warn("MO云 站点元数据回填失败:", error);
      } finally {
        backfillRunningRef.current = false;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [cloudService, backfillPending]);

  // 回填刚完成：重拉首页让元数据（宽高/标签/精选）立即生效
  useEffect(() => {
    if (backfillRefreshTick > 0) fetchPhotos(1, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backfillRefreshTick]);

  // 滚动到底部附近时加载更多；rAF 节流，滚动事件本身只记录位置
  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    lastScrollTopRef.current = el.scrollTop;

    if (scrollRafPendingRef.current) return;
    scrollRafPendingRef.current = true;
    requestAnimationFrame(() => {
      scrollRafPendingRef.current = false;
      const node = scrollRef.current;
      if (!node || fetchingRef.current || !latestRef.current.hasMore) return;
      // 距离底部 300px 时触发（IntersectionObserver 的备用机制）
      if (node.scrollTop + node.clientHeight >= node.scrollHeight - 300) {
        fetchPhotosRef.current(pageRef.current + 1, true);
      }
    });
  }, []);

  // 嵌套到资源库三栏布局后，滚动事件在部分 WebView 中不会稳定抵达底部。
  // 使用滚动容器内的底部哨兵作为主分页触发；每次追加后重新观察，
  // 即使首屏高度不足以产生滚动条，也会继续加载直到填满视口。
  useEffect(() => {
    const root = scrollRef.current;
    const sentinel = loadMoreSentinelRef.current;
    if (!root || !sentinel || loading || photos.length === 0 || !hasMore)
      return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (
          !entries[0]?.isIntersecting ||
          fetchingRef.current ||
          !latestRef.current.hasMore
        )
          return;
        fetchPhotosRef.current(pageRef.current + 1, true);
      },
      {
        root,
        rootMargin: "360px 0px",
        threshold: 0,
      },
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, loading, photos.length, viewMode]);

  // 页面没有产生滚动条时，单靠 onScroll 永远无法触发下一页。
  // 渲染完成后直接比较 scrollHeight/clientHeight，未填满视口则自动请求下一页。
  useEffect(() => {
    const node = scrollRef.current;
    if (!node || loading || loadingMore || photos.length === 0 || !hasMore)
      return;

    let frame = 0;
    const checkViewportFill = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        if (fetchingRef.current || !latestRef.current.hasMore) return;
        if (node.scrollHeight > node.clientHeight + 8) return;

        const nextPage = pageRef.current + 1;
        if (autoFillAttemptPageRef.current === nextPage) return;
        autoFillAttemptPageRef.current = nextPage;
        fetchPhotosRef.current(nextPage, true);
      });
    };

    checkViewportFill();
    const resizeObserver = new ResizeObserver(checkViewportFill);
    resizeObserver.observe(node);

    return () => {
      window.cancelAnimationFrame(frame);
      resizeObserver.disconnect();
    };
    // 不依赖瓦片尺寸：尺寸变化不影响「内容是否填满视口」这一判定的正确性，
    // 而把它列入依赖会在拖动滑杆时每帧重建观察器与哨兵（正是卡顿的来源之一）。
  }, [hasMore, loading, loadingMore, photos.length, viewMode]);

  const selectablePhotoIds = useMemo(() => photos
    .filter((photo) => !existingPhotoIdSet.has(photo.id) && !deletingIds.has(photo.id))
    .map((photo) => photo.id), [photos, existingPhotoIdSet, deletingIds]);

  const selectPhoto = useCallback((photo: Photo, intent?: LibrarySelectionIntent) => {
    if (loading || !selectablePhotoIds.includes(photo.id)) return;
    const next = selectLibraryItem(selectablePhotoIds, [...selected], anchorIdRef.current, photo.id, intent);
    setSelected(new Set(next.selectedIds));
    anchorIdRef.current = next.anchorId;
    setDetailPhoto(next.selectedIds.includes(photo.id) ? photo : photos.find((item) => item.id === next.selectedIds.at(-1)) ?? null);
  }, [loading, photos, selectablePhotoIds, selected]);

  const toggleSelect = useCallback((id: string) => {
    const photo = photos.find((item) => item.id === id);
    if (photo) selectPhoto(photo, { toggle: true });
  }, [photos, selectPhoto]);

  useEffect(() => {
    if (selectionMode && onSelectionChange)
      onSelectionChange(photos.filter((photo) => selected.has(photo.id)));
  }, [onSelectionChange, photos, selected, selectionMode]);

  const handlePhotoClick = useCallback((event: React.MouseEvent | React.KeyboardEvent, photo: Photo) => {
    selectPhoto(photo, { toggle: event.ctrlKey || event.metaKey, range: event.shiftKey });
  }, [selectPhoto]);

  const handlePhotoContextOpen = useCallback((photo: Photo) => {
    if (!selected.has(photo.id)) selectPhoto(photo);
    else setDetailPhoto(photo);
  }, [selected, selectPhoto]);

  const clearPhotoSelection = useCallback(() => {
    setSelected(new Set());
    setDetailPhoto(null);
    setBatchOrganizeOpen(false);
    anchorIdRef.current = null;
  }, []);

  const selectAllLoaded = useCallback(() => {
    if (loading) return;
    setSelected(new Set(selectablePhotoIds));
    anchorIdRef.current = selectablePhotoIds[0] ?? null;
    setDetailPhoto(photos.find((photo) => photo.id === selectablePhotoIds.at(-1)) ?? null);
  }, [loading, photos, selectablePhotoIds]);

  // 双击卡片：打开全屏大图预览
  const handlePhotoDoubleClick = useCallback((photo: Photo) => {
    setPreviewPhoto(photo);
    setDetailPhoto(photo);
  }, []);

  // 详情面板保存后把更新合并回列表（接口 JSON 不含 undefined 键，直接展开安全）
  const handleDetailSave = useCallback(
    (updated: PhotoDto) => {
      setPhotos((prev) =>
        prev.map((p) =>
          p.id === updated.id ? ({ ...p, ...updated } as Photo) : p,
        ),
      );
      setDetailPhoto((prev) =>
        prev && prev.id === updated.id
          ? ({ ...prev, ...updated } as Photo)
          : prev,
      );
      // 详情栏新输入的标签并入本页筛选下拉
      if (updated.tags) {
        setTags((prev) =>
          normalizePhotoTags([
            ...prev,
            ...updated.tags
              .split(",")
              .map((name) => name.trim())
              .filter(Boolean),
          ]),
        );
      }
      invalidateAfterLocalMutation([
        "overview",
        "equipment",
        "photos",
        "albums",
        "film-rolls",
      ]);
    },
    [invalidateAfterLocalMutation],
  );

  // 右侧信息栏始终以列表数据为准（乐观更新/删除后自动同步）
  const sidebarPhoto = useMemo(() => {
    if (!detailPhoto) return null;
    return photos.find((p) => p.id === detailPhoto.id) ?? detailPhoto;
  }, [detailPhoto, photos]);

  // 筛选变化/批量删除后若选中照片已不在列表，清空选中
  useEffect(() => {
    if (detailPhoto && !photos.some((p) => p.id === detailPhoto.id))
      setDetailPhoto(null);
  }, [photos, detailPhoto]);

  // 大图预览：←/→ 切换当前已加载照片，接近末尾预取下一页
  const previewIndex = previewPhoto
    ? photos.findIndex((p) => p.id === previewPhoto.id)
    : -1;
  const goPreview = useCallback(
    (direction: 1 | -1) => {
      if (previewIndex === -1) return;
      const nextIndex = previewIndex + direction;
      if (nextIndex < 0 || nextIndex >= photos.length) return;
      setPreviewPhoto(photos[nextIndex]);
      setDetailPhoto(photos[nextIndex]);
      if (
        direction === 1 &&
        nextIndex >= photos.length - 5 &&
        latestRef.current.hasMore &&
        !fetchingRef.current
      ) {
        fetchPhotosRef.current(pageRef.current + 1, true);
      }
    },
    [photos, previewIndex],
  );

  const tForPanel = useCallback(
    (key: string, params?: Record<string, string | number>) =>
      t(key, language, params),
    [language],
  );

  const notifyForPanel = useCallback(
    (message: string, type?: "success" | "error" | "info") => {
      if (type === "error") toast.error(message);
      else if (type === "info") toast.info(message);
      else toast.success(message);
    },
    [],
  );

  // 乐观更新：先切换本地状态给即时反馈，失败再回滚
  const toggleFeatured = useCallback(
    async (id: string) => {
      setPhotos((prev) =>
        prev.map((p) =>
          p.id === id ? { ...p, isFeatured: !p.isFeatured } : p,
        ),
      );
      try {
        await ToggleFeatured(id);
        invalidateAfterLocalMutation(["overview", "photos"]);
      } catch (err: unknown) {
        setPhotos((prev) =>
          prev.map((p) =>
            p.id === id ? { ...p, isFeatured: !p.isFeatured } : p,
          ),
        );
        toast.error(getErrorMessage(err) || "更新精选状态失败");
      }
    },
    [invalidateAfterLocalMutation],
  );

  const toggleShowFlag = useCallback(
    async (id: string) => {
      setPhotos((prev) =>
        prev.map((p) => (p.id === id ? { ...p, showFlag: !p.showFlag } : p)),
      );
      try {
        await ToggleShowFlag(id);
        invalidateAfterLocalMutation(["overview", "photos"]);
      } catch (err: unknown) {
        setPhotos((prev) =>
          prev.map((p) => (p.id === id ? { ...p, showFlag: !p.showFlag } : p)),
        );
        toast.error(getErrorMessage(err) || "更新展示状态失败");
      }
    },
    [invalidateAfterLocalMutation],
  );

  // MO云 版切换：精选/展示（published）写站点元数据（/api/site/photos），
  // 与自部署的 ToggleFeatured / ToggleShowFlag 绑定互不越界。
  const moToggleFeatured = useCallback(
    async (id: string) => {
      const current = photos.find((p) => p.id === id);
      const next = !(current?.isFeatured ?? false);
      setPhotos((prev) =>
        prev.map((p) => (p.id === id ? { ...p, isFeatured: next } : p)),
      );
      try {
        await updateCloudSitePhoto(id, { featured: next });
        invalidateAfterLocalMutation(["photos"]);
      } catch (err: unknown) {
        setPhotos((prev) =>
          prev.map((p) => (p.id === id ? { ...p, isFeatured: !next } : p)),
        );
        toast.error(getErrorMessage(err) || "更新精选状态失败");
      }
    },
    [photos, invalidateAfterLocalMutation],
  );

  const moTogglePublished = useCallback(
    async (id: string) => {
      const current = photos.find((p) => p.id === id);
      const next = !(current?.showFlag ?? true);
      setPhotos((prev) =>
        prev.map((p) => (p.id === id ? { ...p, showFlag: next } : p)),
      );
      try {
        await updateCloudSitePhoto(id, { published: next });
        invalidateAfterLocalMutation(["photos"]);
      } catch (err: unknown) {
        setPhotos((prev) =>
          prev.map((p) => (p.id === id ? { ...p, showFlag: !next } : p)),
        );
        toast.error(getErrorMessage(err) || "更新展示状态失败");
      }
    },
    [photos, invalidateAfterLocalMutation],
  );

  const moSaveTags = useCallback(
    async (photo: Photo, next: string[]) => {
      await updateCloudSitePhoto(photo.id, { tags: next });
      setPhotos((prev) =>
        prev.map((p) => (p.id === photo.id ? { ...p, tags: next.join(",") } : p)),
      );
      invalidateAfterLocalMutation(["photos"]);
    },
    [invalidateAfterLocalMutation],
  );

  const moSaveMeta = useCallback(
    async (photo: Photo, patch: { rating?: number; colorLabel?: string }) => {
      await updateCloudSitePhoto(photo.id, patch);
      const merge = (p: Photo): Photo => ({
        ...p,
        ...(patch.rating !== undefined ? { rating: patch.rating } : {}),
        ...(patch.colorLabel !== undefined ? { colorLabel: patch.colorLabel } : {}),
      });
      setPhotos((prev) => prev.map((p) => (p.id === photo.id ? merge(p) : p)));
      setDetailPhoto((prev) => (prev?.id === photo.id ? merge(prev) : prev));
      invalidateAfterLocalMutation(["photos"]);
    },
    [invalidateAfterLocalMutation],
  );

  const moHandleImageChange = useCallback(
    (image: CloudImageItem) => {
      const updated = mapCloudImageToPhoto(image);
      setPhotos((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      setDetailPhoto((prev) => (prev?.id === updated.id ? updated : prev));
      setPreviewPhoto((prev) => (prev?.id === updated.id ? updated : prev));
      invalidateAfterLocalMutation(["photos"]);
    },
    [invalidateAfterLocalMutation],
  );

  // 单张删除：用非阻塞对话框代替原生 confirm（不再冻结整个窗口）
  const requestDeletePhoto = useCallback((photo: Photo) => {
    setDeleteTarget(photo);
  }, []);

  const handleDeleteConfirm = async () => {
    const target = deleteTarget;
    if (!target) return;
    setDeleteTarget(null);
    const id = target.id;
    const toastId = toast.loading("正在删除照片...");
    setDeletingIds((prev) => new Set(prev).add(id));
    try {
      if (cloudService === "mo") {
        await deleteCloudImage(id, target.cloudScope);
      } else {
        await DeletePhoto(id, {
          deleteOriginal: false,
          deleteThumbnail: true,
          force: false,
        });
      }
      setPhotos((prev) => prev.filter((p) => p.id !== id));
      setSelected((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      setDetailPhoto((prev) => (prev && prev.id === id ? null : prev));
      setPreviewPhoto((prev) => (prev && prev.id === id ? null : prev));
      setTotal((prev) => prev - 1);
      invalidateAfterLocalMutation([
        "overview",
        "equipment",
        "photos",
        "albums",
        "film-rolls",
        "stories",
      ]);
      toast.success("照片已删除", { id: toastId });
    } catch (err: unknown) {
      toast.error(getErrorMessage(err) || "删除失败", { id: toastId });
    } finally {
      setDeletingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  // ── 批量操作（底部选中操作条） ─────────────────────

  const handleBatchDelete = async () => {
    if (selected.size === 0 || batchDeleting) return;
    const ids = Array.from(selected);
    setBatchDeleteDialogOpen(false);
    const toastId = toast.loading(`正在删除 ${ids.length} 张照片...`);
    setBatchDeleting(true);
    setDeletingIds((prev) => new Set([...prev, ...ids]));
    try {
      if (cloudService === "mo") {
        await Promise.all(ids.map((item) => deleteCloudImage(item, cloudScope)));
      } else {
        await BatchDeletePhotos({
          photoIds: ids,
          deleteOriginal: false,
          deleteThumbnail: true,
          force: false,
        });
      }
      setSelected(new Set());
      pageRef.current = 1;
      await fetchPhotos(1, false);
      invalidateAfterLocalMutation([
        "overview",
        "equipment",
        "photos",
        "albums",
        "film-rolls",
        "stories",
      ]);
      toast.success("照片已删除", { id: toastId });
    } catch (err: unknown) {
      toast.error(getErrorMessage(err) || "批量删除失败", { id: toastId });
    } finally {
      setBatchDeleting(false);
      setDeletingIds((prev) => {
        const next = new Set(prev);
        ids.forEach((id) => next.delete(id));
        return next;
      });
    }
  };

  const handleBatchShowFlag = async (show: boolean) => {
    if (selected.size === 0 || batchUpdating) return;
    const ids = Array.from(selected);
    setBatchUpdating(true);
    try {
      if (cloudService === "mo") {
        // MO云：展示开关对应站点元数据 published，逐张写入
        const results = await Promise.allSettled(
          ids.map((id) => updateCloudSitePhoto(id, { published: show })),
        );
        const failed = results.filter((r) => r.status === "rejected").length;
        if (failed > 0) throw new Error(`部分照片更新失败（${failed}）`);
      } else {
        await BatchUpdateShowFlag(ids, show);
      }
      setPhotos((prev) =>
        prev.map((p) => (selected.has(p.id) ? { ...p, showFlag: show } : p)),
      );
      invalidateAfterLocalMutation(["overview", "photos"]);
      toast.success(
        show
          ? `已将 ${ids.length} 张照片设为展示`
          : `已将 ${ids.length} 张照片设为隐藏`,
      );
    } catch (err: unknown) {
      toast.error(getErrorMessage(err) || "批量更新失败");
    } finally {
      setBatchUpdating(false);
    }
  };

  // 批量整理面板：设置标签 / 加入精选。服务端暂无对应批量端点，
  // 按小块并发调用单张更新接口（PATCH /admin/photos/:id），统计失败数。
  const handleBatchUpdatePhotoFields = async (
    params: { tags?: string; isFeatured?: boolean },
    patch: Partial<Photo>,
    successLabel: string,
    options?: { mergeTags?: string[]; refresh?: boolean },
  ) => {
    if (selected.size === 0 || batchUpdating) return;
    const ids = Array.from(selected);
    const toastId = toast.loading(
      language === "zh"
        ? `正在更新 ${ids.length} 张照片...`
        : `Updating ${ids.length} photos...`,
    );
    setBatchUpdating(true);
    let failed = 0;
    const CHUNK_SIZE = 5;
    for (let start = 0; start < ids.length; start += CHUNK_SIZE) {
      const results = await Promise.allSettled(
        ids.slice(start, start + CHUNK_SIZE).map((id) =>
          cloudService === "mo"
            ? // MO云：写站点元数据（标签为整组替换语义，与自部署一致）
              updateCloudSitePhoto(id, {
                ...(params.tags !== undefined
                  ? { tags: params.tags ? params.tags.split(",").map((name) => name.trim()).filter(Boolean) : [] }
                  : {}),
                ...(params.isFeatured !== undefined ? { featured: params.isFeatured } : {}),
              })
            : UpdatePhoto(id, services.UpdatePhotoParams.createFrom(params)),
        ),
      );
      failed += results.filter((result) => result.status === "rejected").length;
    }
    if (failed === 0) {
      const domains: DesktopCacheDomain[] = ["overview", "photos"];
      if (options?.mergeTags?.length) domains.push("tags");
      if (options?.refresh) {
        // 筛选视图（精选/标签）下照片可能不再匹配当前筛选，以服务端为准重新拉取
        invalidateAfterLocalMutation(domains);
        pageRef.current = 1;
        await fetchPhotos(1, false);
      } else {
        setPhotos((prev) =>
          prev.map((p) => (selected.has(p.id) ? ({ ...p, ...patch } as Photo) : p)),
        );
        invalidateAfterLocalMutation(domains);
      }
      if (options?.mergeTags?.length) {
        // 新标签并入本页筛选下拉（tags 持久缓存已在上面失效）
        setTags((prev) =>
          normalizePhotoTags([...prev, ...options.mergeTags!]),
        );
      }
      toast.success(
        language === "zh"
          ? `${successLabel}${ids.length} 张照片`
          : `${successLabel} ${ids.length} photos`,
        { id: toastId },
      );
    } else {
      // 部分失败：以服务端数据为准，重新拉取当前列表
      invalidateAfterLocalMutation(["overview", "photos"]);
      pageRef.current = 1;
      await fetchPhotos(1, false);
      toast.error(
        language === "zh"
          ? `有 ${failed} 张照片更新失败`
          : `${failed} photos failed to update`,
        { id: toastId },
      );
    }
    setBatchUpdating(false);
  };

  const handleBatchSetTags = (tag: string) =>
    handleBatchUpdatePhotoFields(
      { tags: tag },
      { tags: tag },
      language === "zh" ? "已设置标签：" : "Tags set for",
      {
        // 新标签需并入筛选下拉；标签筛选激活时照片可能不再匹配，需刷新列表
        mergeTags: tag
          ? tag
              .split(",")
              .map((name) => name.trim())
              .filter(Boolean)
          : [],
        refresh: filters.tags.length > 0,
      },
    );

  const handleBatchSetFeatured = (featured: boolean) =>
    handleBatchUpdatePhotoFields(
      { isFeatured: featured },
      { isFeatured: featured },
      featured
        ? language === "zh"
          ? "已添加到精选："
          : "Featured"
        : language === "zh"
          ? "已取消精选："
          : "Unfeatured",
      // 精选筛选激活时照片可能不再匹配，需刷新列表
      { refresh: filters.featured === true },
    );

  const allLoadedSelected = selectablePhotoIds.length > 0 && selectablePhotoIds.every((id) => selected.has(id));
  const toggleSelectAllLoaded = () => {
    if (allLoadedSelected) clearPhotoSelection();
    else selectAllLoaded();
  };

  // 数字快捷键：6 切换精选（云照片模型没有星级字段，1-5 不适用）。
  // 多选时按「全部已精选 ⇒ 取消，否则全部精选」批量切换（复用批量整理面板的通道），
  // 无多选时作用于右侧信息栏的当前照片；预览浮层与删除弹窗打开时不拦截。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "6") return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      )
        return;
      if (previewPhoto || batchDeleteDialogOpen || deleteTarget) return;
      e.preventDefault();
      if (selected.size > 0) {
        const ids = Array.from(selected);
        const allFeatured = ids.every(
          (id) => photos.find((p) => p.id === id)?.isFeatured,
        );
        void handleBatchSetFeatured(!allFeatured);
        return;
      }
      if (detailPhoto) {
        void (cloudService === "mo" ? moToggleFeatured : toggleFeatured)(
          detailPhoto.id,
        );
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    batchDeleteDialogOpen,
    cloudService,
    deleteTarget,
    detailPhoto,
    handleBatchSetFeatured,
    moToggleFeatured,
    photos,
    previewPhoto,
    selected,
    toggleFeatured,
  ]);

  useEffect(() => {
    if (loading) return;
    setSelected((current) => {
      const next = new Set([...current].filter((id) => photos.some((photo) => photo.id === id) && !existingPhotoIdSet.has(id)));
      return next.size === current.size ? current : next;
    });
    if (anchorIdRef.current && !photos.some((photo) => photo.id === anchorIdRef.current)) anchorIdRef.current = null;
  }, [loading, photos, existingPhotoIdSet]);

  // 选中被清空（删除/筛选/取消）时同步收起批量整理面板
  useEffect(() => {
    if (selected.size === 0) setBatchOrganizeOpen(false);
  }, [selected.size]);

  // 右侧信息栏键盘导航：←/→ 切换上一张/下一张选中照片，Esc 取消选中；
  // 输入控件聚焦时不拦截，接近已加载末尾时预取下一页
  useEffect(() => {
    if (!detailPhoto || previewPhoto) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || batchDeleteDialogOpen || showFlagConfirm !== null || deleteTarget || !scrollRef.current?.getClientRects().length) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      )
        return;
      if (e.key === "Escape") {
        clearPhotoSelection();
        return;
      }
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const list = latestRef.current.photos;
      const idx = list.findIndex((p) => p.id === detailPhoto.id);
      if (idx === -1) return;
      const nextIdx = e.key === "ArrowRight" ? idx + 1 : idx - 1;
      if (nextIdx < 0 || nextIdx >= list.length) return;
      e.preventDefault();
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey) setDetailPhoto(list[nextIdx]);
      else selectPhoto(list[nextIdx], { range: e.shiftKey, toggle: e.shiftKey && (e.ctrlKey || e.metaKey) });
      if (
        e.key === "ArrowRight" &&
        nextIdx >= list.length - 5 &&
        latestRef.current.hasMore &&
        !fetchingRef.current
      ) {
        fetchPhotosRef.current(pageRef.current + 1, true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    detailPhoto,
    previewPhoto,
    batchDeleteDialogOpen,
    showFlagConfirm,
    deleteTarget,
    clearPhotoSelection,
    selectPhoto,
  ]);

  const handleDownloadToLocal = useCallback(
    async (photo: Photo, library: RecentLibrary) => {
      if (!library.available) {
        toast.error(t("admin.ai_library_unavailable", language));
        return;
      }
      try {
        await localLibraryApi.open(library.path);
      } catch (cause) {
        toast.error(parseLocalLibraryError(cause).message);
        return;
      }
      setDownloadTargetPhoto(photo);
      setDownloadLibrary(library);
    },
    [language],
  );

  const cloudPhotoFileNameOf = useCallback((photo: Photo): string => {
    if (photo.originFlag === "mo-cloud") return photo.title || photo.id;
    const source = photo.path || photo.url || "";
    const base = source.split("?")[0].split("#")[0].replace(/\/+$/, "").split("/").pop() || "";
    return base || photo.title || photo.id;
  }, []);

  const handleDownloadToFolder = useCallback(
    async (photo: Photo, folderPath: string) => {
      if (!folderPath) return;
      startFolderDownload(
        photo.id,
        folderPath,
        cloudPhotoFileNameOf(photo),
        photo.size || 0,
        photo.cloudScope,
      );
    },
    [cloudPhotoFileNameOf, startFolderDownload],
  );

  const selectedPhotos = useMemo(
    () => photos.filter((photo) => selected.has(photo.id)),
    [photos, selected],
  );

  // 拖拽负载（拖入侧栏相册）用的已选 id 列表：memo 保持引用稳定，
  // 选中集合没变时选中的卡片不会因页面其他状态变化而重渲染。
  const selectedIds = useMemo(() => Array.from(selected), [selected]);

  const handleBatchDownloadToFolder = useCallback(
    (photosToDownload: Photo[], folderPath: string) => {
      if (!folderPath || photosToDownload.length === 0) return;
      for (const photo of photosToDownload) {
        startFolderDownload(
          photo.id,
          folderPath,
          cloudPhotoFileNameOf(photo),
          photo.size || 0,
          photo.cloudScope,
        );
      }
    },
    [cloudPhotoFileNameOf, startFolderDownload],
  );

  const handleBatchDownloadToLibrary = useCallback(
    async (photosToDownload: Photo[], library: RecentLibrary) => {
      if (photosToDownload.length === 0) return;
      if (!library.available) {
        toast.error(t("admin.ai_library_unavailable", language));
        return;
      }
      try {
        await localLibraryApi.open(library.path);
      } catch (cause) {
        toast.error(parseLocalLibraryError(cause).message);
        return;
      }
      setBatchDownloadPhotos(photosToDownload);
      setDownloadLibrary(library);
    },
    [language],
  );

  const startBatchDownloads = useCallback(
    (photosToDownload: Photo[], destination: string, libraryPath: string, policy: DownloadConflictPolicy) => {
      for (const photo of photosToDownload) {
        startDownload(
          photo.id,
          destination,
          libraryPath,
          photo.title || photo.id,
          photo.size || 0,
          policy,
          photo.cloudScope,
        );
      }
    },
    [startDownload],
  );

  const handleBatchSaveToLocal = useCallback(
    async (destination: string) => {
      const photosToDownload = batchDownloadPhotos;
      const library = downloadLibrary;
      if (!photosToDownload || photosToDownload.length === 0 || !library) return;
      // 批量同名冲突检查：命中任一同名文件则交给冲突弹窗让用户选择处理策略
      const conflictingNames: string[] = [];
      for (const photo of photosToDownload) {
        try {
          const conflict = await CheckCloudDownloadConflictByFileName(
            cloudPhotoFileNameOf(photo),
            destination,
            library.path,
          );
          if (conflict) conflictingNames.push(cloudPhotoFileNameOf(photo));
        } catch (cause) {
          toast.error(parseLocalLibraryError(cause).message);
          return;
        }
      }
      if (conflictingNames.length > 0) {
        setBatchDownloadConflict({
          photos: photosToDownload,
          conflictingNames,
          library,
          destination,
        });
        setBatchDownloadPhotos(null);
        setDownloadLibrary(null);
        return false;
      }
      startBatchDownloads(photosToDownload, destination, library.path, "rename");
      setBatchDownloadPhotos(null);
      setDownloadLibrary(null);
    },
    [
      batchDownloadPhotos,
      cloudPhotoFileNameOf,
      downloadLibrary,
      startBatchDownloads,
    ],
  );

  const handleBatchConflictResolve = useCallback(
    (policy: DownloadConflictPolicy) => {
      const conflict = batchDownloadConflict;
      if (!conflict) return;
      setBatchDownloadConflict(null);
      if (policy === "skip") {
        // 跳过冲突文件：仅下载无同名冲突的照片
        const conflictNames = new Set(conflict.conflictingNames);
        const toDownload = conflict.photos.filter(
          (photo) => !conflictNames.has(cloudPhotoFileNameOf(photo)),
        );
        if (toDownload.length > 0) {
          startBatchDownloads(
            toDownload,
            conflict.destination,
            conflict.library.path,
            "rename",
          );
        }
        return;
      }
      startBatchDownloads(
        conflict.photos,
        conflict.destination,
        conflict.library.path,
        policy,
      );
    },
    [batchDownloadConflict, cloudPhotoFileNameOf, startBatchDownloads],
  );

  const confirmDownloadToLocal = useCallback(
    (destination: string, conflictPolicy: DownloadConflictPolicy = "rename") => {
      const photo = downloadTargetPhoto;
      const library = downloadLibrary;
      if (!photo || !library) return;
      // Close the save dialog immediately — the download runs in the background
      // and progress is shown in the download queue popup.
      setDownloadTargetPhoto(null);
      setDownloadLibrary(null);
      startDownload(
        photo.id,
        destination,
        library.path,
        photo.title || photo.id,
        photo.size || 0,
        conflictPolicy,
        photo.cloudScope,
      );
    },
    [downloadLibrary, downloadTargetPhoto, startDownload],
  );

  const handleSaveToLocal = useCallback(
    async (destination: string) => {
      const photo = downloadTargetPhoto;
      const library = downloadLibrary;
      if (!photo || !library) return;
      try {
        const fileName = cloudPhotoFileNameOf(photo);
        const conflict = await CheckCloudDownloadConflictByFileName(fileName, destination, library.path);
        if (conflict) {
          setDownloadConflict({
            photo,
            library,
            destination,
            fileName: cloudPhotoFileNameOf(photo),
          });
          setDownloadTargetPhoto(null);
          setDownloadLibrary(null);
          // 告知保存弹窗由冲突弹窗接管，不再提示“已保存至资源库”
          return false;
        }
      } catch (cause) {
        // 冲突检查失败不阻断下载，回退为自动重命名策略
        toast.error(parseLocalLibraryError(cause).message);
      }
      confirmDownloadToLocal(destination, "rename");
    },
    [cloudPhotoFileNameOf, confirmDownloadToLocal, downloadLibrary, downloadTargetPhoto],
  );

  const handleConflictResolve = useCallback(
    (policy: DownloadConflictPolicy) => {
      const conflict = downloadConflict;
      if (!conflict) return;
      if (policy === "skip") {
        setDownloadConflict(null);
        toast.success(t("admin.download_skipped_existing", language));
        return;
      }
      setConflictBusy(true);
      setDownloadConflict(null);
      startDownload(
        conflict.photo.id,
        conflict.destination,
        conflict.library.path,
        conflict.photo.title || conflict.photo.id,
        conflict.photo.size || 0,
        policy,
        conflict.photo.cloudScope,
      );
      setConflictBusy(false);
    },
    [downloadConflict, language, startDownload],
  );

  // 选择模式下双击无意义，用一个恒定引用的空实现，避免给每张卡传新函数（会击穿 memo）。
  const noopDoubleClick = useCallback(() => undefined, []);
  const renderPhotoCard = (photo: Photo) => (
    <PhotoGridCard
      key={photo.id}
      photo={photo}
      isSelected={selected.has(photo.id) || existingPhotoIdSet.has(photo.id)}
      isFocused={detailPhoto?.id === photo.id}
      isDeleting={deletingIds.has(photo.id)}
      language={language}
      viewMode={viewMode}
      captionBelow={captionBelow}
      corners={libraryTileCorners}
      onCardClick={handlePhotoClick}
      onCardDoubleClick={selectionMode ? noopDoubleClick : handlePhotoDoubleClick}
      onContextOpen={handlePhotoContextOpen}
      onShowInfo={setInfoPhoto}
      onToggleSelect={toggleSelect}
      onToggleFeatured={toggleFeatured}
      onToggleShow={toggleShowFlag}
      onRequestDelete={requestDeletePhoto}
      onDownloadToLocal={handleDownloadToLocal}
      onDownloadToFolder={handleDownloadToFolder}
      dragIds={selectionMode ? undefined : selected.has(photo.id) ? selectedIds : null}
    />
  );

  return (
    <>
      {/* 页面标题已由顶栏承担；下面是中间浏览工作区 + 底部状态栏 + 右侧详情栏。 */}
      <div className="flex min-h-0 flex-1">
        <main data-library-browse-region="" className="relative flex min-w-0 flex-1 flex-col">
          {/* 与本地资源库一致：搜索、筛选、视图和排序集中在内容工具栏。
              下边距收到 4px（原来 py-2 的 8px）：工具栏与第一行瓦片之间那段空白，是这圈
              留白里最显眼的一段。用 inline style 而不是再叠一个 pb-* 类 —— 两个 padding
              工具类谁盖谁看生成顺序，这里要的是确定结果。 */}
          <LibraryToolbar style={{ paddingBottom: 4 }}>
            <LibraryTagSearchInput
              className="w-60 max-w-full flex-none"
              value={searchInput}
              onChange={setSearchInput}
              tagNames={filters.tags}
              onTagNamesChange={filters.setTags}
              tagOptions={tagSearchOptions}
              placeholder={t("common.search", language)}
              tagPlaceholder={language === "zh" ? "继续输入，或按 # 添加标签" : "Keep typing, or press # to add a tag"}
              clearLabel={language === "zh" ? "清空搜索" : "Clear search"}
              removeTagLabel={language === "zh" ? "移除标签" : "Remove tag"}
              tagSectionLabel={language === "zh" ? "标签" : "Tags"}
              tagEmptyLabel={language === "zh" ? "没有可选的标签" : "No tags to pick from"}
              tagAlreadyLabel={language === "zh" ? "这个标签已在筛选中" : "This tag is already in the filter"}
              unknownTagLabel={language === "zh" ? "云端没有这个标签，结果会为空" : "No such tag on the server — results will be empty"}
            />
            <LibraryPaletteFilter language={language} value={filters.palette} onChange={filters.setPalette} />
            <CloudPhotoFilters
              language={language}
              tags={tags}
              tag={filters.tags}
              photoType={filters.photoType}
              fileFormats={filters.fileFormats}
              onTagChange={filters.setTags}
              onPhotoTypeChange={filters.setPhotoType}
              onFileFormatsChange={filters.setFileFormats}
            />
            <div className="ml-auto flex shrink-0 items-center gap-2">
              <LibraryViewToggle
                value={viewMode}
                onChange={(value) => setViewMode(value as typeof viewMode)}
                options={libraryPhotoViewOptions(language)}
              />
              <SelectDropdown
                value={filters.sortBy}
                options={[
                  {
                    value: "createdAt",
                    label: language === "zh" ? "上传时间" : "Uploaded",
                  },
                  {
                    value: "takenAt",
                    label: language === "zh" ? "拍摄时间" : "Captured",
                  },
                ]}
                onChange={(value) =>
                  filters.setSortBy(value as "createdAt" | "takenAt")
                }
                ariaLabel={language === "zh" ? "排序" : "Sort"}
                className="w-28 shrink-0"
                // 与本地资源库工具栏那一只排序框同高同底色：两端浏览区的筛选区本来就该
                // 长得一样（见设计文档《Desktop-资源库》「云端和本地视觉显示一致」），
                // 这里只覆盖触发器外观，SelectDropdown 其余调用不受影响。
                triggerClassName="h-8 rounded-lg border-input bg-input/40 text-xs hover:bg-muted aria-expanded:bg-muted dark:bg-input/30"
              />
              <Button
                variant="outline"
                size="icon-sm"
                onClick={() =>
                  filters.setSortOrder(
                    filters.sortOrder === "asc" ? "desc" : "asc",
                  )
                }
                title={
                  filters.sortOrder === "asc"
                    ? language === "zh"
                      ? "升序"
                      : "Ascending"
                    : language === "zh"
                      ? "降序"
                      : "Descending"
                }
                aria-label={
                  filters.sortOrder === "asc"
                    ? language === "zh"
                      ? "升序"
                      : "Ascending"
                    : language === "zh"
                      ? "降序"
                      : "Descending"
                }
                className="size-8 shrink-0 rounded-lg border-input bg-input/40 text-muted-foreground hover:bg-muted hover:text-foreground dark:bg-input/30"
              >
                {filters.sortOrder === "asc" ? <ArrowUp className="size-3.5" /> : <ArrowDown className="size-3.5" />}
              </Button>
              {/* 右侧信息栏的显示/隐藏：与本地资源库同一个偏好、同一个位置（工具栏最右侧）。 */}
              <Button
                variant="outline"
                size="icon-sm"
                onClick={() => setDetailsVisible(!detailsVisible)}
                title={detailsVisible
                  ? (language === "zh" ? "隐藏信息栏" : "Hide info panel")
                  : (language === "zh" ? "显示信息栏" : "Show info panel")}
                aria-label={detailsVisible
                  ? (language === "zh" ? "隐藏信息栏" : "Hide info panel")
                  : (language === "zh" ? "显示信息栏" : "Show info panel")}
                aria-pressed={detailsVisible}
                className="size-8 shrink-0 rounded-lg border-input bg-input/40 text-muted-foreground hover:bg-muted hover:text-foreground dark:bg-input/30"
              >
                {detailsVisible ? <PanelRightClose className="size-3.5" /> : <PanelRightOpen className="size-3.5" />}
              </Button>
            </div>
          </LibraryToolbar>

          <LibraryScrollArea
            viewportRef={scrollRef}
            onClick={(event) => clearLibrarySelectionOnBackground(event, clearPhotoSelection)}
            onKeyDown={(event) => handleLibrarySelectionKey(event, selectAllLoaded, () => {
              if (batchOrganizeOpen) setBatchOrganizeOpen(false);
              else clearPhotoSelection();
            })}
            orientation="both"
            onScroll={handleScroll}
          >
            <LibraryPreviewFocus previewId={previewPhoto?.id} scopeKey={filterKey} enabled={!loading}
              items={photos} getAspectRatio={photoAspectRatio} viewMode={viewMode} width={photoGridWidth}
              scrollRef={scrollRef} gridRef={gridRef} />
            <LibraryGridContent ref={gridRef}>
            {/* 不加骨架屏：首次加载留白，回填/刷新时保留已显示的照片，避免整片网格闪一下。 */}
            {loading && photos.length === 0 ? null : photos.length === 0 && loadError ? (
              <div
                className="flex h-full flex-col items-center justify-center gap-3"
                style={{ color: "var(--muted-foreground)" }}
              >
                <span className="text-sm">{loadError}</span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => fetchPhotos(1, false)}
                  className="text-xs"
                >
                  <RefreshCw /> {t("common.retry", language)}
                </Button>
              </div>
            ) : photos.length === 0 ? (
              <LibraryEmptyStateBlock
                icon={ImageOff}
                title={t("admin.no_photos", language)}
                actionLabel={t("admin.upload", language)}
                onAction={() => navigate(`/library?source=${librarySourceForCloudService(cloudService)}&action=upload`)}
              />
            ) : (
              <>
                {viewMode === "masonry" ? (
                  <LibraryMasonryColumns
                    items={photos}
                    columns={masonryColumns}
                    scrollRef={scrollRef}
                    viewportHeight={photoGridHeight}
                    layoutKey={gridLayoutKey}
                    renderItem={renderPhotoCard}
                  />
                ) : viewMode === "fit" ? (
                  <LibraryJustifiedRows
                    items={photos}
                    ratios={photoRatios}
                    containerWidth={photoGridWidth}
                    scrollRef={scrollRef}
                    layoutKey={gridLayoutKey}
                    renderItem={renderPhotoCard}
                  />
                ) : (
                  // 与本地资源库同一套行窗口：云端会一直翻页，未虚拟化时每页几十张
                  // 原图会全部挂进同一个 DOM，滚动开销随页数线性增长。
                  <LibraryGridRows
                    items={photos}
                    columns={columns}
                    rowHeight={rowHeight}
                    scrollRef={scrollRef}
                    layoutKey={gridLayoutKey}
                    renderItem={renderPhotoCard}
                  />
                )}
                {loadingMore && (
                  <div
                    className="flex items-center justify-center gap-2 py-5 text-xs"
                    style={{ color: "var(--muted-foreground)" }}
                  >
                    <Loader2 size={14} className="animate-spin" />
                    {language === "zh" ? "加载中..." : "Loading..."}
                  </div>
                )}
                {!hasMore && photos.length > 0 && (
                  <div
                    className="py-4 text-center text-xs"
                    style={{ color: "var(--muted-foreground)" }}
                  >
                    {language === "zh"
                      ? `已加载全部 ${total} 张照片`
                      : `All ${total} photos loaded`}
                  </div>
                )}
              </>
            )}

            {/* 保留原有多选交互：照片区域底部悬浮操作栏。 */}
            {selected.size > 0 && !selectionMode && (
              <div className="sticky bottom-4 z-20 mt-4 flex justify-center pointer-events-none">
                <LibrarySelectionBar
                  countLabel={`${t("admin.selected", language)} ${selected.size}`}
                >
                  <LibrarySelectionButton
                    icon={CheckSquare}
                    label={
                      allLoadedSelected
                        ? language === "zh"
                          ? "取消全选"
                          : "Deselect all"
                        : language === "zh"
                          ? "全选已加载"
                          : "Select loaded"
                    }
                    title={
                      allLoadedSelected
                        ? language === "zh"
                          ? "取消全选"
                          : "Deselect all"
                        : language === "zh"
                          ? "全选已加载"
                          : "Select loaded"
                    }
                    active={allLoadedSelected}
                    onClick={toggleSelectAllLoaded}
                  />
                  <LibrarySelectionButton
                    icon={Pencil}
                    label={language === "zh" ? "批量整理" : "Batch organize"}
                    title={language === "zh" ? "批量整理" : "Batch organize"}
                    active={batchOrganizeOpen}
                    onClick={() => setBatchOrganizeOpen((open) => !open)}
                  />
                  <LibrarySelectionButton
                    icon={Eye}
                    label={language === "zh" ? "设为展示" : "Show in gallery"}
                    title={language === "zh" ? "设为展示" : "Show in gallery"}
                    busy={batchUpdating}
                    onClick={() => setShowFlagConfirm(true)}
                  />
                  <LibrarySelectionButton
                    icon={EyeOff}
                    label={language === "zh" ? "设为隐藏" : "Hide from gallery"}
                    title={language === "zh" ? "设为隐藏" : "Hide from gallery"}
                    busy={batchUpdating}
                    onClick={() => setShowFlagConfirm(false)}
                  />
                  {moveablePhotos.length > 0 && (
                    <LibrarySelectionButton
                      icon={FolderInput}
                      label={language === "zh" ? "移动到" : "Move to"}
                      title={language === "zh" ? "移动到 (R2 存储源)" : "Move to (R2 source)"}
                      onClick={() => setMoveOpen(true)}
                    />
                  )}
                  <BatchDownloadToDropdown
                    language={language}
                    onDownloadToFolder={(folderPath) =>
                      handleBatchDownloadToFolder(selectedPhotos, folderPath)
                    }
                    onDownloadToLibrary={(library) =>
                      handleBatchDownloadToLibrary(selectedPhotos, library)
                    }
                  />
                  <LibrarySelectionButton
                    icon={Trash2}
                    label={t("admin.delete_selected", language)}
                    title={t("admin.delete_selected", language)}
                    intent="destructive"
                    busy={batchDeleting}
                    onClick={() => setBatchDeleteDialogOpen(true)}
                  />
                  <div
                    className="mx-0.5 h-4 w-px"
                    style={{ backgroundColor: "var(--border)" }}
                  />
                  <LibrarySelectionButton
                    icon={X}
                    label={`${t("common.cancel", language)} (Esc)`}
                    title={`${t("common.cancel", language)} (Esc)`}
                    onClick={clearPhotoSelection}
                  />
                </LibrarySelectionBar>
              </div>
            )}

            <div
              ref={loadMoreSentinelRef}
              className="h-px w-full"
              aria-hidden="true"
            />
            </LibraryGridContent>
          </LibraryScrollArea>

            {/* 批量整理浮动面板：与本地资源库一致，悬浮在内容区右下角 */}
            {selected.size > 0 && batchOrganizeOpen && !selectionMode && (
              <CloudBatchOrganizePanel
                selectedCount={selected.size}
                tags={tags}
                language={language}
                busy={batchUpdating}
                onClose={() => setBatchOrganizeOpen(false)}
                onSetTag={(tag) => void handleBatchSetTags(tag)}
                onSetShowFlag={(show) => void handleBatchShowFlag(show)}
                onSetFeatured={(featured) => void handleBatchSetFeatured(featured)}
              />
            )}

          <LibraryStatusBar>
            <div
              className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden whitespace-nowrap text-[11px]"
              style={{ color: "var(--muted-foreground)" }}
            >
              <span>
                {photos.length.toLocaleString()} / {total.toLocaleString()}{" "}
                {t("admin.photos", language)}
              </span>
            </div>
            <Button
              variant="ghost"
              size="xs"
              disabled={loading}
              onClick={() => fetchPhotos(1, false)}
              className="h-5 gap-1.5 px-2 text-[10px] disabled:cursor-wait"
            >
              <RefreshCw size={11} className={loading ? "animate-spin" : ""} />
              {t("common.refresh", language)}
            </Button>
            <LibraryZoomSlider
              ariaLabel={language === "zh" ? "网格缩放" : "Grid zoom"}
              title={language === "zh" ? "网格缩放" : "Grid zoom"}
            />
          </LibraryStatusBar>

          {/* 大图预览（双击卡片/点击侧栏缩略图打开）渲染在浏览区这一列里：设置选
              「仅浏览区域」时按 `absolute inset-0` 铺满它，左右两栏仍看得见。 */}
          {previewPhoto && (
            <PhotoPreviewOverlay
              photo={previewPhoto}
              t={tForPanel}
              onClose={() => setPreviewPhoto(null)}
              onPrevious={() => goPreview(-1)}
              onNext={() => goPreview(1)}
              hasPrevious={previewIndex > 0}
              hasNext={previewIndex >= 0 && previewIndex < photos.length - 1}
              onRepaint={() => setRepaintPhoto(previewPhoto)}
              keysEnabled={!repaintPhoto}
            />
          )}
          {/* AI 改图跟大图预览同一层级、同一个定位祖先：占位范围跟着「大图浏览」
              那条设置走，收进模式下面板只盖住这一列，不铺满整个应用窗口。 */}
          {repaintPhoto && (
            <CloudAssetRepaint
              key={repaintPhoto.id}
              photo={repaintPhoto}
              onClose={() => setRepaintPhoto(null)}
              onDerived={(image) => {
                const created = mapCloudImageToPhoto(image)
                setPhotos((current) => [created, ...current.filter((item) => item.id !== created.id)])
                setTotal((current) => current + 1)
                setDetailPhoto(created)
                // 云库的列表缓存也要跟着失效，否则切走再回来会看到旧的（不含新照片的）那一页。
                invalidateAfterLocalMutation(['photos'])
              }}
            />
          )}
        </main>

        {/* R13：MO云 与自部署共用完整信息栏；差异经适配器与提供方插槽注入。
            收起时只把这一列宽度收到 0（内容右对齐、溢出裁掉），与本地资源库同款过渡，
            面板不卸载，收放过程中底部状态栏与网格不会被挤动。 */}
        <div
          className="hidden shrink-0 items-stretch justify-end overflow-hidden transition-[width] duration-[220ms] ease-linear xl:flex"
          data-library-resize-source=""
          style={{ width: detailsVisible ? 320 : 0 }}
          aria-hidden={!detailsVisible}
          inert={!detailsVisible}
        >
        <PhotoInfoSidebar
          key={(cloudService === "mo" ? "mo:" : "site:") + (sidebarPhoto?.id ?? "empty")}
          photo={sidebarPhoto}
          tags={tags}
          token={cloudService === "mo" ? null : token}
          t={tForPanel}
          notify={notifyForPanel}
          onOpenPreview={handlePhotoDoubleClick}
          onToggleFeatured={cloudService === "mo" ? moToggleFeatured : toggleFeatured}
          onToggleShow={cloudService === "mo" ? moTogglePublished : toggleShowFlag}
          onDelete={requestDeletePhoto}
          onSave={handleDetailSave}
          onUnauthorized={logout}
          onSaveTags={cloudService === "mo" ? moSaveTags : undefined}
          onSaveMeta={cloudService === "mo" ? moSaveMeta : undefined}
          fileInfoExtra={
            cloudService === "mo" &&
            sidebarPhoto &&
            /* 图片已由官网直链（公开源地址）返回时，外部访问开关不生效、也不显示。 */
            !isDirectCloudSourceUrl(sidebarPhoto.url) ? (
              <MoCloudAccessCard photo={sidebarPhoto} onChange={moHandleImageChange} />
            ) : undefined
          }
        />
        </div>
      </div>

      <SimpleDeleteDialog
        isOpen={batchDeleteDialogOpen}
        title={t("common.batchDelete", language)}
        message={t("admin.photos_batch_delete_confirm", language, {
          count: selected.size,
        })}
        onConfirm={handleBatchDelete}
        onCancel={() => setBatchDeleteDialogOpen(false)}
        t={(key) => t(key, language)}
      />

      <AlertDialog
        open={showFlagConfirm !== null}
        onOpenChange={(open) => {
          if (!open && !batchUpdating) setShowFlagConfirm(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {language === "zh"
                ? `把选中的 ${selected.size} 张照片设为${showFlagConfirm ? "展示" : "隐藏"}？`
                : `Set ${selected.size} selected photos to ${showFlagConfirm ? "shown" : "hidden"}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {language === "zh"
                ? showFlagConfirm
                  ? "确认后这些照片会出现在站点画廊里。"
                  : "确认后这些照片会从站点画廊收起，之后仍可再设为展示。"
                : showFlagConfirm
                  ? "These photos will appear in the site gallery."
                  : "These photos will be hidden from the site gallery; you can show them again later."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={batchUpdating}>
              {t("common.cancel", language)}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={batchUpdating}
              onClick={(event) => {
                event.preventDefault();
                const show = showFlagConfirm;
                setShowFlagConfirm(null);
                if (show !== null) void handleBatchShowFlag(show);
              }}
            >
              {batchUpdating && <Loader2 className="animate-spin" />}
              {language === "zh" ? "确认" : "Confirm"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 照片「信息」：列出用到这张照片的文章（本机文章 / 站点叙事），点条目打开对应编辑器 */}
      {infoPhoto && (
        <PhotoArticlesDialog
          photo={infoPhoto}
          language={language}
          onClose={() => setInfoPhoto(null)}
        />
      )}

      {/* 移动到 R2 目录（桌面存储插件照片） */}
      {moveOpen && (
        <StorageMoveDialog
          photos={moveablePhotos}
          sources={storageSources}
          onClose={() => setMoveOpen(false)}
          onMoved={() => {
            setMoveOpen(false);
            setSelected(new Set());
            pageRef.current = 1;
            void fetchPhotos(1, false);
            invalidateAfterLocalMutation([
              "overview",
              "equipment",
              "photos",
              "albums",
              "film-rolls",
              "stories",
            ]);
          }}
        />
      )}

      <SimpleDeleteDialog
        isOpen={!!deleteTarget}
        message={t("admin.photos_delete_confirm", language)}
        onConfirm={handleDeleteConfirm}
        onCancel={() => setDeleteTarget(null)}
        t={(key) => t(key, language)}
      />

      {/* 下载至本地资源库：选择保存位置（单张/批量共用） */}
      {(downloadTargetPhoto || (batchDownloadPhotos && batchDownloadPhotos.length > 0)) && downloadLibrary && (
        <LocalLibrarySaveDialog
          imageUrl={resolveAssetUrl((downloadTargetPhoto || batchDownloadPhotos![0]).url)}
          t={(key) => t(key, language)}
          onClose={() => {
            setDownloadTargetPhoto(null);
            setBatchDownloadPhotos(null);
            setDownloadLibrary(null);
          }}
          onSaved={() => {
            setDownloadTargetPhoto(null);
            setBatchDownloadPhotos(null);
            setDownloadLibrary(null);
          }}
          onSave={downloadTargetPhoto ? handleSaveToLocal : handleBatchSaveToLocal}
        />
      )}

      {/* 下载至本地资源库：同名文件冲突处理 */}
      {downloadConflict && (
        <DownloadConflictDialog
          fileName={downloadConflict.fileName}
          destination={downloadConflict.destination}
          busy={conflictBusy}
          onClose={() => setDownloadConflict(null)}
          onConfirm={handleConflictResolve}
        />
      )}

      {/* 批量下载：同名文件冲突处理 */}
      {batchDownloadConflict && (
        <DownloadConflictDialog
          fileName={batchDownloadConflict.conflictingNames[0]}
          destination={batchDownloadConflict.destination}
          fileNames={batchDownloadConflict.conflictingNames}
          onClose={() => setBatchDownloadConflict(null)}
          onConfirm={handleBatchConflictResolve}
        />
      )}


    </>
  );
}
