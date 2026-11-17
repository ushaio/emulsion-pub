'use client'

import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'

/**
 * Master-detail 可折叠左栏（叙事/博客/草稿共用）。
 * 展开态：没有面板头 —— 子页签导航已经上移到页面标题右侧（PhotoJournalPage 的 PageHeader），
 * 左栏直接从列表自己的工具栏开始；收起/展开控制由编辑器顶栏（EditorShell）持有。
 * 折叠后默认收为 w-14 窄条保留展开入口；编辑态（showCollapsedRail=false）下不再渲染窄条，
 * 因为展开入口已在编辑器顶栏，避免重复。
 * 折叠状态由父级持久化到 localStorage。
 */
export const LIST_PANE_COLLAPSED_KEY = 'mo-gallery:journal:list-pane-collapsed'

interface CollapsibleListPaneProps {
  collapsed: boolean
  onToggle: () => void
  t: (key: string) => string
  children: ReactNode
  /** 折叠后是否保留 w-14 展开窄条；编辑态传 false（展开入口在 EditorShell 顶栏） */
  showCollapsedRail?: boolean
}

export function CollapsibleListPane({ collapsed, onToggle, t, children, showCollapsedRail = true }: CollapsibleListPaneProps) {
  if (collapsed) {
    // 保留挂载以维持列表内部状态（搜索/滚动），仅视觉隐藏
    if (!showCollapsedRail) {
      return <div className="hidden">{children}</div>
    }
    return (
      <aside className="flex w-14 shrink-0 flex-col items-center overflow-hidden border-r border-border pt-2">
        {/* 列表保持挂载（仅视觉隐藏）以维持搜索/滚动状态，故不用 CollapsibleContent 卸载子树 */}
        <div className="hidden w-full">{children}</div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onToggle}
          title={t('admin.expand_list')}
          aria-label={t('admin.expand_list')}
          className="text-muted-foreground hover:bg-secondary hover:text-foreground"
        >
          <ChevronRight size={14} />
        </Button>
      </aside>
    )
  }

  return (
    <aside className="flex w-[340px] min-w-0 shrink-0 flex-col overflow-hidden border-r border-border xl:w-[380px]">
      {/* 无面板头：列表自己的工具栏就是第一行，这里只补一点上边距，
          免得搜索框贴着页头分割线。 */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden pt-2">{children}</div>
    </aside>
  )
}
