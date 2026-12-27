import { create } from 'zustand'
import { persist } from 'zustand/middleware'

import { detectSystemLocale } from '@/lib/i18n'
import { DEFAULT_ZINE_VIEW_OPTIONS, type ZineViewOptionKey, type ZineViewOptions } from '@/lib/zine/editor/view-options'
import type { LibraryPhotoViewMode, LibraryTileCaptionPlacement, LibraryTileCorner } from '@/lib/library/view-modes'

/** 配色风格：`neutral` = 默认黑白；`gold` = 仅深色的金色夜间配色；`color` = 浅色与深色都生效的彩色主题。 */
export type NightPalette = 'neutral' | 'gold' | 'color'

/** 照片网格视图模式：取值统一定义在 lib/library/view-modes.ts，云端与本地共用。 */
type PhotoViewMode = LibraryPhotoViewMode

/**
 * 已下线的「外观风格 / 玻璃材质」相关存档键。保留这张表只为在读写存档时把它们
 * 清掉：直接删字段的话，旧用户的 localStorage 里仍会留着这些键，并在每次
 * `merge` 时被重新灌进 state。
 */
const GLASS_LEGACY_KEYS = [
  'appearance',
  'accent',
  'glassCanvas',
  'glassBackground',
  'glassNeon',
  'reduceTransparency',
  'sidebarFrosted',
  'mode',
  'refraction',
  'aberration',
  'frost',
  'elasticity',
] as const

export type LibraryImageSearchScheme = 'semantic' | 'phash'

/**
 * 大图浏览（双击素材打开的那层黑面）占多大：
 * - `window`：整个应用窗口（标题栏以下全部，改动前的行为）。
 * - `browse-area`：只占浏览区域那一列 —— 左侧来源栏与右侧信息栏保持可见。
 * 整个资源库共用一份，云端 / 本地 / 微信三处同吃。
 */
export type LibraryLightboxScope = 'window' | 'browse-area'

interface AdminPreferences {
  photoColumns: number
  photoGridSize: number
  photoViewMode: PhotoViewMode
  /**
   * 资源库浏览的个性化（整个资源库共用，不是单个本地资源库自己的设置）：
   * 文件名落在瓦片内部（悬停浮层，原有行为）还是图片外部下方（常显窄条）。
   * 与 photoViewMode 同层，改这里本地 / 云端 / 微信三处的瓦片一起变。
   */
  libraryCaptionPlacement: LibraryTileCaptionPlacement
  /** 瓦片右上角是否显示文件类型角标（本地资源库的 JPG / PNG 这类后缀）。 */
  libraryShowTypeBadge: boolean
  /**
   * 瓦片外壳的圆角：`rounded` 是原有的 8px 圆角，`square` 是直角。
   * 与文件名落点同层：本地网格、云端网格、AI 检索卡片与设置页预览共用这一份
   * （它们都走 `libraryCardShellClassName`；微信素材页是自己的一套小方块，不吃这里）。
   */
  libraryTileCorners: LibraryTileCorner
  /**
   * 以图搜图用哪套方案：`semantic` = embedding 语义向量（找内容相似，需要模型与索引）；
   * `phash` = 感知哈希（找近乎同一张的副本，无需模型、即时可用）。两者互不替代，
   * 这里只决定右键「以图搜索」默认走哪条（见 pages/settings/ImageSearchTab.tsx）。
   */
  libraryImageSearchScheme: LibraryImageSearchScheme
  /**
   * 本地资源库信息栏底部「描述 + 操作」区的高度（px）。用户拖动顶边调整，
   * 描述框跟着这块区域一起变高，能显示更多行文字。
   */
  libraryDetailsFooterHeight: number
  /**
   * 本地资源库右侧信息栏是否显示。工具栏最右侧的开关控制，
   * 隐藏后浏览区独占整行，给网格腾出宽度。
   */
  libraryDetailsVisible: boolean
  mobileTransferAutoCloseSeconds: number
  setMobileTransferAutoCloseSeconds: (seconds: number) => void
  /**
   * 大图浏览的占位范围：整个应用窗口，还是只占浏览区域那一列。
   * 取值定义见 `LibraryLightboxScope`，设置入口在「资源库 › 个性化」。
   */
  libraryLightboxScope: LibraryLightboxScope
  language: 'zh' | 'en'
  theme: 'light' | 'dark' | 'system'
  /**
   * 配色风格：`neutral` = 默认黑白；`gold` = 仅深色使用的暖金夜间配色；
   * `color` = 浅色与深色都生效的彩色主题。
   */
  nightPalette: NightPalette
  sidebarCollapsed: boolean
  zineStripWidth: number
  zineInspectorWidth: number
  zineViewOptions: ZineViewOptions
  zineFavoriteFonts: string[]
  /**
   * 会话 → 该会话用的 Agent 配置项 id。一个对话只用一位 Agent：第一条消息发出时
   * 绑定，之后禁止切换（换人只能开新对话）。Go 侧的 AiConversation.AgentKind 只
   * 记录运行时种类（moagent / claude-code / mastra…），不能反推出具体是哪条配置，
   * 所以「锁哪一位」仍以这份本地存档为准；删会话时一并清掉。
   */
  conversationAgents: Record<string, string>
  pinConversationAgent: (conversationId: string, agentId: string) => void
  forgetConversationAgent: (conversationId: string) => void
  /**
   * 上一次用过的 Agent 配置项 id —— 对话 / 浮窗 / 纸刊共用这一份记录，新开一轮
   * 从它起手。设置页里那个「默认 Agent」下拉已下线：谁在上次那条对话里用过，
   * 下一条就还是谁，比让用户在设置里预先指一个更符合实际使用。
   * 只记 id 不锁语义：列表里没有这位（被删、被停用）时由调用方回落到第一位。
   */
  lastUsedAgentId: string
  rememberUsedAgent: (agentId: string) => void
  /**
   * 上一次在对话里用过的模型 id（`providerId/model` 形式）—— 对话页、浮窗、纸刊
   * 共用这一份记录，新建对话从它起手。设置页里那个「默认对话模型」下拉已下线：
   * 模型本来就由用户在输入区选，记住上一次的选择比让用户在设置里预先指一个更贴合手感。
   * 只记 id 不锁语义：模型被删、模型源被停用时由调用方回落到第一位。
   */
  lastUsedModelId: string
  rememberUsedModel: (modelId: string) => void
  /**
   * 收藏的模型 id（`provider:model` 形式，与 lastUsedModelId 同口径）。
   * 模型选择浮层左栏的「收藏」与每个模型行的星标都读写这份清单。
   */
  favoriteModelIds: string[]
  toggleFavoriteModel: (modelId: string) => void
  setPhotoColumns: (n: number) => void
  setPhotoGridSize: (n: number) => void
  setPhotoViewMode: (mode: PhotoViewMode) => void
  setLibraryCaptionPlacement: (placement: LibraryTileCaptionPlacement) => void
  setLibraryShowTypeBadge: (show: boolean) => void
  setLibraryTileCorners: (corners: LibraryTileCorner) => void
  setLibraryImageSearchScheme: (scheme: LibraryImageSearchScheme) => void
  setLibraryDetailsFooterHeight: (n: number) => void
  setLibraryDetailsVisible: (visible: boolean) => void
  setLibraryLightboxScope: (scope: LibraryLightboxScope) => void
  setLanguage: (lang: 'zh' | 'en') => void
  setTheme: (theme: 'light' | 'dark' | 'system') => void
  setNightPalette: (palette: NightPalette) => void
  setSidebarCollapsed: (collapsed: boolean) => void
  setZineStripWidth: (n: number) => void
  setZineInspectorWidth: (n: number) => void
  setZineViewOption: (key: ZineViewOptionKey, enabled: boolean) => void
  toggleZineFavoriteFont: (fontFamily: string) => void
}

export const usePreferences = create<AdminPreferences>()(
  persist(
    (set) => ({
      photoColumns: 6,
      photoGridSize: 176,
      photoViewMode: 'fit',
      // 缺省保持改动前的观感：文件名在瓦片内部悬停浮层、右上角显示文件类型角标。
      libraryCaptionPlacement: 'overlay',
      libraryShowTypeBadge: true,
      // 缺省保持改动前的观感：瓦片仍是 8px 圆角。
      libraryTileCorners: 'rounded',
      // 缺省与改动前一致：以图搜图仍走 embedding 语义向量；切到 pHash 是用户显式选择。
      libraryImageSearchScheme: 'semantic',
      // 默认高度与拖动前的观感一致（单行描述 + 两行操作按钮）。
      libraryDetailsFooterHeight: 132,
      // 默认与改动前一致：右侧信息栏显示。
      libraryDetailsVisible: true,
      mobileTransferAutoCloseSeconds: 60,
      setMobileTransferAutoCloseSeconds: (mobileTransferAutoCloseSeconds) => set({ mobileTransferAutoCloseSeconds }),
      // 默认大图浏览仍铺满整个应用窗口（改动前就是这样），「仅浏览区域」由用户显式选择。
      libraryLightboxScope: 'window',
      // 默认语言跟随系统：只有中文系统给中文，其余一律英文（用户手动切换后以存档为准）。
      language: detectSystemLocale(),
      theme: 'system',
      nightPalette: 'neutral',
      sidebarCollapsed: false,
      zineStripWidth: 176,
      zineInspectorWidth: 248,
      zineViewOptions: DEFAULT_ZINE_VIEW_OPTIONS,
      zineFavoriteFonts: [],
      conversationAgents: {},
      pinConversationAgent: (conversationId, agentId) => set((state) => (
        state.conversationAgents[conversationId] === agentId
          ? state
          : { conversationAgents: { ...state.conversationAgents, [conversationId]: agentId } }
      )),
      forgetConversationAgent: (conversationId) => set((state) => {
        if (!(conversationId in state.conversationAgents)) return state
        const next = { ...state.conversationAgents }
        delete next[conversationId]
        return { conversationAgents: next }
      }),
      lastUsedAgentId: '',
      rememberUsedAgent: (agentId) => set((state) => (
        state.lastUsedAgentId === agentId ? state : { lastUsedAgentId: agentId }
      )),
      lastUsedModelId: '',
      rememberUsedModel: (modelId) => set((state) => (
        state.lastUsedModelId === modelId ? state : { lastUsedModelId: modelId }
      )),
      favoriteModelIds: [],
      toggleFavoriteModel: (modelId) => set((state) => {
        const current = Array.isArray(state.favoriteModelIds) ? state.favoriteModelIds : []
        return {
          favoriteModelIds: current.includes(modelId)
            ? current.filter((id) => id !== modelId)
            : [...current, modelId],
        }
      }),
      setPhotoColumns: (n) => set({ photoColumns: n }),
      setPhotoGridSize: (n) => set({ photoGridSize: n }),
      setPhotoViewMode: (mode) => set({ photoViewMode: mode }),
      setLibraryCaptionPlacement: (libraryCaptionPlacement) => set({ libraryCaptionPlacement }),
      setLibraryShowTypeBadge: (libraryShowTypeBadge) => set({ libraryShowTypeBadge }),
      setLibraryTileCorners: (libraryTileCorners) => set({ libraryTileCorners }),
      setLibraryImageSearchScheme: (libraryImageSearchScheme) => set({ libraryImageSearchScheme }),
      setLibraryDetailsFooterHeight: (libraryDetailsFooterHeight) => set({ libraryDetailsFooterHeight }),
      setLibraryDetailsVisible: (libraryDetailsVisible) => set({ libraryDetailsVisible }),
      setLibraryLightboxScope: (libraryLightboxScope) => set({ libraryLightboxScope }),
      setLanguage: (lang) => set({ language: lang }),
      setTheme: (theme) => set({ theme }),
      setNightPalette: (nightPalette) => set({ nightPalette }),
      setSidebarCollapsed: (collapsed) => set({ sidebarCollapsed: collapsed }),
      setZineStripWidth: (n) => set({ zineStripWidth: n }),
      setZineInspectorWidth: (n) => set({ zineInspectorWidth: n }),
      setZineViewOption: (key, enabled) => set((state) => ({
        zineViewOptions: { ...state.zineViewOptions, [key]: enabled },
      })),
      toggleZineFavoriteFont: (fontFamily) => set((state) => ({
        zineFavoriteFonts: state.zineFavoriteFonts.includes(fontFamily)
          ? state.zineFavoriteFonts.filter((font) => font !== fontFamily)
          : [...state.zineFavoriteFonts, fontFamily],
      })),
    }),
    {
      name: 'mo-gallery-preferences',
      // v3 删掉了整套玻璃材质（`appearance` / `glassCanvas` / 各调参滑杆 /
      // `reduceTransparency` / `sidebarFrosted`），旧存档里这些键已无意义，
      // 直接丢弃而不是留着让它们继续漂在 state 里。
      version: 3,
      migrate: (persisted) => {
        const saved = (persisted ?? {}) as Record<string, unknown>
        for (const key of GLASS_LEGACY_KEYS) delete saved[key]
        return saved as unknown as AdminPreferences
      },
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Record<string, unknown>
        for (const key of GLASS_LEGACY_KEYS) delete saved[key]
        return { ...current, ...(saved as Partial<AdminPreferences>) }
      },
    },
  ),
)

/**
 * 普通文件预览插件的「上次手动选择」：键是带点的后缀（`.csv`），值是插件 id。
 *
 * 只记用户在预览外壳的下拉里**主动换过**的插件，不记自动选中结果 ——
 * 自动默认每次按「声明该格式的插件里匹配格式组最窄的那个」实时计算
 * （见 `features/library/local/file-preview-selection.ts`），这样新装一个更专门
 * 的查看器时不用改存档就能接管；用户显式指定的才需要跨次保留。
 * 记下的插件被卸载/禁用/不再声明该格式时，调用方回落到自动默认。
 */
interface FilePreviewPluginPreferences {
  providerByExtension: Record<string, string>
  rememberProvider: (extension: string, providerId: string) => void
}

export const useFilePreviewPluginPreferences = create<FilePreviewPluginPreferences>()(
  persist(
    (set) => ({
      providerByExtension: {},
      rememberProvider: (extension, providerId) => set((state) => (
        state.providerByExtension[extension] === providerId
          ? state
          : { providerByExtension: { ...state.providerByExtension, [extension]: providerId } }
      )),
    }),
    { name: 'mo-gallery-file-preview-plugins' },
  ),
)

// 照片筛选（会话级，不持久化）
interface PhotoFilters {
  palette?: import('@mo-gallery/image-pipeline/colors').PaletteFilter
  setPalette: (palette: import('@mo-gallery/image-pipeline/colors').PaletteFilter | undefined) => void
  search: string
  /** 已选标签名，多枚之间取交集（AND）。与左侧栏的标签共用这一份状态。 */
  tags: string[]
  photoType: string | null
  fileFormats: string[]
  channel: string | null
  albumId: string | null
  cameraId: string | null
  lensId: string | null
  featured: boolean | null
  /** 颜色标记筛选（多选，命中任一即可）。空数组=不限。 */
  colorLabels: string[]
  /** 评分下限（≥N）。0 与 ratingMax=0 组合表示「未评分」。 */
  ratingMin: number | null
  /** 评分上限；与 ratingMin 组合表达区间，单边为 null 即不设该侧。 */
  ratingMax: number | null
  sortBy: 'createdAt' | 'takenAt'
  sortOrder: 'asc' | 'desc'
  setSearch: (s: string) => void
  setTags: (tags: string[]) => void
  setPhotoType: (t: string | null) => void
  setFileFormats: (formats: string[]) => void
  setChannel: (c: string | null) => void
  setAlbumId: (id: string | null) => void
  setCameraId: (id: string | null) => void
  setLensId: (id: string | null) => void
  setFeatured: (f: boolean | null) => void
  setColorLabels: (labels: string[]) => void
  setRatingRange: (min: number | null, max: number | null) => void
  setSortBy: (s: 'createdAt' | 'takenAt') => void
  setSortOrder: (o: 'asc' | 'desc') => void
  reset: () => void
}

const defaultFilters = {
  palette: undefined as import('@mo-gallery/image-pipeline/colors').PaletteFilter | undefined,
  search: '',
  tags: [] as string[],
  photoType: null as string | null,
  fileFormats: [] as string[],
  channel: null as string | null,
  albumId: null as string | null,
  cameraId: null as string | null,
  lensId: null as string | null,
  featured: null as boolean | null,
  colorLabels: [] as string[],
  ratingMin: null as number | null,
  ratingMax: null as number | null,
  // 默认按拍摄时间倒序：与本地库的默认排序对齐，云端的「上传时间」只是入库顺序。
  sortBy: 'takenAt' as const,
  sortOrder: 'desc' as const,
}

export const usePhotoFilters = create<PhotoFilters>()((set) => ({
  setPalette: (palette) => set({ palette }),
  ...defaultFilters,
  setSearch: (s) => set({ search: s }),
  setTags: (tags) => set({ tags }),
  setPhotoType: (t) => set({ photoType: t }),
  setFileFormats: (formats) => set({ fileFormats: formats }),
  setChannel: (c) => set({ channel: c }),
  setAlbumId: (id) => set({ albumId: id }),
  setCameraId: (id) => set({ cameraId: id }),
  setLensId: (id) => set({ lensId: id }),
  setFeatured: (f) => set({ featured: f }),
  setColorLabels: (colorLabels) => set({ colorLabels }),
  setRatingRange: (ratingMin, ratingMax) => set({ ratingMin, ratingMax }),
  setSortBy: (s) => set({ sortBy: s }),
  setSortOrder: (o) => set({ sortOrder: o }),
  reset: () => set(defaultFilters),
}))

// 资源库左侧分区折叠状态（持久化：用户操作的展开/折叠跨页面保留，首次进入默认展开）
export type LibrarySectionKey =
  | 'cloudPhotoType'
  | 'cloudTags'
  | 'cloudAlbums'
  | 'cloudColors'
  | 'cloudRatings'
  | 'localFolders'
  | 'localCollections'
  | 'localTags'
  | 'localColors'
  | 'localRatings'
  | 'wechatMaterialTypes'

interface LibrarySectionsState {
  sections: Record<LibrarySectionKey, boolean>
  toggleSection: (key: LibrarySectionKey) => void
}

const defaultSections: Record<LibrarySectionKey, boolean> = {
  cloudPhotoType: true,
  cloudTags: true,
  cloudAlbums: true,
  cloudColors: true,
  cloudRatings: true,
  localFolders: true,
  localCollections: true,
  localTags: true,
  localColors: true,
  localRatings: true,
  wechatMaterialTypes: true,
}

export const useLibrarySections = create<LibrarySectionsState>()(
  persist(
    (set) => ({
      sections: defaultSections,
      toggleSection: (key) => set((state) => ({ sections: { ...state.sections, [key]: !state.sections[key] } })),
    }),
    { name: 'mo-gallery-library-sections' },
  ),
)

// 本地资源库左侧栏的「扩展选项」（视频 / Live Photo / 人物 / 相似图检查）：默认不在侧栏显示，
// 由「全部资源」右键菜单的「管理」弹窗决定是否显示与顺序（持久化）。
// 「人物」是例外：它由 faces@1 插件提供，装好插件就该看见入口，所以默认显示
// （是否真的显示还要看插件状态，见 useFacePluginStatus）。
// 「视频」与 Live Photo / 相似照片检查同属「按范围收窄」的入口，按设计文档《Desktop-资源库》
// 的固定栏口径，它默认不启用，要用户自己加进侧栏。
export type LocalLibrarySidebarEntryKey = 'videos' | 'livePhoto' | 'people' | 'nearDuplicates'

export const LOCAL_LIBRARY_SIDEBAR_ENTRY_KEYS: readonly LocalLibrarySidebarEntryKey[] = ['videos', 'livePhoto', 'people', 'nearDuplicates']

/** 默认不进侧栏的扩展项：视频、Live Photo 与相似图检查与插件无关，要用户自己加进来。 */
const LOCAL_LIBRARY_SIDEBAR_DEFAULT_HIDDEN: readonly LocalLibrarySidebarEntryKey[] = ['videos', 'livePhoto', 'nearDuplicates']

interface LocalLibrarySidebarState {
  /** 全部扩展项的显示顺序（含被隐藏的项，隐藏项保留自己的位置）。 */
  order: LocalLibrarySidebarEntryKey[]
  /** 不在左侧栏显示的扩展项。 */
  hidden: LocalLibrarySidebarEntryKey[]
  setEntryHidden: (key: LocalLibrarySidebarEntryKey, hidden: boolean) => void
  /** 顺序调整：offset 为 -1 上移 / 1 下移，越界时不动。 */
  moveEntry: (key: LocalLibrarySidebarEntryKey, offset: number) => void
}

function isSidebarEntryKey(value: unknown): value is LocalLibrarySidebarEntryKey {
  return LOCAL_LIBRARY_SIDEBAR_ENTRY_KEYS.includes(value as LocalLibrarySidebarEntryKey)
}

export const useLocalLibrarySidebar = create<LocalLibrarySidebarState>()(
  persist(
    (set) => ({
      order: [...LOCAL_LIBRARY_SIDEBAR_ENTRY_KEYS],
      hidden: [...LOCAL_LIBRARY_SIDEBAR_DEFAULT_HIDDEN],
      setEntryHidden: (key, hidden) =>
        set((state) => ({ hidden: hidden ? [...state.hidden, key] : state.hidden.filter((item) => item !== key) })),
      moveEntry: (key, offset) =>
        set((state) => {
          const from = state.order.indexOf(key)
          const to = from + offset
          if (from < 0 || to < 0 || to >= state.order.length) return state
          const order = [...state.order]
          order.splice(from, 1)
          order.splice(to, 0, key)
          return { order }
        }),
    }),
    {
      name: 'mo-gallery-local-library-sidebar',
      // v1 把「人物」和 Live Photo 一样当成默认隐藏项。人脸改由插件提供之后，那条
      // 默认值会让人装了插件也看不到入口，所以 v2 起把「人物」从 hidden 里摘掉一次：
      // 这是默认值迁移，不是用户的显式选择，摘掉之后他仍然可以手动隐藏。
      // v3 新增「相似图检查」：它同样是「要用户自己加进来」的扩展项，老用户本地存的
      // hidden 里没有它，光靠 merge 的默认值兜不住（merge 只在 hidden 整个缺失时才用默认值），
      // 所以这里补一次。已经自己勾过的不会被覆盖 —— 那时 version 已是 3，不进这段迁移。
      // v4 把「视频」也改成扩展项（默认不启用，与设计文档的固定栏口径一致）：同样要补一次，
      // 否则老用户的 hidden 里没有它，视频入口会照旧常驻。
      version: 4,
      migrate: (persisted, version) => {
        const value = (persisted ?? {}) as Partial<LocalLibrarySidebarState>
        let hidden = Array.isArray(value.hidden) ? [...value.hidden] : [...LOCAL_LIBRARY_SIDEBAR_DEFAULT_HIDDEN]
        if (version < 2) hidden = hidden.filter((key) => key !== 'people')
        if (version < 3 && !hidden.includes('nearDuplicates')) hidden.push('nearDuplicates')
        if (version < 4 && !hidden.includes('videos')) hidden.push('videos')
        return { ...value, hidden } as LocalLibrarySidebarState
      },
      // 本地存储里可能残留旧版本/手改的键：去重、补齐缺失项、丢弃未知项，
      // 免得日后新增扩展项时它不出现在弹窗里。
      merge: (persisted, current) => {
        const value = (persisted ?? {}) as Partial<LocalLibrarySidebarState>
        const rawOrder = (Array.isArray(value.order) ? value.order : []).filter(isSidebarEntryKey)
        return {
          ...current,
          order: [
            ...rawOrder.filter((key, index) => rawOrder.indexOf(key) === index),
            ...LOCAL_LIBRARY_SIDEBAR_ENTRY_KEYS.filter((key) => !rawOrder.includes(key)),
          ],
          hidden: (Array.isArray(value.hidden) ? value.hidden : [...LOCAL_LIBRARY_SIDEBAR_DEFAULT_HIDDEN]).filter(isSidebarEntryKey),
        }
      },
    },
  ),
)

// 云端资源库左侧栏的「扩展选项」（胶卷管理）：默认不启用 —— 与本地资源库的扩展项同一套口径
// （见设计文档《Desktop-资源库》固定栏：胶片管理默认不启用），由「全部资源」右键菜单的
// 「管理」弹窗决定是否显示与顺序（持久化）。
export type CloudLibrarySidebarEntryKey = 'filmRolls'

export const CLOUD_LIBRARY_SIDEBAR_ENTRY_KEYS: readonly CloudLibrarySidebarEntryKey[] = ['filmRolls']

interface CloudLibrarySidebarState {
  /** 全部扩展项的显示顺序（含被隐藏的项，隐藏项保留自己的位置）。 */
  order: CloudLibrarySidebarEntryKey[]
  /** 不在左侧栏显示的扩展项。 */
  hidden: CloudLibrarySidebarEntryKey[]
  setEntryHidden: (key: CloudLibrarySidebarEntryKey, hidden: boolean) => void
  /** 顺序调整：offset 为 -1 上移 / 1 下移，越界时不动。 */
  moveEntry: (key: CloudLibrarySidebarEntryKey, offset: number) => void
}

function isCloudSidebarEntryKey(value: unknown): value is CloudLibrarySidebarEntryKey {
  return CLOUD_LIBRARY_SIDEBAR_ENTRY_KEYS.includes(value as CloudLibrarySidebarEntryKey)
}

export const useCloudLibrarySidebar = create<CloudLibrarySidebarState>()(
  persist(
    (set) => ({
      order: [...CLOUD_LIBRARY_SIDEBAR_ENTRY_KEYS],
      // 胶卷管理默认不在侧栏：它是扩展项，与本地资源库的 Live Photo / 视频一样要用户自己加。
      hidden: ['filmRolls'],
      setEntryHidden: (key, hidden) =>
        set((state) => ({ hidden: hidden ? [...state.hidden, key] : state.hidden.filter((item) => item !== key) })),
      moveEntry: (key, offset) =>
        set((state) => {
          const from = state.order.indexOf(key)
          const to = from + offset
          if (from < 0 || to < 0 || to >= state.order.length) return state
          const order = [...state.order]
          order.splice(from, 1)
          order.splice(to, 0, key)
          return { order }
        }),
    }),
    {
      name: 'mo-gallery-cloud-library-sidebar',
      // v2 起「胶卷管理」是扩展项（默认不启用）：老用户本地存的 hidden 里没有它，
      // 而 merge 只在 hidden 整个缺失时才用默认值，所以要补一次迁移。
      version: 2,
      migrate: (persisted, version) => {
        const value = (persisted ?? {}) as Partial<CloudLibrarySidebarState>
        const hidden = Array.isArray(value.hidden) ? [...value.hidden] : ['filmRolls']
        if (version < 2 && !hidden.includes('filmRolls')) hidden.push('filmRolls')
        return { ...value, hidden } as CloudLibrarySidebarState
      },
      // 本地存储里可能残留旧版本/手改的键：去重、补齐缺失项、丢弃未知项。
      merge: (persisted, current) => {
        const value = (persisted ?? {}) as Partial<CloudLibrarySidebarState>
        const rawOrder = (Array.isArray(value.order) ? value.order : []).filter(isCloudSidebarEntryKey)
        return {
          ...current,
          order: [
            ...rawOrder.filter((key, index) => rawOrder.indexOf(key) === index),
            ...CLOUD_LIBRARY_SIDEBAR_ENTRY_KEYS.filter((key) => !rawOrder.includes(key)),
          ],
          // 没存过 hidden（新用户）就沿用默认值：胶卷管理默认不启用。
          hidden: (Array.isArray(value.hidden) ? value.hidden : current.hidden).filter(isCloudSidebarEntryKey),
        }
      },
    },
  ),
)

// 主窗口侧栏菜单的显示开关（由「设置 · 菜单栏」控制，持久化）。
// 只管导航项的显隐：关掉某个菜单不会让对应页面消失 —— 直接跳转、自动化导航、
// 已收藏的地址照旧可达，只是不再从侧栏进入。
// 键必须覆盖侧栏的每一个入口；lib/ui/desktop-menu.ts 的 NavItem.menu 是必填字段。
// 此处维护持久化键白名单；侧栏与设置页的分组、顺序和展示元数据共用 DESKTOP_NAV_GROUPS。
export type DesktopMenuKey =
  | 'home'
  | 'ai-assistant'
  | 'ops'
  | 'accounts'
  | 'library'
  | 'photo-journal'
  | 'design'
  | 'inspiration'
  | 'storage'
  | 'friends'

export const DESKTOP_MENU_KEYS: readonly DesktopMenuKey[] = [
  'home',
  'ai-assistant',
  'ops',
  'accounts',
  'library',
  'photo-journal',
  'design',
  'inspiration',
  'storage',
  'friends',
]

interface DesktopMenuState {
  /** 不在侧栏显示的菜单。默认值见 DESKTOP_MENU_DEFAULT_HIDDEN；固定入口不在其中。 */
  hidden: DesktopMenuKey[]
  /**
   * 打开应用默认进入的菜单。`''` = 跟随侧栏从上到下的第一个可见入口（旧行为）。
   * 选中的菜单一旦被隐藏就清回 `''`，免得设置里显示着一个永远不会被采用的落点。
   */
  defaultMenu: DesktopMenuKey | ''
  setMenuHidden: (key: DesktopMenuKey, hidden: boolean) => void
  setDefaultMenu: (key: DesktopMenuKey | '') => void
  /** 恢复默认显隐（「设置 · 菜单栏」的「恢复默认」按钮），同时清掉默认落点。 */
  resetMenus: () => void
}

/**
 * 始终显示的菜单：**出现在「设置 · 菜单栏」列表里，但开关置灰**（不是从列表里消失）。
 * 资源库 / AI 助手 / 灵感不依赖站点会话，是任何登录态下都该给出的入口；
 * 它们从未真正支持过隐藏，所以这里显式声明，而不是靠"漏登记"来达成。
 */
export const FIXED_DESKTOP_MENUS: readonly DesktopMenuKey[] = [
  'ai-assistant',
  'library',
  'inspiration',
]

/**
 * 默认不在侧栏显示的菜单：首页是登录后落地的工作台入口；运营与运营账号整条链路要官方
 * 账号与本地模型，普通浏览用不到，先收起来，需要的人在「设置 · 菜单栏」里打开即可。
 */
export const DESKTOP_MENU_DEFAULT_HIDDEN: readonly DesktopMenuKey[] = ['home', 'ops', 'accounts']

function isDesktopMenuKey(value: unknown): value is DesktopMenuKey {
  return DESKTOP_MENU_KEYS.includes(value as DesktopMenuKey)
}

export const useDesktopMenu = create<DesktopMenuState>()(
  persist(
    (set) => ({
      hidden: [...DESKTOP_MENU_DEFAULT_HIDDEN],
      defaultMenu: '',
      setMenuHidden: (key, hidden) => {
        // 固定入口不接受隐藏（界面上的开关本来就是置灰的，这里再挡一次，
        // 免得别的调用方绕过界面写进一个永远无效的 hidden 项）。
        if (FIXED_DESKTOP_MENUS.includes(key)) return
        set((state) => ({
          hidden: hidden
            ? (state.hidden.includes(key) ? state.hidden : [...state.hidden, key])
            : state.hidden.filter((item) => item !== key),
          // 把当成落点的菜单藏起来，落点就没有意义了：一并清回「跟随侧栏」。
          defaultMenu: hidden && state.defaultMenu === key ? '' : state.defaultMenu,
        }))
      },
      setDefaultMenu: (key) =>
        set({ defaultMenu: key === '' || DESKTOP_MENU_KEYS.includes(key) ? key : '' }),
      resetMenus: () => set({ hidden: [...DESKTOP_MENU_DEFAULT_HIDDEN], defaultMenu: '' }),
    }),
    {
      name: 'mo-gallery-desktop-menu',
      // 默认值迁移（不是用户的显式选择，补过之后他仍然可以手动改回来）：
      //  v2：首页默认收进 hidden。
      //  v3：运营 / 运营账号默认收进 hidden，同时把固定入口从 hidden 里摘掉
      //      （此前它们压根没有开关，hidden 里不该有它们）。
      //  v4：新增「打开应用默认进入的菜单」，老数据没有就取「跟随侧栏」。
      version: 4,
      migrate: (persisted, version) => {
        const value = (persisted ?? {}) as Partial<DesktopMenuState>
        // v4 起多了「默认落点」：老数据没有这个键的一律按「跟随侧栏」处理。
        if (version >= 4) {
          return {
            ...value,
            defaultMenu: isDesktopMenuKey(value.defaultMenu) ? value.defaultMenu : '',
          } as DesktopMenuState
        }
        const hidden = Array.isArray(value.hidden) ? [...value.hidden] : []
        if (version < 2 && !hidden.includes('home')) hidden.push('home')
        if (!hidden.includes('ops')) hidden.push('ops')
        if (!hidden.includes('accounts')) hidden.push('accounts')
        return { ...value, hidden, defaultMenu: '' } as DesktopMenuState
      },
      // 本地存储里可能残留旧版本或手改的键：丢弃未知项，免得菜单改名后
      // 那个键一直留在 hidden 里、对应的新菜单永远不显示；固定入口一并摘掉。
      merge: (persisted, current) => {
        const value = (persisted ?? {}) as Partial<DesktopMenuState>
        return {
          ...current,
          hidden: (Array.isArray(value.hidden) ? value.hidden : [...DESKTOP_MENU_DEFAULT_HIDDEN])
            .filter(isDesktopMenuKey)
            .filter((key) => !FIXED_DESKTOP_MENUS.includes(key)),
          // 落点不能指向隐藏项：老数据里两者可能已经自相矛盾，这里直接对齐。
          defaultMenu: isDesktopMenuKey(value.defaultMenu)
            && !(Array.isArray(value.hidden) ? value.hidden : []).includes(value.defaultMenu)
            ? value.defaultMenu
            : '',
        }
      },
    },
  ),
)

// 系统设置左侧导航（持久化：重新打开设置时回到上次停留的分区）
export type SettingsTabKey =
  | 'site'
  | 'personal-profile'
  | 'storage'
  | 'plugins'
  | 'comments'
  | 'account'
  | 'local-library'
  | 'library-personalization'
  | 'image-search'
  | 'library-location'
  | 'local-people'
  | 'local-semantic'
  | 'local-articles'
  | 'cache'
  | 'ai'
  | 'ai-scenes'
  | 'ai-usage'
  | 'agent-extensions'
  | 'appearance'
  | 'experimental'
  | 'log'
  | 'about'
  | 'menu-bar'
  | 'browser-extension'

interface SettingsNavState {
  tab: SettingsTabKey
  setTab: (tab: SettingsTabKey) => void
}

export const useSettingsNav = create<SettingsNavState>()(
  persist(
    (set) => ({
      tab: 'site',
      setTab: (tab) => set({ tab }),
    }),
    { name: 'mo-gallery-settings-nav' },
  ),
)

// 多窗口同步：主窗口与存储源表单窗口各自持有 store 实例，但 localStorage 同源共享。
// 任一窗口写入持久化偏好后，其余窗口通过 storage 事件重新水合 —— 在一个窗口里
// 改主题/语言/外观，另一个窗口即时生效（storage 事件只在“另一个”窗口触发，写入方
// 自身已经更新，无需处理）。未持久化的会话级状态不在同步范围内。
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === 'mo-gallery-preferences') usePreferences.persist.rehydrate()
    if (event.key === 'mo-gallery-file-preview-plugins') useFilePreviewPluginPreferences.persist.rehydrate()
    if (event.key === 'mo-gallery-settings-nav') useSettingsNav.persist.rehydrate()
    if (event.key === 'mo-gallery-local-library-sidebar') useLocalLibrarySidebar.persist.rehydrate()
    if (event.key === 'mo-gallery-cloud-library-sidebar') useCloudLibrarySidebar.persist.rehydrate()
    if (event.key === 'mo-gallery-desktop-menu') useDesktopMenu.persist.rehydrate()
  })
}

// 上传页参数（持久化：下次进入上传页时复用上次的设置；标题属于单次内容，不持久化）
export interface UploadPageSettings {
  uploadType: 'digital' | 'film'
  tags: string[]
  albumIds: string[]
  storyId: string
  filmRollId: string
  storageSourceId: string
  storagePath: string
  compressEnabled: boolean
  compressionFormat: 'webp' | 'avif'
  maxSizeMB: number
  showFlag: boolean
  stripGPS: boolean
  useCustomPrefix: boolean
}

interface UploadSettingsState extends UploadPageSettings {
  setUploadSettings: (patch: Partial<UploadPageSettings>) => void
}

export const defaultUploadPageSettings: UploadPageSettings = {
  uploadType: 'digital',
  tags: [],
  albumIds: [],
  storyId: '',
  filmRollId: '',
  storageSourceId: '',
  storagePath: '',
  compressEnabled: true,
  compressionFormat: 'avif',
  maxSizeMB: 4,
  showFlag: true,
  stripGPS: false,
  useCustomPrefix: false,
}

export const useUploadSettings = create<UploadSettingsState>()(
  persist(
    (set) => ({
      ...defaultUploadPageSettings,
      setUploadSettings: (patch) => set(patch),
    }),
    { name: 'mo-gallery-upload-settings' },
  ),
)
