import { ScrollArea } from '@/components/ui/scroll-area'
import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowLeft, Check, Globe, Moon, Sun, TriangleAlert, Unplug } from 'lucide-react'
import { WebConnectPanel } from '@/components/auth/WebConnectPanel'
import { AuthBrandPanel } from '@/components/layout/AuthBrandPanel'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/contexts/AuthContext'
import { useOfficialAuth } from '@/contexts/OfficialAuthContext'
import { AUTH_ERROR_MESSAGE_KEY } from '@/lib/session/auth-errors'
import { usePreferences } from '@/store/preferences'
import { t } from '@/lib/i18n'
import { useTheme } from '@/contexts/ThemeContext'
import {DisconnectSite} from '@/../bindings/mo-gallery-desktop/app'

/**
 * 站点连接/重连页：官方登录后可随时连接自建 web 站点；
 * web 会话失效时 AuthContext 会引导到这里重新连接。
 * 与登录页共用品牌面板布局，连接是可选步骤，可随时跳过。
 */
export function ConnectPage() {
  const { resolvedTheme } = useTheme()
  const { language, setTheme, setLanguage } = usePreferences()
  const navigate = useNavigate()
  const { isAuthenticated, user, logout } = useAuth()
  const { logout: officialLogout } = useOfficialAuth()
  const [authNotice] = useState(() => {
    const message = sessionStorage.getItem(AUTH_ERROR_MESSAGE_KEY) || ''
    sessionStorage.removeItem(AUTH_ERROR_MESSAGE_KEY)
    return message
  })

  const copy = useMemo(() => ({
    eyebrow: t('admin.connect_site', language),
    heading: t('admin.connect_heading', language),
    subtitle: t('admin.connect_subtitle', language),
    connected: t('admin.site_connected', language),
    disconnect: t('admin.disconnect_site', language),
    skip: t('admin.connect_skip', language),
    enter: t('admin.connect_enter', language),
    backToLogin: t('admin.connect_back_login', language),
  }), [language])

  const handleDisconnect = async () => {
    await DisconnectSite().catch(() => undefined)
    logout()
  }

  // 返回登录页：退出官方账号，「未登录官方账号」门禁随即把路由送回 /login。
  const handleBackToLogin = () => {
    logout()
    void officialLogout()
    navigate('/login', { replace: true })
  }

  // 落点由 App 的 / 路由决定：已连接站点 → /home，未连接 → 本地资源库
  const skip = () => navigate('/', { replace: true })

  const toggleTheme = () => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')
  const toggleLanguage = () => setLanguage(language === 'zh' ? 'en' : 'zh')

  return (
    <div className="flex h-full w-full overflow-hidden bg-background text-foreground">
      <AuthBrandPanel language={language} />

      {/* 表单面板 */}
      <ScrollArea className="relative min-w-0 flex-1" contentClassName="flex items-center justify-center px-6 py-12" as="main">
        {/* 返回登录：本面板左上角 */}
        <Button
          type="button"
          variant="ghost"
          onClick={handleBackToLogin}
          className="absolute left-5 top-16 h-9 gap-1.5 rounded-lg px-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <ArrowLeft className="size-3.5" />
          <span className="align-middle">{copy.backToLogin}</span>
        </Button>

        {/* 顶部快捷操作 */}
        <div className="absolute right-5 top-5 flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            onClick={toggleLanguage}
            className="h-9 gap-1.5 rounded-lg px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            aria-label="Switch language"
          >
            <Globe className="size-3.5" />
            {language === 'zh' ? 'EN' : '中文'}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-lg"
            onClick={toggleTheme}
            className="rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            aria-label="Toggle theme"
          >
            {resolvedTheme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </Button>
        </div>

        <div className="w-full max-w-sm">
          {/* 移动端/窄窗口的品牌头部 */}
          <div className="mb-8 flex flex-col items-center text-center lg:hidden">
            <div
              className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl font-serif text-xl font-bold"
              style={{ backgroundColor: 'var(--primary)', color: 'var(--primary-foreground)' }}
            >
              E
            </div>
            <h1 className="font-serif text-2xl font-medium tracking-tight">Emulsion</h1>
            <p className="mt-1 text-xs text-muted-foreground">{copy.subtitle}</p>
          </div>

          {/* 宽屏标题 */}
          <div className="mb-8 hidden lg:block">
            <p className="text-[10px] font-medium uppercase tracking-[0.3em] text-muted-foreground">
              {copy.eyebrow}
            </p>
            <h1 className="mt-2 font-serif text-3xl font-light tracking-tight">
              {copy.heading}
            </h1>
            <p className="mt-1.5 text-xs text-muted-foreground">
              {copy.subtitle}
            </p>
          </div>

          {authNotice && (
            <div
              role="alert"
              className="mb-6 flex items-start gap-2 rounded-lg border px-4 py-3 text-sm"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--warning, #d97706) 10%, transparent)',
                borderColor: 'color-mix(in srgb, var(--warning, #d97706) 35%, transparent)',
              }}
            >
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--warning, #d97706)' }} />
              <span>{authNotice}</span>
            </div>
          )}

          {isAuthenticated ? (
            <div className="space-y-5">
              <div className="flex flex-col items-start gap-3 rounded-lg border border-border bg-card px-4 py-3.5">
                <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                  <Check className="h-4 w-4 text-primary" />
                  {copy.connected}
                </div>
                {user?.username && <p className="text-xs text-muted-foreground">{user.username}</p>}
              </div>
              <div className="flex items-center justify-between gap-2">
                <Button
                  type="button"
                  onClick={skip}
                  className="h-10 rounded-lg px-5 text-xs font-medium hover:bg-primary/90"
                >
                  {copy.enter}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void handleDisconnect()}
                  className="h-10 gap-1.5 rounded-lg border-destructive/40 px-4 text-xs font-medium text-destructive hover:bg-destructive/5 hover:text-destructive"
                >
                  <Unplug className="size-3.5" />
                  {copy.disconnect}
                </Button>
              </div>
            </div>
          ) : (
            <>
              <WebConnectPanel onConnected={skip} />
              <Button
                type="button"
                variant="ghost"
                onClick={skip}
                className="mt-5 w-full text-center text-xs font-medium text-muted-foreground transition-colors hover:bg-transparent hover:text-foreground"
              >
                {copy.skip}
              </Button>
            </>
          )}
        </div>
      </ScrollArea>
    </div>
  )
}
