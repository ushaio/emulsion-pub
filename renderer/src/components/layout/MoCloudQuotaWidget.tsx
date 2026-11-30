import { useCallback, useEffect, useRef, useState } from 'react'
import { Cloud, Gift, Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'

import { useOfficialAuth } from '@/contexts/OfficialAuthContext'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import {
  claimCloudQuota,
  formatCloudBytes,
  getCloudQuota,
  type CloudQuotaSummary,
} from '@/lib/official/cloud'
import { t } from '@/lib/i18n'
import { sidebarPopoverZClass } from '@/lib/ui/overlay-layers'
import { useCloudService } from '@/store/cloud-service'
import { usePreferences } from '@/store/preferences'

export interface MoCloudQuotaWidgetProps {
  /** 侧栏收起态：只留一个图标入口，浮窗改为向右展开。 */
  collapsed: boolean
  /** 浮窗开关由 Sidebar 统一持有，好让用户菜单浮窗与本浮窗互斥。 */
  open: boolean
  onOpenChange: (open: boolean) => void
}

/**
 * 侧栏底部的「MO云空间容量」组件。
 *
 * 挂在官方账号那一栏上方：一眼看到 MO云 的用量与容量，点开是详情浮窗。
 * 未领取配额的账号（官网侧 cloudQuotaBytes 为 0，没有任何可用空间）在这里
 * 拿到「领取空间额度」入口 —— 官网关闭「新用户自动领取」后，用户就是靠它
 * 主动调用 /api/cloud/quota/claim 拿到空间的。
 *
 * 只用 /api/cloud/quota 这一个轻量接口取数：侧栏常驻组件不该为了拿配额
 * 去拉一页云图片（那会连带签发一批用不到的签名 URL）。
 */
export function MoCloudQuotaWidget({ collapsed, open, onOpenChange }: MoCloudQuotaWidgetProps) {
  const language = usePreferences((state) => state.language)
  const cloudService = useCloudService((state) => state.service)
  const { isAuthenticated } = useOfficialAuth()

  const [summary, setSummary] = useState<CloudQuotaSummary | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [claiming, setClaiming] = useState(false)

  const containerRef = useRef<HTMLDivElement | null>(null)

  // 只有 MO云 模式且官方账号已登录时才有「MO云空间」可言；自部署站点下整块隐藏。
  const visible = cloudService === 'mo' && isAuthenticated

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      setSummary(await getCloudQuota())
      setLoadFailed(false)
    } catch {
      setLoadFailed(true)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!visible) {
      // 退出 MO云 或登出后清空，避免侧栏残留上一个账号的容量数字。
      setSummary(null)
      setLoadFailed(false)
      return
    }
    void refresh()
  }, [visible, refresh])

  useEffect(() => {
    const handleQuotaChanged = () => { void refresh() }
    window.addEventListener('mo-cloud-quota-changed', handleQuotaChanged)
    return () => window.removeEventListener('mo-cloud-quota-changed', handleQuotaChanged)
  }, [refresh])
  // 每次展开都拉一次最新值：用量是别处（资源库、上传面板）在改的，缓存住的数字会骗人。
  useEffect(() => {
    if (open && visible) void refresh()
  }, [open, visible, refresh])

  useEffect(() => {
    if (!open) return
    const handlePointerDown = (event: MouseEvent) => {
      if (containerRef.current?.contains(event.target as Node)) return
      onOpenChange(false)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onOpenChange(false)
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open, onOpenChange])

  const handleClaim = async () => {
    if (claiming) return
    setClaiming(true)
    try {
      const next = await claimCloudQuota()
      setSummary(next)
      window.dispatchEvent(new Event('mo-cloud-quota-changed'))
      setLoadFailed(false)
      toast.success(
        t('admin.mo_quota_claimed', language).replace('{amount}', formatCloudBytes(next.quotaBytes)),
      )
    } catch (error: unknown) {
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : t('admin.mo_quota_claim_failed', language),
      )
      // 被拒通常意味着本地状态已过期（管理员改过额度、规则已截止、或别处刚领过）：
      // 重新拉一次摘要，把真实状态摆到界面上。
      void refresh()
    } finally {
      setClaiming(false)
    }
  }

  if (!visible) return null

  const usedBytes = summary?.usedBytes ?? 0
  const quotaBytes = summary?.quotaBytes ?? 0
  const freeBytes = Math.max(0, quotaBytes - usedBytes)
  const ratio = quotaBytes > 0 ? Math.min(100, (usedBytes / quotaBytes) * 100) : 0
  // 用量进度条着色：主题 token + Tailwind 调色板，不再写死十六进制。
  const barColor = ratio > 90 ? 'bg-destructive' : ratio > 80 ? 'bg-amber-500' : 'bg-emerald-500'
  const claimable = summary?.claimable === true
  const frozen = summary?.frozen === true
  // 「没领过」由服务端标记给出，别用 quotaBytes === 0 猜：管理员也能把额度手工调成 0。
  const unclaimed = summary?.quotaUnclaimed === true

  const popover = open ? (
    <div
      role="dialog"
      aria-label={t('admin.mo_quota_aria', language)}
      className={`desktop-dialog-surface absolute ${sidebarPopoverZClass} rounded-xl border p-3 shadow-2xl ${
        collapsed ? 'bottom-0 left-full ml-2 w-[268px]' : 'bottom-full left-2 mb-2 w-[268px]'
      }`}
      style={{ backgroundColor: 'var(--popover)', borderColor: 'var(--border)' }}
    >
      
      <div className="relative z-10 flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <div className="flex items-center gap-1.5">
            <Cloud size={14} className={claimable ? 'text-emerald-500' : 'text-muted-foreground'} />
            <span className="text-xs font-semibold text-foreground">
              {t('admin.mo_quota_title', language)}
            </span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => void refresh()}
            disabled={loading}
            className="text-muted-foreground/70"
            aria-label={t('admin.mo_quota_refresh', language)}
            title={t('admin.mo_quota_refresh', language)}
          >
            <RefreshCw className={loading ? 'animate-spin' : undefined} />
          </Button>
        </div>

        {summary ? (
          <>
            <dl className="flex flex-col gap-1 rounded-lg bg-secondary/40 px-2.5 py-2 text-[11px]">
              <QuotaRow
                label={t('admin.mo_quota_used', language)}
                value={formatCloudBytes(usedBytes)}
              />
              <QuotaRow
                label={t('admin.mo_quota_total', language)}
                value={formatCloudBytes(quotaBytes)}
              />
              <QuotaRow
                label={t('admin.mo_quota_free', language)}
                value={formatCloudBytes(freeBytes)}
              />
              {summary.quotaExpiresAt && (
                <QuotaRow
                  label={t('admin.mo_quota_expires', language)}
                  value={summary.quotaExpiresAt}
                />
              )}
            </dl>

            {frozen ? (
              <p className="px-0.5 text-[11px] leading-relaxed text-muted-foreground">
                {t('admin.mo_quota_frozen', language)}
              </p>
            ) : claimable ? (
              <div className="flex flex-col gap-2">
                <p className="px-0.5 text-[11px] leading-relaxed text-muted-foreground">
                  {t('admin.mo_quota_claim_hint', language)}
                </p>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => void handleClaim()}
                  disabled={claiming}
                  className="w-full gap-1.5 text-xs font-medium"
                >
                  {claiming ? (
                    <Loader2 className="size-[13px] animate-spin" />
                  ) : (
                    <Gift className="size-[13px]" />
                  )}
                  {claiming
                    ? t('admin.mo_quota_claiming', language)
                    : t('admin.mo_quota_claim_action', language)}
                </Button>
                {summary.claimQuotaBytes != null && (
                  <p className="px-0.5 text-[10px] leading-relaxed text-muted-foreground/80">
                    {t('admin.mo_quota_claim_amount', language).replace(
                      '{amount}',
                      formatCloudBytes(summary.claimQuotaBytes),
                    )}
                    {summary.claimExpiresAt
                      ? t('admin.mo_quota_claim_expires', language).replace(
                          '{date}',
                          summary.claimExpiresAt,
                        )
                      : t('admin.mo_quota_claim_forever', language)}
                  </p>
                )}
              </div>
            ) : unclaimed ? (
              <p className="px-0.5 text-[11px] leading-relaxed text-muted-foreground">
                {t('admin.mo_quota_claim_closed', language)}
              </p>
            ) : null}
          </>
        ) : loadFailed ? (
          <p className="px-0.5 text-[11px] leading-relaxed text-muted-foreground">
            {t('admin.mo_quota_failed', language)}
          </p>
        ) : (
          <p className="flex items-center gap-1.5 px-0.5 text-[11px] text-muted-foreground">
            <Loader2 size={12} className="animate-spin" />
            {t('admin.mo_quota_loading', language)}
          </p>
        )}
      </div>
    </div>
  ) : null

  // 收起态必须由这个容器负责居中：`Button` 是 inline-flex，而 CSS 规定**非替换的行内级
  // 元素上 auto 边距恒等于 0**，所以之前直接给按钮写 `mx-auto` 完全不生效——它贴在内容盒
  // 左缘（侧栏容器收起态 px-1.5），32px 的图标按钮中线落在 22px，而下方头像那栏用
  // `flex flex-col items-center` 真居中在侧栏中线（默认收起宽 64px 时是 32px），云图标
  // 看起来就往左偏了一截。改成 wrapper 自己 flex 居中，与头像栏同一套做法；macOS 收起宽
  // 128px（index.css 的 data-platform='darwin' 覆盖）时同样只有居中才成立，写死左边距不行。
  return (
    <div
      ref={containerRef}
      className={cn('relative pb-1.5', collapsed && 'flex justify-center')}
    >
      {popover}

      {collapsed ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => onOpenChange(!open)}
          className="relative text-muted-foreground"
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-label={t('admin.mo_quota_aria', language)}
          title={
            summary
              ? `${t('admin.mo_quota_title', language)}: ${formatCloudBytes(usedBytes)} / ${formatCloudBytes(quotaBytes)}`
              : t('admin.mo_quota_title', language)
          }
        >
          <Cloud className={cn('size-[15px]', claimable && 'text-emerald-500')} />
          {claimable && (
            <span
              aria-hidden
              className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-emerald-500"
            />
          )}
        </Button>
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => onOpenChange(!open)}
          className="h-auto w-full min-w-0 justify-start gap-2 rounded-lg px-2 py-1.5 text-left font-normal hover:bg-secondary/70 focus-visible:ring-1"
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-label={t('admin.mo_quota_aria', language)}
        >
          <span
            className="flex size-7 shrink-0 items-center justify-center rounded-full"
            style={{ backgroundColor: 'var(--secondary)', color: 'var(--secondary-foreground)' }}
          >
            <Cloud size={13} className={claimable ? 'text-emerald-500' : undefined} />
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="flex items-baseline justify-between gap-2">
              <span className="truncate text-xs font-medium" style={{ color: 'var(--foreground)' }}>
                {t('admin.mo_quota_title', language)}
              </span>
              {claimable ? (
                <span className="shrink-0 rounded-full bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                  {t('admin.mo_quota_claim_badge', language)}
                </span>
              ) : (
                <span
                  className="shrink-0 font-mono text-[10px] tabular-nums"
                  style={{ color: 'var(--muted-foreground)' }}
                >
                  {summary
                    ? `${formatCloudBytes(usedBytes)}/${formatCloudBytes(quotaBytes)}`
                    : '—'}
                </span>
              )}
            </span>
            <span
              className="block h-1 w-full overflow-hidden rounded-full"
              style={{ backgroundColor: 'var(--muted)' }}
            >
              <span
                className={cn('block h-full rounded-full transition-all duration-300', barColor)}
                style={{
                  width: `${Math.max(summary && usedBytes > 0 ? 4 : 0, ratio)}%`,
                }}
              />
            </span>
          </span>
        </Button>
      )}
    </div>
  )
}

/** 详情浮窗里的一行「标签 / 值」。 */
function QuotaRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-mono tabular-nums text-foreground">{value}</dd>
    </div>
  )
}
