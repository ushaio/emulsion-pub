import { useCallback, useEffect, useState } from 'react'
import { Download, FolderOpen, Loader2 } from 'lucide-react'
import {SelectFolder} from '@/../bindings/mo-gallery-desktop/app'
import { localLibraryApi } from '@/features/library/local/api'
import type { RecentLibrary } from '@/features/library/local/types'
import { t } from '@/lib/i18n'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

interface BatchDownloadToDropdownProps {
  language: 'zh' | 'en'
  onDownloadToFolder: (folderPath: string) => void
  onDownloadToLibrary: (library: RecentLibrary) => void
}

/**
 * 悬浮选中栏的「下载至」下拉：固定提供「下载至本地文件夹」（系统目录选择），
 * 下面列出最近本地资源库。选中后由调用方批量下载所有已选照片。
 * 浮层改用 Nova Popover：点击外部关闭与 Escape 由 Radix 提供，原先手写的 mousedown/touchstart 监听已删除。
 */
export function BatchDownloadToDropdown({
  language,
  onDownloadToFolder,
  onDownloadToLibrary,
}: BatchDownloadToDropdownProps) {
  const [open, setOpen] = useState(false)
  const [libraries, setLibraries] = useState<RecentLibrary[]>([])
  const [librariesLoading, setLibrariesLoading] = useState(false)
  const [loaded, setLoaded] = useState(false)

  const loadLibraries = useCallback(async () => {
    if (librariesLoading || loaded) return
    setLibrariesLoading(true)
    try {
      const state = await localLibraryApi.entryState()
      setLibraries(state.recent)
      setLoaded(true)
    } catch {
      // ignore — empty list shown
    } finally {
      setLibrariesLoading(false)
    }
  }, [librariesLoading, loaded])

  useEffect(() => {
    if (open) void loadLibraries()
  }, [open, loadLibraries])

  const handleSelectFolder = async () => {
    setOpen(false)
    let path: string
    try {
      path = await SelectFolder()
    } catch {
      return
    }
    if (path) onDownloadToFolder(path)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          title={language === 'zh' ? '下载至' : 'Download to'}
          aria-label={language === 'zh' ? '下载至' : 'Download to'}
          className="rounded-md text-muted-foreground data-[state=open]:bg-accent data-[state=open]:text-accent-foreground"
        >
          <Download size={15} />
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" align="end" sideOffset={6} className="w-64 gap-0 p-1">
        <Button
          type="button"
          variant="ghost"
          onClick={() => void handleSelectFolder()}
          className="h-auto w-full flex-col items-start gap-0 rounded-md px-2 py-2 text-left text-xs font-normal"
        >
          <span className="flex items-center gap-1.5">
            <FolderOpen size={13} />
            {language === 'zh' ? '下载至本地文件夹' : 'Download to folder'}
          </span>
          <span className="text-[10px] text-muted-foreground">
            {language === 'zh' ? '选择系统目录保存原图' : 'Pick a system folder for the original'}
          </span>
        </Button>
        <div className="mx-2 my-1 h-px bg-border" />
        {librariesLoading ? (
          <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
            <Loader2 size={13} className="animate-spin" />
            {t('admin.loading', language)}
          </div>
        ) : libraries.length === 0 ? (
          <div className="px-3 py-2 text-xs text-muted-foreground">
            {t('admin.ai_no_local_libraries', language)}
          </div>
        ) : (
          libraries.map((library) => (
            <Button
              key={library.path}
              type="button"
              variant="ghost"
              disabled={!library.available}
              onClick={() => {
                setOpen(false)
                onDownloadToLibrary(library)
              }}
              className="h-auto w-full flex-col items-start gap-0 rounded-md px-2 py-2 text-left text-xs font-normal disabled:cursor-not-allowed disabled:opacity-40"
            >
              <span className="w-full truncate">{library.name}</span>
              <span className="w-full truncate text-[10px] font-normal text-muted-foreground">
                {library.available
                  ? library.path
                  : t('admin.ai_library_unavailable', language)}
              </span>
            </Button>
          ))
        )}
      </PopoverContent>
    </Popover>
  )
}
