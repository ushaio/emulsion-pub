import {
  Copy,
  FilePenLine,
  FolderInput,
  FolderSearch2,
  ListTree,
  Loader2,
  RefreshCw,
  RotateCcw,
  ScanSearch,
  Settings2,
  Trash2,
  Upload,
} from 'lucide-react'
import {
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from '@/components/ui/ContextMenu'
import { isPhotoAsset } from '@/features/library/local/types'
import type { LocalAsset } from '@/features/library/local/types'
import type * as wailsTypes from '@/../bindings/mo-gallery-desktop/types/models'
import type { LocalLibraryCopy } from '@/features/library/local/copy'

/**
 * 资源库里的单个资源右键菜单需要的上下文：资源网格与相似图检查面板共用这一份，
 * 两处菜单的条目、可用性与文案因此永远一致。
 */
export interface LocalAssetContextMenuProps {
  copy: LocalLibraryCopy
  canUpload: boolean
  storageSources: wailsTypes.StorageSourceDTO[]
  storageSourcesLoading: boolean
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

export function AssetContextMenuItems({
  asset, copy, canUpload, storageSources, storageSourcesLoading,
  onOpenInFileManager, onRevealInSidebar, onSearchByImage, imageSearchReason, onClipboard, onUpload, onUploadSettings, onUploadToStorage,
  onRefreshStorageSources, onDelete, onRename, onMove, onRestore, onRetryPreview, onRecheckMissing, onRemoveMissing,
}: LocalAssetContextMenuProps & { asset: LocalAsset }) {
  const missing = asset.availability === 'missing'
  const trashed = asset.availability === 'trashed'
  const isPhoto = isPhotoAsset(asset)
  const previewUnavailable = asset.availability === 'active' && asset.previewStatus === 'unavailable'

  return (
    <>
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
    </>
  )
}
