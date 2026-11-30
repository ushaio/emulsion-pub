import { useId } from 'react'
import { RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { FieldLegend, FieldSet } from '@/components/ui/field'
import { Label } from '@/components/ui/label'
import { useVisibleMenuGroups } from '@/components/layout/Sidebar'
import { Switch } from '@/components/ui/switch'
import { t } from '@/lib/i18n'
import { DESKTOP_NAV_GROUPS } from '@/lib/ui/desktop-menu'
import {
  DESKTOP_MENU_DEFAULT_HIDDEN,
  FIXED_DESKTOP_MENUS,
  useDesktopMenu,
  usePreferences,
  type DesktopMenuKey,
} from '@/store/preferences'
import { Badge, Section, SettingRow, btnOutline } from './shared'

/**
 * 「设置 · 菜单栏」：控制桌面端侧栏显示哪些菜单，以及打开应用先落到哪个菜单。
 *
 * 显隐部分按 `DESKTOP_NAV_GROUPS` 列出侧栏的全部分组与入口，不应用侧栏的可见性过滤。
 * ——固定在侧栏显示的入口（`FIXED_DESKTOP_MENUS`：资源库 / 上传 / AI 助手 / 灵感）也在
 * 列表里，但开关置灰并标注「固定显示」，所以看到的就是侧栏的全部内容，不会有"这里怎么
 * 少了一项"的疑问。
 *
 * 开关写的是 `useDesktopMenu` 的持久化 `hidden` 列表（与资源库左栏的显隐同一套模式），
 * 关掉只影响侧栏——页面本身照旧可达（直接跳转、自动化导航、收藏的地址）。
 *
 * 默认落点写同一个 store 的 `defaultMenu`（`''` = 还没选过，落点跟侧栏第一个可见入口走）。
 * 这里只列没被隐藏的入口——藏起来的菜单留作落点没有意义（store 在隐藏时也会顺手清掉）。
 * 下拉里不放「跟随侧栏」这类虚拟项：没选过时直接把**当前真正会落到的那个入口**显示成
 * 选中项，用户看到的就是打开应用会去的地方，选它之外的入口才把落点固定下来。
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
  const defaultMenu = useDesktopMenu((state) => state.defaultMenu)
  const setDefaultMenu = useDesktopMenu((state) => state.setDefaultMenu)
  const zh = language === 'zh'
  // 已经就是默认显隐时不必再点一次，按钮置灰（与外观 / 文章目录那两处「恢复默认」一致）。
  const isDefaultHidden =
    hidden.length === DESKTOP_MENU_DEFAULT_HIDDEN.length &&
    DESKTOP_MENU_DEFAULT_HIDDEN.every((key) => hidden.includes(key))
  // 「恢复默认」同时清掉默认落点，所以落点不是「跟随侧栏」时它也可用。
  const isDefault = isDefaultHidden && defaultMenu === ''
  // 没显式设过时，落点就是「侧栏里第一个可见入口」——首页标记也跟着它走，
  // 设置页显示的必须是打开应用真的会去的那一页。
  const firstVisibleMenu = useVisibleMenuGroups()[0]?.items[0]?.menu
  const homeMenu: DesktopMenuKey | '' = defaultMenu || firstVisibleMenu || ''

  return (
    <div className="space-y-2">
      <Section
        title={zh ? '侧栏菜单' : 'Sidebar menus'}
        description={zh
          ? '这里列出侧栏的全部入口。固定显示的入口（资源库 / 上传 / AI 助手 / 灵感）开关置灰；关掉的菜单只是不再出现在侧栏，页面本身仍可正常打开。把鼠标移到某一项上，可以把它设为打开应用时的首页。'
          : 'Every sidebar entry is listed here. Fixed entries (Library, Upload, AI Assistant, Inspiration) show a disabled switch. Hiding a menu only removes it from the sidebar — the page itself stays reachable. Hover an entry to make it the page the app opens on.'}
        action={(
          <Button variant="outline" size="sm"
            type="button"
            className={btnOutline}
            onClick={resetMenus}
            disabled={isDefault}
            title={zh ? '恢复默认：侧栏显隐回到初始值，默认菜单回到“跟随侧栏”' : 'Restore defaults: sidebar visibility back to the initial values, launch menu back to “follow sidebar”'}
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
                      className="group min-h-8 [&&]:py-1"
                      title={(
                        <span className="flex items-center gap-2">
                          <Icon size={14} aria-hidden="true" className="shrink-0 text-muted-foreground" />
                          <Label htmlFor={switchId} className="text-ui-sm">{t(key, language)}</Label>
                          {fixed && <Badge>{t('common.hide_menu_fixed', language)}</Badge>}
                        </span>
                      )}
                      action={(
                        <span className="flex items-center gap-2">
                          {/* 当前落点常显「首页」；其余项悬停 / 键盘聚焦才露出「设为首页」，
                              避免十来个同样的按钮把显隐开关的对比淹掉。 */}
                          {homeMenu === menu ? (
                            <span className="text-label text-muted-foreground">
                              {zh ? '首页' : 'Home'}
                            </span>
                          ) : hidden.includes(menu) ? null : (
                            <Button
                              variant="ghost"
                              size="sm"
                              type="button"
                              onClick={() => setDefaultMenu(menu)}
                              title={zh ? '打开应用时先进入这一页' : 'Open the app on this page'}
                              className="h-6 rounded px-1.5 text-label font-normal text-muted-foreground opacity-0 transition-opacity hover:bg-transparent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100"
                            >
                              {zh ? '设为首页' : 'Set as home'}
                            </Button>
                          )}
                          <Switch
                            id={switchId}
                            checked={fixed || !hidden.includes(menu)}
                            disabled={fixed}
                            onCheckedChange={(checked) => setMenuHidden(menu, !checked)}
                          />
                        </span>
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
