// 系统设置 · 插件 · 已安装卡片
//
// 「已安装」页签是双列，每张卡只有 ~590px（最小窗口 1024 时 ~380px）。
// 原来那套「图标 | 正文 | 按钮」的三列行式布局在窄列里会把正文压到 200px 以内，
// 长描述与徽章行连续折行 —— 那正是「排版太杂」的来源。所以卡片改成纵向：
// 头部（图标 + 名称/版本 + 介绍 + 右上角操作）、状态行（开关 + 徽章 + 版本入口），
// 展开的版本列表按需接在后面。
//
// 版本入口原先独占一行页脚（「已安装版本」+「查看版本」）：每张卡都挂一条分隔线加一行空白，
// 行高还随「查看版本」按钮对齐而拉长。现在它贴在状态行右端，版本列表点开才在下面展开，
// 卡片少一行、也不再需要 mt-auto 把页脚顶到底。
//
// props 用结构化最小接口而不是 import StorageTab 的 PluginDescriptor：
// 卡片只消费展示需要的字段，这样它既不与 StorageTab 形成循环依赖，
// 也能被 preview 单独渲染出来核对版式。

import type { ReactNode } from 'react'
import { FolderOpen, RefreshCw, SlidersHorizontal, Trash2 } from 'lucide-react'
import { t, type Locale } from '@/lib/i18n'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'

export interface InstalledPluginCardContribution {
  domain: string
  apiVersion: string
}

export interface InstalledPluginCardPlugin {
  id: string
  name: string
  description?: string
  version: string
  runtimeAvailable: boolean
  runtimeStatus?: string
  signatureStatus?: string
  /** false = 用户停用了这个插件；undefined 视为启用（列表还没载入时不要谎报停用）。 */
  enabled?: boolean
  contributions?: InstalledPluginCardContribution[]
}

export interface InstalledPluginCardVersion {
  version: string
  active: boolean
  runtimeAvailable: boolean
  runtimeStatus?: string
}

export interface InstalledPluginCardProps {
  plugin: InstalledPluginCardPlugin
  /** 当前语言，用于状态徽章的文案。 */
  language: Locale
  /** 启用/停用请求进行中，在这个期间锁住开关避免连点。 */
  enabledBusy?: boolean
  /** 传入才显示启用/停用开关 —— 只有持有绑定的「已安装」页签能改这个状态。 */
  onToggleEnabled?: () => void
  /** 已验证的版本列表；undefined 表示还没点过「查看版本」。 */
  versions?: InstalledPluginCardVersion[]
  versionLoading?: boolean
  onLoadVersions: () => void
  onRollback: (version: InstalledPluginCardVersion) => void
  /** 传入才显示「配置」按钮 —— 只有提供存储源的插件才有配置窗口。 */
  onOpenConfiguration?: () => void
  onOpenLocation: () => void
  onUninstall: () => void
}

const RUNTIME_OK = '#4f9d69'
/** 未签名用警告色提醒，而不是错误色：插件没带签名文件、来源无法校验，但允许安装与使用。 */
const SIGNATURE_WARN = '#b45309'

/** 插件图标由插件包自己提供：manifest 的 `icon` 指向包内文件（通常是
    `assets/logo-white.png`），宿主把它解析成 /__plugin-icon/<id>。
    这里只做 mask 上色，不再维护任何「插件 id → 主仓库图片」的映射；
    没声明图标的插件由宿主直接回一张拼图占位图，所以不会出现空白格子。 */
export function pluginIcon(pluginID: string, size = 40): ReactNode {
  const source = `/__plugin-icon/${encodeURIComponent(pluginID)}`
  return (
    <span
      aria-hidden="true"
      style={{
        display: 'block',
        width: size,
        height: size,
        backgroundColor: 'currentColor',
        WebkitMaskImage: `url(${source})`,
        maskImage: `url(${source})`,
        WebkitMaskRepeat: 'no-repeat',
        maskRepeat: 'no-repeat',
        WebkitMaskPosition: 'center',
        maskPosition: 'center',
        WebkitMaskSize: 'contain',
        maskSize: 'contain',
      }}
    />
  )
}

/**
 * 签名状态是宿主给的机器值（`unsigned` / `verified` / `invalid`），直接摆给用户看就成了
 * 「签名：unsigned」这种半截英文。认识的取值翻成界面语言，不认识的取值原样透出。
 */
function signatureLabel(status: string | undefined, english: boolean): string {
  switch ((status ?? '').trim().toLowerCase()) {
    case 'verified': return english ? 'Signed' : '签名有效'
    case 'invalid': return english ? 'Invalid signature' : '签名无效'
    case 'development': return english ? 'Unsigned (local install)' : '未签名（本地安装）'
    case '':
    case 'unsigned': return english ? 'Unsigned' : '未签名'
    default: return status ?? ''
  }
}

/** 签名徽章的成色：未签名是提醒（琥珀），只有签名校验失败才是错误（红）。 */
function signatureTone(status: string | undefined): string | undefined {
  switch ((status ?? '').trim().toLowerCase()) {
    case 'invalid': return 'var(--destructive)'
    case 'development':
    case 'unsigned': return SIGNATURE_WARN
    default: return undefined
  }
}

/** 悬停说明：讲清「未签名」意味着什么，以及它不影响使用。 */
function signatureHint(status: string | undefined, english: boolean): string | undefined {
  switch ((status ?? '').trim().toLowerCase()) {
    case 'invalid':
      return english
        ? 'Package contents do not match the signature, so it has been rejected.'
        : '包内容与签名不符，可能被改动过，已停止使用。'
    case 'development':
    case 'unsigned':
      return english
        ? 'No signature file, so the origin cannot be verified. Unsigned plugins still install and run.'
        : '没有签名文件，无法校验来源；未签名不影响安装与使用，请自行确认来源可信。'
    default: return undefined
  }
}

function CardIconButton({ label, onClick, danger, children }: {
  label: string
  onClick: () => void
  danger?: boolean
  children: ReactNode
}) {
  return (
    <Button type="button" onClick={onClick} title={label} aria-label={label}
      variant="ghost" size="icon"
      className="rounded-md"
      style={{ color: danger ? 'var(--destructive)' : 'var(--muted-foreground)' }}>
      {children}
    </Button>
  )
}

/** 徽章统一成细框无底：双列里一张卡会挂 3~5 个徽章，带底色会立刻变成色块拼贴。 */
function CardBadge({ children, color, title }: { children: ReactNode; color?: string; title?: string }) {
  return (
    <span className="rounded border px-1.5 py-0.5" title={title}
      style={{
        borderColor: color ? `color-mix(in srgb, ${color} 50%, var(--border))` : 'var(--border)',
        color: color || 'var(--muted-foreground)',
      }}>
      {children}
    </span>
  )
}

/** 启用/停用开关。样式与设置页其他地方（AgentExtensionsTab 的 Skill 开关）保持一致。 */
function PluginSwitch({ checked, busy, label, onChange }: {
  checked: boolean
  busy?: boolean
  label: string
  onChange: () => void
}) {
  return (
    <Switch checked={checked} disabled={Boolean(busy)} aria-label={label} title={label}
      onCheckedChange={() => onChange()} className="shrink-0" />
  )
}

export function InstalledPluginCard({
  plugin,
  language,
  enabledBusy,
  onToggleEnabled,
  versions,
  versionLoading,
  onLoadVersions,
  onRollback,
  onOpenConfiguration,
  onOpenLocation,
  onUninstall,
}: InstalledPluginCardProps) {
  const english = language === 'en'
  const enabled = plugin.enabled !== false
  const name = plugin.name || plugin.id
  const runtimeLabel = plugin.runtimeAvailable
    ? (english ? 'Runtime ready' : '运行时可用')
    : (plugin.runtimeStatus || (english ? 'Runtime unavailable' : '运行时不可用'))

  return (
    <article className="flex min-w-0 flex-col rounded-lg border p-4" style={{ borderColor: 'var(--border)' }}>
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center"
          style={{ color: 'var(--muted-foreground)' }}>
          {pluginIcon(plugin.id)}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="truncate text-sm font-medium" title={name} style={{ color: 'var(--foreground)' }}>{name}</p>
            <span className="shrink-0 rounded border px-1.5 py-0.5 text-[10px]"
              style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}>v{plugin.version}</span>
          </div>
          {/* 描述固定预留两行：内容短也留空行，避免插件介绍长短不一拉出不同卡片高度。
              超过两行用 line-clamp-2 截断，完整介绍挂 title 上。 */}
          <p className="mt-1 line-clamp-2 min-h-10 text-xs leading-5" title={plugin.description || undefined}
            style={{ color: 'var(--muted-foreground)' }}>{plugin.description ?? ''}</p>
        </div>
        {/* 负 margin 把按钮组对齐到卡片内边距线上，视觉上仍是 16px 边距 */}
        <div className="-mr-1 -mt-1 flex shrink-0 items-center gap-1.5">
          {onOpenConfiguration && (
            <CardIconButton label={t('admin.plugins_window', language)} onClick={onOpenConfiguration}>
              <SlidersHorizontal size={14} />
            </CardIconButton>
          )}
          {/* 启用/停用开关放在「打开插件所在位置」左侧：开关属于对这张卡的整体操作，
              与同排的配置 / 打开位置 / 卸载放在一起，比单独沉在状态行更容易找。 */}
          {onToggleEnabled && (
            <PluginSwitch checked={enabled} busy={enabledBusy}
              label={enabled ? (english ? 'Disable plugin' : '停用插件') : (english ? 'Enable plugin' : '启用插件')}
              onChange={onToggleEnabled} />
          )}
          <CardIconButton label={english ? 'Open plugin location' : '打开插件所在位置'} onClick={onOpenLocation}><FolderOpen size={14} /></CardIconButton>
          <CardIconButton label={english ? 'Uninstall plugin' : '卸载插件'} danger onClick={onUninstall}><Trash2 size={14} /></CardIconButton>
        </div>
      </div>

      {/* 状态行：状态徽章在左，版本入口贴右端（换行时它跟着落到下一行行尾）。 */}
      <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[10px]">
        {onToggleEnabled && (
          <CardBadge color={enabled ? undefined : SIGNATURE_WARN}>
            {enabled ? (english ? 'Enabled' : '已启用') : (english ? 'Disabled' : '已停用')}
          </CardBadge>
        )}
        <CardBadge color={plugin.runtimeAvailable ? RUNTIME_OK : 'var(--destructive)'}>{runtimeLabel}</CardBadge>
        {/* 未签名只做标志、不阻止使用：琥珀色 + 悬停说明；签名校验失败才是红。 */}
        <CardBadge color={signatureTone(plugin.signatureStatus)} title={signatureHint(plugin.signatureStatus, english)}>
          {english ? 'Signature: ' : '签名：'}{signatureLabel(plugin.signatureStatus, english)}
        </CardBadge>
        {plugin.contributions?.map(contribution => (
          <CardBadge key={plugin.id + ':' + contribution.domain + '@' + contribution.apiVersion}>
            {contribution.domain}@{contribution.apiVersion}
          </CardBadge>
        ))}
        <Button type="button" onClick={onLoadVersions} disabled={versionLoading}
          aria-expanded={Boolean(versions)}
          variant="outline" size="xs"
          className="ml-auto shrink-0 text-[10px]"
          style={{ borderColor: 'var(--border)' }}>
          <RefreshCw size={11} className={versionLoading ? 'animate-spin' : ''} />
          {versions ? (english ? 'Refresh versions' : '刷新版本') : (english ? 'View versions' : '查看版本')}
        </Button>
      </div>

      {versions && (
        <div className="mt-2 flex flex-col gap-1.5">
          {versions.map(version => (
            <div key={version.version} className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded border px-2 py-1.5 text-[10px]"
              style={{ borderColor: 'var(--border)' }}>
              <span className="font-medium">v{version.version}</span>
              {version.active && <span className="rounded bg-primary/10 px-1.5 py-0.5" style={{ color: 'var(--primary)' }}>{english ? 'Current' : '当前'}</span>}
              <span className="ml-auto" style={{ color: version.runtimeAvailable ? RUNTIME_OK : 'var(--destructive)' }}>
                {version.runtimeAvailable ? (english ? 'Runtime ready' : '可运行') : (version.runtimeStatus || (english ? 'Runtime unavailable' : '不可运行'))}
              </span>
              {!version.active && version.runtimeAvailable && (
                <Button type="button" onClick={() => onRollback(version)}
                  variant="outline" size="xs"
                  className="text-[10px]"
                  style={{ borderColor: 'var(--border)' }}>
                  {english ? 'Roll back' : '回滚'}
                </Button>
              )}
            </div>
          ))}
          {versions.length === 0 && (
            <p className="text-[10px]" style={{ color: 'var(--muted-foreground)' }}>{english ? 'No version catalog available' : '没有可用的版本目录'}</p>
          )}
        </div>
      )}

    </article>
  )
}
