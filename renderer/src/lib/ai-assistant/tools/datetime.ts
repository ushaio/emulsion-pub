/**
 * 「当前日期时间」工具（get_current_datetime）：让模型随时取到用户本机的今天、现在几点、
 * 星期几与时区。
 *
 * 模型看不见系统时钟。资源库检索的 hint 会在一轮开头写上「今天是哪天」，但那只是一轮
 * 开始时的快照，而且只在资源库工具旁边出现；写文章要落「今天」的日期、算「下周三是几号」、
 * 回答「现在几点」时，模型没有可靠来源，只能猜或反问用户。这个工具就是那个来源。
 *
 * 纯函数、不依赖 Wails，只读，因此与文章 / 照片工具一样不做逐次审批。
 */
import type { EditorAiRuntimeTool } from '@mo-gallery/ai-agent'

export const CURRENT_DATETIME_TOOL = 'get_current_datetime'

const WEEKDAYS_ZH = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'] as const
const WEEKDAYS_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const

export const CURRENT_DATETIME_DESCRIPTION = [
  "Returns the user's current local date, time, weekday and time zone from this computer's clock.",
  'Call it whenever the answer depends on "now": today\'s date, the current time, what weekday a date falls on relative to today, how many days until or since a date, or a date to write into an article.',
  'Do not guess the date from your training data and do not ask the user what day it is.',
].join(' ')

const INPUT_SCHEMA = {
  type: 'object',
  properties: {},
  additionalProperties: false,
} as const

export const CURRENT_DATETIME_TOOL_HINT = [
  `You cannot see a clock. When the question depends on today's date or the current time, call ${CURRENT_DATETIME_TOOL} instead of guessing or asking the user.`,
  'Mention the date or time in the reply only when it answers the question; never mention the tool itself.',
].join(' ')

export interface CurrentDateTime {
  /** 本地日期 `YYYY-MM-DD`。 */
  date: string
  /** 本地时间 `HH:mm:ss`（24 小时制）。 */
  time: string
  weekday: string
  weekdayZh: string
  /** IANA 时区名，取不到时为空串。 */
  timeZone: string
  /** 相对 UTC 的偏移，如 `+08:00`。 */
  utcOffset: string
  /** 带偏移的 ISO 时刻，如 `2026-10-29T15:40:12+08:00`。 */
  iso: string
  summary: string
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function formatOffset(date: Date): string {
  // getTimezoneOffset 是「UTC 减本地」的分钟数，东八区为 -480。
  const minutes = -date.getTimezoneOffset()
  const sign = minutes >= 0 ? '+' : '-'
  const abs = Math.abs(minutes)
  return `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
}

function resolveTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || ''
  } catch {
    return ''
  }
}

/** 读取当前本地日期时间；`now` 供测试注入。 */
export function readCurrentDateTime(now: Date = new Date(), timeZone: string = resolveTimeZone()): CurrentDateTime {
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
  const utcOffset = formatOffset(now)
  const weekday = WEEKDAYS_EN[now.getDay()]
  const weekdayZh = WEEKDAYS_ZH[now.getDay()]
  const zoneLabel = timeZone ? `${timeZone}, UTC${utcOffset}` : `UTC${utcOffset}`
  return {
    date,
    time,
    weekday,
    weekdayZh,
    timeZone,
    utcOffset,
    iso: `${date}T${time}${utcOffset}`,
    summary: `Now is ${date} ${time} (${weekday}, ${weekdayZh}) in the user's local time (${zoneLabel}).`,
  }
}

export function buildCurrentDateTimeTools(): Record<string, EditorAiRuntimeTool> {
  return {
    [CURRENT_DATETIME_TOOL]: {
      description: CURRENT_DATETIME_DESCRIPTION,
      inputSchema: INPUT_SCHEMA as unknown as Record<string, unknown>,
      execute: async () => readCurrentDateTime(),
    },
  }
}
