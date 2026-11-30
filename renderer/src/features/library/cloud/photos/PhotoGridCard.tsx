import { memo } from "react";
import { EyeOff, Film, Loader2, Star } from "lucide-react";
import { photoAssetSrc } from "@/lib/photo/asset-src";
import {
  formatLibraryCardSize,
  libraryJustifiedTileStyle,
  LIBRARY_MASONRY_MARGIN,
  LibraryCardBadge,
  LibraryCardCaption,
  LibraryCardCaptionBelow,
  LibraryCardFavorite,
  LibraryCardFilmFrame,
  LibraryCardFocusRing,
  LibraryCardMediaStack,
  libraryCardShellClassName,
  libraryThumbnailClassName,
  libraryTileStyle,
} from "@/components/ui/library/index";
import { PhotoContextTarget } from "./PhotoContextTarget";
import { Thumb } from "./Thumb";
import { photoAspectRatio } from "./helpers";
import type { PhotoCardProps } from "./types";

/** 颜色标记角标色值：与本地资源库 COLOR_SWATCHES 对齐。 */
const COLOR_SWATCH_DOTS: Record<string, string> = {
  red: "#EF4444",
  orange: "#F97316",
  yellow: "#EAB308",
  green: "#22C55E",
  blue: "#3B82F6",
  purple: "#A855F7",
};

// memo 化的网格卡片：选择/搜索输入/加载更多等页面状态变化时，
// 只有 props 变化的卡片重渲染，而不是全部已加载的几百张。
// 卡片外观为设计稿（desktop/.ui/desktop-library-ui.html）的方形瓦片：
// 全出血图片 + 悬停底部文件名浮层 + 右上角状态角标。
export const PhotoGridCard = memo(function PhotoGridCard({
  photo,
  isSelected,
  isFocused,
  isDeleting,
  language,
  viewMode,
  captionBelow,
  corners,
  onCardClick,
  onCardDoubleClick,
  onContextOpen,
  onShowInfo,
  onToggleSelect,
  onToggleFeatured,
  onToggleShow,
  onRequestDelete,
  onDownloadToLocal,
  onDownloadToFolder,
  dragIds,
}: PhotoCardProps) {
  const masonry = viewMode === "masonry";
  const fit = viewMode === "fit";
  // 与瀑布流的分列/占位同源（见 helpers.photoAspectRatio）
  const ratio = photoAspectRatio(photo);
  // 完整比例（设计稿 .just）：高度固定为 tile，宽度随图片比例，行内两端对齐；
  // 瀑布流：列内块，高度随图片比例；裁切：方形瓦片。
  // tile 取自 CSS 变量（不接收 prop）：缩放滑杆每帧改尺寸时卡片样式不该跟着变，
  // 否则 memo 失效、每张卡都会重渲染（详见 components/ui/library/zoom.ts）。
  const shellClass = masonry
    ? "inline-block w-full align-top"
    : fit
      ? "inline-block align-top"
      : "aspect-square w-full";
  const shellStyle = masonry
    ? { aspectRatio: ratio, marginBottom: LIBRARY_MASONRY_MARGIN }
    : fit
      ? libraryJustifiedTileStyle(ratio)
      : undefined;

  return (
    <PhotoContextTarget
      photo={photo}
      isSelected={isSelected}
      isDeleting={isDeleting}
      language={language}
      onCardDoubleClick={onCardDoubleClick}
      onContextOpen={onContextOpen}
      onShowInfo={onShowInfo}
      onToggleSelect={onToggleSelect}
      onToggleFeatured={onToggleFeatured}
      onToggleShow={onToggleShow}
      onRequestDelete={onRequestDelete}
      onDownloadToLocal={onDownloadToLocal}
      onDownloadToFolder={onDownloadToFolder}
    >
      <button
        type="button"
        aria-label={photo.title || (language === "zh" ? "未命名照片" : "Untitled photo")}
        aria-pressed={isSelected}
        aria-disabled={isDeleting || undefined}
        data-library-photo-id={photo.id}
        data-library-item-id={photo.id}
        // 与本地库瓦片同步去掉投影（理由见 LocalAssetGrid 的 AssetCard）：云图库这里是同一套网格。
        className={libraryCardShellClassName(`${shellClass} ${isDeleting ? "cursor-wait opacity-75" : "cursor-pointer"}`, corners)}
        draggable={dragIds !== undefined && !isDeleting}
        onDragStart={(event) => {
          if (dragIds === undefined || isDeleting) return;
          if (!isSelected) onContextOpen(photo);
          // 侧栏相册目标使用 dropEffect='link'，与本地库组织目标一致；
          // 源必须同时允许 link 与 move，否则引擎会因 effectAllowed 不匹配取消投放。
          event.dataTransfer.effectAllowed = "linkMove";
          // dragIds 为 null 表示只有这张参与拖动，此时才构造单元素数组，
          // 避免未选中的卡片为了一个恒定负载而每次重渲染。
          const payload = JSON.stringify(dragIds ?? [photo.id]);
          event.dataTransfer.setData("application/x-mo-gallery-asset-ids", payload);
          // WebView2 对纯自定义数据类型支持不稳定，写入标准类型确保负载能传送到投放目标。
          event.dataTransfer.setData("application/json", payload);
        }}
        style={{
          ...libraryTileStyle(),
          ...shellStyle,
          breakInside: masonry ? "avoid" : undefined,
        }}
        onClick={(event) => {
          if (event.ctrlKey || event.metaKey || event.shiftKey) event.preventDefault();
          if (!isDeleting) onCardClick(event, photo);
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget || isDeleting) return;
          if (event.key === "Enter") {
            event.preventDefault();
            onCardDoubleClick(photo);
          } else if (event.key === " ") {
            event.preventDefault();
            onCardClick(event, photo);
          }
        }}
        onDoubleClick={(event) => {
          if (!isDeleting && !event.ctrlKey && !event.metaKey && !event.shiftKey) onCardDoubleClick(photo);
        }}
      >
        <LibraryCardMediaStack
          captionBelow={captionBelow}
          caption={
            <LibraryCardCaptionBelow
              name={photo.title || "Untitled"}
              meta={formatLibraryCardSize(photo.size)}
            />
          }
          image={
            <>
              <Thumb
                src={photoAssetSrc(photo)}
                alt={photo.title}
                width={masonry ? photo.width : undefined}
                height={masonry ? photo.height : undefined}
                className={`${libraryThumbnailClassName(viewMode)} ${isDeleting ? "!opacity-50" : ""}`}
              />
              {photo.photoType === "film" && <LibraryCardFilmFrame />}
              {/* 心标挂在图片区里：文件名移到瓦片外部下方后，留在卡片层的心标会压住那条窄条。 */}
              {photo.isFeatured && <LibraryCardFavorite />}
            </>
          }
        />
        <LibraryCardFocusRing active={isSelected} focused={isFocused} />
        {(photo.photoType === "film" || !photo.showFlag || (photo.rating ?? 0) > 0) && (
          <div className="absolute right-2 top-2 z-20 flex items-center gap-1">
            {(photo.rating ?? 0) > 0 && (
              <LibraryCardBadge title={`${language === "zh" ? "评分" : "Rating"} ${photo.rating}`}>
                <span className="flex items-center gap-0.5 text-[10px] font-medium leading-none">
                  <Star size={10} fill="currentColor" />
                  {photo.rating}
                </span>
              </LibraryCardBadge>
            )}
            {photo.photoType === "film" && (
              <LibraryCardBadge title={language === "zh" ? "胶片" : "Film"}>
                <Film size={11} />
              </LibraryCardBadge>
            )}
            {!photo.showFlag && (
              <LibraryCardBadge title={language === "zh" ? "已隐藏" : "Hidden"}>
                <EyeOff size={11} />
              </LibraryCardBadge>
            )}
          </div>
        )}
        {photo.colorLabel && COLOR_SWATCH_DOTS[photo.colorLabel] && (
          <span
            className="absolute bottom-2 left-2 z-20 size-2.5 rounded-full ring-1 ring-white/70"
            style={{ backgroundColor: COLOR_SWATCH_DOTS[photo.colorLabel] }}
            aria-label={photo.colorLabel}
          />
        )}
        {!captionBelow && (
          <LibraryCardCaption
            name={photo.title || "Untitled"}
            meta={formatLibraryCardSize(photo.size)}
          />
        )}
        {isDeleting && (
          <div className="absolute inset-0 z-40 flex flex-col items-center justify-center gap-2 bg-black/45 text-white">
            <Loader2 size={20} className="animate-spin" />
            <span className="text-xs">{language === "zh" ? "删除中..." : "Deleting..."}</span>
          </div>
        )}
      </button>
    </PhotoContextTarget>
  );
});
