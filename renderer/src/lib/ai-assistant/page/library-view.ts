/**
 * 本地资源库「这一屏」的方位说明 —— 只读、只有一句话，不是工具。
 *
 * 为什么不是第四个注册表：`useLocalLibraryStore` 是模块级 zustand，页面之外
 * `getState()` 读到的就是用户眼前那份（文件夹、筛选、选中项），不需要页面来注册。
 * 为什么不是工具：`library_search_assets` 已经能查库，缺的从来不是「查」而是「用户现在
 * 就在这一屏」—— 而这件事没有可执行的动作，只是一句话，做成工具反而要给它编一套
 * 审批与 MCP 同名契约（见 `tools/library.ts` 的双副面孔约定）。
 *
 * 与 `buildOpsToolsHint` / `buildPageToolsHint` 同口径：拼进最后一条用户消息，不进
 * system（改 system 前缀会让 prefix cache 永远命中不了）。
 */
import { useLocalLibraryStore } from '@/features/library/local/store'

const AVAILABILITY_LABEL: Record<string, string> = {
  active: '在库',
  missing: '文件缺失',
  trashed: '回收站',
}

const SORT_LABEL: Record<string, string> = {
  captured: '拍摄时间',
  discovered: '添加时间',
  name: '文件名',
  modified: '修改时间',
  size: '文件大小',
  rating: '评分',
}

/**
 * 结构化筛选里**只有一部分**能被 `library_search_assets` 复现（标签 / 相机 / 收藏 /
 * 日期）。评分、颜色标签、格式、画幅这些没有对应入参，所以要在提示里点明「别假装
 * 能按它筛」，否则模型会照着用户眼前的筛选条件报一个它其实没按该条件查的结果。
 */
function describeFilters(filters: Record<string, unknown>): string {
  const bits: string[] = []
  const list = (key: string) => {
    const value = filters[key]
    return Array.isArray(value) && value.length > 0 ? value.map(String) : []
  }
  const cameras = [...list('cameraMakes'), ...list('cameraModels')]
  if (cameras.length > 0) bits.push(`相机 ${cameras.join(' / ')}`)
  const formats = list('formats')
  if (formats.length > 0) bits.push(`格式 ${formats.join(' / ')}`)
  const colors = list('colorLabels')
  if (colors.length > 0) bits.push(`颜色标签 ${colors.join(' / ')}`)
  if (typeof filters.ratingMin === 'number' && filters.ratingMin > 0) bits.push(`评分 ≥ ${filters.ratingMin}`)
  if (typeof filters.ratingMax === 'number' && filters.ratingMax > 0) bits.push(`评分 ≤ ${filters.ratingMax}`)
  if (typeof filters.photosOnly === 'boolean' && filters.photosOnly) bits.push('只看照片')
  if (typeof filters.uploadStatus === 'string' && filters.uploadStatus !== 'all') bits.push(`上传状态 ${filters.uploadStatus}`)
  return bits.join('，')
}

/**
 * 当前这一屏写给模型看的一段话。
 *
 * 库还没打开时也照样返回：这时它要说的是「用户眼前没有库」，而不是安静地什么都不给 ——
 * 模型据此请用户先打开一个库，而不是凭空编一个库名。
 */
export function buildLibraryViewHint(): string {
  const state = useLocalLibraryStore.getState()
  const snapshot = state.snapshot

  const lines: string[] = []
  if (snapshot) {
    lines.push(`库：${snapshot.name}（共 ${snapshot.assetCount} 张，缺失 ${snapshot.missingCount}，回收站 ${snapshot.trashCount}）`)
  } else {
    lines.push('当前没有打开任何本地资源库。')
  }
  lines.push(`当前文件夹：${state.folder ? state.folder : '根目录（全部素材）'}`)
  if (state.search.trim()) {
    lines.push(`搜索框里的词：${state.search.trim()}${state.semanticSort ? '（语义排序开着）' : ''}`)
  }
  if (state.tagNames.length > 0) lines.push(`标签筛选：${state.tagNames.join('、')}（逻辑与）`)
  if (state.collectionIds.length > 0) lines.push(`已选中 ${state.collectionIds.length} 个智能相册`)
  if (state.favoritesOnly) lines.push('只看收藏')
  const filters = describeFilters(state.filters as unknown as Record<string, unknown>)
  if (filters) lines.push(`其它筛选：${filters}`)
  lines.push(`视图：${AVAILABILITY_LABEL[state.availability] ?? state.availability} · 按 ${SORT_LABEL[state.sort] ?? state.sort} ${state.sortDirection === 'asc' ? '升序' : '降序'}`)
  if (state.selectedAsset) {
    lines.push(`用户此刻选中：${state.selectedAsset.displayTitle || state.selectedAsset.fileName}`)
  }

  return [
    '## The library view on screen',
    ...lines.map(line => `- ${line}`),
    'Treat "这些 / 这一批 / 这里" as this view: this folder plus these filters. library_search_assets searches every registered library and cannot filter by folder, rating, colour label, format or aspect ratio — when the user means the current folder, reproduce what you can (tags, camera, favoritesOnly, dates, keyword) and then say in words which extra filter you could not apply instead of implying the result already matches it.',
  ].join('\n')
}
