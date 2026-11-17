'use client'

import { useState } from 'react'
import { Settings2, X } from 'lucide-react'
import type { CompressionMode, CompressionFormat } from '@/lib/upload/compress'
import { normalizeCompressionMode, normalizeCompressionFormat } from '@/lib/upload/compress'
import { UploadParamsPanel, type UploadParamsSettings } from './UploadParamsPanel'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

export interface UploadSettings {
  maxSizeMB?: number
  title?: string
  storyId?: string
  storageProvider?: string
  storageSourceId?: string
  storagePath?: string
  storagePathFull?: boolean
  compressionMode?: CompressionMode
  compressionFormat?: CompressionFormat
  showFlag?: boolean
  stripGps?: boolean
  tags?: string[]
  albumIds?: string[]

  albumId?: string
}

interface ImageUploadSettingsModalProps {
  isOpen: boolean
  onClose: () => void
  onConfirm: (settings: UploadSettings) => void
  pendingCount: number
  t: (key: string) => string
  initialSettings?: UploadSettings
  confirmLabel?: string
  currentStoryId?: string
}

function getInitialTags(initialSettings?: UploadSettings) {
  return initialSettings?.tags?.length ? initialSettings.tags : []
}

function getInitialAlbumIds(initialSettings?: UploadSettings) {
  if (initialSettings?.albumIds?.length) return initialSettings.albumIds
  if (initialSettings?.albumId) return [initialSettings.albumId]
  return []
}

/**
 * 弹窗自己的 settings 形状 → 共用面板的参数形状。
 * 两边的差别只有压缩/GPS 两个开关的命名（compressionMode/stripGps 对 compressEnabled/stripGPS）。
 */
function getInitialUploadSettings(initialSettings?: UploadSettings): UploadParamsSettings {
  const compressionMode = normalizeCompressionMode(initialSettings?.compressionMode ?? 'compress')
  const compressionFormat = normalizeCompressionFormat(initialSettings?.compressionFormat)
  return {
    title: initialSettings?.title ?? '',
    tags: getInitialTags(initialSettings),
    storyId: initialSettings?.storyId ?? '',
    filmRollId: '',
    albumIds: getInitialAlbumIds(initialSettings),
    storageSourceId: initialSettings?.storageSourceId ?? '',
    storagePluginId: '',
    storagePath: initialSettings?.storagePath ?? '',
    storagePathFull: Boolean(initialSettings?.storagePathFull),
    compressEnabled: compressionMode !== 'none',
    compressionFormat,
    maxSizeMB: initialSettings?.maxSizeMB ?? 0,
    showFlag: initialSettings?.showFlag ?? true,
    stripGPS: Boolean(initialSettings?.stripGps),
  }
}

/**
 * 上传参数弹窗。
 *
 * 外壳换成 Nova 的 Dialog（Radix）：portal、遮罩、居中、Escape、焦点陷阱与
 * 滚动锁定都由弹窗组件提供，原先手写的 keydown 焦点循环与 createPortal 已删除。
 * 内容区仍是同一个 UploadParamsPanel，外面套一层可滚动的 flex 容器。
 */
export function ImageUploadSettingsModal(props: ImageUploadSettingsModalProps) {
  const { isOpen, onClose } = props

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="z-[121] flex max-h-[90vh] w-full sm:max-w-2xl flex-col gap-0 rounded-lg bg-background p-0 outline-none"
      >
        <ImageUploadSettingsModalContent key={JSON.stringify(props.initialSettings ?? {})} {...props} />
      </DialogContent>
    </Dialog>
  )
}

function ImageUploadSettingsModalContent({
  onClose,
  onConfirm,
  pendingCount,
  t,
  initialSettings,
  confirmLabel,
  currentStoryId,
}: ImageUploadSettingsModalProps) {
  const [uploadSettings, setUploadSettings] = useState<UploadParamsSettings>(() => getInitialUploadSettings(initialSettings))

  const handleConfirm = () => {
    const settingsToSave: UploadSettings = {
      title: uploadSettings.title,
      storyId: uploadSettings.storyId,
      compressionMode: uploadSettings.compressEnabled ? 'compress' : 'none',
      compressionFormat: uploadSettings.compressionFormat,
      showFlag: uploadSettings.showFlag,
      stripGps: uploadSettings.stripGPS,
      tags: uploadSettings.tags,
      albumIds: uploadSettings.albumIds,
    }

    if (uploadSettings.compressEnabled && uploadSettings.maxSizeMB > 0) {
      settingsToSave.maxSizeMB = uploadSettings.maxSizeMB
    }

    if (uploadSettings.storageSourceId) {
      settingsToSave.storageSourceId = uploadSettings.storageSourceId
    }

    if (uploadSettings.storagePath?.trim()) {
      settingsToSave.storagePath = uploadSettings.storagePath.trim()
    }

    if (uploadSettings.storagePathFull) {
      settingsToSave.storagePathFull = true
    }

    onConfirm(settingsToSave)
    onClose()
  }

  return (
    <>
      {/* Header */}
      <DialogHeader className="flex-row items-start gap-3 border-b border-border p-5">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary">
          <Settings2 className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <DialogTitle className="text-sm font-semibold">{t('admin.upload_settings')}</DialogTitle>
          <DialogDescription className="mt-1 text-[11px] leading-relaxed">
            {t('admin.upload_settings_hint')}
          </DialogDescription>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="rounded-full bg-secondary px-2.5 py-1 text-[10px] font-medium text-muted-foreground tabular-nums">
            {pendingCount} {t('admin.files')}
          </span>
          <Button type="button" variant="ghost" size="icon-sm" onClick={onClose} aria-label={t('common.close')}>
            <X className="h-4 w-4" />
          </Button>
        </div>
      </DialogHeader>

      {/* Content：与图片上传页同一份表单 */}
      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        <UploadParamsPanel
          mode="digital"
          fileCount={pendingCount}
          onSettingsChange={setUploadSettings}
          initialSettings={getInitialUploadSettings(initialSettings)}
          hideStorySelector={!!currentStoryId}
          initialStoryId={currentStoryId}
        />
      </div>

      {/* Footer */}
      <DialogFooter className="mx-0 mb-0 flex-row justify-end gap-2 border-t border-border bg-background px-5 py-4 sm:justify-end">
        <Button
          onClick={onClose}
          variant="outline"
          size="none"
          className="min-w-28 rounded-md px-6 py-2 text-xs"
        >
          {t('common.cancel')}
        </Button>
        <Button
          onClick={handleConfirm}
          variant="default"
          size="none"
          className="min-w-36 rounded-md px-6 py-2 text-xs"
          disabled={!uploadSettings.storageSourceId}
        >
          {confirmLabel || t('admin.confirm_upload')}
        </Button>
      </DialogFooter>
    </>
  )
}
