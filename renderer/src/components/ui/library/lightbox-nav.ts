/**
 * 大图预览里「翻页箭头什么时候浮出来」这套手感，本地图片和视频必须完全一致：
 * 箭头平时藏起来，只有指针进到画面中线附近、并且贴近左右边缘时才淡入 ——
 * 盖一层常驻热区会挡住放大后的拖动平移，所以用指针位置算。
 *
 * 抽成常量与纯函数放在这里，PhotoPreviewFrame 与 MediaPlayerFrame 共用同一份阈值，
 * 不会各自调参调出两套手感。
 */

/** 距左右边缘多少像素算「进入翻页提示区」。 */
export const LIGHTBOX_NAV_EDGE = 96

/** 提示区以画面中线为中心、上下各延伸多少像素：和按钮的圆形热区大致齐平。 */
export const LIGHTBOX_NAV_BAND = 96

export type LightboxNavHint = 'left' | 'right' | null

export interface LightboxFrameRect {
  top: number
  bottom: number
  left: number
  right: number
}

/**
 * 按指针位置判断该浮出哪个箭头。
 *
 * @param frameRect 画面（不是整个外壳）的屏幕矩形。视频在大图里还会被剪辑层压缩，
 *                  因此调用方要传「实际画面」的矩形，箭头才会贴着画面中线出现。
 */
export function resolveLightboxNavHint(
  frameRect: LightboxFrameRect,
  pointerX: number,
  pointerY: number,
): LightboxNavHint {
  const centerY = (frameRect.top + frameRect.bottom) / 2
  if (Math.abs(pointerY - centerY) > LIGHTBOX_NAV_BAND) return null
  if (pointerX - frameRect.left <= LIGHTBOX_NAV_EDGE) return 'left'
  if (frameRect.right - pointerX <= LIGHTBOX_NAV_EDGE) return 'right'
  return null
}
