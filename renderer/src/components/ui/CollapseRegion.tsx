import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import type { ReactNode } from 'react'
import { EASE_OUT_EXPO } from '@/lib/ui/motion-presets'

/**
 * 折叠区的显隐过渡（高度 0 ↔ auto + 淡入淡出）。
 *
 * 用在「文件夹树 / 分组列表」这类把子项直接条件挂载的地方：原先是 `{open ? ... : null}`，
 * 箭头虽然已旋转，但子项在下一帧整块闪现/消失，层级越深越像页面跳了一下。
 * 这里把子项包进一个量高度的容器，收起时高度收到 0 再卸载，和 Radix Collapsible
 * 的观感一致，只是交给 motion 驱动、与全站动效共用同一条曲线。
 *
 * `initial={false}`：首次挂载（比如默认展开的文件夹、重新打开面板）不播动画，
 * 只有用户真正点开/收起时才过渡；`prefers-reduced-motion` 下直接跳过。
 */
export function CollapseRegion({
  open,
  children,
  className,
  animate = true,
}: {
  open: boolean
  children: ReactNode
  className?: string
  /** 关掉时退化成普通的条件挂载：搜索这类会一次性开合大量分组的场景别播动画。 */
  animate?: boolean
}) {
  const reduceMotion = useReducedMotion()

  if (!animate) {
    return open ? <div className={className}>{children}</div> : null
  }

  return (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.div
          key="content"
          className={className}
          initial={reduceMotion ? false : { height: 0, opacity: 0 }}
          animate={reduceMotion ? undefined : { height: 'auto', opacity: 1 }}
          exit={reduceMotion ? undefined : { height: 0, opacity: 0 }}
          transition={reduceMotion ? { duration: 0 } : { duration: 0.18, ease: EASE_OUT_EXPO }}
          // 高度过渡期间必须裁切，否则子项会溢出到下面几行上；高度落到 auto 后不再裁切内容本身
          style={{ overflow: 'hidden' }}
        >
          {children}
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}
