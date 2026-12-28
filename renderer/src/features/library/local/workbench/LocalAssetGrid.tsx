import { clearLibrarySelectionOnBackground, handleLibrarySelectionKey } from '@/components/ui/library/selection-events'
import { ScrollArea } from '@/components/ui/scroll-area'
import { LibraryScrollArea } from '@/components/ui/library/LibraryScrollArea'
import { observeLayoutSize } from '@/lib/ui/observe-layout-size'
import { LibraryGridContent, useLibraryGridWidth } from '@/components/ui/library/LibraryGridContent'
import { LibraryPreviewFocus } from '@/components/ui/library/LibraryPreviewFocus'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode, HTMLAttributes } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { FileImage, Film, Folder, FolderOpen, Loader2, Music, Play, Scissors } from 'lucide-react'
import { SystemFileIcon } from './SystemFileIcon'
import { LocalLibraryBreadcrumb } from './LocalLibraryBreadcrumb'
import { CloudIcon, CloudOffIcon, CloudWarningIcon } from '@/components/icons/CloudIcons'
import { LivePhotoCanvas } from '@/components/media/LivePhotoCanvas'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { cn } from '@/lib/utils'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/ContextMenu'
import { LivePhotoIcon } from '@/components/icons/LivePhotoIcon'
import { formatTimecode, isAudioAsset, isPhotoAsset, isVideoAsset } from '@/features/library/local/types'
import type { FolderItem, LocalAsset } from '@/features/library/local/types'
import { LibraryCountBar, LibraryEmptyStateBlock, formatLibraryCardSize, setLibraryTileSize, LibraryCardBadge, LibraryCardCaption, LibraryCardCaptionBelow, LibraryCardFavorite, LibraryCardFocusRing, LibraryCardMediaStack, LibraryJustifiedRows, LibraryMasonryColumns, layoutLibraryMasonryColumns, libraryCardShellClassName, libraryJustifiedTileStyle, libraryThumbnailClassName, libraryTileStyle, LIBRARY_TILE_GAP, LIBRARY_MASONRY_MARGIN, useLibraryTileDerived, useLibraryTileRoot } from '@/components/ui/library/index'
import type { LibraryPhotoViewMode, LibraryTileCorner } from '@/lib/library/view-modes'
import { usePreferences } from '@/store/preferences'
import { useStableHandlers } from '@/hooks/useStableHandlers'
import { useScrollContentMargin } from '@/components/ui/library/virtual-window'
import type { LocalLibraryCopy } from '@/features/library/local/copy'
import { captureAndUploadVideoPoster } from './poster'
import { AssetContextMenuItems } from './asset-context-menu'
import type { LocalAssetContextMenuProps } from './asset-context-menu'
import { useAssetMarquee } from './useAssetMarquee'
import { librarySelectionRects } from '@/lib/library/marquee'
import { getLibraryTileSize } from '@/components/ui/library/zoom'

/**
 * 瀑布流窗口上下各多渲染的像素。取够大是因为占位模型与真实布局存在系统性微差
 * （见 masonry-layout.ts），窗口边界可能偏出十几像素；宁可多渲染十几张卡。
 */
const MASONRY_OVERSCAN_PX = 400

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

/**
 * 计数栏右侧的复选开关（「不显示子文件夹」）。
 *
 * 勾选方块改用 Nova Checkbox（Radix）：勾选态、焦点环、空格切换与 aria-checked 都由它提供，
 * 于是不必再留「原生 input（sr-only）+ peer-* 派生手绘方块」那一套 —— 原生复选框在 Windows 上
 * 画的是系统那一套颜色，和这套界面撞色。
 * 标签底色仍随勾选变化：挨着路径面包屑，扫一眼就能看出勾没勾。
 */
function CountBarCheckbox({ checked, onChange, children }: { checked: boolean, onChange: (checked: boolean) => void, children: ReactNode }) {
  return (
    <label
      className={cn(
        'flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-[11px] transition-all select-none',
        // 焦点环只跟键盘焦点走（`has-[:focus-visible]`）：`focus-within` 连鼠标点击也算焦点，
        // 点一下开关后外圈就会一直挂着一层浅灰阴影，直到焦点移走。
        'has-[:focus-visible]:border-ring has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50',
        checked
          ? 'border-primary/30 bg-primary/10 font-medium text-primary hover:border-primary/40 hover:bg-primary/15 dark:border-primary/40 dark:bg-primary/15'
          : 'border-input bg-input/40 text-muted-foreground hover:bg-muted hover:text-foreground dark:bg-input/30'
      )}
    >
      <Checkbox checked={checked} onCheckedChange={(next) => onChange(next === true)} className="size-3.5" />
      <span>{children}</span>
    </label>
  )
}

interface Props extends LocalAssetContextMenuProps {
  assets: LocalAsset[]
  folders: FolderItem[]
  selectedIds: string[]
  focusedId?: string
  previewId?: string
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
  /**
   * `pending` 属于「冷等待」：手上压根没有上一批落地过的结果（首次进库、换库、换范围时
   * 主动清空了网格），而不是同批资源换种看法。只有冷等待才铺骨架；换目录 / 改筛选 /
   * 切换「不显示子文件夹」时上一批结果（哪怕它是空页）已经落地过，保持原样等新结果，
   * 连空页也不能先闪一下骨架宫格。
   */
  coldPending?: boolean
  total: number
  emptyTitle?: string
  emptyHint?: string
  viewMode: LibraryPhotoViewMode
  pathSegments: string[]
  /** `pathSegments` 里前多少段属于文件系统根路径（磁盘路径），这些不是库内文件夹，不参与跳转。 */
  pathRootCount: number
  pathIsSelection?: boolean
  /** 逐层浏览：只显示当前层自己的文件，子文件夹以导轨呈现（计数栏右侧的开关控制）。 */
  directFolderOnly: boolean
  onDirectFolderOnlyChange: (checked: boolean) => void
  resetKey: string
  onSelectAll: () => void
  onClearSelection: () => void
  onMarqueeSelection?: (ids: string[]) => void
  onMarqueeActiveChange?: (active: boolean) => void
  marqueeSelectableIds?: string[]
  folderInteractions?: (folder: FolderItem) => HTMLAttributes<HTMLButtonElement>
  folderDropTarget?: string | null
  onSelect: (asset: LocalAsset, intent?: { toggle?: boolean, range?: boolean }) => void
  onOpen: (asset: LocalAsset) => void
  onOpenFolder: (folder: FolderItem) => void
  /** 点击面包屑里的文件夹名跳转到该层；空串表示资源库根目录。 */
  onOpenFolderPath: (relativePath: string) => void
}

export interface AssetCardProps {
  asset: LocalAsset
  getDragIds: (assetId: string) => string[]
  selected: boolean
  focused: boolean
  copy: LocalLibraryCopy
  viewMode: LibraryPhotoViewMode
  /** 文件名落点（整个资源库共用的偏好）：true = 图片外部下方的常显窄条。 */
  captionBelow: boolean
  /** 是否显示右上角的文件类型角标（整个资源库共用的偏好）。 */
  showTypeBadge: boolean
  /** 瓦片外壳圆角（整个资源库共用的偏好）：`square` = 直角。 */
  corners: LibraryTileCorner
  onSelect: (asset: LocalAsset, intent?: { toggle?: boolean, range?: boolean }) => void
  onOpen: (asset: LocalAsset) => void
}

export const AssetCard = memo(function AssetCard(props: AssetCardProps) {
  const { asset, getDragIds, selected, focused, copy, viewMode, captionBelow, showTypeBadge, corners, onSelect, onOpen } = props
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
    <button
      type="button"
      data-local-library-asset-id={asset.id}
      data-local-asset-id={asset.id}
      data-library-item-id={asset.id}
      aria-label={asset.displayTitle || asset.fileName}
      aria-pressed={selected}
      draggable={asset.availability === 'active'}
      onDragStart={(event) => {
        if (asset.availability !== 'active') return
        if (!selected) onSelect(asset)
        // 集合/标签/收藏目标使用 dropEffect='link'，文件夹目标使用 'move'，
        // 因此源必须同时允许 link 与 move，否则引擎会取消投放（drop 不触发）。
        event.dataTransfer.effectAllowed = 'linkMove'
        const payload = JSON.stringify(getDragIds(asset.id))
        event.dataTransfer.setData('application/x-mo-gallery-asset-ids', payload)
        // WebView2 对纯自定义数据类型支持不稳定，写入标准类型确保负载能传送到投放目标。
        event.dataTransfer.setData('application/json', payload)
      }}
      onClick={(event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey) event.preventDefault()
        onSelect(asset, { toggle: event.ctrlKey || event.metaKey, range: event.shiftKey })
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key === 'Enter') {
          event.preventDefault()
          if (asset.availability === 'active') onOpen(asset)
        } else if (event.key === ' ') {
          event.preventDefault()
          onSelect(asset, { toggle: event.ctrlKey || event.metaKey, range: event.shiftKey })
        }
      }}
      onDoubleClick={(event) => { if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !missing && !trashed) onOpen(asset) }}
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
                {isVideo ? <Film size={25} strokeWidth={1.4} /> : isAudio ? <Music size={25} strokeWidth={1.4} /> : isPhoto ? <FileImage size={25} strokeWidth={1.4} /> : <SystemFileIcon asset={asset} errorLabel={copy.systemIconFailed} />}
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
      <LibraryCardFocusRing active={selected} focused={focused} />
      {!captionBelow && <LibraryCardCaption name={label} meta={formatLibraryCardSize(asset.byteSize)} />}
    </button>
  )
})

const FolderStripCard = memo(function FolderStripCard({ folder, copy, onOpen, cardWidth, folderSize, interactions, highlighted }: {
  folder: FolderItem
  copy: LocalLibraryCopy
  onOpen: (folder: FolderItem) => void
  cardWidth: number
  folderSize: number
  interactions?: HTMLAttributes<HTMLButtonElement>
  highlighted?: boolean
}) {
  const iconSize = Math.max(40, Math.min(72, Math.round(folderSize * 0.46)))
  return (
    <Button
      {...interactions}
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
      className={cn('flex h-auto flex-col items-stretch gap-0 overflow-hidden rounded-xl border border-[color:var(--folder-card-border)] bg-card p-0 text-left hover:border-primary/35 hover:bg-card focus-visible:ring-2 focus-visible:ring-primary/40', highlighted && 'bg-primary/10 ring-2 ring-primary ring-inset')}
      data-library-folder-drop-active={highlighted || undefined}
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
  assets, folders, selectedIds, focusedId, previewId, loading, pending = false, coldPending = false, total, copy, emptyTitle, emptyHint, canUpload, storageSources, storageSourcesLoading, viewMode, pathSegments, pathRootCount, pathIsSelection = false, directFolderOnly, onDirectFolderOnlyChange, resetKey, onSelectAll, onClearSelection,
  onSelect, onOpen, onOpenFolder, onOpenFolderPath, onOpenInFileManager, onRevealInSidebar, onSearchByImage, imageSearchReason, onClipboard, onUpload, onUploadSettings, onUploadToStorage, onRefreshStorageSources, onDelete, onRename, onMove, onRestore, onRetryPreview, onRecheckMissing, onRemoveMissing, onMarqueeSelection, onMarqueeActiveChange, marqueeSelectableIds, folderInteractions, folderDropTarget,
}: Props) {
  const rootRef = useRef<HTMLDivElement>(null)
  const assetScrollRef = useRef<HTMLDivElement>(null)
  const cropRowsRef = useRef<HTMLDivElement>(null)
  const [draggingScrollbar, setDraggingScrollbar] = useState(false)
  const [contextMenuAssetId, setContextMenuAssetId] = useState<string | null>(null)
  const [contextMenuOpen, setContextMenuOpen] = useState(false)
  const contextMenuAsset = useMemo(
    () => assets.find((asset) => asset.id === contextMenuAssetId),
    [assets, contextMenuAssetId],
  )
  useEffect(() => {
    if (!contextMenuAsset) setContextMenuOpen(false)
  }, [contextMenuAsset])
  // 缩放滑杆的 CSS 变量只写这个滚动容器子树：它只包卡片，不含侧栏 / 工具栏 / 详情面板，
  // 避免拖动时整份文档重算 computed style（否则每帧十几毫秒，拖动不跟手）。
  useLibraryTileRoot(assetScrollRef)
  // Ctrl + 滚轮（触控板捏合在 Chromium 里同样以 ctrlKey 的 wheel 送达）缩放瓦片尺寸，
  // 写的是底部缩放滑杆共用的那份共享值；React 的 onWheel 是被动监听，这里挂原生非被动监听。
  useEffect(() => {
    const viewport = assetScrollRef.current
    if (!viewport) return
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey || event.deltaY === 0) return
      event.preventDefault()
      const delta = event.deltaMode === 1
        ? event.deltaY * 32
        : event.deltaMode === 2
          ? event.deltaY * 400
          : event.deltaY
      setLibraryTileSize(getLibraryTileSize() - delta * 0.08)
    }
    viewport.addEventListener('wheel', onWheel, { passive: false })
    return () => viewport.removeEventListener('wheel', onWheel)
  }, [])
  const { gridRef, gridWidth: width } = useLibraryGridWidth()
  const assetIds = useMemo(() => assets.map(asset => asset.id), [assets])
  const { captureClick: captureMarqueeClick, draftIds } = useAssetMarquee({
    rootRef, viewportRef: assetScrollRef, gridRef, enabled: !pending && !!onMarqueeSelection,
    layoutKey: `${resetKey}:${viewMode}:${width}`, ids: assetIds, selectedIds, selectableIds: marqueeSelectableIds,
    getRects: () => librarySelectionRects(assets.map(localAssetAspectRatio), viewMode, width, getLibraryTileSize()),
    onChange: onMarqueeSelection, onActiveChange: onMarqueeActiveChange,
  })
  const displayedSelectedIds = draftIds ?? selectedIds
  const selectedIdSet = useMemo(() => new Set(displayedSelectedIds), [displayedSelectedIds])
  const marqueeSelectableSet = useMemo(() => new Set(marqueeSelectableIds ?? assetIds), [marqueeSelectableIds, assetIds])
  const marqueeCount = draftIds?.filter(id => marqueeSelectableSet.has(id)).length ?? 0
  const [height, setHeight] = useState(600)

  useLayoutEffect(() => {
    const element = rootRef.current
    if (!element) return
    const measure = () => {
      const rect = element.getBoundingClientRect()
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
    return observeLayoutSize(element, measure)
  }, [])

  // 网格只需要「列数」这个整数，不需要那个连续变化的瓦片尺寸。
  // 用派生订阅拿到列数：拖动滑杆时连续几十帧改尺寸，只有真正跨过换列边界的那几帧
  // 才会让本组件重渲染（理由见 components/ui/library/zoom.ts）。
  const columns = useLibraryTileDerived(
    useCallback((tile: number) => Math.max(1, Math.floor(width / tile)), [width]),
  )
  const columnWidth = Math.max(1, (width - Math.max(0, columns - 1) * TILE_GAP) / columns)
  // 与设计稿一致：方形瓦片无标题行，列间距 TILE_GAP + 行底同值内边距。
  const isMasonry = viewMode === 'masonry'
  const isFit = viewMode === 'fit'
  const rowHeight = Math.round(columnWidth) + TILE_GAP
  const rowCount = Math.ceil(assets.length / columns)
  // 文件夹区固定占用内容区约 1/4 高度，横向滚动展示
  const folderSize = folders.length > 0 ? Math.max(128, Math.min(220, Math.round(Math.max(0, height) / 3.5))) : 0
  const folderCardWidth = Math.max(84, Math.min(176, Math.round(folderSize * 0.78)))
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
  const gridLayoutKey = `${folders.length}:${folderSize}:${pathSegments.join('/')}:${width}`
  const cropScrollMargin = useScrollContentMargin(assetScrollRef, cropRowsRef, `${gridLayoutKey}:${viewMode}:${loading && pending}:${assets.length > 0}`)
  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => assetScrollRef.current,
    scrollMargin: cropScrollMargin,
    estimateSize: () => rowHeight,
    // 常规滚动预取五行；拖动滑块会跨越大量资源，只保留邻行，减少经过区域的卡片挂载。
    overscan: draggingScrollbar ? 1 : 5,
  })
  const rows = virtualizer.getVirtualItems()

  useEffect(() => {
    virtualizer.measure()
  }, [rowHeight, virtualizer])

  // 换查询要回到顶部。必须是 layout effect：被动 effect 跑在 paint 之后，于是「新一批内容」
  // 会先按残留的旧 scrollTop 画出去一帧、再跳回顶部 —— 换栏时那一下「整块闪一下」就是它。
  // 放到 paint 之前，用户只会看到「停在顶部的新内容」，中间那一帧根本不存在。
  useLayoutEffect(() => {
    setContextMenuOpen(false)
    setDraggingScrollbar(false)
    assetScrollRef.current?.scrollTo({ top: 0 })
    virtualizer.scrollToOffset(0)
  }, [resetKey, virtualizer])

  const gridStyle = useMemo(() => ({ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }), [columns])
  // 四个判定都从 `pending`（手上这批内容属不属于当前查询）派生，彼此不要再各自去猜 `loading`：
  // - 有内容但不属于本次查询：原处降级显示，只在计数位报「正在加载」（stale）；
  // - 冷等待（`coldPending`）且手上一条内容都没有：真的还没有任何结果 → 骨架；
  // - 同批资源换看法（换目录 / 改筛选 / 切换「不显示子文件夹」）时，上一批哪怕是个空页也已
  //   经落地过：空页就继续显示空状态，不能因为 `loading` 翻成 true 就切成骨架灰块；
  // - 已经知道结果就是空的（垫上来的缓存页是空页、或请求已落地）→ 直接空状态，不垫灰块。
  const stale = pending && assets.length > 0
  const showSkeleton = loading && pending && coldPending && assets.length === 0
  const isEmpty = !showSkeleton && assets.length === 0
  const locationHeader = (
    <LibraryCountBar
      data-local-library-count-bar=""
      className="px-1.5"
      icon={FolderOpen}
      title={
        <LocalLibraryBreadcrumb segments={pathSegments} rootCount={pathRootCount} sourcePath={pathIsSelection}
          label={pathIsSelection ? copy.selectedFilePath : copy.currentFolderPath} onOpen={onOpenFolderPath} />
      }
      count={
        // 只要这批资源还不属于本次查询（`pending`），计数就不是「本次结果」：旧内容原地保留、
        // 或者空页继续显示空态等结果 —— 这会儿的 total 还是上一次查询的数，换成加载指示。
        pending ? (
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
      action={<CountBarCheckbox checked={directFolderOnly} onChange={onDirectFolderOnlyChange}>{copy.hideSubfolderPhotos}</CountBarCheckbox>}
    />
  )

  // 骨架铺满一屏即可：多铺的部分用户根本看不到，只是多挂几十个节点。列数与行高跟真实网格
  // 同一套（见下面的 gridStyle），数据落地时原地换人，不发生布局跳动。
  const skeletonRows = Math.max(2, Math.min(12, Math.ceil((height || rowHeight * 4) / rowHeight)))
  const skeletonCells = skeletonRows * Math.max(1, columns)
  const activeIds = useMemo(() => new Set(assets.filter(asset => asset.availability === 'active').map(asset => asset.id)), [assets])
  // 整个资源库共用的浏览偏好（不是单个本地库的设置）：订阅 store，值变了才会让卡片重渲染。
  const captionPlacement = usePreferences((state) => state.libraryCaptionPlacement)
  const showTypeBadge = usePreferences((state) => state.libraryShowTypeBadge)
  // 瓦片外壳圆角：圆角 / 直角同样是整个资源库共用的一份偏好。
  const corners = usePreferences((state) => state.libraryTileCorners)
  const captionBelow = captionPlacement === 'below'
  // 让卡片上的 memo 真正生效：这些回调在页面里是每次渲染都新建的普通函数，
  // 若原样透传，任何一次父渲染都会重算全部卡片（见 hooks/useStableHandlers）。
  const handlers = useStableHandlers({
    getDragIds: (assetId: string) => selectedIdSet.has(assetId) ? displayedSelectedIds.filter(id => activeIds.has(id)) : [assetId],
    onSelect, onOpen, onOpenInFileManager, onRevealInSidebar, onSearchByImage, onClipboard, onUpload, onUploadSettings, onUploadToStorage,
    onRefreshStorageSources, onDelete, onRename, onMove, onRestore, onRetryPreview, onRecheckMissing, onRemoveMissing,
  })
  const renderAssetCard = useCallback((asset: LocalAsset) => (
    <AssetCard key={asset.id} asset={asset} getDragIds={handlers.getDragIds} selected={selectedIdSet.has(asset.id)} focused={focusedId === asset.id} copy={copy} viewMode={viewMode} captionBelow={captionBelow} showTypeBadge={showTypeBadge} corners={corners}
      onSelect={handlers.onSelect} onOpen={handlers.onOpen} />
    // 引用必须恒定：完整比例视图按行虚拟化后，它的子组件在拖动缩放滑杆时会逐帧重渲染，
    // 这里若每次新建函数，卡片的 memo 会被击穿，虚拟化省下的开销又还回去了。
  ), [captionBelow, copy, corners, focusedId, handlers, selectedIdSet, showTypeBadge, viewMode])
  const folderStrip = folderSize > 0 && (
    <div
      className="shrink-0 border-b"
      style={{ borderColor: 'color-mix(in srgb, var(--border) 65%, transparent)' }}
    >
      <ScrollArea contentClassName="flex w-max items-stretch gap-2.5 px-1.5 py-1.5" orientation="horizontal">
        {folders.map((folder) => (
          <FolderStripCard key={folder.id} folder={folder} copy={copy} onOpen={onOpenFolder} cardWidth={folderCardWidth} folderSize={folderSize}
            interactions={folderInteractions?.(folder)} highlighted={folderDropTarget === folder.relativePath} />
        ))}
      </ScrollArea>
    </div>
  )
  return (
    <ContextMenu open={contextMenuOpen && !!contextMenuAsset} onOpenChange={setContextMenuOpen}>
      <ContextMenuTrigger
        asChild
        onContextMenu={(event) => {
          const card = (event.target as Element).closest('[data-local-asset-id]')
          if (!card) {
            event.preventDefault()
            return
          }
          const id = card.getAttribute('data-local-asset-id')
          const asset = assets.find((item) => item.id === id)
          if (asset && !selectedIdSet.has(asset.id)) onSelect(asset)
          setContextMenuAssetId(id)
        }}
        onPointerDown={(event) => {
          if (event.pointerType === 'mouse') return
          setContextMenuOpen(false)
          const card = (event.target as Element).closest('[data-local-asset-id]')
          setContextMenuAssetId(card?.getAttribute('data-local-asset-id') ?? null)
        }}
      >
        <div
          ref={rootRef}
          className="relative flex h-full min-h-0 flex-col overflow-hidden"
          data-local-library-guide="grid"
          onClickCapture={captureMarqueeClick}
          onClick={(event) => clearLibrarySelectionOnBackground(event, onClearSelection)}
          onKeyDown={(event) => {
            if (draftIds !== null) { event.preventDefault(); event.stopPropagation(); return }
            handleLibrarySelectionKey(event, onSelectAll, onClearSelection)
          }}
          onPointerDownCapture={(event) => {
            if (viewMode === 'crop' && event.button === 0 && (event.target as Element).closest('[data-slot="scroll-area-scrollbar"][data-orientation="vertical"]')) {
              setDraggingScrollbar(true)
            }
          }}
          onPointerUpCapture={() => setDraggingScrollbar(false)}
          onPointerCancelCapture={() => setDraggingScrollbar(false)}
          onLostPointerCapture={() => setDraggingScrollbar(false)}
        >
          {draftIds !== null && <div className="pointer-events-none absolute bottom-16 left-1/2 z-30 -translate-x-1/2 rounded-lg border border-border bg-card px-3 py-2 text-xs font-medium shadow-lg" data-marquee-count="">
            {copy.selectedCountLabel} {marqueeCount.toLocaleString()}
          </div>}
          <LibraryScrollArea viewportRef={assetScrollRef} data-local-library-asset-viewport="">
            <LibraryPreviewFocus previewId={previewId} scopeKey={resetKey} enabled={!pending}
              items={assets} getAspectRatio={localAssetAspectRatio} viewMode={viewMode} width={width}
              scrollRef={assetScrollRef} gridRef={gridRef} />
            {locationHeader}
            {folderStrip}
            {/* 换目录/换侧栏时这批资源还是上一次查询的：留在原处等新数据落地，不做淡出/压暗
                （那一下渐变观感不好，本地库回得快时反而更扎眼）。 */}
            {/* isolate：网格内容自成层叠上下文，卡片内部的角标 / 复选框（z-10 / z-20 / z-30）不会压住上方的粘性计数栏。 */}
            <LibraryGridContent ref={gridRef} className={folderSize > 0 ? 'isolate pt-2' : 'isolate'} aria-busy={pending}>
            {showSkeleton ? (
              // 骨架与真实网格共用同一份 gridStyle 与行高：数据落地时不发生布局跳动。
              // 用一整块 animate-pulse 而不是每格各自动画 —— 那是同一个合成层上的一次透明度变化。
              <div className="grid animate-pulse" style={{ ...gridStyle, gap: TILE_GAP }} aria-hidden="true">
                {Array.from({ length: skeletonCells }, (_, index) => (
                  <div key={index} className="rounded-lg bg-secondary/70" style={{ height: Math.max(1, rowHeight - TILE_GAP) }} />
                ))}
              </div>
            ) : isEmpty ? (
              <LibraryEmptyStateBlock
                icon={FileImage}
                title={emptyTitle || copy.empty}
                description={emptyHint || copy.emptyHint}
              />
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
                    containerWidth={width}
                    scrollRef={assetScrollRef}
                    layoutKey={gridLayoutKey}
                    renderItem={renderAssetCard}
                  />
                ) : (
                  <div ref={cropRowsRef} className="relative" style={{ height: virtualizer.getTotalSize() }}>
                    {rows.map((row) => {
                      const start = row.index * columns
                      const rowAssets = assets.slice(start, start + columns)
                      // 不挂 virtualizer.measureElement：行高是固定值（rowHeight = 列宽 + gap），
                      // 每行还显式写了 height，量出来的永远是这个数。挂上去反而让每次行挂载/卸载都
                      // 读一次 getBoundingClientRect（同步重排），快速滚动时每帧要做十几次，
                      // 主线程被占满 → 新进入视口的行来不及栅格化 → 浏览区露白。
                      return (
                        <div key={row.key} className="absolute left-0 top-0 grid w-full"
                          style={{ ...gridStyle, gap: TILE_GAP, paddingBottom: TILE_GAP, height: rowHeight, transform: `translateY(${row.start - cropScrollMargin}px)`, contain: 'layout style' }}>
                          {rowAssets.map((asset) => renderAssetCard(asset))}
                        </div>
                      )
                    })}
                  </div>
                )}
              </>
            )}
            </LibraryGridContent>
          </LibraryScrollArea>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        {contextMenuAsset && (
          <AssetContextMenuItems
            {...handlers}
            asset={contextMenuAsset}
            copy={copy}
            canUpload={canUpload}
            storageSources={storageSources}
            storageSourcesLoading={storageSourcesLoading}
            imageSearchReason={imageSearchReason}
          />
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
}
