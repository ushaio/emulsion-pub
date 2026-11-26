// 浏览区（资源库的内容列）标记
//
// 「大图浏览」有两种占位范围（设置 → 资源库 → 个性化）：铺满整个应用窗口，或只占
// 左侧那块浏览区域。后者不改浮层本身，而是靠**渲染位置**定坐标：资源库把大图 / 播放器
// 浮层渲染在自己那块定位父级（两处的 `<main data-library-browse-region>`）里面，浮层按
// `absolute inset-0` 铺满这一列，来源栏与右侧信息栏自然还看得见；铺满整窗时浮层仍是
// `fixed`（`fixed` 不受这个嵌套影响，祖先没有 transform / filter / backdrop-filter）。
//
// 判据直接取自 DOM：浮层能不能收进浏览区，取决于它在文档里的位置 —— `absolute inset-0`
// 的定位父级就是那块 `<main>`，所以「根节点有没有祖先带这个标记」就是准确答案。
// 以前这里用 React context（BrowseAreaProvider）回答「当前子树是不是资源库」，但它要求
// Provider 与消费者两棵树始终对得上，一旦对不上就静默退回满窗 —— 那正是这条设置
// 「看起来没生效、和整个窗口一样」的失败方式。DOM 标记本来就在那儿（筛选面板的边界、
// 拖拽导入的目标都靠它），拿它当唯一判据，没有第二份可能漂移的真相。
//
// 大图浏览之上还能叠「裁剪」与「AI 改图」两个同级面板，它们和预览共用同一条设置、
// 同一套定位写法（`useLightboxBoundedScope`），叠在一起时占位范围必须一致，否则会在层叠
// 切换的一瞬间露出或跳变。

import { useLayoutEffect, useState } from 'react'
import type { RefObject } from 'react'
import { usePreferences } from '@/store/preferences'

/** 资源库「浏览区」（内容列，即各页那块 `<main>`）在 DOM 上的标记，与 `data-library-toolbar-slot` 同一套做法。 */
export const LIBRARY_BROWSE_REGION_SELECTOR = '[data-library-browse-region]'

/**
 * 文档里是否有一块**看得见**的浏览区。
 *
 * 只给那些「渲染位置由本设置决定」的浮层用（MO云 的 AI 改图：满窗时 portal 到 body、
 * 收进时留在原地）。它们不能拿自己的根节点当探针 —— 第一次渲染时还不知道答案。
 * 资源库的三个来源标签页是常驻挂载的，所以必须排掉 `display: none` 的那几块（隐藏的
 * 元素 `offsetParent` 为 null），否则从编辑器打开时也会误判成「在资源库里」。
 */
function hasVisibleBrowseRegion() {
  const regions = document.querySelectorAll<HTMLElement>(LIBRARY_BROWSE_REGION_SELECTOR)
  for (const region of regions) if (region.offsetParent !== null) return true
  return false
}

/**
 * 大图层级的浮层（大图浏览 / 播放器 / 裁剪编辑器 / AI 改图）该占多大：`true` 表示收进浏览区那一列。
 *
 * `ref` 是浮层自己的根节点（浮层渲染在浏览区里时给，判据就是它落在哪）；不给则退回到
 * 「文档里有没有看得见的浏览区」，供那些渲染位置由本设置决定、无法自证的浮层使用。
 *
 * 只有「设置选了仅浏览区域」**且**确实在浏览区里时才收进：编辑器、后台日志、设计台里的
 * 预览没有这块祖先，仍是满窗，与改动前一致。
 *
 * 测量放在 `useLayoutEffect`：挂载后、首次绘制之前就定下来，不会先画一帧满窗再缩回去。
 */
export function useLightboxBoundedScope(ref?: RefObject<HTMLElement | null>) {
  const lightboxScope = usePreferences((state) => state.libraryLightboxScope)
  const [inBrowseArea, setInBrowseArea] = useState(false)

  useLayoutEffect(() => {
    setInBrowseArea(ref ? Boolean(ref.current?.closest(LIBRARY_BROWSE_REGION_SELECTOR)) : hasVisibleBrowseRegion())
  }, [ref])

  return lightboxScope === 'browse-area' && inBrowseArea
}
