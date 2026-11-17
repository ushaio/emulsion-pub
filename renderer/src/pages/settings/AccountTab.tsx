// 系统设置 · 账户（官方账号 + 站点连接 + Linux DO 绑定）

import { useState } from 'react'
import { toast } from 'sonner'
import { useNavigate } from 'react-router-dom'
import { useCachedPageEffect } from '@/hooks/useCachedPageEffect'
import { usePreferences } from '@/store/preferences'
import { t } from '@/lib/i18n'
import { topLayerZClass } from '@/lib/ui/overlay-layers'
import { SimpleDeleteDialog } from '@/components/admin/SimpleDeleteDialog'
import { Button } from '@/components/ui/button'
import { WebConnectPanel } from '@/components/auth/WebConnectPanel'
import { useOfficialAuth } from '@/contexts/OfficialAuthContext'
import { useAuth } from '@/contexts/AuthContext'
import {GetLinuxDoAuthUrl, GetLinuxDoBinding, IsLinuxDoEnabled, UnbindLinuxDoAccount, DisconnectSite} from '@/../bindings/mo-gallery-desktop/app'
import { WeChatBindingSection } from './WeChatBindingSection'
import type * as services from '@/types/service-models'
import {
  Loader2,
  User,
  Check,
  Unlink,
  Link,
  LogOut,
  Unplug,
} from 'lucide-react'
import { getErrorMessage, Badge, Section } from './shared'
// ─── Tab 5: 账户 ────────────

// 账户身份行：左侧头像 + 状态标签 / 名称（+ 附加信息），右侧留给操作按钮
function AccountIdentity({ avatar, label, name, meta }: {
  avatar?: React.ReactNode
  label: React.ReactNode
  name: string
  meta?: React.ReactNode
}) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-full border bg-muted" style={{ borderColor: 'var(--border)' }}>
        {avatar ?? <User size={16} style={{ color: 'var(--muted-foreground)' }} />}
      </span>
      <div className="min-w-0">
        <div className="text-[10px] tracking-[0.08em]" style={{ color: 'var(--muted-foreground)' }}>{label}</div>
        <p className="truncate text-xs font-medium" style={{ color: 'var(--foreground)' }}>{name}</p>
        {meta && <p className="mt-0.5 font-mono text-[10px]" style={{ color: 'var(--muted-foreground)' }}>{meta}</p>}
      </div>
    </div>
  )
}

// Linux DO 品牌标识
function LinuxDoMark({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="#f8d568" aria-hidden="true">
      <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 17.93c-3.95-.49-7-3.85-7-7.93 0-.62.08-1.21.21-1.79L9 15v1c0 1.1.9 2 2 2v1.93zm6.9-2.54c-.26-.81-1-1.39-1.9-1.39h-1v-3c0-.55-.45-1-1-1H8v-2h2c.55 0 1-.45 1-1V7h2c1.1 0 2-.9 2-2v-.41c2.93 1.19 5 4.06 5 7.41 0 2.08-.8 3.97-2.1 5.39z"/>
    </svg>
  )
}

// 危险操作的描边按钮配色（与设置页其他危险操作一致）
const destructiveOutline = {
  borderColor: 'color-mix(in srgb, var(--destructive) 40%, transparent)',
  color: 'var(--destructive)',
}

export function AccountTab() {
  const { language } = usePreferences()
  const navigate = useNavigate()
  const { user: officialUser, logout: officialLogout } = useOfficialAuth()
  const { isAuthenticated: siteConnected, user: siteUser, logout: siteLogout } = useAuth()
  const [linuxDoEnabled, setLinuxDoEnabled] = useState(false)
  const [linuxDoBinding, setLinuxDoBinding] = useState<services.LinuxDoBindingDTO | null>(null)
  const [linuxDoLoading, setLinuxDoLoading] = useState(false)
  const [linuxDoBindLoading, setLinuxDoBindLoading] = useState(false)
  const [deleteDialog, setDeleteDialog] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)
  const [logoutDialog, setLogoutDialog] = useState(false)
  const [disconnectDialog, setDisconnectDialog] = useState(false)

  // 退出登录 / 断开连接都改成先弹确认：两者都会让账号或站点连接立即失效，过去点一下就执行，
  // 误触代价高。确认弹窗复用设置页统一的 SimpleDeleteDialog（与本 Tab 的「Linux DO 解绑」
  // 同一个组件、同一套观感）。
  const handleOfficialLogout = async () => {
    await officialLogout()
    setLogoutDialog(false)
    navigate('/login', { replace: true })
  }

  const handleDisconnectSite = async () => {
    try {
      setDisconnecting(true)
      await DisconnectSite()
      siteLogout()
      toast.success(t('admin.disconnect_site', language))
    } catch (err: unknown) {
      toast.error(getErrorMessage(err))
    } finally {
      setDisconnecting(false)
      setDisconnectDialog(false)
    }
  }

  const loadLinuxDoStatus = async () => {
    setLinuxDoLoading(true)
    try {
      const enabled = await IsLinuxDoEnabled()
      setLinuxDoEnabled(enabled)
      if (enabled) {
        const binding = await GetLinuxDoBinding()
        setLinuxDoBinding(binding)
      } else {
        setLinuxDoBinding(null)
      }
    } catch (err: unknown) {
      toast.error(t('admin.linuxdo_status_load_failed', language) + ': ' + getErrorMessage(err))
    } finally {
      setLinuxDoLoading(false)
    }
  }

  useCachedPageEffect(() => { void loadLinuxDoStatus() }, [])

  const handleLinuxDoBind = async () => {
    try {
      setLinuxDoBindLoading(true)
      const result = await GetLinuxDoAuthUrl()
      if (!result) throw new Error(t('admin.linuxdo_no_auth_info', language))
      const { url, state } = result
      // 保存 state 和当前路径到 sessionStorage
      sessionStorage.setItem('linuxdo_oauth_state', state)
      sessionStorage.setItem('linuxdo_redirect', window.location.pathname)
      // 跳转到 Linux DO 授权页
      window.location.href = url
    } catch (err: unknown) {
      toast.error(t('admin.linuxdo_auth_url_failed', language) + ': ' + getErrorMessage(err))
      setLinuxDoBindLoading(false)
    }
  }

  const handleLinuxDoUnbind = async () => {
    try {
      await UnbindLinuxDoAccount()
      toast.success(t('admin.linuxdo_unbind_success', language))
      setDeleteDialog(false)
      loadLinuxDoStatus()
    } catch (err: unknown) {
      toast.error(t('admin.linuxdo_unbind_failed', language) + ': ' + getErrorMessage(err))
    }
  }

  return (
    <div className="space-y-6">
      <Section title={t('admin.official_account', language)}>
        {officialUser ? (
          <div className="flex items-center justify-between gap-3">
            <AccountIdentity
              label={t('admin.official_logged_in_as', language)}
              name={officialUser.username}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setLogoutDialog(true)}
              className="shrink-0"
            >
              <LogOut size={13} />
              {t('admin.official_logout', language)}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 rounded-md border border-dashed px-4 py-8 text-center" style={{ borderColor: 'var(--border)' }}>
            <span className="flex size-10 items-center justify-center rounded-full" style={{ backgroundColor: 'var(--muted)' }}>
              <User size={18} style={{ color: 'var(--muted-foreground)' }} />
            </span>
            <p className="text-xs font-medium">{t('admin.official_not_signed_in', language)}</p>
            <p className="max-w-sm text-[11px] leading-5" style={{ color: 'var(--muted-foreground)' }}>
              {t('admin.login_footer', language)}
            </p>
          </div>
        )}
      </Section>

      <Section
        title={t('admin.connect_site', language)}
        description={t('admin.local_features_note', language)}
      >
        {siteConnected ? (
          <div className="flex items-center justify-between gap-3">
            <AccountIdentity
              label={t('admin.site_connected', language)}
              name={siteUser?.username || '—'}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setDisconnectDialog(true)}
              disabled={disconnecting}
              className="shrink-0"
              style={destructiveOutline}
            >
              {disconnecting ? <Loader2 size={13} className="animate-spin" /> : <Unplug size={13} />}
              {t('admin.disconnect_site', language)}
            </Button>
          </div>
        ) : (
          <WebConnectPanel onConnected={() => toast.success(t('admin.connect_success', language))} />
        )}
      </Section>

      {/* Linux DO 绑定：仅在部署侧配置了 OAuth（IsLinuxDoEnabled）时才显示，未配置时整块隐藏 */}
      {linuxDoEnabled && (
        <Section
          title={t('admin.linuxdo_binding', language)}
          description={t('admin.linuxdo_binding_desc', language)}
        >
          {linuxDoLoading ? (
            <div className="flex items-center justify-center py-6">
              <Loader2 size={16} className="animate-spin" />
            </div>
          ) : linuxDoBinding ? (
            <div className="flex items-center justify-between gap-3">
              <AccountIdentity
                avatar={linuxDoBinding.avatarUrl
                  ? <img src={linuxDoBinding.avatarUrl} alt={linuxDoBinding.username || ''} className="size-10 object-cover" />
                  : <LinuxDoMark />}
                label={<Badge tone="green"><Check size={10} /> {t('admin.linuxdo_bound', language)}</Badge>}
                name={linuxDoBinding.username || '—'}
                meta={linuxDoBinding.trustLevel !== null ? `Trust Level ${linuxDoBinding.trustLevel}` : undefined}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setDeleteDialog(true)}
                disabled={linuxDoBindLoading}
                className="shrink-0"
                style={destructiveOutline}
              >
                {linuxDoBindLoading ? <Loader2 size={13} className="animate-spin" /> : <Unlink size={13} />}
                {t('admin.linuxdo_unbind', language)}
              </Button>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-2 rounded-md border border-dashed px-4 py-9 text-center" style={{ borderColor: 'var(--border)' }}>
              <LinuxDoMark size={22} />
              <p className="text-xs font-medium">{t('admin.linuxdo_not_bound', language)}</p>
              <p className="max-w-sm text-[11px] leading-5" style={{ color: 'var(--muted-foreground)' }}>
                {t('admin.linuxdo_bind_hint', language)}
              </p>
              <Button
                type="button"
                variant="default"
                size="sm"
                onClick={handleLinuxDoBind}
                disabled={linuxDoBindLoading}
                className="mt-1 font-semibold"
                style={{ backgroundColor: '#f8d568', color: '#1a1a1a' }}
              >
                {linuxDoBindLoading ? <Loader2 size={13} className="animate-spin" /> : <Link size={13} />}
                {t('admin.linuxdo_bind', language)}
              </Button>
            </div>
          )}
        </Section>
      )}

      {/* 微信公众号绑定：仅自部署站点模式开放，MO 云模式下只做引导 */}
      <WeChatBindingSection />

      <SimpleDeleteDialog
        isOpen={deleteDialog}
        title={t('admin.linuxdo_unbind', language)}
        message={t('admin.linuxdo_unbind_confirm', language)}
        onConfirm={handleLinuxDoUnbind}
        onCancel={() => setDeleteDialog(false)}
        t={(key) => t(key, language)}
      />

      {/* 退出官方账号 / 断开站点连接：与上方「Linux DO 解绑」共用 SimpleDeleteDialog，
          确认观感与设置页其他栏位一致。两者都走默认的 destructive 档，与侧栏的退出确认
          （红色主按钮）保持同一语义。退出确认额外抬到顶层档，理由同侧栏：它必须始终可见。 */}
      <SimpleDeleteDialog
        isOpen={logoutDialog}
        zClassName={topLayerZClass}
        title={t('admin.logout_confirm_title', language)}
        message={t('admin.official_logout_confirm', language)}
        confirmLabel={t('admin.official_logout', language)}
        onConfirm={handleOfficialLogout}
        onCancel={() => setLogoutDialog(false)}
        t={(key) => t(key, language)}
      />

      <SimpleDeleteDialog
        isOpen={disconnectDialog}
        title={t('admin.disconnect_site', language)}
        message={t('admin.disconnect_site_confirm', language)}
        confirmLabel={t('admin.disconnect_site', language)}
        onConfirm={handleDisconnectSite}
        onCancel={() => setDisconnectDialog(false)}
        t={(key) => t(key, language)}
      />
    </div>
  )
}
