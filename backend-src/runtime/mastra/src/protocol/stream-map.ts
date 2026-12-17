// Mastra `agent.stream().fullStream` chunk → 协议 Event 的纯映射。
//
// chunk 形状来自 @mastra/core@1.79.0（AgentChunkType = { type, payload, ... }）：
// text-delta 的正文在 payload.text，tool-call 的参数在 payload.args。
// 未列出的类型（start / step-start / text-start / reasoning-end / step-finish 等）
// 对渲染层没有语义，直接丢弃。
import {
  messageChunk,
  thoughtChunk,
  toolCall,
  toolCallUpdate,
  usageEvent,
  errorEvent,
  type Event,
} from './event.js'
import { describeError } from '../runtime/log.js'

/**
 * @mastra/mcp 把工具名命名空间化成 `<serverName>_<toolName>`。归一化成与 external
 * 后端 trace 一致的裸工具名：先试最长 server 名，避免 `emulsion-desktop` 与
 * `emulsion` 这类前缀重叠时误截。
 */
export function stripServerPrefix(toolName: unknown, serverNames: string[] = []): string {
  const name = String(toolName ?? '')
  const candidates = [...serverNames]
    .filter((value) => typeof value === 'string' && value.length > 0)
    .sort((a, b) => b.length - a.length)
  for (const server of candidates) {
    const prefix = `${server}_`
    if (name.startsWith(prefix) && name.length > prefix.length) return name.slice(prefix.length)
  }
  return name
}

/** toolTitle 用的工具名：去掉 MCP server 前缀。 */
export function toolTitleFor(toolName: unknown, serverNames: string[] = []): string {
  return stripServerPrefix(toolName, serverNames)
}

function finite(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * Mastra 的 finish payload 里 `output.usage` 是 AI SDK 风格的 LanguageModelUsage。
 * Go 侧 Usage 只要四个整型，缺失一律补 0。
 */
export function normalizeUsage(usage: unknown): {
  inputTokens: number
  outputTokens: number
  reasoningTokens: number
  cacheReadTokens: number
} {
  const source = usage && typeof usage === 'object' ? (usage as Record<string, unknown>) : {}
  const inputDetails =
    source.inputTokenDetails && typeof source.inputTokenDetails === 'object'
      ? (source.inputTokenDetails as Record<string, unknown>)
      : {}
  const outputDetails =
    source.outputTokenDetails && typeof source.outputTokenDetails === 'object'
      ? (source.outputTokenDetails as Record<string, unknown>)
      : {}
  return {
    inputTokens: Math.trunc(finite(source.inputTokens)),
    outputTokens: Math.trunc(finite(source.outputTokens)),
    reasoningTokens: Math.trunc(finite(source.reasoningTokens ?? outputDetails.reasoningTokens)),
    cacheReadTokens: Math.trunc(finite(source.cachedInputTokens ?? inputDetails.cacheReadTokens)),
  }
}

/** toolOutput 必须能进 JSON：Error 取文本，无法序列化的对象退化成字符串。 */
function toolOutputValue(value: unknown): unknown {
  if (value === undefined || value === null) return ''
  if (value instanceof Error) return describeError(value)
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  try {
    JSON.stringify(value)
    return value
  } catch {
    return String(value)
  }
}

/**
 * toolInput 用的同一套转换，但「没有入参」要留 `undefined` 而不是 `''`：
 * 空串在宿主侧算「有值」，会把先前记好的参数冲掉。
 */
function toolArgsValue(value: unknown): unknown {
  if (value === undefined || value === null) return undefined
  const converted = toolOutputValue(value)
  if (typeof converted === 'string' && !converted.trim()) return undefined
  return converted
}

/** 一个 Mastra chunk → 0..n 个 Event。 */
export function mapChunk(chunk: unknown, context: { serverNames?: string[] } = {}): Event[] {
  if (chunk === null || typeof chunk !== 'object') return []
  const serverNames = context.serverNames ?? []
  const typed = chunk as { type?: unknown; payload?: unknown }
  const payload =
    typed.payload && typeof typed.payload === 'object' ? (typed.payload as Record<string, unknown>) : {}
  switch (typed.type) {
    case 'text-delta': {
      const text = typeof payload.text === 'string' ? payload.text : ''
      return text.length > 0 ? [messageChunk(text, String(payload.id ?? ''))] : []
    }
    case 'reasoning-delta': {
      const text = typeof payload.text === 'string' ? payload.text : ''
      return text.length > 0 ? [thoughtChunk(text)] : []
    }
    case 'tool-call':
      return [
        toolCall({
          toolCallId: String(payload.toolCallId ?? ''),
          toolTitle: toolTitleFor(payload.toolName, serverNames),
          // 参数键按 Mastra 的 `args` 为准，其余几个是防御：协议若换了字段名，
          // 调用链至少还能显示入参，而不是一张只有结果的卡片。
          toolInput: toolArgsValue(payload.args ?? payload.input ?? payload.toolInput),
        }),
      ]
    case 'tool-result':
      return [
        toolCallUpdate({
          toolCallId: String(payload.toolCallId ?? ''),
          toolTitle: toolTitleFor(payload.toolName, serverNames),
          toolStatus: 'completed',
          toolOutput: toolOutputValue(payload.result),
          ...(payload.args === undefined ? {} : { toolInput: toolArgsValue(payload.args) }),
        }),
      ]
    case 'tool-error':
      return [
        toolCallUpdate({
          toolCallId: String(payload.toolCallId ?? ''),
          toolTitle: toolTitleFor(payload.toolName, serverNames),
          toolStatus: 'failed',
          toolOutput: describeError(payload.error),
        }),
      ]
    case 'tool-output-denied':
      return [
        toolCallUpdate({
          toolCallId: String(payload.toolCallId ?? ''),
          toolTitle: toolTitleFor(payload.toolName, serverNames),
          toolStatus: 'failed',
          toolOutput: '工具调用被拒绝',
        }),
      ]
    case 'finish': {
      const output =
        payload.output && typeof payload.output === 'object' ? (payload.output as Record<string, unknown>) : {}
      return [usageEvent(normalizeUsage(output.usage))]
    }
    case 'error':
      return [errorEvent(describeError(payload.error))]
    default:
      return []
  }
}
