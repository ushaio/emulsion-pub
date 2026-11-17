import { useId } from 'react'
import { RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { FieldLegend, FieldSet } from '@/components/ui/field'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { t } from '@/lib/i18n'
import { DESKTOP_NAV_GROUPS } from '@/lib/ui/desktop-menu'
import {
  DESKTOP_MENU_DEFAULT_HIDDEN,
  FIXED_DESKTOP_MENUS,
  useDesktopMenu,
  usePreferences,
} from '@/store/preferences'
import { Badge, Section, SettingRow, btnOutline } from './shared'

/**
 * 「设置 · 菜单栏」：控制桌面端侧栏显示哪些菜单。
 *
 * 这里按 `DESKTOP_NAV_GROUPS` 列出侧栏的全部分组与入口，不应用侧栏的可见性过滤。
 * ——固定在侧栏显示的入口（`FIXED_DESKTOP_MENUS`：资源库 / 上传 / AI 助手 / 灵感）也在
 * 列表里，但开关置灰并标注「固定显示」，所以看到的就是侧栏的全部内容，不会有"这里怎么
 * 少了一项"的疑问。
 *
 * 开关写的是 `useDesktopMenu` 的持久化 `hidden` 列表（与资源库左栏的显隐同一套模式），
 * 关掉只影响侧栏——页面本身照旧可达（直接跳转、自动化导航、收藏的地址）。
 *
 * 每行只给菜单名与开关（不写说明文字）：菜单名就是侧栏上那一个，语义已经足够，
 * 十一行说明反而把开关之间的对比淹掉。
 */

export function MenuBarTab() {
  const id = useId()
  const language = usePreferences((state) => state.language)
  const hidden = useDesktopMenu((state) => state.hidden)
  const setMenuHidden = useDesktopMenu((state) => state.setMenuHidden)
  const resetMenus = useDesktopMenu((state) => state.resetMenus)
  const zh = language === 'zh'
  // 已经就是默认显隐时不必再点一次，按钮置灰（与外观 / 文章目录那两处「恢复默认」一致）。
  const isDefaultHidden =
    hidden.length === DESKTOP_MENU_DEFAULT_HIDDEN.length &&
    DESKTOP_MENU_DEFAULT_HIDDEN.every((key) => hidden.includes(key))

  return (
    <div className="space-y-2">
      <Section
        title={zh ? '侧栏菜单' : 'Sidebar menus'}
        description={zh
          ? '这里列出侧栏的全部入口。固定显示的入口（资源库 / 上传 / AI 助手 / 灵感）开关置灰；关掉的菜单只是不再出现在侧栏，页面本身仍可正常打开。'
          : 'Every sidebar entry is listed here. Fixed entries (Library, Upload, AI Assistant, Inspiration) show a disabled switch. Hiding a menu only removes it from the sidebar — the page itself stays reachable.'}
        action={(
          <Button variant="outline" size="sm"
            type="button"
            className={btnOutline}
            onClick={resetMenus}
            disabled={isDefaultHidden}
            title={zh ? '恢复默认：首页 / 运营 / 社媒平台 关闭，其余显示' : 'Restore defaults: home, ops and social platforms hidden; the rest shown'}
          >
            <RotateCcw aria-hidden="true" />
            {zh ? '恢复默认' : 'Reset'}
          </Button>
        )}
      >
        <div className="space-y-2">
          {DESKTOP_NAV_GROUPS.map((group) => (
            <FieldSet key={group.titleKey} className="min-w-0 gap-0">
              <FieldLegend className="mb-0.5 text-muted-foreground data-[variant=legend]:text-label-sm">
                {t(group.titleKey, language)}
              </FieldLegend>
              <div className="divide-y divide-border/40">
                {group.items.map(({ menu, key, icon: Icon }) => {
                  const fixed = FIXED_DESKTOP_MENUS.includes(menu)
                  const switchId = `${id}-${menu}`
                  return (
                    <SettingRow
                      key={menu}
                      className="min-h-8 [&&]:py-1"
                      title={(
                        <span className="flex items-center gap-2">
                          <Icon size={14} aria-hidden="true" className="shrink-0 text-muted-foreground" />
                          <Label htmlFor={switchId} className="text-ui-sm">{t(key, language)}</Label>
                          {fixed && <Badge>{t('common.hide_menu_fixed', language)}</Badge>}
                        </span>
                      )}
                      action={(
                        <Switch
                          id={switchId}
                          checked={fixed || !hidden.includes(menu)}
                          disabled={fixed}
                          onCheckedChange={(checked) => setMenuHidden(menu, !checked)}
                        />
                      )}
                    />
                  )
                })}
              </div>
            </FieldSet>
          ))}
        </div>
      </Section>

      <p className="text-caption leading-relaxed text-muted-foreground">
        {zh ? '改动即时生效并自动保存。' : 'Changes apply immediately and are saved automatically.'}
      </p>
    </div>
  )
}
