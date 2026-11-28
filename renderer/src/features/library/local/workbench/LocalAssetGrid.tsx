import { ScrollArea } from '@/components/ui/scroll-area'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ChevronRight, Copy, File, FileImage, FilePenLine, Film, Folder, FolderInput, FolderOpen, FolderSearch2, ListTree, Loader2, Music, Play, RefreshCw, RotateCcw, ScanSearch, Scissors, Settings2, Trash2, Upload } from 'lucide-react'
import { CloudIcon, CloudOffIcon, CloudWarningIcon } from '@/components/icons/CloudIcons'
import { LivePhotoCanvas } from '@/components/media/LivePhotoCanvas'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/components/ui/ContextMenu'
import { LivePhotoIcon } from '@/components/icons/LivePhotoIcon'
import { formatTimecode, isAudioAsset, isPhotoAsset, isVideoAsset } from '@/features/library/local/types'
import type { FolderItem, LocalAsset } from '@/features/library/local/types'
import type * as wailsTypes from '@/../bindings/mo-gallery-desktop/types/models'
import { LibraryCountBar, LibraryEmptyState, formatLibraryCardSize, LibraryCardBadge, LibraryCardCaption, LibraryCardCaptionBelow, LibraryCardCheckbox, LibraryCardFavorite, LibraryCardFocusRing, LibraryCardMediaStack, LibraryJustifiedRows, LibraryMasonryColumns, layoutLibraryMasonryColumns, libraryCardShellClassName, libraryJustifiedTileStyle, libraryThumbnailClassName, libraryTileStyle, LIBRARY_TILE_GAP, LIBRARY_MASONRY_MARGIN, useLibraryTileDerived, useLibraryTileRoot } from '@/components/ui/library/index'
import type { LibraryPhotoViewMode, LibraryTileCorner } from '@/lib/library/view-modes'
import { usePreferences } from '@/store/preferences'
import { useStableHandlers } from '@/hooks/useStableHandlers'
import type { LocalLibraryCopy } from '@/features/library/local/copy'
import { captureAndUploadVideoPoster } from './poster'

/**
 * 瀑布流窗口上下各多渲染的像素。取够大是因为占位模型与真实布局存在系统性微差
 * （见 masonry-layout.ts），窗口边界可能偏出十几像素；宁可多渲染十几张卡。
 */
const MASONRY_OVERSCAN_PX = 400

/**
 * 网格内容区左侧 6px、右侧 12px 的总内边距，各视图的列宽与分行计算共用。
 * 右侧为叠加滚动条保留间隙。
 */
const GRID_INLINE_PADDING = 18

/**
 * 瓦片间距（px）：列间与行底同一个值，取自共享的 `LIBRARY_TILE_GAP`。
 * 列宽、行高、虚拟化行高、骨架网格都从这里取 —— 改一处四处一起变，行高对不上会露缝。
 */
const TILE_GAP = LIBRARY_TILE_GAP

/** 尺寸未测量（或非照片）时的兜底宽高比。 */
const DEFAULT_TILE_ASPECT = 4 / 3

/**
 * 瓦片宽高比。
 *
 * **完整比例视图的分行与卡片自身的样式必须取同一个值**：分行用它算基准宽，
 * 卡片用它写 `width: calc(var(--mo-library-tile) * ratio)`。两处若各自判断
 * （比如一处看 `isPhotoAsset`、另一处只看尺寸），就会在「照片但尺寸没测出来」
 * 这类资产上分歧——结果是某一行按错的宽度分行，剩余空间被 flex-grow 放大成明显错版。
 */
export function localAssetAspectRatio(asset: LocalAsset): number {
  return isPhotoAsset(asset) && asset.width > 0 && asset.height > 0
    ? asset.width / asset.height
    : DEFAULT_TILE_ASPECT
}

interface Props {
  assets: LocalAsset[]
  folders: FolderItem[]
  selectedIds: string[]
  focusedId?: string
  loading: boolean
  /**
   * 手上这批资源不属于当前查询（换了目录/侧栏，或范围刚切换还没有内容）。
   *
   * 与 `loading` 分工不同，不要合并：`loading` 只说「有请求在飞」，刷新同一个查询时它也是 true，
   * 但那时画面本来就该原地不动；`pending` 才说「你现在看到的东西不是这次查询的结果」。
   * 只有 `pending` 能决定要不要换掉画面 —— 它也正是之前「切栏时整片闪一下」的来源：
   * 早先按 `loading && assets.length === 0` 铺骨架，于是「已经知道这一栏是空的」也要先铺一帧
   * 灰块再换成空状态。
   */
  pending?: boolean
  total: number
  copy: LocalLibraryCopy
  emptyTitle?: string
  emptyHint?: string
  canUpload: boolean
  storageSources: wailsTypes.StorageSourceDTO[]
  storageSourcesLoading: boolean
  viewMode: LibraryPhotoViewMode
  pathSegments: string[]
  /** `pathSegments` 里前多少段属于文件系统根路径（磁盘路径），这些不是库内文件夹，不参与跳转。 */
  pathRootCount: number
  resetKey: string
  onSelect: (asset: LocalAsset, intent?: { toggle?: boolean, range?: boolean }) => void
  onOpen: (asset: LocalAsset) => void
  onOpenFolder: (folder: FolderItem) => void
  /** 点击面包屑里的文件夹名跳转到该层；空串表示资源库根目录。 */
  onOpenFolderPath: (relativePath: string) => void
  onOpenInFileManager: (asset: LocalAsset) => void
  /** 右键「定位文件位置」：在左侧栏展开这张照片所在的文件夹、滚到它那一行并亮一下（不切换浏览区域）。 */
  onRevealInSidebar: (asset: LocalAsset) => void
  /** 右键「以图搜索」：把这张照片自身当作查询条件，浏览区换成「和它相似」的结果。 */
  onSearchByImage: (asset: LocalAsset) => void
  /** 语义通道为什么还不能用（菜单项据此禁用并给出 title）；undefined 表示可用。 */
  imageSearchReason?: string
  onClipboard: (asset: LocalAsset) => void
  onUpload: (asset: LocalAsset) => void
  onUploadSettings: (asset: LocalAsset) => void
  onUploadToStorage: (asset: LocalAsset, storageSourceId: string) => void
  onRefreshStorageSources: () => void
  onDelete: (asset: LocalAsset) => void
  onRename: (asset: LocalAsset) => void
  onMove: (asset: LocalAsset) => void
  onRestore: (asset: LocalAsset) => void
  onRetryPreview: (asset: LocalAsset) => void
  onRecheckMissing: (asset: LocalAsset) => void
  onRemoveMissing: (asset: LocalAsset) => void
}

export interface AssetCardProps {
  asset: LocalAsset
  /* 拖拽负载：null 表示「只拖这一张」，在 onDragStart 里按需构造。 */
  dragIds: string[] | null
  selected: boolean
  focused: boolean
  copy: LocalLibraryCopy
  canUpload: boolean
  storageSources: wailsTypes.StorageSourceDTO[]
  storageSourcesLoading: boolean
  viewMode: LibraryPhotoViewMode
  /** 文件名落点（整个资源库共用的偏好）：true = 图片外部下方的常显窄条。 */
  captionBelow: boolean
  /** 是否显示右上角的文件类型角标（整个资源库共用的偏好）。 */
  showTypeBadge: boolean
  /** 瓦片外壳圆角（整个资源库共用的偏好）：`square` = 直角。 */
  corners: LibraryTileCorner
  onSelect: (asset: LocalAsset, intent?: { toggle?: boolean, range?: boolean }) => void
  onOpen: (asset: LocalAsset) => void
  onOpenInFileManager: (asset: LocalAsset) => void
  onRevealInSidebar: (asset: LocalAsset) => void
  onSearchByImage: (asset: LocalAsset) => void
  imageSearchReason?: string
  onClipboard: (asset: LocalAsset) => void
  onUpload: (asset: LocalAsset) => void
  onUploadSettings: (asset: LocalAsset) => void
  onUploadToStorage: (asset: LocalAsset, storageSourceId: string) => void
  onRefreshStorageSources: () => void
  onDelete: (asset: LocalAsset) => void
  onRename: (asset: LocalAsset) => void
  onMove: (asset: LocalAsset) => void
  onRestore: (asset: LocalAsset) => void
  onRetryPreview: (asset: LocalAsset) => void
  onRecheckMissing: (asset: LocalAsset) => void
  onRemoveMissing: (asset: LocalAsset) => void
}

const AssetCard = memo(function AssetCard({
  asset, dragIds, selected, focused, copy, canUpload, storageSources, storageSourcesLoading, viewMode, captionBelow, showTypeBadge, corners,
  onSelect, onOpen, onOpenInFileManager, onRevealInSidebar, onSearchByImage, imageSearchReason, onClipboard, onUpload, onUploadSettings, onUploadToStorage, onRefreshStorageSources, onDelete, onRename, onMove, onRestore, onRetryPreview, onRecheckMissing, onRemoveMissing,
}: AssetCardProps) {
  const [failedThumbnailUrl, setFailedThumbnailUrl] = useState<string | null>(null)
  const [hovering, setHovering] = useState(false)
  const [liveVideoEnded, setLiveVideoEnded] = useState(false)
  // 视频缩略图在 poster 上传前会 404；previewStatus 变化（pending → ready）
  // 时必须清除失败标记并强制 <img> 重挂载，否则卡片会一直停在占位图标。
  const imageFailed = failedThumbnailUrl === asset.thumbnailUrl
  useEffect(() => {
    setFailedThumbnailUrl(null)
  }, [asset.thumbnailUrl, asset.previewStatus])

  const label = asset.displayTitle || asset.fileName
  // 没有缩略图的瓦片里，格式角标已经把扩展名写了一遍，文件名不该再带一次后缀。
  // 只在名字确实以这个扩展结尾时才裁（`fileName` 与 `extension` 的字段来自同一条记录），
  // 免得把「2024.10.01」这种没有扩展的名字误剪成「2024.10」。
  const extension = asset.extension.replace(/^\./, '')
  const labelStem = extension && label.toLowerCase().endsWith(`.${extension.toLowerCase()}`)
    ? label.slice(0, label.length - extension.length - 1)
    : label
  const isPhoto = isPhotoAsset(asset)
  const isVideo = isVideoAsset(asset)
  const isAudio = isAudioAsset(asset)
  const isLive = asset.isLivePhoto && !!asset.livePhotoVideoUrl
  const masonry = viewMode === 'masonry'
  const unavailable = asset.availability !== 'active'
  const missing = asset.availability === 'missing'
  const trashed = asset.availability === 'trashed'
  const previewUnavailable = asset.availability === 'active' && asset.previewStatus === 'unavailable'

  // Video thumbnails are frontend-captured poster frames; a mounted card with
  // a pending preview warms its own poster through the throttled capture queue.
  useEffect(() => {
    if (!isVideo || asset.previewStatus !== 'pending' || asset.availability !== 'active') return
    void captureAndUploadVideoPoster(asset)
  }, [asset, isVideo])

  // 与完整比例视图的分行同源：同一处算出比例，两处都用它（见 localAssetAspectRatio）。
  const ratio = localAssetAspectRatio(asset)
  // 瓦片壳：瀑布流列内块随图比例；完整比例（设计稿 .just）高度固定、宽度随比例；
  // 裁切为方形瓦片。瀑布流直接用数值比例——CSS 的 aspect-ratio 接受纯数字，等价于 w/h。
  const shellClass = masonry
    ? 'inline-block w-full break-inside-avoid align-top'
    : viewMode === 'fit'
      ? 'inline-block align-top'
      : 'h-full w-full'
  const shellStyle = masonry
    ? { aspectRatio: ratio, marginBottom: LIBRARY_MASONRY_MARGIN }
    : viewMode === 'fit'
      ? libraryJustifiedTileStyle(ratio)
      : undefined
  const showLiveVideo = isLive && hovering && asset.availability === 'active' && !liveVideoEnded

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        {/* 瓦片保留原生 button：它既是 HTML5 draggable 的拖拽源，又是 ContextMenuTrigger 的 asChild 宿主，
            还要按瀑布流/适应两种壳子自行决定尺寸，Button 的 variant/size 会把这层外框顶掉；配色已全部走 token。 */}
        <button
          type="button"
          draggable={asset.availability === 'active'}
          onDragStart={(event) => {
            if (asset.availability !== 'active') return
            // 集合/标签/收藏目标使用 dropEffect='link'，文件夹目标使用 'move'，
            // 因此源必须同时允许 link 与 move，否则引擎会取消投放（drop 不触发）。
            event.dataTransfer.effectAllowed = 'linkMove'
            // dragIds 为 null 表示只有这张参与拖动，此时才构造单元素数组，
            // 避免未选中的卡片为了一个恒定负载而每次重渲染。
            const payload = JSON.stringify(dragIds ?? [asset.id])
            event.dataTransfer.setData('application/x-mo-gallery-asset-ids', payload)
            // WebView2 对纯自定义数据类型支持不稳定，写入标准类型确保负载能传送到投放目标。
            event.dataTransfer.setData('application/json', payload)
          }}
          onClick={(event) => {
            onSelect(asset, { toggle: event.ctrlKey || event.metaKey, range: event.shiftKey })
          }}
          onKeyDown={(event) => {
            if (event.key !== ' ' || event.target !== event.currentTarget) return
            event.preventDefault()
            onSelect(asset, { toggle: true })
          }}
          onDoubleClick={() => { if (!missing && !trashed) onOpen(asset) }}
          onMouseEnter={() => { setHovering(true); setLiveVideoEnded(false) }}
          onMouseLeave={() => { setHovering(false); setLiveVideoEnded(false) }}
          // 不给瓦片投影：静态阴影会让每张卡都多一层要栅格化的像素（滚动时整屏都在滚带模糊边的
          // 半透明面，核显上直接换成掉帧），悬停投影更贵 —— 它要一帧之内重新绘制一张图，
          // 而拉起的抬升感在密集网格里几乎看不出来。压暗靠缩略图自身与悬停浮层，不靠阴影。
          className={libraryCardShellClassName(shellClass, corners)}
          style={{
            ...libraryTileStyle(),
            ...shellStyle,
          }}
        >
          <LibraryCardMediaStack
            captionBelow={captionBelow}
            caption={<LibraryCardCaptionBelow name={label} meta={formatLibraryCardSize(asset.byteSize)} />}
            image={
              <>
                {(isPhoto || isVideo) && !imageFailed && asset.previewStatus !== 'unavailable' ? (
                  // 只要不是明确生成失败，就渲染 img 去请求缩略图，让处于 pending/generating
                  // 的可见资产主动触发 /__local-library/thumbnail 请求，后端便以「可见」优先级
                  // 优先生成，而不是等后台预热按序补齐（否则可见优先形同虚设）。
                  // 视频的缩略图来自前端截帧上传的 poster，同样走这条请求路径。
                  // 不用 loading="lazy"：行本身由虚拟化按需挂载，已经等于「进入预取窗口才存在」；
                  // 再叠一层浏览器懒加载，等于把解码推到行已经画出来之后，快速滚动时那一块就露白。
                  <img key={`${asset.thumbnailUrl}-${asset.previewStatus}`} src={asset.thumbnailUrl} alt={label} draggable={false} onError={() => setFailedThumbnailUrl(asset.thumbnailUrl)} className={libraryThumbnailClassName(viewMode)} />
                ) : (
                  // 没有缩略图的文件（音频、PDF/压缩包等非图片、视频海报还没生成、读取失败）：
                  // 以前这里只有图标 + 格式，文件名得悬停才从浮层里冒出来 —— 一屏这样的瓦片
                  // 全是「PDF / PDF / MP4」，根本认不出哪个是哪个。文件名在这里常显，且排在
                  // 格式之前（识别靠名字，格式只是补充）；名字不带后缀，因为下面这行格式标签
                  // 已经写了扩展名。「文件名在外部下方」那一档由下方窄条常显名字，瓦片内不再
                  // 重复一遍。
                  <span className="flex h-full w-full flex-col items-center justify-center gap-1.5 px-3 text-center" style={{ color: 'var(--muted-foreground)' }}>
                    {isVideo ? <Film size={25} strokeWidth={1.4} /> : isAudio ? <Music size={25} strokeWidth={1.4} /> : isPhoto ? <FileImage size={25} strokeWidth={1.4} /> : <File size={25} strokeWidth={1.4} />}
                    {captionBelow ? (
                      <span className="max-w-[85%] truncate text-[10px] uppercase tracking-wider">{asset.format}</span>
                    ) : (
                      <>
                        <span className="line-clamp-2 max-w-[92%] break-all text-[11px] font-medium leading-snug text-foreground/80">{labelStem}</span>
                        <span className="max-w-[85%] truncate text-[10px] uppercase tracking-wider">{asset.format}</span>
                      </>
                    )}
                  </span>
                )}
                {showLiveVideo && (
                  <LivePhotoCanvas
                    src={asset.livePhotoVideoUrl!}
                    active
                    onEnded={() => setLiveVideoEnded(true)}
                    className="pointer-events-none absolute inset-0 h-full w-full object-cover"
                  />
                )}
                {/* 心标挂在图片区里：文件名移到瓦片外部下方后，留在卡片层的心标会压住那条窄条。 */}
                {asset.isFavorite && <LibraryCardFavorite />}
              </>
            }
          />
          <LibraryCardCheckbox
            selected={selected}
            onToggle={() => onSelect(asset, { toggle: true })}
            label={selected ? copy.deselectLoaded : copy.selectLoaded}
          />
          <span className="absolute right-2 top-2 z-20 flex items-center gap-1">
            {isLive && <LibraryCardBadge title="Live Photo"><LivePhotoIcon size={13} /></LibraryCardBadge>}
            {asset.isAnimated && <LibraryCardBadge title="GIF"><Play size={11} fill="currentColor" /></LibraryCardBadge>}
            {asset.clipCount ? <LibraryCardBadge title={copy.clips.withClipsBadge.replace('{count}', String(asset.clipCount))} color="#38bdf8"><Scissors size={10} /> {asset.clipCount}</LibraryCardBadge> : null}
            {(isVideo || isAudio) && asset.durationMs ? <LibraryCardBadge title={copy.clips.durationLabel}>{formatTimecode(asset.durationMs)}</LibraryCardBadge> : null}
            {asset.cloudSyncState === 'deleted_remote'
              ? <LibraryCardBadge title={copy.cloudDeletedRemote} color="#f87171"><CloudOffIcon size={13} /></LibraryCardBadge>
              : asset.cloudSyncState === 'conflict'
                ? <LibraryCardBadge title={copy.cloudSyncConflict} color="#fbbf24"><CloudWarningIcon size={13} /></LibraryCardBadge>
                : (asset.uploadStatus === 'uploaded' || asset.isUploaded)
                  ? <LibraryCardBadge title={copy.filterUploaded}><CloudIcon size={13} /></LibraryCardBadge>
                  : null}
            {/* 文件类型角标受「设置 → 资源库 → 个性化」控制（整个资源库共用一份偏好）。 */}
            {showTypeBadge && <LibraryCardBadge>{asset.extension.replace('.', '')}</LibraryCardBadge>}
          </span>
          <LibraryCardFocusRing active={selected || focused} />
          {!captionBelow && <LibraryCardCaption name={label} meta={formatLibraryCardSize(asset.byteSize)} />}
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuLabel className="max-w-64 truncate">{asset.fileName}</ContextMenuLabel>
        <ContextMenuSeparator />
        {missing ? (
          <>
            <ContextMenuItem onSelect={() => onRecheckMissing(asset)}><RefreshCw size={14} />{copy.recheckMissing}</ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem variant="destructive" onSelect={() => onRemoveMissing(asset)}><Trash2 size={14} />{copy.removeMissingRecord}</ContextMenuItem>
          </>
        ) : trashed ? (
          <>
            {asset.trashEntryKind === 'folder' && <ContextMenuLabel className="max-w-64 whitespace-normal text-[10px] font-normal leading-4 text-muted-foreground">{copy.folderBatchHint}</ContextMenuLabel>}
            <ContextMenuItem onSelect={() => onRestore(asset)}><RotateCcw size={14} />{copy.restoreTrashedAsset}</ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem variant="destructive" onSelect={() => onDelete(asset)}><Trash2 size={14} />{copy.permanentTrashedAsset}</ContextMenuItem>
          </>
        ) : (
          <>
            <ContextMenuItem onSelect={() => onClipboard(asset)}><Copy size={14} />{copy.copyAsset}</ContextMenuItem>
            <ContextMenuItem onSelect={() => onOpenInFileManager(asset)}><FolderSearch2 size={14} />{copy.openInFileManager}</ContextMenuItem>
            {/* 「在文件管理器中打开」把文件交给系统，「定位文件位置」是在左栏就地指认它
                在哪——一个往外走、一个只在原地给个落点。 */}
            <ContextMenuItem onSelect={() => onRevealInSidebar(asset)}><ListTree size={14} />{copy.revealInSidebar}</ContextMenuItem>
            {/* 「以图搜索」只对照片出现：查询向量是现读这张图的像素编出来的，视频/音频没有
                可编的图像缓冲，放出来只会让用户点完拿到一个编码失败。语义通道没就绪时保留
                这一行但置灰——入口消失会让人以为是功能没做，置灰 + title 才说得出「差什么」。 */}
            {isPhoto && (
              <ContextMenuItem disabled={imageSearchReason !== undefined} title={imageSearchReason} onSelect={() => onSearchByImage(asset)}><ScanSearch size={14} />{copy.searchByImage}</ContextMenuItem>
            )}
            <ContextMenuItem onSelect={() => onRename(asset)}><FilePenLine size={14} />{copy.renameAsset}</ContextMenuItem>
            <ContextMenuItem onSelect={() => onMove(asset)}><FolderInput size={14} />{copy.moveAssetsToFolder}</ContextMenuItem>
            {canUpload && isPhoto && (
            <ContextMenuSub>
              <ContextMenuSubTrigger onPointerEnter={() => {
                if (!storageSourcesLoading && storageSources.length === 0) onRefreshStorageSources()
              }}><Upload size={14} />{copy.uploadTo}</ContextMenuSubTrigger>
              <ContextMenuSubContent>
                <ContextMenuItem onSelect={() => onUpload(asset)}><Upload size={14} />{copy.uploadPage}</ContextMenuItem>
                <ContextMenuItem onSelect={() => onUploadSettings(asset)}><Settings2 size={14} />{copy.uploadSettings}</ContextMenuItem>
                <ContextMenuSeparator />
                {storageSourcesLoading ? (
                  <ContextMenuItem disabled><Loader2 size={14} className="animate-spin" />{copy.loadingStorageSources}</ContextMenuItem>
                ) : storageSources.length > 0 ? storageSources.map((source) => (
                  <ContextMenuItem key={source.id} onSelect={() => onUploadToStorage(asset, source.id)}>{source.name} ({source.type})</ContextMenuItem>
                )) : (
                  <ContextMenuItem disabled>{copy.noStorageSources}</ContextMenuItem>
                )}
              </ContextMenuSubContent>
            </ContextMenuSub>
            )}
            {previewUnavailable && isPhoto && (
              <>
                <ContextMenuSeparator />
                <ContextMenuItem onSelect={() => onRetryPreview(asset)}><RefreshCw size={14} />{copy.retryPreview}</ContextMenuItem>
              </>
            )}
            <ContextMenuSeparator />
            <ContextMenuItem variant="destructive" onSelect={() => onDelete(asset)}><Trash2 size={14} />{copy.delete}</ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
})

const FolderStripCard = memo(function FolderStripCard({ folder, copy, onOpen, cardWidth, stripHeight }: {
  folder: FolderItem
  copy: LocalLibraryCopy
  onOpen: (folder: FolderItem) => void
  cardWidth: number
  stripHeight: number
}) {
  // 图标随文件夹条高度按比例缩放：条越高图标越大，不再是一个写死的尺寸。
  // 上限 72 兜住大屏（条最高 192），下限 40 保证小窗口下也不会缩没。
  const iconSize = Math.max(40, Math.min(72, Math.round(stripHeight * 0.46)))
  return (
    /* 文件夹条目整卡是可双击的投放目标：ghost 变体 + h-full/p-0/items-stretch 覆写掉
       Button 的固定高度与内边距，宽度仍由 cardWidth 决定；data-* 投放标记由 Button 透传。 */
    <Button
      type="button"
      variant="ghost"
      aria-label={`${copy.openFolder}: ${folder.name}`}
      title={copy.doubleClickOpenFolder}
      data-local-library-import-folder={folder.relativePath}
      onDoubleClick={() => onOpen(folder)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          onOpen(folder)
        }
      }}
      className="flex h-full flex-col items-stretch gap-0 overflow-hidden rounded-xl border border-[color:var(--folder-card-border)] bg-card p-0 text-left hover:border-primary/35 hover:bg-card focus:outline-none focus:ring-2 focus:ring-primary/40"
      data-file-drop-target="drop"
      style={{ width: cardWidth, '--folder-card-border': 'color-mix(in srgb, var(--border) 65%, transparent)' } as CSSProperties}
    >
      <span className="flex min-h-0 flex-1 items-center justify-center">
        {/* 必须带一个 size-* 类：父级 Button 的 `[&_svg:not([class*='size-'])]:size-4` 会把
            所有没这个类的 svg 压成 16px，盖掉 Lucide 的 size 属性——这正是之前怎么调都没变化的原因。
            宽度/高度同时用内联 style 写死，类只负责让上面的选择器放过它。 */}
        <Folder strokeWidth={1} style={{ color: 'var(--primary)', width: iconSize, height: iconSize }} className="size-full" />
      </span>
      <span className="block w-full px-2.5 py-2">
        <span className="block truncate text-xs font-medium">{folder.name}</span>
        <span className="mt-0.5 block truncate text-[10px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>{folder.assetCount.toLocaleString()} {copy.assets}</span>
      </span>
    </Button>
  )
})

/**
 * 与 index.css 里隐藏一体化标题栏的两条规则一一对应。两者都会让内容区在叠加层
 * 打开期间多出标题栏的高度（36px），那是叠加层造成的假变化，网格不应据此重排。
 */
const WINDOW_CHROME_HIDDEN_BODY_CLASSES = ['mo-fullscreen-preview', 'mo-immersive']

function isWindowChromeHidden() {
  return WINDOW_CHROME_HIDDEN_BODY_CLASSES.some((name) => document.body.classList.contains(name))
}

export function LocalAssetGrid({
  assets, folders, selectedIds, focusedId, loading, pending = false, total, copy, emptyTitle, emptyHint, canUpload, storageSources, storageSourcesLoading, viewMode, pathSegments, pathRootCount, resetKey,
  onSelect, onOpen, onOpenFolder, onOpenFolderPath, onOpenInFileManager, onRevealInSidebar, onSearchByImage, imageSearchReason, onClipboard, onUpload, onUploadSettings, onUploadToStorage, onRefreshStorageSources, onDelete, onRename, onMove, onRestore, onRetryPreview, onRecheckMissing, onRemoveMissing,
}: Props) {
  const rootRef = useRef<HTMLDivElement>(null)
  const assetScrollRef = useRef<HTMLDivElement>(null)
  // 缩放滑杆的 CSS 变量只写这个滚动容器子树：它只包卡片，不含侧栏 / 工具栏 / 详情面板，
  // 避免拖动时整份文档重算 computed style（否则每帧十几毫秒，拖动不跟手）。
  useLibraryTileRoot(assetScrollRef)
  const [width, setWidth] = useState(900)
  const [height, setHeight] = useState(600)

  useLayoutEffect(() => {
    const element = rootRef.current
    if (!element) return
    // 先在 layout effect 里同步量一次：ResizeObserver 的首次回调要等到绘制之后，
    // 直接拿初始值 900 画第一帧会让列数偏一档，进页面时「跳」一下。
    const measure = () => {
      const rect = element.getBoundingClientRect()
      // 尺寸为 0 的测量必须丢掉：菜单页被 <Activity> 常驻缓存，隐藏时 display:none，
      // 容器尺寸就是 0。宽度决定列数，采纳它会让列数塌成 1，而卡片宽度来自 CSS
      // （真实容器宽）⇒ 切回来的第一帧是「一张铺满整屏的巨卡」，瀑布流视图最明显
      // （它的列宽是从列数推出来的）。丢掉即可 —— state 里保留的是上一次可见时的正确值。
      if (!(rect.width >= 1)) return
      setWidth(rect.width)
      // 高度只反映「窗口有多大」，不反映叠加层是否收起了窗口标题栏。
      // 大屏预览与沉浸模式靠隐藏一体化标题栏来腾地方（index.css 里
      // body.mo-fullscreen-preview / body.mo-immersive 两条规则），那会让本容器
      // 临时高出标题栏那 36px。这是叠加层自己的布局变化，不是用户改了窗口大小；
      // 一旦采纳，关闭预览时它要晚一帧（ResizeObserver → setState → 重渲染）
      // 才回退，文件夹条与下方网格就会抖一下 —— 滚到顶部时最明显，因为不在顶部
      // 时浏览器会自动补偿滚动位置。叠加层不透明，期间的高度本来也看不见，
      // 故直接不采纳，关闭时高度已与状态相同，连重渲染都不会发生。
      if (isWindowChromeHidden()) return
      if (!(rect.height >= 1)) return
      setHeight(rect.height)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  // 网格只需要「列数」这个整数，不需要那个连续变化的瓦片尺寸。
  // 用派生订阅拿到列数：拖动滑杆时连续几十帧改尺寸，只有真正跨过换列边界的那几帧
  // 才会让本组件重渲染（理由见 components/ui/library/zoom.ts）。
  const columns = useLibraryTileDerived(
    useCallback((tile: number) => Math.max(1, Math.floor((width - GRID_INLINE_PADDING) / tile)), [width]),
  )
  const columnWidth = Math.max(1, (width - GRID_INLINE_PADDING - Math.max(0, columns - 1) * TILE_GAP) / columns)
  // 与设计稿一致：方形瓦片无标题行，列间距 TILE_GAP + 行底同值内边距。
  const isMasonry = viewMode === 'masonry'
  const isFit = viewMode === 'fit'
  const rowHeight = Math.round(columnWidth) + TILE_GAP
  const rowCount = Math.ceil(assets.length / columns)
  // 文件夹区固定占用内容区约 1/4 高度，横向滚动展示
  const folderStripHeight = folders.length > 0 ? Math.max(128, Math.min(220, Math.round(Math.max(0, height) / 3.5))) : 0
  const folderCardWidth = Math.max(84, Math.min(176, Math.round(folderStripHeight * 0.78)))
  // 只有瀑布流视图才需要分列。此前无条件计算：方形裁切与完整比例视图下，
  // 这份「按最短列贪心」的开销完全白花，而它恰好落在每次渲染的同步路径上。
  // 分列结果里带每张卡的列内偏移，按列虚拟化用它当占位高度（见 masonry-layout.ts）。
  // 两个按窗口渲染的视图都需要「与卡片同源」的比例序列（见 localAssetAspectRatio）；
  // 只在确实要用的视图里才算，其余视图这次 O(N) 的 map 是白花的。
  const aspectRatios = useMemo(
    () => (isFit || isMasonry ? assets.map(localAssetAspectRatio) : []),
    [assets, isFit, isMasonry],
  )
  const masonryColumns = useMemo(
    () => (isMasonry ? layoutLibraryMasonryColumns(aspectRatios, { columnCount: columns, columnWidth }) : []),
    [aspectRatios, columnWidth, columns, isMasonry],
  )
  // 两个虚拟化视图共用的「上方内容高度」重量键：这些输入变了，计数条/文件夹条的高度才可能变。
  const gridLayoutKey = `${folders.length}:${folderStripHeight}:${pathSegments.join('/')}:${width}`
  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => assetScrollRef.current,
    estimateSize: () => rowHeight,
    // 预取窗口要比「刚好一屏」宽一截：快速甩动时新行必须已经挂在 DOM 里、
    // Chromium 才有机会在它进入视口前把它栅格化完；3 行只够温和滚动。
    overscan: 5,
  })
  const rows = virtualizer.getVirtualItems()

  useEffect(() => {
    virtualizer.measure()
  }, [rowHeight, virtualizer])

  // 换查询要回到顶部。必须是 layout effect：被动 effect 跑在 paint 之后，于是「新一批内容」
  // 会先按残留的旧 scrollTop 画出去一帧、再跳回顶部 —— 换栏时那一下「整块闪一下」就是它。
  // 放到 paint 之前，用户只会看到「停在顶部的新内容」，中间那一帧根本不存在。
  useLayoutEffect(() => {
    assetScrollRef.current?.scrollTo({ top: 0 })
    virtualizer.scrollToOffset(0)
  }, [resetKey, virtualizer])

  const gridStyle = useMemo(() => ({ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }), [columns])
  // 三个判定都从 `pending`（手上这批内容属不属于当前查询）派生，彼此不要再各自去猜 `loading`：
  // - 有内容但不属于本次查询：原处降级显示，只在计数位报「正在加载」（stale）；
  // - 有请求在飞、手上一条内容都没有、这批内容也不属于本次查询：真的还没有任何结果 → 骨架；
  // - 已经知道结果就是空的（垫上来的缓存页是空页、或请求已落地）→ 直接空状态，不垫灰块。
  const stale = pending && assets.length > 0
  const showSkeleton = loading && pending
  const isEmpty = !showSkeleton && assets.length === 0
  const locationHeader = (
    <LibraryCountBar
      className="px-1.5"
      icon={FolderOpen}
      title={
        <span className="flex min-w-0 items-center overflow-hidden whitespace-nowrap" title={pathSegments.join(' > ')}>
          {pathSegments.map((segment, index) => {
            const isLast = index === pathSegments.length - 1
            // 只有库内层级可跳转：文件系统根路径那几段（盘符、用户目录…）点不了，
            // 当前所在层（最后一段）也不需要再跳一次。
            const canNavigate = index >= pathRootCount - 1 && !isLast
            const segmentClassName = `min-w-0 truncate ${isLast ? 'font-medium' : ''}`
            const segmentStyle = { color: isLast ? 'var(--foreground)' : undefined }
            return (
              <span key={`${segment}-${index}`} className="contents">
                {index > 0 && <ChevronRight size={10} className="shrink-0 opacity-45" />}
                {canNavigate ? (
                  <button
                    type="button"
                    className={`${segmentClassName} cursor-pointer rounded-sm text-left hover:text-foreground hover:underline underline-offset-2 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring`}
                    style={segmentStyle}
                    onClick={() => onOpenFolderPath(index === pathRootCount - 1 ? '' : pathSegments.slice(pathRootCount, index + 1).join('/'))}
                  >
                    {segment}
                  </button>
                ) : (
                  <span className={segmentClassName} style={segmentStyle}>
                    {segment}
                  </span>
                )}
              </span>
            )
          })}
        </span>
      }
      count={
        // 两种情况下计数不是「本次结果」：这批资源属于上一次查询（stale），或者新范围刚开查、
        // 网格已清空还在等首屏（loading 且没有内容）——那会儿 total 还是 0，写「0 个」等于
        // 先说没有、再冒出几千个。两种都换成加载指示。
        stale || showSkeleton ? (
          <span className="flex items-center gap-1.5"><Loader2 size={11} className="animate-spin" />{copy.loading}</span>
        ) : (
          <>
            {folders.length > 0 && (
              <>
                {folders.length.toLocaleString()} {copy.folders} ·{' '}
              </>
            )}
            {total.toLocaleString()} {copy.count}
          </>
        )
      }
    />
  )

  // 骨架铺满一屏即可：多铺的部分用户根本看不到，只是多挂几十个节点。列数与行高跟真实网格
  // 同一套（见下面的 gridStyle），数据落地时原地换人，不发生布局跳动。
  const skeletonRows = Math.max(2, Math.min(12, Math.ceil((height || rowHeight * 4) / rowHeight)))
  const skeletonCells = skeletonRows * Math.max(1, columns)
  // 选中项里「可用」的那些才是有效的拖拽负载；它只在选中集合变化时重算。
  const activeSelectedIds = useMemo(
    () => selectedIds.filter((id) => assets.find((item) => item.id === id)?.availability === 'active'),
    [selectedIds, assets],
  )
  // 整个资源库共用的浏览偏好（不是单个本地库的设置）：订阅 store，值变了才会让卡片重渲染。
  const captionPlacement = usePreferences((state) => state.libraryCaptionPlacement)
  const showTypeBadge = usePreferences((state) => state.libraryShowTypeBadge)
  // 瓦片外壳圆角：圆角 / 直角同样是整个资源库共用的一份偏好。
  const corners = usePreferences((state) => state.libraryTileCorners)
  const captionBelow = captionPlacement === 'below'
  // 让卡片上的 memo 真正生效：这些回调在页面里是每次渲染都新建的普通函数，
  // 若原样透传，任何一次父渲染都会重算全部卡片（见 hooks/useStableHandlers）。
  const handlers = useStableHandlers({
    onSelect, onOpen, onOpenInFileManager, onRevealInSidebar, onSearchByImage, onClipboard, onUpload, onUploadSettings, onUploadToStorage,
    onRefreshStorageSources, onDelete, onRename, onMove, onRestore, onRetryPreview, onRecheckMissing, onRemoveMissing,
  })
  const renderAssetCard = useCallback((asset: LocalAsset) => (
    // dragIds 用 null 表示「只有自己」：未选中卡片因此拿到稳定值，memo 才不会被
    // 每次新建的 [asset.id] 数组击穿。
    <AssetCard key={asset.id} asset={asset} dragIds={selectedIds.includes(asset.id) ? activeSelectedIds : null} selected={selectedIds.includes(asset.id)} focused={focusedId === asset.id} copy={copy} canUpload={canUpload} viewMode={viewMode} captionBelow={captionBelow} showTypeBadge={showTypeBadge} corners={corners}
      storageSources={storageSources} storageSourcesLoading={storageSourcesLoading}
      onSelect={handlers.onSelect} onOpen={handlers.onOpen} onOpenInFileManager={handlers.onOpenInFileManager} onRevealInSidebar={handlers.onRevealInSidebar} onSearchByImage={handlers.onSearchByImage} imageSearchReason={imageSearchReason} onClipboard={handlers.onClipboard} onUpload={handlers.onUpload} onUploadSettings={handlers.onUploadSettings} onUploadToStorage={handlers.onUploadToStorage} onRefreshStorageSources={handlers.onRefreshStorageSources} onDelete={handlers.onDelete} onRename={handlers.onRename} onMove={handlers.onMove} onRestore={handlers.onRestore}
      onRetryPreview={handlers.onRetryPreview} onRecheckMissing={handlers.onRecheckMissing} onRemoveMissing={handlers.onRemoveMissing} />
    // 引用必须恒定：完整比例视图按行虚拟化后，它的子组件在拖动缩放滑杆时会逐帧重渲染，
    // 这里若每次新建函数，卡片的 memo 会被击穿，虚拟化省下的开销又还回去了。
  ), [activeSelectedIds, canUpload, captionBelow, copy, corners, focusedId, handlers, imageSearchReason, selectedIds, showTypeBadge, storageSources, storageSourcesLoading, viewMode])
  const folderStrip = folderStripHeight > 0 && (
    <div
      className="shrink-0 border-b"
      style={{ borderColor: 'color-mix(in srgb, var(--border) 65%, transparent)', height: folderStripHeight }}
    >
      <ScrollArea className="h-full overflow-y-hidden" contentClassName="px-1.5 pb-1.5 pt-1.5" orientation="horizontal">
        <div className="flex h-full items-stretch gap-2.5">
          {folders.map((folder) => (
            <FolderStripCard key={folder.id} folder={folder} copy={copy} onOpen={onOpenFolder} cardWidth={folderCardWidth} stripHeight={folderStripHeight} />
          ))}
        </div>
      </ScrollArea>
    </div>
  )
  // 网格区域的外层内边距。文件夹条以下是一条硬分割线，首行贴着线会显得被压住，
  // 故有文件夹条时补上间距（与下方 pb-2 对称）。左右内边距与 GRID_INLINE_PADDING 同步。
  // 没有文件夹条时不补：计数条自身的 mb-1 是刻意留小的，只为避免首行卡片的
  // focus 轮廓被遮住（见 LibraryCountBar 的组件注释），不该顺手改掉那个节奏。
  const gridAreaClassName = folderStripHeight > 0 ? 'pl-1.5 pr-3 pb-2 pt-2' : 'pl-1.5 pr-3 pb-2'

  return (
    <div ref={rootRef} className="relative flex h-full min-h-0 flex-col overflow-hidden" data-local-library-guide="grid">
      <ScrollArea viewportRef={assetScrollRef} className="min-h-0 flex-1 [&>.app-scrollbar[data-orientation=vertical]]:w-3 [&>.app-scrollbar[data-orientation=vertical]]:z-20">
        {locationHeader}
        {folderStrip}
        {/* 换目录/换侧栏时这批资源还是上一次查询的：留在原处等新数据落地，不做淡出/压暗
            （那一下渐变观感不好，本地库回得快时反而更扎眼）。 */}
        {/* isolate：网格内容自成层叠上下文，卡片内部的角标 / 复选框（z-10 / z-20 / z-30）不会压住上方的粘性计数栏。 */}
        <div className={`${gridAreaClassName} isolate`} aria-busy={stale || showSkeleton}>
        {showSkeleton ? (
          // 骨架与真实网格共用同一份 gridStyle 与行高：数据落地时不发生布局跳动。
          // 用一整块 animate-pulse 而不是每格各自动画 —— 那是同一个合成层上的一次透明度变化。
          <div className="grid animate-pulse" style={{ ...gridStyle, gap: TILE_GAP }} aria-hidden="true">
            {Array.from({ length: skeletonCells }, (_, index) => (
              <div key={index} className="rounded-lg bg-secondary/70" style={{ height: Math.max(1, rowHeight - TILE_GAP) }} />
            ))}
          </div>
        ) : isEmpty ? (
          <div className="flex items-center justify-center px-8 py-16">
            <LibraryEmptyState
              icon={FileImage}
              title={emptyTitle || copy.empty}
              description={emptyHint || copy.emptyHint}
            />
          </div>
        ) : (
          <>
            {/* 骨架只铺在「手上没有任何内容」的那一刻（见上面的 showSkeleton）；翻页 / 刷新时
                上面这批资源还留在原处，保持原样即可 —— 换成灰块才是真的整片闪一下。 */}
            {isMasonry ? (
              <LibraryMasonryColumns
                items={assets}
                columns={masonryColumns}
                scrollRef={assetScrollRef}
                viewportHeight={height}
                layoutKey={gridLayoutKey}
                renderItem={renderAssetCard}
              />
            ) : isFit ? (
              <LibraryJustifiedRows
                items={assets}
                ratios={aspectRatios}
                containerWidth={Math.max(1, width - GRID_INLINE_PADDING)}
                scrollRef={assetScrollRef}
                layoutKey={gridLayoutKey}
                renderItem={renderAssetCard}
              />
            ) : (
              <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
                {rows.map((row) => {
                  const start = row.index * columns
                  const rowAssets = assets.slice(start, start + columns)
                  // 不挂 virtualizer.measureElement：行高是固定值（rowHeight = 列宽 + gap），
                  // 每行还显式写了 height，量出来的永远是这个数。挂上去反而让每次行挂载/卸载都
                  // 读一次 getBoundingClientRect（同步重排），快速滚动时每帧要做十几次，
                  // 主线程被占满 → 新进入视口的行来不及栅格化 → 浏览区露白。
                  return (
                    <div key={row.key} className="absolute left-0 top-0 grid w-full"
                      style={{ ...gridStyle, gap: TILE_GAP, paddingBottom: TILE_GAP, height: rowHeight, transform: `translateY(${row.start}px)`, contain: 'layout style' }}>
                      {rowAssets.map((asset) => renderAssetCard(asset))}
                    </div>
                  )
                })}
              </div>
            )}
          </>
        )}
        </div>
      </ScrollArea>
    </div>
  )
}
