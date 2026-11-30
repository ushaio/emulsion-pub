// 系统设置的「分组目录」：分组、标签、图标与保存方式都只在这里定义一份。
//
// 拆出来是因为它有两个消费方：
// - 系统设置页 `SettingsPage`（渲染全部分组）
// - 资源库窗口标题栏的「选项」弹窗 `LocalLibrarySettingsDialog`（只渲染「资源库」分组）
// 弹窗要跟设置页「共用一套」，就必须能拿到同一份 `TAB_GROUPS`；留在 `SettingsPage` 里
// 会形成 SettingsPage ↔ SettingsPane 的循环引用。

import {
  type LucideIcon,
  Info, HardDrive, MessageSquare, User, Server, ScanFace,
  Sparkles, FileText, Database, Puzzle, FolderOpen, Palette, Search, NotebookText, PanelLeft,
  Paintbrush, FlaskConical, Fingerprint, ChartColumn, ScanSearch, Chrome, MapPin, SlidersHorizontal,
} from 'lucide-react'
import type { SettingsTabKey } from '@/store/preferences'

export type Tab = SettingsTabKey

// 保存态：unified = 由顶部统一保存按钮提交；self = 标签内部自带保存；instant = 改动即时生效
export type SaveMode = 'unified' | 'self' | 'instant'

export interface TabMeta {
  key: Tab
  label: string
  icon: LucideIcon
  save: SaveMode
}

export interface TabGroup {
  title: string
  tabs: TabMeta[]
}

/** 「资源库」分组的标题。资源库窗口标题栏的「选项」弹窗只显示这一组。 */
export const RESOURCE_LIBRARY_GROUP = '资源库'

export const TAB_GROUPS: TabGroup[] = [
  {
    title: '站点与云端',
    tabs: [
      { key: 'site', label: '站点', icon: Server, save: 'unified' },
      // 「个人画像」放在站点之后：它是「我是谁、写给谁看」的底稿，站点与云端的一切
      // 内容（文章、运营选题）都以它为口径。存本地，不需要站点会话，所以后面
      // OFFLINE_SETTINGS_TABS 里也要有它。
      { key: 'personal-profile', label: '个人画像', icon: Fingerprint, save: 'self' },
      { key: 'appearance', label: '外观', icon: Palette, save: 'self' },
      { key: 'storage', label: '存储源', icon: HardDrive, save: 'self' },
      { key: 'plugins', label: '插件', icon: Puzzle, save: 'self' },
      { key: 'comments', label: '评论', icon: MessageSquare, save: 'unified' },
      { key: 'account', label: '账户', icon: User, save: 'instant' },
    ],
  },
  {
    title: RESOURCE_LIBRARY_GROUP,
    tabs: [
      // 「个性化」管的是**资源库怎么显示**（文件名落点、文件类型角标），整个资源库共用一份，
      // 与单个本地资源库无关；放在本组最前，因为它是这一组里最常翻的一个。
      // 图标用刷子（`Paintbrush`）而不是 Palette：后者是「外观」的图标，重复会被读成同一个东西。
      { key: 'library-personalization', label: '个性化', icon: Paintbrush, save: 'instant' },
      // 「本地资源库」原先在「本地」组里，但它管的是**资源库自身**的导入偏好与磁盘占用，
      // 与「文章 / 缓存」这类本机应用数据不是一回事，单独成组。
      // 资源库窗口标题栏的「选项」弹窗（LocalLibrarySettingsDialog）直接渲染这一组。
      { key: 'local-library', label: '本地资源库', icon: FolderOpen, save: 'instant' },
      // 「以图搜图」管的是右键「以图搜索」默认走哪套方案：embedding 语义向量（内容相似）
      // 还是感知哈希 pHash（近乎同一张的副本）。与个性化 / 本地资源库同组：都是资源库自身
      // 的浏览/检索偏好，且完全本地、不需要站点会话。
      { key: 'image-search', label: '以图搜图', icon: ScanSearch, save: 'instant' },
      { key: 'library-location', label: '拍摄位置', icon: MapPin, save: 'self' },
      // 「浏览器扩展」管的是**图片从哪进来**：网页图片经本地桥直接落进资源库，
      // 与「本地资源库」的导入偏好是同一件事的两个入口（一个是手动导入，
      // 一个是浏览器里拖一下就进来），所以归到本组。
      // 它也是这一组里唯一会开网络监听的，因此排最后。
      { key: 'browser-extension', label: '浏览器扩展', icon: Chrome, save: 'instant' },
    ],
  },
  {
    title: '本地',
    tabs: [
      { key: 'local-articles', label: '文章', icon: NotebookText, save: 'self' },
      { key: 'cache', label: '缓存', icon: Database, save: 'self' },
    ],
  },
  {
    title: 'AI',
    tabs: [
      { key: 'ai', label: '模型配置', icon: Sparkles, save: 'self' },
      { key: 'ai-scenes', label: '场景配置', icon: SlidersHorizontal, save: 'self' },
      // 「用量统计」紧挨模型配置，但**单独一栏**：模型配置讲的是「接哪个站、用哪个模型」，
      // 是要保存的一份设置；用量讲的是「过去这些调用花了多少」，是只读的账。塞进模型配置
      // 里会让人以为它也要保存，混在配置视图的 tab 里也容易被当成又一项配置。
      // 与「日志」「缓存」同层：都属于「查这条机器上的账」。
      { key: 'ai-usage', label: '用量统计', icon: ChartColumn, save: 'instant' },
      // 人物识别与语义检索都是「本地模型 + 本地推理」的能力：模型从哪来、装没装好，
      // 与「模型配置」是同一个心智模型，所以放在 AI 分组下、紧挨模型配置。
      { key: 'local-people', label: '人物识别', icon: ScanFace, save: 'instant' },
      { key: 'local-semantic', label: '语义检索', icon: Search, save: 'instant' },
      { key: 'agent-extensions', label: 'Agent 扩展', icon: Puzzle, save: 'self' },
    ],
  },
  {
    title: '系统',
    tabs: [
      // 「菜单栏」管的是侧栏显示哪些入口，属于应用自身的显示设置，与日志 / 关于同层，
      // 但比它们更常翻，放在这一组最前面。
      { key: 'menu-bar', label: '菜单栏', icon: PanelLeft, save: 'instant' },
      // 「实验性功能」放的是**还没定型、可能变或可能撤**的能力：功能本身能用，但不做稳定承诺，
      // 因此与语义检索这类正式能力分开摆，用户点进来就知道自己在开关实验开关。
      { key: 'experimental', label: '实验性功能', icon: FlaskConical, save: 'self' },
      { key: 'log', label: '日志', icon: FileText, save: 'self' },
      { key: 'about', label: '关于', icon: Info, save: 'instant' },
    ],
  },
]

export const TAB_META: Record<Tab, TabMeta> = Object.fromEntries(
  TAB_GROUPS.flatMap(group => group.tabs).map(meta => [meta.key, meta]),
) as Record<Tab, TabMeta>

/** 按标题取分组（弹窗与设置页共用同一份目录）。 */
export function settingsGroup(title: string): TabGroup | undefined {
  return TAB_GROUPS.find(group => group.title === title)
}

export const OFFLINE_SETTINGS_TABS = new Set<Tab>(['personal-profile', 'appearance', 'plugins', 'local-library', 'library-personalization', 'image-search', 'library-location', 'local-people', 'local-semantic', 'local-articles', 'ai', 'ai-scenes', 'ai-usage', 'agent-extensions', 'experimental', 'log', 'cache', 'about', 'menu-bar', 'browser-extension'])

// MO云 模式下没有自部署站点的后端：评论（站点评论契约）与存储源（`StorageTab` 的 sources 模式，
// 只有自部署的上传与存储整理用得上）都是自部署专有入口，与侧栏 MO_CLOUD_HIDDEN_PATHS 同口径 ——
// 切到 MO云 后这两个标签整块从设置导航里收起。
// 「插件」不再按云服务收起：插件市场在 MO云 下照常可用，只有**依托自部署的插件类型**
// （插件仓库分类「存储与上传」那一类）不进列表——判据在 `StorageTab` 的 isSelfHostedOnlyPlugin。
export const SELF_HOSTED_ONLY_TABS = new Set<Tab>(['storage', 'comments'])

// 满高、无内边距的标签（内部自行处理滚动）
export const FULL_HEIGHT_TABS = new Set<Tab>(['ai', 'ai-scenes', 'agent-extensions', 'plugins', 'cache'])

// 读取云端 settings 的标签。GetSettings 是一次云端往返（proxy GET /admin/settings/），
// 只有这两个标签用到它，因此按需拉取：其余标签不必为用不到的请求等待。
export const CONFIG_TABS = new Set<Tab>(['site', 'comments'])
