/**
 * 临时预览：把「插件市场」的分类左栏 + 分组列表的几种状态并排摆出来，便于人工核对版式。
 * 容器宽度与主题属性都用真实设置页的那一套，但不触碰 Wails 绑定，所以数据是手写的。
 * 核对完成后本文件与 marketplace-categories-preview.html 一起删除。
 *
 * URL 参数：
 *   ?theme=dark|light
 *   &w=1024   模拟窗口宽度（默认 1024，即桌面端最小窗口；真实页面这一侧没有 max-w-5xl 限宽）
 *   &lang=en  英文标签（分类名取自下面的 CATEGORIES，即仓库 categories.json 的镜像）
 *   &only=1   只渲染第 1 个场景（截图时省去滚动）
 */
import { ScrollArea } from '@/components/ui/scroll-area'
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Archive, CircleCheck, Download, ExternalLink, Loader2, PackageOpen, RefreshCw, Search, TriangleAlert } from 'lucide-react'
import { ThemeAppearance } from '@/contexts/ThemeContext'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { usePreferences } from '@/store/preferences'
import { pluginIcon } from '@/pages/settings/InstalledPluginCard'
import '../index.css'

usePreferences.persist.setOptions({ name: 'mo-gallery-marketplace-preview' })
const params = new URLSearchParams(window.location.search)
usePreferences.setState({
  theme: params.get('theme') === 'dark' ? 'dark' : 'light',
})
const SIM_WIDTH = Number(params.get('w') || 1024)
const ENGLISH = params.get('lang') === 'en'

/* ── 与 StorageTab 里同名的那几段逐字同构（这里是复制而非复用，核对完即随预览删除） ── */

interface PreviewPlugin {
  id: string
  name: MarketplaceText
  description?: MarketplaceText
  author?: string
  version: string
  coreApiVersion: string
  category?: string[]
  contributions?: Array<{ domain: string; apiVersion: string }>
  homepage?: string
  available: boolean
  compatibilityStatus: string
  installedVersion?: string
  updateAvailable: boolean
}

interface MarketplaceCategory {
  id: string
  name?: Record<string, string>
  domains?: string[]
}

/* 分类目录：mo-gallery-plugin/categories.json 的本地镜像（真实页面这一份由宿主随市场目录一起
   拉回来）。核对时用它验证「仓库加一栏、改个名、调个顺序，客户端就跟着变」。 */
const CATEGORIES: MarketplaceCategory[] = [
  { id: 'storage', name: { zh: '存储与上传', en: 'Storage & upload' }, domains: ['storage'] },
  { id: 'image', name: { zh: '图片处理', en: 'Image processing' }, domains: ['image-preview'] },
  { id: 'image-editing', name: { zh: '图片编辑', en: 'Image editing' } },
  { id: 'format', name: { zh: '格式扩展', en: 'Format support' } },
  { id: 'ai', name: { zh: 'AI 工具', en: 'AI tools' } },
  { id: 'library', name: { zh: '资源库与检索', en: 'Library & search' }, domains: ['library'] },
  { id: 'publishing', name: { zh: '内容发布', en: 'Publishing' } },
  { id: 'tooling', name: { zh: '自动化与工具', en: 'Automation' } },
  { id: 'productivity', name: { zh: '生产效率', en: 'Productivity' } },
  { id: 'other', name: { zh: '其他', en: 'Other' } },
]
const MARKETPLACE_CATEGORY_FALLBACK = 'other'
/* 索引里可国际化的文案（`name` / `description`）：宿主把索引里的单个字符串广播成 zh 与 en 再给界面，
   所以界面拿到的永远是「界面语言代码 → 文案」映射，按当前语言取、缺失时退回另一种。 */
type MarketplaceText = Record<string, string | undefined>
function marketplaceText(value: MarketplaceText | string | undefined, english: boolean): string {
  /* 宿主比界面旧时这个字段还是原始字符串（两种语言共用），直接拿来用。 */
  if (typeof value === 'string') return value.trim()
  const text = english ? value?.en || value?.zh : value?.zh || value?.en
  return text?.trim() ?? ''
}
function marketplaceTextValues(value: MarketplaceText | string | undefined): string[] {
  if (typeof value === 'string') return value.trim() === '' ? [] : [value.trim()]
  return Object.values(value ?? {}).filter((text): text is string => typeof text === 'string' && text !== '')
}
function normalizeMarketplaceCategories(value: string | string[] | undefined): string[] {
  const list = Array.isArray(value) ? value : value === undefined ? [] : [value]
  const seen = new Set<string>()
  for (const item of list) {
    const id = (item ?? '').trim().toLowerCase()
    if (id) seen.add(id)
  }
  return [...seen]
}
function marketplaceCategoryClaimsDomain(category: MarketplaceCategory, domain: string): boolean {
  return (category.domains ?? []).some(claimed => (claimed ?? '').trim().toLowerCase() === domain)
}
function marketplaceCategoryIdOf(category: MarketplaceCategory): string {
  return (category.id ?? '').trim().toLowerCase()
}
function marketplaceCategoryForDomain(categories: MarketplaceCategory[] | undefined, domain: string): string | undefined {
  for (const category of categories ?? []) {
    if (marketplaceCategoryClaimsDomain(category, domain)) return marketplaceCategoryIdOf(category)
  }
  return undefined
}
function marketplaceCategoriesOf(plugin: PreviewPlugin, categories?: MarketplaceCategory[]): string[] {
  const explicit = normalizeMarketplaceCategories(plugin.category)
  if (explicit.length > 0) return explicit
  for (const contribution of plugin.contributions ?? []) {
    const mapped = marketplaceCategoryForDomain(categories, (contribution.domain ?? '').trim().toLowerCase())
    if (mapped) return [mapped]
  }
  return [MARKETPLACE_CATEGORY_FALLBACK]
}
function marketplaceCategoryLabel(id: string, english: boolean, categories?: MarketplaceCategory[]): string {
  const name = categories?.find(category => marketplaceCategoryIdOf(category) === id)?.name
  const label = english ? name?.en || name?.zh : name?.zh || name?.en
  if (label && label.trim()) return label.trim()
  if (id === MARKETPLACE_CATEGORY_FALLBACK) return english ? 'Other' : '其他'
  return id
}
function marketplaceEmptyText(pluginCount: number, query: string, category: string, english: boolean, categories?: MarketplaceCategory[]): string {
  if (pluginCount === 0) {
    if (query) return english ? 'No plugin matches the search' : '没有匹配的插件'
    return english ? 'The repository lists no plugin yet' : '仓库中暂无插件'
  }
  return `${marketplaceCategoryLabel(category, english, categories)}${english ? ' has no plugin right now' : ' 下暂无插件'}`
}

function MarketplaceList({ plugins, language, query, initialCategory, categories = CATEGORIES, state = 'ready' }: {
  plugins: PreviewPlugin[]
  language: 'zh' | 'en'
  query: string
  initialCategory?: string
  categories?: MarketplaceCategory[]
  state?: 'ready' | 'loading' | 'error'
}) {
  const english = language === 'en'
  const [category, setCategory] = useState(initialCategory ?? 'all')
  const [installingId, setInstallingId] = useState<string | null>(null)

  // 没有市场数据时不画分类栏（与 StorageTab 里 `{marketplace && (<nav …>)}` 同构）。
  if (state !== 'ready') {
    return (
      <div className="flex items-start gap-6">
        <div className="min-w-0 flex-1 space-y-3">
          {state === 'loading' ? (
            <div className="space-y-3 py-2">
              {[0, 1, 2].map(item => (
                <div key={item} className="h-24 w-full animate-pulse rounded-md" style={{ backgroundColor: 'var(--muted)' }} />
              ))}
            </div>
          ) : (
            <div className="flex min-h-44 flex-col items-center justify-center border-y px-4 py-8 text-center" style={{ borderColor: 'var(--border)' }}>
              <PackageOpen size={28} style={{ color: 'var(--muted-foreground)' }} />
              <p className="mt-3 text-sm font-medium">无法载入插件市场</p>
              <p className="mt-1 max-w-md text-xs" style={{ color: 'var(--muted-foreground)' }}>索引请求失败，请检查网络后重试</p>
              <Button type="button" variant="outline" size="default" className="mt-4 gap-1.5 text-xs">
                <RefreshCw size={13} />重试
              </Button>
            </div>
          )}
        </div>
      </div>
    )
  }

  const normalizedQuery = query.trim().toLocaleLowerCase()
  const searched = plugins.filter(plugin => {
    if (!normalizedQuery) return true
    return [plugin.id, plugin.author, ...marketplaceTextValues(plugin.name), ...marketplaceTextValues(plugin.description)]
      .some(value => value?.toLocaleLowerCase().includes(normalizedQuery))
  })
  const categoryIds = (() => {
    const declared = categories.map(marketplaceCategoryIdOf).filter(id => id)
    const known = new Set(declared)
    const present = new Set<string>()
    for (const plugin of plugins) {
      for (const id of marketplaceCategoriesOf(plugin, categories)) present.add(id)
    }
    const extra = [...present].filter(id => !known.has(id)).sort()
    return [...declared, ...extra]
  })()
  const counts = new Map<string, number>()
  for (const plugin of searched) {
    for (const id of marketplaceCategoriesOf(plugin, categories)) {
      counts.set(id, (counts.get(id) ?? 0) + 1)
    }
  }
  const active = category === 'all' || categoryIds.includes(category) ? category : 'all'
  const visible = active === 'all' ? searched : searched.filter(plugin => marketplaceCategoriesOf(plugin, categories).includes(active))
  // 「全部」平铺一份列表（不按分类分段）并一行两张卡片，分类改由卡片下方的标签表达——多栏插件只出现一次。

  return (
    <div className="flex items-start gap-6">
      <nav className="sticky top-6 w-44 shrink-0 space-y-0.5" aria-label="插件分类">
        <div className="mb-1 px-3 text-[10px] font-medium uppercase tracking-[0.16em]" style={{ color: 'var(--muted-foreground)' }}>
          {english ? 'Category' : '分类'}
        </div>
        {[{ id: 'all', label: english ? 'All' : '全部', count: searched.length },
          ...categoryIds.map(id => ({ id, label: marketplaceCategoryLabel(id, english, categories), count: counts.get(id) ?? 0 }))].map(item => (
          <Button key={item.id} type="button" variant="ghost" onClick={() => setCategory(item.id)}
            aria-current={active === item.id ? 'true' : undefined}
            className={`h-auto w-full items-center justify-start gap-2 px-3 py-2 text-sm font-normal ${active === item.id ? 'bg-accent text-accent-foreground hover:bg-accent' : 'text-muted-foreground hover:bg-secondary'}`}>
            <span className="min-w-0 flex-1 truncate text-left" title={item.label}>{item.label}</span>
            <span className="shrink-0 text-[11px] tabular-nums">{item.count}</span>
          </Button>
        ))}
      </nav>

      <div className="min-w-0 flex-1 space-y-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
          <span>MO Gallery 官方索引</span>
          <span>{plugins.length} 个插件</span>
          <span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400"><CircleCheck size={12} />已同步</span>
        </div>

        {visible.length === 0 ? (
          <div className="flex min-h-36 flex-col items-center justify-center border-y px-4 py-8 text-center" style={{ borderColor: 'var(--border)' }}>
            <PackageOpen size={24} style={{ color: 'var(--muted-foreground)' }} />
            <p className="mt-2 text-xs" style={{ color: 'var(--muted-foreground)' }}>
                {marketplaceEmptyText(searched.length, query, active, english, categories)}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
            {visible.map(plugin => {
              const installedCurrent = plugin.installedVersion === plugin.version
              const isInstalling = installingId === plugin.id
              const name = marketplaceText(plugin.name, english)
              const description = marketplaceText(plugin.description, english)
              const pluginCategories = marketplaceCategoriesOf(plugin, categories)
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
                        <p className="mt-1 line-clamp-2 text-xs leading-5" title={description} style={{ color: 'var(--muted-foreground)' }}>{description}</p>
                      )}
                    </div>
                    {plugin.homepage && (
                      <div className="-mr-1 -mt-1 flex shrink-0 items-center gap-0.5">
                        <Button type="button" variant="ghost" size="icon-sm" title="打开插件主页" aria-label="打开插件主页"
                          className="text-muted-foreground">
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
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <div className="flex flex-wrap gap-1.5">
                      {pluginCategories.map(id => (
                        <span key={id} className="rounded px-1.5 py-0.5 text-[10px]"
                          style={{ backgroundColor: 'var(--muted)', color: 'var(--muted-foreground)' }}>
                          {marketplaceCategoryLabel(id, english, categories)}
                        </span>
                      ))}
                    </div>
                    <Button type="button" onClick={() => setInstallingId(plugin.id)}
                      variant={installedCurrent ? 'secondary' : 'default'}
                      disabled={!plugin.available || installedCurrent || isInstalling}
                      className="ml-auto min-w-20 shrink-0 gap-1.5 px-3 text-xs font-medium">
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
  )
}

/* ── 手写数据：覆盖全部 10 个分类，含「已安装 / 可更新 / 平台不兼容 / 无分类 / 一条挂两栏」五种行状态 ── */
const PLUGINS: PreviewPlugin[] = [
  {
    id: 's3-compatible', name: { zh: 'S3 存储桶', en: 'S3 bucket' }, author: 'MO Gallery', version: '0.2.0',
    description: {
      zh: '通过 S3 兼容 API 接入对象存储，可用于 Cloudflare R2、MinIO、阿里云 OSS 等自建或托管服务。',
      en: 'Connect to S3-compatible object storage such as Cloudflare R2, MinIO and Alibaba Cloud OSS, whether self-hosted or managed.',
    },
    coreApiVersion: '1', category: ['storage'], contributions: [{ domain: 'storage', apiVersion: '1' }],
    homepage: 'https://example.com', available: true, compatibilityStatus: '', installedVersion: '0.2.0', updateAvailable: false,
  },
  {
    id: 'github', name: { zh: 'GitHub 仓库', en: 'GitHub repository' }, author: 'MO Gallery', version: '0.2.0',
    description: {
      zh: '把图库直接提交到 GitHub 仓库，用仓库本身充当远程存储与版本历史。',
      en: 'Upload photos to a GitHub repository (Contents API). Supports GitHub.com and GitHub Enterprise.',
    },
    coreApiVersion: '1', category: ['storage'], contributions: [{ domain: 'storage', apiVersion: '1' }],
    homepage: 'https://example.com', available: true, compatibilityStatus: '', installedVersion: '0.1.0', updateAvailable: true,
  },
  {
    id: 'webdav', name: { zh: 'WebDAV', en: 'WebDAV' }, author: 'MO Gallery', version: '0.1.0',
    description: {
      zh: '连接 Nextcloud、坚果云、Synology、Alist 等 WebDAV 服务，把已有网盘目录当作图库远端。',
      en: 'Use an existing cloud drive folder as a remote library over WebDAV: Nextcloud, Nutstore, Synology, Alist and more.',
    },
    coreApiVersion: '1', category: ['storage'], contributions: [{ domain: 'storage', apiVersion: '1' }],
    homepage: 'https://example.com', available: true, compatibilityStatus: '', updateAvailable: false,
  },
  {
    id: 'image-preview', name: { zh: '图像预览扩展', en: 'Image preview extension' }, author: 'MO Gallery', version: '0.1.3',
    description: {
      zh: '为 RAW、HEIC 等浏览器无法直接解码的格式生成资产预览，缓解首次浏览大图库时的等待。',
      en: 'Generate previews for formats the browser cannot decode natively, such as RAW and HEIC, so the first pass over a large library is not a wait.',
    },
    coreApiVersion: '1', category: ['image'], contributions: [{ domain: 'image-preview', apiVersion: '1' }],
    homepage: 'https://example.com', available: true, compatibilityStatus: '', updateAvailable: false,
  },
  {
    // 一条挂两栏：既扩展格式（HEIC 解码），也属于图片处理。分段视图里它会在两段各出现一次，
    // 左栏「图片处理」与「格式扩展」的计数都为它各记一次。
    id: 'heic-decoder', name: { zh: 'HEIC 解码器', en: 'HEIC decoder' }, author: 'community', version: '0.3.1',
    description: {
      zh: '内置 HEIC / HEIF 解码，替换系统编码器以得到一致的色彩与旋转结果。',
      en: 'Built-in HEIC / HEIF decoding that replaces the system codec for consistent colour and rotation.',
    },
    coreApiVersion: '1', category: ['format', 'image'], contributions: [{ domain: 'image-preview', apiVersion: '1' }],
    homepage: 'https://example.com', available: false, compatibilityStatus: '当前平台暂无构建', updateAvailable: false,
  },
  {
    // 能力域是 image-preview（本该兜底到图片处理），索引显式写 format ⇒ 只出现在「格式扩展」。
    // 这是官方索引里 hasselblad-3fr 的真实形状。
    id: 'hasselblad-3fr', name: { zh: '3FR 格式', en: '3FR format' }, author: 'MO Gallery', version: '0.1.0',
    description: {
      zh: '提取哈苏 3FR 文件里已经嵌入的 JPEG 预览图，不做 RAW 显影。',
      en: 'Extract the JPEG preview already embedded in Hasselblad 3FR files; not a RAW developer.',
    },
    coreApiVersion: '1', category: ['format'], contributions: [{ domain: 'image-preview', apiVersion: '1' }],
    homepage: 'https://example.com', available: true, compatibilityStatus: '', updateAvailable: false,
  },
  {
    // 只有 ui 域（不参与能力域推导），索引显式归到图片编辑 ⇒ 不会被塞进「其他」。
    id: 'film-sim', name: { zh: '胶片模拟调色', en: 'Film emulation grading' }, author: 'community', version: '0.2.1',
    description: {
      zh: '按胶片型号给选中照片套色彩曲线与颗粒，可在编辑器里当作调整层。',
      en: 'Apply film-stock colour curves and grain to the selected photos as an adjustment layer in the editor.',
    },
    coreApiVersion: '1', category: ['image-editing'], contributions: [{ domain: 'ui', apiVersion: '1' }],
    homepage: 'https://example.com', available: true, compatibilityStatus: '', updateAvailable: false,
  },
  {
    // 第二条挂两栏：AI 工具 + 图片编辑（抠图既是 AI 能力，也是编辑动作）。
    id: 'ai-matting', name: { zh: 'AI 抠图与蒙版', en: 'AI cutout & mask' }, author: 'MO Gallery', version: '0.3.0',
    description: {
      zh: '本地模型抠出主体并生成蒙版，直接作为图片编辑器的调整层使用。',
      en: 'Cut the subject out with a local model and turn the mask into an adjustment layer in the photo editor.',
    },
    coreApiVersion: '1', category: ['ai', 'image-editing'], contributions: [{ domain: 'library', apiVersion: '1' }],
    homepage: 'https://example.com', available: true, compatibilityStatus: '', updateAvailable: false,
  },
  {
    id: 'local-repaint', name: { zh: '本地 AI 重绘', en: 'Local AI repaint' }, author: 'MO Gallery', version: '0.1.4',
    description: {
      zh: '完全离线的局部重绘与扩图，模型随包安装，图片不上传任何服务器。',
      en: 'Fully offline inpainting and outpainting; the model ships with the package and photos are never uploaded.',
    },
    coreApiVersion: '1', category: ['ai'], contributions: [{ domain: 'library', apiVersion: '1' }],
    homepage: 'https://example.com', available: true, compatibilityStatus: '', installedVersion: '0.1.2', updateAvailable: true,
  },
  {
    id: 'local-face', name: { zh: '本地人脸识别', en: 'Local face recognition' }, author: 'MO Gallery', version: '0.1.0',
    description: {
      zh: '完全离线的人脸检测与聚类，图片不会离开本机。',
      en: 'Fully offline face detection and clustering; photos never leave the machine.',
    },
    coreApiVersion: '1', category: ['library'], contributions: [{ domain: 'library', apiVersion: '1' }],
    homepage: 'https://example.com', available: true, compatibilityStatus: '', updateAvailable: false,
  },
  {
    id: 'exif-search', name: { zh: 'EXIF 高级检索', en: 'Advanced EXIF search' }, author: 'community', version: '0.4.2',
    description: {
      zh: '按机身、镜头、光圈、快门组合检索，支持在资源库里保存为智能相簿。',
      en: 'Search by camera body, lens, aperture and shutter combination, then save it as a smart album in the library.',
    },
    coreApiVersion: '1', category: ['library'], contributions: [{ domain: 'library', apiVersion: '1' }],
    homepage: 'https://example.com', available: true, compatibilityStatus: '', updateAvailable: false,
  },
  {
    id: 'wechat-mp', name: { zh: '公众号排版发布', en: 'WeChat article layout' }, author: 'MO Gallery', version: '0.2.3',
    description: {
      zh: '把选中的图片与文案直接排版成公众号图文并推送到草稿箱。',
      en: 'Lay the selected photos and copy out as a WeChat article and push it to the drafts.',
    },
    coreApiVersion: '1', category: ['publishing'], contributions: [{ domain: 'ui', apiVersion: '1' }],
    homepage: 'https://example.com', available: true, compatibilityStatus: '', updateAvailable: false,
  },
  {
    id: 'static-site', name: { zh: '静态相册导出', en: 'Static album export' }, author: 'community', version: '0.1.5',
    description: {
      zh: '把资源库导出为可直接托管的静态相册站点，含响应式瀑布流与 EXIF 页（域是 library，索引显式归到 publishing）。',
      en: 'Export the library as a statically hosted album site with a responsive masonry grid and EXIF pages (library domain, explicitly filed under publishing).',
    },
    coreApiVersion: '1', category: ['publishing'], contributions: [{ domain: 'library', apiVersion: '1' }],
    homepage: 'https://example.com', available: true, compatibilityStatus: '', updateAvailable: false,
  },
  {
    id: 'auto-tag', name: { zh: '自动打标工作流', en: 'Auto-tagging workflow' }, author: 'MO Gallery', version: '0.1.1',
    description: {
      zh: '导入后按规则链自动打标、转码与分发，支持自定义 hook。',
      en: 'Tag, transcode and distribute automatically after import through a rule chain with custom hooks.',
    },
    coreApiVersion: '1', category: ['tooling'], contributions: [{ domain: 'library', apiVersion: '1' }],
    homepage: 'https://example.com', available: true, compatibilityStatus: '', updateAvailable: false,
  },
  {
    id: 'batch-rename', name: { zh: '批量重命名预设', en: 'Batch rename presets' }, author: 'community', version: '0.1.0',
    description: {
      zh: '按 EXIF 日期、镜头与连拍序号组合文件命名规则，导入时自动套用。',
      en: 'Compose file naming rules from the EXIF date, lens and burst index, applied automatically on import.',
    },
    coreApiVersion: '1', category: ['productivity'], contributions: [{ domain: 'library', apiVersion: '1' }],
    homepage: 'https://example.com', available: true, compatibilityStatus: '', updateAvailable: false,
  },
  {
    // 索引没写 category，但声明了 storage 域 ⇒ 走能力域兜底，落在「存储与上传」而不是「其他」。
    id: 'legacy-ftp', name: { zh: 'FTP 传统上传', en: 'Legacy FTP upload' }, author: 'community', version: '0.0.9',
    description: {
      zh: '面向老式虚拟主机的 FTP 上传通道（索引里没有 category 字段）。',
      en: 'FTP upload channel for old shared hosts (the index carries no category field).',
    },
    coreApiVersion: '1', contributions: [{ domain: 'storage', apiVersion: '1' }],
    homepage: 'https://example.com', available: true, compatibilityStatus: '', updateAvailable: false,
  },
  {
    // 只有 ui 域（纯配置面板插件）且索引没写 category ⇒ ui 不参与推导，落进「其他」。
    id: 'theme-studio', name: { zh: '主题工作室', en: 'Theme studio' }, author: 'community', version: '0.1.0',
    description: {
      zh: '只往设置里加一组面板，不参与导入导出（只有 ui 域，无 category）。',
      en: 'Only adds a set of panels to the settings and takes no part in import or export (ui domain only, no category).',
    },
    coreApiVersion: '1', contributions: [{ domain: 'ui', apiVersion: '1' }],
    homepage: 'https://example.com', available: true, compatibilityStatus: '', updateAvailable: false,
  },
]

/**
 * 没写 `category` 的索引形状（第三方索引、以及用户机上 15 分钟 TTL 的旧缓存）：
 * 三个插件都只有 `storage` 域、**一个都没有 `category`**。这是「能力域兜底」的回归样本；
 * 文案仍是语言映射，因为宿主会把索引里的单个字符串也广播成 zh 与 en 再给界面。
 */
const REMOTE_PLUGINS: PreviewPlugin[] = [
  {
    id: 's3-compatible', name: { zh: 'S3 存储桶', en: 'S3 bucket' }, author: 'MO Gallery', version: '0.1.2',
    description: {
      zh: '通过 S3 兼容 API 接入对象存储，可用于 Cloudflare R2、MinIO、阿里云 OSS 等自建或托管服务。',
      en: 'Connect to S3-compatible object storage such as Cloudflare R2, MinIO and Alibaba Cloud OSS, whether self-hosted or managed.',
    },
    coreApiVersion: '1', contributions: [{ domain: 'storage', apiVersion: '1' }],
    homepage: 'https://example.com', available: true, compatibilityStatus: '', updateAvailable: false,
  },
  {
    id: 'github', name: { zh: 'GitHub 仓库', en: 'GitHub repository' }, author: 'MO Gallery', version: '0.1.0',
    description: {
      zh: '把图库直接提交到 GitHub 仓库，用仓库本身充当远程存储与版本历史。',
      en: 'Upload photos to a GitHub repository (Contents API). Supports GitHub.com and GitHub Enterprise.',
    },
    coreApiVersion: '1', contributions: [{ domain: 'storage', apiVersion: '1' }],
    homepage: 'https://example.com', available: true, compatibilityStatus: '', updateAvailable: false,
  },
  {
    id: 'webdav', name: { zh: 'WebDAV', en: 'WebDAV' }, author: 'MO Gallery', version: '0.1.0',
    description: {
      zh: '连接 Nextcloud、坚果云、Synology、Alist 等 WebDAV 服务，把已有网盘目录当作图库远端。',
      en: 'Use an existing cloud drive folder as a remote library over WebDAV: Nextcloud, Nutstore, Synology, Alist and more.',
    },
    coreApiVersion: '1', contributions: [{ domain: 'storage', apiVersion: '1' }],
    homepage: 'https://example.com', available: true, compatibilityStatus: '', updateAvailable: false,
  },
]

/** 把 preview 里的插件换算成索引里的条目数，用来说明场景数据量。 */
function Scenario({ index, title, note, plugins, query, initialCategory, categories, state }: {
  index: number
  title: string
  note: string
  plugins: PreviewPlugin[]
  query: string
  initialCategory?: string
  categories?: MarketplaceCategory[]
  state?: 'ready' | 'loading' | 'error'
}) {
  return (
    <section className="mb-8" data-scene={index}>
      <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="rounded bg-[var(--muted)] px-1.5 py-0.5 font-mono text-[11px]">场景 {index}</span>
        <span className="text-sm font-semibold">{title}</span>
        <span className="text-[11px]" style={{ color: 'var(--muted-foreground)' }}>{note}</span>
      </div>
      <div className="flex overflow-hidden rounded-lg border" style={{ width: SIM_WIDTH, borderColor: 'var(--border)', height: 620 }}>
        <div className="desktop-settings-sidebar w-48 shrink-0 border-r p-3" style={{ borderColor: 'var(--border)' }} />
        <div className="desktop-settings-body flex min-w-0 flex-1 flex-col overflow-hidden">
          <ScrollArea className="h-full min-h-0" contentClassName="p-6" orientation="both">
            <MarketplaceList plugins={plugins} language={ENGLISH ? 'en' : 'zh'} query={query} initialCategory={initialCategory} categories={categories} state={state} />
          </ScrollArea>
        </div>
      </div>
    </section>
  )
}

function Preview() {
  return (
    <div className="integrated-window-frame min-h-screen p-6">
      <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs" style={{ color: 'var(--muted-foreground)' }}>
        <span>模拟窗口宽度 <b className="font-mono">{SIM_WIDTH}px</b></span>
        <span>语言 <b>{ENGLISH ? 'en' : 'zh'}</b></span>
        <span>主题 <b>{params.get('theme') === 'dark' ? 'dark' : 'light'}</b></span>
        <span>左栏 w-44 + gap-6</span>
      </div>
      {/* 真实页面里这一行在分类区之上，用来说明它不参与两栏分栏 */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3" style={{ width: SIM_WIDTH }}>
        <SegmentedTabs fill={false} ariaLabel="插件视图" value="marketplace" onChange={() => undefined}
          options={[{ value: 'marketplace', label: '插件市场' }, { value: 'installed', label: `已安装 (${PLUGINS.filter(p => p.installedVersion).length})` }]} />
        <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
          <label className="relative w-full max-w-64">
            <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--muted-foreground)' }} />
            <Input placeholder="搜索插件" readOnly className="pl-8 pr-3 text-xs" />
          </label>
          <Button type="button" variant="outline" size="icon" title="刷新插件市场" aria-label="刷新插件市场">
            <RefreshCw size={15} />
          </Button>
          <Button type="button" variant="outline" size="icon" title="导入第三方插件包" aria-label="导入第三方插件包">
            <Archive size={15} />
          </Button>
        </div>
      </div>

      <Scenario index={1} title="全部" note="平铺一份列表：17 条插件各出现一次；分类改由卡片下方的标签表达，挂两栏的插件显示两个标签"
        plugins={PLUGINS} query="" />
      <Scenario index={2} title="选中「图片处理」" note="只列该栏（左栏高亮已说明）；含一条平台不兼容"
        plugins={PLUGINS} query="" initialCategory="image" />
      <Scenario index={3} title="选中「图片编辑」" note="多栏样本「AI 抠图与蒙版」在这里也有：卡片下方的标签同时写着「AI 工具」"
        plugins={PLUGINS} query="" initialCategory="image-editing" />
      <Scenario index={4} title="搜索 “s3”" note="计数按搜索后的集合走，空分类那几栏显示 0"
        plugins={PLUGINS} query="s3" />
      <Scenario index={5} title="搜索 “zzz”" note="搜索无结果的空状态文案"
        plugins={PLUGINS} query="zzz" />
      <Scenario index={6} title="搜索 “s3” 后点「图片处理」" note="该栏在搜索结果里为空：文案应带分类名，而不是搜索无结果"
        plugins={PLUGINS} query="s3" initialCategory="image" />
      <Scenario index={7} title="首次加载中" note="还没有市场数据 ⇒ 不画分类栏，右栏骨架整宽"
        plugins={PLUGINS} query="" state="loading" />
      <Scenario index={8} title="载入失败" note="同上，错误说明整宽"
        plugins={PLUGINS} query="" state="error" />
      {/* 第三方索引与旧缓存的实际形状：一个插件都没写 category ⇒ 只能靠能力域兜底 */}
      <Scenario index={9} title="没写 category 的索引（第三方 / 旧缓存）" note="靠 storage 域兜底 ⇒ 三个插件都落进「存储与上传」；左栏仍是仓库目录的 10 栏，空栏计数 0 占位"
        plugins={REMOTE_PLUGINS} query="" />
      {/* 分类目录整个拉不到（首次启动就断网、第三方镜像）⇒ 左栏只能由插件数据自己拼出来 */}
      <Scenario index={10} title="分类目录拉不到" note="左栏由插件数据自己拼出来：出现过的分类按 id 排序、标题退回 slug（只有兜底栏有内置标题）"
        plugins={PLUGINS} query="" categories={[]} />
      {params.get('only') !== '1' && null}
      <p className="mb-4 flex items-center gap-2 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
        <TriangleAlert size={12} />左栏点任意一栏可切换该场景的选择态（每个场景各自独立）
      </p>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ThemeAppearance />
    <Preview />
  </React.StrictMode>,
)
