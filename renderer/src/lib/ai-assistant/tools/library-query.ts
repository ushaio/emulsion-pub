/**
 * `library_search_assets` 的入参 → 本地资源库 `AssetQuery` 映射。
 *
 * 单独成文件是为了能被 `tests/library-search-query.test.mjs` 直接跑：这里只有纯函数，
 * 不 import Wails 绑定（`LocalAsset` / `AssetQuery` 用 `import type`，esbuild 会整段抹掉），
 * 因此测试不需要 Wails 运行时，也不需要真的开一个资源库。
 *
 * 三个取舍：
 *
 * - **`sort` 只说业务含义**（`added` = 进库时间 / `captured` = 拍摄时间），映射到宿主的
 *   `discovered` / `captured`。`discovered` 就是 `assets.discovered_at`：素材第一次被
 *   索引时写入的毫秒时间戳（`local_library/store_batch.go` 插入时取 `time.Now()`），
 *   之后重扫只更新 `technical_updated_at`，所以它正是用户理解的「添加时间」。
 * - **`camera` 一次给多条候选查询**：EXIF 的厂商（`camera_make`）与型号（`camera_model`）
 *   是两列、精确匹配（`store.go` 的 `appendInFilter`），模型从工具输出里抄下来的往往
 *   是「FUJIFILM X-T5」这种合并写法。这里按「型号 → 厂商 → 型号去掉第一个词」的顺序
 *   给出候选，执行体按顺序试到有结果为止 —— 猜错一次只是多查一次，比让模型以为库里
 *   没有这台相机拍的照片要好。
 * - **日期有语义参数**（`addedOn` / `addedWithinDays`，`captured*` 同构）：2026-10-29 的
 *   真实会话里用户问「最近一天所上传的照片」，模型不知道今天几号、也没有表达「最近一
 *   天」的参数，于是自己 `{"sort":"added","limit":30}` 查了一大把再在回复里口述挑出
 *   10-17 的两张 —— 而卡片画的是**这次查询的全部结果**，用户看到的是横跨十天的 30 张。
 *   所以「最近一天」「今天」「最近一周」必须有对应的查询参数，让查询本身就那么窄。
 *   `addedOn: "latest"` 需要先知道「最近有添加的那一天」是哪天：这里不查库，只给出
 *   `probe`（执行体探一条最新的、把日期交回来重新 plan），真正的两步都在纯函数里可测。
 */
import { PHOTO_FORMATS, VIDEO_FORMATS, AUDIO_FORMATS, type AssetQuery } from '@/features/library/local/types'
import type { LibrarySearchMediaType } from './library-result'
import { formatLocalDate, formatLocalDateTime, formatWallClock, formatWallClockDate, parseDateBoundary } from './library-time'

export const DEFAULT_LIBRARY_SEARCH_LIMIT = 20
export const MAX_LIBRARY_SEARCH_LIMIT = 50
/** `addedWithinDays` / `capturedWithinDays` 的上限（约十年）：再宽就不该用「最近 N 天」表达了。 */
export const MAX_LIBRARY_SEARCH_WITHIN_DAYS = 3660

/**
 * 两套时间口径（见 `library-time.ts`）：`added` 是进库的真实时刻，按**本地日历**解释；
 * `captured` 是 EXIF 的**墙上时间**，按相机写下来的日历解释。
 */
export type LibrarySearchTimeDimension = 'added' | 'captured'

/** 一个本地日历日（`captured` 时是墙上日历日）的闭区间窗口，毫秒。 */
export interface LibraryDayWindow {
  /** `YYYY-MM-DD`。 */
  date: string
  fromMs: number
  toMs: number
}

/** 连续若干天（「最近 N 天」，滚动 N×24 小时）的窗口。 */
export interface LibraryDayRange {
  /** 起始时刻所在的那一天 `YYYY-MM-DD`。 */
  start: string
  /** 结束时刻（此刻）所在的那一天 `YYYY-MM-DD`。 */
  end: string
  fromMs: number
  toMs: number
}

/** 这一轮实际生效的时间范围：进 summary / note，让模型把日期说清楚。 */
export interface LibrarySearchDateScope {
  dimension: LibrarySearchTimeDimension
  /** `day` = 单日（`addedOn`）；`within` = 最近 N 天（`addedWithinDays`）。 */
  kind: 'day' | 'within'
  /** 单日是 `YYYY-MM-DD`；最近 N 天是 `YYYY-MM-DD → YYYY-MM-DD`。 */
  dates: string
  /** 一句话（英文，直接进工具 summary，与 tool 输出的其它行同一口径）。 */
  label: string
}

export interface LibrarySearchPlan {
  /** 首选查询；带 `camera` 时后面还会跟着兜底候选（见文件头）。 */
  candidates: AssetQuery[]
  /** 一句话概括这一轮实际生效的筛选，作为工具输出的表头。 */
  summary: string
  /** 卡片展示用的大类（由 formats 推导）：全图片 photo、全视频 video、其它 all。 */
  mediaType: LibrarySearchMediaType
  /** 限定只查哪一个资源库（库 id / 名称 / 根路径）；不指定 = 所有已登记的资源库。 */
  library?: string
  /** 语义日期参数真正落成的范围；没有任何时间限制时不存在。 */
  dateScope?: LibrarySearchDateScope
  /**
   * 入参要的是「最近有添加的那一天」（`addedOn: "latest"`）：具体是哪一天得先查一条
   * 最新的才知道。执行体按 `probe.dimension` 探一条（保留其余筛选），再把探测到的日期
   * 交给 `planLibrarySearch(args, { latestDate })` 重新规划。
   */
  probe?: { dimension: LibrarySearchTimeDimension }
}

export interface LibrarySearchPlanError {
  error: string
}

/** `planLibrarySearch` 的可注入上下文（测试用；线上两个都不传）。 */
export interface PlanLibrarySearchOptions {
  /** 「现在」：`addedOn: "today"` / `yesterday` 与 `addedWithinDays` 都相对它。 */
  now?: Date
  /** 探测到的「最近有添加（或最近有拍摄）的那一天」，`YYYY-MM-DD`，与 `dimension` 同一日历。 */
  latestDate?: string
}

interface BoundaryResult {
  ms?: number
  error?: string
}

interface OnResult {
  window?: LibraryDayWindow
  /** 入参是 `"latest"` 且此刻还不知道是哪天：交给执行体去探。 */
  latest?: boolean
  error?: string
}

interface WithinResult {
  days?: number
  error?: string
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** 本地日历的今天 `YYYY-MM-DD`。 */
export function libraryToday(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** 相对本地「今天」平移若干天的日期字符串。 */
function localDateShift(now: Date, days: number): string {
  return libraryToday(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days))
}

/**
 * 日期入参统一收成毫秒，边界口径来自 `library-time.ts`：`added*` 用**本地日历**、
 * `captured*` 用**墙上日历**（EXIF 原样）。作为「结束」边界时补到当天 23:59:59.999，
 * 否则模型写 `addedBefore: "2026-10-16"` 会把 10-16 这一整天全漏掉（实测就漏过）。
 */
function parseBoundary(value: unknown, label: string, endOfDay: boolean, wall: boolean): BoundaryResult {
  if (value === undefined || value === null || value === '') return {}
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { error: `${label} 不是有效的毫秒时间戳。` }
    return { ms: Math.floor(value) }
  }
  if (typeof value !== 'string') {
    return { error: `${label} 需要日期字符串（如 "2026-10-01"）或毫秒时间戳。` }
  }
  if (!value.trim()) return {}
  const ms = parseDateBoundary(value, { endOfDay, wall })
  if (ms === undefined) {
    return { error: `${label} 无法解析时间 "${value.trim()}"，请用日期（2026-10-01）或日期时间（2026-10-01 08:30）。` }
  }
  return { ms }
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 一个日历日的窗口：`addedOn: "2026-10-17"` → 本地 00:00:00.000 ~ 23:59:59.999；
 * `capturedOn` 同一天按**墙上日历**（`Date.UTC`）取，与 `exifTime` 把 EXIF 文本当 UTC
 * 解析的口径一致。日期写法不合法时返回 undefined（由调用方回给模型）。
 */
export function libraryDayWindow(date: string, dimension: LibrarySearchTimeDimension): LibraryDayWindow | undefined {
  const day = readString(date).slice(0, 10)
  if (!DATE_ONLY.test(day)) return undefined
  const wall = dimension === 'captured'
  const fromMs = parseDateBoundary(day, { endOfDay: false, wall })
  const toMs = parseDateBoundary(day, { endOfDay: true, wall })
  if (fromMs === undefined || toMs === undefined || toMs < fromMs) return undefined
  return { date: day, fromMs, toMs }
}

/**
 * 「最近 N 天」→ 滚动窗口：终点是此刻、起点是 N×24 小时之前。
 *
 * 这里刻意不用「日历天」：2026-11-25 16:23 问「最近一天上传的照片」，用户指的是过去 24
 * 小时，而按日历天算 `N=1` 只剩「今天 00:00 到现在」，前一天下午入库的照片会被漏掉 ——
 * 实测里模型正是用 `addedWithinDays:1` 答成了「今天没有」，靠 `addedOn:"latest"` 才碰对。
 * 单日仍走 `addedOn`（`today` / `yesterday` / 具体日期），两种口径各管各的。
 *
 * `captured` 的窗口按相机墙上时钟算（EXIF 时间被当成 UTC 存的），所以「此刻」也要换成
 * 同一套墙上表示再减，否则东八区会整体偏 8 小时。
 */
export function libraryWithinDaysWindow(
  days: number,
  dimension: LibrarySearchTimeDimension,
  now: Date = new Date(),
): LibraryDayRange | undefined {
  if (!Number.isFinite(days) || days < 1) return undefined
  const span = Math.min(Math.floor(days), MAX_LIBRARY_SEARCH_WITHIN_DAYS)
  const DAY_MS = 24 * 60 * 60 * 1000
  const toMs = dimension === 'captured' ? wallClockMs(now) : now.getTime()
  const fromMs = toMs - span * DAY_MS
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return undefined
  // 两套时间各自的「今天是哪天」：本地日历 vs 相机墙上日历。
  const start = dimension === 'captured'
    ? formatWallClockDate(new Date(fromMs).toISOString())
    : formatLocalDate(fromMs)
  const end = dimension === 'captured'
    ? formatWallClockDate(new Date(toMs).toISOString())
    : formatLocalDate(toMs)
  return { start, end, fromMs, toMs }
}

/** 本地此刻 → 与 EXIF 墙上时间同一套坐标：把本地年月日时分当作 UTC 读。 */
function wallClockMs(now: Date): number {
  return Date.UTC(
    now.getFullYear(), now.getMonth(), now.getDate(),
    now.getHours(), now.getMinutes(), now.getSeconds(), now.getMilliseconds(),
  )
}

/**
 * 一条素材落在哪一个本地日历日（`dimension` 决定看哪套时间）：
 *
 * - `added`：`discoveredAt` 是真实时刻 → 换算成**本地**日期（卡片与模型看到的都是这个）；
 * - `captured`：`capturedAt` 是 EXIF 墙上时间 → 原样取日期，不做时区换算；没有拍摄时间
 *   时（Go 侧按文件修改时间排序）退回进库日期，免得「最近一次拍摄」永远解析不出来。
 */
export function libraryLatestDayOf(asset: unknown, dimension: LibrarySearchTimeDimension): string {
  if (!asset || typeof asset !== 'object') return ''
  const record = asset as Record<string, unknown>
  // Wails 绑定有时直接把 time.Time 交成 Date，有时是 ISO 字符串：两种都收。
  const asTime = (value: unknown): unknown => (value instanceof Date ? value.toISOString() : value)
  if (dimension === 'captured') {
    return formatWallClockDate(asTime(record.capturedAt)) || formatLocalDate(asTime(record.discoveredAt))
  }
  return formatLocalDate(asTime(record.discoveredAt))
}

/** `addedOn` / `capturedOn`：单日语义参数（`latest` / `today` / `yesterday` / `YYYY-MM-DD`）。 */
function parseOnArg(
  raw: unknown,
  label: string,
  dimension: LibrarySearchTimeDimension,
  now: Date,
  latestDate?: string,
): OnResult {
  if (raw === undefined || raw === null || raw === '') return {}
  if (typeof raw !== 'string') {
    return { error: `${label} 需要日期字符串（"2026-10-17"、"today"、"yesterday" 或 "latest"）。` }
  }
  const text = raw.trim()
  if (!text) return {}
  const keyword = text.toLowerCase()
  if (keyword === 'latest') {
    if (!latestDate) return { latest: true }
    const window = libraryDayWindow(latestDate, dimension)
    if (!window) return { error: `${label} 的 latest 没能解析出日期，请直接给日期（2026-10-17）。` }
    return { window }
  }
  const day = keyword === 'today'
    ? libraryToday(now)
    : keyword === 'yesterday'
      ? localDateShift(now, -1)
      : text
  const window = libraryDayWindow(day, dimension)
  if (!window) {
    return { error: `${label} 无法解析时间 "${text}"，请用 "2026-10-17"、"today"、"yesterday" 或 "latest"。` }
  }
  return { window }
}

/** `addedWithinDays` / `capturedWithinDays`：最近 N 天（含今天）。 */
function parseWithinDaysArg(raw: unknown, label: string): WithinResult {
  if (raw === undefined || raw === null || raw === '') return {}
  const days = typeof raw === 'number'
    ? raw
    : typeof raw === 'string' && /^\d+$/.test(raw.trim())
      ? Number(raw.trim())
      : Number.NaN
  if (!Number.isFinite(days) || days < 1) {
    return { error: `${label} 需要 ≥1 的整数天（1 = 今天）。` }
  }
  return { days: Math.min(Math.floor(days), MAX_LIBRARY_SEARCH_WITHIN_DAYS) }
}

function maxOf(values: Array<number | undefined>): number | undefined {
  const present = values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
  return present.length > 0 ? Math.max(...present) : undefined
}

function minOf(values: Array<number | undefined>): number | undefined {
  const present = values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
  return present.length > 0 ? Math.min(...present) : undefined
}

function describeDayScope(dimension: LibrarySearchTimeDimension, window: LibraryDayWindow): LibrarySearchDateScope {
  return {
    dimension,
    kind: 'day',
    dates: window.date,
    label: dimension === 'captured'
      ? `only photos taken on ${window.date} (camera clock, whole day)`
      : `only assets added on ${window.date} (local calendar, whole day)`,
  }
}

function describeWithinScope(
  dimension: LibrarySearchTimeDimension,
  days: number,
  range: LibraryDayRange,
): LibrarySearchDateScope {
  // 窗口是滚动的，所以说明里给出「到今天几点为止」，不让模型把它读成「含今天整整一天」。
  const until = dimension === 'captured'
    ? formatWallClock(new Date(range.toMs).toISOString())
    : formatLocalDateTime(range.toMs)
  const span = days === 1
    ? 'the last 24 hours (rolling)'
    : `the last ${days} days (rolling 24h each)`
  return {
    dimension,
    kind: 'within',
    dates: `${range.start} → ${range.end}`,
    label: dimension === 'captured'
      ? `only photos taken in ${span}, up to ${until} (camera clock)`
      : `only assets added in ${span}, up to ${until} (user local time)`,
  }
}

/** image / video / audio 简称直接复用资源库的类型白名单（`types.ts` 的 PHOTO/VIDEO/AUDIO_FORMATS）。 */
const FORMAT_SHORTHANDS: Record<string, readonly string[]> = {
  image: [...PHOTO_FORMATS],
  photo: [...PHOTO_FORMATS],
  video: [...VIDEO_FORMATS],
  audio: [...AUDIO_FORMATS],
}
/** 用户口语扩展名 → 后端存储的 format 值（见 backend-src/local_library/media.go 的 formatForExtension）。 */
const FORMAT_ALIASES: Record<string, string> = { jpg: 'jpeg', jpe: 'jpeg', tif: 'tiff', heic: 'heif' }

function normalizeFormatToken(raw: string): string[] {
  const token = raw.trim().toLowerCase().replace(/^\./, '')
  if (!token) return []
  const shorthand = FORMAT_SHORTHANDS[token]
  if (shorthand) return [...shorthand]
  return [FORMAT_ALIASES[token] ?? token]
}

/**
 * 解析 `formats` 入参：接受具体扩展名（`jpg` / `png` / `txt` …）与 `image` / `video` / `audio` 简称，
 * 归一化（jpg→jpeg、heic→heif、tif→tiff）后取并集。前端不把「图片」写死成几十个扩展名，
 * 而是让简称在宿主白名单里展开，避免模型漏掉 heic / raw / 3fr 这类格式。
 */
export function parseFormats(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    for (const format of normalizeFormatToken(item)) out.add(format)
  }
  return [...out]
}

/**
 * 把模型给的入参落成查询计划。入参本身不合法（时间写错）时返回 `{ error }`，
 * 由执行体原样回给模型自己改，而不是抛错整轮失败。
 */
export function planLibrarySearch(
  args: unknown,
  options: PlanLibrarySearchOptions = {},
): LibrarySearchPlan | LibrarySearchPlanError {
  const now = options.now instanceof Date && !Number.isNaN(options.now.getTime()) ? options.now : new Date()
  const value = args && typeof args === 'object' ? args as Record<string, unknown> : {}

  const sort = value.sort === 'captured' ? 'captured' : 'added'
  const search = readString(value.search)
  const camera = readString(value.camera)
  const library = readString(value.library)
  const favoritesOnly = value.favoritesOnly === true
  // 按用户诉求给定文件格式白名单（formats）：具体扩展名（jpg / png / txt …）或 image / video / audio 简称。
  // 泛名称直接用资源库类型白名单展开成具体格式塞进 formats：省略 = 图片，audio/video 同理。
  // 这样单一 formats 通道就能覆盖「图片 / 视频 / jpg / jpg+txt」，工程文件和临时文件也不会混进照片。
  const requestedFormats = parseFormats(value.formats)
  const defaultImage = requestedFormats.length === 0
  const formats = defaultImage ? [...PHOTO_FORMATS] : requestedFormats
  // 结果卡片用的大类：默认/全图片 → photo、全视频 → video、其它（含混入 txt 等）→ all。
  const mediaType: LibrarySearchMediaType = defaultImage || formats.every(format => PHOTO_FORMATS.has(format))
    ? 'photo'
    : formats.every(format => VIDEO_FORMATS.has(format))
      ? 'video'
      : 'all'
  const tags = Array.isArray(value.tags)
    ? [...new Set(value.tags.map(readString).filter(Boolean))]
    : []

  const requestedLimit = typeof value.limit === 'number' && Number.isFinite(value.limit)
    ? Math.floor(value.limit)
    : DEFAULT_LIBRARY_SEARCH_LIMIT
  const limit = Math.min(Math.max(requestedLimit, 1), MAX_LIBRARY_SEARCH_LIMIT)

  const addedAfter = parseBoundary(value.addedAfter, 'addedAfter', false, false)
  const addedBefore = parseBoundary(value.addedBefore, 'addedBefore', true, false)
  const capturedAfter = parseBoundary(value.capturedAfter, 'capturedAfter', false, true)
  const capturedBefore = parseBoundary(value.capturedBefore, 'capturedBefore', true, true)
  const addedOn = parseOnArg(value.addedOn, 'addedOn', 'added', now, options.latestDate)
  const capturedOn = parseOnArg(value.capturedOn, 'capturedOn', 'captured', now, options.latestDate)
  const addedWithin = parseWithinDaysArg(value.addedWithinDays, 'addedWithinDays')
  const capturedWithin = parseWithinDaysArg(value.capturedWithinDays, 'capturedWithinDays')

  const errors = [
    addedAfter.error, addedBefore.error, capturedAfter.error, capturedBefore.error,
    addedOn.error, capturedOn.error, addedWithin.error, capturedWithin.error,
  ].filter(Boolean) as string[]
  // 两个方向同时要「最近一天」是没法一次探出来的（一个按进库、一个按拍摄）。
  if (addedOn.latest && capturedOn.latest) {
    errors.push('addedOn 与 capturedOn 不能同时用 "latest"，请只保留一个。')
  }
  const addedWithinWindow = addedWithin.days
    ? libraryWithinDaysWindow(addedWithin.days, 'added', now)
    : undefined
  const capturedWithinWindow = capturedWithin.days
    ? libraryWithinDaysWindow(capturedWithin.days, 'captured', now)
    : undefined
  if (addedWithin.days && !addedWithinWindow) errors.push('addedWithinDays 没能算出日期范围。')
  if (capturedWithin.days && !capturedWithinWindow) errors.push('capturedWithinDays 没能算出日期范围。')
  if (errors.length > 0) return { error: `${errors.join(' ')} 请修正参数后重新调用。` }

  // 语义参数与绝对边界取交集：先查 2026-10 整月又要 10-17 那一天时，就是那一天。
  const discoveredFrom = maxOf([addedAfter.ms, addedOn.window?.fromMs, addedWithinWindow?.fromMs])
  const discoveredTo = minOf([addedBefore.ms, addedOn.window?.toMs, addedWithinWindow?.toMs])
  const capturedFrom = maxOf([capturedAfter.ms, capturedOn.window?.fromMs, capturedWithinWindow?.fromMs])
  const capturedTo = minOf([capturedBefore.ms, capturedOn.window?.toMs, capturedWithinWindow?.toMs])

  const base: AssetQuery = {
    limit,
    sort: sort === 'captured' ? 'captured' : 'discovered',
    sortDirection: 'desc',
  }
  // 统一走 formats：泛名称（图片/视频…）已在上面用类型白名单展开成具体格式，这里直接按格式过滤。
  base.formats = formats
  if (search) base.search = search
  if (favoritesOnly) base.favoritesOnly = true
  if (tags.length > 0) base.tagNames = tags
  if (discoveredFrom !== undefined) base.discoveredFromMs = discoveredFrom
  if (discoveredTo !== undefined) base.discoveredToMs = discoveredTo
  if (capturedFrom !== undefined) base.capturedFromMs = capturedFrom
  if (capturedTo !== undefined) base.capturedToMs = capturedTo

  const candidates: AssetQuery[] = camera
    ? [
      { ...base, cameraModels: [camera] },
      { ...base, cameraMakes: [camera] },
      // 「FUJIFILM X-T5」抄自工具输出里的 camera 行时，型号是第一个空格之后的那段。
      ...(camera.includes(' ')
        ? [{ ...base, cameraModels: [camera.split(/\s+/).slice(1).join(' ')] }]
        : []),
    ]
    : [base]

  // 只有一个「这一轮实际生效的时间范围」：单日优先于最近 N 天，added 优先于 captured。
  const dateScope: LibrarySearchDateScope | undefined =
    (addedOn.window && describeDayScope('added', addedOn.window))
    ?? (capturedOn.window && describeDayScope('captured', capturedOn.window))
    ?? (addedWithinWindow && describeWithinScope('added', addedWithin.days as number, addedWithinWindow))
    ?? (capturedWithinWindow && describeWithinScope('captured', capturedWithin.days as number, capturedWithinWindow))
    ?? undefined

  const probe = addedOn.latest
    ? { dimension: 'added' as const }
    : capturedOn.latest
      ? { dimension: 'captured' as const }
      : undefined

  // 概括里一律用本地时间（captured 是墙上时间，原样写），不带 Z、不带盘符路径：
  // 这段文字会原样进模型上下文，UTC 的 `...Z` 正是「加入时间 14:55」那次误读的来源。
  const summaryParts = [
    `sort=${sort === 'captured' ? 'captured time, newest first' : 'added to library, newest first'}`,
    `formats=${defaultImage ? 'image (default)' : formats.join('|')}`,
    library ? `library="${library}"` : 'library=all registered libraries',
    search ? `search="${search}"` : '',
    camera ? `camera~"${camera}"` : '',
    tags.length > 0 ? `tags=${tags.join(' + ')}` : '',
    favoritesOnly ? 'favorites only' : '',
    addedAfter.ms !== undefined ? `added after ${formatLocalDateTime(addedAfter.ms)} (local time)` : '',
    addedBefore.ms !== undefined ? `added before ${formatLocalDateTime(addedBefore.ms)} (local time)` : '',
    capturedAfter.ms !== undefined ? `captured after ${formatWallClock(new Date(capturedAfter.ms).toISOString())} (camera time)` : '',
    capturedBefore.ms !== undefined ? `captured before ${formatWallClock(new Date(capturedBefore.ms).toISOString())} (camera time)` : '',
    dateScope ? dateScope.label : '',
    probe ? `dates=the most recent day with new ${probe.dimension === 'captured' ? 'photos (camera clock)' : 'assets (local calendar)'}, found first` : '',
    `limit=${limit} per search (all libraries merged)`,
  ].filter(Boolean)

  return {
    candidates,
    summary: summaryParts.join(', '),
    mediaType,
    ...(library ? { library } : {}),
    ...(dateScope ? { dateScope } : {}),
    ...(probe ? { probe } : {}),
  }
}