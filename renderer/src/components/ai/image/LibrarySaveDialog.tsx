import { ScrollArea } from '@/components/ui/scroll-area'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { ChevronDown, FolderOpen, Loader2, Search, X } from 'lucide-react'
import {SaveMessageImageToLocalLibrary} from '@/../bindings/mo-gallery-desktop/app'
import { localLibraryApi, parseLocalLibraryError } from '@/features/library/local/api'
import type { FolderItem } from '@/features/library/local/types'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogOverlay, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'

function LocalLibraryFolderTree({ folders, value, onChange, disabled, rootLabel, t }: { folders: FolderItem[]; value: string; onChange: (path: string) => void; disabled: boolean; rootLabel: string; t: (key: string) => string }) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const sorted = folders.toSorted((a, b) => a.relativePath.localeCompare(b.relativePath))
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const matchesQuery = (folder: FolderItem) => !normalizedQuery || `${folder.name} ${folder.relativePath}`.toLocaleLowerCase().includes(normalizedQuery)
  const matchesOrContainsMatch = (folder: FolderItem) => matchesQuery(folder) || sorted.some((candidate) => candidate.relativePath.startsWith(`${folder.relativePath}/`) && matchesQuery(candidate))
  const hasChildren = (path: string) => sorted.some((folder) => folder.relativePath.startsWith(`${path}/`))
  const isVisible = (path: string) => {
    if (normalizedQuery) return matchesOrContainsMatch(sorted.find((folder) => folder.relativePath === path)!)
    const parts = path.split('/')
    for (let index = 1; index < parts.length; index += 1) {
      if (!expanded.has(parts.slice(0, index).join('/'))) return false
    }
    return true
  }
  const toggle = (path: string) => setExpanded((current) => {
    const next = new Set(current)
    if (next.has(path)) next.delete(path)
    else next.add(path)
    return next
  })
  return <>
    <div className="relative mt-2">
      <Search className="pointer-events-none absolute left-2.5 top-1/2 size-[13px] -translate-y-1/2 text-muted-foreground" />
      <Input value={query} onChange={(event) => setQuery(event.target.value)} disabled={disabled} placeholder={t('admin.ai_search_folder_path')} className="h-8 bg-input pl-8 pr-2 text-xs" />
    </div>
    <ScrollArea className="mt-2 min-h-40 max-h-80 rounded-md border border-border" contentClassName="p-1">
      <Button type="button" variant={value === '' ? 'secondary' : 'ghost'} size="sm" disabled={disabled} onClick={() => onChange('')} className="w-full justify-start gap-2 px-2 py-1.5 text-xs">
        <FolderOpen className="shrink-0" />
        <span className="truncate">{rootLabel}</span>
      </Button>
      {sorted.filter((folder) => isVisible(folder.relativePath)).map((folder) => {
        const depth = folder.relativePath.split('/').length - 1
        const children = hasChildren(folder.relativePath)
        return <div key={folder.id} className="flex items-center" style={{ paddingLeft: `${depth * 16}px` }}>
          <Button type="button" variant="ghost" size="icon-xs" disabled={disabled || !children} aria-label={children ? (expanded.has(folder.relativePath) ? t('admin.ai_collapse_folder') : t('admin.ai_expand_folder')) : undefined} onClick={() => toggle(folder.relativePath)} className="w-6 shrink-0">
            {children && <ChevronDown className={cn('transition-transform', !expanded.has(folder.relativePath) && '-rotate-90')} />}
          </Button>
          <Button type="button" variant={value === folder.relativePath ? 'secondary' : 'ghost'} size="sm" disabled={disabled} onClick={() => onChange(folder.relativePath)} className="min-w-0 flex-1 justify-start px-2 py-1.5 text-xs">
            <span className="truncate">{folder.name || folder.relativePath}</span>
          </Button>
        </div>
      })}
      {normalizedQuery && sorted.every((folder) => !matchesQuery(folder)) && <div className="px-2 py-2 text-xs text-muted-foreground">{t('admin.ai_no_matching_folders')}</div>}
    </ScrollArea>
  </>
}

export function LocalLibrarySaveDialog({ imageUrl, t, onClose, onSaved, onSave, zIndexClass = 'z-[70]' }: { imageUrl: string; t: (key: string) => string; onClose: () => void; onSaved: () => void; onSave?: (destination: string) => Promise<void | boolean>; /** 层级。默认 z-[70]；调用方容器层级更高时要能压过去（设计台详情弹窗是 z-[130]）。 */ zIndexClass?: string }) {
  const [folders, setFolders] = useState<FolderItem[]>([])
  const [destination, setDestination] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let cancelled = false
    void localLibraryApi.listFolders().then((items) => { if (!cancelled) setFolders(items) }).catch((cause) => { if (!cancelled) setError(parseLocalLibraryError(cause).message) }).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])
  const submit = async () => {
    if (saving || loading || error) return
    setSaving(true); setError('')
    try {
      if (onSave) {
        // Returning false means the caller took over (e.g. a conflict dialog
        // is shown) — skip the success toast and close callbacks.
        const handled = await onSave(destination)
        if (handled === false) return
      } else {
        const results = await SaveMessageImageToLocalLibrary(imageUrl, destination)
        const failed = results.filter((result) => result.status === 'failed')
        if (failed.length > 0) throw new Error(failed[0]?.error || t('admin.ai_save_to_library_failed'))
      }
      toast.success(t('admin.ai_saved_to_library')); onSaved(); onClose()
    } catch (cause) { setError(cause instanceof Error ? cause.message : t('admin.ai_save_to_library_failed')) } finally { setSaving(false) }
  }
  return (
    <Dialog open onOpenChange={next => { if (!next) onClose() }}>
      <DialogOverlay className={zIndexClass} />
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className={cn('sm:max-w-md gap-0 p-5', zIndexClass)}
      >
        <Button type="button" variant="ghost" size="icon-sm" aria-label={t('admin.cancel')} onClick={onClose} disabled={saving} className="absolute right-3 top-3">
          <X />
        </Button>
        <DialogTitle className="pr-8">{t('admin.ai_save_to_library')}</DialogTitle>
        <DialogDescription className="mt-1 text-muted-foreground">{t('admin.ai_save_to_library_hint')}</DialogDescription>
        {loading ? (
          <div className="mt-5 flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="animate-spin" />{t('admin.loading')}
          </div>
        ) : error && !folders.length ? (
          <p className="mt-5 rounded-md border border-destructive/40 p-3 text-xs text-destructive">{error}</p>
        ) : (
          <>
            <Label className="mt-5 block text-xs font-medium">{t('admin.ai_save_location')}</Label>
            <LocalLibraryFolderTree folders={folders} value={destination} onChange={setDestination} disabled={saving} rootLabel={t('admin.ai_library_root')} t={t} />
            {error && <p className="mt-3 text-xs text-destructive">{error}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={saving}>{t('admin.cancel')}</Button>
              <Button type="button" size="sm" onClick={() => void submit()} disabled={saving} className="gap-2">
                {saving && <Loader2 className="size-[13px] animate-spin" />}
                {t('admin.ai_save_to_library')}
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
