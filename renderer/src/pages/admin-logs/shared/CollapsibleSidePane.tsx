'use client'

import type { ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { cn } from '@/lib/utils'
import { EASE_OUT_EXPO, useMeasuredWidth } from '@/lib/ui/motion-presets'

/**
 * 编辑器右侧面板（素材库）的抽屉外壳：展开/收起走宽度动画，配合内部 AnimatePresence。
 *
 * 宽度写在 innerClassName 里，动画期间内层保持固定宽度、被外层裁切 —— 面板里的瓦片网格
 * 不会跟着一路挤变形（与 InspirationPage 右栏同一套做法）。宽度由 useMeasuredWidth 实测，
 * 所以断点在 340 / 390px 之间切换后，下次展开仍按新的实际宽度过渡。
 * 收起时面板整体卸载（与展开前一致），上层不必再自己判断——它只是把内容挂进来。
 */
interface CollapsibleSidePaneProps {
  open: boolean
  /** 外层：贴边修正（如 -ml-px）等，宽度不写在这里 */
  className?: string
  /** 内层：面板的固定宽度类名，如 w-[340px] xl:w-[390px] */
  innerClassName: string
  children: ReactNode
}

export function CollapsibleSidePane({ open, className, innerClassName, children }: CollapsibleSidePaneProps) {
  const reduceMotion = useReducedMotion()
  const [contentRef, contentWidth] = useMeasuredWidth<HTMLDivElement>()

  return (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.aside
          initial={reduceMotion ? false : { width: 0, opacity: 0 }}
          animate={{ width: contentWidth ?? 'auto', opacity: 1 }}
          exit={{ width: 0, opacity: 0 }}
          transition={reduceMotion ? { duration: 0 } : { duration: 0.22, ease: EASE_OUT_EXPO }}
          className={cn('shrink-0 overflow-hidden', className)}
        >
          <div ref={contentRef} className={cn('h-full', innerClassName)}>
            {children}
          </div>
        </motion.aside>
      ) : null}
    </AnimatePresence>
  )
}