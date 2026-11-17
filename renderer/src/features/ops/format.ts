/**
 * 运营工作台的格式化工具。
 *
 * 这些函数刻意不依赖 i18n 表：运营页的文案目前全是中文常量（与改造前一致），
 * 混一套 key 反而会让「哪条文案在哪」变难查。
 */
import { OPS_HEAT_LEVELS } from '@/lib/ops/analyze'

/** 「10-21 19:30」。跨年时补上年份，否则历史任务里两年前的同一天看起来像本周。 */
export function formatWhen(value: string): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const sameYear = date.getFullYear() === new Date().getFullYear()
  return date.toLocaleString(undefined, {
    ...(sameYear ? {} : { year: 'numeric' as const }),
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** 只要日期（用于日历与排期）。 */
export function formatDay(value: string): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString(undefined, { month: '2-digit', day: '2-digit' })
}

/**
 * 热度档位画成四格，比「热点」这种词更容易横向比较。
 * 未分析时返回空串，由调用方显示「—」。
 */
export function heatBlocks(heat: number | null): string {
  if (heat === null) return ''
  const level = Math.round(Math.min(OPS_HEAT_LEVELS.length - 1, Math.max(0, heat)))
  return '■'.repeat(level + 1) + '□'.repeat(OPS_HEAT_LEVELS.length - level - 1)
}

/** 千分位，用于 token 这类动辄五位数。 */
export function formatCount(value: number): string {
  if (!Number.isFinite(value)) return '0'
  return value.toLocaleString()
}

/** 摘要压成一行，表格视图用。 */
export function oneLine(text: string, limit = 120): string {
  const value = text.replace(/\s+/g, ' ').trim()
  return value.length > limit ? `${value.slice(0, limit)}…` : value
}

/**
 * 摘要的 Markdown 标记压成纯文本，给不支持排版的窄位置用（卡片两行、表格一格）。
 *
 * 为什么不直接渲染 Markdown：卡片摘要固定两行，块级元素（列表、段落）进去会被
 * line-clamp 截成半个 `<ul>`，看起来像坏了。所以摘要分两处两种画法 —— 详情页用
 * `MarkdownView` 吃排版，列表与表格用这里剥过的纯文本。
 *
 * 剥的是**行内标记**而不是走完整的 Markdown 解析：这里要的是「一行看得懂的字」，
 * 上一个大解析器只为去几个星号不值当，而且解析结果再压成一行反而更难控制。
 */
export function plainSummary(text: string, limit = 120): string {
  const stripped = text
    // 列表符号与引用符号先去掉：它们在最前面，留着会占掉一行里最贵的位置。
    .replace(/^\s{0,3}(?:[-*+]|\d+[.)])\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    // 标题井号、加粗斜体、行内代码、删除线：只去标记，留文字。
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/~~(.*?)~~/g, '$1')
    // 图片留 alt，链接留文字，两者都是人写的、有信息量的部分。
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  return oneLine(stripped, limit)
}

/** 本地时间的「今天」，日历用它定位当天格子。 */
export function isSameDay(date: Date, target: Date): boolean {
  return date.getFullYear() === target.getFullYear()
    && date.getMonth() === target.getMonth()
    && date.getDate() === target.getDate()
}

/** YYYY-MM-DD（本地时区），用作日历的排期键与状态键的后备。 */
export function toDateKey(date: Date): string {
  const month = `${date.getMonth() + 1}`.padStart(2, '0')
  const day = `${date.getDate()}`.padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}
