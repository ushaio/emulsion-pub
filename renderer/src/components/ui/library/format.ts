/**
 * 资源库（云端 / 本地）共用的展示格式化。
 * 两端此前各自维护了同一份 formatBytes/formatDate 实现，导致同一个字段在两个
 * 资源库里可能出现不同的精度或占位符；这里作为唯一实现供两端复用。
 */

/** 缺失值占位符：两端信息栏、对话框统一使用。 */
export const LIBRARY_EMPTY_VALUE = '—'

/**
 * 文件大小：< 1KB 用整数字节，其余保留 1 位小数（GB 保留 2 位）。
 * 保持与两端原有实现完全一致的取整规则，避免既有截图/文案对不上。
 */
export function formatFileSize(value: number) {
  if (!Number.isFinite(value) || value < 0) return LIBRARY_EMPTY_VALUE
  if (value < 1024) return `${value} B`
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KB`
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MB`
  return `${(value / 1024 ** 3).toFixed(2)} GB`
}

/**
 * 日期时间：云端传 ISO 字符串，本地 SQLite 传纳秒时间戳（number），
 * 两者统一按「年-月-日 时:分」展示，非法值回落到占位符。
 */
export function formatDateTime(value: string | number | null | undefined) {
  if (value === null || value === undefined || value === '') return LIBRARY_EMPTY_VALUE
  const date = typeof value === 'number' ? new Date(value / 1e6) : new Date(value)
  if (Number.isNaN(date.getTime())) return LIBRARY_EMPTY_VALUE
  return date.toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** EXIF orientation codes are defined only for integer values 1–8. */
export function formatExifOrientation(value: unknown): string | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 8
    ? String(value)
    : null
}

/** Signed decimal degrees, latitude first. Zero is a valid coordinate. */
export function formatExifCoordinates(latitude: unknown, longitude: unknown): string | null {
  if (typeof latitude !== 'number' || !Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
      typeof longitude !== 'number' || !Number.isFinite(longitude) || Math.abs(longitude) > 180) return null
  return `${latitude}°, ${longitude}°`
}

/** Upload serializes GPSData as JSON; retain legacy/unrecognized text safely. */
export function formatExifGps(value: string | null | undefined): string | null {
  const text = value?.trim()
  if (!text) return null
  try {
    const gps: unknown = JSON.parse(text)
    if (gps === null || gps === '') return null
    if (typeof gps === 'object' && !Array.isArray(gps)) {
      const coordinates = gps as Record<string, unknown>
      if (Object.keys(coordinates).length === 0) return null
      return formatExifCoordinates(coordinates.latitude, coordinates.longitude) ?? text
    }
  } catch {
    // Older records can contain plain text rather than serialized GPSData.
  }
  return text
}
