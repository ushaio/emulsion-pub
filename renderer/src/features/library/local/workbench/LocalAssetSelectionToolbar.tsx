import { useState } from 'react'
import { CheckSquare, FolderInput, Loader2, Pencil, Settings2, Sparkles, Trash2, Upload, X } from 'lucide-react'
import { LibrarySelectionBar, LibrarySelectionButton } from '@/components/ui/library/index'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { LocalLibraryCopy } from '@/features/library/local/copy'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'

interface UploadSource {
  id: string
  name: string
  type?: string
}

interface Props {
  copy: LocalLibraryCopy
  selectedCount: number
  allLoadedSelected: boolean
  busy: boolean
  canSelectLoaded: boolean
  canUpload: boolean
  canMove: boolean
  canDelete: boolean
  canEdit: boolean
  uploadHint?: string
  moveHint?: string
  deleteHint?: string
  storageSources: UploadSource[]
  storageSourcesLoading: boolean
  onRefreshStorageSources: () => void
  onUploadSettings: () => void
  onUploadToStorage: (storageSourceId: string) => void
  onToggleSelectLoaded: () => void
  onMove: () => void
  onDelete: () => void
  onEdit: () => void
  onClear: () => void
  /** 「AI 创作」二选一：一键成文 / 采访成文。不可用时（无照片可选）隐藏或禁用由 canAiEssay 决定。 */
  onAiEssay: (mode: 'one' | 'chat') => void
  canAiEssay: boolean
}

export function LocalAssetSelectionToolbar({
  copy,
  selectedCount,
  allLoadedSelected,
  busy,
  canSelectLoaded,
  canUpload,
  canMove,
  canDelete,
  canEdit,
  uploadHint,
  moveHint,
  deleteHint,
  storageSources,
  storageSourcesLoading,
  onRefreshStorageSources,
  onUploadSettings,
  onUploadToStorage,
  onToggleSelectLoaded,
  onMove,
  onDelete,
  onEdit,
  onClear,
  onAiEssay,
  canAiEssay,
}: Props) {
  // 上传目标菜单：开合交给 Nova DropdownMenu（外面的点击关闭 / Esc 由菜单自己处理），
  // 这里只保留「开之前先补拉一次存储源」这件事——它和菜单的视觉状态无关。
  const [uploadMenuOpen, setUploadMenuOpen] = useState(false)
  // 「AI 创作」也是同一个下拉模式：入口一颗星，两种成文方式在菜单里选。
  const [essayMenuOpen, setEssayMenuOpen] = useState(false)
  // 上传到某个存储源是一次批量写操作：选中目标后再确认一次，别让误点菜单就直接排队。
  const [pendingUploadSource, setPendingUploadSource] = useState<UploadSource | null>(null)

  // 层级压在浏览区大图之下：大图浏览「仅浏览区域」时是 z-20，这里是它下面的内容层。
  // 工具条只是浮在网格上方，网格自身是 isolate 的层叠上下文，z-10 已经足够。
  return (
    <div className="pointer-events-none absolute bottom-16 left-1/2 z-10 -translate-x-1/2">
      <LibrarySelectionBar countLabel={`${copy.selectedCountLabel} ${selectedCount.toLocaleString()}`}>
        {canEdit && <LibrarySelectionButton icon={Pencil} label={copy.batchEdit} title={copy.batchEdit} disabled={busy} onClick={onEdit} />}
        <DropdownMenu open={essayMenuOpen} onOpenChange={setEssayMenuOpen}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={busy || !canAiEssay}
              title={canAiEssay ? copy.aiCreate : copy.aiEssayNoPhotos}
              aria-label={copy.aiCreate}
              className="p-1.5 hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Sparkles size={15} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="center" sideOffset={8} className="w-auto min-w-52">
            <DropdownMenuLabel>{copy.aiCreate}</DropdownMenuLabel>
            <DropdownMenuItem onSelect={() => onAiEssay('one')}>
              <Sparkles size={14} />{copy.aiEssayOne}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onAiEssay('chat')}>
              <Pencil size={14} />{copy.aiEssayChat}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <LibrarySelectionButton
          icon={CheckSquare}
          label={allLoadedSelected ? copy.deselectLoaded : copy.selectLoaded}
          title={allLoadedSelected ? copy.deselectLoaded : copy.selectLoaded}
          disabled={busy || !canSelectLoaded}
          active={allLoadedSelected}
          onClick={onToggleSelectLoaded}
        />
        <DropdownMenu
          open={uploadMenuOpen}
          onOpenChange={(next) => {
            if (next && !storageSourcesLoading && storageSources.length === 0) onRefreshStorageSources()
            setUploadMenuOpen(next)
          }}
        >
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={busy || !canUpload}
              title={canUpload ? copy.uploadTo : uploadHint || copy.uploadSelectedUnavailable}
              aria-label={copy.uploadTo}
              className="p-1.5 hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {busy ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="center" sideOffset={8} className="w-auto min-w-52">
            <DropdownMenuLabel>{copy.uploadTo}</DropdownMenuLabel>
            <DropdownMenuItem onSelect={() => onUploadSettings()}>
              <Settings2 size={14} />{copy.uploadSettings}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {storageSourcesLoading ? (
              <div className="flex min-h-8 items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground"><Loader2 size={14} className="animate-spin" />{copy.loadingStorageSources}</div>
            ) : storageSources.length > 0 ? storageSources.map((source) => (
              <DropdownMenuItem key={source.id} onSelect={() => setPendingUploadSource(source)}>
                <span className="min-w-0 flex-1 truncate">{source.name}</span>
                {source.type && <span className="ml-3 shrink-0 text-[10px] text-muted-foreground">{source.type}</span>}
              </DropdownMenuItem>
            )) : (
              <div className="px-2 py-2 text-xs text-muted-foreground">{copy.noStorageSources}</div>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        <LibrarySelectionButton
          icon={FolderInput}
          label={canMove ? copy.moveAssetsToFolder : moveHint || copy.moveSelectedUnavailable}
          title={canMove ? copy.moveAssetsToFolder : moveHint || copy.moveSelectedUnavailable}
          disabled={busy || !canMove}
          onClick={onMove}
        />
        <LibrarySelectionButton
          icon={Trash2}
          label={canDelete ? copy.deleteSelected : deleteHint || copy.deleteSelectedUnavailable}
          title={canDelete ? copy.deleteSelected : deleteHint || copy.deleteSelectedUnavailable}
          intent="destructive"
          disabled={busy || !canDelete}
          onClick={onDelete}
        />
        <div className="mx-0.5 h-4 w-px" style={{ backgroundColor: 'var(--border)' }} />
        <LibrarySelectionButton
          icon={X}
          label={`${copy.clearSelection} (Esc)`}
          title={`${copy.clearSelection} (Esc)`}
          disabled={busy}
          onClick={onClear}
        />
      </LibrarySelectionBar>

      <AlertDialog open={pendingUploadSource !== null} onOpenChange={(open) => { if (!open) setPendingUploadSource(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {copy.batchUploadConfirmTitle
                .replace('{count}', selectedCount.toLocaleString())
                .replace('{name}', pendingUploadSource?.name ?? '')}
            </AlertDialogTitle>
            <AlertDialogDescription>{copy.batchUploadConfirmBody}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{copy.cancelAction}</AlertDialogCancel>
            <AlertDialogAction onClick={(event) => {
              event.preventDefault()
              const source = pendingUploadSource
              setPendingUploadSource(null)
              if (source) onUploadToStorage(source.id)
            }}>{copy.batchUploadConfirm}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
