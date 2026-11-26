import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Copy, ExternalLink, FileText, LoaderCircle, RefreshCw, Trash2, WrapText, X } from 'lucide-react'
import { toast } from 'sonner'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { SelectDropdown } from '@/components/ui/SelectDropdown'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/ContextMenu'
import { useLightboxBoundedScope } from '@/components/ui/browse-area'
import { cn } from '@/lib/utils'
import { filePreviewApi } from '../file-preview-api'
import type { FilePreviewProviders, FilePreviewResult } from '../file-preview-api'
import type { LocalAsset } from '../types'
import type { LocalLibraryCopy } from '../copy'
import { FilePreviewContent } from './FilePreviewContent'

function previewError(error: unknown, english: boolean) {
  const message = error instanceof Error ? error.message : String(error)
  const messages: Record<string, [string, string]> = {
    FILE_PREVIEW_TOO_LARGE: ['文件超出预览上限（原文件 1 MiB，解码后 512 KiB）。', 'Preview limit exceeded (1 MiB input, 512 KiB decoded text).'],
    FILE_PREVIEW_DECODE_FAILED: ['无法使用当前编码读取文件，请选择正确的编码。', 'Cannot decode this file. Select its encoding.'],
    FILE_PREVIEW_BINARY_CONTENT: ['文件包含二进制内容，不能作为文本预览。', 'This file contains binary data and cannot be previewed as text.'],
    FILE_PREVIEW_UNSUPPORTED_ENCODING: ['不支持此文件的编码。', 'This file encoding is not supported.'],
    FILE_PREVIEW_SOURCE_CHANGED: ['文件已变化，请刷新资源库后重新打开。', 'The file changed. Refresh the library and reopen it.'],
    FILE_PREVIEW_UNAVAILABLE: ['预览插件不可用，请检查插件是否已安装并启用。', 'Preview plugin unavailable. Check that it is installed and enabled.'],
    FILE_PREVIEW_UNSUPPORTED: ['所选插件不支持此文件格式。', 'The selected plugin does not support this format.'],
  }
  const code = Object.keys(messages).find(code => message.includes(code))
  return code ? messages[code][english ? 1 : 0] : message
}

export function FilePreviewFrame({ asset, copy, onClose, onOpenSystem, onPrevious, onNext, hasPrevious, hasNext, keysEnabled = true, contextMenu, onDelete }: {
  asset: LocalAsset; copy: LocalLibraryCopy; onClose: () => void; onOpenSystem: () => void
  onPrevious?: () => void; onNext?: () => void; hasPrevious: boolean; hasNext: boolean; keysEnabled?: boolean
  contextMenu?: ReactNode; onDelete?: () => void
}) {
  const frameRef = useRef<HTMLDivElement>(null)
  const bounded = useLightboxBoundedScope(frameRef)
  const english = copy.original.startsWith('Original')
  const [catalog, setCatalog] = useState<FilePreviewProviders | null>(null)
  const [provider, setProvider] = useState('')
  const [encoding, setEncoding] = useState('auto')
  const [result, setResult] = useState<FilePreviewResult | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [revision, setRevision] = useState(0)
  const [wrap, setWrap] = useState(true)
  const [source, setSource] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true); setError(''); setCatalog(null); setProvider(''); setResult(null)
    filePreviewApi.providers(asset.originalUrl, controller.signal).then(value => {
      if (controller.signal.aborted) return
      setCatalog(value)
      if (value.providers.length === 1) setProvider(value.providers[0].id)
      else setLoading(false)
    }).catch(error => {
      if (controller.signal.aborted) return
      setError(previewError(error, english)); setLoading(false)
    })
    return () => controller.abort()
  }, [asset.originalUrl, revision, english])

  useEffect(() => {
    if (!provider) return
    const controller = new AbortController()
    setLoading(true); setError(''); setResult(null)
    filePreviewApi.preview(asset.originalUrl, provider, encoding, controller.signal).then(value => {
      if (!controller.signal.aborted) { setResult(value); setLoading(false) }
    }).catch(error => {
      if (!controller.signal.aborted) { setError(previewError(error, english)); setLoading(false) }
    })
    return () => controller.abort()
  }, [asset.originalUrl, provider, encoding, revision, english])

  const chooseProvider = (value: string | string[]) => { setResult(null); setProvider(String(value)) }
  return <div ref={frameRef}>
    <Dialog open modal={!bounded} onOpenChange={open => { if (!open && keysEnabled) onClose() }}>
      <DialogContent portal={false} showCloseButton={false} layerZ={bounded ? 20 : 70} aria-describedby={undefined}
        overlayClassName="hidden"
        className={cn('left-0 top-0 flex max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none bg-background p-0 text-foreground ring-0 border-0 shadow-none duration-0 sm:max-w-none data-open:animate-none data-closed:animate-none', bounded ? 'absolute inset-0 h-full w-full' : 'fixed inset-x-0 bottom-0 top-9 w-full')}
        onInteractOutside={event => event.preventDefault()}
        onEscapeKeyDown={event => { if (!keysEnabled) event.preventDefault() }}
        onKeyDown={event => {
          if (keysEnabled && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
            event.preventDefault()
            event.currentTarget.querySelector<HTMLInputElement>('input[type="search"]')?.focus()
            return
          }
          if (!keysEnabled || event.defaultPrevented || (event.target instanceof Element && event.target.closest('input,textarea,[role="combobox"],[data-slot="popover-content"]'))) return
          if (event.key === 'ArrowLeft' && hasPrevious) { event.preventDefault(); onPrevious?.() }
          if (event.key === 'ArrowRight' && hasNext) { event.preventDefault(); onNext?.() }
          if (event.key === 'Delete' && onDelete) { event.preventDefault(); onDelete() }
        }}>
        <div className="flex shrink-0 items-center gap-3 border-b px-4 py-3">
          <FileText size={20} className="shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1"><DialogTitle className="truncate text-sm">{asset.displayTitle || asset.fileName}</DialogTitle><p className="truncate text-xs text-muted-foreground">{asset.relativePath}</p></div>
          <Button size="icon-sm" variant="ghost" disabled={!hasPrevious} aria-label={copy.previous} onClick={onPrevious}><ChevronLeft /></Button>
          <Button size="icon-sm" variant="ghost" disabled={!hasNext} aria-label={copy.next} onClick={onNext}><ChevronRight /></Button>
          <Button size="icon-sm" variant="ghost" aria-label={english ? 'Open in default app' : '用默认应用打开'} onClick={onOpenSystem}><ExternalLink /></Button>
          {onDelete && <Button size="icon-sm" variant="ghost" aria-label={english ? 'Delete file' : '删除文件'} onClick={onDelete}><Trash2 /></Button>}
          <Button size="icon-sm" variant="ghost" aria-label={copy.close} onClick={onClose}><X /></Button>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2">
          {catalog && catalog.providers.length > 1 && <SelectDropdown ariaLabel={english ? 'Preview plugin' : '预览插件'} value={provider} options={catalog.providers.map(p => ({ value: p.id, label: p.name, meta: p.version }))} onChange={chooseProvider} placeholder={english ? 'Choose a plugin' : '选择预览插件'} />}
          <SelectDropdown ariaLabel={english ? 'Encoding' : '文本编码'} value={encoding} onChange={value => { setResult(null); setEncoding(String(value)) }} options={[
            { value: 'auto', label: english ? 'BOM / UTF-8' : '按 BOM / UTF-8 读取' },
            ...['utf-8', 'utf-16le', 'utf-16be', 'gb18030', 'big5'].map(value => ({ value, label: value.toUpperCase() })),
          ]} />
          <Button size="sm" variant={wrap ? 'secondary' : 'ghost'} aria-pressed={wrap} onClick={() => setWrap(value => !value)}><WrapText />{english ? 'Wrap' : '自动换行'}</Button>
          {result?.kind === 'markdown' && <Button size="sm" variant={source ? 'secondary' : 'ghost'} aria-pressed={source} onClick={() => setSource(value => !value)}>{english ? (source ? 'Source' : 'Reading') : (source ? '源码' : '阅读')}</Button>}
          <Button size="sm" variant="ghost" disabled={!result} onClick={() => {
            if (result) void navigator.clipboard.writeText(result.content).then(() => toast.success(english ? 'Copied' : '已复制全文')).catch(error => toast.error(previewError(error, english)))
          }}><Copy />{english ? 'Copy all' : '复制全文'}</Button>
          <Button size="icon-sm" variant="ghost" aria-label={copy.retry} onClick={() => setRevision(value => value + 1)}><RefreshCw /></Button>
          {result && <span className="ml-auto text-xs text-muted-foreground">{result.encoding.toUpperCase()} · {english ? 'Read only' : '只读'}</span>}
        </div>
        <ContextMenu>
          <ContextMenuTrigger asChild disabled={!contextMenu}>
            <div className="flex min-h-0 flex-1 flex-col">
              {loading ? <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground" role="status"><LoaderCircle size={18} />{english ? 'Loading preview…' : '正在读取预览…'}</div> : error ? <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center" role="alert"><p className="max-w-lg text-sm">{error}</p><Button variant="outline" onClick={() => setRevision(value => value + 1)}>{copy.retry}</Button></div> : result ? <FilePreviewContent result={result} source={source} wrap={wrap} english={english} /> : <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-muted-foreground"><FileText size={20} /><p className="text-sm">{catalog?.providers.length ? (english ? 'Choose a preview plugin above.' : '请选择上方的预览插件。') : (english ? 'No enabled preview plugin supports this file format.' : '尚未安装并启用支持此格式的预览插件。')}</p><Button variant="outline" onClick={onOpenSystem}>{english ? 'Open in default app' : '用默认应用打开'}</Button></div>}
            </div>
          </ContextMenuTrigger>
          {contextMenu && <ContextMenuContent>{contextMenu}</ContextMenuContent>}
        </ContextMenu>
      </DialogContent>
    </Dialog>
  </div>
}
