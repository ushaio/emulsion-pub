import { useState } from 'react'
import { Cloud, HardDrive, X } from 'lucide-react'
import { toast } from 'sonner'
import { OfficialAuthForm } from '@/components/auth/OfficialAuthForm'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { useAuth } from '@/contexts/AuthContext'
import { useOfficialAuth } from '@/contexts/OfficialAuthContext'
import { t } from '@/lib/i18n'
import { useCloudService, type CloudService } from '@/store/cloud-service'
import { useConnectSiteDialog } from '@/store/connect-site-dialog'
import { usePreferences } from '@/store/preferences'

export interface CloudServiceSwitchProps {
  collapsed?: boolean
  className?: string
  onClose?: () => void
}

/**
 * 云服务开关：自部署站点 / MO云。
 *
 * 它决定「云端」这一类入口（资源库云端、上传）用哪一个后端。两朵云各有前提，
 * 缺失时的处理对称：
 * - MO云 走官网的 /api/cloud/*，前提是官方账号已登录 —— 应用本身已有「必须先登录
 *   官方账号」的门禁，这里再兜一层：真遇上会话过期（运行中才失效）时弹出官方登录
 *   表单，而不是把用户丢在一个取不到 token 的云空间里；
 * - 自部署站点走站点代理，前提是站点会话 —— 没有会话时就地打开连接站点弹窗，
 *   而不是把开关点亮到一个不存在的后端上。
 *
 * 高亮的是 store 里的**有效云服务**（偏好 ∧ 可用性）：断开站点后偏好仍是「自部署」，
 * 但开关显示的是 MO云，与路由和资源库一致。
 */
export function CloudServiceSwitch({ collapsed, className, onClose }: CloudServiceSwitchProps = {}) {
  const language = usePreferences((state) => state.language)
  const service = useCloudService((state) => state.service)
  const setService = useCloudService((state) => state.setService)
  const openConnectDialog = useConnectSiteDialog((state) => state.openDialog)
  const { isAuthenticated: siteConnected } = useAuth()
  const { isAuthenticated } = useOfficialAuth()
  const [loginOpen, setLoginOpen] = useState(false)

  const options = [
    {
      value: 'self' as const,
      label: t('admin.cloud_service_self', language),
      icon: HardDrive,
    },
    {
      value: 'mo' as const,
      label: t('admin.cloud_service_mo', language),
      icon: Cloud,
    },
  ]

  const apply = async (next: CloudService) => {
    const applied = await setService(next)
    if (!applied) {
      // 数据层拒绝了切换（没有可用的官方会话）：改走登录，登录成功再切。
      setLoginOpen(true)
      return
    }
    toast.success(
      t(
        next === 'mo' ? 'admin.cloud_service_switched_mo' : 'admin.cloud_service_switched_self',
        language,
      ),
    )
  }

  const handleChange = (next: CloudService) => {
    if (next === service) return
    if (next === 'mo' && !isAuthenticated) {
      setLoginOpen(true)
      return
    }
    if (next === 'self' && !siteConnected) {
      // 没有站点会话，「自部署」不是一个可用的后端：就地打开连接站点弹窗，
      // 而不是把用户从侧栏上下文里拽去 /connect 页面。
      // 偏好先记下来（setService 只改偏好、有效值仍兜在 MO云），站点接回来后
      // 有效云服务会自动回到自部署。
      void setService('self')
      onClose?.()
      toast.info(t('admin.cloud_service_connect_site_hint', language))
      openConnectDialog()
      return
    }
    void apply(next)
  }

  const handleLoginSuccess = () => {
    setLoginOpen(false)
    void apply('mo')
  }

  if (collapsed) {
    return (
      <div className="flex flex-col items-center gap-1 px-1">
        {options.map(({ value, label, icon: Icon }) => {
          const active = value === service
          return (
            <Button
              key={value}
              type="button"
              variant={active ? 'secondary' : 'ghost'}
              size="icon"
              onClick={() => handleChange(value)}
              className={cn(
                'relative',
                active ? 'text-accent-foreground shadow-xs' : 'text-muted-foreground',
              )}
              title={`${t('admin.cloud_service', language)}: ${label}`}
              aria-label={label}
              aria-pressed={active}
              data-cloud-service={value}
            >
              <Icon className="size-[14px]" />
              {active && (
                <span
                  aria-hidden
                  className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-primary"
                />
              )}
            </Button>
          )
        })}
      </div>
    )
  }

  return (
    <>
      <div className={`flex flex-col gap-2 ${className ?? ''}`}>
        <div className="flex items-center justify-between px-0.5">
          <div className="flex items-center gap-1.5">
            <Cloud
              size={14}
              className={service === 'mo' ? 'text-emerald-500' : 'text-muted-foreground'}
            />
            <span className="text-xs font-semibold text-foreground">
              {t('admin.cloud_service', language)}
            </span>
          </div>
          {onClose && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={onClose}
              className="text-muted-foreground/70"
              aria-label={t('common.close', language)}
            >
              <X />
            </Button>
          )}
        </div>

        <SegmentedTabs
          size="sm"
          semantic="radio"
          ariaLabel={t('admin.cloud_service_switch_aria', language)}
          value={service}
          onChange={handleChange}
          options={options.map(({ value, label, icon }) => ({ value, label, icon }))}
          itemAttributes={(value) => ({ 'data-cloud-service': value })}
        />
      </div>

      {/* Dialog 自带 portal 到 body：遮罩不再被侧栏（position:relative + z-index:0）的层叠
          上下文夹住（原先为此手写的 createPortal 已删除），Escape / 遮罩点击 / 焦点陷阱也由它接管。 */}
      <Dialog
        open={loginOpen}
        onOpenChange={(next) => {
          if (!next) setLoginOpen(false)
        }}
      >
        <DialogContent className="desktop-dialog-surface sm:max-w-sm gap-0 p-5">
          <DialogTitle className="pr-8 text-sm font-semibold tracking-tight text-popover-foreground">
            {t('admin.cloud_service_login_title', language)}
          </DialogTitle>
          <DialogDescription className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
            {t('admin.cloud_service_login_subtitle', language)}
          </DialogDescription>
          <div className="mt-4">
            <OfficialAuthForm onSuccess={handleLoginSuccess} />
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
