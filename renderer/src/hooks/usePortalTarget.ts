import { useLayoutEffect, useState } from 'react'

/**
 * 解析宿主外壳预留的 portal 槽位（如窗口标题栏、资源库页顶栏里的空 `div`）。
 *
 * 为什么需要它：有些入口的「归属组件」在页面深处（本地资源库工作台），但按钮要长在
 * 它祖先之外的固定外壳上。槽位由外壳渲染，这里按选择器解析成 portal 目标；宿主切换
 * （例如云端 / 本地标签页）时 `enabled` 变化会重新解析，避免把内容留在上一处宿主里。
 *
 * 用 layout effect 解析：DOM 已提交、浏览器尚未绘制，因此不会出现「先落在原处一帧、
 * 再跳到外壳」的闪动（同一次提交里的 setState 会在绘制前同步重渲染）。
 */
export function usePortalTarget(selector: string, enabled = true): HTMLElement | null {
  const [target, setTarget] = useState<HTMLElement | null>(null)

  useLayoutEffect(() => {
    if (!enabled) {
      setTarget(null)
      return
    }
    setTarget(document.querySelector<HTMLElement>(selector))
  }, [enabled, selector])

  return target
}
