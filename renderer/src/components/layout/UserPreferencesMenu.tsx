import { useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { Cloud, Globe, Monitor, Moon, Sun, SunMoon, X } from 'lucide-react'

import { t } from '@/lib/i18n'
import { useOfficialAuth } from '@/contexts/OfficialAuthContext'
import { usePreferences } from '@/store/preferences'
import { Button } from '@/components/ui/button'
import { PillSegmented } from '@/components/ui/pill-segmented'
import { CloudServiceConnections } from './CloudServiceConnections'

/**
 * 官方账号头像与「云服务 / 外观 / 语言」浮窗的共用实现。
 *
 * 同一套部件被两处使用：侧栏左下角（主窗口）与独立窗口标题栏的应用名右侧
 * （menu 页第二窗口，见 Go 侧 app_menu_window.go）。两处的头像长相、点击后的
 * 浮窗内容与开合行为都读这里，避免各写一份后走形——独立窗口没有侧栏，若不共用，
 * 那一份就只能靠复制粘贴维持。
 */

export const themeOptions = [
  { value: 'light' as const, label: 'common.light', icon: Sun },
  { value: 'dark' as const, label: 'common.dark', icon: Moon },
  { value: 'system' as const, label: 'common.system', icon: Monitor },
]

export const languageOptions = [
  { value: 'zh' as const, label: '中文' },
  { value: 'en' as const, label: 'English' },
]

/**
 * 浮窗的开合状态与收起规则（点外部 / 按 Escape）。根节点要挂到调用方的容器上：
 * 浮窗与触发按钮同在容器内，点击容器内部不算「点外部」。
 */
export function useUserMenuPopover() {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)

  const close = useCallback(() => setOpen(false), [])
  const toggle = useCallback(() => setOpen((prev) => !prev), [])

  useEffect(() => {
    if (!open) return
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target
      if (!(target instanceof Node)) return
      if (rootRef.current?.contains(target)) return
      // 浮窗里再弹出的门户对话框（登录 / 断开确认）被 portal 到 body，不在 root 内；
      // 点击它们的内容不应把底下的偏好浮窗一起收掉。
      if (target instanceof Element && target.closest('[data-user-preferences-portal]')) return
      setOpen(false)
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // 子对话框打开时 Escape 由它自己处理，不连带收起浮窗。
      if (document.querySelector('[data-user-preferences-portal]')) return
      setOpen(false)
    }
    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  return { open, toggle, close, rootRef }
}

/**
 * 头像圆片：官方账号首字母 + 右下角云服务状态点。尺寸由调用方决定（侧栏展开 28 /
 * 侧栏收起 32 / 标题栏 24），圆片自身只负责长相，按钮语义留在调用方——侧栏收起时
 * 整个按钮就是这颗圆片，展开时它旁边还有用户名与折叠箭头。
 */
export function UserAvatar({ size = 28 }: { size?: number }) {
  const { user, isAuthenticated: officialSignedIn } = useOfficialAuth()

  return (
    <div
      className="relative flex shrink-0 items-center justify-center rounded-full text-xs font-medium"
      style={{
        width: size,
        height: size,
        backgroundColor: 'var(--secondary)',
        color: 'var(--secondary-foreground)',
      }}
    >
      {user?.username?.[0]?.toUpperCase() || 'A'}
      <span
        aria-hidden
        className={`absolute -bottom-0.5 -right-0.5 rounded-full border-2 border-[var(--card)] ${
          size >= 32 ? 'size-2.5' : 'size-2'
        } ${officialSignedIn ? 'bg-emerald-500' : 'bg-muted-foreground/40'}`}
      />
    </div>
  )
}

/**
 * 偏好浮窗里的单个分组：浅色小标签 + 控件。标签只做定位，不抢控件的视觉重心，
 * 所以用弱化的灰与 11px 字号，图标也跟着压暗。
 */
function PreferenceSection({
  icon: Icon,
  label,
  children,
}: {
  icon: ComponentType<{ className?: string }>
  label: string
  children: ReactNode
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-1.5 px-0.5">
        <Icon className="size-3.5 shrink-0 text-muted-foreground/70" />
        <span className="text-xs font-medium leading-none tracking-wide text-muted-foreground">
          {label}
        </span>
      </div>
      {children}
    </div>
  )
}

/**
 * 浮窗内容：云服务连接状态 + 外观 + 语言。外壳（实色底、大圆角、分层投影与宽度）也在这里，
 * 调用方只给定位类名——侧栏从底边向上弹，独立窗口标题栏从下方展开。
 *
 * 视觉约定：云服务是两行独立连接状态（自部署 / MO云，可同时连接），外观与语言走同一套
 * 「胶囊轨道 + 抬起选中片」（PillSegmented）；面板里只有外框与标题栏下方一条发丝线。
 */
export function UserPreferencesPanel({
  className = '',
  onClose,
}: {
  className?: string
  onClose?: () => void
}) {
  const { language, theme, setTheme, setLanguage } = usePreferences()
  const zh = language === 'zh'

  return (
    <div
      role="dialog"
      aria-label={t('admin.preferences', language)}
      className={`desktop-dialog-surface rounded-2xl border p-3.5 shadow-[0_16px_40px_-12px_rgba(0,0,0,0.22),0_4px_12px_-4px_rgba(0,0,0,0.08)] dark:shadow-[0_18px_44px_-10px_rgba(0,0,0,0.6)] ${className}`}
      style={{ backgroundColor: 'var(--popover)', borderColor: 'var(--border)' }}
    >
      <div className="relative z-10 flex flex-col">
        {/* 标题栏 */}
        <div className="mb-3 flex items-center justify-between border-b border-border/60 pb-2 pl-0.5">
          <span className="text-[13px] font-semibold tracking-tight text-foreground">
            {t('admin.preferences', language)}
          </span>
          {onClose && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={onClose}
              className="-mr-1 text-muted-foreground/70 hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/10 [&_svg]:size-3.5"
              aria-label={t('common.close', language)}
            >
              <X />
            </Button>
          )}
        </div>

        <div className="flex flex-col gap-3.5">
          {/* 云服务连接状态（自部署站点与 MO云 各自独立，可同时在线） */}
          <PreferenceSection icon={Cloud} label={t('admin.cloud_service', language)}>
            <CloudServiceConnections onClose={onClose} />
          </PreferenceSection>

          {/* 外观切换 */}
          <PreferenceSection icon={SunMoon} label={zh ? '外观' : 'Appearance'}>
            <PillSegmented
              ariaLabel={zh ? '外观切换' : 'Appearance'}
              value={theme}
              onChange={(next) => setTheme(next as 'light' | 'dark' | 'system')}
              options={themeOptions.map(({ value, label, icon }) => ({
                value,
                label: t(label, language),
                icon,
              }))}
            />
          </PreferenceSection>

          {/* 语言切换 */}
          <PreferenceSection icon={Globe} label={zh ? '语言' : 'Language'}>
            <PillSegmented
              ariaLabel={zh ? '语言切换' : 'Language'}
              value={language}
              onChange={(next) => setLanguage(next as 'zh' | 'en')}
              options={languageOptions.map(({ value, label }) => ({ value, label }))}
            />
          </PreferenceSection>
        </div>
      </div>
    </div>
  )
}

/**
 * 头像按钮的 `title` / `aria-label`：用户名 +「偏好设置」，两处按钮共用同一份文案，
 * 免得独立窗口那头漏掉。
 */
export function useUserMenuLabel(): string {
  const { user } = useOfficialAuth()
  const { language } = usePreferences()

  const name = user?.username || t('admin.official_account', language)
  return `${name} · ${t('admin.preferences', language)}`
}
