/**
 * 公众号资源库的共享小工具：图标、类型文案、时间与剩余有效期格式化。
 *
 * 与 i18n 无关的部分留在各自组件里；这里只放「两类素材都要用」的东西，
 * 避免永久 / 临时两栏各写一份造成文案漂移。
 */
import { useEffect, useState } from 'react'
import { FileText, Film, Image as ImageIcon, Mic } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { t } from '@/lib/i18n'
import type { Locale } from '@/lib/i18n'
import { formatLibraryCardSize } from '@/components/ui/library/index'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

/**
 * 素材类型对应的降级图标。
 *
 * 缩略图拿不到（非图片 / 超过 3MB / 请求失败）时统一降级成这里的图标，
 * 所以 `news` 也要有一项 —— 微信侧的图文素材没有可取的图片内容。
 */
export function materialTypeIcon(type: string): LucideIcon {
  if (type === 'image') return ImageIcon
  if (type === 'voice') return Mic
  if (type === 'video') return Film
  return FileText
}

/** 素材类型文案；未知类型回落到原始字符串，避免出现空标签。 */
export function materialTypeLabel(type: string, language: Locale): string {
  const key = `admin.wechat_materials_type_${type}`
  const label = t(key, language)
  return label === key ? type : label
}

/** 时间展示：微信的 `updateTime` 形如 `2024-05-01 12:00:00`，解析失败就原样显示。 */
export function formatMaterialTime(value: string | undefined, language: Locale): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString(language === 'zh' ? 'zh-CN' : 'en-US')
}

/**
 * 体积文案。微信侧并非所有素材都会回 `size`（图文素材就没有），
 * 拿不到时返回 `undefined`，让调用方自己决定要不要省略这一段。
 */
export function formatLibrarySize(size: number | undefined | null): string | undefined {
  return formatLibraryCardSize(size)
}

/**
 * 剩余有效期文案。
 *
 * 临时素材在微信侧 3 天失效且不可续期（design.md §6③），所以倒计时按天/时/分
 * 三档粒度显示，过期后统一显示「已过期」。没有 `expiresAt` 的（永久素材）显示长期有效。
 */
export function formatRemaining(
  expiresAt: string | undefined,
  now: number,
  language: Locale,
): string {
  if (!expiresAt) return t('admin.wechat_materials_valid_forever', language)
  const expires = new Date(expiresAt).getTime()
  if (Number.isNaN(expires)) return t('admin.wechat_materials_valid_forever', language)

  const remaining = expires - now
  if (remaining <= 0) return t('admin.wechat_materials_expired', language)

  const days = Math.floor(remaining / DAY_MS)
  if (days > 0) {
    return t('admin.wechat_materials_remaining_days', language, {
      days,
      hours: Math.floor((remaining % DAY_MS) / HOUR_MS),
    })
  }
  const hours = Math.floor(remaining / HOUR_MS)
  if (hours > 0) {
    return t('admin.wechat_materials_remaining_hours', language, {
      hours,
      minutes: Math.floor((remaining % HOUR_MS) / MINUTE_MS),
    })
  }
  return t('admin.wechat_materials_remaining_minutes', language, {
    minutes: Math.max(1, Math.floor(remaining / MINUTE_MS)),
  })
}

/** 是否已经过期（同时看服务端标记的 `expired` 与本地时钟，避免时钟偏差时显示错乱）。 */
export function isMaterialExpired(
  item: { expiresAt?: string; expired: boolean },
  now: number,
): boolean {
  if (item.expired) return true
  if (!item.expiresAt) return false
  const expires = new Date(item.expiresAt).getTime()
  return !Number.isNaN(expires) && expires <= now
}

/** 给倒计时用的时钟：默认 30s 一跳，够用且不浪费渲染。 */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs)
    return () => window.clearInterval(timer)
  }, [intervalMs])
  return now
}

/* ─── 工具栏的视图与排序（本地持久化；永久 / 临时两栏各持一份 key） ─── */

export type MaterialViewMode = 'grid' | 'list'
export type MaterialSortField = 'time' | 'name'
export type MaterialSortOrder = 'asc' | 'desc'

export function readMaterialViewMode(key: string, fallback: MaterialViewMode): MaterialViewMode {
  try {
    const stored = window.localStorage.getItem(key)
    return stored === 'grid' || stored === 'list' ? stored : fallback
  } catch {
    return fallback
  }
}

export function writeMaterialViewMode(key: string, value: MaterialViewMode): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    /* 拿不到 localStorage（隐私模式等）就按本次会话的值走 */
  }
}

export function readMaterialSort(key: string): { field: MaterialSortField, order: MaterialSortOrder } {
  try {
    const [field, order] = (window.localStorage.getItem(key) ?? '').split(':')
    return {
      field: field === 'name' ? 'name' : 'time',
      order: order === 'asc' ? 'asc' : 'desc',
    }
  } catch {
    return { field: 'time', order: 'desc' }
  }
}

export function writeMaterialSort(key: string, field: MaterialSortField, order: MaterialSortOrder): void {
  try {
    window.localStorage.setItem(key, `${field}:${order}`)
  } catch {
    /* 同上 */
  }
}

/** 网格内容区的左右内边距（px-3 × 2），与 `--mo-library-tile` 的分列口径保持一致。 */
export const GRID_INLINE_PADDING = 24
