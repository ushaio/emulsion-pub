// 微信公众号绑定：凭据（AppID / AppSecret）只由服务端持有——
// 自部署站点在站点后台「系统设置 → 账号」录入，MO 云在官网账号设置录入。
// 桌面端不接收、不保存 AppSecret，只展示绑定状态、跳转后台与解绑。

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { toast } from 'sonner'
import { Browser } from '@wailsio/runtime'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
import { usePreferences } from '@/store/preferences'
import { useCloudService } from '@/store/cloud-service'
import { useAuth } from '@/contexts/AuthContext'
import { useOfficialAuth } from '@/contexts/OfficialAuthContext'
import { useDesktopSiteIdentity } from '@/components/layout/useDesktopSiteIdentity'
import { t } from '@/lib/i18n'
import { SimpleDeleteDialog } from '@/components/admin/SimpleDeleteDialog'
import { GetWeChatBinding, UnbindWeChatAccount } from '@/../bindings/mo-gallery-desktop/app'
import type * as services from '@/types/service-models'
import { Check, Copy, ExternalLink, Loader2, Unlink } from 'lucide-react'
import { getErrorMessage, Badge, Section, STATUS_COLORS, btnOutline } from './shared'

// 微信公众号品牌标识
function WeChatMark({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="#07c160" aria-hidden="true">
      <path d="M8.691 2.188C3.891 2.188 0 5.476 0 9.53c0 2.212 1.17 4.203 3.002 5.55a.59.59 0 0 1 .213.665l-.39 1.48c-.019.07-.048.141-.048.213 0 .163.13.295.29.295a.326.326 0 0 0 .167-.054l1.903-1.114a.864.864 0 0 1 .717-.098 10.16 10.16 0 0 0 2.837.403c.276 0 .543-.027.811-.05-.857-2.578.157-4.972 1.932-6.446 1.703-1.415 3.882-1.98 5.853-1.838-.576-3.583-4.196-6.348-8.596-6.348zM5.785 5.991c.642 0 1.162.529 1.162 1.18a1.17 1.17 0 0 1-1.162 1.178A1.17 1.17 0 0 1 4.623 7.17c0-.651.52-1.18 1.162-1.18zm5.813 0c.642 0 1.162.529 1.162 1.18a1.17 1.17 0 0 1-1.162 1.178 1.17 1.17 0 0 1-1.162-1.178c0-.651.52-1.18 1.162-1.18zm5.34 2.867c-1.797-.052-3.746.512-5.28 1.786-1.72 1.428-2.687 3.72-1.78 6.22.942 2.453 3.666 4.229 6.884 4.229.826 0 1.622-.12 2.361-.336a.722.722 0 0 1 .598.082l1.584.926a.272.272 0 0 0 .14.047c.134 0 .24-.111.24-.247 0-.06-.023-.12-.038-.177l-.327-1.233a.582.582 0 0 1-.023-.156.49.49 0 0 1 .201-.398C23.024 18.48 24 16.82 24 14.98c0-3.21-2.931-5.837-6.656-6.088zM16.29 14.62c.535 0 .969.44.969.983a.976.976 0 0 1-.969.983.976.976 0 0 1-.969-.983c0-.542.434-.983.97-.983zm4.57 0c.536 0 .97.44.97.983a.976.976 0 0 1-.97.983.976.976 0 0 1-.968-.983c0-.542.433-.983.969-.983z"/>
    </svg>
  )
}

// 危险操作的描边按钮配色（与设置页其他危险操作一致）
const destructiveOutline = {
  borderColor: 'color-mix(in srgb, var(--destructive) 40%, transparent)',
  color: 'var(--destructive)',
}

// 未连接/未登录/未绑定时的占位框
function WeChatNotice({ text }: { text: string }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-md border border-dashed px-4 py-8 text-center" style={{ borderColor: 'var(--border)' }}>
      <WeChatMark size={22} />
      <p className="max-w-sm text-[11px] leading-5" style={{ color: 'var(--muted-foreground)' }}>{text}</p>
    </div>
  )
}

export function WeChatBindingSection() {
  const { language } = usePreferences()
  const cloudService = useCloudService((state) => state.service)
  const { isAuthenticated: siteConnected } = useAuth()
  const { isAuthenticated: moConnected } = useOfficialAuth()
  const { siteUrl } = useDesktopSiteIdentity(siteConnected)

  const [binding, setBinding] = useState<services.WeChatBindingDTO | null>(null)
  const [loading, setLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [errorText, setErrorText] = useState('')
  const [copied, setCopied] = useState(false)
  const [deleteDialog, setDeleteDialog] = useState(false)

  // 自部署站点：凭据归站点，需先连接站点；MO 云：凭据归官方账号，需先登录官方账号。
  // 两条链路的凭据都由服务端调用微信，桌面端只读取状态。
  const isSiteMode = cloudService === 'self'
  const available = isSiteMode ? siteConnected : moConnected
  const egressIp = binding?.egressIp ?? ''
  // bound 但拿不到 appId：密文解不开（通常是服务端密钥变更过），按「需重新绑定」处理
  const unreadable = Boolean(binding?.bound && !binding.appId)
  // 名称回退链：服务端拿到的名称（拿不到时管理员可在后台手填）→「公众号（脱敏 AppID）」→ 未命名。
  // 个人主体的公众号无法微信认证，getaccountbasicinfo 恒返回 48001，服务端因此常常拿不到名称。
  const accountLabel = binding?.accountName?.trim()
    || (binding?.appId ? `${t('admin.wechat_account_fallback_name', language)}（${binding.appId}）` : '')
    || t('admin.wechat_unnamed', language)

  const loadBinding = async () => {
    setLoading(true)
    try {
      const result = await GetWeChatBinding()
      setBinding(result)
      setErrorText('')
    } catch (err: unknown) {
      // MO 云未开放时服务端会返回「微信公众号绑定暂未开放」，原样展示给用户
      setErrorText(getErrorMessage(err) || t('admin.wechat_status_load_failed', language))
    } finally {
      setLoading(false)
    }
  }

  useCachedPageEffect(() => {
    if (available) {
      void loadBinding()
    } else {
      setBinding(null)
      setErrorText('')
    }
  }, [available, cloudService])

  const handleUnbind = async () => {
    try {
      setSubmitting(true)
      await UnbindWeChatAccount()
      toast.success(t('admin.wechat_unbind_success', language))
      setDeleteDialog(false)
      setErrorText('')
      void loadBinding()
    } catch (err: unknown) {
      toast.error(t('admin.wechat_unbind_failed', language) + ': ' + getErrorMessage(err))
    } finally {
      setSubmitting(false)
    }
  }

  const handleCopyEgressIp = async () => {
    if (!egressIp) return
    try {
      await navigator.clipboard.writeText(egressIp)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      // 剪贴板不可用时用户仍可手动选中复制
    }
  }

  const description = t('admin.wechat_binding_desc', language)

  // 凭据录入在服务端后台，登录/连接前的引导与绑定状态无关，单独短路
  if (!available) {
    return (
      <Section title={t('admin.wechat_binding', language)} description={description}>
        <WeChatNotice text={t(isSiteMode ? 'admin.wechat_connect_first' : 'admin.wechat_login_mo_first', language)} />
      </Section>
    )
  }

  return (
    <Section title={t('admin.wechat_binding', language)} description={description}>
      {loading && !binding ? (
        <div className="flex items-center justify-center py-6">
          <Loader2 size={16} className="animate-spin" />
        </div>
      ) : binding?.bound && !unreadable ? (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-full border bg-muted" style={{ borderColor: 'var(--border)' }}>
                {binding.avatarUrl
                  ? <img src={binding.avatarUrl} alt={binding.accountName || ''} className="size-10 object-cover" />
                  : <WeChatMark />}
              </span>
              <div className="min-w-0">
                <div className="text-[10px] tracking-[0.08em]">
                  <Badge tone="green"><Check size={10} /> {t('admin.wechat_bound', language)}</Badge>
                </div>
                <p className="truncate text-xs font-medium" style={{ color: 'var(--foreground)' }}>
                  {accountLabel}
                </p>
                <p className="mt-0.5 font-mono text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
                  AppID {binding.appId}
                </p>
              </div>
            </div>
            <Button variant="outline" size="sm"
              type="button"
              onClick={() => setDeleteDialog(true)}
              disabled={submitting}
              className={`${btnOutline} shrink-0`}
              style={destructiveOutline}
            >
              <Unlink size={13} />
              {t('admin.wechat_unbind', language)}
            </Button>
          </div>
          {!binding.profileAvailable && (
            <p className="text-[11px] leading-5" style={{ color: 'var(--muted-foreground)' }}>
              {t('admin.wechat_profile_unavailable', language)}
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {unreadable && (
            <div className="flex items-start gap-2 rounded-md border px-3 py-2 text-[11px] leading-5" style={{ borderColor: STATUS_COLORS.amber.fg, color: STATUS_COLORS.amber.fg }}>
              <span className="flex-1">{t('admin.wechat_unreadable', language)}</span>
            </div>
          )}
          {!errorText && <WeChatNotice text={t('admin.wechat_not_bound', language)} />}
        </div>
      )}

      {egressIp && (
        <div className="mt-3 space-y-1.5">
          <div className="flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-[11px]" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--muted)' }}>
            <span style={{ color: 'var(--muted-foreground)' }}>
              {t(binding?.egressIpObserved ? 'admin.wechat_egress_ip_observed' : 'admin.wechat_egress_ip_selfcheck', language)}
            </span>
            <code className="select-all font-mono text-[11px]" style={{ color: 'var(--foreground)' }}>{egressIp}</code>
            <Button variant="ghost" size="xs"
              type="button"
              onClick={() => void handleCopyEgressIp()}
              className="ml-auto flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-secondary"
              style={{ color: 'var(--muted-foreground)' }}
              title={t('admin.wechat_copy_ip', language)}
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
            </Button>
          </div>
          {binding?.egressIpObserved && binding.egressIpObservedAt && (
            <p className="text-[10px]" style={{ color: 'var(--muted-foreground)' }}>
              {t('admin.wechat_egress_observed_at', language)}: {binding.egressIpObservedAt}
            </p>
          )}
          <p className="text-[11px] leading-5" style={{ color: 'var(--muted-foreground)' }}>
            {t('admin.wechat_ip_hint', language)}
          </p>
        </div>
      )}

      <p className="mt-3 text-[11px] leading-5" style={{ color: 'var(--muted-foreground)' }}>
        {t(isSiteMode ? 'admin.wechat_manage_hint' : 'admin.wechat_mo_hint', language)}
      </p>

      {isSiteMode && siteUrl && (
        <Button variant="outline" size="sm"
          type="button"
          onClick={() => void Browser.OpenURL(`${siteUrl}/admin/settings`)}
          className={`${btnOutline} mt-2`}
        >
          <ExternalLink size={13} />
          {t('admin.wechat_manage_in_console', language)}
        </Button>
      )}

      {errorText && (
        <div className="mt-3 flex items-start gap-2 rounded-md border px-3 py-2 text-[11px] leading-5" style={{ borderColor: 'color-mix(in srgb, var(--destructive) 40%, transparent)', color: 'var(--destructive)' }}>
          <span className="flex-1 select-all whitespace-pre-wrap">{errorText}</span>
        </div>
      )}

      <SimpleDeleteDialog
        isOpen={deleteDialog}
        title={t('admin.wechat_unbind', language)}
        message={t('admin.wechat_unbind_confirm', language)}
        onConfirm={handleUnbind}
        onCancel={() => setDeleteDialog(false)}
        t={(key) => t(key, language)}
      />
    </Section>
  )
}