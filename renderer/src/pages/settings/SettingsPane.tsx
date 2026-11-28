import { ScrollArea } from '@/components/ui/scroll-area'
import { useMemo, useState, type ReactNode } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { EASE_OUT_EXPO } from '@/lib/ui/motion-presets'
import { cn } from '@/lib/utils'
import type { Tab, TabGroup } from './tabs'

interface SettingsPaneProps {
  /** 要显示的分组（设置页传全部分组，资源库窗口的「选项」弹窗只传「资源库」一组）。 */
  groups: TabGroup[]
  activeTab: Tab
  onSelectTab: (key: Tab) => void
  /** 有未保存改动的标签：在导航项右侧点一个小圆点。 */
  dirtyTabs?: Set<Tab>
  ariaLabel?: string
  children: ReactNode
}

/**
 * 系统设置的左右分栏骨架：左栏是分组目录，右栏交给 `children` 渲染正文。
 *
 * 抽出来是为了「两边共用一套」——
 * - 系统设置页 `SettingsPage` 传全部可用分组；
 * - 资源库窗口标题栏的「选项」弹窗 `LocalLibrarySettingsDialog` 只传「资源库」一组。
 *
 * 于是弹窗天然就是系统设置那套左导航 / 右内容结构，而不是另画一个单栏弹窗；
 * 以后往「资源库」分组里加标签，设置页与弹窗会同时多出一栏。
 *
 * 左栏的三条约定（改类名要连着看）：
 * 1. 底色由 `index.css` 的 `.desktop-settings-sidebar` 给（在前景墨色上掺 4% 的浅凹陷，
 *    比正文底色低一档），与主窗口侧栏同色系；选中项不是「一块更亮的卡片」而是
 *    「前景墨色 7% 的薄片 + 左侧一道更深的短竖条」，浅色 / 深色两套 token 下都成立。
 * 2. 分组多于一栏时顶栏出现搜索框：20 个标签平铺时靠眼睛找入口要比打字慢得多。
 *    只有一个分组（资源库窗口的「选项」弹窗）时不出现——那里总共才四项。
 * 3. 导航滚动条贴左栏右边界：外层 `px-2.5` 配 `-mr-2.5 / pr-2.5`，两者抵消，
 *    导航项位置不动，只是滚动条从「离边 10px」变成贴着 `border-r` 那条线。
 */
export function SettingsPane({
  groups,
  activeTab,
  onSelectTab,
  dirtyTabs,
  ariaLabel = '设置分区',
  children,
}: SettingsPaneProps) {
  const [query, setQuery] = useState('')
  const reduceMotion = useReducedMotion()
  // 只有一个分组时不提供搜索（资源库「选项」弹窗），避免为了四个入口多一行控件。
  const searchable = groups.length > 1
  const keyword = query.trim().toLowerCase()

  const visibleGroups = useMemo(() => {
    if (!keyword) return groups
    return groups
      .map(group => ({
        ...group,
        // 命中分组名时整组留下（「AI」这种两字分组名打字找反而更自然）
        tabs: group.title.toLowerCase().includes(keyword)
          ? group.tabs
          : group.tabs.filter(tab => tab.label.toLowerCase().includes(keyword)),
      }))
      .filter(group => group.tabs.length > 0)
  }, [groups, keyword])

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div
        className="desktop-settings-sidebar flex w-52 shrink-0 flex-col overflow-hidden border-r px-2.5"
        style={{ borderColor: 'var(--border)' }}
      >
        {searchable && (
          <div className="shrink-0 pt-3">
            <InputGroup className="h-8 rounded-lg bg-background/70">
              <InputGroupAddon>
                <Search aria-hidden="true" />
              </InputGroupAddon>
              <InputGroupInput
                value={query}
                onChange={event => setQuery(event.target.value)}
                placeholder="搜索设置"
                aria-label="搜索设置项"
                className="text-ui-sm"
              />
              {query && (
                <InputGroupAddon align="inline-end">
                  <InputGroupButton size="icon-xs" onClick={() => setQuery('')} aria-label="清空搜索">
                    <X aria-hidden="true" />
                  </InputGroupButton>
                </InputGroupAddon>
              )}
            </InputGroup>
          </div>
        )}

        <ScrollArea
          className="-mr-2.5 min-h-0 flex-1" contentClassName="pb-3 pr-2.5 pt-3" as="nav"
          aria-label={ariaLabel}
        >
          {visibleGroups.map(group => (
            <div key={group.title} className="mb-4 last:mb-0">
              {/* 分组名：小一号、加宽字距，读起来是「标签」而不是「一级标题」 */}
              <div className="mb-1 px-2 text-label-sm font-medium tracking-[0.12em] text-muted-foreground">
                {group.title}
              </div>
              <div className="space-y-0.5">
                {group.tabs.map(({ key, label, icon: Icon }) => {
                  const active = activeTab === key
                  return (
                    <Button
                      variant="ghost"
                      key={key}
                      type="button"
                      onClick={() => onSelectTab(key)}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'relative flex h-8 w-full items-center gap-2 rounded-md px-2 text-ui-sm transition-colors',
                        active
                          ? 'font-medium text-foreground'
                          : 'font-normal text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground',
                      )}
                    >
                      {/* 选中底：一道薄片 + 左侧短竖条。layoutId 让它在相邻两项之间滑过去，
                          只在切换标签这一下出现；降级动效时退回静态底。 */}
                      {active && (reduceMotion ? (
                        <ActiveHighlight static />
                      ) : (
                        <ActiveHighlight />
                      ))}
                      <Icon
                        size={16}
                        strokeWidth={active ? 2 : 1.75}
                        className={cn('relative shrink-0', active && 'text-foreground')}
                        aria-hidden="true"
                      />
                      <span className="relative min-w-0 flex-1 truncate text-left">{label}</span>
                      {dirtyTabs?.has(key) && (
                        <span
                          className="relative size-1.5 shrink-0 rounded-full bg-primary"
                          title="有未保存的修改"
                        />
                      )}
                    </Button>
                  )
                })}
              </div>
            </div>
          ))}

          {keyword && visibleGroups.length === 0 && (
            <p className="px-2 py-6 text-center text-label-sm text-muted-foreground">
              没有匹配的设置
            </p>
          )}
        </ScrollArea>
      </div>

      {/* 右列：正文。窗口底已经是不透明的 .integrated-window-frame（bg-background），
          这一层不再需要自己铺色，只负责占位与裁剪。 */}
      <div className="desktop-settings-body flex min-w-0 flex-1 flex-col overflow-hidden">
        {children}
      </div>
    </div>
  )
}

/** 选中项的底：薄片 + 左侧竖条；`static` 用于 `prefers-reduced-motion` 的静态版。 */
function ActiveHighlight({ static: isStatic }: { static?: boolean }) {
  if (isStatic) {
    return (
      <>
        <span className="absolute inset-0 rounded-md bg-foreground/[0.07]" aria-hidden="true" />
        <span className="absolute left-0 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded-full bg-foreground/45" aria-hidden="true" />
      </>
    )
  }
  return (
    <>
      <motion.span
        layoutId="settings-nav-active"
        className="absolute inset-0 rounded-md bg-foreground/[0.07]"
        transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
        aria-hidden="true"
      />
      <motion.span
        layoutId="settings-nav-active-bar"
        className="absolute left-0 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded-full bg-foreground/45"
        transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
        aria-hidden="true"
      />
    </>
  )
}
