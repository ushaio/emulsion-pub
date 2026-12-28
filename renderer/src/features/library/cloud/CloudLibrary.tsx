import { ScrollArea } from '@/components/ui/scroll-area'
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Film,
  Folder,
  FolderOpen,
  Images,
  Layers,
  Loader2,
  MapPin,
  Pencil,
  Plus,
  Settings2,
  Star,
  Tags,
  Trash2,
} from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { CloudAlbums } from "@/features/library/cloud/albums/CloudAlbums";
import { CloudFilmRolls } from "@/features/library/cloud/film-rolls/CloudFilmRolls";
import { CloudLibrarySidebarDialog } from "@/features/library/cloud/dialogs/CloudLibrarySidebarDialog";
import { CloudPhotos } from "@/features/library/cloud/photos/CloudPhotos";
import { cloudCapabilities, useCloudService, type CloudService } from "@/store/cloud-service";
import { CloudScopeProvider } from "@/features/library/cloud/cloud-scope";
import { librarySourceForCloudService } from "@/features/library/source";
import { PageHeader } from "@/components/layout/PageHeader";
import { LibraryNavItem, LibrarySidebarSection } from "@/components/ui/library/index";
import { Button } from "@/components/ui/button";
import { Toggle } from "@/components/ui/toggle";
import { cn } from "@/lib/utils";
import { SimpleDeleteDialog } from "@/components/admin/SimpleDeleteDialog";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/ContextMenu";
import { resolveAssetUrl } from "@/lib/api";
import { useCachedPageEffect } from "@/hooks/useCachedPageEffect";
import { useDataRevision } from "@/hooks/useDataRevision";
import { normalizePhotoTags } from "@/lib/photo/tags";
import { invalidateDesktopCache } from "@/lib/cache/app-cache";
import { loadSiteScopedResource } from "@/lib/cache/persistent-cache";
import {
  useCloudLibrarySidebar,
  useLibrarySections,
  usePreferences,
  usePhotoFilters,
} from "@/store/preferences";
import { t } from "@/lib/i18n";
import type { Album } from "@/types/index";
import type { Photo } from "@/types/index";

type CloudView = "photos" | "albums" | "film-rolls";
type AlbumDetailTab = "overview" | "photos";

/** 侧栏颜色筛选的色卡（与本地资源库侧栏一致，红/黄/绿/蓝/紫）。 */
const CLOUD_SIDEBAR_COLORS = ["red", "yellow", "green", "blue", "purple"] as const;
const CLOUD_COLOR_NAMES: Record<string, { zh: string; en: string }> = {
  red: { zh: "红", en: "Red" },
  yellow: { zh: "黄", en: "Yellow" },
  green: { zh: "绿", en: "Green" },
  blue: { zh: "蓝", en: "Blue" },
  purple: { zh: "紫", en: "Purple" },
};

import * as App from '@/lib/api/desktop-library'

interface AlbumAppAPI {
  GetAlbums(): Promise<Album[]>;
  GetTags(): Promise<string[]>;
  UpdateAlbum(id: string, params: { isPublished?: boolean }): Promise<Album>;
  DeleteAlbum(id: string): Promise<void>;
}

function appApi() {
  return App;
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

interface CloudLibraryProps {
  selectionMode?: boolean;
  existingPhotoIds?: string[];
  onSelectionChange?: (photos: Photo[]) => void;
  /** 绑定到哪一朵云；省略时回落到站点优先的默认云服务。 */
  service?: CloudService;
}

/**
 * 云端资源库外壳：把 `service` 作为作用域传给子树（CloudPhotos / CloudAlbums /
 * CloudFilmRolls 通过 `useCloudScope()` 读取并传给按云分派的 API）。
 */
export function CloudLibrary(props: CloudLibraryProps = {}) {
  const { service, ...rest } = props;
  const fallback = useCloudService((state) => state.service);
  const scoped: CloudService = service ?? fallback;
  return (
    <CloudScopeProvider service={scoped}>
      <CloudLibraryContent {...rest} cloudService={scoped} />
    </CloudScopeProvider>
  );
}

function CloudLibraryContent({
  selectionMode = false,
  existingPhotoIds = [],
  onSelectionChange,
  cloudService,
}: CloudLibraryProps & { cloudService: CloudService }) {
  const capabilities = cloudCapabilities(cloudService);
  const librarySource = librarySourceForCloudService(cloudService);
  const language = usePreferences((state) => state.language);
  const sections = useLibrarySections((state) => state.sections);
  const toggleSection = useLibrarySections((state) => state.toggleSection);
  const albumId = usePhotoFilters((state) => state.albumId);
  /** 已选标签（多选，之间取交集）。与照片页搜索框里的标签胶囊共用同一份状态。 */
  const selectedTags = usePhotoFilters((state) => state.tags);
  const photoType = usePhotoFilters((state) => state.photoType);
  const setFileFormats = usePhotoFilters((state) => state.setFileFormats);
  const featured = usePhotoFilters((state) => state.featured);
  const setAlbumId = usePhotoFilters((state) => state.setAlbumId);
  const setSelectedTags = usePhotoFilters((state) => state.setTags);
  const setPhotoType = usePhotoFilters((state) => state.setPhotoType);
  const setFeatured = usePhotoFilters((state) => state.setFeatured);
  const colorLabels = usePhotoFilters((state) => state.colorLabels);
  const ratingMin = usePhotoFilters((state) => state.ratingMin);
  const ratingMax = usePhotoFilters((state) => state.ratingMax);
  const setColorLabels = usePhotoFilters((state) => state.setColorLabels);
  const setRatingRange = usePhotoFilters((state) => state.setRatingRange);
  const colorsOpen = sections.cloudColors ?? true;
  const ratingsOpen = sections.cloudRatings ?? true;
  const [searchParams, setSearchParams] = useSearchParams();
  const [albums, setAlbums] = useState<Album[]>([]);
  const albumsRevision = useDataRevision("albums", "tags");
  const [tags, setTags] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshingTags, setRefreshingTags] = useState(false);
  const [refreshingAlbums, setRefreshingAlbums] = useState(false);
  const [albumsLoaded, setAlbumsLoaded] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Album | null>(null);
  const [updatingAlbumId, setUpdatingAlbumId] = useState<string | null>(null);
  const [sidebarDialogOpen, setSidebarDialogOpen] = useState(false);
  /** 侧栏扩展项（胶卷）的隐藏状态：来自「全部资源」右键菜单的「管理」弹窗。 */
  const cloudSidebarHidden = useCloudLibrarySidebar((state) => state.hidden);
  const albumsRequestIdRef = useRef(0);
  /** 拖拽交互状态：悬停高亮的相册 + 正在写入的相册（trailing 显示 loading）。 */
  const [albumDragOverId, setAlbumDragOverId] = useState<string | null>(null);
  const [albumDropBusyId, setAlbumDropBusyId] = useState<string | null>(null);

  const [pendingView, setPendingView] = useState<CloudView | null>(null);
  const requestedView = searchParams.get("view");
  const actualView: CloudView =
    requestedView === "albums" || requestedView === "film-rolls"
      ? requestedView
      : "photos";
  const view: CloudView = pendingView ?? actualView;

  useEffect(() => {
    setPendingView(null);
  }, [requestedView]);
  const createMode = view === "albums" && searchParams.get("create") === "1";
  const managingAlbumId = view === "albums" ? searchParams.get("manage") : null;
  const managerTab: AlbumDetailTab =
    searchParams.get("tab") === "photos" ? "photos" : "overview";
  const showingAlbumBrowser =
    view === "albums" && !createMode && !managingAlbumId;
  // 首页照片流「建相册」交接：选中照片随 URL 传入，CloudAlbums 消费后即清除参数
  const handoffPhotoIds = createMode
    ? (searchParams.get("photos") ?? "")
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean)
        .join(",")
    : "";

  useEffect(() => {
    if (!createMode || !searchParams.has("photos")) return;
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete("photos");
        return next;
      },
      { replace: true },
    );
  }, [createMode, searchParams, setSearchParams]);

  const fetchAlbums = useCallback(
    async (force = false) => {
      // MO云 相册/标签经 desktop-library 分派到官网站点接口，与自部署同一套加载流程；
      // 区别只在持久缓存：那层只按自部署站点身份分域，MO云 直连、不读也不落
      // （见 loadSiteScopedResource）。
      const requestId = ++albumsRequestIdRef.current;
      setLoading(true);
      try {
        const [result, tagResult] = await Promise.all([
          loadSiteScopedResource(
            cloudService,
            "albums",
            () => appApi().GetAlbums(cloudService),
            { force },
          ),
          loadSiteScopedResource(
            cloudService,
            "tags",
            async () =>
              normalizePhotoTags(await appApi().GetTags(cloudService)),
            { force },
          ),
        ]);
        if (requestId !== albumsRequestIdRef.current) return;
        setAlbums(result ?? []);
        setTags(tagResult);
        setAlbumsLoaded(true);
      } catch (error) {
        if (requestId !== albumsRequestIdRef.current) return;
        toast.error(errorMessage(error, t("common.error", language)));
      } finally {
        if (requestId === albumsRequestIdRef.current) setLoading(false);
      }
    },
    // cloudService 决定这一份数据取自哪个后端，必须进依赖：否则切换云服务后
    // 这个 useCallback 会被原样复用（下面的 useCachedPageEffect 也因此判定「依赖没变」），
    // 相册/标签就永远停在 MO云 分支清空后的空列表上。
    [language, cloudService],
  );

  const refreshTags = useCallback(async () => {
    setRefreshingTags(true);
    try {
      const tagResult = await loadSiteScopedResource(
        cloudService,
        "tags",
        async () => normalizePhotoTags(await appApi().GetTags(cloudService)),
        { force: true },
      );
      setTags(tagResult);
    } catch (error) {
      toast.error(errorMessage(error, t("common.error", language)));
    } finally {
      setRefreshingTags(false);
    }
  }, [cloudService, language]);

  const refreshAlbums = useCallback(async () => {
    setRefreshingAlbums(true);
    try {
      const result = await loadSiteScopedResource(
        cloudService,
        "albums",
        () => appApi().GetAlbums(cloudService),
        { force: true },
      );
      setAlbums(result ?? []);
      setAlbumsLoaded(true);
    } catch (error) {
      toast.error(errorMessage(error, t("common.error", language)));
    } finally {
      setRefreshingAlbums(false);
    }
  }, [cloudService, language]);

  // 切换云服务时先清空左栏：两朵云的相册/标签各自独立，若保留上一份，
  // 新一侧取数失败或在途时左栏会继续列出另一朵云的相册与标签（与筛选、计数都对不上），
  // 看起来就是「切了云但左栏没刷新」。清空后由下面的 effect 按新服务重新加载。
  useEffect(() => {
    setAlbums([]);
    setTags([]);
  }, [cloudService]);

  useCachedPageEffect(() => {
    void fetchAlbums();
  }, [fetchAlbums, albumsRevision]);

  useEffect(() => {
    if (
      albumsLoaded &&
      !loading &&
      albumId &&
      !albums.some((album) => album.id === albumId)
    )
      setAlbumId(null);
  }, [albumId, albums, albumsLoaded, loading, setAlbumId]);

  const sortedAlbums = useMemo(
    () =>
      [...albums].sort(
        (left, right) =>
          left.name.localeCompare(right.name),
      ),
    [albums],
  );

  const showAllPhotos = useCallback(() => {
    setPendingView("photos");
    setAlbumId(null);
    setSelectedTags([]);
    setPhotoType(null);
    setFileFormats([]);
    setFeatured(null);
    setColorLabels([]);
    setRatingRange(null, null);
    setSearchParams({ source: librarySource }, { replace: true });
  }, [
    setAlbumId,
    setSelectedTags,
    setFeatured,
    setFileFormats,
    setPhotoType,
    setColorLabels,
    setRatingRange,
    setSearchParams,
  ]);

  const showFeaturedPhotos = useCallback(() => {
    setPendingView("photos");
    setAlbumId(null);
    setSelectedTags([]);
    setPhotoType(null);
    setFileFormats([]);
    setFeatured(true);
    setSearchParams({ source: librarySource }, { replace: true });
  }, [
    setAlbumId,
    setSelectedTags,
    setFeatured,
    setFileFormats,
    setPhotoType,
    setSearchParams,
  ]);

  const showFilmRolls = useCallback(() => {
    setPendingView("film-rolls");
    setAlbumId(null);
    setSelectedTags([]);
    setPhotoType(null);
    setFileFormats([]);
    setFeatured(null);
    setSearchParams({ source: librarySource, view: "film-rolls" }, { replace: true });
  }, [
    setAlbumId,
    setSelectedTags,
    setFeatured,
    setFileFormats,
    setPhotoType,
    setSearchParams,
  ]);

  const showPhotoType = useCallback(
    (nextPhotoType: "digital" | "film") => {
      setPendingView("photos");
      setAlbumId(null);
      setSelectedTags([]);
      setPhotoType(nextPhotoType);
      setFileFormats([]);
      setFeatured(null);
      setSearchParams({ source: librarySource }, { replace: true });
    },
    [
      setAlbumId,
      setSelectedTags,
      setFeatured,
      setFileFormats,
      setPhotoType,
      setSearchParams,
    ],
  );

  /**
   * 侧栏标签 = 过滤器，不是视图：点一下加入、再点一下摘掉，多枚之间取交集。
   * 因此它只清掉相册（相册是另一个视图，留在里面点标签会看不出变化），
   * 不动成像方式/格式/精选这些同级的筛选条件 —— 那几项与标签是叠加关系。
   */
  const showTag = useCallback(
    (nextTag: string) => {
      setPendingView("photos");
      setAlbumId(null);
      setSelectedTags(
        selectedTags.includes(nextTag)
          ? selectedTags.filter((item) => item !== nextTag)
          : [...selectedTags, nextTag],
      );
      setSearchParams({ source: librarySource }, { replace: true });
    },
    [selectedTags, setAlbumId, setSelectedTags, setSearchParams],
  );

  /**
   * 颜色 / 评分 = 侧栏筛选（与本地资源库一致）：切回全部资源视图，清掉相册与精选
   * 这类「视图级」上下文，再合并写入颜色 / 评分筛选；其余同级筛选（标签、成像方式等）
   * 保留叠加。ratingMin/ratingMax 组合表达「≥N」或「未评分(0,0)」。
   */
  const applySidebarFilter = useCallback(
    (patch: {
      colorLabels?: string[];
      ratingMin?: number | null;
      ratingMax?: number | null;
    }) => {
      setPendingView("photos");
      setAlbumId(null);
      setFeatured(null);
      setSearchParams({ source: librarySource }, { replace: true });
      if ("colorLabels" in patch) setColorLabels(patch.colorLabels ?? []);
      if ("ratingMin" in patch || "ratingMax" in patch)
        setRatingRange(patch.ratingMin ?? null, patch.ratingMax ?? null);
    },
    [setAlbumId, setFeatured, setColorLabels, setRatingRange, setSearchParams],
  );

  const showAlbum = useCallback(
    (id: string) => {
      setPendingView("photos");
      setSelectedTags([]);
      setPhotoType(null);
      setFileFormats([]);
      setFeatured(null);
      setAlbumId(id);
      setSearchParams({ source: librarySource }, { replace: true });
    },
    [
      setAlbumId,
      setSelectedTags,
      setFeatured,
      setFileFormats,
      setPhotoType,
      setSearchParams,
    ],
  );

  const showAlbumBrowser = useCallback(() => {
    setPendingView("albums");
    setAlbumId(null);
    setSelectedTags([]);
    setPhotoType(null);
    setFileFormats([]);
    setFeatured(null);
    setSearchParams({ source: librarySource, view: "albums" }, { replace: true });
  }, [
    setAlbumId,
    setSelectedTags,
    setFeatured,
    setFileFormats,
    setPhotoType,
    setSearchParams,
  ]);

  const createAlbum = useCallback((e?: React.MouseEvent) => {
    e?.stopPropagation();
    setPendingView("albums");
    setAlbumId(null);
    setSelectedTags([]);
    setPhotoType(null);
    setFileFormats([]);
    setFeatured(null);
    setSearchParams(
      { source: librarySource, view: "albums", create: "1" },
      { replace: true },
    );
  }, [
    setAlbumId,
    setSelectedTags,
    setFeatured,
    setFileFormats,
    setPhotoType,
    setSearchParams,
  ]);

  const manageAlbum = useCallback(
    (id: string, tab: AlbumDetailTab) => {
      setPendingView("albums");
      setAlbumId(null);
      setSelectedTags([]);
      setPhotoType(null);
      setFileFormats([]);
      setFeatured(null);
      setSearchParams(
        { source: librarySource, view: "albums", manage: id, tab },
        { replace: true },
      );
    },
    [
      setAlbumId,
      setSelectedTags,
      setFeatured,
      setFileFormats,
      setPhotoType,
      setSearchParams,
    ],
  );

  const togglePublished = useCallback(
    async (album: Album) => {
      if (updatingAlbumId) return;
      setUpdatingAlbumId(album.id);
      try {
        const updated = await appApi().UpdateAlbum(album.id, {
          isPublished: !album.isPublished,
        }, cloudService);
        await fetchAlbums(true);
        invalidateDesktopCache(["overview"]);
        toast.success(
          t(
            updated.isPublished
              ? "admin.album_published"
              : "admin.album_unpublished",
            language,
          ),
        );
      } catch (error) {
        toast.error(errorMessage(error, t("common.error", language)));
      } finally {
        setUpdatingAlbumId(null);
      }
    },
    [cloudService, fetchAlbums, language, updatingAlbumId],
  );

  const deleteAlbum = useCallback(async () => {
    const target = deleteTarget;
    if (!target) return;
    try {
      await appApi().DeleteAlbum(target.id, cloudService);
      await fetchAlbums(true);
      invalidateDesktopCache(["overview", "photos"]);
      if (albumId === target.id) setAlbumId(null);
      if (managingAlbumId === target.id) showAlbumBrowser();
      setDeleteTarget(null);
      toast.success(t("common.deleted", language));
    } catch (error) {
      toast.error(errorMessage(error, t("common.error", language)));
    }
  }, [
    albumId,
    cloudService,
    deleteTarget,
    fetchAlbums,
    language,
    managingAlbumId,
    setAlbumId,
    showAlbumBrowser,
  ]);

  const albumMenuActions = useMemo(
    () => ({
      onOpen: showAlbum,
      onEdit: (id: string) => manageAlbum(id, "overview"),
      onManagePhotos: (id: string) => manageAlbum(id, "photos"),
      onTogglePublished: (album: Album) => void togglePublished(album),
      onDelete: setDeleteTarget,
    }),
    [manageAlbum, showAlbum, togglePublished],
  );

  // 侧栏相册的拖放：把图库里拖来的照片加入相册（单选拖一张、多选拖整批），
  // 与相册管理页「添加照片」走同一接口 AddPhotosToAlbum；只做增量添加，不动已有成员。
  const handleAlbumDrop = useCallback(
    async (album: Album, photoIds: string[]) => {
      if (photoIds.length === 0 || albumDropBusyId) return;
      setAlbumDropBusyId(album.id);
      try {
        await appApi().AddPhotosToAlbum(album.id, photoIds, cloudService);
        invalidateDesktopCache(["photos", "overview"]);
        await fetchAlbums(true);
        toast.success(t("admin.photos_added", language));
      } catch (error) {
        toast.error(errorMessage(error, t("common.error", language)));
      } finally {
        setAlbumDropBusyId(null);
      }
    },
    [albumDropBusyId, cloudService, fetchAlbums, language],
  );

  // 与本地资源库 OrganizationNavigation 的 dropHandlers 同一套协议：
  // 负载是 application/x-mo-gallery-asset-ids 里的字符串数组 JSON，
  // dragEnter/dragOver 只认这个类型，避免把系统文件拖放也当成照片加入相册。
  const albumDropHandlers = (album: Album) => ({
    onDragEnter: (event: React.DragEvent) => {
      if (!event.dataTransfer.types.includes("application/x-mo-gallery-asset-ids")) return;
      event.preventDefault();
      setAlbumDragOverId(album.id);
    },
    onDragOver: (event: React.DragEvent) => {
      if (!event.dataTransfer.types.includes("application/x-mo-gallery-asset-ids")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "link";
    },
    onDragLeave: (event: React.DragEvent) => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
      setAlbumDragOverId((current) => (current === album.id ? null : current));
    },
    onDrop: (event: React.DragEvent) => {
      setAlbumDragOverId(null);
      const raw = event.dataTransfer.getData("application/x-mo-gallery-asset-ids");
      if (!raw) return;
      event.preventDefault();
      event.stopPropagation();
      try {
        const ids = JSON.parse(raw) as unknown;
        if (Array.isArray(ids) && ids.every((id): id is string => typeof id === "string"))
          void handleAlbumDrop(album, ids);
      } catch {
        /* 忽略畸形拖拽负载 */
      }
    },
  });

  return (
    <div className="flex h-full min-h-0 bg-[color-mix(in_srgb,var(--background)_96%,var(--secondary))]">
      <aside
        className="flex w-[236px] shrink-0 flex-col overflow-hidden border-r border-border/70 bg-card/75 backdrop-blur-md py-3 shadow-[2px_0_12px_-6px_rgba(0,0,0,0.06)]"
        style={{
          width: 236,
          minWidth: 236,
          maxWidth: 236,
        }}
      >
        <ScrollArea className="min-h-0 flex-1" contentClassName="px-2 space-y-0.5">
          {/* 「全部资源」的右键菜单：管理侧栏扩展选项（胶卷）。
              左键照旧切换视图，所以这里只挂菜单，不改它的点击行为。 */}
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <LibraryNavItem
                active={
                  view === "photos" &&
                  !albumId &&
                  featured !== true &&
                  selectedTags.length === 0 &&
                  !photoType
                }
                icon={Layers}
                label={t("admin.resource_library_all_photos", language)}
                onClick={showAllPhotos}
              />
            </ContextMenuTrigger>
            <ContextMenuContent>
              <ContextMenuItem onSelect={() => setSidebarDialogOpen(true)}>
                <Settings2 size={14} />
                {t("admin.sidebar_manage", language)}
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
          {/* 精选在 MO云 模式下由站点元数据 featured 支撑，与自部署一致 */}
          <LibraryNavItem
            active={
              view === "photos" && !albumId && featured === true && !photoType
            }
            icon={Star}
            label={t("admin.featured", language)}
            onClick={showFeaturedPhotos}
          />
          {/* 胶卷在 MO云 下由站点胶卷接口支撑（photoIds 有序成员）；它是侧栏
              扩展选项，默认不启用（与本地资源库的扩展项同口径），由「全部资源」
              右键菜单 →「管理」决定是否显示与顺序（顺序来自
              useCloudLibrarySidebar），固定项永远排在前面。 */}
          {!cloudSidebarHidden.includes("filmRolls") && (
            <LibraryNavItem
              active={view === "film-rolls"}
              icon={Film}
              label={t("admin.film_rolls", language)}
              onClick={showFilmRolls}
            />
          )}
          {/* 分区线：固定项（全部资源 / 精选 / 胶片管理）与打标筛选栏（照片类型 / 标签 /
              相册 / 评分 / 颜色）是两块功能，分开之后与本地资源库「固定项 / 目录树 /
              打标筛选 / 底部功能」的分区感一致 —— 否则云端一长串分区看起来像同层级平铺。 */}
          <div className="mt-3.5 border-t border-border/70 pt-2 space-y-0.5">
          {/* 照片类型分区按能力隐藏：它依赖照片级胶片元数据，MO云 的照片暂无
              （见 store/cloud-service.ts 的能力声明）。它只包住自己这两项，
              不能顺带把下面的标签分区也包进去——标签两种云都有。 */}
          {capabilities.photoTypeFilter && (
            <>
              <LibrarySidebarSection
                open={sections.cloudPhotoType}
                onToggle={() => toggleSection("cloudPhotoType")}
                label={language === "zh" ? "照片类型" : "Photo type"}
              />
              {sections.cloudPhotoType && (
                <div>
                  <LibraryNavItem
                    active={
                      view === "photos" &&
                      !albumId &&
                      featured !== true &&
                      selectedTags.length === 0 &&
                      photoType === "digital"
                    }
                    icon={Camera}
                    label={t("admin.photos_type_digital", language)}
                    onClick={() => showPhotoType("digital")}
                  />
                  <LibraryNavItem
                    active={
                      view === "photos" &&
                      !albumId &&
                      featured !== true &&
                      selectedTags.length === 0 &&
                      photoType === "film"
                    }
                    icon={Film}
                    label={t("admin.photos_type_film", language)}
                    onClick={() => showPhotoType("film")}
                  />
                </div>
              )}
            </>
          )}

          <LibrarySidebarSection
            open={sections.cloudTags}
            onToggle={() => toggleSection("cloudTags")}
            label={language === "zh" ? "标签" : "Tags"}
            count={tags.length > 0 ? tags.length : undefined}
            onRefresh={refreshTags}
            refreshing={refreshingTags}
            refreshLabel={t("common.refresh", language)}
          />
          {sections.cloudTags && (
            <div>
              {tags.length > 0 ? (
                <div className="flex flex-wrap gap-1.5 px-1 py-1">
                  {tags.map((item) => {
                    const isSelected =
                      view === "photos" &&
                      !albumId &&
                      featured !== true &&
                      selectedTags.includes(item);
                    return (
                      <button
                        key={item}
                        type="button"
                        onClick={() => showTag(item)}
                        title={item}
                        className={cn(
                          "inline-flex h-6 max-w-full items-center gap-1 rounded-md px-2 py-0 text-xs font-normal transition-colors cursor-pointer select-none",
                          isSelected
                            ? "bg-primary text-primary-foreground font-medium shadow-xs"
                            : "bg-secondary/70 text-secondary-foreground/80 hover:bg-secondary hover:text-foreground"
                        )}
                      >
                        <span className="min-w-0 truncate">{item}</span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                !loading && (
                  <p className="px-2.5 py-1.5 text-xs text-muted-foreground/70">
                    {language === "zh" ? "暂无标签" : "No tags"}
                  </p>
                )
              )}
            </div>
          )}

          <LibrarySidebarSection
            open={sections.cloudAlbums}
            onToggle={() => toggleSection("cloudAlbums")}
            label={t("gallery.albums", language)}
            count={albums.length}
            action={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={createAlbum}
                title={t("admin.create_album", language)}
                aria-label={t("admin.create_album", language)}
                className="size-5 shrink-0 rounded text-muted-foreground/60 hover:bg-secondary hover:text-foreground"
              >
                <Plus className="size-3" />
              </Button>
            }
            onRefresh={refreshAlbums}
            refreshing={refreshingAlbums}
            refreshLabel={t("common.refresh", language)}
          />

          {sections.cloudAlbums && (
            <div>
              {/* 「浏览相册」只在真有相册时出现：账号里一张相册都没有时，它是分区内
                  唯一的一行合成项（点进去也是空页），看起来就像凭空多出来的默认项——
                  MO云 新账号最容易撞上（相册取自官网 /api/site/albums）。空列表交给
                  下面的「暂无相册 · 新建相册」接手，两种云按「有没有相册」判断，
                  不按服务分支，免得又把两端做出差异。 */}
              {sortedAlbums.length > 0 && (
                <LibraryNavItem
                  active={showingAlbumBrowser}
                  icon={FolderOpen}
                  label={t("admin.album_browse", language)}
                  count={albums.length}
                  onClick={showAlbumBrowser}
                />
              )}
              {sortedAlbums.map((album) => {
                const isSelected = view === "photos" && albumId === album.id
                const isDragOver = albumDragOverId === album.id
                return (
                  <div key={album.id} {...albumDropHandlers(album)} className="rounded-lg">
                    <AlbumContextTarget
                      album={album}
                      language={language}
                      busy={updatingAlbumId === album.id}
                      {...albumMenuActions}
                    >
                      <LibraryNavItem
                        active={isSelected}
                        icon={Folder}
                        label={album.name}
                        count={album.photoCount || 0}
                        onClick={() => showAlbum(album.id)}
                        title={album.name}
                        // 拖拽悬停高亮（与本地资源库相册/标签行一致）：压掉 active 态的浅底
                        className={
                          isDragOver
                            ? "bg-primary text-primary-foreground shadow-xs hover:bg-primary hover:text-primary-foreground"
                            : undefined
                        }
                        trailing={
                          albumDropBusyId === album.id ? (
                            <Loader2
                              size={12}
                              className="shrink-0 animate-spin text-muted-foreground"
                            />
                          ) : !album.isPublished ? (
                            <EyeOff
                              size={12}
                              className="shrink-0 text-muted-foreground/60"
                            />
                          ) : undefined
                        }
                      />
                    </AlbumContextTarget>
                  </div>
                )
              })}
              {!loading && sortedAlbums.length === 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={createAlbum}
                  className="w-full justify-start rounded-lg px-2.5 py-2 text-left text-xs font-normal text-muted-foreground/70 hover:bg-secondary/60 hover:text-foreground"
                >
                  {t("admin.no_albums", language)} ·{" "}
                  {t("admin.create_album", language)}
                </Button>
              )}
            </div>
          )}

          <LibrarySidebarSection
            open={ratingsOpen}
            onToggle={() => toggleSection("cloudRatings")}
            label={language === "zh" ? "评分" : "Ratings"}
          >
            <div className="flex items-center justify-between rounded-lg border border-border/40 bg-secondary/35 px-2.5 py-1.5">
              <div className="flex items-center gap-0.5">
                {[1, 2, 3, 4, 5].map((rating) => {
                  const active = ratingMin === rating && ratingMax === null;
                  const filled = (ratingMin ?? 0) >= rating;
                  return (
                    <Button
                      key={rating}
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      onClick={() =>
                        applySidebarFilter(
                          active
                            ? { ratingMin: null, ratingMax: null }
                            : { ratingMin: rating, ratingMax: null },
                        )
                      }
                      aria-pressed={active}
                      title={`${rating}+`}
                      aria-label={`${rating}+`}
                      className="size-5 shrink-0 rounded-sm p-0 hover:bg-transparent hover:scale-110"
                    >
                      <Star
                        size={14}
                        className={cn(
                          "transition-colors",
                          filled
                            ? "text-amber-500"
                            : "text-muted-foreground/50 hover:text-muted-foreground",
                        )}
                        fill={filled ? "currentColor" : "none"}
                      />
                    </Button>
                  );
                })}
              </div>
              <Toggle
                type="button"
                size="sm"
                pressed={ratingMin === 0 && ratingMax === 0}
                onPressedChange={() =>
                  applySidebarFilter(
                    ratingMin === 0 && ratingMax === 0
                      ? { ratingMin: null, ratingMax: null }
                      : { ratingMin: 0, ratingMax: 0 },
                  )
                }
                className="h-5 min-w-0 rounded-full bg-muted/60 px-2 text-[10px] aria-pressed:bg-primary/15 aria-pressed:text-primary"
              >
                {language === "zh" ? "未评分" : "Unrated"}
              </Toggle>
            </div>
          </LibrarySidebarSection>

          <LibrarySidebarSection
            open={colorsOpen}
            onToggle={() => toggleSection("cloudColors")}
            label={language === "zh" ? "颜色" : "Colors"}
          >
            {CLOUD_SIDEBAR_COLORS.map((color) => {
              const active = colorLabels.includes(color);
              return (
                <button
                  key={color}
                  type="button"
                  onClick={() =>
                    applySidebarFilter({ colorLabels: active ? [] : [color] })
                  }
                  aria-pressed={active}
                  className={cn(
                    "group relative flex min-h-[30px] w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs transition-all duration-150 cursor-pointer select-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                    active
                      ? "bg-primary/10 text-primary font-medium dark:bg-primary/15"
                      : "text-foreground/80 hover:bg-secondary/70 hover:text-foreground",
                  )}
                >
                  <span
                    className="size-2.5 shrink-0 rounded-full shadow-xs ring-1 ring-black/15 transition-transform group-hover:scale-110 dark:ring-white/25"
                    style={{ backgroundColor: color }}
                  />
                  <span className="min-w-0 flex-1 truncate text-left">
                    {CLOUD_COLOR_NAMES[color]?.[language] ?? color}
                  </span>
                </button>
              );
            })}
          </LibrarySidebarSection>
          </div>
        </ScrollArea>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[color-mix(in_srgb,var(--background)_94%,var(--secondary))]">
        {view === "photos" ? (
          <CloudPhotos
            selectionMode={selectionMode}
            existingPhotoIds={existingPhotoIds}
            onSelectionChange={onSelectionChange}
          />
        ) : view === "film-rolls" ? (
          <CloudFilmRolls />
        ) : createMode || managingAlbumId ? (
          <CloudAlbums
            initialAlbumId={managingAlbumId}
            initialTab={managerTab}
            createMode={createMode}
            handoffPhotoIds={handoffPhotoIds}
            onBackToBrowser={showAlbumBrowser}
            onAlbumsChanged={() => void fetchAlbums(true)}
          />
        ) : (
          <CloudAlbumsBrowser
            albums={sortedAlbums}
            loading={loading}
            language={language}
            onOpen={showAlbum}
          />
        )}
      </div>

      <SimpleDeleteDialog
        isOpen={!!deleteTarget}
        title={t("admin.delete_album", language)}
        message={
          deleteTarget
            ? t("admin.album_delete_named_confirm", language).replace(
                "{name}",
                deleteTarget.name,
              )
            : ""
        }
        onConfirm={deleteAlbum}
        onCancel={() => setDeleteTarget(null)}
        t={(key) => t(key, language)}
      />

      {sidebarDialogOpen && (
        <CloudLibrarySidebarDialog
          language={language}
          onClose={() => setSidebarDialogOpen(false)}
        />
      )}
    </div>
  );
}

interface AlbumActions {
  onOpen: (id: string) => void;
  onEdit: (id: string) => void;
  onManagePhotos: (id: string) => void;
  onTogglePublished: (album: Album) => void;
  onDelete: (album: Album) => void;
}

function AlbumContextTarget({
  album,
  language,
  busy,
  children,
  ...actions
}: AlbumActions & {
  album: Album;
  language: "zh" | "en";
  busy: boolean;
  children: React.ReactElement;
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuLabel className="max-w-56 truncate">
          {album.name}
        </ContextMenuLabel>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => actions.onOpen(album.id)}>
          <FolderOpen size={14} />
          {t("admin.open_album", language)}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => actions.onEdit(album.id)}>
          <Pencil size={14} />
          {t("admin.edit_album", language)}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => actions.onManagePhotos(album.id)}>
          <Images size={14} />
          {t("admin.manage_photos", language)}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          disabled={busy}
          onSelect={() => actions.onTogglePublished(album)}
        >
          {busy ? (
            <Loader2 size={14} className="animate-spin" />
          ) : album.isPublished ? (
            <EyeOff size={14} />
          ) : (
            <Eye size={14} />
          )}
          {t(
            album.isPublished ? "admin.unpublish_album" : "admin.publish_album",
            language,
          )}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          variant="destructive"
          onSelect={() => actions.onDelete(album)}
        >
          <Trash2 size={14} />
          {t("admin.delete_album", language)}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

function CloudAlbumsBrowser({
  albums,
  loading,
  language,
  onOpen,
}: {
  albums: Album[];
  loading: boolean;
  language: "zh" | "en";
  onOpen: (id: string) => void;
}) {
  return (
    <>
      <PageHeader title={t("gallery.albums", language)} />

      <ScrollArea className="min-h-0 flex-1 bg-[color-mix(in_srgb,var(--background)_94%,var(--secondary))]" contentClassName="p-6" orientation="both">
        {loading ? (
          <div className="grid grid-cols-2 gap-5 lg:grid-cols-3 2xl:grid-cols-5">
            {Array.from({ length: 8 }, (_, index) => (
              <div
                key={index}
                className="aspect-[4/3] animate-pulse rounded-lg border bg-card/70"
                style={{
                  borderColor:
                    "color-mix(in srgb, var(--border) 64%, transparent)",
                }}
              />
            ))}
          </div>
        ) : albums.length === 0 ? (
          <div className="flex h-full min-h-72 flex-col items-center justify-center gap-3 text-muted-foreground">
            <span className="flex size-14 items-center justify-center rounded-lg bg-muted">
              <FolderOpen size={25} />
            </span>
            <p className="text-sm">{t("admin.no_albums", language)}</p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-x-6 gap-y-8 lg:grid-cols-3 2xl:grid-cols-5">
            {albums.map((album) => (
              // 相册封面卡要按网格单元自适应宽高（内层 aspect-[4/3] + 悬浮位移）：
              // ghost 变体 + h-auto/p-0/flex-col/items-stretch 覆写掉 Button 的固定尺寸与居中，
              // 按下时用基线的同一个修饰符把 +1px 位移钉回 0，保持原来的「抬起 → 回落」手感。
              <Button
                key={album.id}
                type="button"
                variant="ghost"
                onClick={() => onOpen(album.id)}
                className="group h-auto w-full min-w-0 flex-col items-stretch gap-0 p-0 text-left outline-none transition-transform duration-200 hover:bg-transparent hover:-translate-y-px"
                title={`${album.name} · ${album.photoCount || 0} ${t("admin.photos", language)}`}
              >
                <div className="relative pt-3">
                  <span
                    className="absolute left-3 top-0 h-5 w-20 rounded-t-md border border-b-0 bg-muted transition-colors group-hover:bg-accent"
                    style={{ borderColor: "var(--border)" }}
                  />
                  <span
                    className="relative block aspect-[4/3] overflow-hidden rounded-lg rounded-tl-sm border bg-background transition"
                    style={{
                      borderColor:
                        "color-mix(in srgb, var(--border) 78%, transparent)",
                    }}
                  >
                    {album.coverUrl ? (
                      <img
                        src={resolveAssetUrl(album.coverUrl)}
                        alt=""
                        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                      />
                    ) : (
                      <span className="flex h-full flex-col items-center justify-center gap-2 text-muted-foreground">
                        <FolderOpen size={30} />
                        <span className="text-[10px]">
                          {t("admin.album_empty", language)}
                        </span>
                      </span>
                    )}
                    <span className="absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-transparent" />
                    <span className="absolute bottom-2 left-2 right-2 flex items-end justify-between gap-2 text-white">
                      <span className="truncate text-xs font-medium">
                        {album.name}
                      </span>
                      <span className="shrink-0 rounded bg-black/60 px-1.5 py-0.5 text-[9px] tabular-nums">
                        {album.photoCount || 0}
                      </span>
                    </span>
                    {!album.isPublished && (
                      <span className="absolute right-2 top-2 flex items-center gap-1 rounded bg-black/70 px-1.5 py-0.5 text-[9px] text-white">
                        <EyeOff size={9} />
                        {t("admin.draft", language)}
                      </span>
                    )}
                  </span>
                </div>
                <span className="mt-2 block min-w-0 px-1">
                  <span className="block truncate text-xs font-medium">
                    {album.name}
                  </span>
                  <span className="mt-0.5 flex items-center gap-1 truncate text-[10px] text-muted-foreground">
                    {album.location ? (
                      <>
                        <MapPin size={10} className="shrink-0" />
                        <span className="truncate">{album.location}</span>
                      </>
                    ) : (
                      <span>
                        {album.photoCount || 0} {t("admin.photos", language)}
                      </span>
                    )}
                  </span>
                </span>
              </Button>
            ))}
          </div>
        )}
      </ScrollArea>
    </>
  );
}

