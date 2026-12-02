import { toast } from 'sonner'

import type { AssetPage, LibrarySnapshot, LocalAsset } from '@/features/library/local/types'
import type { LocalLibraryCopy } from '@/features/library/local/copy'

export const EMPTY_PAGE: AssetPage = {
  items: [], nextCursor: undefined, total: 0, isComplete: false,
  scan: { state: 'idle', current: 0 },
}

export const FOLDER_DRAG_TYPE = 'application/x-mo-gallery-folder-path'
export const SIDEBAR_COLORS = ['red', 'yellow', 'green', 'blue', 'purple'] as const

export interface FolderTarget {
  relativePath: string
  name: string
  isRoot: boolean
  /** 这一行自己是否被排除（不含继承）；右键菜单据此决定显示「排除」还是「取消排除」。 */
  excluded?: boolean
}

/**
 * 照片所在文件夹的相对路径（库根目录是空串）。
 *
 * 资源本身不带「属于哪个文件夹」字段，只有 relativePath，所以在前端切最后一刀——分隔符
 * 与文件夹树保持一致（正斜杠）。Windows 上传进来可能是反斜杠，先归一化再切。
 */
export function parentFolderPath(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, '/')
  const cut = normalized.lastIndexOf('/')
  return cut <= 0 ? '' : normalized.slice(0, cut)
}

/** 一个文件夹的全部祖先前缀（从根往下、含它自己），用来把文件夹树展开到目标那一行。 */
export function ancestorFolderPaths(relativePath: string): string[] {
  if (relativePath === '') return []
  const parts = relativePath.split('/')
  return parts.map((_, index) => parts.slice(0, index + 1).join('/'))
}

export function scanLabel(snapshot: LibrarySnapshot, copy: LocalLibraryCopy) {
  if (snapshot.state === 'suspended' || snapshot.scan.state === 'suspended') return copy.librarySuspended
  if (snapshot.state === 'repair_required') return copy.libraryIdentityMismatch
  switch (snapshot.scan.state) {
    case 'running':
      switch (snapshot.scan.phase) {
        case 'discovering': return copy.openingDiscovering
        case 'indexing': return copy.openingIndexing
        case 'live-photo': return copy.openingLivePhoto
        case 'reconciling': return copy.openingReconciling
        case 'thumbnails': return copy.thumbnailsGenerating
        default: return copy.scanning
      }
    case 'paused': return copy.scanPaused
    case 'failed':
      return snapshot.scan.error ? `${copy.scanFailed}: ${snapshot.rootPath} - ${snapshot.scan.error}` : `${copy.scanFailed}: ${snapshot.rootPath}`
    default: return copy.scanDone
  }
}

export function runResultsMessage<T extends { status: string; error?: string }>(results: T[], success: string, partial: string) {
  const failed = results.filter((item) => item.status === 'failed')
  if (failed.length === 0) toast.success(success)
  else toast.error(`${partial} (${failed.length}/${results.length})`, { description: failed[0]?.error })
}

/**
 * 采集箱：局域网传输的默认落点，也是资源库里的「固定文件夹」。
 *
 * 它由导入流程按需在当前资源库根目录下创建，不从属于任何排序规则 —— 文件夹树里
 * 永远钉在根目录第一行，并用收件箱图标与普通文件夹区分（见 LocalLibraryWorkbench
 * 的 renderFolderTree）。后端建文件夹时用的也是这个字面量，改名字要两边一起动。
 */
export const INBOX_FOLDER_PATH = '采集箱'

/**
 * 该文件的完整磁盘路径：根目录 + 相对路径，分隔符跟随根目录风格。
 *
 * 详情面板的「复制路径」、预览顶栏的次行、以后任何要展示路径的地方都走这一份，
 * 不要在各自的位置再切一遍字符串。`relativePath` 偶尔不带扩展名（RAW 的衍生名
 * 只取主名），这里按 `fileName` 补回，免得复制出去的是一个打不开的路径。
 */
export function assetDiskPath(asset: Pick<LocalAsset, 'relativePath' | 'extension' | 'fileName'>, rootPath: string): string {
  const sep = rootPath.includes('\\') ? '\\' : '/'
  const base = rootPath.replace(/[\\/]+$/, '')
  let rel = asset.relativePath.replace(/[\\/]+/g, sep)
  const ext = (asset.extension || '').replace(/^\./, '')
  if (ext && !rel.toLowerCase().endsWith(`.${ext.toLowerCase()}`) && asset.fileName) {
    rel = rel.includes(sep) ? `${rel.slice(0, rel.lastIndexOf(sep) + 1)}${asset.fileName}` : asset.fileName
  }
  return base ? `${base}${sep}${rel}` : rel
}
