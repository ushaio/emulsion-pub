import { Folder } from 'lucide-react'
import { formatBytes } from '@/lib/utils'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { FolderProperties } from '@/features/library/local/types'
import type { LocalLibraryCopy } from '@/features/library/local/copy'

interface Props {
  copy: LocalLibraryCopy
  properties?: FolderProperties
  loading: boolean
  onClose: () => void
}

export function FolderPropertiesDialog({ copy, properties, loading, onClose }: Props) {
  // 四行始终渲染，加载态与就绪态是同一版式：弹窗开出来即最终尺寸。
  // 之前先用一块 loading 区顶着、数据到了再换成列表，面板会当场长高一点，
  // 玻璃背板也跟着重绘一次——看上去就是「弹窗闪了一下才出现」。
  const rows: Array<[string, string | undefined]> = [
    // 根目录与子文件夹同一套规范：这一行始终是带盘符的完整磁盘路径。
    [copy.folderPath, properties?.absolutePath],
    [copy.folderFileCount, properties?.fileCount.toLocaleString()],
    [copy.folderSize, properties ? formatBytes(properties.byteSize) : undefined],
    [copy.folderModified, properties ? new Date(properties.modifiedAt).toLocaleString() : undefined],
  ]

  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent className="z-[130] sm:max-w-md" aria-busy={loading}>
        <DialogHeader>
          <div className="flex items-center gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary"><Folder size={17} /></span>
            <DialogTitle className="min-w-0 flex-1 truncate text-sm font-semibold">{copy.folderProperties}</DialogTitle>
          </div>
        </DialogHeader>
        <dl className="divide-y rounded-lg border px-3">
          {rows.map(([label, value]) => (
            <div key={label} className="grid grid-cols-[110px_minmax(0,1fr)] gap-3 py-3 text-xs">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className={`break-all text-right${value === undefined ? ' text-muted-foreground' : ''}`}>{value ?? '…'}</dd>
            </div>
          ))}
        </dl>
        {/* 面板本体即内容，说明文本不另占一行：属性弹窗只需要标题与数据。 */}
        <DialogDescription className="sr-only">{copy.folderProperties}</DialogDescription>
      </DialogContent>
    </Dialog>
  )
}
