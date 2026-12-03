// 系统设置 · 关于

import { useState, useEffect, useCallback } from 'react'
import { toast } from 'sonner'
import { cn, formatBytes } from '@/lib/utils'
import { MarkdownView } from '@/components/ui/MarkdownView'
import {
  checkForUpdates,
  isDevelopmentBuild,
  openDownloadedUpdate,
  type UpdateInfo,
} from '@/lib/desktop/app-updater'
import { useUpdateDownload } from '@/lib/desktop/update-download'
import { useUpdatePrompt } from '@/lib/desktop/update-prompt'
import { Browser, System } from '@wailsio/runtime'
import {
  Check,
  CircleArrowUp,
  CircleCheck,
  Copy,
  Download,
  Loader2,
  MinusCircle,
  RefreshCw,
  TriangleAlert,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { getErrorMessage } from './shared'

// 发行版本号由构建注入（来自仓库根 package.json），与安装包、更新清单和
// `app.getVersion()` 同源；不要再 import 渲染器自己的 package.json。
const version = __EMULSION_VERSION__

/**
 * 关于页是「产品门牌」，不是能力目录，也不是排障面板。
 *
 * 版面的几条决定：
 * 1. 一条垂直中轴、一个窄测度（max-w-560），首屏一眼看到的是品牌而不是功能列表。
 *    原来那张 01–06 编号的能力矩阵本质是 README 的卖点栅格，读者在设置页里既不挑选
 *    也不比较，只会把真正要办的三件事（确认版本、更新、找入口）挤到屏幕外；能力介绍
 *    属于官网，所以整块删掉。
 * 2. 分组只靠留白和字号，不铺卡片。除了「发行说明」需要围出一个滚动范围，全页没有
 *    第二个带框的面；更新状态就是一行字加一颗按钮。
 * 3. 操作系统 / 处理器架构不再上屏（那是排障信息，不是读者关心的事），但仍进
 *    「复制诊断信息」的剪贴板内容——排障要用到它，只是不必占用版面。后端返回的错误
 *    原文同理：上屏的只有人话，原文进剪贴板。
 * 4. 只留一个主操作：检查更新 → 下载 → 安装，同一颗按钮原地换文案与行为，并且只有
 *    真的有东西可装时才是实心的；官网、文档、反馈降级成一行文字链接。关于页不是
 *    转化页，三颗并排的带框按钮属于落地页，不属于这里。
 */
const OFFICIAL_SITE_URL = 'https://mo.shaio.top'
const DOCS_URL = `${OFFICIAL_SITE_URL}/docs`
const DOWNLOAD_PAGE_URL = `${OFFICIAL_SITE_URL}/download`
/** 用户反馈入口：反馈仓库的 issue 选择页。README、模板与标签都在那个仓库维护。 */
const FEEDBACK_URL = 'https://github.com/ushaio/emulsion-feedback/issues/new/choose'

const OS_LABELS: Record<string, string> = { windows: 'Windows', darwin: 'macOS', linux: 'Linux' }
const ARCH_LABELS: Record<string, string> = { amd64: 'x64', x86_64: 'x64', '386': 'x86', arm64: 'ARM64', aarch64: 'ARM64' }

/* ── 视觉系统常数 ── */
const HAIRLINE = 'color-mix(in srgb, var(--border) 70%, transparent)'
/** 「已是最新」的绿：项目没有 success token，这盏灯只在状态图标上出现一次。 */
const SUCCESS = '#4f9d69'

const EXTERNAL_LINKS = [
  { label: '官方网站', url: OFFICIAL_SITE_URL },
  { label: '使用指南与文档', url: DOCS_URL },
  { label: '问题反馈', url: FEEDBACK_URL },
]

export function AboutTab() {
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null)
  /** 后端返回的错误原文：只进诊断信息，不上屏。 */
  const [updateError, setUpdateError] = useState('')
  /** 上屏的那句人话：按失败发生在哪一步换说法。 */
  const [errorHint, setErrorHint] = useState('')
  const [checking, setChecking] = useState(true)
  const [developmentBuild, setDevelopmentBuild] = useState(false)
  const [platform, setPlatform] = useState<{ os: string; arch: string } | null>(null)
  const [copiedInfo, setCopiedInfo] = useState(false)
  // 下载状态挂在 store 上而不是组件的 useState：任务在 Go 侧跑，切走标签、整页重载
  // 都不该让「下载中 / 已下载」消失。这里只读本地视图，重新进入时用后端快照校正。
  const downloading = useUpdateDownload((state) => state.downloading)
  const progress = useUpdateDownload((state) => state.progress)
  const downloaded = useUpdateDownload((state) => state.result)
  const downloadError = useUpdateDownload((state) => state.error)
  const startDownload = useUpdateDownload((state) => state.start)
  const hydrateDownload = useUpdateDownload((state) => state.hydrate)
  // 从启动提示的「下载更新」按钮跳转过来时，用这个响应式意图自动开始下载
  // （意图可能在面板挂载之后才写入，不能只在挂载时读一次）。
  const pendingAutoDownload = useUpdatePrompt((state) => state.pendingAutoDownload)
  const clearAutoDownload = useUpdatePrompt((state) => state.clearAutoDownload)

  const check = useCallback(async (silent = false, force = false) => {
    setChecking(true)
    setUpdateError('')
    setErrorHint('')
    try {
      const info = await checkForUpdates(version, force)
      setUpdateInfo(info)
      // 已下载的包只在本平台最新资产仍是它时才继续算「可安装」；版本变了就丢掉，
      // 免得安装入口指向一个已被替换掉的旧包。
      const stored = useUpdateDownload.getState().result
      if (stored && (!info.updateAvailable || !info.asset || info.asset.name !== stored.name)) {
        useUpdateDownload.getState().reset()
      }
      if (!silent && !info.updateAvailable) toast.success('当前已是最新版本')
    } catch (error: unknown) {
      setUpdateError(getErrorMessage(error))
      setErrorHint('连不上更新服务器，请检查网络后重试。')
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

  // 面板首次出现时先跟后端对一次：整页重载或切页回来时，任务可能还在下（接着看进度），
  // 也可能已经下好（直接给「立即安装更新」）。
  useEffect(() => {
    void hydrateDownload()
  }, [hydrateDownload])

  const beginDownload = () => {
    void startDownload(updateInfo?.asset?.size)
  }

  // 启动提示里点「下载更新」跳转过来：拿到更新信息后自动开始下载（一次性消费该意图）。
  useEffect(() => {
    if (!pendingAutoDownload || !updateInfo) return
    clearAutoDownload()
    if (updateInfo.updateAvailable && !developmentBuild) beginDownload()
    // 仅在意图或更新信息变化时触发；beginDownload 每次渲染新引用，不列入依赖以免重复触发。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingAutoDownload, updateInfo, clearAutoDownload, developmentBuild])

  const installUpdate = async () => {
    try {
      await openDownloadedUpdate()
      if (downloaded?.installMode === 'reveal') toast.success('已打开更新包所在目录')
    } catch (error: unknown) {
      setUpdateError(getErrorMessage(error))
      setErrorHint('没能打开更新包，请前往官网手动下载。')
    }
  }

  const copyDiagnosticInfo = async () => {
    const osName = platform ? (OS_LABELS[platform.os] ?? platform.os) : 'Unknown'
    const archName = platform ? (ARCH_LABELS[platform.arch] ?? platform.arch) : 'Unknown'
    const lines = [
      `Emulsion Desktop v${version} (${developmentBuild ? 'Development' : 'Production'})`,
      `OS: ${osName} (${archName})`,
      `Timestamp: ${new Date().toISOString()}`,
    ]
    // 排障要的就是这句原文，所以它跟着诊断信息走，而不是占着版面。
    if (updateError || downloadError) lines.push(`Last error: ${updateError || downloadError}`)
    try {
      await navigator.clipboard.writeText(lines.join('\n'))
      setCopiedInfo(true)
      toast.success('诊断信息已复制到剪贴板')
      setTimeout(() => setCopiedInfo(false), 2000)
    } catch {
      toast.error('无法访问剪贴板')
    }
  }

  const progressPercent = Math.min(100, Math.max(0, progress?.percent || 0))
  const updateAvailable = Boolean(updateInfo?.updateAvailable)
  /** 开发构建不自动检查更新：这是「没查」而不是「查过且没问题」，不能借用代表通过的绿灯。 */
  const skipped = developmentBuild && !updateInfo && !checking && !updateError
  // 下载失败的人话提示独立于「检查更新」的提示：失败可能发生在用户已经切走之后，
  // 回到页面时状态行仍报「发现新版本」，由这句说明交代刚才那次下载没成。
  const downloadFailed = Boolean(downloadError) && !downloading && !downloaded
  const failureHint = downloadFailed
    ? '更新包没有下载完成，可以重试，或前往官网手动下载。'
    : errorHint

  // 检查失败（没有可装的版本）才把状态行改写成失败；下载 / 安装失败时状态行仍报「发现新版本」，
  // 失败由下面那句人话交代——否则用户会以为自己刚点的那次下载把版本搞没了。
  const checkFailed = Boolean(updateError) && !updateAvailable
  const updateStatus = checking
    ? '正在检查更新'
    : checkFailed
      ? '无法检查更新'
      : updateAvailable
        ? `发现新版本 v${updateInfo?.latestVersion}`
        : skipped
          ? '开发构建未检查更新'
          : '当前已是最新版本'

  const statusColor = checkFailed
    ? 'var(--destructive)'
    : checking || skipped
      ? 'var(--muted-foreground)'
      : updateAvailable
        ? 'var(--primary)'
        : SUCCESS
  const StatusIcon: LucideIcon = checkFailed
    ? TriangleAlert
    : checking
      ? Loader2
      : updateAvailable
        ? CircleArrowUp
        : skipped
          ? MinusCircle
          : CircleCheck

  // 主操作随状态原地变形：检查更新 → 下载更新 → 安装更新，全页只此一颗按钮。
  let action: { label: string; icon: LucideIcon; onClick: () => void; disabled?: boolean }
  if (downloading) {
    action = { label: `下载中 ${progressPercent.toFixed(0)}%`, icon: Loader2, onClick: () => undefined, disabled: true }
  } else if (downloaded) {
    action = {
      label: downloaded.installMode === 'installer' ? '立即安装更新' : '打开更新包目录',
      icon: Check,
      onClick: () => void installUpdate(),
    }
  } else if (updateAvailable && updateInfo?.asset) {
    action = {
      label: `下载更新 · ${formatBytes(updateInfo.asset.size)}`,
      icon: Download,
      onClick: beginDownload,
    }
  } else if (updateAvailable) {
    action = { label: '前往下载页', icon: Download, onClick: () => void Browser.OpenURL(DOWNLOAD_PAGE_URL) }
  } else if (checkFailed) {
    action = { label: '重试', icon: RefreshCw, onClick: () => void check(false, true) }
  } else {
    action = { label: '检查更新', icon: RefreshCw, onClick: () => void check(false, true) }
  }

  // 按钮的宽度锚：所有文案里最长的一句是下载前的「下载更新 · 137.1 MB」。下载中的
  // 百分比每变一次文案就宽一点窄一点（9% → 10% → 100% 还会多一位数字），按钮要是跟着
  // 内容自动收放，它在居中中轴里就会一宽一窄地左右横跳——这就是「下载时按钮抖动」。
  // 所以文案槽位按这句最长文案留宽，任何状态下按钮尺寸都不变。
  const labelAnchor = updateInfo?.asset ? `下载更新 · ${formatBytes(updateInfo.asset.size)}` : '前往下载页'

  return (
    <div className="mx-auto w-full max-w-[560px] py-12 select-none">
      <header className="flex flex-col items-center text-center">
        {/* logo.png 是「白底圆角牌 + 深色 E」的位图，四角透明。浅色主题下白牌和白底
            融为一体，只剩一枚字母飘着；深色主题下它又是一张白卡。给一层跟随 alpha 的
            投影，两套主题下它都是同一块牌。 */}
        <img
          src="/logo.png"
          alt="Emulsion"
          className="h-16 w-16 object-contain drop-shadow-[0_2px_6px_rgb(0_0_0_/_0.14)]"
        />
        <h2 className="mt-5 font-serif text-[36px] font-light leading-none tracking-tight text-foreground">
          Emulsion
        </h2>
        <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">
          本地优先的创作与排版工作台
        </p>
        <p className="mt-3 text-[11.5px] text-muted-foreground">
          <span className="font-mono">v{version}</span>
          {/* 渠道标记只在 dev 运行时出现：正式包一律不显示。判据用前端编译期的
              import.meta.env.DEV（Vite dev server 为 true，打包后的 dist 恒为 false），
              不再跟着后端 IsDevBuild 走——后端构建标记一旦配错，就会把这个词泄漏给用户。 */}
          {import.meta.env.DEV && <span> · 开发构建</span>}
        </p>
      </header>

      <section className="mt-12 flex flex-col items-center text-center">
        <p className="flex items-center gap-2 text-[13px] font-medium text-foreground">
          <StatusIcon
            size={14}
            strokeWidth={2}
            /* 只有 Loader2（正在检查）才转；下载中由按钮上的转圈承担，状态图标保持
               原义，否则「有新版本」那个上箭头也会跟着转，看起来像在重新检查。 */
            className={checking ? 'animate-spin' : ''}
            style={{ color: statusColor }}
          />
          {updateStatus}
        </p>

        {failureHint && (
          <p role="alert" className="mt-2 max-w-[400px] text-[11.5px] leading-relaxed text-muted-foreground">
            {failureHint}
          </p>
        )}

        {/* 检查中/下载中的转圈只由上面那个状态图标表达，按钮这段时间留在原位但不可见：
            既不说第二遍「正在检查」，也不让下面整块内容跟着跳动。

            文案放在一层两格叠放的网格里：底下那格是不可见的宽度锚（最长那句），
            上面那格是当前文案。网格列宽取两者较宽的一个，于是百分比怎么跳、状态怎么换，
            按钮都保持同一尺寸，不会在居中中轴上左右横跳。 */}
        <Button
          type="button"
          size="lg"
          variant={updateAvailable || downloaded ? 'default' : 'outline'}
          className={cn('mt-5', checking && 'invisible')}
          onClick={action.onClick}
          disabled={action.disabled}
        >
          <action.icon size={14} className={downloading ? 'animate-spin' : ''} />
          <span className="grid">
            <span aria-hidden="true" className="invisible col-start-1 row-start-1 tabular-nums">
              {labelAnchor}
            </span>
            <span className="col-start-1 row-start-1 self-center justify-self-center tabular-nums">
              {action.label}
            </span>
          </span>
        </Button>

        {downloading && (
          <div className="mt-4 w-full max-w-[300px]">
            <div
              className="h-0.5 w-full overflow-hidden rounded-full"
              style={{ backgroundColor: 'color-mix(in srgb, var(--foreground) 12%, transparent)' }}
            >
              <div
                className="h-full rounded-full transition-[width] duration-200"
                style={{ width: `${progressPercent}%`, backgroundColor: 'var(--primary)' }}
              />
            </div>
            <p className="mt-2 font-mono text-[11px] text-muted-foreground">
              {formatBytes(progress?.downloaded || 0)} / {progress?.total ? formatBytes(progress.total) : '未知'}
            </p>
          </div>
        )}

        {updateAvailable && (
          <div className="mt-9 w-full">
            <div className="px-4 text-left text-[11.5px] text-muted-foreground">发行说明</div>
            <MarkdownView scrollable
              className="mt-2 max-h-44 overflow-y-auto rounded-xl border px-4 py-3 text-left text-[12px] leading-relaxed text-muted-foreground custom-scrollbar [&_p]:whitespace-pre-wrap"
              style={{
                borderColor: HAIRLINE,
                backgroundColor: 'color-mix(in srgb, var(--foreground) 2.5%, transparent)',
              }}
            >
              {updateInfo?.notes || '本次更新没有附带说明。'}
            </MarkdownView>
          </div>
        )}
      </section>

      <nav className="mt-12 flex flex-wrap items-center justify-center gap-x-6 gap-y-2">
        {EXTERNAL_LINKS.map((link) => (
          <button
            key={link.label}
            type="button"
            onClick={() => void Browser.OpenURL(link.url)}
            className="text-[12.5px] text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
          >
            {link.label}
          </button>
        ))}
      </nav>

      {/* 页脚：先行动作后法务，最后一行落在版权。这一道发丝线不是分组（留白已经分开了），
          而是给很短的正文一个「页脚」的收尾，否则版权行会孤零零浮在空白里。 */}
      <footer
        className="mt-12 flex flex-col items-center gap-2.5 border-t pt-5 text-[11.5px] text-muted-foreground"
        style={{ borderColor: HAIRLINE }}
      >
        <button
          type="button"
          onClick={() => void copyDiagnosticInfo()}
          className="flex items-center gap-1.5 transition-colors hover:text-foreground"
        >
          {copiedInfo ? <Check size={11} /> : <Copy size={11} />}
          <span>{copiedInfo ? '诊断信息已复制' : '复制诊断信息'}</span>
        </button>
        <p>© 2026 MO Gallery · Emulsion Desktop</p>
      </footer>
    </div>
  )
}
