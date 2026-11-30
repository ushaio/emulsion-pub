import type { EditorAiRuntimeTool } from '@mo-gallery/ai-agent'
import { AGENT_TOOL_CATALOG } from '@/lib/agent-tools/catalog.generated'
import { applyLibraryViewAction, libraryViewAssets, readLibraryView, type LibraryBrowseScope, type LibraryViewAction, type LibraryViewSelection } from '@/lib/ai-assistant/page/library-view'

export const LIBRARY_READ_VIEW_TOOL = 'library_read_view'
export const LIBRARY_UPDATE_VIEW_TOOL = 'library_update_view'

function argumentsObject(args: unknown): Record<string, unknown> {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('工具参数必须是对象。')
  return args as Record<string, unknown>
}

export function executeLibraryReadView(args: unknown) {
  const value = argumentsObject(args)
  const scope = value.scope ?? 'visible'
  if (typeof scope !== 'string' || !['visible', 'selected', 'focused', 'preview', 'query'].includes(scope)) throw new Error('不支持的页面资源范围。')
  const offset = value.offset ?? 0
  const limit = value.limit ?? 50
  if (!Number.isInteger(offset) || Number(offset) < 0 || !Number.isInteger(limit) || Number(limit) < 1 || Number(limit) > 200) throw new Error('分页参数无效。')
  const view = readLibraryView()
  if (!view) throw new Error('当前没有打开可读取的本地资源库页面。')
  if ((Number(offset) > 0 && value.viewId !== view.viewId) || (value.viewId !== undefined && value.viewId !== view.viewId)) throw new Error('资源库或浏览范围已变化，请从第一页重新读取。')
  const assets = libraryViewAssets(view, scope as LibraryViewSelection)
  const end = Number(offset) + Number(limit)
  return {
    kind: LIBRARY_READ_VIEW_TOOL, viewId: view.viewId, library: view.library, panel: view.panel,
    query: view.query, scope, queryTotal: view.total, loadedCount: view.assets.length, loading: view.loading,
    availableCount: assets.length, offset, nextOffset: end < assets.length ? end : null,
    selectedIds: view.selectedIds, focusedId: view.focusedAsset?.id, previewId: view.previewAsset?.id,
    collections: view.collections,
    items: assets.slice(Number(offset), end).map(asset => ({
      id: asset.id, libraryId: view.library.libraryId, fileName: asset.fileName, title: asset.displayTitle,
      relativePath: asset.relativePath, category: asset.category, availability: asset.availability,
      capturedAt: asset.capturedAt, exif: asset.exif, rating: asset.rating, colorLabel: asset.colorLabel,
      isFavorite: asset.isFavorite, tags: asset.tags, collections: asset.collections,
      thumbnailUrl: asset.thumbnailUrl, previewUrl: asset.previewUrl,
    })),
  }
}

export async function executeLibraryUpdateView(args: unknown) {
  const value = argumentsObject(args)
  if (typeof value.viewId !== 'string' || !value.viewId) throw new Error('请先读取页面，再提供返回的 viewId。')
  let action: LibraryViewAction
  if (value.action === 'select' || value.action === 'preview' || value.action === 'organize') {
    if (!Array.isArray(value.assetIds) || value.assetIds.length > 200 || value.assetIds.some(id => typeof id !== 'string' || !id)) throw new Error('assetIds 必须是最多 200 个资源 ID 的数组。')
    action = { action: value.action, assetIds: [...new Set(value.assetIds as string[])] }
  } else if (value.action === 'scope') {
    if (typeof value.scope !== 'string' || !['all', 'favorites', 'videos', 'livePhoto', 'missing', 'trashed'].includes(value.scope)) throw new Error('不支持的侧栏范围。')
    action = { action: 'scope', scope: value.scope as LibraryBrowseScope }
  } else if (value.action === 'folder' && typeof value.folder === 'string') {
    action = { action: 'folder', folder: value.folder }
  } else if (value.action === 'collection' && typeof value.collectionId === 'string') {
    action = { action: 'collection', collectionId: value.collectionId }
  } else throw new Error('不支持的资源库页面操作。')
  const result = applyLibraryViewAction(value.viewId, action)
  await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  return { ...result, action: action.action }
}

export function buildLibraryViewTools(): Record<string, EditorAiRuntimeTool> {
  const executors = { [LIBRARY_READ_VIEW_TOOL]: executeLibraryReadView, [LIBRARY_UPDATE_VIEW_TOOL]: executeLibraryUpdateView }
  return Object.fromEntries(Object.entries(executors).map(([name, execute]) => {
    const spec = AGENT_TOOL_CATALOG.desktop.find(tool => tool.name === name)!
    return [name, { description: spec.description, inputSchema: spec.inputSchema, execute: async (args: unknown) => execute(args) }]
  }))
}
