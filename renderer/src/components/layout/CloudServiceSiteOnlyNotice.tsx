import { Cloud, HardDrive, Sparkles } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { useAuth } from '@/contexts/AuthContext'
import { CLOUD_SERVICE_FALLBACK_PATH } from '@/store/cloud-service'
import { useConnectSiteDialog } from '@/store/connect-site-dialog'
import { usePreferences } from '@/store/preferences'

/**
 * 站点未连接（默认后端回落到 MO云）时直接访问自部署站点专属页面的友好落地引导。
 */
export function CloudServiceSiteOnlyNotice() {
  const language = usePreferences((state) => state.language)
  const { isAuthenticated: siteConnected } = useAuth()
  const navigate = useNavigate()
  const openConnectDialog = useConnectSiteDialog((state) => state.openDialog)

  // 两朵云可同时连接：这里只打开连接站点弹窗，不再改任何互斥偏好；连上后
  // 站点优先的默认后端会自动回到自部署，该专属页面随即可用。
  const handleSwitchToSelf = () => {
    if (siteConnected) return
    openConnectDialog()
  }

  return (
    <div className="flex h-full min-h-72 flex-col items-center justify-center gap-4 px-6 text-center">
      <div className="relative">
        <span className="flex size-16 items-center justify-center rounded-2xl bg-secondary/80 text-muted-foreground shadow-xs">
          <Cloud size={30} className="text-accent" />
        </span>
        <span className="absolute -bottom-1 -right-1 flex size-6 items-center justify-center rounded-full bg-card border border-border shadow-xs">
          <Sparkles size={13} className="text-accent" />
        </span>
      </div>

      <div className="max-w-md space-y-1.5">
        <h2 className="text-base font-semibold tracking-tight text-foreground">
          {t('admin.cloud_service_site_only_title', language)}
        </h2>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t('admin.cloud_service_site_only_body', language)}
        </p>
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-center gap-2.5">
        <Button
          type="button"
          variant="secondary"
          onClick={() => navigate(CLOUD_SERVICE_FALLBACK_PATH)}
          className="gap-1.5 text-xs font-medium shadow-xs"
        >
          <Cloud className="size-[14px]" />
          <span>{t('admin.cloud_service_site_only_cloud', language)}</span>
        </Button>

        <Button
          type="button"
          variant="outline"
          onClick={handleSwitchToSelf}
          className="gap-1.5 bg-card text-xs font-medium hover:bg-secondary"
        >
          <HardDrive className="size-[14px] text-muted-foreground" />
          <span>{t('admin.cloud_service_site_only_switch', language)}</span>
        </Button>
      </div>
    </div>
  )
}
