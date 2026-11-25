import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Camera,
  Check,
  Cloud,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  File,
  Heart,
  ImageOff,
  Info,
  Plus,
  RefreshCw,
  Tag as TagIcon,
  Trash2,
  X,
} from "lucide-react";
import {
  resolveAssetUrl,
  reanalyzePhotoColors,
  ApiUnauthorizedError,
  type PhotoDto,
} from "@/lib/api";
import { photoAssetSrc, realPhotoUrl } from "@/lib/photo/asset-src";
import { normalizeDominantColors } from "@/lib/photo/colors";
import { CameraParameters } from "@/components/CameraParameters";
import {
  LibraryColorStrip,
  LibraryDetailsAction,
  LibraryDetailsEmpty,
  LibraryDetailsFooter,
  LibraryDetailsHeader,
  LibraryDetailsPanel,
  LibraryDetailsPreview,
  LibraryDetailsSection,
  LibraryDetailsSyncCard,
  LibraryFieldBlock,
  LibraryKvItem,
  LibraryKvList,
  LibraryMetaRow,
  LibraryMonoValue,
  LibraryQuickDots,
  LibraryQuickStars,
  LibraryQuickMark,
} from "@/components/ui/library/index";
import {
  formatDateTime,
  formatFileSize,
  formatExifGps,
  formatExifOrientation,
  LIBRARY_EMPTY_VALUE,
} from "@/components/ui/library/format";
import type { Photo } from "@/types/index";
import {UpdatePhoto} from '@/../bindings/mo-gallery-desktop/app';
import * as services from '@/types/service-models';
import { Browser } from '@wailsio/runtime';
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** 「重新分析主色」入口暂时隐藏（后端能力保留）；改回 true 即恢复按钮。 */
const SHOW_REANALYZE_COLORS = false;

/** 颜色标记色板：与本地资源库 COLOR_SWATCHES 对齐（'' 表示无标记）。 */
const COLOR_SWATCHES: Array<{ value: string; bg: string; label: string }> = [
  { value: "red", bg: "#EF4444", label: "红" },
  { value: "orange", bg: "#F97316", label: "橙" },
  { value: "yellow", bg: "#EAB308", label: "黄" },
  { value: "green", bg: "#22C55E", label: "绿" },
  { value: "blue", bg: "#3B82F6", label: "蓝" },
  { value: "purple", bg: "#A855F7", label: "紫" },
];

interface Props {
  photo: Photo | null;
  token: string | null;
  t: (key: string, params?: Record<string, string | number>) => string;
  notify: (message: string, type?: "success" | "error" | "info") => void;
  onOpenPreview: (photo: Photo) => void;
  onToggleFeatured: (id: string) => void;
  onToggleShow: (id: string) => void;
  onDelete: (photo: Photo) => void;
  onSave: (photo: PhotoDto) => void;
  onUnauthorized: () => void;
  /** 云端已有的全部标签，用于「添加标签」下拉匹配（与本地资源库标签一致） */
  tags?: string[];
  /**
   * 标签保存适配器（MO云 等非站点会话）：提供时标签增删走适配器，
   * 未提供时保持自部署 UpdatePhoto 绑定行为。保存成败的通知由适配器外层统一处理。
   */
  onSaveTags?: (photo: Photo, tags: string[]) => Promise<void>;
  /**
   * 评分 / 颜色标记保存适配器（MO云 等非站点会话）：提供时走适配器，
   * 未提供时保持自部署 UpdatePhoto 绑定行为。与 onSaveTags 同一范式。
   */
  onSaveMeta?: (photo: Photo, patch: { rating?: number; colorLabel?: string }) => Promise<void>;
  /** 提供方专属区块（MO云：外部访问/图床），渲染在「文件信息」区块内。 */
  fileInfoExtra?: ReactNode;
}

/** 「照片信息」两列网格里的一格：短字段（尺寸 / 体积 / 日期 / 存储提供商）。 */
interface MetaCard {
  key: string;
  label: string;
  value: string;
  mono?: boolean;
}

/* ─── 复制状态图标：已复制显示对勾，否则显示复制图标 ─── */

function CopyGlyph({ copied }: { copied: boolean }) {
  return copied ? (
    <Check size={10} style={{ color: "var(--primary)" }} />
  ) : (
    <Copy size={10} style={{ color: "var(--muted-foreground)" }} />
  );
}

/* ─── 主组件 ─── */

export function PhotoInfoSidebar({
  photo,
  token,
  t,
  notify,
  onOpenPreview,
  onToggleFeatured,
  onToggleShow,
  onDelete,
  onSave,
  onUnauthorized,
  tags = [],
  onSaveTags,
  onSaveMeta,
  fileInfoExtra,
}: Props) {
  const [reanalyzing, setReanalyzing] = useState(false);
  // 标签交互与本地资源库的标签一致：chip + 虚线「添加」chip 原地变输入框 + 下拉匹配
  const [addingTag, setAddingTag] = useState(false);
  const [tagQuery, setTagQuery] = useState("");
  const [tagMenuOpen, setTagMenuOpen] = useState(false);
  const [tagSaving, setTagSaving] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [shootingOpen, setShootingOpen] = useState(true);
  const [infoOpen, setInfoOpen] = useState(true);
  const [metaSaving, setMetaSaving] = useState(false);
  /* 「文件信息」独立折叠状态（存储路径 / 资源地址）。 */
  const [fileInfoOpen, setFileInfoOpen] = useState(true);
  // Provider-real URLs for desktop-plugin photos whose cloud URL is null
  // (e.g. WebDAV sources); resolved asynchronously from the source config.
  const [realThumbUrl, setRealThumbUrl] = useState<string | null>(null);
  const [realOriginalUrl, setRealOriginalUrl] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const tagInputRef = useRef<HTMLInputElement>(null);

  // 切换照片时收起添加标签的输入态，避免残留上一张的输入
  useEffect(() => {
    setAddingTag(false);
    setTagQuery("");
    setTagMenuOpen(false);
  }, [photo?.id]);

  useEffect(() => {
    let cancelled = false;
    setRealThumbUrl(null);
    setRealOriginalUrl(null);
    if (!photo || photo.url) return undefined;
    const resolveUrls = async () => {
      const [thumb, original] = await Promise.all([
        realPhotoUrl({ ...photo, path: photo.thumbPath ?? photo.path }),
        realPhotoUrl({ ...photo, thumbPath: undefined }),
      ]);
      if (cancelled) return;
      setRealThumbUrl(thumb);
      setRealOriginalUrl(original);
    };
    void resolveUrls();
    return () => {
      cancelled = true;
    };
  }, [photo]);

  const handleCopy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify(t("common.copied"), "success");
      setCopiedKey(key);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedKey(null), 1200);
    } catch (error) {
      console.error("Failed to copy text:", error);
      notify(t("common.error"), "error");
    }
  };

  /* 色卡复制：反馈由色块自身的对勾动效承担，不再弹 toast（写入失败仍提示）。 */
  const handleCopyColor = async (color: string) => {
    try {
      await navigator.clipboard.writeText(color);
    } catch (error) {
      console.error("Failed to copy color:", error);
      notify(t("common.error"), "error");
    }
  };

  const handleReanalyze = async () => {
    if (!token || !photo || reanalyzing) return;
    setReanalyzing(true);
    try {
      const updated = await reanalyzePhotoColors(token, photo.id);
      onSave(updated);
      notify(t("admin.notify_success"), "success");
    } catch (err) {
      if (err instanceof ApiUnauthorizedError) onUnauthorized();
      else
        notify(err instanceof Error ? err.message : t("common.error"), "error");
    } finally {
      setReanalyzing(false);
    }
  };

  /* ── 标签（对齐本地资源库的标签交互）──
     云端 tags 是逗号分隔的多标签字符串；增删单个标签后整体替换保存。 */

  const photoTags = useMemo(
    () =>
      photo?.tags
        ? photo.tags
            .split(",")
            .map((name) => name.trim())
            .filter(Boolean)
        : [],
    [photo?.tags],
  );

  const assignedTagSet = useMemo(
    () => new Set(photoTags.map((name) => name.toLocaleLowerCase())),
    [photoTags],
  );

  const matchingTags = useMemo(() => {
    const query = tagQuery.trim().toLocaleLowerCase();
    return tags.filter(
      (name) =>
        !assignedTagSet.has(name.toLocaleLowerCase()) &&
        (!query || name.toLocaleLowerCase().includes(query)),
    );
  }, [assignedTagSet, tags, tagQuery]);

  const saveTags = async (next: string[]) => {
    if (!photo || tagSaving) return;
    if (onSaveTags) {
      // 提供方适配器（MO云）：鉴权与状态更新由适配器负责。
      setTagSaving(true);
      try {
        await onSaveTags(photo, next);
        notify(t("admin.notify_success"), "success");
      } catch (err) {
        notify(err instanceof Error ? err.message : t("common.error"), "error");
      } finally {
        setTagSaving(false);
      }
      return;
    }
    if (!token) return;
    setTagSaving(true);
    try {
      const updated = await UpdatePhoto(
        photo.id,
        services.UpdatePhotoParams.createFrom({ tags: next.join(",") }),
      );
      onSave(updated as unknown as PhotoDto);
      notify(t("admin.notify_success"), "success");
    } catch (err) {
      if (err instanceof ApiUnauthorizedError) onUnauthorized();
      else
        notify(err instanceof Error ? err.message : t("common.error"), "error");
    } finally {
      setTagSaving(false);
    }
  };

  const saveMeta = async (patch: { rating?: number; colorLabel?: string }) => {
    if (!photo || metaSaving) return;
    if (onSaveMeta) {
      // 提供方适配器（MO云）：鉴权与状态更新由适配器负责。
      setMetaSaving(true);
      try {
        await onSaveMeta(photo, patch);
        notify(t("admin.notify_success"), "success");
      } catch (err) {
        notify(err instanceof Error ? err.message : t("common.error"), "error");
      } finally {
        setMetaSaving(false);
      }
      return;
    }
    if (!token) return;
    setMetaSaving(true);
    try {
      const updated = await UpdatePhoto(
        photo.id,
        services.UpdatePhotoParams.createFrom(patch),
      );
      onSave(updated as unknown as PhotoDto);
      notify(t("admin.notify_success"), "success");
    } catch (err) {
      if (err instanceof ApiUnauthorizedError) onUnauthorized();
      else
        notify(err instanceof Error ? err.message : t("common.error"), "error");
    } finally {
      setMetaSaving(false);
    }
  };

  const addTag = async (name?: string) => {
    if (!photo || tagSaving) return;
    const query = tagQuery.trim();
    // 优先用点选的名称；否则匹配已有标签（忽略大小写）；再否则创建新标签
    const target =
      name ||
      tags.find(
        (item) => item.toLocaleLowerCase() === query.toLocaleLowerCase(),
      ) ||
      query;
    if (!target) return;
    if (assignedTagSet.has(target.toLocaleLowerCase())) {
      setTagQuery("");
      return;
    }
    await saveTags([...photoTags, target]);
    setTagQuery("");
    setTagMenuOpen(false);
    tagInputRef.current?.focus();
  };

  if (!photo) {
    return (
      <LibraryDetailsEmpty
        icon={ImageOff}
        message={t("admin.no_photo_selected")}
      />
    );
  }

  const storagePath = photo.path ? photo.path.replace(/\/[^/]+$/, "") : "";
  const dominantColors = normalizeDominantColors(photo.dominantColors);
  const dimensionLabel =
    photo.width && photo.height ? `${photo.width} × ${photo.height}` : null;
  const cameraLabel = [photo.cameraMake, photo.cameraModel]
    .filter(Boolean)
    .join(" ");
  const cameraParameters = [
    { label: t("gallery.focal"), value: photo.focalLength },
    { label: t("gallery.aperture"), value: photo.aperture },
    { label: t("gallery.shutter"), value: photo.shutterSpeed },
    { label: t("gallery.iso"), value: photo.iso ? `ISO ${photo.iso}` : null },
  ].filter((parameter): parameter is { label: string; value: string } =>
    Boolean(parameter.value),
  );
  const exifDetails = [
    { label: t("gallery.gps"), value: formatExifGps(photo.gps) },
    { label: t("gallery.exif_orientation"), value: formatExifOrientation(photo.orientation) },
    { label: t("gallery.software"), value: photo.software?.trim() },
  ].filter((detail): detail is { label: string; value: string } => Boolean(detail.value));
  const hasExif = Boolean(
    cameraLabel || photo.lensModel || cameraParameters.length > 0 || exifDetails.length > 0,
  );
  const fileSizeLabel = photo.size ? formatFileSize(photo.size) : null;
  /* MO云 照片：网格就是直接拿 `photo.url`（开着云照片直链时是对象存储公开地址，
     否则是本机会话隔离通道 `/__mo-cloud/...`）当 <img> 的 src 渲染的。「文件信息」
     直接展示这个图片源地址即可；对外分享走的公开链接由下方「外部访问」卡片承载。 */
  const isCloudChannel = photo.originFlag === "mo-cloud";
  const fileSourceUrl = isCloudChannel
    ? resolveAssetUrl(photo.url || photo.thumbnailUrl || "")
    : "";
  /* 基本信息：尺寸 / 大小 / 时间 / 存储提供方（短字段，两列卡片网格） */
  const basicCards = [
    {
      key: "dimensions",
      label: t("gallery.dimensions"),
      value: dimensionLabel,
      mono: true,
    },
    { key: "size", label: t("admin.file_size"), value: fileSizeLabel },
    {
      key: "captured",
      label: t("admin.captured_on"),
      value: formatDateTime(photo.takenAt),
    },
    {
      key: "uploaded",
      label: t("gallery.timeline_uploaded"),
      value: formatDateTime(photo.createdAt),
    },
    {
      key: "provider",
      label: t("admin.provider"),
      value: (photo.storageProvider || LIBRARY_EMPTY_VALUE).toUpperCase(),
    },
  ].filter((item): item is MetaCard => Boolean(item.value));
  const copyableUrls = [
    {
      label: t("admin.thumbnail_url"),
      key: "thumb",
      // Desktop-plugin sources without a web URL show the provider's real
      // address (e.g. the WebDAV URL) so the user knows where the file lives.
      value: photo.thumbnailUrl
        ? resolveAssetUrl(photo.thumbnailUrl)
        : realThumbUrl || "",
    },
    {
      label: t("admin.original_url"),
      key: "original",
      value: photo.url ? resolveAssetUrl(photo.url) : realOriginalUrl || "",
    },
  ];

  return (
    <LibraryDetailsPanel>
      {/* ── 顶部合并卡片：预览图 + 标题 + 标记工具条 ── */}
      <LibraryDetailsHeader
        preview={
          /*
            预览图不加角标：成像方式与尺寸/体积在下方「照片信息」里已经有了，
            压在图上属于重复信息，也让云端与本地信息栏的预览图表现保持一致。
          */
          <>
          <LibraryDetailsPreview
            onOpen={() => onOpenPreview(photo)}
            title={photo.title || t("admin.untitled_photo")}
            className="aspect-[3/2]"
          >
            <img
              src={photoAssetSrc(photo)}
              alt={photo.title || ""}
              // 完整比例显示（contain）：与本地资源库信息栏一致，不裁切填充。
              className="h-full w-full object-contain"
            />
          </LibraryDetailsPreview>

          {/* 色卡：紧贴预览图下方的独立一行（外层不加底色 / 边框 / 圆角，直接落在信息栏背景上），
              原先埋在「照片信息」折叠区底部 */}
          {dominantColors.length > 0 && (
            <div className="mt-1.5 flex items-center gap-2">
              <LibraryColorStrip
                colors={dominantColors}
                onSelect={(color) => void handleCopyColor(color)}
              />
              {SHOW_REANALYZE_COLORS && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={reanalyzing}
                onClick={handleReanalyze}
                title={t("admin.re_analyze")}
                className="h-auto shrink-0 gap-1 rounded px-1 py-0.5 text-[10px] font-normal text-muted-foreground hover:bg-secondary"
              >
                <RefreshCw
                  size={10}
                  className={reanalyzing ? "animate-spin" : ""}
                />
                {t("admin.re_analyze")}
              </Button>
              )}
            </div>
          )}
          </>
        }
        title={
          <div>
            {/* 标题行：文件名占左侧单行显示（超长省略，悬停看全名），可见性开关（显示/隐藏在画廊）贴齐行尾 */}
            <div className="flex items-start gap-1.5">
              <h2
                className="min-w-0 flex-1 truncate text-sm font-semibold leading-snug"
                title={photo.title || t("admin.untitled_photo")}
                style={{ color: "var(--foreground)" }}
              >
                {photo.title || t("admin.untitled_photo")}
              </h2>
              {/* 上提 4px：按钮 28px 比标题行盒（19.25px）高，视觉上与首行文字居中对齐 */}
              <div className="-mt-1">
                <LibraryQuickMark
                  icon={photo.showFlag ? Eye : EyeOff}
                  filled={false}
                  danger
                  active={!photo.showFlag}
                  title={
                    photo.showFlag
                      ? t("admin.hide_in_gallery")
                      : t("admin.show_in_gallery")
                  }
                  onClick={() => onToggleShow(photo.id)}
                />
              </div>
            </div>
            {/* 资源 id（UUID）不再展示：它只对调试有意义，挂在标题下方既占位又容易被误当文件名。
                资源地址/存储路径仍可在下方「文件信息」里复制。 */}

            {/* 标签（对齐本地资源库的标签交互）/ 胶卷 pill（云端专属元数据） */}
            <div className="relative mt-2 w-full">
              <div className="flex flex-wrap items-center gap-1.5">
                {photoTags.map((name) => (
                  <span
                    key={name}
                    className="group/cat inline-flex max-w-full items-center gap-1.5 rounded-md border border-border/50 bg-secondary/60 px-2 py-0.5 text-[11px] transition-colors hover:bg-secondary/80"
                  >
                    <TagIcon
                      size={10}
                      className="shrink-0 text-primary"
                    />
                    <span
                      className="min-w-0 max-w-[120px] truncate text-foreground/90"
                    >
                      {name}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={tagSaving}
                      aria-label={`${t("admin.remove")} ${name}`}
                      onClick={() =>
                        void saveTags(
                          photoTags.filter((item) => item !== name),
                        )
                      }
                      className="size-3.5 shrink-0 rounded p-0 text-destructive opacity-0 hover:bg-destructive/15 group-hover/cat:opacity-100 disabled:opacity-50"
                    >
                      <X size={8} />
                    </Button>
                  </span>
                ))}

                {/* 添加入口：默认虚线 chip，点击原地变成 chip 大小的内联输入框 */}
                {addingTag ? (
                  <Input
                    ref={tagInputRef}
                    autoFocus
                    value={tagQuery}
                    disabled={tagSaving}
                    onFocus={() => setTagMenuOpen(true)}
                    onChange={(event) => {
                      setTagQuery(event.target.value);
                      setTagMenuOpen(true);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void addTag();
                      }
                      if (event.key === "Escape") {
                        event.preventDefault();
                        setTagQuery("");
                        setTagMenuOpen(false);
                        setAddingTag(false);
                      }
                    }}
                    onBlur={() => {
                      /* 失焦时已输入则提交，否则直接收回 chip */
                      if (tagQuery.trim()) void addTag();
                      else {
                        setTagMenuOpen(false);
                        setAddingTag(false);
                      }
                    }}
                    placeholder={t("admin.tag_add_placeholder")}
                    className="h-[22px] w-32 rounded-md border-border/80 bg-background/50 px-2 text-[11px] focus-visible:border-primary focus-visible:ring-0 md:text-[11px]"
                  />
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={tagSaving}
                    title={t("admin.tag")}
                    aria-label={t("admin.tag")}
                    onClick={() => setAddingTag(true)}
                    className="h-[22px] gap-1 rounded-md border border-dashed border-border/70 px-2 text-[11px] font-normal text-muted-foreground hover:bg-secondary/70 hover:text-foreground"
                  >
                    <Plus size={10} />
                    {t("admin.add")}
                  </Button>
                )}

                {photo.filmRollName && (
                  <span
                    className="inline-flex items-center gap-1 rounded-md border border-border/50 bg-secondary/40 px-2 py-0.5 text-[11px] text-muted-foreground"
                  >
                    <span className="max-w-[120px] truncate">
                      {photo.filmRollName}
                    </span>
                  </span>
                )}
              </div>

              {/* 添加标签下拉：匹配已有标签 + 输入内容不存在时创建 */}
              {addingTag &&
                tagMenuOpen &&
                (matchingTags.length > 0 || tagQuery.trim()) && (
                  <div
                    className="absolute inset-x-0 top-full z-20 mt-1 max-h-44 overflow-y-auto rounded-lg border p-1 shadow-lg"
                    style={{
                      borderColor: "var(--border)",
                      backgroundColor: "var(--popover)",
                    }}
                  >
                    {matchingTags.map((name) => (
                      <Button
                        key={name}
                        type="button"
                        variant="ghost"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => void addTag(name)}
                        className="h-auto w-full justify-start gap-2 rounded px-2.5 py-1.5 text-left text-[11px] font-normal hover:bg-secondary"
                      >
                        <TagIcon
                          size={11}
                          className="shrink-0"
                          style={{ color: "var(--muted-foreground)" }}
                        />
                        <span className="truncate">{name}</span>
                      </Button>
                    ))}
                    {tagQuery.trim() &&
                      !tags.some(
                        (item) =>
                          item.toLocaleLowerCase() ===
                          tagQuery.trim().toLocaleLowerCase(),
                      ) && (
                        <Button
                          type="button"
                          variant="ghost"
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => void addTag()}
                          className="h-auto w-full justify-start gap-2 rounded px-2.5 py-1.5 text-left text-[11px] font-medium text-primary hover:bg-secondary"
                        >
                          <Plus size={11} />
                          {t("admin.tag_create", {
                            name: tagQuery.trim(),
                          })}
                        </Button>
                      )}
                  </div>
                )}
            </div>
          </div>
        }
        marks={
          /* 快捷标记行（参考稿 .quick 骨架，与本地资源库一致）：
             精选 ♥ → 评分 ★×5 → 颜色圆点。可见性开关已上移到标题行行尾。 */
          <div className="flex items-center gap-1">
            <LibraryQuickMark
              icon={Heart}
              active={photo.isFeatured}
              title={
                photo.isFeatured
                  ? t("admin.notify_featured_removed")
                  : t("admin.notify_featured_added")
              }
              onClick={() => onToggleFeatured(photo.id)}
            />
            <LibraryQuickStars
              value={photo.rating ?? 0}
              label="评分"
              onChange={(v) => void saveMeta({ rating: v })}
            />
            <LibraryQuickDots
              colors={COLOR_SWATCHES}
              value={photo.colorLabel ?? ""}
              label="颜色标记"
              onChange={(v) => void saveMeta({ colorLabel: v })}
            />
          </div>
        }
      />

      {/* ── 云端同步状态卡片：存储方 + 等宽路径 ──
          MO云 照片不展示：卡片上的「提供方 · 已同步到云端 + 路径」对 MO云 既重复又无意义
          （提供方一目了然，路径是会话隔离的本地资源通道），因此只对自部署云端保留。 */}
      {!isCloudChannel && (
        <LibraryDetailsSyncCard
          ok
          icon={Cloud}
          title={`${(photo.storageProvider || LIBRARY_EMPTY_VALUE).toUpperCase()} · ${t("admin.cloud_synced")}`}
          subtitle={storagePath || LIBRARY_EMPTY_VALUE}
        />
      )}

      {/* ── 基本信息：尺寸 / 大小 / 时间 / 存储提供方（两列卡片网格） ── */}
      <LibraryDetailsSection
        label={t("admin.basic_info")}
        icon={Info}
        open={infoOpen}
        onToggle={() => setInfoOpen((v) => !v)}
      >
        <div className="grid grid-cols-2 gap-2">
          {basicCards.map((item) => (
            <LibraryMetaRow
              key={item.key}
              label={item.label}
              value={item.value}
              mono={item.mono}
              card
            />
          ))}
        </div>
      </LibraryDetailsSection>

      {/* ── 照片信息：色彩分析（点击复制色值 + 重新分析）＋ 拍摄参数 ── */}
      <LibraryDetailsSection
        label={t("admin.photo_info")}
        icon={Camera}
        open={shootingOpen}
        onToggle={() => setShootingOpen((v) => !v)}
      >
        {/* 拍摄参数（有 EXIF 才显示，两列卡片网格）。
            主色卡已移到预览图下方独立成块，本区只留参数。 */}
        {hasExif && (
          <div>
            <CameraParameters
              cameraLabel={t("admin.camera")}
              cameraValue={cameraLabel}
              lensLabel={t("admin.lens")}
              lensValue={photo.lensModel}
              parameters={cameraParameters}
              details={exifDetails}
            />
          </div>
        )}
        {!hasExif && (
          <p className="mt-3 text-[10px] italic" style={{ color: "var(--muted-foreground)" }}>
            {t("gallery.no_exif")}
          </p>
        )}
      </LibraryDetailsSection>

      {/* ── 文件信息：存储路径 + 资源地址（整宽展示）＋ 提供方专属区块 ── */}
      <LibraryDetailsSection
        label={t("admin.file_info")}
        icon={File}
        open={fileInfoOpen}
        onToggle={() => setFileInfoOpen((v) => !v)}
      >
        {isCloudChannel ? (
          /* MO云：网格直接以图片源地址渲染，「文件信息」一行「左 key 右 value」展示即可，不换行。 */
          <LibraryKvList className="mt-1">
            <LibraryKvItem
              label={t("admin.file_source_url")}
              value={fileSourceUrl || t("admin.not_available")}
              mono
              action={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={!fileSourceUrl}
                  onClick={() => fileSourceUrl && handleCopy(fileSourceUrl, "source")}
                  title={t("admin.copy_link")}
                  className="rounded p-0.5 text-muted-foreground hover:bg-secondary"
                >
                  <CopyGlyph copied={copiedKey === "source"} />
                </Button>
              }
            />
          </LibraryKvList>
        ) : (
          <>
            {/* 存储路径 */}
            <LibraryFieldBlock
              label={t("admin.path_prefix")}
              action={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={!storagePath}
                  onClick={() => handleCopy(storagePath, "path")}
                  title={t("admin.copy_link")}
                  className="rounded p-0.5 text-muted-foreground hover:bg-secondary"
                >
                  <CopyGlyph copied={copiedKey === "path"} />
                </Button>
              }
            >
              <LibraryMonoValue value={storagePath} />
            </LibraryFieldBlock>

            {/* 资源地址 */}
            {copyableUrls.map((item) => (
              <LibraryFieldBlock
                key={item.key}
                label={item.label}
                action={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    disabled={!item.value}
                    onClick={() => item.value && handleCopy(item.value, item.key)}
                    title={t("admin.copy_link")}
                    className="rounded p-0.5 text-muted-foreground hover:bg-secondary"
                  >
                    <CopyGlyph copied={copiedKey === item.key} />
                  </Button>
                }
              >
                <LibraryMonoValue value={item.value || t("admin.not_available")} />
              </LibraryFieldBlock>
            ))}
          </>
        )}

        {/* 提供方专属区块（MO云：外部访问开关，开启后显示公开链接） */}
        {fileInfoExtra}
      </LibraryDetailsSection>

      {/* ── 操作区（常驻贴底，参考稿：查看原图 + 删除） ── */}
      <LibraryDetailsFooter>
        <div className="grid grid-cols-2 gap-2">
          <LibraryDetailsAction
            icon={ExternalLink}
            label={t("admin.view_original")}
            disabled={!photo.url && !realOriginalUrl}
            onClick={() => {
              const src = photo.url ? resolveAssetUrl(photo.url) : realOriginalUrl || ""
              if (src) Browser.OpenURL(src);
            }}
          />
          <LibraryDetailsAction
            icon={Trash2}
            label={t("admin.delete")}
            onClick={() => onDelete(photo)}
            destructive
          />
        </div>
      </LibraryDetailsFooter>
    </LibraryDetailsPanel>
  );
}
