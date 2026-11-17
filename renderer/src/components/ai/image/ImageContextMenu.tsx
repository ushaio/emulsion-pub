import { useCallback, useEffect, useState } from 'react'
import { Copy, Download, FolderOpen, Image as ImageIcon, Loader2 } from 'lucide-react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/components/ui/ContextMenu'
import { localLibraryApi, parseLocalLibraryError } from '@/features/library/local/api'
import type { RecentLibrary } from '@/features/library/local/types'

/**
 * 图片右键菜单的保存 / 下载状态。
 *
 * 这里只留状态机，不再自己维护「菜单开在哪个坐标」：菜单的定位、点击外部或按 Esc 关闭、
 * 子菜单悬停展开与移开收起，全部交给 ui/ContextMenu（Radix）——那是资源库右键菜单用的同一套，
 * 手写实现当年漏了「指针移开子菜单不收起」，二级菜单会一直挂在屏幕上。
 */
export function useImageContextMenu(
  savedInitially: boolean,
  onSave: () => Promise<void>,
  onDownload: () => Promise<void>,
  onCopy: () => Promise<void>,
) {
  const [saving, setSaving] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [copying, setCopying] = useState(false)
  const [saved, setSaved] = useState(savedInitially)

  useEffect(() => {
    if (savedInitially) setSaved(true)
  }, [savedInitially])

  const handleSave = async () => {
    if (saving || saved) return
    setSaving(true)
    try {
      await onSave()
      setSaved(true)
    } catch {
      // The save callback reports the user-facing error.
    } finally {
      setSaving(false)
    }
  }

  const handleDownload = async () => {
    if (downloading) return
    setDownloading(true)
    try {
      await onDownload()
    } catch {
      // The download callback reports the user-facing error.
    } finally {
      setDownloading(false)
    }
  }

  const handleCopy = async () => {
    if (copying) return
    setCopying(true)
    try {
      await onCopy()
    } catch {
      // The copy callback reports the user-facing error.
    } finally {
      setCopying(false)
    }
  }

  return { saving, downloading, copying, saved, handleSave, handleDownload, handleCopy }
}

/**
 * 图片右键菜单。
 *
 * 用法：把要挂菜单的元素（通常是 <img>）作为 children 传进来，它会被当作触发元素
 * （Radix 的 Trigger asChild，自带 onContextMenu，不会覆盖元素自己的 onClick）。
 *
 * 「保存至本地资源库」是一条二级菜单：条目的载入放在子菜单展开时，不在父菜单渲染时，
 * 避免每次右键都去问一次本地库清单。
 */
export function ImageContextMenu({
  children,
  saving,
  downloading,
  copying,
  saved,
  onSave,
  onDownload,
  onCopy,
  onSelectLibrary,
  t,
  labels,
  zIndexClass,
}: {
  /** 触发元素。Radix 的 Trigger asChild 要求恰好一个可接收 ref 的 React 元素。 */
  children: React.ReactElement
  saving: boolean
  downloading: boolean
  copying: boolean
  saved: boolean
  onSave: () => Promise<void>
  onDownload: () => Promise<void>
  onCopy: () => Promise<void>
  onSelectLibrary: (library: RecentLibrary) => Promise<void>
  t: (key: string) => string
  /**
   * 保存相关三处措辞的覆盖位。默认沿用 AI 助手的说法（落点是「相册」，本地那条叫
   * 「资源库」）；设计台那边分别叫「云端资源库」「本地资源库」，由调用方覆盖 ——
   * 同一个菜单里并列两条「保存」，不写清云 / 本地，用户没法判断该点哪一条。
   */
  labels?: { save?: string; saved?: string; library?: string; copy?: string }
  /** 菜单层级。默认沿用 ui/ContextMenu 的 z-[120]；调用方容器层级更高时要能压过去（设计台详情弹窗是 z-[130]）。 */
  zIndexClass?: string
}) {
  const [libraries, setLibraries] = useState<RecentLibrary[]>([])
  const [librariesLoading, setLibrariesLoading] = useState(false)
  const [librariesLoaded, setLibrariesLoaded] = useState(false)
  const [librariesError, setLibrariesError] = useState('')

  const loadLibraries = useCallback(async () => {
    if (librariesLoading || librariesLoaded) return
    setLibrariesLoading(true)
    setLibrariesError('')
    try {
      setLibraries((await localLibraryApi.entryState()).recent)
      setLibrariesLoaded(true)
    } catch (cause) {
      setLibrariesError(parseLocalLibraryError(cause).message)
    } finally {
      setLibrariesLoading(false)
    }
  }, [librariesLoading, librariesLoaded])

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent zIndexClass={zIndexClass}>
        <ContextMenuItem disabled={copying} onSelect={() => void onCopy()}>
          {copying ? <Loader2 size={13} className="animate-spin" /> : <Copy size={13} />}
          {labels?.copy ?? t('admin.ai_copy_image')}
        </ContextMenuItem>
        <ContextMenuItem disabled={saving || saved} onSelect={() => void onSave()}>
          {saving ? <Loader2 size={13} className="animate-spin" /> : <ImageIcon size={13} />}
          {saved ? labels?.saved ?? t('admin.ai_saved_to_album') : labels?.save ?? t('admin.ai_save_to_album')}
        </ContextMenuItem>
        <ContextMenuSub onOpenChange={(open) => { if (open) void loadLibraries() }}>
          <ContextMenuSubTrigger>
            <FolderOpen size={13} />
            {labels?.library ?? t('admin.ai_save_to_library')}
          </ContextMenuSubTrigger>
          <ContextMenuSubContent>
            {librariesLoading ? (
              <div className="flex items-center gap-2 px-2.5 py-2 text-xs text-muted-foreground">
                <Loader2 size={13} className="animate-spin" />
                {t('admin.loading')}
              </div>
            ) : librariesError ? (
              <div className="max-w-56 px-2.5 py-2 text-xs text-destructive">{librariesError}</div>
            ) : libraries.length === 0 ? (
              <div className="px-2.5 py-2 text-xs text-muted-foreground">{t('admin.ai_no_local_libraries')}</div>
            ) : (
              libraries.map((library) => (
                <ContextMenuItem
                  key={library.path}
                  disabled={!library.available}
                  onSelect={() => void onSelectLibrary(library)}
                  className="flex flex-col items-start"
                >
                  <span className="truncate">{library.name}</span>
                  <span className="truncate text-[10px] text-muted-foreground">
                    {library.available ? library.path : t('admin.ai_library_unavailable')}
                  </span>
                </ContextMenuItem>
              ))
            )}
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuItem disabled={downloading} onSelect={() => void onDownload()}>
          {downloading ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
          {t('admin.ai_download_to_local')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
