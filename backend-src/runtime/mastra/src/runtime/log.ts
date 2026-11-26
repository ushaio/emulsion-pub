// 日志只走 stderr，且一行一条：stdout 留给 SSE，混一行非 JSON 就会让 Go 侧
// 把这一轮判成畸形响应；而 stderr 是 Go 采集诊断文本的唯一通道。
import type { LogLevel } from '../config.js'

const PRIORITY: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 }

export type LogFn = (level: LogLevel, message: string, fields?: Record<string, unknown>) => void

export function createLogger(level: LogLevel): LogFn {
  const threshold = PRIORITY[level] ?? PRIORITY.info
  return (entryLevel, message, fields) => {
    if ((PRIORITY[entryLevel] ?? PRIORITY.info) < threshold) return
    const line: Record<string, unknown> = {
      ts: new Date().toISOString(),
      level: entryLevel,
      msg: message,
      ...(fields ?? {}),
    }
    let text: string
    try {
      text = JSON.stringify(line)
    } catch {
      text = JSON.stringify({ ts: line.ts, level: entryLevel, msg: message })
    }
    process.stderr.write(`[emulsion-mastra] ${text}\n`)
  }
}

/** 把任意异常压成一行可读文本；不泄露堆栈到事件流，堆栈只进日志。 */
export function describeError(value: unknown): string {
  if (value === null || value === undefined) return 'unknown error'
  if (typeof value === 'string') return value
  if (value instanceof Error) return value.message || value.name
  if (typeof value === 'object' && 'message' in value && typeof (value as { message: unknown }).message === 'string') {
    return (value as { message: string }).message
  }
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}
