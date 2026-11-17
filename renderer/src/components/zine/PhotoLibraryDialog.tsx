import { useCallback, useState } from 'react'
import { Cloud, HardDrive, X } from 'lucide-react'

import { t } from '@/lib/i18n'
import { resolveAssetUrl } from '@/lib/api/core'
import type { ZineAsset } from '@/lib/zine/types'
import { usePreferences } from '@/store/preferences'
import { CloudLibrary } from '@/features/library/cloud/CloudLibrary'
import { LocalLibrary } from '@/features/library/local/LocalLibrary'
import type { LocalAsset } from '@/features/library/local/types'
import type { Photo } from '@/types/index'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'


export type LibrarySource = 'cloud' | 'local-library'

interface PhotoLibraryDialogBaseProps {
  source: LibrarySource | null
  onClose: () => void
  /**
   * 弹窗内可切换的取图来源（顶部 tab）。缺省只含当前 source，不显示切换控件。
   * 调用方按可用性裁剪（未连接站点时不传 'cloud'）。
   */
  sources?: LibrarySource[]
  /**
   * 用户切换来源时通知父级；父级必须同步更新受控的 source，
   * 否则下一次渲染会因 source 未变而把选择切回来。
   */
  onSourceChange?: (source: LibrarySource) => void
}

interface ZinePhotoLibraryDialogProps extends PhotoLibraryDialogBaseProps {
  existingAssets: ZineAsset[]
  onImportAssets: (assets: ZineAsset[]) => void
  existingPhotoIds?: never
  onImportPhotos?: never
}

interface CloudPhotoLibraryDialogProps extends PhotoLibraryDialogBaseProps {
  source: 'cloud' | null
  existingPhotoIds: string[]
  onImportPhotos: (photos: Photo[]) => void
  existingAssets?: never
  onImportAssets?: never
}

/** 本地资源库导入（如叙事编辑器离线选图）：返回原始 LocalAsset，由调用方决定落地方式 */
interface LocalPhotoLibraryDialogProps extends PhotoLibraryDialogBaseProps {
  source: 'local-library' | null
  existingLocalAssetIds?: string[]
  onImportLocalAssets: (assets: LocalAsset[]) => void
  existingPhotoIds?: never
  onImportPhotos?: never
  existingAssets?: never
  onImportAssets?: never
}

/**
 * 双来源：云端与本地资源库都可选，在弹窗内切换，各有独立回调。
 * 编辑器素材库用这个变体 —— 已连接站点时两个入口都开；未连接时只留本地资源库。
 */
interface DualPhotoLibraryDialogProps extends PhotoLibraryDialogBaseProps {
  existingPhotoIds?: string[]
  onImportPhotos?: (photos: Photo[]) => void
  onImportLocalAssets?: (assets: LocalAsset[]) => void
  existingAssets?: never
  onImportAssets?: never
  existingLocalAssetIds?: never
}

type PhotoLibraryDialogProps =
  | ZinePhotoLibraryDialogProps
  | CloudPhotoLibraryDialogProps
  | LocalPhotoLibraryDialogProps
  | DualPhotoLibraryDialogProps

function cloudPhotoToZineAsset(photo: Photo): ZineAsset {
  return {
    id: `library_${photo.id}`,
    source: 'library',
    origin: 'cloud-library',
    libraryPhotoId: photo.id,
    fileName: photo.title || photo.id,
    width: photo.width || 0,
    height: photo.height || 0,
    previewUrl: resolveAssetUrl(photo.thumbnailUrl || photo.url),
    fullUrl: resolveAssetUrl(photo.url),
    createdAt: Date.now(),
  }
}

function localPhotoToZineAsset(asset: LocalAsset): ZineAsset {
  return {
    id: `local-library_${asset.id}`,
    source: 'library',
    origin: 'local-library',
    libraryPhotoId: asset.id,
    fileName: asset.displayTitle || asset.fileName,
    width: asset.width,
    height: asset.height,
    previewUrl: asset.thumbnailUrl || asset.previewUrl,
    fullUrl: asset.originalUrl,
    createdAt: Date.now(),
  }
}

/**
 * 选图弹窗（云端 / 本地资源库）。
 *
 * 外壳从手写 `fixed inset-0` + motion 换成 Nova 的 Dialog：遮罩、portal、
 * Escape 关闭、焦点陷阱与滚动锁定都交给 Radix，原先手写的 Escape 监听已删除。
 * 注意遮罩现在由 DialogContent 内部的 Nova 遮罩提供（固定 z-50 + 轻量
 * backdrop-blur），本文件不再能单独控制遮罩的滤镜；面板自身的层级仍用
 * z-[121]，与其它浮层保持原有先后关系。
 *
 * 尺寸沿用原先的 `min(90vh,900px) × min(96vw,1400px)`，因此在 DialogContent 上
 * 把 Nova 默认的 max-width 全部中和掉（max-w-none / sm:max-w-none）。
 */
export function PhotoLibraryDialog(props: PhotoLibraryDialogProps) {
  const { source, onClose, sources, onSourceChange } = props
  const language = usePreferences((state) => state.language)
  const [selectedCloudPhotos, setSelectedCloudPhotos] = useState<Photo[]>([])
  const [selectedLocalAssets, setSelectedLocalAssets] = useState<LocalAsset[]>([])
  const [selectionSource, setSelectionSource] = useState(source)

  // 受控同步：父级改变 source（打开/关闭/换源）时对齐内部状态并清空选择
  if (source !== selectionSource) {
    setSelectionSource(source)
    setSelectedCloudPhotos([])
    setSelectedLocalAssets([])
  }

  const handleCloudSelection = useCallback((photos: Photo[]) => {
    setSelectedCloudPhotos(photos)
  }, [])
  const handleLocalSelection = useCallback((assets: LocalAsset[]) => {
    setSelectedLocalAssets(assets)
  }, [])

  /** 只有多来源且父级能同步受控值时才显示切换 tab */
  const availableSources = sources && sources.length > 1 && onSourceChange ? sources : []
  const handleSwitchSource = useCallback((next: LibrarySource) => {
    setSelectionSource(next)
    setSelectedCloudPhotos([])
    setSelectedLocalAssets([])
    onSourceChange?.(next)
  }, [onSourceChange])

  const existingCloudIds = 'existingPhotoIds' in props
    ? (props.existingPhotoIds ?? [])
    : 'existingAssets' in props
      ? (props.existingAssets ?? [])
        .filter((asset) => asset.origin === 'cloud-library' || (!asset.origin && asset.id.startsWith('library_')))
        .map((asset) => asset.libraryPhotoId ?? asset.id.replace(/^library_/, ''))
      : []
  const existingLocalIds = 'existingLocalAssetIds' in props
    ? (props.existingLocalAssetIds ?? [])
    : 'existingAssets' in props
      ? (props.existingAssets ?? [])
        .filter((asset) => asset.origin === 'local-library' || (!asset.origin && asset.id.startsWith('local-library_')))
        .map((asset) => asset.libraryPhotoId ?? asset.id.replace(/^local-library_/, ''))
      : []

  if (!source || typeof document === 'undefined') return null

  const cloud = source === 'cloud'
  const title = t(cloud ? 'admin.zine_import_cloud' : 'admin.zine_import_local_library', language)
  const Icon = cloud ? Cloud : HardDrive
  const selectedCount = cloud ? selectedCloudPhotos.length : selectedLocalAssets.length
  function handleImport() {
    if (cloud) {
      if ('onImportPhotos' in props) props.onImportPhotos?.(selectedCloudPhotos)
      else if ('onImportAssets' in props) props.onImportAssets?.(selectedCloudPhotos.map(cloudPhotoToZineAsset))
    } else {
      if ('onImportLocalAssets' in props) props.onImportLocalAssets?.(selectedLocalAssets)
      else if ('onImportAssets' in props) props.onImportAssets?.(selectedLocalAssets.map(localPhotoToZineAsset))
    }
    onClose()
  }

  return (
    <Dialog
      open={Boolean(source)}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="z-[121] flex h-[min(90vh,900px)] w-[min(96vw,1400px)] sm:max-w-none flex-col gap-0 overflow-hidden rounded-lg border border-border bg-background p-0 shadow-2xl ring-0"
      >
        <DialogHeader className="flex h-12 shrink-0 flex-row items-center gap-2 border-b border-border px-4">
          <Icon size={16} className="text-muted-foreground" />
          <DialogTitle className="min-w-0 max-w-[40%] truncate text-sm font-semibold">{title}</DialogTitle>
          {availableSources.length > 1 ? (
            <div className="flex shrink-0 items-center gap-0.5 rounded-md border border-border p-0.5">
              {availableSources.map((item) => {
                const active = item === source
                const SourceIcon = item === 'cloud' ? Cloud : HardDrive
                return (
                  <Button
                    key={item}
                    type="button"
                    variant="ghost"
                    onClick={() => handleSwitchSource(item)}
                    aria-pressed={active}
                    className={cn(
                      'flex h-auto items-center gap-1.5 rounded px-2 py-1 text-[11px] font-medium transition-colors hover:bg-transparent',
                      active
                        ? 'bg-accent text-accent-foreground hover:bg-accent hover:text-accent-foreground'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <SourceIcon className="size-3" />
                    {t(item === 'cloud' ? 'admin.zine_source_cloud' : 'admin.zine_source_local_library', language)}
                  </Button>
                )
              })}
            </div>
          ) : null}
          <div className="min-w-0 flex-1" />
          <Button type="button" variant="ghost" size="icon" onClick={onClose} aria-label={t('common.close', language)} title={t('common.close', language)} className="size-8 rounded-md">
            <X className="size-4" />
          </Button>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-hidden">
          {cloud ? (
            <CloudLibrary selectionMode existingPhotoIds={existingCloudIds} onSelectionChange={handleCloudSelection} />
          ) : (
            <LocalLibrary selectionMode existingAssetIds={existingLocalIds} onSelectionChange={handleLocalSelection} />
          )}
        </div>
        <DialogFooter className="mx-0 mb-0 flex shrink-0 flex-row items-center justify-between gap-3 border-t border-border bg-transparent px-4 py-3 sm:justify-between">
          <span className="text-xs text-muted-foreground">{t('admin.zine_selected_count', language, { count: selectedCount })}</span>
          <Button type="button" size="sm" disabled={selectedCount === 0} onClick={handleImport} className="rounded-md px-4">
            {t('admin.zine_import_selected', language)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
