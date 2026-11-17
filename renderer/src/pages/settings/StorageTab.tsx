// 系统设置 · 存储源 / 插件（StorageSource CRUD）

import { useState, useEffect, useCallback } from 'react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { toast } from 'sonner'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
import { useDataRevision } from '@/hooks/useDataRevision'
import { usePreferences } from '@/store/preferences'
import { useCloudService } from '@/store/cloud-service'
import { t } from '@/lib/i18n'
import { Skeleton } from '@/components/admin/Skeleton'
import { SimpleDeleteDialog } from '@/components/admin/SimpleDeleteDialog'
import { SelectDropdown } from '@/components/ui/SelectDropdown'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { isDevelopmentBuild } from '@/lib/desktop/app-updater'
import { openSourceFormWindow } from '@/lib/desktop/settings-window'
import { definedRecord } from '@/lib/desktop/wails-contracts'
import { marketplaceText, marketplaceTextValues, type MarketplaceText } from '@/lib/plugin/marketplace-text'
import {CreateDesktopStorageSource, GetDesktopSystemPlugins, GetDesktopPluginMarketplace, InstallDesktopMarketplacePlugin, ListDesktopSystemPluginVersions, InstallDesktopSystemPlugin, InstallDesktopSystemPluginPackage, UninstallDesktopSystemPlugin, OpenDesktopSystemPluginLocation, SetDesktopSystemPluginEnabled, SelectDesktopStoragePluginManifest, SelectDesktopStoragePluginPackage, RollbackDesktopSystemPlugin, DeleteDesktopStorageSource, GetDesktopStorageSourceCredentials, SetDesktopStorageSourceEnabled, TestDesktopStorageSource, UpdateDesktopStorageSource, GetStorageSources} from '@/../bindings/mo-gallery-desktop/app'
import { Browser } from '@wailsio/runtime'
import {
  Loader2,
  HardDrive,
  RefreshCw,
  Pencil,
  Trash2,
  Plus,
  Check,
  Cloud,
  Eye,
  EyeOff,
  FolderOpen,
  Database,
  Github,
  ExternalLink,
  Puzzle,
  Archive,
  Download,
  CircleCheck,
  TriangleAlert,
  Power,
  Search,
  PackageOpen,
} from 'lucide-react'
import { getErrorMessage, inputClass, inputStyle, btnPrimary, Field, isRecord } from './shared'
import { InstalledPluginCard, pluginIcon, type InstalledPluginCardVersion } from './InstalledPluginCard'
import { NodeRuntimeCard } from './NodeRuntimeCard'
// ─── Tab 3: 存储（StorageSource CRUD） ─────────────────

export interface StorageSource {
  id: string
  name: string
  type: string
  accessKey?: string
  secretKey?: string
  bucket?: string
  region?: string
  endpoint?: string
  publicUrl?: string
  basePath?: string
  branch?: string
  accessMethod?: string
  config?: Record<string, string>
  runtime?: string
  pluginId?: string
  local?: boolean
  /** False when the source outlived its plugin (uninstalling keeps sources). */
  pluginInstalled?: boolean
  /** False when the plugin itself is disabled in the installed list; the source stays configured but unusable. */
  pluginEnabled?: boolean
  enabled?: boolean
  status?: string
  lastError?: string
}

export interface PluginDescriptor {
  id: string
  version: string
  apiVersion: string
  coreApiVersion?: string
  name: string
  description?: string
  type: 'node' | 'executable' | string
  runtime?: string
  platform?: string
  platforms?: string[]
  command?: string
  args?: string[]
  runtimeAvailable: boolean
  runtimeStatus?: string
  signatureStatus?: string
  compatibilityStatus?: string
  builtIn: boolean
  official: boolean
  installed: boolean
  /** 用户是否启用了这个插件；停用后宿主会拒绝为它启动 runtime。 */
  enabled: boolean
  manifestPath?: string
  capabilities?: string[]
  contributions?: Array<{ domain: string; apiVersion: string; capabilities?: string[] }>
  permissions?: string[]
  configSchema?: Record<string, unknown>
  credentialSchema?: Record<string, unknown>
  /** 非空表示插件自带 web 配置界面（ui@1），宿主改为沙箱 iframe 渲染。 */
  ui?: { entry: string } | null
}

interface PluginVersionDescriptor {
  pluginId: string
  version: string
  type: string
  runtime?: string
  platforms?: string[]
  active: boolean
  runtimeAvailable: boolean
  runtimeStatus?: string
  signatureStatus?: string
}

// 索引文案（`name` / `description`）的类型与取法统一放在 lib/plugin/marketplace-text.ts：上传参数面板
// 里那枚插件名小标签也走同一份 —— 两边各解析一遍，同一个插件就会在设置页和上传页显示成两个名字
// （`webdav` 的包内 manifest 名字还是「WebDAV (飞牛云 / 通用)」，索引里早已是「WebDAV」）。

interface MarketplacePlugin {
  id: string
  /** 索引里的插件名，必填；按界面语言取用见 `marketplaceText`。 */
  name: MarketplaceText
  /** 索引里的介绍，可省略（第三方索引常常只有一句英文）。 */
  description?: MarketplaceText
  author?: string
  version: string
  coreApiVersion: string
  /**
   * 索引里的分栏名（`storage` / `image` / …）。可缺失：旧缓存索引与第三方索引不带它。
   * 索引里既可以写单个 slug，也可以写 slug 数组（同一个插件同时挂在多个货架上），
   * 宿主统一归一成数组再给界面，所以这里已经是数组。
   */
  category?: string[]
  contributions?: Array<{ domain: string; apiVersion: string; capabilities?: string[] }>
  homepage?: string
  repository?: string
  available: boolean
  compatibilityStatus: string
  installedVersion?: string
  updateAvailable: boolean
}

interface MarketplaceCatalog {
  schemaVersion: number
  sourceName: string
  sourceUrl: string
  updatedAt?: string
  fetchedAt: string
  cached: boolean
  stale: boolean
  warning?: string
  /** 插件分类目录：仓库分类文件（categories.json）的镜像，见 `MarketplaceCategory`。 */
  categories: MarketplaceCategory[]
  plugins: MarketplacePlugin[]
}

/**
 * 插件分类目录。分类不写死在客户端：仓库根的分类文件（宿主拉取后随市场目录一起给界面，
 * 见 `MarketplaceCatalog.categories`）说了有哪些分类、各叫什么、按什么顺序排——仓库里加一栏、
 * 改个名或调个顺序，客户端下一次拉取就跟着变。
 */
interface MarketplaceCategory {
  id: string
  /** 界面语言代码 → 分类名。 */
  name?: Record<string, string>
  /** 这一栏认领的插件能力域（见 `marketplaceCategoryForDomain`）。 */
  domains?: string[]
}

/**
 * 兜底那一栏的 id：插件没声明 `category`、能力域也没人认领时落进这里。仓库目录里通常也有它，
 * 但目录整个拉不到时（首次启动就断网、第三方镜像）界面同样得有落点，所以这个 id 与它的兜底标题
 * 留在客户端——它是界面自己的兜底行为，不是分类词表。
 */
const MARKETPLACE_CATEGORY_FALLBACK = 'other'

/**
 * `category` 的两种写法都收：单个 slug 与 slug 数组。宿主解析索引时已经做过同一套归一
 * （去空白、统一小写、去重），这里再折一遍是为了兼容**旧版宿主**——它只会给出单个字符串，
 * 而界面不该为此多出一种分支（用 Vite dev server 对着旧二进制调界面时就是这个情形）。
 */
function normalizeMarketplaceCategories(value: string | string[] | undefined): string[] {
  const list = Array.isArray(value) ? value : value === undefined ? [] : [value]
  const seen = new Set<string>()
  for (const item of list) {
    const id = (item ?? '').trim().toLowerCase()
    if (id) seen.add(id)
  }
  return [...seen]
}

/** 目录里这一栏是否认领某个能力域（插件上报的域值大小写不定，比较前统一小写）。 */
function marketplaceCategoryClaimsDomain(category: MarketplaceCategory, domain: string): boolean {
  return (category.domains ?? []).some(claimed => (claimed ?? '').trim().toLowerCase() === domain)
}

/** 目录里的分类 id。宿主已归一过空白与大小写，这里再折一遍是为了抗住目录的第三方镜像。 */
function marketplaceCategoryIdOf(category: MarketplaceCategory): string {
  return (category.id ?? '').trim().toLowerCase()
}

/**
 * 目录里第一个认领该能力域的分栏。目录顺序就是分栏顺序，所以第一个命中的也就是优先级最高的。
 * 目录里没人认领 `ui`（或别的域）：`ui` 说的是「这个插件带网页配置界面」，不是它在做什么，
 * 遇到它继续看下一个域（s3-compatible 就是 `storage` + `ui` 两个域）。
 */
function marketplaceCategoryForDomain(categories: MarketplaceCategory[] | undefined, domain: string): string | undefined {
  for (const category of categories ?? []) {
    if (marketplaceCategoryClaimsDomain(category, domain)) return marketplaceCategoryIdOf(category)
  }
  return undefined
}

/**
 * 插件所属的分栏（可能不止一个）。缺分类、分类只写了空白、能力域也没人认领 ⇒ 落进「其他」栏，
 * 而不是凭空多出一栏无名分类。
 */
function marketplaceCategoriesOf(plugin: MarketplacePlugin, categories?: MarketplaceCategory[]): string[] {
  // 索引显式写的分栏优先：它能表达「与能力域不一致」的归类（域只说明插件做什么，
  // 分栏是运营侧的货架摆放），目录外的取值也原样保留成独立一栏。显式写了就不再叠能力域，
  // 否则运营把一个插件从某一栏撤下时，能力域又把它拽回去，摆放就失去了意义。
  const explicit = normalizeMarketplaceCategories(plugin.category)
  if (explicit.length > 0) return explicit
  for (const contribution of plugin.contributions ?? []) {
    const mapped = marketplaceCategoryForDomain(categories, (contribution.domain ?? '').trim().toLowerCase())
    if (mapped) return [mapped]
  }
  return [MARKETPLACE_CATEGORY_FALLBACK]
}

/**
 * 分类名按界面语言从目录里取；目录里没这一栏、或这一栏没有这个语言的名字，就退回另一个语言，
 * 再退回 id。兜底那一栏若连目录都没给它名字，用客户端内置的标题，免得左栏出现光秃秃的 `other`。
 */
function marketplaceCategoryLabel(id: string, english: boolean, categories?: MarketplaceCategory[]): string {
  const name = categories?.find(category => marketplaceCategoryIdOf(category) === id)?.name
  const label = english ? name?.en || name?.zh : name?.zh || name?.en
  if (label && label.trim()) return label.trim()
  if (id === MARKETPLACE_CATEGORY_FALLBACK) return english ? 'Other' : '其他'
  return id
}

/**
 * 空列表的文案。三种成因要说三句话，顺序不能反：
 * 1. 整库都没有命中（`pluginCount === 0`）——有搜索词就怪搜索，否则是仓库本来就空。
 * 2. 只有当前分类没成员——搜索把别的分类留下、把这一栏筛空了就是这种。
 * 先判分类是错的：全库被筛空时若先看分类，会误报成「就这一栏是空的」。
 */
function marketplaceEmptyText(pluginCount: number, query: string, category: string, english: boolean, categories?: MarketplaceCategory[]): string {
  if (pluginCount === 0) {
    if (query) return english ? 'No plugin matches the search' : '没有匹配的插件'
    return english ? 'The repository lists no plugin yet' : '仓库中暂无插件'
  }
  return `${marketplaceCategoryLabel(category, english, categories)}${english ? ' has no plugin right now' : ' 下暂无插件'}`
}

interface SchemaField {
  key: string
  title: string
  type: string
  secret: boolean
  required: boolean
  description?: string
}

function localizedSchemaText(field: Record<string, unknown>, key: 'title' | 'description', language: 'zh' | 'en'): string | undefined {
  const translations = field['x-i18n']
  if (isRecord(translations)) {
    const locale = translations[language] || translations[language === 'zh' ? 'zh-CN' : 'en-US']
    if (isRecord(locale) && typeof locale[key] === 'string') return locale[key] as string
  }
  return typeof field[key] === 'string' ? field[key] as string : undefined
}

function schemaFields(schema: Record<string, unknown> | undefined, language: 'zh' | 'en' = 'zh'): SchemaField[] {
  const properties = schema?.properties
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return []
  const requiredValues = Array.isArray(schema?.required) ? schema.required.filter((value): value is string => typeof value === 'string') : []
  const required = new Set(requiredValues)
  return Object.entries(properties as Record<string, unknown>).flatMap(([key, value]) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return []
    const field = value as Record<string, unknown>
    return [{
      key,
      title: localizedSchemaText(field, 'title', language) || key,
      type: typeof field.type === 'string' ? field.type : 'string',
      secret: field.format === 'password' || field.secret === true,
      required: field.required === true || required.has(key),
      description: localizedSchemaText(field, 'description', language),
    }]
  })
}

const STORAGE_TYPE_META: Record<string, { label: string; icon: typeof HardDrive }> = {
  local: { label: '本地存储', icon: HardDrive },
  github: { label: 'GitHub', icon: Github },
  s3: { label: 'S3/R2', icon: Cloud },
}

function storageTypeMeta(type: string, plugin?: Pick<PluginDescriptor, 'id' | 'name'>) {
  if (plugin?.name) {
    const icon = plugin.id === 'github' ? Github : plugin.id === 's3-compatible' ? Cloud : plugin.id === 'webdav' ? FolderOpen : Database
    return { label: plugin.name, icon }
  }
  if (type === 's3-compatible') return STORAGE_TYPE_META.s3
  return STORAGE_TYPE_META[type] || { label: type || '存储插件', icon: Database }
}

function supportsStorage(plugin: PluginDescriptor) {
  return plugin.contributions?.some(contribution => contribution.domain === 'storage')
    || plugin.capabilities?.some(capability => capability.startsWith('object.') || capability === 'source.validate')
    || plugin.id === 'github'
    || plugin.id === 's3-compatible'
}

/**
 * 「依托自部署」的插件类型：目前只有插件仓库 `categories.json` 里的「存储与上传」一栏
 * （id `storage`，认领 `storage` 能力域）。MO云 模式下上传直传官网云相册、「存储整理」入口
 * 也一并收起，这类插件在该模式下没有任何可用面，所以整块不列出。
 * 仓库将来再添同类分栏时往这里加 id 即可（列表与已安装两个视图共用同一份判据）。
 */
const SELF_HOSTED_ONLY_PLUGIN_CATEGORIES = new Set(['storage'])

/**
 * 这个插件是不是「依托自部署」的那一类。三路取或，任一路命中即算：
 * 1. 分栏落在上面那一栏；分栏优先是索引的摆放规则（`marketplaceCategoriesOf` 显式分类压过能力域），
 *    运营把插件从某一栏撤下时，能力域不会再把它拽回来；
 * 2. 自己声明了 `storage` 能力域：第三方索引可能没有目录（拿不到分栏名）或换了归类，别漏掉；
 * 3. 两个内置存储插件的 id：索引里漏写能力域也不能让它们漏出来。
 */
function isSelfHostedOnlyPlugin(
  plugin: Pick<MarketplacePlugin, 'id' | 'category' | 'contributions'>,
  categories?: MarketplaceCategory[],
) {
  return marketplaceCategoriesOf(plugin as MarketplacePlugin, categories)
    .some(id => SELF_HOSTED_ONLY_PLUGIN_CATEGORIES.has(id))
    || (plugin.contributions ?? []).some(contribution => (contribution.domain ?? '').trim().toLowerCase() === 'storage')
    || plugin.id === 'github'
    || plugin.id === 's3-compatible'
}

function sourceStatus(source: StorageSource) {
  // Checked before `enabled`: a missing plugin is the blocking condition and
  // explains why the source no longer appears in storage maintenance, whereas
  // "已停用" is a state the user chose deliberately.
  if (source.pluginInstalled === false) return { label: '插件未安装', tone: 'error' as const }
  // 也放在 `enabled` 之前：源自己没被停用，但插件停用后它取不到运行时，
  // 「已停用」会让用户以为是自己关了这条源，所以这里说明是插件被停用。
  if (source.pluginEnabled === false) return { label: '插件已停用', tone: 'muted' as const }
  if (source.enabled === false) return { label: '已停用', tone: 'muted' as const }
  if (source.lastError || source.status === 'error' || source.status === 'failed') return { label: '连接异常', tone: 'error' as const }
  if (source.status === 'ready' || source.status === 'healthy' || source.status === 'active') return { label: '运行正常', tone: 'success' as const }
  return { label: '尚未测试', tone: 'pending' as const }
}
export function StorageTab({ mode = 'sources' }: { mode?: 'sources' | 'plugins' } = {}) {
  const { language } = usePreferences()
  // MO云 模式下插件市场照常可用，只把「依托自部署」的插件类型摘掉（见 isSelfHostedOnlyPlugin）。
  const moCloud = useCloudService(state => state.service) === 'mo'
  const [developmentBuild, setDevelopmentBuild] = useState(false)
  const [activePluginTab, setActivePluginTab] = useState('')
  const [sources, setSources] = useState<StorageSource[]>([])
  const [plugins, setPlugins] = useState<PluginDescriptor[]>([])
  const [pluginToggleBusy, setPluginToggleBusy] = useState('')
  const [loading, setLoading] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<StorageSource | null>(null)
  const [uninstallTarget, setUninstallTarget] = useState<PluginDescriptor | null>(null)
  const [pluginVersions, setPluginVersions] = useState<Record<string, PluginVersionDescriptor[]>>({})
  const [versionLoading, setVersionLoading] = useState<string | null>(null)
  // 只用到 version 字符串：回滚卡片回传的是卡片的展示型版本对象，
  // 不是列表里那份完整的 PluginVersionDescriptor。
  const [rollbackTarget, setRollbackTarget] = useState<{ plugin: PluginDescriptor; version: InstalledPluginCardVersion } | null>(null)
  const [pluginView, setPluginView] = useState<'marketplace' | 'installed'>('marketplace')
  const [marketplace, setMarketplace] = useState<MarketplaceCatalog | null>(null)
  const [marketplaceLoading, setMarketplaceLoading] = useState(false)
  const [marketplaceError, setMarketplaceError] = useState('')
  const [marketplaceQuery, setMarketplaceQuery] = useState('')
  // 'all' 或某个分类 slug；分类在新数据里消失时由 activeMarketplaceCategory 兜回 'all'。
  const [marketplaceCategory, setMarketplaceCategory] = useState('all')
  const [installingMarketplacePlugin, setInstallingMarketplacePlugin] = useState('')
  const fetchSources = useCallback(async () => {
    setLoading(true)
    try {
      const result = await GetStorageSources()
      setSources((result || []).map(source => ({
        ...source,
        accessKey: source.accessKey ?? undefined,
        secretKey: source.secretKey ?? undefined,
        bucket: source.bucket ?? undefined,
        region: source.region ?? undefined,
        endpoint: source.endpoint ?? undefined,
        publicUrl: source.publicUrl ?? undefined,
        basePath: source.basePath ?? undefined,
        branch: source.branch ?? undefined,
        accessMethod: source.accessMethod ?? undefined,
        config: definedRecord(source.config),
      })))
    } catch {} finally { setLoading(false) }
  }, [])

  const fetchPlugins = useCallback(async () => {
    try {
      const result = await GetDesktopSystemPlugins()
      setPlugins((result || []) as PluginDescriptor[])
    } catch {}
  }, [])

  // 插件的启用/停用。停用不会删除任何配置：存储源与凭据照旧保留，只是取不到
  // runtime（后端在每个使用入口都会拦），重新启用即恢复，所以这里不弹确认。
  // 存储源列表要一起刷新：源本身没变，但它的状态文案取决于插件是否启用。
  const togglePluginEnabled = async (plugin: PluginDescriptor) => {
    setPluginToggleBusy(plugin.id)
    try {
      await SetDesktopSystemPluginEnabled(plugin.id, !plugin.enabled)
      await fetchPlugins()
      await fetchSources()
    } catch (cause) { toast.error(getErrorMessage(cause)) }
    finally { setPluginToggleBusy('') }
  }

  const fetchMarketplace = useCallback(async (force = false) => {
    setMarketplaceLoading(true)
    setMarketplaceError('')
    try {
      const result = await GetDesktopPluginMarketplace(force)
      const catalog = result as MarketplaceCatalog
      setMarketplace({
        ...catalog,
        plugins: Array.isArray(catalog.plugins) ? catalog.plugins : [],
      })
    } catch (err: unknown) {
      setMarketplaceError(getErrorMessage(err) || '无法获取插件市场')
    } finally {
      setMarketplaceLoading(false)
    }
  }, [])

  const storageSourcesRevision = useDataRevision('storage-sources')
  useCachedPageEffect(() => { void fetchSources(); void fetchPlugins() }, [fetchSources, fetchPlugins, storageSourcesRevision])


  // 插件市场目录不只市场列表在用：「已安装」列表与存储视图里的插件名/介绍也取自它
  // （见 installedPluginName），所以这两个视图同样拉一次。宿主侧有 15 分钟缓存，
  // 从市场页切过来时通常只是取内存里的那份，不额外产生网络请求。
  useEffect(() => {
    if (mode === 'plugins' || mode === 'sources') void fetchMarketplace(false)
  }, [fetchMarketplace, mode])

  useEffect(() => {
    let active = true
    void isDevelopmentBuild().then((isDev) => {
      if (active) setDevelopmentBuild(isDev)
    }).catch(() => {
      if (active) setDevelopmentBuild(false)
    })
    return () => { active = false }
  }, [])

  const installedPlugins = plugins.filter(plugin => plugin.installed)
  const storagePlugins = installedPlugins.filter(supportsStorage)
  const resolvedPluginTab = storagePlugins.some(plugin => plugin.id === activePluginTab)
    ? activePluginTab
    : storagePlugins[0]?.id || ''
  const activePlugin = storagePlugins.find(plugin => plugin.id === resolvedPluginTab)
  const activeSources = resolvedPluginTab
    ? sources.filter(source => (source.pluginId || source.type) === resolvedPluginTab)
    : []
  const orphanedSources = sources.filter(source => !storagePlugins.some(plugin => plugin.id === (source.pluginId || source.type)))

  const installPlugin = async () => {
    if (!developmentBuild) {
      // 目录安装仍限开发构建（打包好的插件包，包括未签名的，走「导入插件包」即可）。
      toast.error('生产构建不能直接安装未打包的插件目录，请改用「导入插件包」')
      return
    }
    try {
      const pluginDirectory = await SelectDesktopStoragePluginManifest()
      if (!pluginDirectory) return
      await InstallDesktopSystemPlugin(pluginDirectory)
      await fetchPlugins()
      toast.success('插件已安装')
    } catch (err: unknown) {
      toast.error(getErrorMessage(err) || '插件安装失败')
    }
  }

  const installPluginPackage = async () => {
    try {
      const packagePath = await SelectDesktopStoragePluginPackage()
      if (!packagePath) return
      await InstallDesktopSystemPluginPackage(packagePath)
      await fetchPlugins()
      toast.success('插件包已安装')
    } catch (err: unknown) {
      toast.error(getErrorMessage(err) || '插件包安装失败')
    }
  }

  const installMarketplacePlugin = async (plugin: MarketplacePlugin) => {
    setInstallingMarketplacePlugin(plugin.id)
    try {
      await InstallDesktopMarketplacePlugin(plugin.id, plugin.version)
      await fetchPlugins()
      await fetchMarketplace(false)
      toast.success(plugin.updateAvailable ? '插件已更新' : '插件已安装')
    } catch (err: unknown) {
      toast.error(getErrorMessage(err) || '插件安装失败')
    } finally {
      setInstallingMarketplacePlugin('')
    }
  }

  const loadPluginVersions = async (pluginID: string) => {
    setVersionLoading(pluginID)
    try {
      const result = await ListDesktopSystemPluginVersions(pluginID)
      setPluginVersions(previous => ({ ...previous, [pluginID]: (result || []) as PluginVersionDescriptor[] }))
    } catch (err: unknown) {
      toast.error(getErrorMessage(err) || '无法读取插件版本')
    } finally {
      setVersionLoading(null)
    }
  }

  const confirmRollback = async () => {
    if (!rollbackTarget) return
    try {
      await RollbackDesktopSystemPlugin(rollbackTarget.plugin.id, rollbackTarget.version.version)
      toast.success(`插件已回滚到 v${rollbackTarget.version.version}`)
      setRollbackTarget(null)
      await fetchPlugins()
      await loadPluginVersions(rollbackTarget.plugin.id)
    } catch (err: unknown) {
      toast.error(getErrorMessage(err) || '插件回滚失败')
    }
  }

  const openPluginLocation = async (pluginID: string) => {
    try {
      await OpenDesktopSystemPluginLocation(pluginID)
    } catch (err: unknown) {
      toast.error(getErrorMessage(err) || '无法打开插件位置')
    }
  }

  const confirmUninstall = async () => {
    if (!uninstallTarget) return
    try {
      await UninstallDesktopSystemPlugin(uninstallTarget.id)
      toast.success('插件已卸载')
      setUninstallTarget(null)
      await fetchPlugins()
    } catch (err: unknown) {
      toast.error(getErrorMessage(err) || '插件卸载失败')
    }
  }


  const confirmDelete = async () => {
    if (!deleteTarget) return
    try {
      await DeleteDesktopStorageSource(deleteTarget.id)
      toast.success('已删除')
      setDeleteTarget(null)
      fetchSources()
    } catch (err: unknown) {
      toast.error(getErrorMessage(err) || '删除失败')
    }
  }

  // 目录先取出来：MO云 模式的隐藏判据要拿它把能力域映射成分栏（见 isSelfHostedOnlyPlugin）。
  const marketplaceCategories = marketplace?.categories
  // MO云 模式下「存储与上传」类插件整块不列出。已安装列表同样过滤：这类插件在该模式下既配不了
  // 也测不了（存储源标签本身也收起了），留在列表里只会给一个点不动的入口；切回自部署即恢复。
  const installedSystemPlugins = installedPlugins.filter(plugin => !moCloud || !isSelfHostedOnlyPlugin(plugin, marketplaceCategories))
  const hiddenInstalledPluginCount = installedPlugins.length - installedSystemPlugins.length
  const english = language === 'en'

  /**
   * 「已安装」列表与存储视图里显示插件名/介绍时，优先用**市场索引**里同一个 id 的本地化文案。
   *
   * 包内 manifest 的 name/description 是纯字符串，而且它躺在**已发布的签名包**里：改插件仓库的源码
   * 只对新发的版本生效，改索引却立刻生效。所以索引是这些文案当下唯一能跟着界面语言走的来源
   * （索引拿不到、或这个 id 不在索引里——自编译的插件目录、第三方插件包——就回落包内 manifest 原文）。
   */
  const marketplacePluginOf = (pluginId: string) => (marketplace?.plugins || []).find(item => item.id === pluginId)
  const installedPluginName = (plugin: PluginDescriptor) =>
    marketplaceText(marketplacePluginOf(plugin.id)?.name, english) || plugin.name || plugin.id
  const installedPluginDescription = (plugin: PluginDescriptor) =>
    marketplaceText(marketplacePluginOf(plugin.id)?.description, english) || plugin.description || ''

  const normalizedMarketplaceQuery = marketplaceQuery.trim().toLocaleLowerCase()
  // MO云 模式先把「存储与上传」类插件整块摘掉，再按关键词过滤：分类栏的成员、计数与卡片列表都
  // 建立在这份集合上，所以被摘掉的那一栏连分类栏都不会出现，而不是留一个永远为空的栏。
  const listedMarketplacePlugins = (marketplace?.plugins || [])
    .filter(plugin => !moCloud || !isSelfHostedOnlyPlugin(plugin, marketplaceCategories))
  const hiddenMarketplacePluginCount = (marketplace?.plugins || []).length - listedMarketplacePlugins.length
  // 先按关键词过滤，分类栏的计数与列表都建立在这个集合上：搜索时「哪一栏还剩几条」才对得上。
  const searchedMarketplacePlugins = listedMarketplacePlugins.filter(plugin => {
    if (!normalizedMarketplaceQuery) return true
    // 名称与介绍现在按语言分列，搜索要两种语言都能命中，所以把各语言的文案都摊平进来
    // （界面显示的是当前语言那一条，但用户可能照着另一种语言的说明去搜）。
    return [plugin.id, plugin.author, ...marketplaceTextValues(plugin.name), ...marketplaceTextValues(plugin.description)]
      .some(value => value?.toLocaleLowerCase().includes(normalizedMarketplaceQuery))
  })
  // 分类栏的分栏顺序由仓库目录给（目录里的空栏也占位：仓库加一栏，客户端下一次拉取就跟着出现），
  // 目录里没有、插件数据里出现的分类（第三方索引、目录还没更新）按 id 排序缀在后面。
  // 成员取**本模式下可见的全量**里出现过的分类（输入搜索时不会忽隐忽现），计数取搜索后的集合。
  // 目录声明的分栏也要过一遍隐藏判据：MO云 模式下「存储与上传」那一栏既不该有成员，也不该留一个
  // 恒为 0 的空栏。（declared 来自目录而不是插件数据，只过滤成员是删不掉它的。）
  const marketplaceCategoryIds = (() => {
    const declared = (marketplaceCategories ?? []).map(marketplaceCategoryIdOf)
      .filter(id => id && (!moCloud || !SELF_HOSTED_ONLY_PLUGIN_CATEGORIES.has(id)))
    const known = new Set(declared)
    const present = new Set<string>()
    for (const plugin of listedMarketplacePlugins) {
      for (const id of marketplaceCategoriesOf(plugin, marketplaceCategories)) present.add(id)
    }
    const extra = [...present].filter(id => !known.has(id)).sort()
    return [...declared, ...extra]
  })()
  const marketplaceCategoryCounts = new Map<string, number>()
  for (const plugin of searchedMarketplacePlugins) {
    // 多栏插件在它所属的每一栏各计一次：左栏里的数是「这一栏下有几条」，不是「全库有几条」，
    // 所以各栏计数之和可以大于「全部」的条数。
    for (const id of marketplaceCategoriesOf(plugin, marketplaceCategories)) {
      marketplaceCategoryCounts.set(id, (marketplaceCategoryCounts.get(id) ?? 0) + 1)
    }
  }
  const activeMarketplaceCategory = marketplaceCategory === 'all' || marketplaceCategoryIds.includes(marketplaceCategory)
    ? marketplaceCategory
    : 'all'
  const visibleMarketplacePlugins = activeMarketplaceCategory === 'all'
    ? searchedMarketplacePlugins
    : searchedMarketplacePlugins.filter(plugin => marketplaceCategoriesOf(plugin, marketplaceCategories).includes(activeMarketplaceCategory))
  // 「全部」平铺一份列表（不按分类分段），并且一行两张卡片：多栏插件因此只出现一次，分类改由卡片
  // 下方的标签表达。分段会让挂两栏的插件重复出现，而左栏的计数已经把「各栏各有几条」讲清楚了。
  // 选中某一栏时列表照旧只留该栏的插件（visibleMarketplacePlugins 已经过滤好）。

  return (
    <div className="space-y-6">
      {mode === 'plugins' && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SegmentedTabs
              fill={false}
              ariaLabel="插件视图"
              value={pluginView}
              onChange={setPluginView}
              options={[
                { value: 'marketplace', label: '插件市场' },
                { value: 'installed', label: `已安装 (${installedSystemPlugins.length})` },
              ]}
            />
            {pluginView === 'marketplace' ? (
              <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
                <InputGroup className="h-9 w-full max-w-64 rounded-md" style={{ borderColor: 'var(--border)' }}>
                  <InputGroupAddon align="inline-start">
                    <Search size={14} style={{ color: 'var(--muted-foreground)' }} />
                  </InputGroupAddon>
                  <InputGroupInput value={marketplaceQuery} onChange={event => setMarketplaceQuery(event.target.value)} placeholder="搜索插件"
                    className="h-9 text-xs md:text-xs" />
                </InputGroup>
                <Button variant="outline" size="sm" type="button" onClick={() => void fetchMarketplace(true)} disabled={marketplaceLoading}
                  title="刷新插件市场" aria-label="刷新插件市场"
                  className="flex size-9 shrink-0 items-center justify-center rounded-md border transition-colors hover:bg-secondary disabled:opacity-50"
                  style={{ borderColor: 'var(--border)' }}>
                  <RefreshCw size={15} className={marketplaceLoading ? 'animate-spin' : ''} />
                </Button>
              </div>
            ) : (
              /* 安装入口贴着标签行最右侧：它原先压在列表底部，插件多了要滚到底才看得见。
                 尺寸与「插件市场」那一侧的搜索框、刷新按钮同高（36px），切换视图时不跳动。
                 早前这两个入口只有图标，另配一行虚线说明「开发模式可导入未打包插件目录；正式
                 构建仅允许安装经过签名校验的插件包」——说明行说的正是这两个按钮的区别，等于
                 把同一件事讲两遍。现在按钮自己带文字、未签名与目录限制挂在 title 上，那一行
                 整条去掉。（未签名包现在允许安装与使用，只在已安装卡片上打「未签名」徽章。） */
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                <Button variant="outline" size="sm" type="button" onClick={() => void installPluginPackage()}
                  title="导入插件包；未签名的包会标记为「未签名」，仍可正常安装与使用"
                  className="flex h-9 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs transition-colors hover:bg-secondary"
                  style={{ borderColor: 'var(--border)' }}>
                  <Archive size={15} />导入插件包
                </Button>
                {developmentBuild && (
                  <Button variant="outline" size="sm" type="button" onClick={() => void installPlugin()}
                    title="安装未打包的插件目录（仅开发构建）"
                    className="flex h-9 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs transition-colors hover:bg-secondary"
                    style={{ borderColor: 'var(--border)' }}>
                    <Puzzle size={15} />安装开发目录
                  </Button>
                )}
              </div>
            )}
          </div>

          {/* Node 运行时是插件与人脸识别共用的宿主依赖，安装包已不再内置它：就排在页签头部
              正下方。此前它吊在整个列表末尾（市场分类左栏又会随滚动吸顶），插件一多就要滚
              几屏才看得到——而「插件起不来」正是最需要它的时刻。 */}
          <NodeRuntimeCard />

          {pluginView === 'marketplace' ? (
            <div className="flex items-start gap-6">
              {/* 还没拿到市场数据（首次加载 / 载入失败）时不画分类栏：那两种状态下右栏是
                  整块的骨架或错误说明，左栏只剩一行「全部 0」，不如让它整宽。 */}
              {marketplace && (
                <nav className="sticky top-6 w-44 shrink-0 space-y-0.5" aria-label="插件分类">
                  {/* sticky：插件一多右栏就很长，左栏跟着滚走的话滚动中就没法换栏；
                      top-6 与滚动容器的 p-6 对齐，滚动起点处不跳位。 */}
                  <div className="mb-1 px-3 text-[10px] font-medium uppercase tracking-[0.16em]" style={{ color: 'var(--muted-foreground)' }}>
                    {english ? 'Category' : '分类'}
                  </div>
                  {[{ id: 'all', label: english ? 'All' : '全部', count: searchedMarketplacePlugins.length },
                    ...marketplaceCategoryIds.map(id => ({ id, label: marketplaceCategoryLabel(id, english, marketplaceCategories), count: marketplaceCategoryCounts.get(id) ?? 0 }))].map(item => (
                    <Button variant="ghost" size="default" key={item.id} type="button" onClick={() => setMarketplaceCategory(item.id)}
                      aria-current={activeMarketplaceCategory === item.id ? 'true' : undefined}
                      className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      style={{
                        backgroundColor: activeMarketplaceCategory === item.id ? 'var(--accent)' : 'transparent',
                        color: activeMarketplaceCategory === item.id ? 'var(--accent-foreground)' : 'var(--muted-foreground)',
                      }}>
                      <span className="min-w-0 flex-1 truncate text-left" title={item.label}>{item.label}</span>
                      <span className="shrink-0 text-[11px] tabular-nums">{item.count}</span>
                    </Button>
                  ))}
                </nav>
              )}

              {/* 右栏：市场状态 + 按分类分段的插件列表 */}
              <div className="min-w-0 flex-1 space-y-3">
                {marketplace && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                    <span>{marketplace.sourceName}</span>
                    <span>{listedMarketplacePlugins.length} 个插件</span>
                    {hiddenMarketplacePluginCount > 0 && (
                      <span className="flex items-center gap-1"><HardDrive size={12} />已隐藏 {hiddenMarketplacePluginCount} 个「存储与上传」类插件（MO云 模式不适用）</span>
                    )}
                    {marketplace.stale ? (
                      <span className="flex items-center gap-1 text-amber-600 dark:text-amber-400"><TriangleAlert size={12} />离线缓存</span>
                    ) : marketplace.cached ? (
                      <span>本地缓存</span>
                    ) : (
                      <span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400"><CircleCheck size={12} />已同步</span>
                    )}
                    {marketplace.warning && <span className="text-amber-600 dark:text-amber-400">{marketplace.warning}</span>}
                  </div>
                )}

                {marketplaceLoading && !marketplace ? (
                  <div className="space-y-3 py-2">
                    {[0, 1, 2].map(item => <Skeleton key={item} className="h-24 w-full" />)}
                  </div>
                ) : marketplaceError && !marketplace ? (
                  <div className="flex min-h-44 flex-col items-center justify-center border-y px-4 py-8 text-center" style={{ borderColor: 'var(--border)' }}>
                    <PackageOpen size={28} style={{ color: 'var(--muted-foreground)' }} />
                    <p className="mt-3 text-sm font-medium">无法载入插件市场</p>
                    <p className="mt-1 max-w-md text-xs" style={{ color: 'var(--muted-foreground)' }}>{marketplaceError}</p>
                    <Button variant="outline" size="sm" type="button" onClick={() => void fetchMarketplace(true)}
                      className="mt-4 flex h-8 items-center gap-1.5 rounded-md border px-3 text-xs transition-colors hover:bg-secondary"
                      style={{ borderColor: 'var(--border)' }}>
                      <RefreshCw size={13} />重试
                    </Button>
                  </div>
                ) : visibleMarketplacePlugins.length === 0 ? (
                  <div className="flex min-h-36 flex-col items-center justify-center border-y px-4 py-8 text-center" style={{ borderColor: 'var(--border)' }}>
                    <PackageOpen size={24} style={{ color: 'var(--muted-foreground)' }} />
                    <p className="mt-2 text-xs" style={{ color: 'var(--muted-foreground)' }}>
                      {marketplaceEmptyText(searchedMarketplacePlugins.length, marketplaceQuery, activeMarketplaceCategory, english, marketplaceCategories)}
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
                    {visibleMarketplacePlugins.map(plugin => {
                      const installedCurrent = plugin.installedVersion === plugin.version
                      const isInstalling = installingMarketplacePlugin === plugin.id
                      const name = marketplaceText(plugin.name, english)
                      const description = marketplaceText(plugin.description, english)
                      // 分类标签放在卡片下方：多栏插件显示多个标签，所以「全部」视图不需要按栏分段，
                      // 同一个插件也就不会重复出现。
                      const pluginCategories = marketplaceCategoriesOf(plugin, marketplaceCategories)
                      return (
                        <article key={plugin.id} className="flex min-w-0 flex-col rounded-lg border p-4" style={{ borderColor: 'var(--border)' }}>
                          <div className="flex items-start gap-3">
                            <span className="flex size-9 shrink-0 items-center justify-center rounded-md" style={{ backgroundColor: 'var(--muted)', color: 'var(--muted-foreground)' }}>
                              {pluginIcon(plugin.id)}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                <p className="truncate text-sm font-medium" title={name} style={{ color: 'var(--foreground)' }}>{name}</p>
                                <span className="shrink-0 rounded border px-1.5 py-0.5 text-[10px]" style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}>v{plugin.version}</span>
                                {plugin.installedVersion && <span className="shrink-0 text-[10px] text-emerald-600 dark:text-emerald-400">已安装 v{plugin.installedVersion}</span>}
                              </div>
                              {description && (
                                /* line-clamp-2 让同一排两张卡片的高度可控，完整介绍挂在 title 上 */
                                <p className="mt-1 line-clamp-2 text-xs leading-5" title={description} style={{ color: 'var(--muted-foreground)' }}>{description}</p>
                              )}
                            </div>
                            {(plugin.homepage || plugin.repository) && (
                              /* 负 margin 把按钮对齐到卡片内边距线上，与「已安装」的卡片同款 */
                              <div className="-mr-1 -mt-1 flex shrink-0 items-center gap-0.5">
                                <Button variant="outline" size="sm" type="button" onClick={() => Browser.OpenURL(plugin.homepage || plugin.repository || '')}
                                  title="打开插件主页" aria-label="打开插件主页"
                                  className="flex size-8 items-center justify-center rounded-md transition-colors hover:bg-secondary"
                                  style={{ color: 'var(--muted-foreground)' }}>
                                  <ExternalLink size={14} />
                                </Button>
                              </div>
                            )}
                          </div>
                          <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
                            {plugin.author && <span>{plugin.author}</span>}
                            {plugin.contributions?.map(contribution => <span key={plugin.id + ':' + contribution.domain + '@' + contribution.apiVersion}>{contribution.domain}@{contribution.apiVersion}</span>)}
                            {!plugin.available && <span className="text-amber-600 dark:text-amber-400">{plugin.compatibilityStatus}</span>}
                          </div>
                          {/* 卡片下方：分类标签在左（多栏插件显示多个），安装按钮贴右下 */}
                          <div className="mt-3 flex flex-wrap items-center gap-2">
                            <div className="flex flex-wrap gap-1.5">
                              {pluginCategories.map(id => (
                                <span key={id} className="rounded px-1.5 py-0.5 text-[10px]"
                                  style={{ backgroundColor: 'var(--muted)', color: 'var(--muted-foreground)' }}>
                                  {marketplaceCategoryLabel(id, english, marketplaceCategories)}
                                </span>
                              ))}
                            </div>
                            <Button variant="outline" size="sm" type="button" onClick={() => void installMarketplacePlugin(plugin)}
                              disabled={!plugin.available || installedCurrent || isInstalling}
                              className="ml-auto flex h-8 min-w-20 shrink-0 items-center justify-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-55"
                              style={{ backgroundColor: installedCurrent ? 'var(--muted)' : 'var(--primary)', color: installedCurrent ? 'var(--muted-foreground)' : 'var(--primary-foreground)' }}>
                              {isInstalling ? <Loader2 size={13} className="animate-spin" /> : installedCurrent ? <CircleCheck size={13} /> : <Download size={13} />}
                              {isInstalling ? '安装中' : installedCurrent ? '已安装' : plugin.updateAvailable ? '更新' : '安装'}
                            </Button>
                          </div>
                        </article>
                      )
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {/* 双列：一行两个插件。插件标签页没有 max-w-5xl 限宽（见 SettingsPage），
                  默认窗口下每栏约 590px、最小窗口 1024 时约 380px，所以卡片内部按
                  「头部 / 状态行 / 展开的版本列表」纵向排布，不再用会挤压正文的三列结构。
                  items-start：卡片各按内容高度收尾——只有图像预览那张卡多一段操作区，
                  拉平成同高会在另一侧留出一片带边框的空白。 */}
              <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
                {installedSystemPlugins.map(plugin => (
                  <InstalledPluginCard
                    key={plugin.id}
                    plugin={{ ...plugin, name: installedPluginName(plugin), description: installedPluginDescription(plugin) }}
                    language={language}
                    enabledBusy={pluginToggleBusy === plugin.id}
                    onToggleEnabled={() => void togglePluginEnabled(plugin)}
                    versions={pluginVersions[plugin.id]}
                    versionLoading={versionLoading === plugin.id}
                    onLoadVersions={() => void loadPluginVersions(plugin.id)}
                    onRollback={version => setRollbackTarget({ plugin, version })}
                    onOpenConfiguration={supportsStorage(plugin) ? () => openSourceFormWindow(plugin.id) : undefined}
                    onOpenLocation={() => void openPluginLocation(plugin.id)}
                    onUninstall={() => setUninstallTarget(plugin)}
                  />
                ))}
              </div>
              {installedSystemPlugins.length === 0 && (
                <div className="flex min-h-32 flex-col items-center justify-center border-y text-center" style={{ borderColor: 'var(--border)' }}>
                  <PackageOpen size={24} style={{ color: 'var(--muted-foreground)' }} />
                  <p className="mt-2 text-xs" style={{ color: 'var(--muted-foreground)' }}>尚未安装系统插件</p>
                  {hiddenInstalledPluginCount > 0 && (
                    <p className="mt-1 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                      MO云 模式下已隐藏 {hiddenInstalledPluginCount} 个「存储与上传」类插件
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </>
      )}

      {mode === 'sources' && <div className="space-y-6">
        <div className="grid grid-cols-3 gap-px overflow-hidden border" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--border)' }}>
          <div className="min-w-0 bg-[var(--card)] px-4 py-3"><p className="font-mono text-xl font-semibold tabular-nums">{sources.length}</p><p className="mt-1 text-[10px] uppercase tracking-[0.08em]" style={{ color: 'var(--muted-foreground)' }}>全部来源</p></div>
          <div className="min-w-0 bg-[var(--card)] px-4 py-3"><p className="font-mono text-xl font-semibold tabular-nums" style={{ color: '#346538' }}>{sources.filter(source => storagePlugins.some(plugin => plugin.id === (source.pluginId || source.type)) && source.enabled !== false && source.pluginEnabled !== false && sourceStatus(source).tone !== 'error').length}</p><p className="mt-1 text-[10px] uppercase tracking-[0.08em]" style={{ color: 'var(--muted-foreground)' }}>运行正常</p></div>
          <div className="min-w-0 bg-[var(--card)] px-4 py-3"><p className="font-mono text-xl font-semibold tabular-nums" style={{ color: '#956400' }}>{sources.filter(source => !storagePlugins.some(plugin => plugin.id === (source.pluginId || source.type)) || source.enabled === false || source.pluginEnabled === false || sourceStatus(source).tone === 'error').length}</p><p className="mt-1 text-[10px] uppercase tracking-[0.08em]" style={{ color: 'var(--muted-foreground)' }}>需要处理</p></div>
        </div>
        {/* 新增来源：表单在独立窗口中填写（openSourceFormWindow），设置里只保留列表 */}
        <div className="flex items-center justify-between gap-3"><div><p className="text-xs font-semibold">按插件查看</p><p className="mt-1 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>{storagePlugins.length ? '选择插件后管理它创建的来源，新增与编辑在独立窗口的表单中完成。' : '尚未安装可用的存储插件。'}</p></div>{activePlugin && <Button variant="outline" size="sm" type="button" onClick={() => openSourceFormWindow(activePlugin.id)} className={`${btnPrimary} shrink-0`} style={{ backgroundColor: 'var(--primary)', color: 'var(--primary-foreground)' }}><Plus size={14} />新增来源</Button>}</div>
        {storagePlugins.length > 0 && (
          <div className="flex max-w-full items-center gap-1 overflow-x-auto border-b" style={{ borderColor: 'var(--border)' }} role="tablist" aria-label="存储插件">
            {storagePlugins.map(plugin => (
              <Button variant="ghost" size="sm"
                key={plugin.id}
                type="button"
                role="tab"
                aria-selected={resolvedPluginTab === plugin.id}
                onClick={() => setActivePluginTab(plugin.id)}
                className="flex items-center gap-2 border-b-2 px-3 py-2.5 text-xs font-medium transition-colors"
                style={{
                  borderColor: resolvedPluginTab === plugin.id ? 'var(--primary)' : 'transparent',
                  color: resolvedPluginTab === plugin.id ? 'var(--foreground)' : 'var(--muted-foreground)',
                }}
              >
                {pluginIcon(plugin.id, 13)}
                <span className="max-w-48 truncate" title={installedPluginName(plugin)}>{installedPluginName(plugin)}</span>
                {!plugin.enabled && (
                  <span className="shrink-0 rounded border px-1 py-0.5 text-[10px]"
                    style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}>已停用</span>
                )}
                <span className="font-mono text-[10px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>{sources.filter(source => (source.pluginId || source.type) === plugin.id).length}</span>
              </Button>
            ))}
          </div>
        )}
        {loading ? (
          <div className="space-y-3">
            <Skeleton className="h-14 w-full rounded-lg" />
            <Skeleton className="h-14 w-full rounded-lg" />
          </div>
        ) : (
          <div className="space-y-3">
            {storagePlugins.length === 0 && (
              <div className="flex flex-col items-center gap-2 border border-dashed px-6 py-12 text-center" style={{ borderColor: 'var(--border)' }}>
                <span className="flex size-10 items-center justify-center" style={{ backgroundColor: 'var(--muted)' }}>
                  <Database size={22} style={{ color: 'var(--muted-foreground)' }} />
                </span>
                <p className="text-sm font-medium">暂无存储插件</p>
                <p className="max-w-sm text-xs leading-5" style={{ color: 'var(--muted-foreground)' }}>
                  请先安装一个已签名的存储插件，安装后即可在这里配置连接。
                </p>
              </div>
            )}

            {storagePlugins.length > 0 && activeSources.length === 0 && (
              <div className="flex flex-col items-center gap-2 border border-dashed px-6 py-12 text-center" style={{ borderColor: 'var(--border)' }}>
                <span className="flex size-10 items-center justify-center" style={{ backgroundColor: 'var(--muted)' }}>
                  <Database size={22} style={{ color: 'var(--muted-foreground)' }} />
                </span>
                <p className="text-sm font-medium">暂无 {activePlugin ? installedPluginName(activePlugin) : resolvedPluginTab} 存储源</p>
                <p className="max-w-sm text-xs leading-5" style={{ color: 'var(--muted-foreground)' }}>
                  点击下方“新增”配置此插件的存储连接。
                </p>
              </div>
            )}

            {activeSources.map(source => (
              <StorageSourceCard
                key={source.id}
                source={source}
                plugin={storagePlugins.find(plugin => plugin.id === (source.pluginId || source.type))}
                onEdit={() => openSourceFormWindow(source.pluginId || source.type, source.id)}
                onDelete={() => setDeleteTarget(source)}
                onChanged={fetchSources}
              />
            ))}

            {orphanedSources.length > 0 && (
              <div className="space-y-2 border-t pt-4" style={{ borderColor: 'var(--border)' }}>
                <div>
                  <p className="text-xs font-semibold text-amber-600 dark:text-amber-400">插件不可用的存储源</p>
                  <p className="mt-1 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>这些配置引用的插件未安装或不再提供存储能力，仍可查看、停用或删除。</p>
                </div>
                {orphanedSources.map(source => (
                  <StorageSourceCard
                    key={source.id}
                    source={source}
                    onEdit={() => openSourceFormWindow(source.pluginId || source.type, source.id)}
                    onDelete={() => setDeleteTarget(source)}
                    onChanged={fetchSources}
                  />
                ))}
              </div>
            )}

          </div>
        )}
      </div>}

      <SimpleDeleteDialog
        isOpen={!!deleteTarget}
        title="删除存储源"
        message={deleteTarget ? `确定要删除「${deleteTarget.name}」吗？已上传的照片文件不会被删除，但该存储源将无法再用于上传与访问。` : ''}
        onConfirm={confirmDelete}
        onCancel={() => setDeleteTarget(null)}
        t={(key) => t(key, language)}
      />
      <SimpleDeleteDialog
        isOpen={!!uninstallTarget}
        title="卸载存储插件"
        message={uninstallTarget ? `确定要卸载「${uninstallTarget.name || uninstallTarget.id}」吗？现有存储源配置和凭据会保留，重新安装同一插件后可继续使用。` : ''}
        onConfirm={confirmUninstall}
        onCancel={() => setUninstallTarget(null)}
        t={(key) => t(key, language)}
      />
      <SimpleDeleteDialog
        isOpen={!!rollbackTarget}
        title="回滚存储插件"
        message={rollbackTarget ? `确定要将「${rollbackTarget.plugin.name || rollbackTarget.plugin.id}」回滚到 v${rollbackTarget.version.version} 吗？正在使用该插件的存储源会在下次请求时使用此版本。` : ''}
        onConfirm={confirmRollback}
        onCancel={() => setRollbackTarget(null)}
        t={(key) => t(key, language)}
      />
    </div>
  )
}

function StorageSourceCard({ source, plugin, onEdit, onDelete, onChanged }: {
  source: StorageSource; plugin?: PluginDescriptor; onEdit: () => void; onDelete: () => void; onChanged: () => void
}) {
  const [testing, setTesting] = useState(false)
  const meta = storageTypeMeta(source.pluginId || source.type, plugin)
  const Icon = meta.icon
  const status = plugin ? sourceStatus(source) : { label: '插件不可用', tone: 'error' as const }
  const statusClass = status.tone === 'success'
    ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
    : status.tone === 'error'
      ? 'bg-red-500/10 text-red-600 dark:text-red-400'
      : status.tone === 'muted'
        ? 'bg-secondary text-muted-foreground'
        : 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
  const config = source.config || {}
  const summary = Object.entries(config)
    .filter(([key, value]) => key !== 'basePath' && value && !/secret|token|key/i.test(key))
    .slice(0, 2)
    .map(([key, value]) => `${key}: ${value}`)
    .join(' · ')
    || config.basePath
    || '未填写配置摘要'

  const toggleEnabled = async () => {
    try {
      await SetDesktopStorageSourceEnabled(source.id, source.enabled === false)
      onChanged()
    } catch (err: unknown) {
      toast.error(getErrorMessage(err) || '更新状态失败')
    }
  }

  const testSource = async () => {
    if (testing) return
    setTesting(true)
    try {
      const result = await TestDesktopStorageSource(source.id)
      if (result?.status === 'ready') toast.success('存储源连接正常')
      else toast.error(result?.message || '存储源连接失败')
    } catch (err: unknown) {
      toast.error(getErrorMessage(err) || '存储源连接失败')
    } finally {
      setTesting(false)
      onChanged()
    }
  }

  return (
    <article className="border p-4 transition-colors hover:bg-secondary/20" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}>
      <div className="flex min-w-0 flex-wrap items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center" style={{ backgroundColor: 'var(--muted)' }}>
          <Icon size={17} style={{ color: 'var(--muted-foreground)' }} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="max-w-full truncate text-sm font-semibold">{source.name || '未命名存储源'}</span>
            <span className="max-w-full truncate border px-1.5 py-0.5 font-mono text-[10px]" title={meta.label}
              style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}>{meta.label}</span>
            <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${statusClass}`}>
              <span className="size-1 rounded-full bg-current" />{status.label}
            </span>
          </div>
          <p className="mt-1 truncate font-mono text-[11px]" title={summary} style={{ color: 'var(--muted-foreground)' }}>{summary}</p>
          {source.lastError && <p className="mt-1 flex items-start gap-1 text-[11px] leading-4 text-red-600 dark:text-red-400"><TriangleAlert size={12} className="mt-0.5 shrink-0" />{source.lastError}</p>}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1 border-l pl-3" style={{ borderColor: 'var(--border)' }} aria-label="存储源操作">
          <Button variant="outline" size="sm" type="button" onClick={() => void testSource()} disabled={testing} title={testing ? '测试中...' : '测试连接'} aria-label={testing ? '测试中...' : '测试连接'} className="flex size-8 items-center justify-center rounded-md transition-colors hover:bg-secondary disabled:cursor-wait disabled:opacity-50" style={{ color: 'var(--muted-foreground)' }}>{testing ? <Loader2 size={14} className="animate-spin" /> : <CircleCheck size={14} />}</Button>
          <Button variant="outline" size="sm" type="button" onClick={() => void toggleEnabled()} title={source.enabled === false ? '启用' : '禁用'} aria-label={source.enabled === false ? '启用' : '禁用'} className="flex size-8 items-center justify-center rounded-md transition-colors hover:bg-secondary" style={{ color: source.enabled === false ? 'var(--muted-foreground)' : 'var(--primary)' }}><Power size={14} /></Button>
          {plugin && <Button variant="ghost" size="icon-sm" type="button" onClick={onEdit} title="编辑" aria-label="编辑" className="flex size-8 items-center justify-center rounded-md transition-colors hover:bg-secondary" style={{ color: 'var(--muted-foreground)' }}><Pencil size={14} /></Button>}
          <Button variant="ghost" size="icon-sm" type="button" onClick={onDelete} title="删除" aria-label="删除" className="flex size-8 items-center justify-center rounded-md transition-colors hover:bg-secondary" style={{ color: 'var(--destructive)' }}><Trash2 size={14} /></Button>
        </div>
      </div>
    </article>
  )
}

export function DesktopStorageSourceForm({ plugin, source, onCancel, onSaved }: {
  plugin?: PluginDescriptor
  source?: StorageSource
  onCancel: () => void
  onSaved: () => void
}) {
  const pluginId = plugin?.id || source?.pluginId || ''
  const { language } = usePreferences()
  const configFields = schemaFields(plugin?.configSchema, language)
  const credentialFields = schemaFields(plugin?.credentialSchema, language)
  const [form, setForm] = useState({
    name: source?.name || plugin?.name || pluginId,
    config: Object.fromEntries(configFields.map(field => [field.key, source?.config?.[field.key] || ''])) as Record<string, string>,
    credentials: Object.fromEntries(credentialFields.map(field => [field.key, ''])) as Record<string, string>,
  })
  const [visibleFields, setVisibleFields] = useState<Record<string, boolean>>({})
  const [credentialsLoaded, setCredentialsLoaded] = useState(false)
  const [loadingCredentials, setLoadingCredentials] = useState(false)
  const [saving, setSaving] = useState(false)

  const updateConfig = (key: string, value: string) => setForm(current => ({ ...current, config: { ...current.config, [key]: value } }))
  const updateCredential = (key: string, value: string) => setForm(current => ({ ...current, credentials: { ...current.credentials, [key]: value } }))
  const toggleCredentialVisibility = async (key: string, loadStoredCredentials = false) => {
    const currentlyVisible = visibleFields[key] === true
    if (currentlyVisible) {
      setVisibleFields(previous => ({ ...previous, [key]: false }))
      return
    }
    if (loadStoredCredentials && source?.id && !credentialsLoaded) {
      setLoadingCredentials(true)
      try {
        const credentials = await GetDesktopStorageSourceCredentials(source.id)
        setForm(current => ({ ...current, credentials: { ...current.credentials, ...definedRecord(credentials) } }))
        setCredentialsLoaded(true)
      } catch (err: unknown) {
        toast.error(getErrorMessage(err) || '读取凭据失败')
        return
      } finally {
        setLoadingCredentials(false)
      }
    }
    setVisibleFields(previous => ({ ...previous, [key]: true }))
  }
  const handleSave = async () => {
    if (!form.name.trim() || !pluginId) return
    setSaving(true)
    try {
      const credentials = Object.fromEntries(Object.entries(form.credentials).filter(([, value]) => value.trim() !== ''))
      const input = { id: source?.id, name: form.name.trim(), pluginId, command: plugin?.command, args: plugin?.args, config: form.config, credentials, enabled: source?.enabled !== false }
      if (source?.id) {
        await UpdateDesktopStorageSource(input)
        toast.success('已更新桌面存储源')
      } else {
        await CreateDesktopStorageSource(input)
        toast.success('已创建桌面存储源')
      }
      onSaved()
    } catch (err: unknown) {
      toast.error(getErrorMessage(err) || '保存失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    // 这个表单是「存储源表单」独立窗口的全部内容，所以不再套第二层卡片：内容直接
    // 落在窗口底上，与窗口标题区、插件自带界面处在同一个平面。窗口标题区已经写明
    // 了「新增 / 编辑 + 插件名」，这里再画一条 mono 标题就是重复的框。
    <div className="space-y-4">
      <Field label="名称"><Input value={form.name} onChange={e => setForm(current => ({ ...current, name: e.target.value }))} placeholder="例如：主图床" className={inputClass} style={inputStyle} /></Field>
      {configFields.length > 0 ? <div className="grid gap-3 sm:grid-cols-2">{configFields.map(field => <Field key={field.key} label={`${field.title}${field.required ? ' *' : ''}`} description={field.description}>
        <div className="relative">
          <InputGroup className={inputClass} style={inputStyle}>
            <InputGroupInput type={field.secret ? (visibleFields[`config:${field.key}`] ? 'text' : 'password') : field.type === 'number' ? 'number' : 'text'} value={form.config[field.key] || ''} onChange={e => updateConfig(field.key, e.target.value)} className={`h-8.5 text-xs md:text-xs${field.secret ? ' pr-9' : ''}`} />
            {field.secret && <InputGroupAddon align="inline-end">
              <InputGroupButton variant="ghost" size="icon-xs" type="button" onClick={() => void toggleCredentialVisibility(`config:${field.key}`)}
                className="rounded p-0.5"
                aria-label={visibleFields[`config:${field.key}`] ? `隐藏${field.title}` : `显示${field.title}`}>
                {visibleFields[`config:${field.key}`] ? <EyeOff size={14} /> : <Eye size={14} />}
              </InputGroupButton>
            </InputGroupAddon>}
          </InputGroup>
        </div>
      </Field>)}</div> : <p className="rounded-md border border-dashed px-3 py-2 text-[11px]" style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}>此插件没有额外配置项。</p>}
      {credentialFields.length > 0 && <div className="border-t pt-4" style={{ borderColor: 'var(--border)' }}>
        <div className="mb-3"><p className="text-xs font-semibold">凭据</p><p className="mt-1 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>凭据只写入本机安全存储；编辑时留空表示保持原凭据。</p></div>
        <div className="grid gap-3 sm:grid-cols-2">{credentialFields.map(field => <Field key={field.key} label={`${field.title}${field.required ? ' *' : ''}`} description={field.description}>
          <div className="relative">
            <InputGroup className={inputClass} style={inputStyle}>
              <InputGroupInput type={field.secret ? (visibleFields[`credential:${field.key}`] ? 'text' : 'password') : 'text'} autoComplete="new-password" value={form.credentials[field.key] || ''} onChange={e => updateCredential(field.key, e.target.value)} className={`h-8.5 text-xs md:text-xs${field.secret ? ' pr-9' : ''}`} />
              {field.secret && <InputGroupAddon align="inline-end">
                <InputGroupButton variant="ghost" size="icon-xs" type="button" onClick={() => void toggleCredentialVisibility(`credential:${field.key}`, true)} disabled={loadingCredentials}
                  className="rounded p-0.5"
                  aria-label={visibleFields[`credential:${field.key}`] ? `隐藏${field.title}` : `显示${field.title}`}>
                  {visibleFields[`credential:${field.key}`] ? <EyeOff size={14} /> : <Eye size={14} />}
                </InputGroupButton>
              </InputGroupAddon>}
            </InputGroup>
          </div>
        </Field>)}</div>
      </div>}
      <div className="flex flex-col-reverse gap-2 border-t pt-4 sm:flex-row sm:justify-end" style={{ borderColor: 'var(--border)' }}>
        <Button variant="outline" size="sm" type="button" onClick={onCancel} className="rounded-md border px-3 py-2 text-xs" style={{ borderColor: 'var(--border)' }}>取消</Button>
        <Button variant="outline" size="sm" type="button" onClick={() => void handleSave()} disabled={saving || !form.name.trim() || !pluginId} className="rounded-md px-3 py-2 text-xs disabled:opacity-50" style={{ backgroundColor: 'var(--primary)', color: 'var(--primary-foreground)' }}>{saving ? '保存中...' : '保存存储源'}</Button>
      </div>
    </div>
  )
}

function StorageSourceForm({ source, type, onCancel, onSaved }: {
  source?: StorageSource; type?: string; onCancel: () => void; onSaved: () => void
}) {
  const [form, setForm] = useState({
    name: source?.name || '',
    type: source?.type || type || 'local',
    accessKey: source?.accessKey || '',
    secretKey: source?.secretKey || '',
    bucket: source?.bucket || '',
    region: source?.region || '',
    endpoint: source?.endpoint || '',
    publicUrl: source?.publicUrl || '',
    basePath: source?.basePath || '',
    branch: source?.branch || 'main',
    accessMethod: source?.accessMethod || 'raw',
  })
  const [saving, setSaving] = useState(false)

  const handleSave = async () => {
    setSaving(true)
    try {
      if (source?.id) {
        await UpdateDesktopStorageSource({ id: source.id, name: form.name, pluginId: form.type, config: { basePath: form.basePath }, enabled: true })
        toast.success('已更新')
      } else {
        await CreateDesktopStorageSource({ name: form.name, pluginId: form.type, config: { basePath: form.basePath }, enabled: true })
        toast.success('已创建')
      }
      onSaved()
    } catch (err: unknown) {
      toast.error(getErrorMessage(err) || '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const meta = storageTypeMeta(form.type)
  const Icon = meta.icon
  const isEditing = Boolean(source?.id)

  return (
    <div className="rounded-lg border p-4" style={{ borderColor: 'var(--ring)', backgroundColor: 'var(--card)' }}>
      <div className="mb-4 flex items-center justify-between gap-2 border-b pb-3" style={{ borderColor: 'var(--border)' }}>
        <span className="flex items-center gap-2 text-sm font-medium">
          <span className="flex size-7 items-center justify-center rounded-md" style={{ backgroundColor: 'var(--muted)' }}>
            <Icon size={14} style={{ color: 'var(--muted-foreground)' }} />
          </span>
          {isEditing ? '编辑存储源' : `添加${meta.label}`}
        </span>
        <span className="shrink-0 rounded border px-1.5 py-0.5 text-[10px]"
          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--muted)', color: 'var(--muted-foreground)' }}>
          {meta.label}
        </span>
      </div>

      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Field label="名称">
            <Input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
              className={inputClass} style={inputStyle} />
          </Field>
          <Field label="类型">
            <SelectDropdown
              value={form.type}
              options={[
                { value: 'local', label: '本地' },
                { value: 'github', label: 'GitHub' },
                { value: 's3', label: 'S3/R2' },
              ]}
              onChange={() => {}}
              disabled
              ariaLabel="类型"
            />
          </Field>
        </div>

        {form.type === 'local' && (
          <Field label="路径前缀" description="本地存储的根目录路径，默认为服务器存储根目录。">
            <Input value={form.basePath} placeholder="/"
              onChange={e => setForm(f => ({ ...f, basePath: e.target.value }))}
              className={inputClass} style={inputStyle} />
          </Field>
        )}

        {form.type === 'github' && (
          <>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Personal Access Token" description="需要 repo 写权限，仅保存在服务端配置中。">
                <Input type="password" value={form.accessKey}
                  onChange={e => setForm(f => ({ ...f, accessKey: e.target.value }))}
                  className={inputClass} style={inputStyle} />
              </Field>
              <Field label="仓库 (owner/repo)">
                <Input value={form.bucket} placeholder="user/repo"
                  onChange={e => setForm(f => ({ ...f, bucket: e.target.value }))}
                  className={inputClass} style={inputStyle} />
              </Field>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <Field label="分支">
                <Input value={form.branch} placeholder="main"
                  onChange={e => setForm(f => ({ ...f, branch: e.target.value }))}
                  className={inputClass} style={inputStyle} />
              </Field>
              <Field label="路径前缀">
                <Input value={form.basePath} placeholder="images/"
                  onChange={e => setForm(f => ({ ...f, basePath: e.target.value }))}
                  className={inputClass} style={inputStyle} />
              </Field>
              <Field label="访问方式">
                <SelectDropdown
                  value={form.accessMethod}
                  options={[
                    { value: 'raw', label: 'Raw' },
                    { value: 'jsdelivr', label: 'jsDelivr' },
                    { value: 'pages', label: 'GitHub Pages' },
                  ]}
                  onChange={value => setForm(f => ({ ...f, accessMethod: String(value) }))}
                  ariaLabel="访问方式"
                />
              </Field>
            </div>
            {form.accessMethod === 'pages' && (
              <Field label="Pages URL">
                <Input value={form.publicUrl} placeholder="https://user.github.io/repo"
                  onChange={e => setForm(f => ({ ...f, publicUrl: e.target.value }))}
                  className={inputClass} style={inputStyle} />
              </Field>
            )}
          </>
        )}

        {form.type === 's3' && (
          <>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Endpoint">
                <Input value={form.endpoint} placeholder="https://xxx.r2.cloudflarestorage.com"
                  onChange={e => setForm(f => ({ ...f, endpoint: e.target.value }))}
                  className={inputClass} style={inputStyle} />
              </Field>
              <Field label="Region">
                <Input value={form.region} placeholder="auto"
                  onChange={e => setForm(f => ({ ...f, region: e.target.value }))}
                  className={inputClass} style={inputStyle} />
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Access Key ID">
                <Input value={form.accessKey}
                  onChange={e => setForm(f => ({ ...f, accessKey: e.target.value }))}
                  className={inputClass} style={inputStyle} />
              </Field>
              <Field label="Secret Access Key" description="仅保存在服务端配置中，不会回显。">
                <Input type="password" value={form.secretKey}
                  onChange={e => setForm(f => ({ ...f, secretKey: e.target.value }))}
                  className={inputClass} style={inputStyle} />
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Bucket">
                <Input value={form.bucket}
                  onChange={e => setForm(f => ({ ...f, bucket: e.target.value }))}
                  className={inputClass} style={inputStyle} />
              </Field>
              <Field label="公开访问 URL">
                <Input value={form.publicUrl} placeholder="https://pub-xxx.r2.dev"
                  onChange={e => setForm(f => ({ ...f, publicUrl: e.target.value }))}
                  className={inputClass} style={inputStyle} />
              </Field>
            </div>
            <Field label="路径前缀">
              <Input value={form.basePath} placeholder="photos/"
                onChange={e => setForm(f => ({ ...f, basePath: e.target.value }))}
                className={inputClass} style={inputStyle} />
            </Field>
          </>
        )}
      </div>

      <div className="mt-4 flex justify-end gap-2 border-t pt-4" style={{ borderColor: 'var(--border)' }}>
        <Button variant="outline" size="sm" onClick={onCancel}
          className="rounded-md border px-3 py-1.5 text-xs transition-colors hover:bg-secondary"
          style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}>
          取消
        </Button>
        <Button variant="outline" size="sm" onClick={handleSave} disabled={saving}
          className="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-opacity disabled:opacity-50 hover:opacity-90"
          style={{ backgroundColor: 'var(--primary)', color: 'var(--primary-foreground)' }}>
          {saving ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
          {saving ? '保存中...' : '保存'}
        </Button>
      </div>
    </div>
  )
}