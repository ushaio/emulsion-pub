import { ScrollArea } from '@/components/ui/scroll-area'
import { useRef, useState } from 'react'
import { FolderOpen, ImagePlus, Loader2 } from 'lucide-react'
import { toast } from 'sonner'

import { t } from '@/lib/i18n'
import { Button } from '@/components/ui/button'
import { saveZineAssetBlob } from '@/lib/zine/project/store'
import type { ZineAsset } from '@/lib/zine/types'
import { usePreferences } from '@/store/preferences'
import { useZineStore } from '@/store/zine'

import { TrayThumb } from './TrayThumb'

interface PhotoTrayLocalImportProps {
  onPickAsset: (asset: ZineAsset) => void
  onDragAsset: (asset: ZineAsset) => void
  controlsOnly?: boolean
  compact?: boolean
}

function createLocalAssetId() {
  return crypto.randomUUID?.() ?? `local_${Date.now()}_${Math.random().toString(36).slice(2)}`
}

function getImageSize(src: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const image = new Image()
    image.onload = () => resolve({ width: image.naturalWidth || 0, height: image.naturalHeight || 0 })
    image.onerror = () => resolve({ width: 0, height: 0 })
    image.src = src
  })
}

const EMPTY_ZINE_ASSETS: ZineAsset[] = []

export function selectZineProjectAssets(project: { assets: ZineAsset[] } | null | undefined) {
  return project?.assets ?? EMPTY_ZINE_ASSETS
}

export function PhotoTrayLocalImport({ onPickAsset, onDragAsset, controlsOnly = false, compact = false }: PhotoTrayLocalImportProps) {
  const { language } = usePreferences()
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [importing, setImporting] = useState(false)
  const projectAssets = useZineStore((state) => selectZineProjectAssets(state.project))
  const assets = projectAssets.filter((asset) => asset.source === 'local')
  const addAsset = useZineStore((state) => state.addAsset)

  async function importFiles(files: FileList | null) {
    if (!files?.length) return

    setImporting(true)
    try {
      for (const file of Array.from(files)) {
        const id = createLocalAssetId()
        const blobId = id
        const previewUrl = URL.createObjectURL(file)
        const { width, height } = await getImageSize(previewUrl)
        const asset: ZineAsset = {
          id,
          source: 'local',
          origin: 'local-file',
          blobId,
          fileName: file.name,
          width,
          height,
          previewUrl,
          fullUrl: previewUrl,
          createdAt: Date.now(),
        }

        await saveZineAssetBlob(blobId, file)
        addAsset(asset)
      }
    } catch {
      toast.error(t('admin.zine_import_failed', language))
    } finally {
      setImporting(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  const importControls = (
    <div className="flex min-w-0 shrink-0 flex-col items-stretch gap-1.5">
      {/* 隐藏的文件选择器不是可视控件，保留原生 input（type=file 无法用 Nova Input 代理） */}
      <input ref={inputRef} type="file" accept="image/*" multiple className="hidden" onChange={(event) => void importFiles(event.target.files)} />
      <Button
        type="button"
        variant="outline"
        className={`min-w-0 justify-center gap-1 py-2 font-medium disabled:cursor-wait disabled:opacity-60 ${compact ? 'h-auto px-1 text-[10px]' : 'h-auto px-3 text-xs'}`}
        onClick={() => inputRef.current?.click()}
        disabled={importing}
      >
        {importing ? <Loader2 className="size-3.5 animate-spin" /> : <FolderOpen className="size-3.5" />}
        <span className="truncate">{importing ? t('admin.zine_importing', language) : t('admin.zine_import_local', language)}</span>
      </Button>
    </div>
  )

  if (controlsOnly) return importControls

  return (
    <div className="flex h-full min-w-0 flex-col gap-3">
      {importControls}

      {assets.length === 0 ? (
        <div
          className="flex h-full min-w-0 flex-1 items-center justify-center gap-2 rounded-lg border border-dashed text-xs"
          style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}
        >
          <ImagePlus size={14} />
          {t('admin.zine_local_empty', language)}
        </div>
      ) : (
        <ScrollArea className="min-h-0 min-w-0 flex-1" contentClassName="grid grid-cols-2 content-start gap-2 pb-1">
            {assets.map((asset) => (
            <TrayThumb key={asset.id} asset={asset} sourceLabel={t('admin.zine_source_local_file', language)} onPick={() => onPickAsset(asset)} onDragAsset={() => onDragAsset(asset)} />
          ))}
        </ScrollArea>
      )}
    </div>
  )
}
