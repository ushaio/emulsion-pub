/**
 * 资源库浏览的展示取值。
 *
 * 云端照片库与本地资源库共用同一个持久化偏好（store/preferences 的 photoViewMode），
 * 所以取值本身放在这里：它既不是某一端的文案，也不属于某一个组件。
 * 对应的图标与文案在 components/ui/library/photo-view-options.ts，两端工具栏都从那里取。
 *
 * 后两项（文件名落点、文件类型角标）是「设置 → 资源库 → 个性化」的取值：它们同样是
 * 整个资源库共用、而不是单个本地资源库自己的设置，所以与视图模式放在同一处。
 */
export type LibraryPhotoViewMode = 'crop' | 'fit' | 'masonry'

/** 工具栏里的显示顺序：裁切填充 → 完整比例 → 瀑布流。 */
export const LIBRARY_PHOTO_VIEW_MODES: readonly LibraryPhotoViewMode[] = ['crop', 'fit', 'masonry']

/**
 * 瓦片上文件名的落点：
 * - overlay：目前的效果 —— 以底部渐变浮层压在图片上，悬停时才出现；
 * - below：图片**外部下方**常显的窄条，位于图片之下、瓦片之内（图片因此矮一截，瓦片外框尺寸不变）。
 */
export type LibraryTileCaptionPlacement = 'overlay' | 'below'

/** 设置里的显示顺序：内部（当前）→ 外部下方。 */
export const LIBRARY_TILE_CAPTION_PLACEMENTS: readonly LibraryTileCaptionPlacement[] = ['overlay', 'below']

/**
 * 瓦片圆角：
 * - rounded：目前的效果 —— 8px 圆角（`rounded-lg`）；
 * - square：直角（`rounded-none`），四格密铺时接缝更硬，接近胶片接触印相 / 灯箱的排法。
 *
 * 它只改外壳的圆角：文件名浮层、选中描边（`rounded-[inherit]`）会跟着一起变。
 */
export type LibraryTileCorner = 'rounded' | 'square'

/** 设置里的显示顺序：圆角（当前）→ 直角。 */
export const LIBRARY_TILE_CORNERS: readonly LibraryTileCorner[] = ['rounded', 'square']
