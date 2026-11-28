import { ScrollArea } from '@/components/ui/scroll-area'
import { useMemo } from 'react'
import { Globe, Moon, Sun } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { OfficialAuthForm } from '@/components/auth/OfficialAuthForm'
import { AuthBrandPanel } from '@/components/layout/AuthBrandPanel'
import { Button } from '@/components/ui/button'
import { usePreferences } from '@/store/preferences'
import { t } from '@/lib/i18n'
import { useTheme } from '@/contexts/ThemeContext'
import { SlideUp } from '@/lib/ui/motion-presets'

export function LoginPage() {
  const { resolvedTheme } = useTheme()
  const { language, setTheme, setLanguage } = usePreferences()
  const navigate = useNavigate()

  const copy = useMemo(() => ({
    headingLogin: t('admin.official_heading', language),
  }), [language])

  const toggleTheme = () => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')
  const toggleLanguage = () => setLanguage(language === 'zh' ? 'en' : 'zh')

  return (
    <div className="flex h-full w-full overflow-hidden bg-background text-foreground">
      <AuthBrandPanel language={language} />

      {/* 表单面板 */}
      <ScrollArea className="relative min-w-0 flex-1" contentClassName="flex items-center justify-center px-6 py-12" as="main">
        {/* 顶部快捷操作 */}
        <div className="absolute right-5 top-5 flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            onClick={toggleLanguage}
            className="h-9 gap-1.5 rounded-lg px-2.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="Switch language"
          >
            <Globe className="size-3.5" />
            {language === 'zh' ? 'EN' : '中文'}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={toggleTheme}
            className="rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="Toggle theme"
          >
            {resolvedTheme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
          </Button>
        </div>

        <SlideUp className="w-full max-w-sm">
          {/* 移动端/窄窗口的品牌头部 */}
          <div className="mb-8 flex flex-col items-center text-center lg:hidden">
            <div
              className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl font-serif text-xl font-bold"
              style={{ backgroundColor: 'var(--primary)', color: 'var(--primary-foreground)' }}
            >
              E
            </div>
            <h1 className="font-serif text-2xl font-medium tracking-tight">Emulsion</h1>
          </div>

          {/* 宽屏标题 */}
          <div className="mb-8 hidden lg:block">
            <h1 className="font-serif text-3xl font-light tracking-tight">
              {copy.headingLogin}
            </h1>
          </div>

          {/* 账号登录后先进连接站点页，不再直接进应用：首页是用户能在「设置 · 菜单栏」里
              收起的入口，不能拿它当登录落点；站点已连好时连接页会给出「进入应用」。 */}
          <OfficialAuthForm onSuccess={() => navigate('/connect', { replace: true })} />
        </SlideUp>
      </ScrollArea>
    </div>
  )
}
