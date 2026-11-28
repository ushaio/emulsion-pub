/**
 * 资源库检索结果的缩略图卡片：`library_search_assets` 的工具输出直接渲染成图。
 *
 * 视觉与交互规范：
 * 1. 以图为主：默认不显示文件名，仅在 title / aria-label / 查看器中保留。
 * 2. 头部自然表述：「10 月 17 日添加的 2 张照片」或「最近添加 · 30 张」；截断时「还有 N 张未显示」。
 * 3. 友好日期格式：今天 / 昨天 / 10 月 17 日 周五；跨年带年份；英文环境对应格式，附该日张数。
 * 4. 失败库弱化提示：仅一行「“XXX”暂时无法读取」，不展示路径与原始报错。
 * 5. 网格布局：1:1 正方形 cover 避免竖图过度裁切；单图/双图舒适画幅；超出 8 张折叠并支持展开全部。
 * 6. 多库层级：多库展示库分组标题与当前打开徽标；单库不出现库名。
 * 7. 可访问性与反馈：Tab / Enter / 空格键盘可达，focus-visible 清晰焦点环，加载骨架屏，失败 ImageOff 占位。
 * 8. 勾选与暂存：宿主传 `onStageItems` 时瓦片左上角出现复选框、单库卡片头 / 多库分组标题右侧出现全选，
 *    勾选后底部浮出「已选 N 张 · 加入暂存区 · 取消」工具条（sticky，随视口停留）。
 */
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, ChevronUp, FolderArchive, Check, ImageOff, Plus } from 'lucide-react'
import { useLanguage } from '@/contexts/LanguageContext'
import {
  buildLibrarySearchGroups,
  libraryItemDate,
  type LibrarySearchItem,
  type LibrarySearchToolResult,
} from '@/lib/ai-assistant/tools/library-result'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { ImageViewer } from '@/components/ai/image/ImageViewer'
import {
  LibraryCardBadge,
  LibraryCardCaption,
  LibraryCardCaptionBelow,
  LibraryCardFavorite,
  LibraryCardMediaStack,
  formatLibraryCardSize,
  libraryCardShellClassName,
  libraryThumbnailClassName,
  libraryTileStyle,
} from '@/components/ui/library/LibraryGridCard'
import { usePreferences } from '@/store/preferences'
import type { LibraryPhotoViewMode } from '@/lib/library/view-modes'
import './LibrarySearchResults.css'

const COLLAPSED_ITEM_LIMIT = 8

/** 解析 YYYY-MM-DD 字符串为年月日数值。 */
function parseLocalDateParts(dateStr: string): { year: number, month: number, day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr.trim())
  if (!match) return null
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) }
}

/**
 * 友好日期格式化：
 * 今天 / 昨天 / 10 月 17 日 周五；跨年时带年份；英文环境对应格式。
 */
function formatFriendlyDay(dateStr: string, language: 'zh' | 'en'): string {
  if (!dateStr) return language === 'zh' ? '时间未知' : 'Date unknown'
  const parts = parseLocalDateParts(dateStr)
  if (!parts) return dateStr

  const now = new Date()
  const todayYear = now.getFullYear()
  const isToday = parts.year === todayYear && parts.month === (now.getMonth() + 1) && parts.day === now.getDate()
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  const isYesterday = parts.year === yesterday.getFullYear() && parts.month === (yesterday.getMonth() + 1) && parts.day === yesterday.getDate()

  const targetDate = new Date(parts.year, parts.month - 1, parts.day)
  const dayOfWeek = targetDate.getDay()

  if (language === 'zh') {
    const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
    const weekday = weekdays[dayOfWeek]
    if (isToday) return '今天'
    if (isYesterday) return '昨天'
    if (parts.year === todayYear) {
      return `${parts.month} 月 ${parts.day} 日 ${weekday}`
    }
    return `${parts.year} 年 ${parts.month} 月 ${parts.day} 日 ${weekday}`
  }

  const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const weekday = weekdays[dayOfWeek]
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const month = months[parts.month - 1]
  if (isToday) return 'Today'
  if (isYesterday) return 'Yesterday'
  if (parts.year === todayYear) {
    return `${month} ${parts.day}, ${weekday}`
  }
  return `${month} ${parts.day}, ${parts.year}, ${weekday}`
}

/**
 * 卡片顶部自然标题：
 * 单日：「10 月 17 日添加的 2 张照片」或「今天拍摄的 5 张照片」
 * 多日：「最近添加 · 30 张」或「最近拍摄 · 30 张」
 */
function getNaturalTitle({
  result,
  allDates,
  language,
}: {
  result: LibrarySearchToolResult
  allDates: string[]
  language: 'zh' | 'en'
}): string {
  const zh = language === 'zh'
  const isCaptured = result.sort === 'captured'
  const total = result.total
  // 标题按这一轮实际检索的媒体类型给词：照片 / 视频 / 素材（all）。历史消息缺省按照片。
  const mediaType = result.mediaType ?? 'photo'
  const nounZh = mediaType === 'video' ? '个视频' : mediaType === 'all' ? '个素材' : '张照片'
  const nounEn = mediaType === 'video' ? 'video' : mediaType === 'all' ? 'item' : 'photo'

  if (allDates.length === 1 && allDates[0]) {
    const parts = parseLocalDateParts(allDates[0])
    if (parts) {
      const now = new Date()
      const todayYear = now.getFullYear()
      const isToday = parts.year === todayYear && parts.month === (now.getMonth() + 1) && parts.day === now.getDate()
      const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
      const isYesterday = parts.year === yesterday.getFullYear() && parts.month === (yesterday.getMonth() + 1) && parts.day === yesterday.getDate()

      if (zh) {
        let dayPrefix = ''
        if (isToday) {
          dayPrefix = '今天'
        } else if (isYesterday) {
          dayPrefix = '昨天'
        } else if (parts.year === todayYear) {
          dayPrefix = `${parts.month} 月 ${parts.day} 日`
        } else {
          dayPrefix = `${parts.year} 年 ${parts.month} 月 ${parts.day} 日`
        }
        return isCaptured
          ? `${dayPrefix}拍摄的 ${total} ${nounZh}`
          : `${dayPrefix}添加的 ${total} ${nounZh}`
      }

      if (isToday) {
        return isCaptured
          ? `${total} ${nounEn}${total === 1 ? '' : 's'} taken today`
          : `${total} ${nounEn}${total === 1 ? '' : 's'} added today`
      }
      if (isYesterday) {
        return isCaptured
          ? `${total} ${nounEn}${total === 1 ? '' : 's'} taken yesterday`
          : `${total} ${nounEn}${total === 1 ? '' : 's'} added yesterday`
      }
      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
      const month = months[parts.month - 1]
      const formattedDate = parts.year === todayYear
        ? `${month} ${parts.day}`
        : `${month} ${parts.day}, ${parts.year}`
      return isCaptured
        ? `${total} ${nounEn}${total === 1 ? '' : 's'} taken on ${formattedDate}`
        : `${total} ${nounEn}${total === 1 ? '' : 's'} added on ${formattedDate}`
    }
  }

  if (zh) {
    return isCaptured
      ? `最近拍摄 · ${total} ${nounZh}`
      : `最近添加 · ${total} ${nounZh}`
  }
  return isCaptured
    ? `Recently taken · ${total} ${nounEn}${total === 1 ? '' : 's'}`
    : `Recently added · ${total} ${nounEn}${total === 1 ? '' : 's'}`
}

/**
 * 缩略图：未加载时显示骨架屏，失败时显示 ImageOff 占位。
 *
 * 图片本身的适配规则借资源库的 `libraryThumbnailClassName` —— 三个视图模式在资源库里
 * 的瓦片尺寸不同、图片都是铺满，这里只要跟随同一个类名就够了。
 */
function LibrarySearchThumb({ item, viewMode }: { item: LibrarySearchItem, viewMode: LibraryPhotoViewMode }) {
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)

  if (failed || !item.thumb) {
    return (
      <span className="library-search-tile__placeholder" aria-hidden="true">
        <ImageOff size={18} className="text-muted-foreground" />
      </span>
    )
  }

  return (
    <>
      {!loaded && <Skeleton className="library-search-tile__skeleton" />}
      <img
        src={item.thumb}
        alt={item.title || item.fileName || 'Photo'}
        loading="lazy"
        decoding="async"
        className={libraryThumbnailClassName(viewMode)}
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(true)}
      />
    </>
  )
}

/**
 * 选择用的复选框：与资源库瓦片左上角那枚同形（16px 圆角方框、选中填主色 + 白色勾），
 * 但它不依赖 `group-hover` —— 对话里没有整块的选择模式，勾选框要一直看得见。
 *
 * 用 `span[role=checkbox]` 而不是 `<input>`：瓦片外壳本身就是 `<button>`，嵌 input 会
 * 让点击落到打开查看器上；这里在 click / keydown 里一并阻止冒泡。
 */
function SelectionCheckbox({ checked, onToggle, label, className }: {
  checked: boolean
  onToggle: () => void
  label: string
  className?: string
}) {
  return (
    <span
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      title={label}
      tabIndex={0}
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onToggle()
      }}
      onKeyDown={(event) => {
        if (event.key !== ' ' && event.key !== 'Enter') return
        event.preventDefault()
        event.stopPropagation()
        onToggle()
      }}
      className={`library-search__checkbox${checked ? ' is-checked' : ''}${className ? ` ${className}` : ''}`}
    >
      {checked && <Check size={11} strokeWidth={3} aria-hidden="true" />}
    </span>
  )
}

export function LibrarySearchResults({ result, t, onUseItem, onStageItems }: {  /** 已从工具输出还原的检索结果（选择逻辑见 `pickLibrarySearchCardOutput`）。 */
  result: LibrarySearchToolResult
  t: (key: string) => string
  /** 「用这张继续」：把这张图交回宿主当附件。不传就只保留查看器。 */
  onUseItem?: (item: LibrarySearchItem) => void | Promise<void>
  /**
   * 「加入暂存区」：勾选若干张后一起交回宿主，由它收进右侧暂存区（与对话产物同一栏）。
   * 只有这个宿主才显示复选框与悬浮工具条；浮窗 / 纸刊这类没有暂存区的宿主不传。
   */
  onStageItems?: (items: LibrarySearchItem[]) => void | Promise<void>
}) {
  const { locale } = useLanguage()
  const language = locale === 'zh' ? 'zh' : 'en'
  const zh = language === 'zh'
  // 瓦片直接跟随「设置 → 资源库 → 个性化」：文件名落点在图上还是图下、右上角有没有
  // 文件类型角标、以及视图模式（方形裁切 / 完整比例 / 瀑布流）的裁切口径。
  // 样式与结构全部复用 `LibraryGridCard` 那一套，不在这里维护第二份瓦片外观 ——
  // 用户调完资源库的偏好，对话里这张网格应当立刻长得一样。
  const captionPlacement = usePreferences(state => state.libraryCaptionPlacement)
  const showTypeBadge = usePreferences(state => state.libraryShowTypeBadge)
  // 瓦片外壳圆角同属资源库共用偏好：对话里这几枚检索瓦片也得跟资源库一个形状。
  const tileCorners = usePreferences(state => state.libraryTileCorners)
  const viewMode = usePreferences(state => state.photoViewMode)
  const captionBelow = captionPlacement === 'below'
  // 勾选 + 暂存：只有带 `onStageItems` 的宿主（AI 对话页）才显示复选框与悬浮工具条。
  // 勾的是「这次查询里的哪几张」，不是资源库里的选择状态，所以只存在组件本地。
  const selectable = Boolean(onStageItems)
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(() => new Set())
  const itemKey = (item: LibrarySearchItem) => `${item.libraryId}-${item.id}`
  const toggleSelection = (item: LibrarySearchItem) => {
    setSelectedKeys(prev => {
      const next = new Set(prev)
      const key = itemKey(item)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const setItemsSelected = (items: readonly LibrarySearchItem[], selected: boolean) => {
    setSelectedKeys(prev => {
      const next = new Set(prev)
      for (const item of items) {
        if (selected) next.add(itemKey(item))
        else next.delete(itemKey(item))
      }
      return next
    })
  }
  const clearSelection = () => setSelectedKeys(new Set())
  const selectedItems = result.items.filter(item => selectedKeys.has(itemKey(item)))
  /**
   * 选择工具条是**悬浮层**，不跟着消息一起滚：sticky 只能贴在卡片里，卡片滚出视口它就跟着走了。
   * 因此它挂在 `<body>` 上（经 portal），`position: fixed` 相对视口定位；位置按消息滚动区
   * 的 rect 算出来 —— 底栏输入区在下方，写死一个 `bottom` 迟早会盖住输入框或悬在半空，
   * 而右栏收起/展开会改变消息列宽度，中心点也得跟着重量。
   */
  const barRef = useRef<HTMLDivElement>(null)
  const [barHost, setBarHost] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    setBarHost(document.body)
  }, [])
  useLayoutEffect(() => {
    if (selectedItems.length === 0 || !barHost) return
    const scroller = document.querySelector('.ai-workspace-messages') as HTMLElement | null
    const place = () => {
      const bar = barRef.current
      if (!bar) return
      if (!scroller) {
        bar.style.left = '50%'
        bar.style.bottom = '24px'
        return
      }
      const rect = scroller.getBoundingClientRect()
      bar.style.left = `${rect.left + rect.width / 2}px`
      bar.style.bottom = `${Math.max(10, window.innerHeight - rect.bottom) + 14}px`
    }
    place()
    window.addEventListener('resize', place)
    const observer = scroller ? new ResizeObserver(place) : null
    if (scroller) observer?.observe(scroller)
    return () => {
      window.removeEventListener('resize', place)
      observer?.disconnect()
    }
  }, [selectedItems.length, barHost])
  const [viewerIndex, setViewerIndex] = useState<number | null>(null)
  // 多库时每一组都能单独收起：一次查了三个库，最想看的往往只有一排，其余先折叠起来
  // 别把对话顶走。默认全展开（用户没点过之前不该藏内容）。
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(() => new Set())
  const toggleGroup = (key: string) => {
    setCollapsedGroups(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  // 「显示全部」也按库各算各的：三个库各自折叠到 8 张，不能共用一个展开状态 ——
  // 否则点了第一组的「显示全部」，另外两组也跟着全放出来，而那组的按钮根本不在眼前。
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(() => new Set())
  const toggleGroupExpanded = (key: string) => {
    setExpandedGroups(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  // 只画有图的那一次查询；空结果 / 全失败的那几轮由调用方先筛掉。
  if (result.items.length === 0) return null

  // 查看器里放全部有地址的图，保持翻页连贯
  const images: string[] = []
  const positions = new Map<string, number>()
  for (const item of result.items) {
    const url = item.preview || item.thumb
    if (!url) continue
    positions.set(`${item.libraryId}-${item.id}`, images.length)
    images.push(url)
  }

  // 分组按**完整结果**算，折叠只影响每组渲染多少张，不影响「这一天有几张」。
  const groups = useMemo(() => buildLibrarySearchGroups(result), [result])

  // 统计全部结果中各天/各库的实际命中数，使折叠状态下的统计依然真实
  const { allDates, dayTotalCounts, groupTotalCounts } = useMemo(() => {
    const dates = new Set<string>()
    const dayCounts = new Map<string, number>()
    const groupCounts = new Map<string, number>()
    for (const item of result.items) {
      const d = libraryItemDate(item, result.sort)
      if (d) dates.add(d)
      const dayKey = `${item.libraryId || item.libraryName || 'unknown'}#${d || 'unknown'}`
      dayCounts.set(dayKey, (dayCounts.get(dayKey) || 0) + 1)
      const groupKey = item.libraryId || item.libraryName || 'unknown'
      groupCounts.set(groupKey, (groupCounts.get(groupKey) || 0) + 1)
    }
    return {
      allDates: Array.from(dates),
      dayTotalCounts: dayCounts,
      groupTotalCounts: groupCounts,
    }
  }, [result])

  const multiLibrary = groups.length > 1
  const failed = result.libraries.filter(library => library.error)

  const naturalTitle = getNaturalTitle({ result, allDates, language })

  // 头部副信息：多库说明与未展示截断提示
  const metaParts: string[] = []
  if (multiLibrary) {
    metaParts.push(zh ? `${result.libraries.length} 个库` : `${result.libraries.length} libraries`)
  }
  if (result.truncated) {
    const remaining = result.total - result.items.length
    metaParts.push(
      remaining > 0
        ? (zh ? `还有 ${remaining} 张未显示` : `${remaining} more not shown`)
        : (zh ? '还有更多照片未显示' : 'More photos not shown')
    )
  }
  const headerMeta = metaParts.join(' · ')

  const renderTile = (item: LibrarySearchItem) => {
    const position = positions.get(`${item.libraryId}-${item.id}`)
    const label = item.title || item.fileName
    // caption 的副信息与资源库瓦片一致：只有文件大小。时间 / 相机这些资源库放在信息栏里，
    // 不上瓦片，这里同样不塞（要看的细节在 title 的 tooltip 里）。
    const meta = formatLibraryCardSize(item.byteSize)
    const extension = item.fileName.includes('.') ? item.fileName.split('.').pop()!.toUpperCase() : ''
    const isSingle = result.items.length === 1
    // 方形裁切保持 1:1；完整比例与瀑布流在资源库里是「瓦片按图片比例」，这里同样让
    // 瓦片跟着图片走，避免竖图被裁掉两头。单图本来就按原比例展示。
    //
    // 比例放在**外壳**上（与资源库的 shellClass / libraryJustifiedTileStyle 同构），
    // 图片区只负责铺满：文件名落到图下时，外壳尺寸不变、图片区让出那 22px，
    // 否则尾巴一长，瓦片就会比同一行的邻居高出一截。
    const imageAspect = (item.width && item.height && (viewMode !== 'crop' || isSingle))
      ? `${item.width} / ${item.height}`
      : undefined

    return (
      <li key={`${item.libraryId}-${item.id}`} className={`library-search-tile${captionBelow ? ' library-search-tile--caption-below' : ''}`}>
        <Button
          type="button"
          variant="unstyled"
          size="none"
          className={`library-search-tile__button ${libraryCardShellClassName(imageAspect ? 'w-full' : 'aspect-square w-full', tileCorners)}`}
          style={imageAspect ? { ...libraryTileStyle(), aspectRatio: imageAspect } : libraryTileStyle()}
          onClick={() => { if (position !== undefined) setViewerIndex(position) }}
          aria-label={zh ? `查看 ${label}` : `View ${label}`}
          title={[label, item.camera, item.folder].filter(Boolean).join(' · ')}
        >
          <LibraryCardMediaStack
            captionBelow={captionBelow}
            caption={captionBelow ? <LibraryCardCaptionBelow name={label} meta={meta || undefined} /> : undefined}
            image={(
              <span className="library-search-tile__image">
                <LibrarySearchThumb item={item} viewMode={viewMode} />
                {/* 心标和资源库一样挂在图片区内：文件名落到图下时才不会被窄条压住。 */}
                {item.favorite && <LibraryCardFavorite />}
                {showTypeBadge && extension && (
                  <span className="library-search-tile__badges">
                    <LibraryCardBadge>{extension}</LibraryCardBadge>
                  </span>
                )}
              </span>
            )}
          />
          {/* 文件名浮层与资源库一致：悬停才浮现，靠外壳上的 group 淡入。 */}
          {!captionBelow && <LibraryCardCaption name={label} meta={meta || undefined} />}
        </Button>
        {/* 看中了哪张就直接拿它继续：图进附件区，用户接着说要修图 / 出图 / 配图。 */}
        {onUseItem && (
          <Button
            type="button"
            variant="unstyled"
            size="none"
            className="library-search-tile__use"
            onClick={() => { void onUseItem(item) }}
            aria-label={zh ? `把 ${item.title || item.fileName} 加入附件继续对话` : `Use ${item.title || item.fileName} as an attachment`}
            title={zh ? '用这张继续' : 'Continue with this photo'}
          >
            <Plus size={11} aria-hidden="true" />
            <span>{zh ? '用这张继续' : 'Use this'}</span>
          </Button>
        )}
        {/* 勾选框压在缩略图左上角，与资源库瓦片同一位置：勾选不打开查看器，只记进本次选择。 */}
        {selectable && (
          <SelectionCheckbox
            checked={selectedKeys.has(itemKey(item))}
            onToggle={() => toggleSelection(item)}
            label={zh ? `选择 ${label}` : `Select ${label}`}
            className="library-search__checkbox--tile"
          />
        )}
      </li>
    )
  }

  return (
    <section className="library-search" aria-label={zh ? '资源库检索结果' : 'Library search results'}>
      <header className="library-search__head">
        <span className="library-search__title">{naturalTitle}</span>
        {headerMeta && <span className="library-search__meta">{headerMeta}</span>}
        {/* 单库结果没有库分组标题，全选就放在卡片头右侧；多库时下放到每组标题里。 */}
        {selectable && !multiLibrary && (
          <span
            className="library-search__select-all"
            onClick={() => setItemsSelected(result.items, selectedItems.length < result.items.length)}
          >
            <SelectionCheckbox
              checked={selectedItems.length === result.items.length && result.items.length > 0}
              onToggle={() => setItemsSelected(result.items, selectedItems.length < result.items.length)}
              label={zh ? '全选本次结果' : 'Select all results'}
            />
            <span>{zh ? '全选' : 'Select all'}</span>
          </span>
        )}
      </header>

      {groups.map((group, groupIndex) => {
        const groupTotal = groupTotalCounts.get(group.key) ?? group.items.length
        const collapsed = multiLibrary && collapsedGroups.has(group.key)
        const panelId = `library-search-group-${groupIndex}`
        // 每组各自折叠到「约两行」：整卡只留一个 8 张的上限时，第二个库会被第一个库
        // 占满位置而一张都看不见；而「显示全部」挂在这一组里，也就不会在组收起后
        // 还留在卡片外面（用户看到的正是这个别扭之处）。
        const groupCanFold = group.items.length > COLLAPSED_ITEM_LIMIT
        const groupExpanded = expandedGroups.has(group.key)
        const visibleItems = groupCanFold && !groupExpanded
          ? group.items.slice(0, COLLAPSED_ITEM_LIMIT)
          : group.items
        const visibleDays = visibleItems === group.items
          ? group.days
          : buildLibrarySearchGroups({ ...result, items: visibleItems })
            .find(entry => entry.key === group.key)?.days ?? group.days
        const groupSelected = group.items.filter(item => selectedKeys.has(itemKey(item))).length
        return (
          <div key={group.key} className="library-search__group">
            {multiLibrary && (
              <div className="library-search__group-head">
                {/* 库名这一行本身就是折叠开关：点名字收起这一组，标题里的张数照旧可见，
                    收起后仍能一眼说清「哪个库、几张」。用 button 而不是整行 div，
                    是为了键盘（Tab + Enter/空格）和 aria-expanded 都能直接工作。 */}
                <button
                  type="button"
                  className="library-search__group-title library-search__group-toggle"
                  aria-expanded={!collapsed}
                  aria-controls={panelId}
                  onClick={() => toggleGroup(group.key)}
                  title={collapsed
                    ? (zh ? `展开“${group.libraryName || group.libraryId}”` : `Expand “${group.libraryName || group.libraryId}”`)
                    : (zh ? `收起“${group.libraryName || group.libraryId}”` : `Collapse “${group.libraryName || group.libraryId}”`)}
                >
                  <ChevronDown
                    size={13}
                    aria-hidden="true"
                    className={`shrink-0 text-muted-foreground library-search__group-chevron${collapsed ? ' is-collapsed' : ''}`}
                  />
                  <FolderArchive size={14} aria-hidden="true" className="shrink-0 text-muted-foreground" />
                  <span className="library-search__group-name">{group.libraryName || group.libraryId}</span>
                  <span className="library-search__group-count">
                    {zh ? `${groupTotal} 张` : `${groupTotal} photo${groupTotal === 1 ? '' : 's'}`}
                  </span>
                  {group.libraryOpen && (
                    <Badge variant="outline" className="library-search__badge">
                      {zh ? '当前打开' : 'Open'}
                    </Badge>
                  )}
                </button>
                {/* 这一组的全选：在标题行右侧，组收起时也看得见（收起只是隐藏瓦片）。 */}
                {selectable && (
                  <SelectionCheckbox
                    checked={groupSelected > 0 && groupSelected === group.items.length}
                    onToggle={() => setItemsSelected(group.items, groupSelected < group.items.length)}
                    label={zh
                      ? `全选“${group.libraryName || group.libraryId}”（已选 ${groupSelected} 张）`
                      : `Select all “${group.libraryName || group.libraryId}”`}
                  />
                )}
              </div>
            )}
            <div id={panelId} className="library-search__group-body" hidden={collapsed}>
              {visibleDays.map(day => {
                const dayTotal = dayTotalCounts.get(day.key) ?? day.items.length
                const isSingle = result.items.length === 1 || (result.items.length === 2 && day.items.length === 1)
                const isDouble = result.items.length === 2 && day.items.length === 2
                const gridClass = isSingle
                  ? 'library-search__grid library-search__grid--single'
                  : isDouble
                    ? 'library-search__grid library-search__grid--double'
                    : 'library-search__grid'

                return (
                  <div key={day.key} className="library-search__day">
                    <h5 className="library-search__day-title">
                      <span className="library-search__day-name">{formatFriendlyDay(day.date, language)}</span>
                      <span className="library-search__day-count">
                        {zh ? `${dayTotal} 张` : `${dayTotal} photo${dayTotal === 1 ? '' : 's'}`}
                      </span>
                    </h5>
                    <ul className={gridClass}>{day.items.map(renderTile)}</ul>
                  </div>
                )
              })}
              {groupCanFold && (
                <div className="library-search__expand">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="library-search__expand-button"
                    aria-expanded={groupExpanded}
                    onClick={() => toggleGroupExpanded(group.key)}
                  >
                    {groupExpanded ? (
                      <>
                        <ChevronUp size={14} className="shrink-0" aria-hidden="true" />
                        <span>{zh ? '收起' : 'Show less'}</span>
                      </>
                    ) : (
                      <>
                        <ChevronDown size={14} className="shrink-0" aria-hidden="true" />
                        <span>{zh ? `显示全部 ${group.items.length} 张` : `Show all ${group.items.length} photos`}</span>
                      </>
                    )}
                  </Button>
                </div>
              )}
            </div>
          </div>
        )
      })}

      {/* 勾选之后的工具条：portal 到 body 的悬浮层，消息滚到哪它都停在视口下沿，
          点「加入暂存区」把这几张一起交回宿主。 */}
      {selectable && selectedItems.length > 0 && barHost && createPortal(
        <div ref={barRef} className="library-search__selection-bar" role="toolbar" aria-label={zh ? '已选照片的操作' : 'Selected photos'}>
          <span className="library-search__selection-count">
            {zh ? `已选 ${selectedItems.length} 张` : `${selectedItems.length} selected`}
          </span>
          <Button
            type="button"
            size="sm"
            className="library-search__selection-stage"
            onClick={() => {
              void onStageItems?.(selectedItems)
              clearSelection()
            }}
          >
            <Plus size={12} aria-hidden="true" />
            <span>{zh ? '加入暂存区' : 'Add to staging'}</span>
          </Button>
          <Button type="button" variant="ghost" size="sm" className="library-search__selection-clear" onClick={clearSelection}>
            {zh ? '取消' : 'Clear'}
          </Button>
        </div>,
        barHost,
      )}

      {failed.length > 0 && (
        <p className="library-search__failure-notice">
          {zh
            ? `${failed.map(library => `“${library.name || library.id}”`).join('、')}暂时无法读取`
            : `${failed.map(library => `"${library.name || library.id}"`).join(', ')} temporarily unavailable`}
        </p>
      )}

      {viewerIndex !== null && images.length > 0 && (
        <ImageViewer
          images={images}
          index={viewerIndex}
          onIndexChange={setViewerIndex}
          onClose={() => setViewerIndex(null)}
          t={t}
        />
      )}
    </section>
  )
}
