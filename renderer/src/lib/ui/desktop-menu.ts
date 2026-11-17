import {
  AtSign, BookMarked, Bot, HardDrive, Home, LayoutTemplate, LibraryBig,
  Sparkles, TrendingUp, Upload, Users, type LucideIcon,
} from 'lucide-react'
import type { DesktopMenuKey } from '@/store/preferences'

export interface NavItem {
  path: string
  icon: LucideIcon
  key: string
  /** 每个侧栏入口都必须登记显隐键，设置页由同一份定义列出全部入口。 */
  menu: DesktopMenuKey
}

export interface NavGroup {
  titleKey: string
  items: NavItem[]
}

/** 侧栏与「设置 · 菜单栏」共用的完整分组；登录态与显隐过滤只在侧栏应用。 */
export const DESKTOP_NAV_GROUPS: NavGroup[] = [
  {
    titleKey: 'admin.nav_group_workspace',
    items: [
      { path: '/home', icon: Home, key: 'admin.home', menu: 'home' },
      { path: '/ai-assistant', icon: Bot, key: 'admin.ai_assistant', menu: 'ai-assistant' },
    ],
  },
  {
    // 运营与社媒平台同组；设置中的「账户」管理站点连接与绑定，是另一类入口。
    titleKey: 'admin.nav_group_ops',
    items: [
      { path: '/ops', icon: TrendingUp, key: 'admin.ops', menu: 'ops' },
      { path: '/accounts', icon: AtSign, key: 'admin.ops_account', menu: 'accounts' },
    ],
  },
  {
    titleKey: 'admin.nav_group_content',
    items: [
      { path: '/library', icon: LibraryBig, key: 'admin.resource_library', menu: 'library' },
      { path: '/upload', icon: Upload, key: 'admin.upload', menu: 'upload' },
    ],
  },
  {
    titleKey: 'admin.nav_group_create',
    items: [
      { path: '/photo-journal', icon: BookMarked, key: 'admin.logs', menu: 'photo-journal' },
      { path: '/design', icon: LayoutTemplate, key: 'admin.design_studio', menu: 'design' },
      { path: '/inspiration', icon: Sparkles, key: 'admin.inspiration', menu: 'inspiration' },
    ],
  },
  {
    titleKey: 'admin.nav_group_site',
    items: [
      { path: '/storage', icon: HardDrive, key: 'admin.storage_cleanup', menu: 'storage' },
      { path: '/friends', icon: Users, key: 'admin.friends', menu: 'friends' },
    ],
  },
]
