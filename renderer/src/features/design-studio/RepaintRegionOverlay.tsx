import { useEffect, useRef } from 'react'

import { drawMaskRepaintHighlight } from '@/lib/photo-repaint/mask'
import { cn } from '@/lib/utils'

export interface RepaintRegionOverlayProps {
  /** 记录快照里存下的那份蒙版 PNG：透明＝当初要重绘的部分（OpenAI `/images/edits` 约定）。 */
  maskDataUrl: string
  className?: string
}

/**
 * 把一条记录当初用过的蒙版反相叠成「重绘区域」高亮，盖在原图上（由调用方给绝对定位的盒子）。
 *
 * 画布按**蒙版自身的像素尺寸**绘制，显示交给 CSS 的 contain 规则 —— 与原图同一套
 * `max-height` / `object-contain`，两张同比例的位图落在同一个盒子里必然逐像素重合，
 * 因此不必去测布局尺寸，窗口缩放或文案换行都不会让高亮错位。
 *
 * 蒙版解码失败就什么都不画（画布保持透明）：宁可不显示这一层，也不要糊一层位置不明的高亮。
 */
export function RepaintRegionOverlay({ maskDataUrl, className }: RepaintRegionOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    let cancelled = false
    const mask = new Image()
    mask.onload = () => {
      if (cancelled) return
      canvas.width = mask.naturalWidth
      canvas.height = mask.naturalHeight
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      drawMaskRepaintHighlight(ctx, canvas.width, canvas.height, mask)
    }
    mask.src = maskDataUrl
    return () => { cancelled = true }
  }, [maskDataUrl])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className={cn('pointer-events-none absolute inset-0 h-full w-full object-contain', className)}
    />
  )
}
