import { SquareArrowOutUpRight } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { usePreferences } from '@/store/preferences'
import { OpenMenuWindow } from '@/../bindings/mo-gallery-desktop/app'
import { sidebarMenuKey, sidebarMenuLabelKey } from './Sidebar'

/**
 * 主窗口里「这个菜单已经搬进独立窗口」的占位。
 *
 * 同一个菜单页不会在两个窗口里同时可操作（见 store/menu-windows.ts），所以当那个窗口
 * 开着时，主窗口这边不再挂载页面本身，只给一个明确的去处：点按钮把那个窗口叫到前面。
 * 把窗口关掉后，Go 侧广播会把这里换回页面——提示里必须写清这一点，否则用户会以为
 * 页面被「收走」了。
 */
export function MenuWindowPlaceholder({ route }: { route: string }) {
  const { language } = usePreferences()
  // 占用表里存的是完整路由（含查询串，如 /library?source=cloud），菜单名要按 pathname 查。
  const menuPath = route.split('?')[0]
  const labelKey = sidebarMenuLabelKey(menuPath)
  const label = labelKey ? t(labelKey, language) : (sidebarMenuKey(menuPath) ?? menuPath)

  return (
    <div className="flex h-full w-full flex-1 items-center justify-center px-8 py-10">
      <div
        className="w-full max-w-sm rounded-xl border px-6 py-7 text-center"
        style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
      >
        <span
          className="inline-block rounded-full px-2.5 py-0.5 text-[11px] font-medium"
          style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-foreground)' }}
        >
          {label}
        </span>
        <h2 className="mt-3 text-sm font-medium">
          {t('common.menu_window_taken_title', language)}
        </h2>
        <p className="mt-2 text-xs leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
          {t('common.menu_window_taken_desc', language)}
        </p>
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            void OpenMenuWindow(route, label).catch(() => undefined)
          }}
          className="mt-5 gap-2 text-xs font-medium"
        >
          <SquareArrowOutUpRight className="size-[14px]" />
          {t('common.menu_window_go', language)}
        </Button>
        <p className="mt-3 text-[11px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
          {t('common.menu_window_taken_hint', language)}
        </p>
      </div>
    </div>
  )
}
