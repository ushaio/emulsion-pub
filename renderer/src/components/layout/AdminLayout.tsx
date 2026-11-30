import { Activity, useRef, type ReactNode } from 'react'
import { useLocation, useOutlet } from 'react-router-dom'

import { Sidebar, sidebarMenuKey } from './Sidebar'
import { useWindowFrameVariant } from './DesktopWindowFrame'
import { MenuWindowPlaceholder } from './MenuWindowPlaceholder'
import { useMenuWindows } from '@/store/menu-windows'
import { AssistantDock } from '@/components/ai/AssistantDock'

function CachedMenuOutlet({ suppressedKey, keepKey }: { suppressedKey?: string | null; keepKey?: string | null }) {
  const location = useLocation()
  const outlet = useOutlet()
  // 缓存按**菜单**归档，但每个菜单留两份：菜单根页，和最近停留的那一个编辑器子路由。
  // 只按路径名缓存的话，/design/zine/editor/:id 这类子路由不在菜单集合里，切走就卸载，
  // 回来重新挂载等于把撤销栈、当前页、选中项全初始化掉——设计台正是这么丢状态的。
  // 子路由只留一份：编辑器的项目状态挂在全局 store 上（同一时刻只装一个项目），
  // 缓存多个实例会互相踩。
  const cachedOutletsRef = useRef(new Map<string, ReactNode>())
  const subPageKeyRef = useRef(new Map<string, string>())
  const lastPageKeyRef = useRef(new Map<string, string>())

  const menuKey = sidebarMenuKey(location.pathname)
  // /settings 不是菜单页（它是弹窗，见下方 overlay）。
  const naturalKey = !suppressedKey ? menuKey : null
  // 本页在缓存里的键：菜单根页用 `<menu>#root`，子路由用 `<menu>#<pathname>`。
  const pageCacheKey = menuKey
    ? location.pathname === menuKey
      ? `${menuKey}#root`
      : `${menuKey}#${location.pathname}`
    : null

  if (naturalKey && pageCacheKey && outlet) {
    const rootKey = `${menuKey}#root`
    if (pageCacheKey !== rootKey) {
      const previous = subPageKeyRef.current.get(menuKey!)
      if (previous && previous !== pageCacheKey) cachedOutletsRef.current.delete(previous)
      subPageKeyRef.current.set(menuKey!, pageCacheKey)
    }
    cachedOutletsRef.current.set(pageCacheKey, outlet)
    lastPageKeyRef.current.set(menuKey!, pageCacheKey)
  }

  // 当前可见的那一份：正常就是本页；/settings 时是本页底下那个菜单页的最后一页
  // （keepKey）；被独立窗口接走时同样让出、只保留设置弹窗的底图。
  const underlayKey = keepKey ? lastPageKeyRef.current.get(keepKey) ?? null : null
  const activePageKey = suppressedKey ? underlayKey : pageCacheKey ?? underlayKey

  // 让位的菜单要真的卸载：只把它藏起来（Activity mode="hidden"）时页面仍然挂着、effect
  // 照跑，两个窗口还是各操作一份状态——正是要避免的冲突。顺带丢掉它在常驻缓存里那一份。
  if (suppressedKey) {
    for (const cacheKey of Array.from(cachedOutletsRef.current.keys())) {
      if (cacheKey.startsWith(`${suppressedKey}#`)) cachedOutletsRef.current.delete(cacheKey)
    }
  }

  return (
    <>
      {Array.from(cachedOutletsRef.current.entries()).map(([cacheKey, cachedOutlet]) => (
        <Activity
          key={cacheKey}
          mode={cacheKey === activePageKey ? 'visible' : 'hidden'}
        >
          {cachedOutlet}
        </Activity>
      ))}
      {activePageKey === null && !suppressedKey && outlet}
      {/* 设置弹窗：/settings 路由的 outlet 就是它，portal 到 body，浮在上面的菜单页之上。 */}
      {keepKey && outlet}
    </>
  )
}

export function AdminLayout() {
  // 菜单页的独立窗口（DesktopWindowFrame variant="secondary"）里不渲染侧栏：那个窗口是
  // 为「只想用这一个功能」或并排看两个页面准备的，多一条侧栏只是占地方。账号与偏好入口
  // 由那一窗口标题栏上的头像按钮接管（同一个浮窗，见 UserPreferencesMenu）。
  const variant = useWindowFrameVariant()
  const location = useLocation()
  const windowRoutes = useMenuWindows((state) => state.routes)

  // 设置是弹窗（路由 /settings）：记住进入设置前停在哪一页，弹窗打开期间把那一页
  // 继续渲染在底下，关掉弹窗自然回到原页面，不必重新挂载、也不丢滚动位置。
  // 记的是**菜单**而不是路径：从设计台编辑器里打开设置时，底下的页面得是那个编辑器，
  // 而不是上一次停留的 /design 列表页。
  const lastMenuKeyRef = useRef<string | null>(null)
  const isSettingsRoute = location.pathname === '/settings'
  const currentMenuKey = sidebarMenuKey(location.pathname)
  if (currentMenuKey) {
    lastMenuKeyRef.current = currentMenuKey
  }
  const settingsUnderlayKey = isSettingsRoute ? lastMenuKeyRef.current : null

  // 同一个菜单只在一个窗口里可操作：当前页面若已被独立窗口接走，主窗口这边就让位，给出
  // 「去那个窗口操作」的提示（见 MenuWindowPlaceholder）。只在主窗口判定——独立窗口本身
  // 就是那个菜单的去处，它也跟着判定的话会把自己锁死。
  const menuKey = sidebarMenuKey(location.pathname)
  const takenRoute = variant === 'main' && menuKey
    ? windowRoutes.find((route) => sidebarMenuKey(route.split('?')[0]) === menuKey) ?? null
    : null

  return (
    <div className="desktop-admin-layout flex h-full w-full overflow-hidden">
      {/* 系统设置是主窗口内的弹窗（/settings），齿轮按钮由侧栏自己 navigate */}
      {variant === 'main' && <Sidebar />}
      <main className="desktop-content min-w-0 flex-1 overflow-hidden flex flex-col">
        <CachedMenuOutlet suppressedKey={takenRoute ? menuKey : null} keepKey={settingsUnderlayKey} />
        {takenRoute && <MenuWindowPlaceholder route={takenRoute} />}
      </main>
      {variant === 'main' && <AssistantDock enabled={!takenRoute} />}
    </div>
  )
}
