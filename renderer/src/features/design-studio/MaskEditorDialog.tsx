import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Eraser, Paintbrush, Trash2, Undo2, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Slider } from '@/components/ui/slider'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import {
  MASK_DEFAULT_STROKE_WIDTH,
  MASK_MAX_STROKE_WIDTH,
  MASK_MIN_STROKE_WIDTH,
  appendMaskPoint,
  clampMaskStrokeWidth,
  drawMaskRepaintHighlight,
  drawMaskStrokes,
  maskHasInpaintArea,
  type MaskPoint,
  type MaskStroke,
} from '@/lib/photo-repaint/mask'
import { cn } from '@/lib/utils'

/** 显示画布的首选尺寸（会被容器再压一次，因此坐标换算一律走 getBoundingClientRect）。 */
const DISPLAY_MAX_WIDTH = 620
const DISPLAY_MAX_HEIGHT = 420
/** 面板里那张小预览图的外框边长（px）。 */
const THUMBNAIL_BOX = 80

export interface MaskThumbnailProps {
  imageSrc: string
  imageWidth: number
  imageHeight: number
  strokes: readonly MaskStroke[]
  /**
   * 「我的作品 → AI图片」点「修改」回显的那份蒙版（透明＝当初要重绘的部分）。
   *
   * 记录里存的是渲染好的 PNG、没有笔迹，这种缩略图没有 strokes 可画 —— 把蒙版按同一套预览
   * 配色叠上去，否则文案写着「已回显重绘区域」、图里却空无一物。只在没有笔迹时生效。
   */
  maskDataUrl?: string
}

/**
 * 面板里的蒙版缩略图：底图 + 当前笔迹，和编辑器里看到的是同一套绘制（`preview` 配色）。
 *
 * 按图片自身比例缩到小方框内（contain，而不是 cover）—— 缩略图哪怕被拉伸一点点，
 * 用户也会以为涂抹位置偏了。
 */
export function MaskThumbnail({ imageSrc, imageWidth, imageHeight, strokes, maskDataUrl }: MaskThumbnailProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const scale = Math.min(THUMBNAIL_BOX / imageWidth, THUMBNAIL_BOX / imageHeight, 1)
  const width = Math.max(1, Math.round(imageWidth * scale))
  const height = Math.max(1, Math.round(imageHeight * scale))

  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    let cancelled = false
    const image = new Image()
    image.onload = () => {
      if (cancelled) return
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
      drawMaskStrokes(ctx, canvas.width, canvas.height, strokes, 'preview')
      // 有笔迹时笔迹就是当前编辑内容，不该再叠一层；只有回显那种「有蒙版没笔迹」才补蒙版。
      if (strokes.length > 0 || !maskDataUrl) return
      const mask = new Image()
      mask.onload = () => {
        if (cancelled) return
        // 蒙版当初就是按这张底图的尺寸渲染的，所以同一块画布上直接叠即可。
        drawMaskRepaintHighlight(ctx, canvas.width, canvas.height, mask)
      }
      mask.src = maskDataUrl
    }
    image.src = imageSrc
    return () => { cancelled = true }
  }, [imageSrc, maskDataUrl, strokes])

  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-md border"
      style={{ width: THUMBNAIL_BOX, height: THUMBNAIL_BOX, borderColor: 'var(--border)' }}
    >
      <canvas ref={canvasRef} width={width} height={height} style={{ width, height }} className="rounded-[3px]" />
    </span>
  )
}

export interface MaskEditorDialogProps {
  /** 参考图（本地通道就是它的 data URL）。 */
  imageSrc: string
  /** 参考图解码后的真实像素尺寸 —— 导出蒙版必须用它，不能用显示画布的尺寸。 */
  imageWidth: number
  imageHeight: number
  /** 上次确认过的笔迹，重新打开时接着编辑。 */
  initialStrokes: MaskStroke[]
  onConfirm: (strokes: MaskStroke[]) => void
  onClose: () => void
}

/**
 * 局部重绘的蒙版编辑器。
 *
 * 交互上只做一件事：让用户把「想要重绘的地方」涂出来。涂的地方在预览里是高亮的，
 * 最终导出时被抠成透明 —— 这正是 `/images/edits` 对 mask 的约定（透明＝重绘）。
 *
 * 涂改过程不触发 React 渲染：进行中的那一笔存在 `activeStrokeRef` 里，靠 rAF 合并重绘，
 * 只有抬手（pointerup）才把整笔提交进 state。否则一次拖动会让整页跟着渲染几十次。
 *
 * 编辑器与导出共用 `drawMaskStrokes`，所以「看到的高亮范围」永远等于「发出去的透明范围」。
 */
export function MaskEditorDialog({
  imageSrc,
  imageWidth,
  imageHeight,
  initialStrokes,
  onConfirm,
  onClose,
}: MaskEditorDialogProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const imageRef = useRef<HTMLImageElement | null>(null)
  const activeStrokeRef = useRef<MaskStroke | null>(null)
  const drawingRef = useRef(false)
  const frameRef = useRef(0)
  const strokesRef = useRef<MaskStroke[]>([])

  // 打开即拿一份笔迹副本：改到一半取消，外面的蒙版必须原封不动。
  const [strokes, setStrokes] = useState<MaskStroke[]>(() =>
    initialStrokes.map(stroke => ({ ...stroke, points: stroke.points.map(point => ({ ...point })) })))
  const [tool, setTool] = useState<'paint' | 'erase'>('paint')
  const [brushWidth, setBrushWidth] = useState(MASK_DEFAULT_STROKE_WIDTH)
  const [loadError, setLoadError] = useState('')

  strokesRef.current = strokes

  const render = useCallback(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    const image = imageRef.current
    if (image) ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    const active = activeStrokeRef.current
    const visible = active ? [...strokesRef.current, active] : strokesRef.current
    drawMaskStrokes(ctx, canvas.width, canvas.height, visible, 'preview')
  }, [])

  // 合并同一帧内的多次重绘：先取消上一帧再排新帧，句柄只表示「有一帧待跑」。
  // 不能写成「句柄非零就直接 return」——那样一旦有帧被取消而句柄没归零（见下面的卸载清理），
  // 这个守卫会永远为真，之后每一次 scheduleRender 都被挡掉，画布自始至终不绘制。
  const scheduleRender = useCallback(() => {
    if (frameRef.current) window.cancelAnimationFrame(frameRef.current)
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = 0
      render()
    })
  }, [render])

  // 卸载（含开发环境 StrictMode 的双次挂载）会取消待跑的那一帧，此时必须把句柄一并归零：
  // 只取消不归零会留下一个非零句柄，重新挂载后 scheduleRender 会被上面的守卫全部挡下，
  // 画布保持透明——表现为「有尺寸但看不到参考图、涂了也看不见笔迹」。
  useEffect(() => () => {
    if (frameRef.current) {
      window.cancelAnimationFrame(frameRef.current)
      frameRef.current = 0
    }
  }, [])

  // 画布的首选显示尺寸：等比缩到上面那对上限之内。
  const display = useMemo(() => {
    const scale = Math.min(DISPLAY_MAX_WIDTH / imageWidth, DISPLAY_MAX_HEIGHT / imageHeight, 1)
    return {
      width: Math.max(1, Math.round(imageWidth * scale)),
      height: Math.max(1, Math.round(imageHeight * scale)),
    }
  }, [imageWidth, imageHeight])

  useEffect(() => {
    let cancelled = false
    const image = new Image()
    image.onload = () => {
      if (cancelled) return
      imageRef.current = image
      scheduleRender()
    }
    image.onerror = () => { if (!cancelled) setLoadError('参考图加载失败，无法编辑蒙版') }
    image.src = imageSrc
    return () => { cancelled = true }
  }, [imageSrc, scheduleRender])

  // 背板按 DPR 放大，笔迹才不会是糊的；CSS 尺寸另由 display + aspect-ratio 决定。
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = Math.round(display.width * dpr)
    canvas.height = Math.round(display.height * dpr)
    scheduleRender()
  }, [display, scheduleRender])

  useEffect(() => { scheduleRender() }, [strokes, scheduleRender])

  // Escape 关闭由 Nova Dialog 负责，原先手写的 keydown 监听随之删掉。

  const pointFrom = (event: ReactPointerEvent<HTMLCanvasElement>): MaskPoint | null => {
    const canvas = canvasRef.current
    if (!canvas) return null
    const rect = canvas.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    const x = (event.clientX - rect.left) / rect.width
    const y = (event.clientY - rect.top) / rect.height
    return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) }
  }

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return
    const point = pointFrom(event)
    if (!point) return
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // 指针已经消失（例如触控被系统接管）时拿不到捕获，画到哪算哪即可。
    }
    drawingRef.current = true
    activeStrokeRef.current = { points: [point], width: clampMaskStrokeWidth(brushWidth), erase: tool === 'erase' }
    scheduleRender()
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return
    const stroke = activeStrokeRef.current
    const point = pointFrom(event)
    if (!stroke || !point) return
    if (appendMaskPoint(stroke, point.x, point.y)) scheduleRender()
  }

  const handlePointerUp = () => {
    if (!drawingRef.current) return
    drawingRef.current = false
    const stroke = activeStrokeRef.current
    activeStrokeRef.current = null
    if (stroke && stroke.points.length > 0) setStrokes(current => [...current, stroke])
    else scheduleRender()
  }

  const hasInpaintArea = useMemo(
    () => maskHasInpaintArea(imageWidth, imageHeight, strokes),
    [imageWidth, imageHeight, strokes],
  )
  const empty = strokes.length === 0

  return (
    // 弹窗壳交给 Nova Dialog：portal、Escape、点遮罩关闭都由 Radix 接管；z-[130] 沿用原层级。
    <Dialog open onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent
        showCloseButton={false}
        aria-labelledby="mask-editor-title"
        className="z-[130] flex max-h-[88vh] w-full sm:max-w-3xl flex-col gap-0 rounded-xl border bg-card p-5"
        style={{ borderColor: 'var(--border)' }}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <DialogTitle id="mask-editor-title" className="text-sm font-semibold">涂抹要重绘的区域</DialogTitle>
            <DialogDescription className="mt-1 text-[11px] text-muted-foreground">
              高亮的地方由 AI 重新生成，没涂到的地方保持原样。蒙版会按参考图的原始尺寸导出，
              与参考图逐像素对齐。
            </DialogDescription>
          </div>
          <DialogClose asChild>
            <Button variant="outline" size="icon-sm" aria-label="关闭" className="text-muted-foreground"><X size={13} /></Button>
          </DialogClose>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <SegmentedTabs
            value={tool}
            options={[
              { value: 'paint', label: '画笔', icon: Paintbrush },
              { value: 'erase', label: '橡皮', icon: Eraser },
            ]}
            onChange={value => setTool(value === 'erase' ? 'erase' : 'paint')}
            size="sm"
            semantic="radio"
            ariaLabel="蒙版工具"
          />
          {/* 一行控件：工具分段、笔宽滑杆与撤销/清空。文字用 token 化的 muted 色，不写行内颜色。 */}
          <label className="flex min-w-40 flex-1 items-center gap-2 text-[11px] text-muted-foreground">
            笔宽
            <Slider
              min={MASK_MIN_STROKE_WIDTH}
              max={MASK_MAX_STROKE_WIDTH}
              step={0.005}
              value={[brushWidth]}
              onValueChange={(next) => setBrushWidth(clampMaskStrokeWidth(next[0] ?? MASK_DEFAULT_STROKE_WIDTH))}
              className="min-w-0 flex-1"
              aria-label="笔宽"
            />
          </label>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setStrokes(current => current.slice(0, -1))}
            disabled={empty}
          >
            <Undo2 size={12} />撤销
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setStrokes([])}
            disabled={empty}
          >
            <Trash2 size={12} />清空
          </Button>
        </div>

        <div className="mt-3 flex min-h-0 flex-1 items-center justify-center overflow-auto rounded-lg border p-2" style={{ borderColor: 'var(--border)' }}>
          <canvas
            ref={canvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className={cn('touch-none rounded-md', loadError ? 'opacity-40' : 'cursor-crosshair')}
            style={{
              width: display.width,
              maxWidth: '100%',
              aspectRatio: `${display.width} / ${display.height}`,
            }}
          />
        </div>

        {/* 一笔都没画时不提示：画布空白、确定按钮本就是禁用态，这句话只是重复一眼可见的事实；
            只有「涂过又全擦掉」（看不出所以然）以及参考图加载失败才需要这行说明。 */}
        {(loadError || (!empty && !hasInpaintArea)) && (
          <p className="mt-2 text-[11px]" style={{ color: loadError ? 'var(--destructive)' : 'var(--muted-foreground)' }}>
            {loadError || '涂过的地方又都被擦掉了，当前没有任何区域会被重绘。'}
          </p>
        )}

        <div className="mt-4 flex items-center justify-end gap-2">
          <Button variant="outline" size="lg" onClick={onClose}>取消</Button>
          <Button
            size="lg"
            disabled={!hasInpaintArea}
            onClick={() => onConfirm(strokes.map(stroke => ({ ...stroke, points: [...stroke.points] })))}
          >
            确定
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
