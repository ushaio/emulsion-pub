import { useCallback, useEffect, useRef, useState } from 'react'
import { Globe, Monitor, Moon, Sun } from 'lucide-react'

import { t } from '@/lib/i18n'
import { useOfficialAuth } from '@/contexts/OfficialAuthContext'
import { useCloudService } from '@/store/cloud-service'
import { usePreferences } from '@/store/preferences'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { CloudServiceSwitch } from './CloudServiceSwitch'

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
      const target = e.target as Node
      if (rootRef.current?.contains(target)) return
      setOpen(false)
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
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
  const { user } = useOfficialAuth()
  const cloudService = useCloudService((state) => state.service)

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
        } ${cloudService === 'mo' ? 'bg-emerald-500 animate-pulse' : 'bg-primary/80'}`}
      />
    </div>
  )
}

/**
 * 浮窗内容：云服务切换 + 外观 + 语言。外壳（实色底、圆角、阴影与宽度）也在这里，
 * 调用方只给定位类名——侧栏从底边向上弹，独立窗口标题栏从下方展开。
 */
export function UserPreferencesPanel({
  className = '',
  onClose,
}: {
  className?: string
  onClose?: () => void
}) {
  const { language, theme, setTheme, setLanguage } = usePreferences()

  return (
    <div
      role="dialog"
      aria-label={t('admin.config', language)}
      className={`desktop-dialog-surface rounded-xl border p-3 shadow-2xl ${className}`}
      style={{ backgroundColor: 'var(--popover)', borderColor: 'var(--border)' }}
    >
      <div className="relative z-10 flex flex-col gap-3">
        {/* 云服务切换 */}
        <CloudServiceSwitch onClose={onClose} />

        {/* 分割线 */}
        <div
          className="border-t"
          style={{ borderColor: 'color-mix(in srgb, var(--border) 60%, transparent)' }}
        />

        {/* 外观切换 */}
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between px-0.5">
            <div className="flex items-center gap-1.5">
              {theme === 'dark' ? (
                <Moon size={14} className="text-muted-foreground" />
              ) : theme === 'light' ? (
                <Sun size={14} className="text-muted-foreground" />
              ) : (
                <Monitor size={14} className="text-muted-foreground" />
              )}
              <span className="text-xs font-semibold text-foreground">
                {language === 'zh' ? '外观' : 'Appearance'}
              </span>
            </div>
          </div>

          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            className="w-full gap-1"
            aria-label={language === 'zh' ? '外观切换' : 'Appearance'}
            value={theme}
            onValueChange={(next) => {
              if (next) setTheme(next as 'light' | 'dark' | 'system')
            }}
          >
            {themeOptions.map(({ value, label, icon: Icon }) => (
              <ToggleGroupItem
                key={value}
                value={value}
                aria-label={t(label, language)}
                className="flex-1 gap-1.5 px-2"
              >
                <Icon className="size-3.5" aria-hidden="true" />
                <span className="text-ui-sm">{t(label, language)}</span>
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>

        {/* 分割线 */}
        <div
          className="border-t"
          style={{ borderColor: 'color-mix(in srgb, var(--border) 60%, transparent)' }}
        />

        {/* 语言切换 */}
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between px-0.5">
            <div className="flex items-center gap-1.5">
              <Globe size={14} className="text-muted-foreground" />
              <span className="text-xs font-semibold text-foreground">
                {language === 'zh' ? '语言' : 'Language'}
              </span>
            </div>
          </div>

          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            className="w-full gap-1"
            aria-label={language === 'zh' ? '语言切换' : 'Language'}
            value={language}
            onValueChange={(next) => {
              if (next) setLanguage(next as 'zh' | 'en')
            }}
          >
            {languageOptions.map(({ value, label }) => (
              <ToggleGroupItem key={value} value={value} className="flex-1">
                <span className="text-ui-sm">{label}</span>
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      </div>
    </div>
  )
}

/**
 * 头像按钮的 `title` / `aria-label`：用户名 +「当前云服务」，两处按钮共用同一份文案，
 * 免得独立窗口那头漏掉云服务那一半。
 */
export function useUserMenuLabel(): string {
  const { user } = useOfficialAuth()
  const cloudService = useCloudService((state) => state.service)
  const { language } = usePreferences()

  const name = user?.username || t('admin.official_account', language)
  return `${name} · ${
    cloudService === 'mo' ? t('admin.cloud_service_mo', language) : t('admin.cloud_service_self', language)
  }`
}
