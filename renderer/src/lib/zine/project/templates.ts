import { getSpreadSize } from '@/lib/zine/layout/page-sizes'
import { DEFAULT_BLEED_MM, getProjectBleedMm } from '@/lib/zine/pdf/print'
import type { ImageSlot, Spread, TemplateDef, TextSlot, ZineAsset, ZineProject, ZineQuickBookStyle, ZineQuickSpreadLayout, ZineSpreadRole } from '@/lib/zine/types'

function createZineId() {
  return crypto.randomUUID?.() ?? `zine_${Date.now()}_${Math.random().toString(36).slice(2)}`
}

const margin = 12
const gap = 8

function spreadX(page: 'left' | 'right', pageW: number, x: number) {
  return page === 'right' ? pageW + x : x
}

function imageSlot(page: 'left' | 'right', pageW: number, x: number, y: number, w: number, h: number, zIndex: number): ImageSlot {
  return { id: createZineId(), kind: 'image', page, x: spreadX(page, pageW, x), y, w, h, rotation: 0, zIndex, assetId: null, imageTransform: { scale: 1, offsetX: 0, offsetY: 0, rotation: 0 } }
}

function textSlot(page: 'left' | 'right', pageW: number, x: number, y: number, w: number, h: number, zIndex: number): TextSlot {
  return { id: createZineId(), kind: 'text', page, x: spreadX(page, pageW, x), y, w, h, rotation: 0, zIndex, content: '', align: 'left', verticalAlign: 'top', fontSize: 18, lineHeight: 1.25, color: '#111111', fontFamily: 'serif' }
}

function imageGrid(page: 'left' | 'right', pageW: number, pageH: number, columns: number, rows: number, startZIndex: number) {
  const cellW = (pageW - margin * 2 - gap * (columns - 1)) / columns
  const cellH = (pageH - margin * 2 - gap * (rows - 1)) / rows
  return Array.from({ length: columns * rows }, (_, index) => {
    const column = index % columns
    const row = Math.floor(index / columns)
    return imageSlot(
      page,
      pageW,
      margin + column * (cellW + gap),
      margin + row * (cellH + gap),
      cellW,
      cellH,
      startZIndex + index,
    )
  })
}

// 供编辑器"添加图片框/文本框"使用：在指定页居中放置一个默认尺寸的槽位
export function createImageSlot(page: 'left' | 'right', pageW: number, pageH: number, zIndex: number): ImageSlot {
  const w = Math.min(80, pageW - margin * 2)
  const h = Math.min(60, pageH - margin * 2)
  return imageSlot(page, pageW, (pageW - w) / 2, (pageH - h) / 2, w, h, zIndex)
}

export function createTextSlot(page: 'left' | 'right', pageW: number, pageH: number, zIndex: number): TextSlot {
  const w = Math.min(90, pageW - margin * 2)
  const slot = textSlot(page, pageW, (pageW - w) / 2, pageH / 2 - 12, w, 24, zIndex)
  return { ...slot, content: '' }
}

// 满版/封面类模板把图片延伸进出血区，裁切后才不会留白边
export const ZINE_TEMPLATES: TemplateDef[] = [
  { id: 'single-photo-full', nameKey: 'admin.zine_template_single_full', pageLayout: 'single', buildSlots: (w, h) => [imageSlot('left', w, margin, margin, w - margin * 2, h - margin * 2, 1), imageSlot('right', w, margin, margin, w - margin * 2, h - margin * 2, 2)] },
  { id: 'spread-full-bleed', nameKey: 'admin.zine_template_full_bleed', pageLayout: 'single', buildSlots: (w, h, bleed = DEFAULT_BLEED_MM) => [imageSlot('left', w, -bleed, -bleed, w * 2 + bleed * 2, h + bleed * 2, 1)] },
  { id: 'two-up', nameKey: 'admin.zine_template_two_up', pageLayout: 'two-up', buildSlots: (w, h) => [...imageGrid('left', w, h, 1, 2, 1), ...imageGrid('right', w, h, 1, 2, 3)] },
  { id: 'triptych', nameKey: 'admin.zine_template_triptych', pageLayout: 'two-up', buildSlots: (w, h) => [imageSlot('left', w, margin, margin, w - margin * 2, h - margin * 2, 1), imageSlot('right', w, margin, margin, w - margin * 2, (h - margin * 2 - gap) / 2, 2), imageSlot('right', w, margin, margin + (h - margin * 2 + gap) / 2, w - margin * 2, (h - margin * 2 - gap) / 2, 3)] },
  { id: 'triptych-mirror', nameKey: 'admin.zine_template_triptych_mirror', pageLayout: 'two-up', buildSlots: (w, h) => [...imageGrid('left', w, h, 1, 2, 1), imageSlot('right', w, margin, margin, w - margin * 2, h - margin * 2, 3)] },
  { id: 'four-column', nameKey: 'admin.zine_template_four_column', pageLayout: 'two-up', buildSlots: (w, h) => [...imageGrid('left', w, h, 2, 1, 1), ...imageGrid('right', w, h, 2, 1, 3)] },
  { id: 'eight-photo-grid', nameKey: 'admin.zine_template_eight_grid', pageLayout: 'two-up', buildSlots: (w, h) => [...imageGrid('left', w, h, 2, 2, 1), ...imageGrid('right', w, h, 2, 2, 5)] },
  { id: 'text-left-photo-right', nameKey: 'admin.zine_template_text_photo', pageLayout: 'text-photo', buildSlots: (w, h) => [textSlot('left', w, margin, margin, w - margin * 2, 56, 1), imageSlot('right', w, margin, margin, w - margin * 2, h - margin * 2, 2)] },
  {
    id: 'hero-caption',
    nameKey: 'admin.zine_template_hero_caption',
    pageLayout: 'text-photo',
    buildSlots: (w, h) => (['left', 'right'] as const).flatMap((page, pageIndex) => {
      const contentH = h - margin * 2 - gap
      const imageH = contentH * 0.74
      return [
        imageSlot(page, w, margin, margin, w - margin * 2, imageH, pageIndex * 2 + 1),
        { ...textSlot(page, w, margin, margin + imageH + gap, w - margin * 2, contentH - imageH, pageIndex * 2 + 2), fontSize: 12 },
      ]
    }),
  },
  {
    id: 'editorial-story',
    nameKey: 'admin.zine_template_editorial_story',
    pageLayout: 'text-photo',
    buildSlots: (w, h) => {
      const contentH = h - margin * 2 - gap
      const leadH = contentH * 0.34
      const photoH = contentH * 0.64
      return [
        { ...textSlot('left', w, margin, margin, w - margin * 2, leadH, 1), fontSize: 24 },
        imageSlot('left', w, margin, margin + leadH + gap, w - margin * 2, contentH - leadH, 2),
        imageSlot('right', w, margin, margin, w - margin * 2, photoH, 3),
        { ...textSlot('right', w, margin, margin + photoH + gap, w - margin * 2, contentH - photoH, 4), fontSize: 13 },
      ]
    },
  },
  {
    id: 'spread-title',
    nameKey: 'admin.zine_template_spread_title',
    pageLayout: 'text-photo',
    buildSlots: (w, h, bleed = DEFAULT_BLEED_MM) => [
      imageSlot('left', w, -bleed, -bleed, w * 2 + bleed * 2, h + bleed * 2, 1),
      { ...textSlot('left', w, margin, h * 0.42, w * 2 - margin * 2, 36, 2), align: 'center' as const, fontSize: 30, color: '#ffffff' },
    ],
  },
]

// 封面模板不进入"新增跨页"模板库，仅由添加封面动作使用：
// 右半=封面（满版图 + 标题），左半=封底（底部落款）
export const ZINE_COVER_TEMPLATE: TemplateDef = {
  id: 'cover-title',
  nameKey: 'admin.zine_template_cover',
  pageLayout: 'cover',
  buildSlots: (w, h, bleed = DEFAULT_BLEED_MM) => [
    imageSlot('right', w, -bleed, -bleed, w + bleed * 2, h + bleed * 2, 1),
    { ...textSlot('right', w, margin, h * 0.62, w - margin * 2, 30, 2), align: 'center' as const, fontSize: 28, color: '#ffffff' },
    { ...textSlot('left', w, margin, h - margin - 16, w - margin * 2, 16, 3), align: 'center' as const, fontSize: 11, color: '#111111' },
  ],
}

export function buildSpreadFromTemplate(templateId: string, pageW: number, pageH: number, options: { role?: ZineSpreadRole; bleedMm?: number } = {}) {
  const template = templateId === ZINE_COVER_TEMPLATE.id ? ZINE_COVER_TEMPLATE : ZINE_TEMPLATES.find((item) => item.id === templateId) ?? ZINE_TEMPLATES[0]
  const role = options.role ?? (template.pageLayout === 'cover' ? 'cover' : undefined)
  return { id: createZineId(), templateId: template.id, ...(role ? { role } : {}), slots: template.buildSlots(pageW, pageH, options.bleedMm) }
}

// ---------------------------------------------------------------------------
// 快捷成书
//
// 快捷模式只做一件事：按用户选定的照片顺序，把横竖比例不同的照片装进一套
// 可预测的版式里。所有坐标都是跨页坐标（左页 0..pageW，右页 pageW..spreadW），
// 满版槽位允许伸进出血区（-bleed）。
// ---------------------------------------------------------------------------

export interface ZineQuickBookStyleDef {
  id: ZineQuickBookStyle
  labelKey: string
  descriptionKey: string
}

/** 三种成书节奏：留白 / 叙事 / 满版。顺序即快捷面板的展示顺序。 */
export const ZINE_QUICK_BOOK_STYLES: ZineQuickBookStyleDef[] = [
  { id: 'airy', labelKey: 'admin.zine_quick_style_airy', descriptionKey: 'admin.zine_quick_style_airy_desc' },
  { id: 'journey', labelKey: 'admin.zine_quick_style_journey', descriptionKey: 'admin.zine_quick_style_journey_desc' },
  { id: 'bleed', labelKey: 'admin.zine_quick_style_bleed', descriptionKey: 'admin.zine_quick_style_bleed_desc' },
]

export interface ZineQuickLayoutDef {
  id: ZineQuickSpreadLayout
  labelKey: string
  /** 版式容量；不足以容纳当前照片时禁用。 */
  capacity: number
}

export const ZINE_QUICK_SPREAD_LAYOUTS: ZineQuickLayoutDef[] = [
  { id: 'pair', labelKey: 'admin.zine_quick_layout_pair', capacity: 2 },
  { id: 'hero', labelKey: 'admin.zine_quick_layout_hero', capacity: 3 },
  // 满版：一张照片时跨页铺满，两张时左右页各自铺满。
  { id: 'full', labelKey: 'admin.zine_quick_layout_full', capacity: 2 },
  { id: 'grid', labelKey: 'admin.zine_quick_layout_grid', capacity: 4 },
]

export const QUICK_BOOK_TEMPLATE_PREFIX = 'quick-book-'
export const QUICK_LAYOUT_TEMPLATE_PREFIX = 'quick-layout-'

interface SlotRect { x: number; y: number; w: number; h: number }

/** 有可读尺寸与图片地址的素材才进入自动成书；坏素材留在素材栏，不产生空槽位。 */
export function isComposableAsset(asset: ZineAsset) {
  return Number.isFinite(asset.width) && asset.width > 0
    && Number.isFinite(asset.height) && asset.height > 0
    && Boolean(asset.fullUrl || asset.previewUrl)
}

function pageBox(side: 'left' | 'right', pageW: number, pageH: number, inset: number): SlotRect {
  const origin = side === 'right' ? pageW : 0
  return { x: origin + inset, y: inset, w: pageW - inset * 2, h: pageH - inset * 2 }
}

function fullSpreadBox(pageW: number, pageH: number, bleed: number): SlotRect {
  return { x: -bleed, y: -bleed, w: pageW * 2 + bleed * 2, h: pageH + bleed * 2 }
}

/** 在容器内等比完整放入一张照片（contain），并保持居中。 */
function fitRect(area: SlotRect, asset: ZineAsset): SlotRect {
  const scale = Math.min(area.w / asset.width, area.h / asset.height)
  const w = asset.width * scale
  const h = asset.height * scale
  return { x: area.x + (area.w - w) / 2, y: area.y + (area.h - h) / 2, w, h }
}

function rectSlot(pageW: number, rect: SlotRect, zIndex: number, assetId: string | null, page?: 'left' | 'right'): ImageSlot {
  return {
    id: createZineId(),
    kind: 'image',
    page: page ?? (rect.x + rect.w / 2 >= pageW ? 'right' : 'left'),
    x: rect.x,
    y: rect.y,
    w: rect.w,
    h: rect.h,
    rotation: 0,
    zIndex,
    assetId,
    imageTransform: { scale: 1, offsetX: 0, offsetY: 0, rotation: 0 },
  }
}

function pairSlots(photos: ZineAsset[], pageW: number, pageH: number, marginRatio: number): ImageSlot[] {
  const inset = Math.min(pageW, pageH) * marginRatio
  return photos.slice(0, 2).flatMap((asset, index) => {
    const side = index === 0 ? 'left' : 'right'
    return [rectSlot(pageW, fitRect(pageBox(side, pageW, pageH, inset), asset), index + 1, asset.id, side)]
  })
}

function journeySlots(photos: ZineAsset[], pageW: number, pageH: number): ImageSlot[] {
  const inset = Math.min(pageW, pageH) * 0.1
  const gap = Math.min(pageW, pageH) * 0.05
  const rightX = pageW + inset
  const contentW = pageW - inset * 2
  const contentH = pageH - inset * 2
  const slots: ImageSlot[] = []
  if (photos[0]) slots.push(rectSlot(pageW, fitRect(pageBox('left', pageW, pageH, inset), photos[0]), 1, photos[0].id, 'left'))
  if (photos[1]) {
    const area: SlotRect = photos.length >= 3
      ? { x: rightX, y: inset, w: contentW, h: (contentH - gap) / 2 }
      : { x: rightX, y: inset, w: contentW, h: contentH }
    slots.push(rectSlot(pageW, fitRect(area, photos[1]), 2, photos[1].id, 'right'))
  }
  if (photos[2]) {
    const area: SlotRect = { x: rightX, y: inset + (contentH + gap) / 2, w: contentW, h: (contentH - gap) / 2 }
    slots.push(rectSlot(pageW, fitRect(area, photos[2]), 3, photos[2].id, 'right'))
  }
  return slots
}

function bleedSlots(photos: ZineAsset[], pageW: number, pageH: number, bleed: number): ImageSlot[] {
  if (photos.length === 1) {
    // 只剩一张时用跨页满版：横构图不必硬塞进单页，裁切更少、收尾也更有力。
    return [rectSlot(pageW, fullSpreadBox(pageW, pageH, bleed), 1, photos[0].id, 'left')]
  }
  return photos.slice(0, 2).flatMap((asset, index) => {
    const side = index === 0 ? 'left' : 'right'
    // 满版槽位直接取整页 + 出血框，渲染层的 cover 裁切负责铺满；
    // 不能先按照片比例 contain，否则横竖比例不一致时会留下白边。
    return [rectSlot(pageW, pageBox(side, pageW, pageH, -bleed), index + 1, asset.id, side)]
  })
}

function gridSlots(photos: ZineAsset[], pageW: number, pageH: number): ImageSlot[] {
  const inset = Math.min(pageW, pageH) * 0.09
  const gap = Math.min(pageW, pageH) * 0.04
  const cellW = (pageW * 2 - inset * 2 - gap) / 2
  const cellH = (pageH - inset * 2 - gap) / 2
  return photos.slice(0, 4).flatMap((asset, index) => {
    // 2×2 按阅读顺序落格：先左页上下，再右页上下，照片序号不变。
    const column = Math.floor(index / 2)
    const row = index % 2
    const area: SlotRect = {
      x: inset + column * (cellW + gap),
      y: inset + row * (cellH + gap),
      w: cellW,
      h: cellH,
    }
    return [rectSlot(pageW, fitRect(area, asset), index + 1, asset.id)]
  })
}

function buildStyleSlots(photos: ZineAsset[], style: ZineQuickBookStyle, pageW: number, pageH: number, bleed: number): ImageSlot[] {
  if (style === 'bleed') return bleedSlots(photos, pageW, pageH, bleed)
  if (style === 'journey') return journeySlots(photos, pageW, pageH)
  return pairSlots(photos, pageW, pageH, 0.14)
}

function buildQuickCover(project: ZineProject, asset: ZineAsset | undefined, style: ZineQuickBookStyle, pageW: number, pageH: number, bleed: number): Spread {
  const inset = Math.min(pageW, pageH) * 0.1
  const title = project.title.trim()
  const imageArea: SlotRect = style === 'bleed'
    ? pageBox('right', pageW, pageH, -bleed)
    : { x: pageW + inset, y: inset, w: pageW - inset * 2, h: pageH * 0.64 - inset }
  const image = rectSlot(pageW, asset && style !== 'bleed' ? fitRect(imageArea, asset) : imageArea, 1, asset?.id ?? null, 'right')
  const titleSlot: TextSlot = {
    ...textSlot('right', pageW, inset, pageH * 0.72, pageW - inset * 2, pageH * 0.2, 2),
    content: title,
    align: style === 'journey' ? 'left' : 'center',
    fontFamily: style === 'journey' ? 'sans-serif' : 'serif',
    // Scale to the physical page and leave room for long CJK titles.
    // 取整：字号是 pt 数值，界面上按整数展示、按 2pt 步进，算出来的小数没有意义。
    fontSize: Math.round(Math.min(30, pageW * 0.18, (pageW - inset * 2) * 2.83 / Math.max(8, Math.ceil([...title].length / 2)))),
    color: style === 'bleed' ? '#ffffff' : '#111111',
  }
  return { id: createZineId(), templateId: ZINE_COVER_TEMPLATE.id, role: 'cover', slots: [image, titleSlot] }
}

/** Small style previews use actual assets and the same layout engine as the finished book. */
export function previewQuickStyle(project: ZineProject, style: ZineQuickBookStyle): Spread {
  const { pageW, pageH } = getSpreadSize(project.pageSize, project.pageOrientation, project.customSizeMm)
  const count = style === 'journey' ? 3 : 2
  const photos = project.assets.filter(isComposableAsset).slice(0, count)
  return { id: `preview-${style}`, templateId: `${QUICK_BOOK_TEMPLATE_PREFIX}${style}`, role: 'content', slots: buildStyleSlots(photos, style, pageW, pageH, getProjectBleedMm(project)) }
}

/**
 * 按照片顺序自动成书：第一张照片做封面，其余按风格逐跨页排入内页。
 * 无照片返回空集合（store 拒绝应用）；单张只生成封面，不插入空图片框。
 */
export function composeQuickBook(
  project: ZineProject,
  style: ZineQuickBookStyle,
  assets: ZineAsset[] = project.assets,
): Spread[] {
  const { pageW, pageH } = getSpreadSize(project.pageSize, project.pageOrientation, project.customSizeMm)
  const bleed = getProjectBleedMm(project)
  const photos = assets.filter(isComposableAsset)
  if (!photos.length) return []
  const cover = buildQuickCover(project, photos[0], style, pageW, pageH, bleed)
  const rest = photos.slice(1)
  if (!rest.length) {
    return [cover]
  }

  const batchSize = style === 'bleed' ? 2 : style === 'journey' ? 3 : 2
  const spreads: Spread[] = []
  for (let start = 0; start < rest.length; start += batchSize) {
    const batch = rest.slice(start, start + batchSize)
    spreads.push({
      id: createZineId(),
      role: 'content',
      templateId: `${QUICK_BOOK_TEMPLATE_PREFIX}${style}`,
      slots: buildStyleSlots(batch, style, pageW, pageH, bleed),
    })
  }
  return [cover, ...spreads]
}

/** 上一次快捷成书留在页面上的照片，按阅读顺序（左页 → 右页，先上后下）。 */
export function getSpreadPhotoAssets(spread: Spread, assets: ZineAsset[]): ZineAsset[] {
  const byId = new Map(assets.map((asset) => [asset.id, asset]))
  return spread.slots
    .filter((slot): slot is ImageSlot => slot.kind === 'image' && Boolean(slot.assetId))
    .slice()
    .sort((left, right) => {
      const pageDelta = (left.page === 'right' ? 1 : 0) - (right.page === 'right' ? 1 : 0)
      return pageDelta || left.y - right.y || left.x - right.x || left.zIndex - right.zIndex
    })
    .flatMap((slot) => {
      const asset = slot.assetId ? byId.get(slot.assetId) : undefined
      return asset ? [asset] : []
    })
}

/** 快捷面板回显：模板 id 优先，其次看项目记住的风格。 */
export function getQuickSpreadLayout(spread: Spread): ZineQuickSpreadLayout {
  if (spread.templateId.startsWith(`${QUICK_LAYOUT_TEMPLATE_PREFIX}`)) {
    const layout = spread.templateId.slice(QUICK_LAYOUT_TEMPLATE_PREFIX.length)
    if (layout === 'pair' || layout === 'hero' || layout === 'full' || layout === 'grid') return layout
  }
  if (spread.templateId === `${QUICK_BOOK_TEMPLATE_PREFIX}journey`) return 'hero'
  if (spread.templateId === `${QUICK_BOOK_TEMPLATE_PREFIX}bleed`) return 'full'
  return 'pair'
}

/** 只重排当前跨页；容量不足或包含锁定元素时保持原样，绝不移走照片。 */
export function buildQuickLayoutSpread(
  spread: Spread,
  layout: ZineQuickSpreadLayout,
  pageW: number,
  pageH: number,
  bleed: number,
  assets: ZineAsset[],
): Spread {
  const photos = getSpreadPhotoAssets(spread, assets)
  const capacity = ZINE_QUICK_SPREAD_LAYOUTS.find((item) => item.id === layout)?.capacity ?? 0
  if (photos.length > capacity || !photos.length || !photos.every(isComposableAsset) || spread.slots.some((slot) => slot.locked)) return spread
  const slots = layout === 'full'
    ? bleedSlots(photos.slice(0, 2), pageW, pageH, bleed)
    : layout === 'grid'
      ? gridSlots(photos, pageW, pageH)
      : layout === 'hero'
        ? journeySlots(photos, pageW, pageH)
        : pairSlots(photos, pageW, pageH, 0.12)
  return { ...spread, templateId: `${QUICK_LAYOUT_TEMPLATE_PREFIX}${layout}`, slots }
}
