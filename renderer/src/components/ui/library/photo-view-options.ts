import { Columns3, Grid2x2, Rows3 } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

import { LIBRARY_PHOTO_VIEW_MODES, type LibraryPhotoViewMode } from '@/lib/library/view-modes'
import type { ViewOption } from './LibraryViewToggle'

/**
 * 照片网格视图切换的图标与文案：云端（自部署 / MO云）与本地共用这一份定义。
 *
 * 两端以前各写一套：取值本来就相同、还共用同一个持久化偏好，但图标与文案对不上 ——
 * 同一个「适应」按钮在云端叫「适应显示」配 Maximize2，在本地叫「完整比例视图」，
 * 于是同一套控件在两处说着两套话。现在只在这里改，两边不可能再各说一套。
 */

/**
 * 一组表达「排布方式」的图标，与三种模式一一对应：
 * - crop：Grid2x2 —— 等大方片，图片裁满
 * - fit：Rows3 —— 保留整张比例，按行等高排布
 * - masonry：Columns3 —— 按列错落
 *
 * 不用 Maximize2：那是「放大 / 全屏」的语义，放在排布切换里会被读成缩放。
 * 也不用 LayoutGrid：它已被「全部照片」的计数条与侧栏入口占用，重复会被当成同一个东西。
 */
const VIEW_ICONS: Record<LibraryPhotoViewMode, LucideIcon> = {
  crop: Grid2x2,
  fit: Rows3,
  masonry: Columns3,
}

/**
 * 文案只保留这一份（两端必须逐字一致，所以不各自维护）：
 * 「裁切填充」= 裁成等大方片、「完整比例」= 整张可见、「瀑布流」= 按列错落。
 * 末尾不带「视图」：控件本身就是视图切换器，按钮上再写一遍只是噪声。
 */
const VIEW_LABELS: Record<'zh' | 'en', Record<LibraryPhotoViewMode, string>> = {
  zh: { crop: '裁切填充', fit: '完整比例', masonry: '瀑布流' },
  en: { crop: 'Crop fill', fit: 'Full aspect', masonry: 'Masonry' },
}

/** 生成照片视图的切换选项：云端照片库与本地资源库的工具栏共用同一个结果。 */
export function libraryPhotoViewOptions(language: 'zh' | 'en'): ViewOption[] {
  return LIBRARY_PHOTO_VIEW_MODES.map((value) => ({
    value,
    icon: VIEW_ICONS[value],
    title: VIEW_LABELS[language][value],
  }))
}
