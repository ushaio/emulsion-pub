import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ChevronLeft, ChevronRight, ExternalLink, FileText, LoaderCircle, RefreshCw, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { SelectDropdown } from '@/components/ui/SelectDropdown'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/ContextMenu'
import { useLightboxBoundedScope } from '@/components/ui/browse-area'
import { cn } from '@/lib/utils'
import { useFilePreviewPluginPreferences } from '@/store/preferences'
import { filePreviewApi } from '../file-preview-api'
import type { FilePreviewProviders } from '../file-preview-api'
import { defaultFilePreviewProvider } from '../file-preview-selection'
import type { LocalAsset } from '../types'
import type { LocalLibraryCopy } from '../copy'
import { assetDiskPath } from './workbench-shared'
import { PluginFilePreview } from './PluginFilePreview'

function previewError(error: unknown, english: boolean) {
  const message = error instanceof Error ? error.message : String(error)
  const messages: Record<string, [string, string]> = {
    FILE_PREVIEW_SOURCE_CHANGED: ['文件已变化，请刷新资源库后重新打开。', 'The file changed. Refresh the library and reopen it.'],
    FILE_PREVIEW_UNAVAILABLE: ['预览插件不可用，请检查插件是否已安装并启用。', 'Preview plugin unavailable. Check that it is installed and enabled.'],
    FILE_PREVIEW_UNSUPPORTED: ['所选插件不支持此文件格式。', 'The selected plugin does not support this format.'],
  }
  const code = Object.keys(messages).find(code => message.includes(code))
  return code ? messages[code][english ? 1 : 0] : message
}

export function FilePreviewFrame({ asset, copy, rootPath = '', onClose, onOpenSystem, onPrevious, onNext, hasPrevious, hasNext, keysEnabled = true, contextMenu, onDelete }: {
  asset: LocalAsset; copy: LocalLibraryCopy; rootPath?: string; onClose: () => void; onOpenSystem: () => void
  onPrevious?: () => void; onNext?: () => void; hasPrevious: boolean; hasNext: boolean; keysEnabled?: boolean
  contextMenu?: ReactNode; onDelete?: () => void
}) {
  const frameRef = useRef<HTMLDivElement>(null)
  const bounded = useLightboxBoundedScope(frameRef)
  const english = copy.original.startsWith('Original')
  const extension = asset.extension.toLowerCase()
  // 顶栏次行固定是完整磁盘路径：与照片 / 视频预览同一份算法（见 assetDiskPath），
  // 没有根目录时退回库内相对路径。PSD、PDF 这类「非照片」文件以前直接写 relativePath，
  // 库根目录下的文件于是只剩文件名，打开后看不出它到底在盘上哪儿。
  const title = asset.displayTitle || asset.fileName
  const diskPath = rootPath ? assetDiskPath(asset, rootPath) : asset.relativePath
  const copyDiskPath = () => {
    void navigator.clipboard.writeText(diskPath)
      .then(() => toast.success(copy.copied))
      .catch(() => toast.error(copy.copyPathFailed))
  }
  const rememberedProvider = useFilePreviewPluginPreferences(state => state.providerByExtension[extension])
  const rememberProvider = useFilePreviewPluginPreferences(state => state.rememberProvider)
  // 只在「打开文件」那一刻按上次选择解析默认插件：它不参与拉取依赖，
  // 否则用户在下拉里换完插件（写入存档）会把 provider 列表与正在运行的查看界面重建一遍。
  const remembered = useRef(rememberedProvider)
  remembered.current = rememberedProvider
  const [catalog, setCatalog] = useState<FilePreviewProviders | null>(null)
  const [provider, setProvider] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true); setError(''); setCatalog(null); setProvider('')
    filePreviewApi.providers(asset.originalUrl, controller.signal).then(value => {
      if (controller.signal.aborted) return
      setCatalog(value)
      // 有插件声明支持就自动选中：用户上次手动指定的优先，否则用匹配格式组最窄的那个。
      setProvider(defaultFilePreviewProvider(value.providers, extension, remembered.current))
      setLoading(false)
    }).catch(error => {
      if (controller.signal.aborted) return
      setError(previewError(error, english)); setLoading(false)
    })
    return () => controller.abort()
  }, [asset.originalUrl, extension, revision, english])

  const selected = catalog?.providers.find(item => item.id === provider)
  const chooseProvider = (value: string | string[]) => {
    const id = String(value)
    setProvider(id)
    // 只有用户主动换插件才写入「上次选择」；自动默认不落存档，交给实时计算。
    rememberProvider(extension, id)
  }
  return <div ref={frameRef}>
    <Dialog open modal={!bounded} onOpenChange={open => { if (!open && keysEnabled) onClose() }}>
      <DialogContent portal={false} showCloseButton={false} layerZ={bounded ? 20 : 70} aria-describedby={undefined}
        overlayClassName="hidden"
        className={cn('left-0 top-0 flex max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none bg-background p-0 text-foreground ring-0 border-0 shadow-none duration-0 sm:max-w-none data-open:animate-none data-closed:animate-none', bounded ? 'absolute inset-0 h-full w-full' : 'fixed inset-x-0 bottom-0 top-9 w-full')}
        onInteractOutside={event => event.preventDefault()}
        onEscapeKeyDown={event => { if (!keysEnabled) event.preventDefault() }}
        onKeyDown={event => {
          if (!keysEnabled || event.defaultPrevented || (event.target instanceof Element && event.target.closest('input,textarea,[role="combobox"],[data-slot="popover-content"]'))) return
          if (event.key === 'ArrowLeft' && hasPrevious) { event.preventDefault(); onPrevious?.() }
          if (event.key === 'ArrowRight' && hasNext) { event.preventDefault(); onNext?.() }
          if (event.key === 'Delete' && onDelete) { event.preventDefault(); onDelete() }
        }}>
        <div className="flex shrink-0 items-center gap-2 border-b px-4 py-3">
          <FileText size={20} className="shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate text-sm">{title}</DialogTitle>
            {diskPath && diskPath !== title && (
              <p className="truncate text-xs text-muted-foreground cursor-pointer" title={diskPath} role="button" tabIndex={0}
                onClick={copyDiskPath}
                onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); copyDiskPath() } }}>
                {diskPath}
              </p>
            )}
          </div>
          {catalog && catalog.providers.length > 1
            ? <SelectDropdown ariaLabel={english ? 'Preview plugin' : '预览插件'} value={provider} options={catalog.providers.map(p => ({ value: p.id, label: p.name, meta: p.version }))} onChange={chooseProvider} placeholder={english ? 'Choose a plugin' : '选择预览插件'} triggerClassName="w-36 shrink-0" menuClassName="w-56" />
            : selected ? <span className="max-w-40 shrink-0 truncate text-xs text-muted-foreground" title={selected.name}>{selected.name}</span> : null}
          <Button size="icon-sm" variant="ghost" aria-label={copy.retry} onClick={() => setRevision(value => value + 1)}><RefreshCw /></Button>
          <Button size="icon-sm" variant="ghost" disabled={!hasPrevious} aria-label={copy.previous} onClick={onPrevious}><ChevronLeft /></Button>
          <Button size="icon-sm" variant="ghost" disabled={!hasNext} aria-label={copy.next} onClick={onNext}><ChevronRight /></Button>
          <Button size="icon-sm" variant="ghost" aria-label={english ? 'Open in default app' : '用默认应用打开'} onClick={onOpenSystem}><ExternalLink /></Button>
          {onDelete && <Button size="icon-sm" variant="ghost" aria-label={english ? 'Delete file' : '删除文件'} onClick={onDelete}><Trash2 /></Button>}
          <Button size="icon-sm" variant="ghost" aria-label={copy.close} onClick={onClose}><X /></Button>
        </div>
        <ContextMenu>
          <ContextMenuTrigger asChild disabled={!contextMenu}>
            <div className="flex min-h-0 flex-1 flex-col">
              {loading ? <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground" role="status"><LoaderCircle size={18} />{english ? 'Loading preview…' : '正在读取预览…'}</div> : error ? <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center" role="alert"><p className="max-w-lg text-sm">{error}</p><Button variant="outline" onClick={() => setRevision(value => value + 1)}>{copy.retry}</Button></div> : selected ? <PluginFilePreview key={`${asset.originalUrl}:${selected.id}:${selected.version}:${revision}`} asset={asset} provider={selected} onClose={onClose} shell={{ previous: hasPrevious ? onPrevious : undefined, next: hasNext ? onNext : undefined, delete: onDelete, keyboardEnabled: keysEnabled }} /> : <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-muted-foreground"><FileText size={20} /><p className="text-sm">{catalog?.providers.length ? (english ? 'Choose a preview plugin above.' : '请选择上方的预览插件。') : (english ? 'No enabled preview plugin supports this file format.' : '尚未安装并启用支持此格式的预览插件。')}</p><Button variant="outline" onClick={onOpenSystem}>{english ? 'Open in default app' : '用默认应用打开'}</Button></div>}
            </div>
          </ContextMenuTrigger>
          {contextMenu && <ContextMenuContent>{contextMenu}</ContextMenuContent>}
        </ContextMenu>
      </DialogContent>
    </Dialog>
  </div>
}
