import { ContextMenuItem } from '@/components/ui/ContextMenu'
import type { ReactNode } from 'react'
import { Copy, FolderSearch2, Info } from 'lucide-react'
import { toast } from 'sonner'
import { PhotoPreviewFrame } from '@/components/admin/PhotoPreviewFrame'
import { isPhotoAsset, isPlayableAsset, isEditableImageAsset } from '@/features/library/local/types'
import type { LocalAsset, LocalAssetClip } from '@/features/library/local/types'
import type { LocalLibraryCopy } from '@/features/library/local/copy'
import { MediaPlayerFrame } from './MediaPlayerFrame'
import { FilePreviewFrame } from './FilePreviewFrame'
import { assetDiskPath } from './workbench-shared'

interface Props {
  asset: LocalAsset
  copy: LocalLibraryCopy
  onClose: () => void
  onOpenSystem: (asset: LocalAsset) => void
  /** 资源库根目录（绝对路径）：预览顶栏次行显示完整路径，点击复制。 */
  rootPath?: string
  onPrevious?: () => void
  onNext?: () => void
  hasPrevious?: boolean
  hasNext?: boolean
  /** When set, the player opens playing just this clip's range. */
  initialClip?: { startMs: number, endMs: number, title?: string } | null
  onClipsChanged?: (assetId: string, clips: LocalAssetClip[]) => void
  /** Opens the crop/rotate editor. Only offered for formats the backend can rewrite. */
  onEdit?: (asset: LocalAsset) => void
  /** Opens the AI repaint panel (same format gate as the editor). */
  onRepaint?: (asset: LocalAsset) => void
  /** Suppressed while the crop view is active, so Escape does not close both. */
  keysEnabled?: boolean
  /** Del 键触发删除确认弹窗。 */
  onDelete?: (asset: LocalAsset) => void
  /** 图片区域右键菜单：复制到剪贴板 / 属性（详情面板）/ 打开所在位置。 */
  onClipboard?: (asset: LocalAsset) => void
  onProperties?: (asset: LocalAsset) => void
  onOpenInFileManager?: (asset: LocalAsset) => void
  /** 同一外壳里的另一个视图（裁剪）：给了就取代预览的顶栏与正文。 */
  overlay?: ReactNode
}

export function LocalLibraryPreview({ asset, copy, rootPath = '', onClose, onOpenSystem, onPrevious, onNext, hasPrevious = false, hasNext = false, initialClip = null, onClipsChanged, onEdit, onRepaint, keysEnabled = true, onDelete, onClipboard, onProperties, onOpenInFileManager, overlay }: Props) {
  const isPhoto = isPhotoAsset(asset)

  const contextMenu = onClipboard || onProperties || onOpenInFileManager ? (
    <>
      {onClipboard && <ContextMenuItem onSelect={() => onClipboard(asset)}><Copy size={14} />{copy.copyAsset}</ContextMenuItem>}
      {onProperties && <ContextMenuItem onSelect={() => onProperties(asset)}><Info size={14} />{copy.assetProperties}</ContextMenuItem>}
      {onOpenInFileManager && <ContextMenuItem onSelect={() => onOpenInFileManager(asset)}><FolderSearch2 size={14} />{copy.openInFileManager}</ContextMenuItem>}
    </>
  ) : undefined

  if (isPlayableAsset(asset)) {
    // 刻意不挂 key={asset.id}：播放器内部只换 src、不重建 `<video>`，切下一个
    // 资源时保留了已经缓冲/解出的画面，也不会把整块外壳重新挂载一遍。
    return <MediaPlayerFrame
      target={asset}
      copy={copy}
      rootPath={rootPath}
      initialClip={initialClip}
      onClose={onClose}
      onOpenSystem={() => onOpenSystem(asset)}
      onPrevious={onPrevious}
      onNext={onNext}
      hasPrevious={hasPrevious}
      hasNext={hasNext}
      onClipsChanged={(clips) => onClipsChanged?.(asset.id, clips)}
    />
  }

  if (!isPhoto) {
    return <FilePreviewFrame key={asset.originalUrl} asset={asset} copy={copy} rootPath={rootPath} onClose={onClose}
      onOpenSystem={() => onOpenSystem(asset)} onPrevious={onPrevious} onNext={onNext}
      hasPrevious={hasPrevious} hasNext={hasNext} keysEnabled={keysEnabled}
      contextMenu={contextMenu} onDelete={onDelete ? () => onDelete(asset) : undefined} />
  }

  // 顶栏次行显示完整磁盘路径（没有根目录时退回库内相对路径），点击即复制。
  const diskPath = rootPath ? assetDiskPath(asset, rootPath) : asset.relativePath
  const copyDiskPath = () => {
    void navigator.clipboard.writeText(diskPath)
      .then(() => toast.success(copy.copied))
      .catch(() => toast.error(copy.copyPathFailed))
  }

  const previewPending = asset.previewStatus === 'pending' || asset.previewStatus === 'generating'
  const rawFormats = new Set(['cr2', 'cr3', 'nef', 'arw', 'dng', 'raf', 'rw2', '3fr', 'orf', 'srw', 'pef'])
  const isRaw = rawFormats.has(asset.format.toLowerCase())
  const originalOrientation = 1
  const frameCopy = {
    zoomOut: copy.zoomOut, resetZoom: copy.resetZoom, zoomIn: copy.zoomIn,
    close: copy.close, previous: copy.previous, next: copy.next, loading: copy.loadingOriginal, originalUnavailable: copy.originalUnavailable,
    rotateClockwise: copy.original.startsWith('Original') ? 'Rotate clockwise' : '顺时针旋转',
    rotateCounterclockwise: copy.original.startsWith('Original') ? 'Rotate counterclockwise' : '逆时针旋转',
    retry: copy.retry,
    edit: copy.editImage,
    repaint: copy.repaintImage,
  }

  // 刻意**不**给 PhotoPreviewFrame 挂 key={asset.id}：这一层是满视口的黑面，
  // 换一张图就把它整个卸掉重建，等于让合成器重新把整窗栅格化一遍（上下切图时
  // 最明显）。组件内部本来就有按 src 变化复位缩放/偏移/旋转的 effect，不需要靠
  // remount 重置状态。视频播放器仍挂 key —— 那里要的是 <video> 元素彻底换掉。
  return <PhotoPreviewFrame
    title={asset.displayTitle || asset.fileName}
    subtitle={diskPath}
    onSubtitleClick={copyDiskPath}
    originalSrc={isPhoto ? (isRaw ? asset.previewUrl : asset.originalUrl) : undefined}
    originalOrientation={originalOrientation}
    previewSrc={isPhoto && !isRaw && (asset.previewStatus === 'ready' || asset.mimeType === 'image/gif') ? asset.previewUrl : undefined}
    livePhotoVideoSrc={isPhoto && asset.isLivePhoto ? asset.livePhotoVideoUrl : undefined}
    alt={asset.displayTitle || asset.fileName}
    copy={frameCopy}
    onClose={onClose}
    onEdit={onEdit && isEditableImageAsset(asset) ? () => onEdit(asset) : undefined}
    onRepaint={onRepaint && isEditableImageAsset(asset) ? () => onRepaint(asset) : undefined}
    keysEnabled={keysEnabled}
    preferOriginal
    contextMenu={contextMenu}
    overlay={overlay}
    onDelete={onDelete ? () => onDelete(asset) : undefined}
    onPrevious={onPrevious}
    onNext={onNext}
    hasPrevious={hasPrevious}
    hasNext={hasNext}
    fallback={previewPending ? <div className="text-sm text-muted-foreground">{copy.generatingPreview}</div> : undefined}
  />
}
