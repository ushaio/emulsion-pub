import { create } from 'zustand'
import type { AssetAvailability, AssetSort, AssetSortDirection, AssetStructuredFilters, FolderItem, LibrarySnapshot, LocalAsset } from './types'

interface LocalLibraryState {
  snapshot: LibrarySnapshot | null
  folder: string
  folders: FolderItem[]
  search: string
  /**
   * 「语义排序」开关：只决定「这次搜索要不要同时带上语义通道」，不代表某次查询真的用了语义
   * （通道不可用时后端静默回落成纯关键词，前端拿不到返回值）。
   *
   * 放在本 store 而不是持久化到 `@/store/preferences`，两条理由：
   * 1. 它是搜索词的作用域限定符：搜索词本身（search）就是本 store 的会话内状态、不跨会话
   *    保留，语义排序跟着搜索词一起活着，生命周期天然一致。
   * 2. 能不能生效取决于一次就绪判定（插件是否装好、模型是否下好、库里是否编过向量），而那
   *    只有每次挂载才知道；持久化一个 ON，会在插件被停用或换了库之后留下一个指向不存在东西
   *    的开关。真正值得跨会话记住的是「要不要下模型 / 要不要建索引」，那些在设置页里。
   */
  semanticSort: boolean
  sort: AssetSort
  sortDirection: AssetSortDirection
  availability: AssetAvailability
  favoritesOnly: boolean
  /**
   * 标签筛选以**名字**而不是 id 表达，因为搜索框允许直接键入库里还不存在的标签名
   * （它照样参与「并且」过滤，只是查不到条目），那种标签没有 id 可传。
   * 名字在库内唯一（tags.name_key），映射无歧义。
   * 搜索框的标签胶囊与左侧栏的标签共用这一份状态，所以两处天然同步。
   */
  tagNames: string[]
  collectionIds: string[]
  filters: AssetStructuredFilters
  selectedAsset: LocalAsset | null
  previewAsset: LocalAsset | null
  expandedFolderPaths: Set<string>
  setSnapshot: (snapshot: LibrarySnapshot | null) => void
  setFolder: (folder: string) => void
  setFolders: (folders: FolderItem[]) => void
  setSearch: (search: string) => void
  setSemanticSort: (semanticSort: boolean) => void
  setSort: (sort: AssetSort) => void
  setSortDirection: (sortDirection: AssetSortDirection) => void
  setAvailability: (availability: AssetAvailability) => void
  setFavoritesOnly: (favoritesOnly: boolean) => void
  setTagNames: (tagNames: string[]) => void
  setCollectionIds: (collectionIds: string[]) => void
  setFilters: (filters: AssetStructuredFilters) => void
  clearFilters: () => void
  selectAsset: (asset: LocalAsset | null) => void
  setPreviewAsset: (asset: LocalAsset | null) => void
  toggleFolderExpanded: (relativePath: string) => void
  expandFolderPaths: (relativePaths: string[]) => void
  resetNavigation: () => void
}

export const useLocalLibraryStore = create<LocalLibraryState>()((set) => ({
  snapshot: null,
  folder: '',
  // 文件夹列表存于全局 store：切换页面后首帧即可渲染完整目录树，
  // 避免重新挂载时先空后刷出（配合 expandedFolderPaths 消除闪烁）
  folders: [],
  search: '',
  // 语义排序默认关：默认路径就是改动前的纯关键词，用户主动打开才会尝试融合。
  semanticSort: false,
  // 默认按拍摄时间倒序：资源库首先是「一条时间轴」，磁盘上的发现顺序只是索引副产品。
  sort: 'captured',
  sortDirection: 'desc',
  availability: 'active',
  favoritesOnly: false,
  tagNames: [],
  collectionIds: [],
  filters: {},
  selectedAsset: null,
  previewAsset: null,
  // 文件夹展开状态：初始空集合 = 首次进入默认折叠；存于全局 store，
  // 切换页面后保留用户手动展开/折叠的结果
  expandedFolderPaths: new Set(),
  setSnapshot: (snapshot) => set({ snapshot }),
  setFolder: (folder) => set({ folder, collectionIds: [], selectedAsset: null }),
  setFolders: (folders) => set({ folders }),
  setSearch: (search) => set({ search, selectedAsset: null }),
  // 与其它改变查询条件的 setter 同规矩：结果集变了就收起右侧详情——选中的资产可能
  // 已经不在新结果里了，留着它会显示一个「不属于当前列表」的对象。
  setSemanticSort: (semanticSort) => set({ semanticSort, selectedAsset: null }),
  setSort: (sort) => set({ sort }),
  setSortDirection: (sortDirection) => set({ sortDirection }),
  setAvailability: (availability) => set({ availability, folder: '', collectionIds: [], selectedAsset: null }),
  setFavoritesOnly: (favoritesOnly) => set({ favoritesOnly, selectedAsset: null }),
  /**
   * 标签是**过滤器**，不是与文件夹并列的浏览上下文，所以它叠加在文件夹/集合之上、
   * 不清掉它们：搜索框里敲 `#标签` 必须能在当前文件夹内继续收窄，否则用户在工具栏
   * 里输入一个标签就会被甩回全库，而紧挨着它输入的普通关键词又不会 —— 同一行控件
   * 里出现两种行为是没法解释的。（侧栏点标签走的是同一条路径，因此同样保留文件夹。）
   *
   * 反过来也一样：**没有任何导航会替用户摘掉标签**。换可用性（所有资源 / 缺失 / 回收站）、
   * 进文件夹、切收藏 / 视频 / Live Photo、点集合、点颜色或星级，标签都留着跟随 ——
   * 它是「在当前浏览上下文里再收窄」的条件，用户没亲手点掉它就不该消失。
   * 集合相反：点集合是「打开这个集合」，属于切换上下文，它仍会清掉文件夹。
   */
  setTagNames: (tagNames) => set({ tagNames, selectedAsset: null }),
  setCollectionIds: (collectionIds) => set({ collectionIds, folder: '', selectedAsset: null }),
  setFilters: (filters) => set({ filters, selectedAsset: null }),
  clearFilters: () => set({ filters: {}, selectedAsset: null }),
  selectAsset: (selectedAsset) => set({ selectedAsset }),
  setPreviewAsset: (previewAsset) => set({ previewAsset }),
  toggleFolderExpanded: (relativePath) => set((state) => {
    const next = new Set(state.expandedFolderPaths)
    if (next.has(relativePath)) next.delete(relativePath)
    else next.add(relativePath)
    return { expandedFolderPaths: next }
  }),
  expandFolderPaths: (relativePaths) => set((state) => {
    const next = new Set(state.expandedFolderPaths)
    relativePaths.forEach((relativePath) => next.add(relativePath))
    return { expandedFolderPaths: next }
  }),
  resetNavigation: () => set({
    folder: '', folders: [], search: '', semanticSort: false, sort: 'captured', sortDirection: 'desc', availability: 'active', favoritesOnly: false, tagNames: [], collectionIds: [], filters: {},
    selectedAsset: null, previewAsset: null,
  }),
}))
