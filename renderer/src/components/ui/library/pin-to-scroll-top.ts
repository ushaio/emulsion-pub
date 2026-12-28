/**
 * 粘性分区标题（左栏文件夹根目录、标签 / 集合 / 颜色 / 评分标题条）在折叠 / 展开后
 * 重新贴回滚动区顶部。
 *
 * 背景：标题条 `position: sticky; top: 0` 只在所属分区还够高时能停在顶部；一折叠，
 * 分区高度缩到只剩标题本身，浏览器又把 `scrollTop` 夹回新的最大值，标题就随内容滚走了。
 * 所以操作前先记下标题是否正贴在滚动区顶部（sticky 生效中），是的话操作后把
 * `scrollTop` 调回标题的自然位置，让它继续停在顶部；没贴在顶部（用户在看别的分区）
 * 则什么都不做。
 */

/** 标题当前是否正贴在滚动区顶部（sticky 生效中）。 */
export function isPinnedAtScrollTop(header: HTMLElement | null): boolean {
  if (!header) return false
  const viewport = header.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')
  if (!viewport) return false
  return Math.abs(header.getBoundingClientRect().top - viewport.getBoundingClientRect().top) < 2
}

/** 把滚动位置调回「标题顶边贴住滚动区顶边」。 */
export function repinToScrollTop(header: HTMLElement | null): void {
  if (!header) return
  const viewport = header.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')
  if (!viewport) return
  const delta = header.getBoundingClientRect().top - viewport.getBoundingClientRect().top
  if (Math.abs(delta) < 0.5) return
  viewport.scrollTop += delta
}

/**
 * 折叠内容可能有高度过渡（文件夹树用 CollapseRegion，180ms）：下一帧对齐一次，
 * 过渡结束后再对齐一次；两次都幂等，已贴顶时第二次是空操作。
 */
export function scheduleRepinToScrollTop(header: HTMLElement | null): void {
  if (!header) return
  requestAnimationFrame(() => repinToScrollTop(header))
  window.setTimeout(() => repinToScrollTop(header), 220)
}