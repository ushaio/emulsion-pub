/**
 * 资源库工具的**时间口径**：一个地方定义，工具输出、卡片分组、日期边界都走这里。
 *
 * 资源库里有两套时间，混在一起就是 2026-10 实测里那条「加入时间 14:55 / 拍摄时间 21:56」
 * 的矛盾（模型只能自己猜哪个对）：
 *
 * - `addedAt`（`assets.discovered_at`）是**真实时刻**（Unix 毫秒，索引时取 `time.Now()`），
 *   Go 侧序列化后带 `Z`。给模型看必须转成**用户本地时间**，且不要留 `Z`。
 * - `capturedAt`（`assets.captured_at`）是 **EXIF 里的墙上时间**：`extractTypedEXIF` 把
 *   `2026:10:17 21:57:06` 按 UTC 解析后存成毫秒（见 `local_library/media.go` 的
 *   `exifTime`）。它不是时刻而是「照片当时当地的时间」，所以**原样显示，不做时区换算**，
 *   否则东八区会把它整体推后 8 小时。
 *
 * 日期入参（`addedAfter` / `capturedBefore` …）同理：added 按本地日历解释，captured 按
 * 墙上日历解释。
 */

const DATE_PREFIX = /^(\d{4})-(\d{2})-(\d{2})/
const TIME_PART = /(\d{2}):(\d{2})/

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** 把任意时间值收敛成 `{ y, m, d, hh, mm }`；解析不出来时返回 null。 */
function readParts(value: unknown): { y: number, m: number, d: number, hh: number, mm: number } | null {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null
    return { y: value.getFullYear(), m: value.getMonth() + 1, d: value.getDate(), hh: value.getHours(), mm: value.getMinutes() }
  }
  if (typeof value !== 'string') return null
  const match = DATE_PREFIX.exec(value.trim())
  if (!match) return null
  const time = TIME_PART.exec(value.trim().slice(match[0].length))
  // 'Z'/偏移量在这里不重要：两套时间都只关心「写下来的是几点」。
  return {
    y: Number(match[1]),
    m: Number(match[2]),
    d: Number(match[3]),
    hh: time ? Number(time[1]) : 0,
    mm: time ? Number(time[2]) : 0,
  }
}

/**
 * 真实时刻 → 用户本地时间字符串 `YYYY-MM-DD HH:mm`（不带 Z，也不带时区名：
 * 用户与模型都不需要知道它是 UTC 还是 +08:00，只要「本地几点」）。
 */
export function formatLocalDateTime(value: unknown): string {
  if (value === undefined || value === null || value === '') return ''
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return ''
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
  }
  if (typeof value === 'string') {
    const parsed = new Date(value.trim())
    if (Number.isNaN(parsed.getTime())) return ''
    return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())} ${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`
  }
  return ''
}

/** 真实时刻 → 本地日期 `YYYY-MM-DD`（卡片按天分组的键）。 */
export function formatLocalDate(value: unknown): string {
  const formatted = formatLocalDateTime(value)
  return formatted ? formatted.slice(0, 10) : ''
}

/**
 * 墙上时间（EXIF 拍摄时间）→ `YYYY-MM-DD HH:mm`，**原样**取写下来的年月日时分，
 * 不做时区换算。`'2026-10-17T21:57:06Z'` 在这里就是 21:57，不是本地 05:57。
 */
export function formatWallClock(value: unknown): string {
  const parts = readParts(value)
  if (!parts) return ''
  return `${parts.y}-${pad(parts.m)}-${pad(parts.d)} ${pad(parts.hh)}:${pad(parts.mm)}`
}

/** 墙上时间 → 日期 `YYYY-MM-DD`（按拍摄时间排序时卡片按天分组）。 */
export function formatWallClockDate(value: unknown): string {
  const formatted = formatWallClock(value)
  return formatted ? formatted.slice(0, 10) : ''
}

/**
 * 日期入参 → 毫秒。`wall` 决定「一天从哪个 00:00 开始」：
 *
 * - `wall: false`（added）：用户说的日期是**本地日历**，取本地 00:00；
 * - `wall: true`（captured）：库里存的是墙上时间，取 `Date.UTC` 的同一天 00:00 ——
 *   与 `exifTime` 把 EXIF 文本当 UTC 解析的口径一致。
 *
 * 纯日期作为「结束」边界时补到当天 23:59:59.999，否则 `addedBefore: "2026-10-16"` 会把
 * 10-16 一整天全漏掉。
 */
export function parseDateBoundary(value: unknown, options: { endOfDay: boolean, wall: boolean }): number | undefined {
  const { endOfDay, wall } = options
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value === 'number') return Number.isFinite(value) ? Math.floor(value) : undefined
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!text) return undefined
  if (/^\d+$/.test(text)) return Number(text)

  const parts = DATE_PREFIX.exec(text)
  if (!parts) {
    const fallback = Date.parse(text)
    return Number.isNaN(fallback) ? undefined : fallback
  }
  const y = Number(parts[1])
  const m = Number(parts[2])
  const d = Number(parts[3])
  const time = TIME_PART.exec(text.slice(parts[0].length))
  const hh = time ? Number(time[1]) : 0
  const mm = time ? Number(time[2]) : 0
  // 显式带时区（`Z` / `+08:00`）的 added 时刻按它自己的时区解析；纯日期、本地日期时间
  // 以及所有 captured 墙上时间都按上面定的口径。
  if (!wall && /(?:Z|[+-]\d{2}:?\d{2})\s*$/i.test(text)) {
    const parsed = Date.parse(text)
    if (Number.isNaN(parsed)) return undefined
    return endOfDay ? parsed + 60 * 1000 - 1 : parsed
  }
  const base = wall
    ? Date.UTC(y, m - 1, d, hh, mm)
    : new Date(y, m - 1, d, hh, mm).getTime()
  if (!Number.isFinite(base)) return undefined
  if (endOfDay && !time) return base + 24 * 60 * 60 * 1000 - 1
  if (endOfDay) return base + 60 * 1000 - 1
  return base
}
