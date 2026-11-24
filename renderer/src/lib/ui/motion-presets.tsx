/**
 * 统一动效原语 — 全站动画只走 motion/react，不再写 CSS @keyframes。
 *
 * 这里的四个入场组件对应迁移前 index.css 里的 `.animate-ui-*` 工具类
 * （fade/scale/slide-up/slide-down）。曲线与时长逐字沿用旧值，视觉上
 * 只有「由 CSS 动画换成 Motion 驱动」这一处变化；`useReducedMotion`
 * 接管了原先 `@media (prefers-reduced-motion)` 的降级分支。
 */
import { motion, useReducedMotion } from 'motion/react'
import type { ComponentProps } from 'react'
import { useCallback, useState } from 'react'

/** 旧样式表用的同一条缓动：cubic-bezier(0.16, 1, 0.3, 1)。 */
export const EASE_OUT_EXPO = [0.16, 1, 0.3, 1] as const

// 用 motion.div 的真实 props 类型，这样 `ref` / `style` / `aria-*` 都能原样透传。
type MotionDivProps = ComponentProps<typeof motion.div>

type Preset = {
  initial: MotionDivProps['initial']
  transition: MotionDivProps['transition']
}

function usePreset(initial: Preset['initial'], duration: number): Preset {
  const reduceMotion = useReducedMotion()
  if (reduceMotion) {
    return { initial: false, transition: { duration: 0 } }
  }
  return { initial, transition: { duration, ease: EASE_OUT_EXPO } }
}

/** 180ms 淡入。 */
export function FadeIn({ children, ...props }: MotionDivProps) {
  const preset = usePreset({ opacity: 0 }, 0.18)
  return (
    <motion.div {...props} initial={preset.initial} animate={{ opacity: 1 }} transition={preset.transition}>
      {children}
    </motion.div>
  )
}

/** 180ms 轻微放大 + 淡入（0.97 → 1）。 */
export function ScaleIn({ children, ...props }: MotionDivProps) {
  const preset = usePreset({ opacity: 0, scale: 0.97 }, 0.18)
  return (
    <motion.div {...props} initial={preset.initial} animate={{ opacity: 1, scale: 1 }} transition={preset.transition}>
      {children}
    </motion.div>
  )
}

/** 220ms 自下而上 6px + 淡入。 */
export function SlideUp({ children, ...props }: MotionDivProps) {
  const preset = usePreset({ opacity: 0, y: 6 }, 0.22)
  return (
    <motion.div {...props} initial={preset.initial} animate={{ opacity: 1, y: 0 }} transition={preset.transition}>
      {children}
    </motion.div>
  )
}

/** 180ms 自上而下 5px + 淡入（用于折叠区展开后的补充字段）。 */
export function SlideDown({ children, ...props }: MotionDivProps) {
  const preset = usePreset({ opacity: 0, y: -5 }, 0.18)
  return (
    <motion.div {...props} initial={preset.initial} animate={{ opacity: 1, y: 0 }} transition={preset.transition}>
      {children}
    </motion.div>
  )
}

type EnterProps = {
  initial: MotionDivProps['initial']
  animate: MotionDivProps['animate']
  transition: MotionDivProps['transition']
}

/**
 * 量出一个按类名定宽的元素的渲染宽度（px），窗口/断点变化时同步更新。
 *
 * 折叠左栏与素材面板的宽度写在类名里（w-[340px] xl:w-[380px|390px]），抽屉动画要的却是
 * 像素：把 340/390 在 JS 里再抄一份，断点一改两处就脱钩。所以直接量内层那个定宽元素，
 * 动画只消费量到的数。`null` 表示尚未量到 —— 此时由调用方先按 CSS 宽度渲染，避免在首帧
 * 写死 0。
 *
 * 用回调 ref（而不是 useRef + effect）：被 AnimatePresence 条件挂载的面板也能在挂上节点时
 * 立刻量。React 19 的回调 ref 允许返回清理函数，节点卸载时顺带断开 observer。
 */
export function useMeasuredWidth<T extends HTMLElement>(): [
  (node: T | null) => void | (() => void),
  number | null,
] {
  const [width, setWidth] = useState<number | null>(null)
  const ref = useCallback((node: T | null) => {
    if (!node) return
    const update = () => setWidth(node.getBoundingClientRect().width)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return [ref, width]
}

/**
 * 右侧抽屉面板（宽度 0 ↔ width）的显隐 props，配合 `<AnimatePresence>` 使用。
 *
 * 为什么动宽度而不是位移：这类面板是真列、本来就占布局宽度，展开时左栏要让出空间；
 * 位移动画只能做成覆盖层，会把旁边的内容盖住。面板内部用固定宽度包一层，动画期间
 * 内容被裁切而不是跟着重排（否则标题、网页视图会一路挤变形）。
 */
export function useDrawerPane(width: number) {
  const reduceMotion = useReducedMotion()
  if (reduceMotion) {
    return {
      initial: false,
      animate: { width },
      exit: { width },
      transition: { duration: 0 },
    }
  }
  return {
    initial: { width: 0, opacity: 0 },
    animate: { width, opacity: 1 },
    exit: { width: 0, opacity: 0 },
    transition: { duration: 0.22, ease: EASE_OUT_EXPO },
  }
}

/**
 * 内容首次出现时「淡入 + 上移 4px」的入场 props，供 `<motion.article>` /
 * `<motion.div>` 直接展开使用（原来 ai-workspace.css 的 `ai-workspace-enter`）。
 */
export function useRiseIn(duration = 0.22): EnterProps {
  const reduceMotion = useReducedMotion()
  return {
    initial: reduceMotion ? false : { opacity: 0, y: 4 },
    animate: { opacity: 1, y: 0 },
    transition: reduceMotion ? { duration: 0 } : { duration, ease: EASE_OUT_EXPO },
  }
}

/**
 * 左右翻页时的入场 props：next 从右侧 10px 进来，prev 从左侧。
 * 对应原先 UserQuestionBar.css 的 `uq-in-next` / `uq-in-prev`（170ms）。
 */
export function usePanIn(direction: 'next' | 'prev', duration = 0.17): EnterProps {
  const reduceMotion = useReducedMotion()
  const offset = direction === 'next' ? 10 : -10
  return {
    initial: reduceMotion ? false : { opacity: 0, x: offset },
    animate: { opacity: 1, x: 0 },
    transition: reduceMotion ? { duration: 0 } : { duration, ease: 'easeOut' },
  }
}
