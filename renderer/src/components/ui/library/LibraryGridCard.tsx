import type { CSSProperties, ReactNode } from 'react'
import { Check, Heart } from 'lucide-react'

import { LIBRARY_TILE_VARIABLE } from './zoom'
import type { LibraryPhotoViewMode, LibraryTileCorner } from '@/lib/library/view-modes'

/**
 * 资源库浏览视图的网格瓦片：muted 底、8px 圆角的全出血图片瓦片，悬停不抬高也不投影
 * （阴影在密集网格里要额外栅格化一整张卡，滚动时代价明显）；选中/聚焦用 2px 主色描边标出；
 * 文件名与大小以底部渐变浮层在悬停时显示；角标为深色半透明胶囊。
 */

export type LibraryCardViewMode = LibraryPhotoViewMode

/**
 * 瓦片外壳：muted 底。方形裁切 / 适应 / 瀑布流共用。
 *
 * 选中/聚焦描边不用 box-shadow：inset 阴影会画在子元素（铺满的缩略图）
 * 之下不可见，向外扩展的阴影又会与相邻瓦片互相覆盖；改用
 * `LibraryCardFocusRing` 覆盖层描边，画在图片之上、瓦片边界之内。
 */
export function libraryTileStyle(): CSSProperties {
  return {
    backgroundColor: 'var(--muted)',
  }
}

/**
 * 瓦片外壳的类名：资源库的本地网格、云端网格与设置页的效果预览共用这一条。
 *
 * 以前是三个调用方各抄一遍 `group relative … rounded-lg` 的字符串，慢慢地就开始分叉
 * （预览里多出过一层投影与悬停抬升，而网格早已因为滚动性能把它们去掉了）。
 * 外壳的尺寸与排布仍由调用方用 `extra` 与 style 决定：方形 / 按比例 / 瀑布流各不相同，
 * 这里只管底色来源、圆角、裁切和 `group`（悬停浮层的淡入依赖它）。
 *
 * `corners` 来自偏好 `libraryTileCorners`（设置 › 资源库 › 个性化 的「瓦片形状」）：
 * 圆角 / 直角只换这一条 utility，卡内图层靠 `rounded-[inherit]` 自动跟随，
 * 调用方不必自己算内层圆角。
 */
export function libraryCardShellClassName(extra?: string, corners: LibraryTileCorner = 'rounded') {
  const base = `group relative min-w-0 overflow-hidden ${corners === 'square' ? 'rounded-none' : 'rounded-lg'} text-left focus:outline-none`
  return extra ? `${base} ${extra}` : base
}

/** 选中/聚焦描边：2px 主色实线，画在缩略图之上、瓦片边界之内，不外溢。 */
export function LibraryCardFocusRing({ active }: { active: boolean }) {
  if (!active) return null
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-0 z-30 rounded-[inherit] border-2"
      style={{ borderColor: 'var(--primary)' }}
    />
  )
}

/** 缩略图适配：裁切 / 完整比例 / 瀑布流均铺满（完整比例的瓦片尺寸与图片比例一致）。 */
export function libraryThumbnailClassName(viewMode: LibraryCardViewMode) {
  return 'h-full w-full object-cover'
}

/**
 * 完整比例（设计稿 .just）视图：瓦片高度固定为 --tile，宽度 = tile × 比例，
 * flex-grow = 比例 × 100，由容器把每行剩余空间按比例分配，实现两端对齐。
 *
 * tile 走 CSS 变量而非入参：缩放滑杆每帧改变尺寸时，卡片样式不该跟着变，
 * 否则每张卡都会重渲染，memo 形同虚设（详见 ./zoom.ts）。
 *
 * 行容器由 `LibraryJustifiedRows` 负责（按行虚拟化）；此处只提供单张瓦片的样式。
 */
export function libraryJustifiedTileStyle(ratio: number): CSSProperties {
  return {
    height: `var(${LIBRARY_TILE_VARIABLE})`,
    width: `calc(var(${LIBRARY_TILE_VARIABLE}) * ${ratio})`,
    flexGrow: Math.round(ratio * 100),
  }
}

/**
 * 方形裁切视图的网格模板：列宽由 CSS 变量决定，缩放时无需 React 参与。
 * 与 JS 侧 `floor((width - 24) / tile)` 的列数一致（24 = 左右 px-3 内边距；
 * 列间 gap 不参与取整，微小偏差由 1fr 列宽吸收）。
 */
export function libraryTileGridStyle(): CSSProperties {
  return {
    gridTemplateColumns: `repeat(auto-fill, minmax(var(${LIBRARY_TILE_VARIABLE}), 1fr))`,
  }
}

/**
 * 完整比例视图末尾的占位元素：吸收最后一行的剩余空间，让末行那几张图不被 flex-grow 放大。
 *
 * `style` 用于抵消它与末项之间的行距 —— 虚拟化后每行是一个独立的 flex 容器，这个元素
 * 必须是容器的子项才起作用，而行距会一并算进末行的可用宽度（详见 LocalAssetGrid 的按行
 * 虚拟化说明）。默认不传时行为与之前完全一致。
 */
export function LibraryJustifiedFiller({ style }: { style?: CSSProperties }) {
  return <span aria-hidden className="block" style={{ flexGrow: 100000, flexBasis: 0, ...style }} />
}

/**
 * 瓦片左上角选择复选框：16px、4px 圆角，悬停或选中时出现。
 *
 * 用 `span[role=checkbox]` 而非 `button`，因为本地卡壳本身就是 `<button>`，
 * 嵌套按钮是非法结构；云端卡壳是 `div`，同样兼容。
 */
export function LibraryCardCheckbox({
  selected,
  onToggle,
  label,
  disabled = false,
}: {
  selected: boolean
  onToggle: () => void
  label: string
  disabled?: boolean
}) {
  return (
    <span
      role="checkbox"
      aria-checked={selected}
      aria-label={label}
      aria-disabled={disabled || undefined}
      tabIndex={disabled ? -1 : 0}
      onClick={(event) => {
        event.stopPropagation()
        if (!disabled) onToggle()
      }}
      onKeyDown={(event) => {
        if (event.key !== ' ' && event.key !== 'Enter') return
        event.preventDefault()
        event.stopPropagation()
        if (!disabled) onToggle()
      }}
      className={`absolute left-2 top-2 z-30 flex h-[18px] w-[18px] items-center justify-center rounded-full border-[1.5px] shadow-[0_1px_3px_rgba(0,0,0,0.25)] transition-opacity ${selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'} ${disabled ? 'cursor-not-allowed' : 'cursor-pointer'}`}
      style={{
        // 不用 backdrop-blur：这张卡片是虚拟化列表里被反复挂载的，每个模糊都等于一张
        // 独立的离屏表面，而它的背景正是随滚动一起动的缩略图 —— 逐帧重采样、逐帧重糊，
        // 屏上同时有几十个时栅格线程直接顶不住（表现为快速滚动露白）。改成更高的不透明度兜底。
        backgroundColor: selected ? 'var(--primary)' : 'color-mix(in srgb, var(--background) 92%, transparent)',
        borderColor: selected ? 'var(--primary)' : 'color-mix(in srgb, var(--border) 70%, transparent)',
      }}
    >
      {selected && (
        <Check size={11} strokeWidth={3} style={{ color: 'var(--primary-foreground)' }} />
      )}
    </span>
  )
}

/** 右上角状态角标：深色半透明胶囊；warn 为白底深色。color 可覆盖文字色，background 可覆盖底色。 */
export function LibraryCardBadge({
  children,
  title,
  warn = false,
  color,
  background,
}: {
  children: ReactNode
  title?: string
  warn?: boolean
  color?: string
  /**
   * 覆盖胶囊底色（默认深色半透明、warn 为白底）。
   * 传浅色底时通常要一并传 color，否则保留默认的白色文字会读不清。
   */
  background?: string
}) {
  return (
    <span
      title={title}
      // 同上：角标也去掉了 backdrop-blur-md，改用更实的底色保证文字可读。
      className="inline-flex h-5 min-w-5 items-center justify-center gap-[3px] rounded-full px-[7px] text-[10px] font-semibold leading-none shadow-[0_1px_3px_rgba(0,0,0,0.2)]"
      style={{
        backgroundColor: background ?? (warn ? 'rgba(255,255,255,0.96)' : 'rgba(9,9,11,0.78)'),
        color: color ?? (warn ? '#18181b' : '#ffffff'),
      }}
    >
      {children}
    </span>
  )
}

/** 左下角精选心标。 */
export function LibraryCardFavorite() {
  return (
    <Heart
      size={13}
      fill="currentColor"
      aria-hidden
      className="pointer-events-none absolute bottom-2 left-2 z-10 text-white drop-shadow"
    />
  )
}

/** 「外部下方」文件名条的高度（px）。瓦片外框尺寸不变，由图片区让出这一段。 */
export const LIBRARY_CAPTION_BELOW_HEIGHT = 22

/**
 * 瓦片内层结构。文件名的两种落点只差这一处：
 * - overlay：单层，图片铺满整块瓦片，文件名浮在图上；
 * - below：上下两段 —— 图片占满余下高度，文件名条钉在底部，两者不重叠。
 *
 * 外壳尺寸（方形 / 固定高度 / 瀑布流比例）由调用方决定，这里刻意不改动它：
 * 按行、按列、按窗口的虚拟化占位高度都按原尺寸算，换落点不会让布局重排。
 *
 * 心标等贴在图片下缘的元素要放进 `image`：放进来的才会落在图片区内，
 * 否则在 below 模式下会盖住文件名条。
 */
export function LibraryCardMediaStack({
  captionBelow,
  image,
  caption,
}: {
  /** true = 文件名条落在图片外部下方；false = 保持原有的单层结构。 */
  captionBelow: boolean
  image: ReactNode
  /** below 模式下钉在底部的文件名条（一般传 `LibraryCardCaptionBelow`）。 */
  caption?: ReactNode
}) {
  if (!captionBelow) return <span className="relative block h-full w-full">{image}</span>
  return (
    <span className="flex h-full w-full flex-col">
      <span className="relative block min-h-0 flex-1">{image}</span>
      {caption}
    </span>
  )
}

/**
 * 「外部下方」的文件名条：常显、不透明、不与图片重叠。
 *
 * 底色取 `--card`（瓦片本身是 `--muted`），在图下方划出一条可读的窄带；
 * 名字过长时截断，大小固定在右侧。
 */
export function LibraryCardCaptionBelow({ name, meta }: { name: ReactNode; meta?: ReactNode }) {
  return (
    <span
      className="flex shrink-0 items-center gap-2 border-t px-2"
      style={{
        height: LIBRARY_CAPTION_BELOW_HEIGHT,
        backgroundColor: 'var(--card)',
        borderColor: 'color-mix(in srgb, var(--border) 65%, transparent)',
        color: 'var(--foreground)',
      }}
    >
      <b className="min-w-0 flex-1 truncate text-[11px] font-medium tracking-wide">{name}</b>
      {meta != null && (
        <span className="shrink-0 text-[10px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>{meta}</span>
      )}
    </span>
  )
}

/** 胶片瓦片的白色内框。 */
export function LibraryCardFilmFrame() {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-0 z-[5] rounded-[inherit] border-2 border-white/35 mix-blend-overlay"
    />
  )
}

/**
 * 底部悬停浮层：渐变背景上显示文件名与大小，悬停时淡入。
 *
 * 淡入依赖外壳上的 `group`：设置页的效果预览把外壳也照搬了，因此预览里的淡入
 * 与资源库里的一致，不需要额外的「常显」开关。
 */
export function LibraryCardCaption({ name, meta }: { name: ReactNode; meta?: ReactNode }) {
  return (
    <span
      className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex items-center gap-2 opacity-0 transition-opacity duration-150 group-hover:opacity-100"
      style={{
        padding: '28px 10px 8px',
        color: '#ffffff',
        background:
          'linear-gradient(transparent, rgba(0,0,0,0.28) 45%, rgba(0,0,0,0.78))',
      }}
    >
      <b className="truncate text-[11px] font-medium tracking-wide drop-shadow-[0_1px_2px_rgba(0,0,0,0.4)]">{name}</b>
      {meta != null && (
        <span className="shrink-0 text-[11px] opacity-80 drop-shadow-[0_1px_2px_rgba(0,0,0,0.4)]">{meta}</span>
      )}
    </span>
  )
}

/** 角标/浮层用的大小文案：MB 一位小数，未知时返回 undefined。 */
export function formatLibraryCardSize(bytes?: number | null) {
  if (!bytes || bytes <= 0) return undefined
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
