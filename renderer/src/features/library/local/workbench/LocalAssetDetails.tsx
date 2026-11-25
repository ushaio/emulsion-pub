import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Camera,
  Check,
  Copy,
  Download,
  ExternalLink,
  EyeOff,
  File,
  FileText,
  Film,
  Folder,
  FolderInput,
  Heart,
  ImageOff,
  Info,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ScanFace,
  Scissors,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { generateAssetDescription } from "@/features/library/local/ai-describe";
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
  LibraryMonoValue,
  LibraryMetaRow,
  LibraryQuickDots,
  LibraryQuickMark,
  LibraryQuickStars,
  LibrarySavingHint,
} from "@/components/ui/library/index";
import { CloudIcon, CloudOffIcon } from "@/components/icons/CloudIcons";
import { CameraParameters } from "@/components/CameraParameters";
import { formatExifCoordinates, formatExifOrientation } from "@/components/ui/library/format";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { usePanelHeight } from "@/components/ui/ResizeHandle";
import { usePreferences } from "@/store/preferences";
import { cn } from "@/lib/utils";
import { formatTimecode, isPhotoAsset, isPlayableAsset, isVideoAsset } from "@/features/library/local/types";
import { AssetPeopleSection } from "@/features/library/local/people/AssetPeopleSection";

/** 「重新分析主色」入口暂时隐藏（后端能力保留）；改回 true 即恢复按钮。 */
const SHOW_REANALYZE_COLORS = false;

/* 底部「描述 + 操作」区的可拖拽高度范围：下限刚好容纳单行描述 + 一行按钮（拖动前的观感），
   默认值多留出两行描述的空间，上限让描述框能显示十行左右，同时不至于把上方信息区挤没。 */
const DETAILS_FOOTER_MIN_HEIGHT = 104;
const DETAILS_FOOTER_DEFAULT_HEIGHT = 132;
const DETAILS_FOOTER_MAX_HEIGHT = 420;
import type { LocalAsset, LocalAssetClip, LocalCollection, LocalTag } from "@/features/library/local/types";
import type { LocalLibraryCopy } from "@/features/library/local/copy";
import { useAssetClips, useClipExport } from "./useAssetClips";
import { localLibraryApi } from "@/features/library/local/api";
import { generateAssetTags } from "@/features/library/local/ai-tags";
import { toast } from "sonner";

interface Props {
  asset: LocalAsset | null;
  copy: LocalLibraryCopy;
  /** 资源库根目录（绝对路径），用于复制完整路径。 */
  rootPath: string;
  saving: boolean;
  maintenanceBusy: boolean;
  tags: LocalTag[];
  collections: LocalCollection[];
  organizationBusy: boolean;
  onSave: (
    assetId: string,
    patch: Pick<
      LocalAsset,
      "displayTitle" | "notes" | "rating" | "colorLabel" | "isFavorite"
    >,
  ) => Promise<void>;
  onPreview: (asset: LocalAsset) => void;
  onOpenSystem: (asset: LocalAsset) => void;
  onMove: (asset: LocalAsset) => void;
  onDelete: (asset: LocalAsset) => void;
  onRestore: (asset: LocalAsset) => void;
  onRetryPreview: (asset: LocalAsset) => void;
  onRecheckMissing: (asset: LocalAsset) => void;
  onRemoveMissing: (asset: LocalAsset) => void;
  onSetTags: (assetId: string, tagIds: string[]) => Promise<void>;
  onCreateTag: (name: string) => Promise<LocalTag | undefined>;
  onSetCollections: (assetId: string, collectionIds: string[]) => Promise<void>;
  /** 从信息栏发起上传（打开上传设置弹窗）。 */
  onUpload: (asset: LocalAsset) => void;
  /** 在播放器中播放资产的某个片段。 */
  onPlayClip?: (asset: LocalAsset, clip: LocalAssetClip) => void;
  /** 主色重新分析完成后回写面板（避免整表刷新）。 */
  onColorsUpdated?: (assetId: string, colors: string[]) => void;
}

import {
  COLOR_SWATCHES,
  formatAperture,
  formatBytes,
  formatDate,
  formatExposure,
  formatFocalLength,
  TAG_PREVIEW_COUNT,
} from "@/features/library/local/workbench/details/format";
import { CloudInfoDialog } from "@/features/library/local/workbench/details/CloudInfoDialog";

/* ─── 主组件 ─── */

export function LocalAssetDetails(props: Props) {
  return (
    <LocalAssetDetailsContent key={props.asset?.id ?? "none"} {...props} />
  );
}

function LocalAssetDetailsContent({
  asset,
  copy,
  rootPath,
  saving,
  maintenanceBusy,
  tags,
  collections,
  organizationBusy,
  onSave,
  onPreview,
  onOpenSystem,
  onMove,
  onDelete,
  onRestore,
  onRetryPreview,
  onRecheckMissing,
  onRemoveMissing,
  onSetTags,
  onCreateTag,
  onSetCollections,
  onUpload,
  onPlayClip,
  onColorsUpdated,
}: Props) {
  const [title, setTitle] = useState(asset?.displayTitle || "");
  const [notes, setNotes] = useState(asset?.notes || "");
  const [rating, setRating] = useState(asset?.rating || 0);
  const [color, setColor] = useState(asset?.colorLabel || "");
  const [favorite, setFavorite] = useState(Boolean(asset?.isFavorite));
  const [editingTitle, setEditingTitle] = useState(false);
  const [tagQuery, setTagQuery] = useState("");
  const [tagMenuOpen, setTagMenuOpen] = useState(false);
  const [tagsExpanded, setTagsExpanded] = useState(true);
  /* 标签录入与云端分类同构：默认收起，点加号才展开输入框 */
  const [addingTag, setAddingTag] = useState(false);
  const [organizationOpen, setOrganizationOpen] = useState(true);
  const [shootingOpen, setShootingOpen] = useState(true);
  const [fileInfoOpen, setFileInfoOpen] = useState(true);
  /* 「文件信息」是独立区块，需要自己的折叠状态（此前与拍摄区块共用一个开关）。 */
  const [pathInfoOpen, setPathInfoOpen] = useState(true);
  /* AI 生成描述：进行中 + 内联提示（成功/失败） */
  const [describing, setDescribing] = useState(false);
  const [descriptionNotice, setDescriptionNotice] = useState<{
    tone: "ok" | "error";
    text: string;
  }>();
  const [cloudInfoOpen, setCloudInfoOpen] = useState(false);
  const [clipsOpen, setClipsOpen] = useState(true);
  const [pathCopied, setPathCopied] = useState(false);
  const [assignedTagIds, setAssignedTagIds] = useState<string[]>(
    () => asset?.tags.map((tag) => tag.id) || [],
  );
  /* AI 自动标签（实验性）：进行中 / 建议列表 / 建议浮层开关 */
  const [tagSuggesting, setTagSuggesting] = useState(false);
  const [tagSuggestions, setTagSuggestions] = useState<
    { name: string; existing: boolean }[]
  >([]);
  const [tagSuggestOpen, setTagSuggestOpen] = useState(false);
  const notesEditorRef = useRef<HTMLDivElement>(null);
  const notesInputRef = useRef<HTMLTextAreaElement>(null);
  const tagInputRef = useRef<HTMLInputElement>(null);

  /* 外部写入的回显：快捷键打星、多选批量等路径会直接更新 store 里的当前素材，
     而星级/色标/收藏这三个即时控件是本地 state，只在切换素材（外层 key）时初始化，
     同一素材上的外部值变化必须跟随回显，否则按键已生效但面板纹丝不动。
     标题/描述是文本编辑区，刻意不同步——外部刷新不能打掉正在输入的内容。 */
  useEffect(() => {
    setRating(asset?.rating || 0);
    setColor(asset?.colorLabel || "");
    setFavorite(Boolean(asset?.isFavorite));
  }, [asset?.id, asset?.rating, asset?.colorLabel, asset?.isFavorite]);

  const isPlayable = Boolean(asset && isPlayableAsset(asset));
  const clipsState = useAssetClips(isPlayable && asset ? asset.id : undefined);
  const clipExport = useClipExport({
    started: copy.clips.exportStarted,
    completed: copy.clips.exportCompleted,
    failed: copy.clips.exportFailed,
    cancelled: copy.clips.exportCancelled,
    ffmpegMissingBody: copy.clips.ffmpegMissingBody,
  });

  const savePatch = useCallback(
    (
      overrides: Partial<
        Pick<
          LocalAsset,
          "displayTitle" | "notes" | "rating" | "colorLabel" | "isFavorite"
        >
      > = {},
    ) => {
      if (!asset) return Promise.resolve();
      return onSave(asset.id, {
        displayTitle: title,
        notes,
        rating,
        colorLabel: color,
        isFavorite: favorite,
        ...overrides,
      });
    },
    [asset, color, favorite, notes, onSave, rating, title],
  );

  /* 标题：原位编辑，Enter/失焦保存，Esc 取消 */
  const commitTitle = useCallback(() => {
    setEditingTitle(false);
    if (!asset) return;
    const unchanged = title === (asset.displayTitle || "")
      || (!asset.displayTitle && title === asset.fileName);
    if (unchanged) return;
    void savePatch({ displayTitle: title });
  }, [asset, savePatch, title]);

  /* 描述是常驻单行输入框：Enter / 失焦保存，Shift+Enter 换行，Esc 还原 */
  const commitNotes = useCallback(() => {
    if (!asset || notes === (asset.notes || "")) return;
    void savePatch({ notes });
  }, [asset, notes, savePatch]);

  /* AI 生成描述：读当前资产图片 → 视觉模型 → 写回描述并直接保存 */
  const handleDescribe = useCallback(async () => {
    if (!asset || describing) return;
    setDescribing(true);
    setDescriptionNotice(undefined);
    try {
      const text = await generateAssetDescription(asset);
      setNotes(text);
      await savePatch({ notes: text });
      setDescriptionNotice({ tone: "ok", text: copy.aiDescribeDone });
    } catch (error) {
      setDescriptionNotice({
        tone: "error",
        text:
          error instanceof Error && error.message
            ? error.message
            : copy.aiDescribeFailed,
      });
    } finally {
      setDescribing(false);
    }
  }, [asset, copy.aiDescribeDone, copy.aiDescribeFailed, describing, savePatch]);

  /* 描述输入框固定单行高度：不再随内容自适应撑高，超出行高时内部滚动。 */
  /* 底部「描述 + 操作」区高度可拖动，描述框跟着这块区域一起变高，能显示多行。 */
  const footerHeight = usePreferences((s) => s.libraryDetailsFooterHeight);
  const setFooterHeight = usePreferences((s) => s.setLibraryDetailsFooterHeight);
  const footerResize = usePanelHeight({
    stored: footerHeight,
    commit: setFooterHeight,
    min: DETAILS_FOOTER_MIN_HEIGHT,
    max: DETAILS_FOOTER_MAX_HEIGHT,
  });

  const assignedTags = useMemo(() => {
    const source = new Map(
      [...tags, ...(asset?.tags || [])].map((tag) => [tag.id, tag]),
    );
    return assignedTagIds.flatMap((id) =>
      source.get(id) ? [source.get(id)!] : [],
    );
  }, [asset?.tags, assignedTagIds, tags]);

  const matchingTags = useMemo(() => {
    const query = tagQuery.trim().toLocaleLowerCase();
    return tags
      .filter(
        (tag) =>
          !assignedTagIds.includes(tag.id) &&
          (!query || tag.name.toLocaleLowerCase().includes(query)),
      )
      .slice(0, 8);
  }, [assignedTagIds, tagQuery, tags]);

  const updateTags = async (nextIds: string[]) => {
    if (!asset) return;
    setAssignedTagIds(nextIds);
    await onSetTags(asset.id, nextIds);
  };

  const addTag = async (tag?: LocalTag) => {
    const name = tagQuery.trim();
    const selected =
      tag ||
      tags.find(
        (item) => item.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
      ) ||
      (name ? await onCreateTag(name) : undefined);
    if (!selected || assignedTagIds.includes(selected.id)) return;
    await updateTags([...assignedTagIds, selected.id]);
    setTagQuery("");
    setTagMenuOpen(false);
    tagInputRef.current?.focus();
  };

  /* AI 自动标签（实验性）：让看图模型自由生成标签（不再限定候选词表），再把结果和
     库里已有标签做一次命中匹配——对得上的直接复用已有标签，避免建同义重复标签。
     只生成建议，用户点选后才真正落库。 */
  const suggestTags = async () => {
    if (!asset || tagSuggesting) return;
    if (!isPhotoAsset(asset)) return;
    setAddingTag(false);
    setTagMenuOpen(false);
    setTagSuggestOpen(true);
    setTagSuggesting(true);
    setTagSuggestions([]);
    try {
      const assignedNames = new Set(
        assignedTags.map((tag) => tag.name.trim().toLocaleLowerCase()),
      );
      const existingByName = new Map(
        tags.map((tag) => [tag.name.trim().toLocaleLowerCase(), tag]),
      );
      const names = await generateAssetTags(
        asset,
        tags.map((tag) => tag.name),
      );
      const seen = new Set<string>();
      const next: { name: string; existing: boolean }[] = [];
      for (const raw of names) {
        const name = raw.trim();
        const key = name.toLocaleLowerCase();
        if (!name || seen.has(key) || assignedNames.has(key)) continue;
        seen.add(key);
        next.push({ name, existing: existingByName.has(key) });
        if (next.length >= 8) break;
      }
      setTagSuggestions(next);
    } catch (error) {
      setTagSuggestOpen(false);
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : copy.aiSuggestTagsFailed,
      );
    } finally {
      setTagSuggesting(false);
    }
  };

  /* 采纳一条建议：库里有同名标签就复用，没有就新建，然后挂到当前素材上。 */
  const applyTagSuggestion = async (name: string) => {
    if (!asset) return;
    const lower = name.toLocaleLowerCase();
    const selected =
      tags.find((tag) => tag.name.toLocaleLowerCase() === lower) ||
      (await onCreateTag(name));
    if (!selected) return;
    if (!assignedTagIds.includes(selected.id)) {
      await updateTags([...assignedTagIds, selected.id]);
    }
    setTagSuggestions((prev) =>
      prev.filter((item) => item.name.toLocaleLowerCase() !== lower),
    );
  };

  const toggleCollection = async (collectionId: string) => {
    if (!asset) return;
    const currentIds = asset.collections.map((c) => c.id);
    const nextIds = currentIds.includes(collectionId)
      ? currentIds.filter((id) => id !== collectionId)
      : [...currentIds, collectionId];
    await onSetCollections(asset.id, nextIds);
  };

  const copyPath = async () => {
    if (!asset) return;
    /* 复制完整路径：根目录 + 相对路径，分隔符跟随根目录风格 */
    const sep = rootPath.includes("\\") ? "\\" : "/";
    const base = rootPath.replace(/[\\/]+$/, "");
    const fullPath = `${base}${sep}${asset.relativePath.replace(/[\\/]+/g, sep)}`;
    try {
      await navigator.clipboard.writeText(fullPath);
      setPathCopied(true);
      setTimeout(() => setPathCopied(false), 1500);
    } catch {
      /* 剪贴板不可用时静默失败 */
    }
  };

  /* 主色卡重分析：与云端信息栏同一套交互（按钮 + 图标旋转 + 结果回写）。 */
  const [reanalyzing, setReanalyzing] = useState(false);
  const [colorNotice, setColorNotice] = useState<
    { tone: "ok" | "error"; text: string } | undefined
  >(undefined);

  const reanalyzeColors = async () => {
    if (!asset || reanalyzing) return;
    setReanalyzing(true);
    setColorNotice(undefined);
    try {
      const colors = await localLibraryApi.reanalyzeAssetColors(asset.id);
      onColorsUpdated?.(asset.id, colors);
      setColorNotice({ tone: "ok", text: copy.reanalyzed });
    } catch (error) {
      setColorNotice({
        tone: "error",
        text:
          error instanceof Error && error.message
            ? error.message
            : copy.reanalyzeFailed,
      });
    } finally {
      setReanalyzing(false);
    }
  };

  /* 点色块只复制色值，不额外渲染任何提示行（保持信息栏紧凑）；
     复制反馈由色卡自身弹出的对勾动效承担（见 LibraryColorStrip）。 */
  const copyColorValue = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      /* 剪贴板不可用时静默失败 */
    }
  };

  /* 人脸重分析：交互与主色卡重分析一致（按钮 + 禁用态 + 内联结果），区别是结果
     落在「人物」区块上，所以用一个 token 去触发它重新拉取。 */
  const [reanalyzingFaces, setReanalyzingFaces] = useState(false);
  const [faceNotice, setFaceNotice] = useState<
    { tone: "ok" | "error"; text: string } | undefined
  >(undefined);
  const [peopleReloadToken, setPeopleReloadToken] = useState(0);

  const reanalyzeFaces = async () => {
    if (!asset || reanalyzingFaces) return;
    setReanalyzingFaces(true);
    setFaceNotice(undefined);
    try {
      const faces = await localLibraryApi.reanalyzeAssetFaces(asset.id);
      setPeopleReloadToken((token) => token + 1);
      setFaceNotice({
        tone: "ok",
        text: faces > 0 ? copy.reanalyzeFacesDone : copy.reanalyzeFacesNone,
      });
    } catch (error) {
      setFaceNotice({
        tone: "error",
        text:
          error instanceof Error && error.message
            ? error.message
            : copy.reanalyzeFacesFailed,
      });
    } finally {
      setReanalyzingFaces(false);
    }
  };

  if (!asset) {
    return (
      <LibraryDetailsEmpty
        icon={ImageOff}
        message={copy.noSelection}
        data-local-library-guide="details"
      />
    );
  }

  const previewPending =
    asset.previewStatus === "pending" || asset.previewStatus === "generating";
  const unavailable = asset.previewStatus === "unavailable";
  const missing = asset.availability === "missing";
  const trashed = asset.availability === "trashed";
  const isPhoto = isPhotoAsset(asset);
  const exif = asset.exif;
  const cameraLabel = [exif?.cameraMake, exif?.cameraModel]
    .filter(Boolean)
    .join(" ");
  /* 拍摄参数卡（复用云端同款 CameraParameters：焦距/光圈/快门/ISO）。
     ISO 从原来的 kv 行移到这里，两侧参数集因此完全一致。 */
  const exposureCards = (
    [
      {
        label: copy.filterFocalLength,
        value: formatFocalLength(exif?.focalLengthMm),
      },
      { label: copy.filterAperture, value: formatAperture(exif?.aperture) },
      {
        label: copy.filterExposure,
        value: formatExposure(exif?.shutterSeconds),
      },
      { label: "ISO", value: exif?.iso ? `ISO ${exif.iso}` : null },
    ] as Array<{ label: string; value: string | null }>
  ).filter((parameter): parameter is { label: string; value: string } =>
    Boolean(parameter.value),
  );
  const exifDetails = [
    { label: copy.gps, value: formatExifCoordinates(exif?.latitude, exif?.longitude) },
    // 本地方向 1 也用于无 EXIF 的默认值，不能据此判断原图存在方向标签。
    { label: copy.exifOrientation, value: asset.orientation === 1 ? null : formatExifOrientation(asset.orientation) },
  ].filter((detail): detail is typeof detail & { value: string } => Boolean(detail.value));
  const hasExif =
    isPhoto &&
    Boolean(
      cameraLabel ||
        exif?.lensModel ||
        exif?.iso ||
        exposureCards.length > 0 || exifDetails.length > 0,
    );
  const dimensionLabel =
    asset.width && asset.height ? `${asset.width} × ${asset.height}` : null;
  const uploaded = asset.uploadStatus === "uploaded" || asset.isUploaded;
  const visibleTags = tagsExpanded
    ? assignedTags
    : assignedTags.slice(0, TAG_PREVIEW_COUNT);
  const hiddenTagCount = assignedTags.length - visibleTags.length;
  const hasCustomTitle = Boolean(title) && title !== asset.fileName;

  /* ── 基本信息：尺寸 / 大小 / 时间 / 存储提供方，两列卡片网格（对齐云端） ── */
  const basicInfoCards = (
    [
      {
        key: "dimensions",
        label: copy.dimensions,
        value: dimensionLabel,
        mono: true,
      },
      {
        key: "format",
        label: copy.format,
        value: asset.format.toUpperCase(),
        mono: true,
      },
      {
        key: "size",
        label: copy.fileSize,
        value: asset.byteSize > 0 ? formatBytes(asset.byteSize) : null,
      },
      {
        key: "captured",
        label: copy.captured,
        value: isPhoto && asset.capturedAt ? formatDate(asset.capturedAt) : null,
      },
      // 上传时间：仅已上传到云端的照片展示（与存储提供方同一显隐条件）。
      {
        key: "uploaded",
        label: copy.uploadedAt,
        value:
          isPhoto && uploaded && asset.cloudLinkedAt
            ? formatDate(asset.cloudLinkedAt)
            : null,
      },
      {
        key: "provider",
        label: copy.provider,
        value:
          isPhoto && uploaded && asset.cloudStoragePluginId
            ? asset.cloudStoragePluginId.toUpperCase()
            : null,
      },
      {
        key: "modified",
        label: copy.modified,
        value: formatDate(asset.modifiedAtNs),
      },
    ] as Array<{ key: string; label: string; value: string | null; mono?: boolean }>
  ).filter((item): item is { key: string; label: string; value: string; mono?: boolean } =>
    Boolean(item.value),
  );

  /* ── 合并卡片第一段：预览图 + 异常状态提示 ── */
  /* 只有本地库里的可用图片能重分析人脸：视频、失联与回收站里的资产交给后端只会
     报错，不如不给入口。预览图还没生成不影响——后端解码的是原文件。 */
  const canReanalyzeFaces = isPhoto && !missing && !trashed;

  const previewSegment = (
    <>
      {/* 预览图与人脸按钮共用一个 relative 容器：放大角标画在 LibraryDetailsPreview
          内部的 <button> 里，人脸按钮不能嵌进去（button 套 button 是非法嵌套），
          只能做兄弟节点，两者靠外层这个 group 一起做 hover 显隐。 */}
      <div className="group relative">
        <LibraryDetailsPreview
          onOpen={() => onPreview(asset)}
          disabled={previewPending || missing || trashed}
          title={copy.preview}
          className="aspect-[3/2]"
        >
          {asset.previewStatus === "ready" && isPhoto ? (
            // 完整比例显示（contain）：信息栏预览不裁切填充，比例不符时的留白落在容器灰底上。
            <img
              src={asset.previewUrl}
              alt=""
              className="h-full w-full object-contain"
            />
          ) : asset.previewStatus === "ready" && isVideoAsset(asset) ? (
            // 视频缩略图来自前端截帧上传的 poster，走 thumbnail 请求路径。
            <img
              src={asset.thumbnailUrl}
              alt=""
              className="h-full w-full object-contain"
            />
          ) : previewPending && isPhoto ? (
            <div
              className="flex flex-col items-center gap-2.5"
              style={{ color: "var(--muted-foreground)" }}
            >
              <Loader2 size={22} className="animate-spin" />
              <span className="text-[10px]">{copy.generatingPreview}</span>
            </div>
          ) : isVideoAsset(asset) ? (
            <span
              className="flex flex-col items-center gap-2"
              style={{ color: "var(--muted-foreground)" }}
            >
              <Film size={28} strokeWidth={1.2} />
              <span className="text-[10px] font-bold uppercase tracking-widest">
                {asset.format}
              </span>
              {asset.durationMs ? (
                <span className="font-mono text-[10px]">
                  {formatTimecode(asset.durationMs)}
                </span>
              ) : null}
            </span>
          ) : isPhoto ? (
            <ImageOff
              size={26}
              strokeWidth={1.2}
              style={{ color: "var(--muted-foreground)" }}
            />
          ) : (
            <span
              className="flex flex-col items-center gap-2"
              style={{ color: "var(--muted-foreground)" }}
            >
              <FileText size={28} strokeWidth={1.2} />
              <span className="text-[10px] font-bold uppercase tracking-widest">
                {asset.format}
              </span>
            </span>
          )}
        </LibraryDetailsPreview>

        {canReanalyzeFaces && (
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            disabled={reanalyzingFaces}
            onClick={() => void reanalyzeFaces()}
            title={copy.reanalyzeFaces}
            aria-label={copy.reanalyzeFaces}
            className={cn(
              "absolute bottom-2 right-10 transition-opacity group-hover:opacity-100 disabled:cursor-wait",
              reanalyzingFaces ? "opacity-100" : "opacity-0",
            )}
          >
            <ScanFace size={12} />
          </Button>
        )}
      </div>

      {faceNotice && (
        <p
          className="mt-1.5 text-[10px] leading-4"
          style={{
            color: faceNotice.tone === "ok" ? "var(--muted-foreground)" : "var(--destructive)",
          }}
        >
          {faceNotice.text}
        </p>
      )}

      {/* 色卡：紧贴预览图下方的独立一行（外层不加底色 / 边框 / 圆角，直接落在信息栏背景上），
          不再随「照片信息」折叠区隐藏 —— 点色块复制色值 + 重新分析 ── */}
      {isPhoto && asset.dominantColors && asset.dominantColors.length > 0 && (
        <div className="mt-1.5 flex items-center gap-2">
          <LibraryColorStrip
            colors={asset.dominantColors}
            onSelect={(color) => void copyColorValue(color)}
          />
          {SHOW_REANALYZE_COLORS && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={reanalyzing || missing || trashed}
            onClick={() => void reanalyzeColors()}
            title={copy.reanalyzeColors}
            className="h-auto shrink-0 gap-1 rounded px-1 py-0.5 text-[10px] text-muted-foreground hover:bg-secondary disabled:cursor-wait"
          >
            <RefreshCw
              className={reanalyzing ? "size-2.5 animate-spin" : "size-2.5"}
            />
            {copy.reanalyzeColors}
          </Button>
          )}
        </div>
      )}
      {colorNotice && (
        <p
          className="mt-1.5 text-[10px] leading-4"
          style={{
            color: colorNotice.tone === "ok" ? "var(--muted-foreground)" : "var(--destructive)",
          }}
        >
          {colorNotice.text}
        </p>
      )}

      {/* 异常状态提示（仅异常时出现） */}
      {missing && (
        <div
          className="mt-2.5 flex items-start gap-2 rounded-lg border px-3 py-2.5 text-[10px] leading-relaxed"
          style={{
            borderColor: "color-mix(in srgb, var(--destructive) 30%, transparent)",
            backgroundColor: "color-mix(in srgb, var(--destructive) 8%, transparent)",
            color: "var(--destructive)",
          }}
        >
          <Info size={11} className="mt-0.5 shrink-0" />
          <span>{copy.missingHint}</span>
        </div>
      )}
      {trashed && asset.trashEntryKind === "folder" && (
        <div
          className="mt-2.5 rounded-lg border px-3 py-2.5 text-[10px] leading-relaxed"
          style={{
            borderColor: "color-mix(in srgb, var(--destructive) 30%, transparent)",
            backgroundColor: "color-mix(in srgb, var(--destructive) 8%, transparent)",
            color: "var(--destructive)",
          }}
        >
          {copy.folderBatchHint}
        </div>
      )}
      {!missing && unavailable && isPhoto && (
        <div
          className="mt-2.5 space-y-1 rounded-lg px-3 py-2.5 text-[10px] leading-relaxed"
          style={{
            backgroundColor: "var(--secondary)",
            color: "var(--muted-foreground)",
          }}
        >
          <p
            className="flex items-center gap-1.5 font-medium"
            style={{ color: "var(--foreground)" }}
          >
            <EyeOff size={11} />
            {copy.unavailablePreview}
          </p>
          {asset.previewError && (
            <p className="line-clamp-3 break-words pl-5">
              {copy.previewFailureReason}: {asset.previewError}
            </p>
          )}
        </div>
      )}
    </>
  );

  /* ── 合并卡片第二段：标题原位编辑 ── */
  const titleSegment = (
    <div>
      {editingTitle ? (
        <Input
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={asset.fileName}
          className="h-auto rounded-md border-primary bg-input py-1.5 text-sm font-semibold"
          style={{ color: "var(--foreground)" }}
          onBlur={commitTitle}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commitTitle();
            }
            if (e.key === "Escape") {
              e.preventDefault();
              setTitle(asset.displayTitle || "");
              setEditingTitle(false);
            }
          }}
        />
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            // 无自定义标题时，把原文件名带进编辑框，而不是从空白开始
            setTitle((current) => current || asset.fileName);
            setEditingTitle(true);
          }}
          title={title ? `${copy.titleField}: ${title}` : copy.titleField}
          className="group h-auto w-full items-start justify-start gap-1.5 rounded px-0 py-0 text-left hover:bg-transparent"
        >
          <h2
            className="min-w-0 flex-1 truncate text-sm font-semibold leading-snug"
            title={title || asset.fileName}
            style={{ color: "var(--foreground)" }}
          >
            {title || asset.fileName}
          </h2>
          <Pencil
            className="mt-1 size-[11px] shrink-0 opacity-0 transition-opacity group-hover:opacity-100"
            style={{ color: "var(--muted-foreground)" }}
          />
        </Button>
      )}
      {/* 文件名副标题：仅当自定义标题存在且不同于文件名时显示 */}
      {hasCustomTitle && !editingTitle && (
        <p
          className="mt-1 truncate text-[10px]"
          style={{ color: "var(--muted-foreground)" }}
          title={asset.fileName}
        >
          {asset.fileName}
        </p>
      )}

      {/* ── 标签：与云端分类同一套交互 ──
          有标签显示 chip，无标签显示虚线「添加」chip（参考稿 .tagrow .chip.add）；
          点击后原地变成 chip 大小的内联输入框，回车确认、Esc 取消。 */}
      <div className="relative mt-2">
        <div className="flex flex-wrap items-center gap-1.5">
            {visibleTags.map((tag) => (
              <span
                key={tag.id}
                className="group/chip inline-flex max-w-full items-center gap-1.5 rounded-md border border-border/50 bg-secondary/60 px-2 py-0.5 text-[11px] transition-colors hover:bg-secondary/80"
              >
                <span
                  className="size-1.5 shrink-0 rounded-full"
                  style={{
                    backgroundColor: tag.color || "var(--muted-foreground)",
                  }}
                />
                <span className="min-w-0 max-w-[120px] truncate text-foreground/90">{tag.name}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={organizationBusy}
                  aria-label={`${copy.remove} ${tag.name}`}
                  onClick={() =>
                    void updateTags(
                      assignedTagIds.filter((id) => id !== tag.id),
                    )
                  }
                  className="size-3.5 shrink-0 rounded p-0 text-destructive opacity-0 hover:bg-destructive/15 group-hover/chip:opacity-100"
                >
                  <X className="size-2" />
                </Button>
              </span>
            ))}
            {hiddenTagCount > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => setTagsExpanded(!tagsExpanded)}
                className="h-[22px] rounded-md border border-border/60 px-2 text-[10px] text-muted-foreground hover:bg-secondary"
              >
                {tagsExpanded ? copy.collapse : `+${hiddenTagCount}`}
              </Button>
            )}
            {/* 添加入口：默认是虚线 chip（参考稿 .chip.add），点击原地变输入框 */}
            {addingTag ? (
              <Input
                ref={tagInputRef}
                autoFocus
                value={tagQuery}
                disabled={organizationBusy}
                onFocus={() => setTagMenuOpen(true)}
                onChange={(e) => {
                  setTagQuery(e.target.value);
                  setTagMenuOpen(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void addTag();
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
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
                placeholder={copy.tagInputPlaceholder}
                className="h-[22px] w-32 rounded-md border-border/80 bg-background/50 px-2 text-[11px] focus-visible:border-primary focus-visible:ring-0 md:text-[11px]"
              />
            ) : (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={organizationBusy}
                title={copy.tags}
                aria-label={copy.tags}
                onClick={() => setAddingTag(true)}
                className="h-[22px] gap-1 rounded-md border-dashed border-border/70 px-2 text-[11px] font-normal text-muted-foreground hover:bg-secondary/70 hover:text-foreground"
              >
                <Plus size={10} />
                {copy.add}
              </Button>
            )}
            {isPhoto && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={organizationBusy || tagSuggesting}
                title={copy.aiSuggestTags}
                aria-label={copy.aiSuggestTags}
                onClick={() => void suggestTags()}
                className="size-[22px] shrink-0 rounded-md text-muted-foreground hover:bg-secondary/70 hover:text-foreground"
              >
                {tagSuggesting ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <Sparkles className="size-3" />
                )}
              </Button>
            )}
          </div>

        {addingTag && tagMenuOpen && (matchingTags.length > 0 || tagQuery.trim()) && (
          <div
            className="absolute inset-x-0 top-full z-20 mt-1 max-h-44 overflow-y-auto rounded-lg border p-1 shadow-lg"
            style={{
              borderColor: "var(--border)",
              backgroundColor: "var(--popover)",
            }}
          >
            {matchingTags.map((tag) => (
              <Button
                key={tag.id}
                type="button"
                variant="ghost"
                size="sm"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void addTag(tag)}
                className="h-auto w-full justify-start gap-2 rounded px-2.5 py-1.5 text-left text-[11px] hover:bg-secondary"
              >
                <span
                  className="size-2 rounded-full"
                  style={{
                    backgroundColor: tag.color || "var(--muted-foreground)",
                  }}
                />
                <span className="truncate">{tag.name}</span>
              </Button>
            ))}
            {tagQuery.trim() &&
              !tags.some(
                (tag) =>
                  tag.name.toLocaleLowerCase() ===
                  tagQuery.trim().toLocaleLowerCase(),
              ) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void addTag()}
                  className="h-auto w-full justify-start gap-2 rounded px-2.5 py-1.5 text-left text-[11px] font-medium text-primary hover:bg-secondary"
                >
                  <Plus className="size-3" />
                  {copy.createTagFromInput.replace("{name}", tagQuery.trim())}
                </Button>
              )}
          </div>
        )}

        {tagSuggestOpen && (
          <div
            className="absolute inset-x-0 top-full z-20 mt-1 rounded-lg border p-1.5 shadow-lg"
            style={{
              borderColor: "var(--border)",
              backgroundColor: "var(--popover)",
            }}
          >
            <div className="mb-1 flex items-center justify-between px-1">
              <span
                className="text-[10px]"
                style={{ color: "var(--muted-foreground)" }}
              >
                {copy.aiSuggestTags}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={copy.cancelAction}
                onClick={() => setTagSuggestOpen(false)}
                className="size-4 rounded p-0 text-muted-foreground hover:bg-secondary"
              >
                <X className="size-3" />
              </Button>
            </div>
            {tagSuggesting ? (
              <div
                className="flex items-center gap-1.5 px-1 py-1.5 text-[11px]"
                style={{ color: "var(--muted-foreground)" }}
              >
                <Loader2 className="size-3 animate-spin" />
                {copy.aiSuggestingTags}
              </div>
            ) : tagSuggestions.length === 0 ? (
              <div
                className="px-1 py-1.5 text-[11px]"
                style={{ color: "var(--muted-foreground)" }}
              >
                {copy.aiSuggestTagsEmpty}
              </div>
            ) : (
              <>
                <div
                  className="mb-1 px-1 text-[10px]"
                  style={{ color: "var(--muted-foreground)" }}
                >
                  {copy.aiSuggestTagsHint}
                </div>
                <div className="flex flex-wrap gap-1">
                  {tagSuggestions.map((suggestion) => (
                    <Button
                      key={suggestion.name}
                      type="button"
                      variant="ghost"
                      size="sm"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => void applyTagSuggestion(suggestion.name)}
                      className="h-auto gap-1 rounded-md border border-border/60 px-2 py-0.5 text-[11px] hover:bg-secondary"
                    >
                      <Plus className="size-2.5" />
                      {suggestion.name}
                      {suggestion.existing && (
                        <span className="text-[9px] font-normal text-muted-foreground">
                          {copy.aiSuggestTagExisting}
                        </span>
                      )}
                    </Button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );

  /* ── 合并卡片第三段：快捷标记行（参考稿 .quick 骨架：收藏 ♥ → 评分 ★ → 颜色圆点 → 弹性空隙） ── */
  const marksSegment = (
    <div className="flex items-center gap-1">
      <LibraryQuickMark
        icon={Heart}
        active={favorite}
        title={favorite ? copy.unmarkFavorite : copy.markFavorite}
        onClick={() => {
          const next = !favorite;
          setFavorite(next);
          void savePatch({ isFavorite: next });
        }}
      />
      {/* 评分星与颜色标记对任意文件开放（照片 / 视频 / 音频 / 其他），不再只限照片。 */}
      <LibraryQuickStars
        value={rating}
        label={copy.rating}
        onChange={(next) => {
          setRating(next);
          void savePatch({ rating: next });
        }}
      />
      <LibraryQuickDots
        colors={COLOR_SWATCHES.map((swatch) => ({
          value: swatch.value,
          bg: swatch.bg,
          label: swatch.nameKey ? copy[swatch.nameKey] : swatch.label,
        }))}
        value={color}
        label={copy.color}
        onChange={(next) => {
          setColor(next);
          void savePatch({ colorLabel: next });
        }}
      />
      <span className="flex-1" />
    </div>
  );

  /* ── 合并卡片补充段：视频/音频的片段列表 ── */
  const clipsSegment = isPlayable && asset && !missing && !trashed && (
    <LibraryDetailsSection
      label={copy.clips.sectionTitle}
      icon={Scissors}
      open={clipsOpen}
      onToggle={() => setClipsOpen((v) => !v)}
      count={clipsState.clips.length}
    >
      <div className="space-y-1">
        {clipsState.loading && (
          <div className="flex items-center justify-center gap-2 py-3 text-[10px]" style={{ color: "var(--muted-foreground)" }}>
            <Loader2 size={12} className="animate-spin" />
          </div>
        )}
        {!clipsState.loading && clipsState.clips.length === 0 && (
          <div className="px-1 py-2 text-[10px] leading-4" style={{ color: "var(--muted-foreground)" }}>
            {copy.clips.sectionEmpty}
            <div>{copy.clips.sectionHint}</div>
          </div>
        )}
        {clipsState.clips.map((clip) => {
          const exporting = clipExport.exportingClipId === clip.id
          return (
            <div
              key={clip.id}
              className="flex items-center gap-2 rounded-md border px-2.5 py-2"
              style={{ borderColor: "var(--border)" }}
            >
              <div className="min-w-0 flex-1">
                <div className="truncate text-[11px] font-medium" title={clip.title}>
                  {clip.title || formatTimecode(clip.startMs)}
                </div>
                <div className="font-mono text-[10px] tabular-nums" style={{ color: "var(--muted-foreground)" }}>
                  {formatTimecode(clip.startMs)} – {formatTimecode(clip.endMs)}
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                title={copy.clips.play}
                onClick={() => onPlayClip?.(asset, clip)}
                className="shrink-0 text-muted-foreground hover:bg-secondary"
              >
                <Play size={12} />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                disabled={!clipExport.ffmpegAvailable || exporting}
                title={!clipExport.ffmpegAvailable ? copy.clips.exportDisabledHint : copy.clips.export}
                onClick={() => void clipExport.exportClip(clip.id)}
                className="shrink-0 text-muted-foreground hover:bg-secondary disabled:cursor-not-allowed"
              >
                {exporting ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                title={copy.clips.deleteClip}
                onClick={() => void clipsState.deleteClip(clip.id)}
                className="shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
              >
                <Trash2 size={12} />
              </Button>
            </div>
          )
        })}
        {(clipsState.error || clipExport.exportMessage) && (
          <div className="px-1 py-1.5 text-[10px] leading-4" style={{ color: "var(--destructive)" }}>
            {clipsState.error || clipExport.exportMessage}
          </div>
        )}
      </div>
    </LibraryDetailsSection>
  );

  return (
    <LibraryDetailsPanel data-local-library-guide="details">
      {/* ── 顶部合并卡片：预览图 + 标题 + 标记工具条 ── */}
      <LibraryDetailsHeader
        preview={previewSegment}
        title={titleSegment}
        marks={marksSegment}
      />

      {/* ── 视频/音频片段列表 ── */}
      {clipsSegment}

      {/* ── 云端同步状态卡片（参考稿 .sync 区块）：
          已上传 → 主色图标方块 + 云端路径 + 查看云端信息按钮；
          未上传 → 中性方块 + 本机提示 + 立即上传按钮。仅照片可上传。 ── */}
      {isPhoto &&
        (uploaded ? (
          <LibraryDetailsSyncCard
            ok
            icon={CloudIcon}
            title={copy.uploadedToCloud}
            subtitle={asset.cloudPath || asset.cloudPhotoId}
            trailing={
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                onClick={() => setCloudInfoOpen(true)}
                title={copy.cloudDetails}
                aria-label={copy.cloudDetails}
                className="shrink-0 text-muted-foreground hover:bg-secondary"
              >
                <ExternalLink size={13} />
              </Button>
            }
          />
        ) : (
          <LibraryDetailsSyncCard
            icon={CloudOffIcon}
            title={copy.filterNotUploaded}
            subtitle={copy.notUploadedHint.replace(
              "{size}",
              asset.byteSize > 0 ? formatBytes(asset.byteSize) : "",
            )}
            trailing={
              <Button
                type="button"
                size="sm"
                disabled={missing || trashed}
                onClick={() => onUpload(asset)}
                title={copy.uploadNow}
                className="shrink-0 gap-1.5 px-2.5 text-[11px] font-medium"
              >
                <Upload size={12} />
                {copy.uploadNow}
              </Button>
            }
          />
        ))}

      {/* ── 基本信息：尺寸 / 大小 / 时间 / 存储提供方（两列卡片网格） ── */}
      <LibraryDetailsSection
        label={copy.basicInfo}
        icon={Info}
        open={fileInfoOpen}
        onToggle={() => setFileInfoOpen((v) => !v)}
      >
        <div className="grid grid-cols-2 gap-2">
          {basicInfoCards.map((item) => (
            <LibraryMetaRow
              key={item.key}
              card
              label={item.label}
              value={item.value}
              mono={item.mono}
            />
          ))}
        </div>
      </LibraryDetailsSection>

      {/* ── 拍摄参数（照片专用）：设备 / 镜头 / 曝光 / GPS / 方向；
          视频、音频与其他文件不展示（它们没有 EXIF）。 ── */}
      {isPhoto && (
        <LibraryDetailsSection
          label={copy.shootingInfo}
          icon={Camera}
          open={shootingOpen}
          onToggle={() => setShootingOpen((v) => !v)}
        >
          {/* 拍摄参数：复用云端同款组件（设备卡 + 参数网格）。
              主色卡已移到预览图下方独立成块，本区只留参数。 */}
          {hasExif && (
            <div>
              <CameraParameters
                cameraLabel={copy.camera}
                cameraValue={cameraLabel}
                lensLabel={copy.lens}
                lensValue={exif?.lensModel}
                parameters={exposureCards}
                details={exifDetails}
              />
            </div>
          )}

          {!hasExif && (
              <p
                className="mt-3 text-[10px] italic"
                style={{ color: "var(--muted-foreground)" }}
              >
                {copy.noExif}
              </p>
            )}
        </LibraryDetailsSection>
      )}

      {/* ── 文件信息：资源库路径（格式已并入基本信息） ── */}
      <LibraryDetailsSection
        label={copy.fileInfo}
        icon={File}
        open={pathInfoOpen}
        onToggle={() => setPathInfoOpen((v) => !v)}
      >
        <LibraryFieldBlock
            label={copy.originalPath}
            action={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={() => void copyPath()}
                title={pathCopied ? copy.copied : copy.copyPath}
                aria-label={copy.copyPath}
                className={cn(
                  "size-5 shrink-0 rounded p-0 hover:bg-secondary",
                  pathCopied ? "text-primary" : "text-muted-foreground",
                )}
              >
                {pathCopied ? <Check size={10} /> : <Copy size={10} />}
              </Button>
            }
        >
          <LibraryMonoValue value={asset.relativePath} />
        </LibraryFieldBlock>
      </LibraryDetailsSection>

      {/* ── 标签与集合 ── */}
      <LibraryDetailsSection
        label={copy.collections}
        icon={Folder}
        open={organizationOpen}
        onToggle={() => setOrganizationOpen((v) => !v)}
        count={asset.collections.length}
      >
        <div className="space-y-4">
          {/* 集合勾选列表（标签已移到标题下方，与云端分类同构） */}
          <div>
            {collections.length === 0 ? (
              <p
                className="text-[10px] italic"
                style={{ color: "var(--muted-foreground)" }}
              >
                {copy.noCollections}
              </p>
            ) : (
              <div className="custom-scrollbar max-h-36 space-y-0.5 overflow-y-auto">
                {collections.map((collection) => {
                  const checked = asset.collections.some(
                    (item) => item.id === collection.id,
                  );
                  return (
                    <div
                      key={collection.id}
                      onClick={() => {
                        if (!organizationBusy) void toggleCollection(collection.id);
                      }}
                      className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-[11px] transition-colors hover:bg-secondary"
                    >
                      {/* 原来整行是一个 <label>；Radix Checkbox 不是原生控件，
                          点击行文本时手动转给 Checkbox，点方框自身则停止冒泡避免翻转两次。 */}
                      <Checkbox
                        disabled={organizationBusy}
                        checked={checked}
                        onClick={(event) => event.stopPropagation()}
                        onCheckedChange={() => void toggleCollection(collection.id)}
                      />
                      <span
                        className="min-w-0 flex-1 truncate"
                        style={{
                          color: checked
                            ? "var(--foreground)"
                            : "var(--muted-foreground)",
                        }}
                      >
                        {collection.name}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </LibraryDetailsSection>

      {/* ── 人物（这张照片里出现的分组；没有分析过整块不渲染） ── */}
      <AssetPeopleSection assetId={asset.id} reloadToken={peopleReloadToken} />

      {/* ── 操作区（参考稿 .ins-foot：粘性贴底，常驻不折叠） ── */}
      <LibraryDetailsFooter
        resize={{
          height: footerResize.height,
          min: DETAILS_FOOTER_MIN_HEIGHT,
          max: DETAILS_FOOTER_MAX_HEIGHT,
          defaultHeight: DETAILS_FOOTER_DEFAULT_HEIGHT,
          label: copy.resizeDetailsFooter,
          onPreview: footerResize.onPreview,
          onCommit: footerResize.onCommit,
        }}
      >
        {/* ── 描述：占满底部区剩余高度（拖动顶边可拉高以显示多行）；AI 生成按钮嵌在框内右侧 ── */}
        <div ref={notesEditorRef} className="mb-2 flex min-h-0 flex-1 flex-col">
          <div className="relative min-h-0 flex-1">
            {/* `Textarea` 基类带 `field-sizing-content`，tailwind-merge 不认这个属性组，
                两个类会同时留在 DOM 上、谁生效取决于产物里的 CSS 顺序。所以用行内样式
                钉死 `fixed`，让框高完全由外层可拖动区域决定。 */}
            <Textarea
              ref={notesInputRef}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              onBlur={commitNotes}
              rows={1}
              placeholder={copy.description}
              style={{ fieldSizing: "fixed" }}
              className="size-full min-h-8 resize-none overflow-y-auto bg-input/80 py-1.5 pl-2.5 pr-8 text-[11px] leading-relaxed"
              onKeyDown={(e) => {
                /* Enter 保存；Shift+Enter 插入换行（框高随底部区高度，多行内容内部滚动）。 */
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  commitNotes();
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  setNotes(asset.notes || "");
                }
              }}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={() => void handleDescribe()}
              disabled={describing || !asset}
              title={copy.aiDescribe}
              aria-label={copy.aiDescribe}
              className="absolute right-1.5 top-1.5 size-5 rounded p-0 text-primary hover:bg-secondary"
            >
              {describing ? (
                <Loader2 size={11} className="animate-spin" />
              ) : (
                <Sparkles size={11} />
              )}
            </Button>
          </div>
          {saving && <LibrarySavingHint label={copy.autoSaving} />}
          {descriptionNotice && (
            <p
              className="mt-1.5 text-[10px] leading-4"
              style={{
                color:
                  descriptionNotice.tone === "ok"
                    ? "var(--muted-foreground)"
                    : "var(--destructive)",
              }}
            >
              {descriptionNotice.text}
            </p>
          )}
        </div>
        {missing ? (
          <div className="flex w-full shrink-0 flex-col gap-2">
            <LibraryDetailsAction
              icon={RefreshCw}
              label={copy.recheckMissing}
              onClick={() => onRecheckMissing(asset)}
              disabled={maintenanceBusy}
              loading={maintenanceBusy}
            />
            <LibraryDetailsAction
              icon={Trash2}
              label={copy.removeMissingRecord}
              onClick={() => onRemoveMissing(asset)}
              disabled={maintenanceBusy}
              destructive
            />
          </div>
        ) : trashed ? (
          <div className="flex w-full shrink-0 flex-col gap-2">
            <LibraryDetailsAction
              icon={RotateCcw}
              label={copy.restoreTrashedAsset}
              onClick={() => onRestore(asset)}
              primary
            />
            <LibraryDetailsAction
              icon={Trash2}
              label={copy.permanentTrashedAsset}
              onClick={() => onDelete(asset)}
              destructive
            />
          </div>
        ) : (
          <div className="flex w-full shrink-0 flex-col gap-2">
            {asset.availability === "active" && unavailable && isPhoto && (
              <LibraryDetailsAction
                icon={RefreshCw}
                label={copy.retryPreview}
                onClick={() => onRetryPreview(asset)}
                disabled={maintenanceBusy}
                loading={maintenanceBusy}
              />
            )}
            <div className="flex items-center gap-1.5">
              <div className="min-w-0 flex-1">
                <LibraryDetailsAction
                  compact
                  icon={ExternalLink}
                  label={copy.openSystem}
                  onClick={() => onOpenSystem(asset)}
                />
              </div>
              <div className="min-w-0 flex-1">
                <LibraryDetailsAction
                  compact
                  icon={FolderInput}
                  label={copy.moveAssetsToFolder}
                  onClick={() => onMove(asset)}
                />
              </div>
              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={() => onDelete(asset)}
                title={copy.delete}
                aria-label={copy.delete}
                className="h-[34px] w-9 shrink-0 border-destructive/35 text-destructive hover:bg-destructive/10"
              >
                <Trash2 size={13} />
              </Button>
            </div>
          </div>
        )}
      </LibraryDetailsFooter>

      {/* ── 云端照片信息弹窗 ── */}
      {cloudInfoOpen && (
        <CloudInfoDialog
          copy={copy}
          asset={asset}
          onClose={() => setCloudInfoOpen(false)}
        />
      )}
    </LibraryDetailsPanel>
  );
}
