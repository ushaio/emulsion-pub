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
 */
import { useMemo, useState } from 'react'
import { ChevronDown, ChevronUp, FolderArchive, ImageOff } from 'lucide-react'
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
import './LibrarySearchResults.css'

const COLLAPSED_ITEM_LIMIT = 8

/** 解析 YYYY-MM-DD 字符串为年月日数值。 */
function parseLocalDateParts(dateStr: string): { year: number, month: number, day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr.trim())
  if (!match) return null
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) }
}

/** 从已本地化的 `YYYY-MM-DD HH:mm` 里取 `HH:mm`。 */
function formatClock(value: string | undefined): string {
  if (!value) return ''
  const match = /(\d{2}):(\d{2})/.exec(value)
  return match ? `${match[1]}:${match[2]}` : ''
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
          ? `${dayPrefix}拍摄的 ${total} 张照片`
          : `${dayPrefix}添加的 ${total} 张照片`
      }

      if (isToday) {
        return isCaptured
          ? `${total} photo${total === 1 ? '' : 's'} taken today`
          : `${total} photo${total === 1 ? '' : 's'} added today`
      }
      if (isYesterday) {
        return isCaptured
          ? `${total} photo${total === 1 ? '' : 's'} taken yesterday`
          : `${total} photo${total === 1 ? '' : 's'} added yesterday`
      }
      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
      const month = months[parts.month - 1]
      const formattedDate = parts.year === todayYear
        ? `${month} ${parts.day}`
        : `${month} ${parts.day}, ${parts.year}`
      return isCaptured
        ? `${total} photo${total === 1 ? '' : 's'} taken on ${formattedDate}`
        : `${total} photo${total === 1 ? '' : 's'} added on ${formattedDate}`
    }
  }

  if (zh) {
    return isCaptured
      ? `最近拍摄 · ${total} 张`
      : `最近添加 · ${total} 张`
  }
  return isCaptured
    ? `Recently taken · ${total} photo${total === 1 ? '' : 's'}`
    : `Recently added · ${total} photo${total === 1 ? '' : 's'}`
}

/** 缩略图：未加载时显示骨架屏，失败时显示 ImageOff 占位。 */
function LibrarySearchThumb({ item }: { item: LibrarySearchItem }) {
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
        className={loaded ? 'is-loaded' : 'is-loading'}
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(true)}
      />
    </>
  )
}

export function LibrarySearchResults({ result, t }: {
  /** 已从工具输出还原的检索结果（选择逻辑见 `pickLibrarySearchCardOutput`）。 */
  result: LibrarySearchToolResult
  t: (key: string) => string
}) {
  const { locale } = useLanguage()
  const language = locale === 'zh' ? 'zh' : 'en'
  const zh = language === 'zh'
  const [expanded, setExpanded] = useState(false)
  const [viewerIndex, setViewerIndex] = useState<number | null>(null)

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

  // 数量很多时（超出 8 张）默认折叠为约 2 行
  const canFold = result.items.length > COLLAPSED_ITEM_LIMIT
  const visibleItems = useMemo(() => {
    if (!canFold || expanded) return result.items
    return result.items.slice(0, COLLAPSED_ITEM_LIMIT)
  }, [canFold, expanded, result.items])

  const visibleResult = useMemo<LibrarySearchToolResult>(() => {
    if (visibleItems === result.items) return result
    return { ...result, items: visibleItems }
  }, [visibleItems, result])

  const groups = useMemo(() => buildLibrarySearchGroups(visibleResult), [visibleResult])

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
    const clock = formatClock(
      result.sort === 'captured'
        ? (item.capturedAt || item.addedAt)
        : (item.addedAt || item.capturedAt)
    )
    const meta = [clock, item.camera].filter(Boolean).join(' · ')
    const isSingle = result.items.length === 1
    const imageAspect = (isSingle && item.width && item.height)
      ? `${item.width} / ${item.height}`
      : undefined

    return (
      <li key={`${item.libraryId}-${item.id}`} className="library-search-tile">
        <Button
          type="button"
          variant="unstyled"
          size="none"
          className="library-search-tile__button"
          onClick={() => { if (position !== undefined) setViewerIndex(position) }}
          aria-label={zh ? `查看 ${item.title || item.fileName}` : `View ${item.title || item.fileName}`}
          title={[item.title || item.fileName, item.camera, item.folder].filter(Boolean).join(' · ')}
        >
          <span
            className="library-search-tile__image"
            style={imageAspect ? { aspectRatio: imageAspect } : undefined}
          >
            <LibrarySearchThumb item={item} />
          </span>
          {meta && (
            <span className="library-search-tile__caption">
              <span className="library-search-tile__meta">{meta}</span>
            </span>
          )}
        </Button>
      </li>
    )
  }

  return (
    <section className="library-search" aria-label={zh ? '资源库检索结果' : 'Library search results'}>
      <header className="library-search__head">
        <span className="library-search__title">{naturalTitle}</span>
        {headerMeta && <span className="library-search__meta">{headerMeta}</span>}
      </header>

      {groups.map(group => {
        const groupTotal = groupTotalCounts.get(group.key) ?? group.items.length
        return (
          <div key={group.key} className="library-search__group">
            {multiLibrary && (
              <h4 className="library-search__group-title">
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
              </h4>
            )}
            {group.days.map(day => {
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
          </div>
        )
      })}

      {canFold && (
        <div className="library-search__expand">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="library-search__expand-button"
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? (
              <>
                <ChevronUp size={14} className="shrink-0" aria-hidden="true" />
                <span>{zh ? '收起' : 'Show less'}</span>
              </>
            ) : (
              <>
                <ChevronDown size={14} className="shrink-0" aria-hidden="true" />
                <span>{zh ? `显示全部 ${result.items.length} 张` : `Show all ${result.items.length} photos`}</span>
              </>
            )}
          </Button>
        </div>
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
