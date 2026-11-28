'use client'

import type { ReactNode } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { EASE_OUT_EXPO, useMeasuredWidth } from '@/lib/ui/motion-presets'

/**
 * Master-detail 可折叠左栏（叙事/博客/草稿共用）。
 * 展开态：没有面板头 —— 子页签导航已经上移到页面标题右侧（PhotoJournalPage 的 PageHeader），
 * 左栏直接从列表自己的工具栏开始；收起/展开控制由编辑器顶栏（EditorShell）持有。
 * 编辑态（showCollapsedRail=false）收成 0 宽；列表态收成下面这条 w-14 窄条保留展开入口。
 * 折叠状态由父级持久化到 localStorage。
 *
 * 收起/展开走宽度抽屉动画：外层 motion.aside 宽度在实测列表宽度 ↔ 0（或窄条）之间过渡，
 * 内层保持固定宽度被裁切 —— 列表内容不会一路被挤变形，只是在右缘逐列藏进去。
 */
export const LIST_PANE_COLLAPSED_KEY = 'mo-gallery:journal:list-pane-collapsed'

/** 折叠后窄条的宽度，与下方 rail 的 w-14 对应。 */
const RAIL_WIDTH = 56

interface CollapsibleListPaneProps {
  collapsed: boolean
  onToggle: () => void
  t: (key: string) => string
  children: ReactNode
  /** 折叠后是否保留 w-14 展开窄条；编辑态传 false（展开入口在 EditorShell 顶栏） */
  showCollapsedRail?: boolean
}

export function CollapsibleListPane({ collapsed, onToggle, t, children, showCollapsedRail = true }: CollapsibleListPaneProps) {
  const reduceMotion = useReducedMotion()
  const [contentRef, contentWidth] = useMeasuredWidth<HTMLDivElement>()
  const targetWidth = collapsed ? (showCollapsedRail ? RAIL_WIDTH : 0) : contentWidth
  const transition = reduceMotion ? { duration: 0 } : { duration: 0.24, ease: EASE_OUT_EXPO }

  return (
    <motion.aside
      initial={false}
      animate={targetWidth === null ? undefined : { width: targetWidth }}
      transition={transition}
      className="relative flex shrink-0 flex-col overflow-hidden"
    >
      {/* 列表保持挂载（折叠时仅被裁切，inert 掉焦点/交互）以维持搜索/滚动状态，
          故不用 CollapsibleContent 卸载子树。 */}
      <div
        ref={contentRef}
        inert={collapsed ? true : undefined}
        className="journal-list-pane flex min-h-0 w-[340px] flex-1 flex-col overflow-hidden border-r border-border pt-2 xl:w-[380px]"
      >
        {children}
      </div>
      {showCollapsedRail ? (
        <motion.div
          initial={false}
          animate={{ opacity: collapsed ? 1 : 0 }}
          transition={transition}
          className={cn(
            'absolute inset-y-0 left-0 flex w-14 flex-col items-center border-r border-border bg-background pt-2',
            !collapsed && 'pointer-events-none',
          )}
        >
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
        </motion.div>
      ) : null}
    </motion.aside>
  )
}
