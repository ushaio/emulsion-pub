import { useState } from 'react'
import { Cloud, HardDrive, Loader2, Unplug } from 'lucide-react'
import { toast } from 'sonner'
import { DisconnectSite } from '@/../bindings/mo-gallery-desktop/app'
import { OfficialAuthForm } from '@/components/auth/OfficialAuthForm'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useAuth } from '@/contexts/AuthContext'
import { useOfficialAuth } from '@/contexts/OfficialAuthContext'
import { t } from '@/lib/i18n'
import { topLayerZClass } from '@/lib/ui/overlay-layers'
import { useConnectSiteDialog } from '@/store/connect-site-dialog'
import { usePreferences } from '@/store/preferences'
import { useDesktopSiteIdentity } from './useDesktopSiteIdentity'

/**
 * 云服务连接面板：自部署站点与 MO云 各自独立连接、可以同时在线，不再做互斥切换。
 *
 * - 自部署：以站点会话为准（AuthContext）。未连接时点「连接」就地打开连接站点弹窗，
 *   连接过程在弹窗内完成，这里只负责入口；
 * - MO云：以官方账号会话为准（OfficialAuthContext）。应用门禁要求官方账号登录，
 *   因此通常恒为已连接；会话失效需要重新登录时就地弹出官方登录表单。
 *
 * 两行共用同一个容器、只在中缝画一条发丝线：连接态是「事实展示」，不是二选一。
 */
export function CloudServiceConnections({ onClose }: { onClose?: () => void } = {}) {
  const language = usePreferences((state) => state.language)
  const { isAuthenticated: siteConnected, logout: siteLogout } = useAuth()
  const { user: officialUser, isAuthenticated: officialSignedIn } = useOfficialAuth()
  const openConnectDialog = useConnectSiteDialog((state) => state.openDialog)
  const { siteUrl, siteBaseUrl } = useDesktopSiteIdentity(siteConnected)
  const [loginOpen, setLoginOpen] = useState(false)
  const [disconnectOpen, setDisconnectOpen] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)

  const connectedLabel = t('admin.cloud_service_connected', language)
  const disconnectLabel = t('admin.disconnect_site', language)

  const handleDisconnectSite = async () => {
    if (disconnecting) return
    setDisconnecting(true)
    try {
      await DisconnectSite()
      siteLogout()
      setDisconnectOpen(false)
      toast.success(t('admin.disconnect_site', language))
    } catch (error: unknown) {
      toast.error(
        error instanceof Error && error.message ? error.message : t('common.error', language),
      )
    } finally {
      setDisconnecting(false)
    }
  }

  const rows = [
    {
      key: 'self' as const,
      icon: HardDrive,
      title: t('admin.cloud_service_self', language),
      connected: siteConnected,
      subtitle: siteConnected
        ? siteBaseUrl || siteUrl || connectedLabel
        : t('admin.cloud_service_self_disconnected_hint', language),
      actionLabel: t('admin.cloud_service_connect_action', language),
      onAction: () => {
        onClose?.()
        openConnectDialog()
      },
    },
    {
      key: 'mo' as const,
      icon: Cloud,
      title: t('admin.cloud_service_mo', language),
      connected: officialSignedIn,
      subtitle: officialSignedIn
        ? officialUser?.username
          ? `@${officialUser.username}`
          : connectedLabel
        : t('admin.cloud_service_mo_disconnected_hint', language),
      actionLabel: t('admin.cloud_service_login_action', language),
      onAction: () => setLoginOpen(true),
    },
  ]

  return (
    <>
      <div className="divide-y divide-border/60 overflow-hidden rounded-[12px] border border-border/70 bg-[color-mix(in_srgb,var(--foreground)_2%,transparent)]">
        {rows.map(({ key, icon: Icon, title, connected, subtitle, actionLabel, onAction }) => (
          <div key={key} data-cloud-service={key} className="flex items-center gap-2.5 px-2.5 py-2">
            <span
              aria-hidden
              className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-secondary text-muted-foreground"
            >
              <Icon className="size-3.5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-medium leading-tight text-foreground">
                {title}
              </div>
              <div
                className="mt-0.5 truncate text-[11px] leading-tight text-muted-foreground"
                title={subtitle}
              >
                {subtitle}
              </div>
            </div>
            {connected ? (
              key === 'self' ? (
                <button
                  type="button"
                  onClick={() => setDisconnectOpen(true)}
                  title={disconnectLabel}
                  aria-label={disconnectLabel}
                  className="group/disconnect -mr-1 inline-flex shrink-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  <span className="flex size-3 shrink-0 items-center justify-center">
                    <span
                      aria-hidden
                      className="size-1.5 rounded-full bg-emerald-500 transition-colors group-hover/disconnect:hidden group-focus-visible/disconnect:hidden"
                    />
                    <Unplug
                      aria-hidden
                      className="hidden size-3 group-hover/disconnect:block group-focus-visible/disconnect:block"
                    />
                  </span>
                  {connectedLabel}
                </button>
              ) : (
                <span className="-mr-1 inline-flex shrink-0 items-center gap-1.5 px-1.5 py-1 text-[11px] font-medium text-muted-foreground">
                  <span className="flex size-3 shrink-0 items-center justify-center">
                    <span aria-hidden className="size-1.5 rounded-full bg-emerald-500" />
                  </span>
                  {connectedLabel}
                </span>
              )
            ) : (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={onAction}
                className="h-6 shrink-0 px-2 text-[11px] text-foreground"
              >
                {actionLabel}
              </Button>
            )}
          </div>
        ))}
      </div>

      {/* MO 账号会话失效时就地补一次登录；登录成功后 MO云 自动可用（不再需要切换）。 */}
      <Dialog
        open={loginOpen}
        onOpenChange={(next) => {
          if (!next) setLoginOpen(false)
        }}
      >
        <DialogContent data-user-preferences-portal="" className="desktop-dialog-surface sm:max-w-sm gap-0 p-5">
          <DialogTitle className="pr-8 text-popover-foreground">
            {t('admin.cloud_service_login_title', language)}
          </DialogTitle>
          <DialogDescription className="mt-1.5 text-muted-foreground">
            {t('admin.cloud_service_login_subtitle', language)}
          </DialogDescription>
          <div className="mt-4">
            <OfficialAuthForm onSuccess={() => setLoginOpen(false)} />
          </div>
        </DialogContent>
      </Dialog>

      {/* 断开站点确认：点「已连接」旁的断开图标后弹出，确认后才真正清除站点会话。 */}
      <AlertDialog
        open={disconnectOpen}
        onOpenChange={(next) => {
          if (!next && !disconnecting) setDisconnectOpen(false)
        }}
      >
        <AlertDialogContent
          data-user-preferences-portal=""
          overlayClassName={topLayerZClass}
          className={`desktop-dialog-surface sm:max-w-sm ${topLayerZClass}`}
        >
          <AlertDialogHeader icon={Unplug} tone="destructive">
            <AlertDialogTitle style={{ color: 'var(--popover-foreground)' }}>
              {disconnectLabel}
            </AlertDialogTitle>
            <AlertDialogDescription style={{ color: 'var(--muted-foreground)' }}>
              {t('admin.disconnect_site_confirm', language)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel size="sm" className="text-xs" disabled={disconnecting}>
              {t('common.cancel', language)}
            </AlertDialogCancel>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={disconnecting}
              onClick={() => void handleDisconnectSite()}
              className="gap-1.5 text-xs"
            >
              {disconnecting && <Loader2 className="size-3.5 animate-spin" />}
              {disconnectLabel}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}