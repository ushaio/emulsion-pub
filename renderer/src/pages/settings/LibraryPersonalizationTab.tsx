// 系统设置 · 资源库 · 个性化
//
// 管的是「资源库浏览起来长什么样」，而不是某一个本地资源库怎么导入/占用磁盘：
// 这里的每一项都是整个资源库共用的一份偏好（本地资源库与云端照片库同吃），
// 所以它随资源库窗口的「选项」弹窗一起生效，也和单库设置分开放在这一栏。
//
// 这一栏的三枚预览刻意不做「示意图」，而是拿资源库自己的瓦片组件、自己的瓦片尺寸、
// 当前视图的形状拼出来的：外壳类名（`libraryCardShellClassName`）、缩略图类名
// （`libraryThumbnailClassName`）、尺寸函数、悬停浮层、角标、文件名条全部来自真身，
// 只有图片借的是 Bing 每日一图的现成壁纸（真实照片比渐变合成更接近实际观感），
// 取不到时退回渐变底色 —— 断网或链接失效都不会让预览开天窗。

import { useState, type CSSProperties } from 'react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'

import {
  LIBRARY_TILE_CAPTION_PLACEMENTS,
  type LibraryPhotoViewMode,
  type LibraryTileCaptionPlacement,
  type LibraryTileCorner,
} from '@/lib/library/view-modes'
import {
  LibraryCardBadge,
  LibraryCardCaption,
  LibraryCardCaptionBelow,
  LibraryCardFavorite,
  LibraryCardMediaStack,
  libraryCardShellClassName,
  libraryThumbnailClassName,
  libraryTileStyle,
  LIBRARY_TILE_BASE,
  LIBRARY_TILE_GAP,
  LIBRARY_TILE_VARIABLE,
} from '@/components/ui/library/index'
import { usePreferences, type LibraryLightboxScope } from '@/store/preferences'
import { RotateCcw } from 'lucide-react'
import { btnOutline, Section, SettingRow } from './shared'

/** 文件名落点的文案。与 LibraryCardCaption / LibraryCardCaptionBelow 的实际行为一一对应。 */
const PLACEMENT_LABELS: Record<LibraryTileCaptionPlacement, string> = {
  overlay: '内部（悬停显示）',
  below: '外部下方（常显）',
}

/**
 * 「大图浏览」两种占位范围的文案。取值定义在 store/preferences 的 `LibraryLightboxScope`，
 * 实际铺法是 PhotoPreviewFrame / MediaPlayerFrame 的 `absolute inset-0`（仅浏览区域）
 * 与 `fixed`（整个窗口）。
 */
const LIGHTBOX_SCOPE_OPTIONS: { value: LibraryLightboxScope; label: string }[] = [
  { value: 'window', label: '整个窗口' },
  { value: 'browse-area', label: '仅浏览区域' },
]

/** 瓦片形状两档文案：与 `libraryCardShellClassName` 的 `rounded-lg` / `rounded-none` 一一对应。 */
const CORNER_OPTIONS: { value: LibraryTileCorner; label: string }[] = [
  { value: 'rounded', label: '圆角' },
  { value: 'square', label: '直角' },
]

/** 瓦片尺寸直接读资源库那支 CSS 变量（缩放滑杆的唯一出口），预览因此与网格同尺寸。 */
const PREVIEW_TILE_SIZE = `var(${LIBRARY_TILE_VARIABLE}, ${LIBRARY_TILE_BASE}px)`

/**
 * 预览用的 Bing 每日一图壁纸（`th?id=OHR.*`）。
 *
 * 为什么把链接写死、不去拉列表：Bing 的 `HPImageArchive` 接口虽然 keyless，却不回
 * `Access-Control-Allow-Origin`（实测只有 `Vary` / `Content-Type`），页面里的 `fetch`
 * 会被 CORS 拦掉；而这些图片链接本身就能被 `<img>` 直接引用（图带 `Access-Control-Allow-Origin: *`，
 * `<img>` 更不受 CORS 约束），所以直接钉几张 —— 省掉一层代理，也不给设置页加网络依赖。
 * 想换图：把 id 换成当天 `HPImageArchive` 里任意一张的 `urlbase` 即可（见下）。
 */
const BING_IMAGE_HOST = 'https://www.bing.com'
const bingImage = (id: string, size: string) => `${BING_IMAGE_HOST}/th?id=${id}${size}`

/**
 * 预览里的三张「照片」：代号、兜底底色与 Bing 图链接。
 *
 * `ratio` 是宽高比，供「完整比例」与「瀑布流」两种视图摆出真实的瓦片形状；
 * 尺寸后缀跟着宽高比挑 —— 竖图（0.75）用 Bing 的 `_480x640` 派生，横图用 `_480x360`，
 * 两张都只有几十 KB。`fallback` 是原来的多层径向渐变，图片没到/加载失败时顶上去。
 */
const PREVIEW_PHOTOS: {
  label: string
  meta: string
  badge: string
  ratio: number
  favorite?: boolean
  url: string
  fallback: string
}[] = [
  {
    label: 'IMG_0421',
    meta: '3.2 MB',
    badge: 'JPG',
    ratio: 0.75,
    favorite: true,
    // 侏罗纪时期的菊石化石（Bing 2026-10-14 每日一图）
    url: bingImage('OHR.AmmoniteFossils_ZH-CN5825251327', '_480x640.jpg'),
    fallback: [
      'radial-gradient(80% 58% at 74% 16%, rgba(255,241,208,0.95) 0%, rgba(255,241,208,0) 62%)',
      'radial-gradient(120% 90% at 20% 92%, rgba(64,40,66,0.78) 0%, rgba(64,40,66,0) 72%)',
      'linear-gradient(200deg, #f7d9a6 0%, #e8a06a 38%, #8d5a63 72%, #463049 100%)',
    ].join(', '),
  },
  {
    label: '山海之间',
    meta: '1.8 MB',
    badge: 'JPG',
    ratio: 1.5,
    // 普利特维采湖群国家公园，克罗地亚
    url: bingImage('OHR.PlitviceAutumn_ZH-CN5646237897', '_480x360.jpg'),
    fallback: [
      'radial-gradient(70% 52% at 32% 14%, rgba(255,255,255,0.88) 0%, rgba(255,255,255,0) 64%)',
      'radial-gradient(120% 84% at 72% 94%, rgba(18,38,58,0.8) 0%, rgba(18,38,58,0) 70%)',
      'linear-gradient(200deg, #d7ecf5 0%, #8fb8cd 40%, #4a6f8f 74%, #26394f 100%)',
    ].join(', '),
  },
  {
    label: '窗前的猫',
    meta: '820 KB',
    badge: 'PNG',
    ratio: 1,
    // 曼布尔斯码头，斯旺西，威尔士
    url: bingImage('OHR.MumblesSwansea2026_ZH-CN5419531039', '_480x360.jpg'),
    fallback: [
      'radial-gradient(76% 56% at 68% 20%, rgba(255,247,230,0.92) 0%, rgba(255,247,230,0) 60%)',
      'radial-gradient(120% 92% at 24% 92%, rgba(58,40,30,0.72) 0%, rgba(58,40,30,0) 74%)',
      'linear-gradient(200deg, #f4e6d6 0%, #d9b494 45%, #906f57 78%, #4b382c 100%)',
    ].join(', '),
  },
]

export function LibraryPersonalizationTab() {
  const placement = usePreferences((state) => state.libraryCaptionPlacement)
  const showTypeBadge = usePreferences((state) => state.libraryShowTypeBadge)
  const viewMode = usePreferences((state) => state.photoViewMode)
  const lightboxScope = usePreferences((state) => state.libraryLightboxScope)
  const corners = usePreferences((state) => state.libraryTileCorners)
  const setPlacement = usePreferences((state) => state.setLibraryCaptionPlacement)
  const setShowTypeBadge = usePreferences((state) => state.setLibraryShowTypeBadge)
  const setCorners = usePreferences((state) => state.setLibraryTileCorners)
  const setLightboxScope = usePreferences((state) => state.setLibraryLightboxScope)

  const captionBelow = placement === 'below'
  const isDefault = placement === 'overlay' && showTypeBadge && lightboxScope === 'window' && corners === 'rounded'

  return (
    <div className="space-y-6">
      <Section
        title="浏览样式"
        action={
          <Button variant="outline" size="sm"
            type="button"
            className={`${btnOutline} shrink-0`}
            disabled={isDefault}
            title="恢复为默认：文件名在内部悬停显示、显示文件类型角标、瓦片为圆角、大图铺满整个窗口"
            onClick={() => {
              setPlacement('overlay')
              setShowTypeBadge(true)
              setCorners('rounded')
              setLightboxScope('window')
            }}
          >
            <RotateCcw size={13} />
            恢复默认
          </Button>
        }
      >
        {/* 效果预览：外壳、角标、文件名条全部取自资源库真实瓦片组件，尺寸取网格那支
            CSS 变量（跟着缩放滑杆走），形状跟着当前视图（方形裁切 / 完整比例 / 瀑布流）。
            「内部」那一档保持真身的悬停行为，所以这里看到的淡入就是资源库里的淡入。
            图片用 Bing 每日一图，加载失败时自动退回渐变底。 */}
        <div className="flex flex-wrap items-start pb-1" style={{ gap: LIBRARY_TILE_GAP }}>
          {PREVIEW_PHOTOS.map((photo) => (
            <TilePreview
              key={photo.label}
              photo={photo}
              viewMode={viewMode}
              captionBelow={captionBelow}
              showTypeBadge={showTypeBadge}
              corners={corners}
            />
          ))}
        </div>

        <div className="divide-y divide-border/40">
          <SettingRow
            title="文件名位置"
            action={
              <SegmentedTabs
                semantic="radio"
                size="sm"
                fill={false}
                ariaLabel="文件名位置"
                value={placement}
                options={LIBRARY_TILE_CAPTION_PLACEMENTS.map((value) => ({ value, label: PLACEMENT_LABELS[value] }))}
                onChange={setPlacement}
              />
            }
          />

          <SettingRow
            title="文件类型角标"
            action={
              <Switch
                aria-label="显示文件类型角标"
                checked={showTypeBadge}
                onCheckedChange={(checked) => setShowTypeBadge(checked)}
              />
            }
          />

          <SettingRow
            title="瓦片形状"
            action={
              <SegmentedTabs
                semantic="radio"
                size="sm"
                fill={false}
                ariaLabel="瓦片形状"
                value={corners}
                options={CORNER_OPTIONS}
                onChange={setCorners}
              />
            }
          />

          <SettingRow
            title="大图浏览"
            action={
              <SegmentedTabs
                semantic="radio"
                size="sm"
                fill={false}
                ariaLabel="大图浏览的占位范围"
                value={lightboxScope}
                options={LIGHTBOX_SCOPE_OPTIONS}
                onChange={setLightboxScope}
              />
            }
          />
        </div>
      </Section>
    </div>
  )
}

/**
 * 一枚静态瓦片预览。
 *
 * 外壳直接用资源库导出的 `libraryCardShellClassName`（与本地/云端网格同一份），
 * 内层结构、缩略图类名、角标、心标、文件名条也都是资源库的真组件，因此「预览」不会
 * 与实际观感分叉 —— 尤其是网格早已去掉的投影与悬停抬升，预览里也不该再有。
 * 图片是 Bing 每日一图的真实照片（设置页不该为了预览往仓库里塞图片资源），
 * 加载失败就退回那张渐变底。左上角的选择框刻意不画 —— 那是操作控件，不是「显示效果」。
 */
function TilePreview({ photo, viewMode, captionBelow, showTypeBadge, corners }: {
  photo: (typeof PREVIEW_PHOTOS)[number]
  viewMode: LibraryPhotoViewMode
  captionBelow: boolean
  showTypeBadge: boolean
  corners: LibraryTileCorner
}) {
  const [imageFailed, setImageFailed] = useState(false)

  // 与 LocalAssetGrid 的 shellStyle 同源：裁切为方形、完整比例按比例放宽、瀑布流按比例定高。
  const shellStyle: CSSProperties =
    viewMode === 'fit'
      ? { width: `calc(${PREVIEW_TILE_SIZE} * ${photo.ratio})`, height: PREVIEW_TILE_SIZE }
      : viewMode === 'masonry'
        ? { width: PREVIEW_TILE_SIZE, aspectRatio: photo.ratio }
        : { width: PREVIEW_TILE_SIZE, height: PREVIEW_TILE_SIZE }

  return (
    <span
      className={libraryCardShellClassName('block shrink-0', corners)}
      style={{ ...libraryTileStyle(), ...shellStyle }}
    >
      <LibraryCardMediaStack
        captionBelow={captionBelow}
        caption={<LibraryCardCaptionBelow name={photo.label} meta={photo.meta} />}
        image={
          <>
            {/* 渐变底始终在下面：图片没到、加载中或链接失效时由它顶上。 */}
            <span aria-hidden className="absolute inset-0" style={{ backgroundImage: photo.fallback }} />
            {!imageFailed && (
              // 缩略图类名与网格同源；真身里它是瓦片内唯一的流内元素，预览底下还压着
              // 那层渐变底，所以额外 absolute 铺满，保证图片仍然盖在渐变之上。
              <img
                alt=""
                aria-hidden
                draggable={false}
                decoding="async"
                src={photo.url}
                onError={() => setImageFailed(true)}
                className={`absolute inset-0 ${libraryThumbnailClassName(viewMode)}`}
              />
            )}
            {photo.favorite && <LibraryCardFavorite />}
          </>
        }
      />
      <span className="absolute right-2 top-2 z-20 flex items-center gap-1">
        {showTypeBadge && <LibraryCardBadge>{photo.badge}</LibraryCardBadge>}
      </span>
      {!captionBelow && <LibraryCardCaption name={photo.label} meta={photo.meta} />}
    </span>
  )
}
