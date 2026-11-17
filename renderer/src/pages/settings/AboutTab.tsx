// 系统设置 · 关于

import { useState, useEffect, useCallback } from 'react'
import { version } from '../../../package.json'
import { toast } from 'sonner'
import { formatBytes } from '@/lib/utils'
import { MarkdownView } from '@/components/ui/MarkdownView'
import {
  checkForUpdates,
  downloadUpdate,
  isDevelopmentBuild,
  openDownloadedUpdate,
  type UpdateDownloadProgress,
  type UpdateDownloadResult,
  type UpdateInfo,
} from '@/lib/desktop/app-updater'
import { useUpdatePrompt } from '@/lib/desktop/update-prompt'
import { Browser, System } from '@wailsio/runtime'
import {
  AtSign,
  BookOpen,
  Check,
  CircleCheck,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Globe,
  HardDrive,
  Images,
  Loader2,
  MessageSquare,
  Monitor,
  PenTool,
  Puzzle,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  TriangleAlert,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { getErrorMessage } from './shared'

/**
 * 关于页面向的是使用者，不是开发者：桌面端是商业摄影创作与资产管理工作台，
 * 这里着力展现：
 * 1. 典雅温润的胶片与画廊品牌视觉（Emulsion 胶片感、双语排版、微光光晕与质感层次）
 * 2. 直观清晰的升级控制台（检查状态、新版本发布日期、更新说明与下载安装闭环）
 * 3. 核心能力矩阵卡片（图库管理、本地资源库、内容创作、AI 助手、社媒平台、插件市场）
 * 4. 运行环境与版权信息（一键复制软硬件诊断信息，方便快速排障）
 */
const OFFICIAL_SITE_URL = 'https://mo.shaio.top'
const DOCS_URL = `${OFFICIAL_SITE_URL}/docs`
const DOWNLOAD_PAGE_URL = `${OFFICIAL_SITE_URL}/download`
/** 用户反馈入口：反馈仓库的 issue 选择页。README、模板与标签都在那个仓库维护。 */
const FEEDBACK_URL = 'https://github.com/ushaio/emulsion-feedback/issues/new/choose'

interface FeatureItem {
  icon: LucideIcon
  title: string
  description: string
}

const APP_FEATURES: FeatureItem[] = [
  {
    icon: Images,
    title: '图库管理',
    description: '多维筛选、智能聚合与 EXIF 元数据实时析取，重塑照片漫游体验。',
  },
  {
    icon: HardDrive,
    title: '本地资源库',
    description: '无需上传即可秒级索引海量本地底片，毫秒级快速检索与离线预览。',
  },
  {
    icon: PenTool,
    title: '内容创作',
    description: '专为摄影师设计的版式引擎，图文混排、相册手记与叙事画刊一气呵成。',
  },
  {
    icon: Sparkles,
    title: 'AI 助手',
    description: '集成多模态大模型与语义拓展，赋能画面解构、灵感激发与自动化整理。',
  },
  {
    // 「社媒平台」取代原来的「批量上传」：上传是移动端 / 云端的能力，桌面端真正差异化的是
    // 十个平台的账号托管与发布链路（公众号草稿带封面 + 扫码确认、小红书半自动、其余按平台落地）。
    icon: AtSign,
    title: '社媒平台',
    description: '公众号、小红书、抖音等十个平台的账号托管与发布链路，草稿、封面与扫码确认都留在应用内。',
  },
  {
    // 「插件市场」取代原来的「多端存储」：存储只是插件市场里的一个分类，桌面端的能力范围
    // 是整套宿主（市场索引、签名校验、Node 运行时、插件自带界面与能力声明）。
    icon: Puzzle,
    title: '插件市场',
    description: '在应用内装卸存储与上传插件，插件自带界面与能力声明，S3、WebDAV 与社区插件共用一套宿主。',
  },
]

const OS_LABELS: Record<string, string> = { windows: 'Windows', darwin: 'macOS', linux: 'Linux' }
const ARCH_LABELS: Record<string, string> = { amd64: 'x64', x86_64: 'x64', '386': 'x86', arm64: 'ARM64', aarch64: 'ARM64' }

/* ── 视觉系统常数 ── */
const HAIRLINE = 'color-mix(in srgb, var(--border) 60%, transparent)'
const HAIRLINE_LIGHT = 'color-mix(in srgb, var(--border) 40%, transparent)'
const HAIRLINE_STRONG = 'color-mix(in srgb, var(--border) 88%, transparent)'

const TONES = {
  neutral: {
    fg: 'var(--muted-foreground)',
    tint: 'color-mix(in srgb, var(--muted) 80%, transparent)',
    border: 'color-mix(in srgb, var(--border) 80%, transparent)',
  },
  primary: {
    fg: 'var(--primary)',
    tint: 'color-mix(in srgb, var(--primary) 12%, transparent)',
    border: 'color-mix(in srgb, var(--primary) 30%, transparent)',
  },
  success: {
    fg: '#4f9d69',
    tint: 'color-mix(in srgb, #4f9d69 13%, transparent)',
    border: 'color-mix(in srgb, #4f9d69 32%, transparent)',
  },
  warning: {
    fg: '#b45309',
    tint: 'color-mix(in srgb, #f59e0b 14%, transparent)',
    border: 'color-mix(in srgb, #f59e0b 35%, transparent)',
  },
  danger: {
    fg: 'var(--destructive)',
    tint: 'color-mix(in srgb, var(--destructive) 14%, transparent)',
    border: 'color-mix(in srgb, var(--destructive) 32%, transparent)',
  },
} as const
type Tone = keyof typeof TONES

export function AboutTab() {
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null)
  const [updateError, setUpdateError] = useState('')
  const [checking, setChecking] = useState(true)
  const [developmentBuild, setDevelopmentBuild] = useState(false)
  const [platform, setPlatform] = useState<{ os: string; arch: string } | null>(null)
  const [downloading, setDownloading] = useState(false)
  const [progress, setProgress] = useState<UpdateDownloadProgress | null>(null)
  const [downloaded, setDownloaded] = useState<UpdateDownloadResult | null>(null)
  const [copiedInfo, setCopiedInfo] = useState(false)
  // 从启动提示的「下载更新」按钮跳转过来时，用这个响应式意图自动开始下载
  // （settings/关于页可能被 <Activity> 缓存，不能只在挂载时读一次）。
  const pendingAutoDownload = useUpdatePrompt((state) => state.pendingAutoDownload)
  const clearAutoDownload = useUpdatePrompt((state) => state.clearAutoDownload)

  const check = useCallback(async (silent = false, force = false) => {
    setChecking(true)
    setUpdateError('')
    try {
      const info = await checkForUpdates(version, force)
      setUpdateInfo(info)
      setDownloaded(null)
      setProgress(null)
      if (!silent && !info.updateAvailable) toast.success('当前已是最新版本')
    } catch (error: unknown) {
      setUpdateError(getErrorMessage(error))
    } finally {
      setChecking(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    void isDevelopmentBuild()
      .then((isDev) => {
        if (!active) return
        setDevelopmentBuild(isDev)
        if (isDev) {
          setChecking(false)
          return
        }
        void check(true)
      })
      .catch(() => void check(true))
    return () => { active = false }
  }, [check])

  useEffect(() => {
    let active = true
    void System.Environment()
      .then((environment) => {
        if (!active || !environment || typeof environment.OS !== 'string' || typeof environment.Arch !== 'string') return
        setPlatform({ os: environment.OS, arch: environment.Arch })
      })
      .catch(() => undefined)
    return () => { active = false }
  }, [])

  const startDownload = async () => {
    setDownloading(true)
    setUpdateError('')
    setProgress({ downloaded: 0, total: updateInfo?.asset?.size || 0, percent: 0 })
    try {
      const result = await downloadUpdate(setProgress)
      setDownloaded(result)
      toast.success('更新包下载并校验完成')
    } catch (error: unknown) {
      setUpdateError(getErrorMessage(error))
    } finally {
      setDownloading(false)
    }
  }

  // 启动提示里点「下载更新」跳转过来：拿到更新信息后自动开始下载（一次性消费该意图）。
  useEffect(() => {
    if (!pendingAutoDownload || !updateInfo) return
    clearAutoDownload()
    if (updateInfo.updateAvailable && !developmentBuild) void startDownload()
    // 仅在意图或更新信息变化时触发；startDownload 每次渲染新引用，不列入依赖以免重复触发。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingAutoDownload, updateInfo, clearAutoDownload, developmentBuild])

  const installUpdate = async () => {
    try {
      await openDownloadedUpdate()
      if (downloaded?.installMode === 'reveal') toast.success('已打开更新包所在目录')
    } catch (error: unknown) {
      setUpdateError(getErrorMessage(error))
    }
  }

  const copyDiagnosticInfo = async () => {
    const osName = platform ? (OS_LABELS[platform.os] ?? platform.os) : 'Unknown'
    const archName = platform ? (ARCH_LABELS[platform.arch] ?? platform.arch) : 'Unknown'
    const text = `Emulsion Desktop v${version} (${developmentBuild ? 'Development' : 'Production'})\nOS: ${osName} (${archName})\nTimestamp: ${new Date().toISOString()}`
    try {
      await navigator.clipboard.writeText(text)
      setCopiedInfo(true)
      toast.success('诊断信息已复制到剪贴板')
      setTimeout(() => setCopiedInfo(false), 2000)
    } catch {
      toast.error('无法访问剪贴板')
    }
  }

  const progressPercent = Math.min(100, Math.max(0, progress?.percent || 0))
  const channel = developmentBuild ? '开发体验版' : '正式发行版'
  const tone: Tone = updateError ? 'danger' : checking ? 'neutral' : updateInfo?.updateAvailable ? 'primary' : 'success'
  const StatusIcon: LucideIcon = updateError ? TriangleAlert : checking ? Loader2 : updateInfo?.updateAvailable ? RefreshCw : CircleCheck

  const osDisplay = platform ? (OS_LABELS[platform.os] ?? platform.os) : '识别中...'
  const archDisplay = platform ? (ARCH_LABELS[platform.arch] ?? platform.arch) : '识别中...'

  const updateStatus = checking
    ? '正在检查是否有新版本...'
    : updateError
      ? '无法检查更新'
      : updateInfo?.updateAvailable
        ? `发现新版本 v${updateInfo.latestVersion}`
        : developmentBuild && !updateInfo
          ? '开发模式下已跳过自动更新检测'
          : '当前已是最新版本'

  return (
    <div className="space-y-6 pb-12 select-none">
      {/* ── 顶部品牌 Hero 横幅 ── */}
      <section
        className="relative overflow-hidden rounded-2xl border transition-all duration-300"
        style={{
          borderColor: HAIRLINE_STRONG,
          backgroundColor: 'var(--card)',
          boxShadow: '0 12px 36px -12px color-mix(in srgb, var(--primary) 8%, transparent)',
        }}
      >
        {/* 背景氛围渐变 */}
        <div
          className="pointer-events-none absolute inset-0 opacity-80"
          style={{
            backgroundImage: `
              radial-gradient(110% 120% at 0% 0%, color-mix(in srgb, var(--primary) 12%, transparent), transparent 65%),
              radial-gradient(80% 80% at 100% 100%, color-mix(in srgb, var(--accent) 30%, transparent), transparent 60%)
            `,
          }}
        />

        <div className="relative flex flex-col gap-6 p-6 sm:p-7 md:flex-row md:items-center md:justify-between">
          {/* 左侧：Logo + 品牌标语 + 官网入口 */}
          <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
            {/* 品牌 Logo（无外框） */}
            <div className="relative flex h-20 w-20 shrink-0 items-center justify-center transition-transform duration-300 hover:scale-105">
              <img
                src="/logo.png"
                alt="Emulsion"
                className="h-full w-full object-contain filter drop-shadow-sm"
              />
            </div>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="font-serif text-[28px] sm:text-[32px] font-normal tracking-tight text-foreground leading-none">
                  Emulsion
                </h2>
                <span
                  className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-sans text-[10px] font-medium tracking-wide"
                  style={{
                    borderColor: TONES.primary.border,
                    backgroundColor: TONES.primary.tint,
                    color: TONES.primary.fg,
                  }}
                >
                  <ShieldCheck size={11} className="shrink-0" />
                  {channel}
                </span>
              </div>

              <p className="mt-2 max-w-lg text-[13px] leading-relaxed text-muted-foreground">
                纯粹优雅的摄影资产管理与出版级叙事手记创作平台。
              </p>

              <div className="mt-4 flex flex-wrap items-center gap-2.5">
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  onClick={() => void Browser.OpenURL(OFFICIAL_SITE_URL)}
                >
                  <Globe size={13} />
                  <span>官方网站</span>
                  <ExternalLink size={11} className="opacity-70" />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void Browser.OpenURL(DOCS_URL)}
                >
                  <BookOpen size={13} />
                  <span>使用指南与文档</span>
                  <ExternalLink size={11} className="opacity-70" />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void Browser.OpenURL(FEEDBACK_URL)}
                >
                  <MessageSquare size={13} />
                  <span>问题反馈</span>
                  <ExternalLink size={11} className="opacity-70" />
                </Button>
              </div>
            </div>
          </div>

          {/* 右侧：版本铭牌与快速复制 */}
          <div
            className="flex shrink-0 items-center justify-between border-t pt-4 sm:border-t-0 sm:pt-0 md:flex-col md:items-end md:justify-center md:border-l md:pl-8 md:text-right"
            style={{ borderColor: HAIRLINE }}
          >
            <div>
              <p className="font-serif text-[11px] font-semibold tracking-[0.24em] text-muted-foreground">
                发行版本
              </p>
              <div className="mt-1 flex items-center md:justify-end gap-1.5">
                <span className="font-mono text-2xl font-light tracking-tight text-foreground">
                  v{version}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  onClick={() => void copyDiagnosticInfo()}
                  title="复制版本与环境信息"
                  className="text-muted-foreground"
                >
                  {copiedInfo ? <Check size={13} className="text-emerald-500" /> : <Copy size={13} />}
                </Button>
              </div>
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground font-mono">
              MO Gallery Suite
            </p>
          </div>
        </div>
      </section>

      {/* ── 软件更新中枢 ── */}
      <section
        className="overflow-hidden rounded-2xl border transition-all"
        style={{
          borderColor: updateInfo?.updateAvailable ? TONES.primary.border : HAIRLINE_STRONG,
          backgroundColor: 'var(--card)',
          boxShadow: updateInfo?.updateAvailable ? '0 8px 30px -10px color-mix(in srgb, var(--primary) 15%, transparent)' : undefined,
        }}
      >
        <div className="p-5 sm:p-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3.5">
              <span
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border transition-transform"
                style={{
                  borderColor: TONES[tone].border,
                  backgroundColor: TONES[tone].tint,
                  color: TONES[tone].fg,
                  boxShadow: 'inset 0 1px 0 rgb(255 255 255 / 0.1)',
                }}
              >
                <StatusIcon
                  size={18}
                  strokeWidth={2}
                  className={checking ? 'animate-spin' : ''}
                />
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h3 className="text-[14px] font-medium text-foreground">
                    {updateStatus}
                  </h3>
                  {updateInfo?.updateAvailable && (
                    <span className="relative flex h-2 w-2">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-sky-400 opacity-75" />
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-sky-500" />
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-[12px] text-muted-foreground">
                  当前已装版本 <span className="font-mono font-medium">v{version}</span>
                  {developmentBuild && !updateInfo && ' · 本地工程构建，支持手动同步版本'}
                </p>
                {updateError && (
                  <p role="alert" className="mt-1 text-[11px] text-destructive">
                    {updateError}
                  </p>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2 self-start sm:self-auto">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void check(false, true)}
                disabled={checking || downloading}
              >
                <RefreshCw size={13} className={checking ? 'animate-spin' : ''} />
                <span>{checking ? '正在检查...' : '检查更新'}</span>
              </Button>
            </div>
          </div>

          {/* 发现新版本时的升级展开区 */}
          {updateInfo?.updateAvailable && (
            <div
              className="mt-5 border-t pt-5 transition-all"
              style={{ borderColor: HAIRLINE }}
            >
              <div className="mb-3 flex items-center justify-between">
                <span className="font-serif text-[12px] font-semibold tracking-wide text-foreground">
                  更新日志与变更要点
                </span>
                <span className="font-mono text-[11px] text-muted-foreground">
                  target: v{updateInfo.latestVersion}
                </span>
              </div>

              {updateInfo.notes ? (
                <MarkdownView
                  className="max-h-48 overflow-y-auto rounded-xl border p-4 text-[12px] leading-relaxed custom-scrollbar font-sans [&_p]:whitespace-pre-wrap"
                    style={{
                      borderColor: HAIRLINE,
                      backgroundColor: 'color-mix(in srgb, var(--background) 70%, transparent)',
                      color: 'var(--muted-foreground)',
                    }}
                  >
                    {updateInfo.notes}
                  </MarkdownView>
              ) : (
                <div
                  className="rounded-xl border p-3.5 text-[12px] text-muted-foreground"
                  style={{
                    borderColor: HAIRLINE,
                    backgroundColor: 'color-mix(in srgb, var(--background) 50%, transparent)',
                  }}
                >
                  暂无附加发行说明。请前往官网下载页查看完整变更历史。
                </div>
              )}

              {downloading && (
                <div className="mt-4">
                  <div className="mb-2 flex items-center justify-between text-[11.5px] text-muted-foreground">
                    <span className="flex items-center gap-1.5">
                      <Loader2 size={12} className="animate-spin text-primary" />
                      正在下载并校验安装包完整性...
                    </span>
                    <span className="font-mono">
                      {progressPercent.toFixed(0)}% · {formatBytes(progress?.downloaded || 0)} / {progress?.total ? formatBytes(progress.total) : '未知大小'}
                    </span>
                  </div>
                  <div
                    className="h-1.5 overflow-hidden rounded-full"
                    style={{ backgroundColor: 'var(--muted)' }}
                  >
                    <div
                      className="h-full rounded-full transition-[width] duration-200"
                      style={{
                        width: `${progressPercent}%`,
                        backgroundImage: 'linear-gradient(90deg, color-mix(in srgb, var(--primary) 65%, transparent), var(--primary))',
                      }}
                    />
                  </div>
                </div>
              )}

              <div className="mt-4 flex flex-wrap items-center gap-2.5">
                {downloaded ? (
                  <Button
                    type="button"
                    variant="default"
                    size="sm"
                    onClick={() => void installUpdate()}
                  >
                    <Check size={13} />
                    {downloaded.installMode === 'installer' ? '立即安装更新' : '打开更新包目录'}
                  </Button>
                ) : updateInfo.asset ? (
                  <Button
                    type="button"
                    variant="default"
                    size="sm"
                    onClick={() => void startDownload()}
                    disabled={downloading}
                  >
                    {downloading ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
                    {downloading ? '更新包下载中...' : `直接下载安装包 (v${updateInfo.latestVersion})`}
                  </Button>
                ) : (
                  <span className="text-[12px] text-muted-foreground">
                    当前操作系统或架构暂未提供自动化包，请前往官网下载页面获取更新。
                  </span>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void Browser.OpenURL(DOWNLOAD_PAGE_URL)}
                >
                  <ExternalLink size={13} />
                  <span>访问官方下载页</span>
                </Button>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* ── 核心功能矩阵 ── */}
      <section className="space-y-3.5">
        <div className="flex items-center gap-3">
          <h3 className="shrink-0 font-serif text-[15px] font-medium tracking-tight text-foreground">
            核心功能矩阵
          </h3>
          <span className="h-px flex-1" style={{ backgroundColor: HAIRLINE }} />
          <span className="font-serif text-[11px] tracking-[0.2em] text-muted-foreground">
            能力一览
          </span>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {APP_FEATURES.map((item, index) => {
            const Icon = item.icon
            return (
              <div
                key={item.title}
                className="group relative flex flex-col justify-between overflow-hidden rounded-xl border p-4 transition-all duration-200 hover:-translate-y-0.5"
                style={{
                  borderColor: HAIRLINE,
                  backgroundColor: 'var(--card)',
                  boxShadow: '0 2px 8px color-mix(in srgb, var(--foreground) 3%, transparent)',
                }}
              >
                {/* 悬停微弱主色光照 */}
                <div
                  className="pointer-events-none absolute -right-8 -top-8 h-24 w-24 rounded-full opacity-0 blur-2xl transition-opacity group-hover:opacity-100"
                  style={{ backgroundColor: 'color-mix(in srgb, var(--primary) 15%, transparent)' }}
                />

                <div>
                  <div className="flex items-center justify-between">
                    <span
                      className="flex h-8 w-8 items-center justify-center rounded-lg border transition-colors group-hover:border-primary/40"
                      style={{
                        borderColor: HAIRLINE_LIGHT,
                        backgroundColor: 'var(--background)',
                        color: 'var(--primary)',
                      }}
                    >
                      <Icon size={15} strokeWidth={1.8} />
                    </span>
                    <span className="font-serif text-[11px] font-medium tracking-widest text-muted-foreground/60">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                  </div>

                  <div className="mt-3">
                    <h4 className="text-[13px] font-medium text-foreground">
                      {item.title}
                    </h4>
                  </div>

                  <p className="mt-2 text-[11.5px] leading-relaxed text-muted-foreground">
                    {item.description}
                  </p>
                </div>
              </div>
            )
          })}
        </div>
      </section>

      {/* ── 系统规格与运行环境 ── */}
      <section
        className="overflow-hidden rounded-2xl border"
        style={{
          borderColor: HAIRLINE_STRONG,
          backgroundColor: 'var(--card)',
        }}
      >
        <header className="border-b px-5 py-3.5" style={{ borderColor: HAIRLINE }}>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <h3 className="font-serif text-[15px] font-medium tracking-tight text-foreground">
                系统运行环境
              </h3>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => void copyDiagnosticInfo()}
              className="text-[11px] text-muted-foreground"
            >
              {copiedInfo ? <Check size={12} className="text-emerald-500" /> : <Copy size={12} />}
              <span>{copiedInfo ? '已复制' : '复制诊断摘要'}</span>
            </Button>
          </div>
        </header>

        <div className="grid divide-y sm:grid-cols-3 sm:divide-x sm:divide-y-0" style={{ borderColor: HAIRLINE }}>
          <EnvironmentBox icon={Monitor} label="宿主操作系统" value={osDisplay} />
          <EnvironmentBox icon={Cpu} label="处理器架构" value={archDisplay} />
          <EnvironmentBox icon={ShieldCheck} label="许可与所有权" value="© 2026 MO Gallery" />
        </div>
      </section>
    </div>
  )
}

function EnvironmentBox({
  icon: Icon,
  label,
  value,
}: {
  icon: LucideIcon
  label: string
  value: string
}) {
  return (
    <div className="flex items-center gap-3.5 p-4 sm:p-5">
      <span
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
        style={{
          backgroundColor: 'var(--muted)',
          color: 'var(--muted-foreground)',
        }}
      >
        <Icon size={16} strokeWidth={1.8} />
      </span>
      <div className="min-w-0">
        <p className="text-[11px] text-muted-foreground leading-none">
          {label}
        </p>
        <p className="mt-1 font-mono text-[13px] font-medium text-foreground truncate">
          {value}
        </p>
      </div>
    </div>
  )
}
