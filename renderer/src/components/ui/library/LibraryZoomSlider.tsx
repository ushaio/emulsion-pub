import { useEffect, useRef, useState } from 'react'
import { Minus, Plus } from 'lucide-react'

import { Slider } from '@/components/ui/slider'
import {
  LIBRARY_TILE_BASE,
  LIBRARY_TILE_MAX,
  LIBRARY_TILE_MIN,
  setLibraryTileSize,
  useLibraryTileSize,
} from './zoom'

interface LibraryZoomSliderProps {
  ariaLabel: string
  title: string
  baseValue?: number
}

/**
 * 资源库通用缩放滑杆（Minus / Slider / Plus / 百分比）。
 * 百分比以 baseValue（默认 176）为 100% 基准。
 * i18n 无关：aria-label 与 title 由调用方传入。
 *
 * 滑杆自己直接读写共享的瓦片尺寸（components/ui/library/zoom.ts），不接收 value/onChange：
 * 缩放是高频交互，值一旦经大页面 state 转发，每个 input 事件都会重渲染整页并击穿卡片
 * 的 memo。滑杆作为叶子节点持有它，整页就不必为拖动重渲染。
 * 拇指与百分比由本地值驱动，拖动时跟手；外部改偏好时在非拖动状态下同步回来。
 *
 * 外观用 shadcn/ui 的 Slider 原语（6px 内轨道 + primary 已选段 + 白色圆拇指），
 * 与设置页等处的滑杆同一套语言；早先的 `.appearance-range` 自绘样式已随
 * 「全系 Nova」迁移删除，不再有第二份滑杆实现。
 */
export function LibraryZoomSlider({
  ariaLabel,
  title,
  baseValue = LIBRARY_TILE_BASE,
}: LibraryZoomSliderProps) {
  const value = useLibraryTileSize()
  const [draft, setDraft] = useState(value)
  const draggingRef = useRef(false)

  // 拖动中不接受外部值：此时外部值正是本滑杆写出去的，回灌会让拇指在极值附近抖动。
  useEffect(() => {
    if (draggingRef.current) return
    setDraft(value)
  }, [value])

  const handleChange = (next: number) => {
    setDraft(next)
    setLibraryTileSize(next)
  }

  return (
    <div
      className="ml-1 flex shrink-0 items-center gap-2 border-l border-border pl-3"
    >
      <Minus size={11} className="text-muted-foreground" />
      <Slider
        min={LIBRARY_TILE_MIN}
        max={LIBRARY_TILE_MAX}
        // step=1：缩放是连续视觉量，按 8px 量化会让用户看得见的值被吞掉，表现为「跳」。
        step={1}
        value={[draft]}
        onValueChange={(next) => handleChange(next[0] ?? draft)}
        // 拖动期间屏蔽外部回灌，松手（commit）或指针离开后恢复同步。
        onPointerDown={() => { draggingRef.current = true }}
        onPointerUp={() => { draggingRef.current = false }}
        onPointerCancel={() => { draggingRef.current = false }}
        onValueCommit={() => { draggingRef.current = false }}
        aria-label={ariaLabel}
        title={title}
        // 状态栏右端还要并排六个按钮，7.5rem 既保住手感也和原来那根 7rem 的占位接近。
        className="w-[7.5rem]"
      />
      <Plus size={11} className="text-muted-foreground" />
      <span className="w-8 text-right text-[10px] tabular-nums text-muted-foreground">
        {Math.round((draft / baseValue) * 100)}%
      </span>
    </div>
  )
}
