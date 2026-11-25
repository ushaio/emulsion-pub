// 浏览区（资源库的内容列）标记
//
// 「大图浏览」有两种占位范围（设置 → 资源库 → 个性化）：铺满整个应用窗口，或只占
// 左侧那块浏览区域。后者不改浮层本身，而是靠**渲染位置**定坐标：资源库把大图 / 播放器
// 浮层渲染在自己那块定位父级（两处的 `<main className="relative …">`）里面，浮层按
// `absolute inset-0` 铺满这一列，来源栏与右侧信息栏自然还看得见；铺满整窗时浮层仍是
// `fixed`（`fixed` 不受这个嵌套影响，祖先没有 transform / filter / backdrop-filter）。
//
// 这个 context 只回答「当前这棵子树是不是资源库的浏览区」：编辑器、后台日志里的预览
// 也复用同一套浮层，但它们不该被这条设置带走，所以没有 Provider 时一律按满窗处理。
//
// 大图浏览之上还能叠「裁剪」与「AI 改图」两个同级面板，它们和预览共用同一条设置、
// 同一套定位写法（`useLightboxScope`），叠在一起时占位范围必须一致，否则会在层叠切换
// 的一瞬间露出或跳变。

import { createContext, useContext } from 'react'
import type { ReactNode } from 'react'
import { usePreferences } from '@/store/preferences'

const BrowseAreaContext = createContext(false)

/** 包住资源库：子树里的预览浮层可以按设置收进浏览区。 */
export function BrowseAreaProvider({ children }: { children: ReactNode }) {
  return <BrowseAreaContext.Provider value>{children}</BrowseAreaContext.Provider>
}

/** 当前预览浮层是否位于资源库的浏览区里。 */
export function useInBrowseArea() {
  return useContext(BrowseAreaContext)
}

/**
 * 大图层级的浮层（大图浏览 / 裁剪编辑器 / AI 改图）该占多大：`true` 表示收进浏览区那一列。
 *
 * 只回答「是不是浏览区」还不够 —— 设置里选的是「仅浏览区域」、但当前渲染位置不在资源库里
 * （后台日志的预览、设计工作台等）时仍是满窗，与预览浮层的既有行为一致。
 */
export function useLightboxScope() {
  const inBrowseArea = useInBrowseArea()
  const lightboxScope = usePreferences((state) => state.libraryLightboxScope)
  return lightboxScope === 'browse-area' && inBrowseArea
}
