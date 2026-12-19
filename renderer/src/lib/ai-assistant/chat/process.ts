import type { DirectEditAgentEvent, ZineDocumentSnapshot } from '@mo-gallery/ai-agent'

export type ProcessStatus = 'running' | 'completed' | 'failed' | 'stopped'
export interface ProcessStep {
  id: string
  kind: 'phase' | 'tool' | 'reasoning' | 'note'
  label: string
  status: ProcessStatus
  /** 一行预览：紧跟在标签右侧，点开才看完整输入。 */
  summary?: string
  detail?: string
  input?: string
  output?: string
}
export type ProcessLabels = readonly [string, string]
const phaseLabels: Record<string, ProcessLabels> = {
  preparing_context: ['准备上下文', 'Preparing context'],
  analyzing: ['分析当前设计', 'Analyzing the design'],
  planning: ['制定修改方案', 'Planning changes'],
  simulating: ['预演修改', 'Simulating changes'],
  validating: ['校验修改', 'Validating changes'],
  applying: ['应用已授权的修改', 'Applying authorized changes'],
  completed: ['执行完成', 'Completed'],
  failed: ['执行失败', 'Failed'],
  stopped: ['已停止', 'Stopped'],
}

const SENSITIVE_KEY_PATTERN = /password|secret|api.?key|authorization|access.?token|refresh.?token|system.?prompt/i
/** 优先当预览的字段：命令、查询、路径这类「一眼就知道这一步在干什么」的参数。 */
const SUMMARY_KEY_PRIORITY = ['command', 'query', 'pattern', 'key', 'sessionId', 'skillId', 'path', 'file', 'filename', 'url', 'title', 'prompt', 'text', 'name']
/** 纯配置项：显示出来只是噪音（「run_command … 30」没有信息量）。 */
const SUMMARY_NOISE_KEYS = new Set(['limit', 'offset', 'timeoutSeconds', 'timeout', 'maxResults', 'count', 'index', 'from', 'to'])

/**
 * 工具输入的一行预览，贴在工具名右侧。
 *
 * 只取一个字符串字段（按 SUMMARY_KEY_PRIORITY 优先命令 / 查询 / 路径），折叠空白后截断；
 * 敏感键不取，数字型配置项不当预览，取不到就返回空串（那一行只显示工具名）。
 */
export function processSummary(value: unknown, maximum = 80): string {
  const pick = (item: unknown, depth: number): string => {
    if (typeof item === 'string') return item.replace(/\s+/g, ' ').trim()
    if (item === null || typeof item !== 'object' || depth > 2) return ''
    const record = item as Record<string, unknown>
    for (const key of SUMMARY_KEY_PRIORITY) {
      if (SENSITIVE_KEY_PATTERN.test(key)) continue
      const text = pick(record[key], depth + 1)
      if (text) return text
    }
    for (const [key, entry] of Object.entries(record)) {
      if (SUMMARY_NOISE_KEYS.has(key) || SENSITIVE_KEY_PATTERN.test(key)) continue
      if (typeof entry !== 'string') continue
      const text = pick(entry, depth + 1)
      if (text) return text
    }
    return ''
  }
  const text = pick(value, 0)
  if (!text) return ''
  return text.length > maximum ? `${text.slice(0, Math.max(1, maximum - 1))}…` : text
}

/** Bounded display text only; never persist raw tool payloads or embedded images. */
export function processValue(value: unknown): string {
  if (value === undefined) return ''
  const seen = new WeakSet<object>()
  const clean = (item: unknown, depth: number): unknown => {
    if (typeof item === 'string') return item.replace(/data:image\/[^\s"']+/gi, '[image]').slice(0, 6000)
    if (item === null || typeof item !== 'object') return item
    if (depth > 5 || seen.has(item)) return '[…]'
    seen.add(item)
    if (Array.isArray(item)) return item.slice(0, 30).map(entry => clean(entry, depth + 1))
    return Object.fromEntries(Object.entries(item).slice(0, 40).map(([key, entry]) => [key,
      SENSITIVE_KEY_PATTERN.test(key) ? '[redacted]' : clean(entry, depth + 1),
    ]))
  }
  try {
    const result = typeof value === 'string' ? clean(value, 0) as string : JSON.stringify(clean(value, 0), null, 2) ?? ''
    return result.length > 6000 ? `${result.slice(0, 6000)}\n…` : result
  } catch { return '[unavailable]' }
}

export function settleProcess(steps: ProcessStep[], status: Exclude<ProcessStatus, 'running'>): ProcessStep[] {
  return steps.map(step => step.status === 'running' ? { ...step, status } : step)
}

export function advanceProcess(steps: ProcessStep[], id: string, label: string, detail?: string): ProcessStep[] {
  // Phases advance sequentially; tool runs settle only on their own completion event.
  const next = steps.map(step => step.kind === 'phase' && step.status === 'running' ? { ...step, status: 'completed' as const } : step)
  if (steps.some(step => step.id === id)) return next.map(step => step.id === id ? { ...step, label, detail, status: 'running' } : step)
  const step: ProcessStep = { id, kind: 'phase', label, status: 'running', ...(detail ? { detail } : {}) }
  return [...next, step].slice(-100)
}

/** Session-only display cache, bounded independently of conversation history. */
export function cacheProcess(cache: Record<string, ProcessStep[]>, messageId: string, steps: ProcessStep[]): Record<string, ProcessStep[]> {
  const entries = Object.entries(cache).filter(([id]) => id !== messageId)
  entries.push([messageId, steps.slice(-40)])
  while (entries.length > 8 || entries.reduce((sum, [, items]) => sum + items.length, 0) > 80) entries.shift()
  return Object.fromEntries(entries)
}

export function reduceZineProcess(steps: ProcessStep[], event: DirectEditAgentEvent<ZineDocumentSnapshot>, language: 'zh' | 'en'): ProcessStep[] {
  const text = (labels: ProcessLabels) => labels[language === 'zh' ? 0 : 1]
  if (event.type === 'status_changed') {
    const status = event.status
    if (status === 'completed' || status === 'failed' || status === 'stopped') return settleProcess(steps, status)
    return advanceProcess(steps, `phase:${status}`, text(phaseLabels[status] ?? [status.replaceAll('_', ' '), status.replaceAll('_', ' ')]))
  }
  if (event.type === 'tool_started' || event.type === 'tool_completed') {
    const id = `tool:${event.toolCallId}`
    const previous = steps.find(step => step.id === id)
    const next: ProcessStep = {
      ...previous, id, kind: 'tool', label: event.toolName,
      status: event.type === 'tool_started' ? 'running' : 'completed',
      ...(event.type === 'tool_started'
        ? { input: processValue(event.input), summary: processSummary(event.input) || undefined }
        : { output: processValue(event.output) }),
    }
    return previous ? steps.map(step => step.id === id ? next : step) : [...steps, next].slice(-100)
  }
  if (event.type === 'warning') {
    return [...steps, { id: `warning:${steps.length}`, kind: 'note' as const, label: text(['执行提示', 'Execution note']), status: 'completed' as const, detail: processValue(event.warning) }].slice(-100)
  }
  if (event.type === 'error') return [...settleProcess(steps, 'failed'), { id: 'error', kind: 'note' as const, label: text(['执行失败', 'Execution failed']), status: 'failed' as const, detail: event.message }].slice(-100)
  // Text deltas are the visible assistant reply, not an invented reasoning trace.
  return steps
}
