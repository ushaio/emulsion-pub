// Mastra `agent.stream().fullStream` chunk → 协议 Event 的纯映射。
//
// chunk 形状来自已安装的 @mastra/core@1.79.0：
//   dist/stream/types.d.ts   AgentChunkType = BaseChunkType & { type, payload }
//   BaseChunkType = { runId, from, traceId?, metadata? }
// 已实测（用 mock LanguageModelV4 驱动）会出现的 type：
//   start / step-start / text-start / text-delta / text-end /
//   reasoning-start / reasoning-delta / reasoning-end / tool-call / tool-result /
//   tool-error / step-finish / finish / error / abort
// 其中 text-delta 的正文在 payload.text（不是 delta），tool-call 的参数在 payload.args。
import {
  messageChunk,
  thoughtChunk,
  toolCall,
  toolCallUpdate,
  usageEvent,
  errorEvent,
  describeError,
} from './protocol.mjs'

/**
 * @mastra/mcp 把工具名命名空间化成 `<serverName>_<toolName>`（见 MCPClient.listTools 文档）。
 * 归一化成与 external 后端 trace 一致的裸工具名：先试最长 server 名，避免
 * `emulsion-desktop` 与 `emulsion` 这类前缀重叠时误截。
 */
export function stripServerPrefix(toolName, serverNames = []) {
  const name = String(toolName ?? '')
  const candidates = [...serverNames].filter((value) => typeof value === 'string' && value.length > 0).sort((a, b) => b.length - a.length)
  for (const server of candidates) {
    const prefix = `${server}_`
    if (name.startsWith(prefix) && name.length > prefix.length) return name.slice(prefix.length)
  }
  return name
}

/** toolTitle 用的工具名：去掉 MCP server 前缀。 */
export function toolTitleFor(toolName, serverNames = []) {
  return stripServerPrefix(toolName, serverNames)
}

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * Mastra 的 finish payload 里 `output.usage` 是 AI SDK 风格的 LanguageModelUsage：
 * `{inputTokens, outputTokens, totalTokens, reasoningTokens?, cachedInputTokens?}`。
 * Go 侧 Usage 只要四个整型，缺失一律补 0。
 */
export function normalizeUsage(usage) {
  const source = usage && typeof usage === 'object' ? usage : {}
  const inputDetails = source.inputTokenDetails && typeof source.inputTokenDetails === 'object' ? source.inputTokenDetails : {}
  const outputDetails = source.outputTokenDetails && typeof source.outputTokenDetails === 'object' ? source.outputTokenDetails : {}
  return {
    inputTokens: Math.trunc(finite(source.inputTokens)),
    outputTokens: Math.trunc(finite(source.outputTokens)),
    reasoningTokens: Math.trunc(finite(source.reasoningTokens ?? outputDetails.reasoningTokens)),
    cacheReadTokens: Math.trunc(finite(source.cachedInputTokens ?? inputDetails.cacheReadTokens)),
  }
}

/** toolOutput 必须能进 JSON：Error 取文本，无法序列化的对象退化成字符串。 */
function toolOutputValue(value) {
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
 * 一个 Mastra chunk → 0..n 个 Event。
 * 未列出的 chunk 类型（start/step-start/text-start/reasoning-end/step-finish/raw 等）
 * 对渲染层没有语义，直接丢弃。
 */
export function mapChunk(chunk, { serverNames = [] } = {}) {
  if (chunk === null || typeof chunk !== 'object') return []
  const payload = chunk.payload && typeof chunk.payload === 'object' ? chunk.payload : {}
  switch (chunk.type) {
    case 'text-delta': {
      const text = typeof payload.text === 'string' ? payload.text : ''
      return text.length > 0 ? [messageChunk(text)] : []
    }
    case 'reasoning-delta': {
      const text = typeof payload.text === 'string' ? payload.text : ''
      return text.length > 0 ? [thoughtChunk(text)] : []
    }
    case 'tool-call':
      return [
        toolCall({
          toolCallId: payload.toolCallId,
          toolTitle: toolTitleFor(payload.toolName, serverNames),
          toolInput: toolOutputValue(payload.args),
        }),
      ]
    case 'tool-result':
      return [
        toolCallUpdate({
          toolCallId: payload.toolCallId,
          toolTitle: toolTitleFor(payload.toolName, serverNames),
          toolStatus: 'completed',
          toolOutput: toolOutputValue(payload.result),
        }),
      ]
    case 'tool-error':
      return [
        toolCallUpdate({
          toolCallId: payload.toolCallId,
          toolTitle: toolTitleFor(payload.toolName, serverNames),
          toolStatus: 'failed',
          toolOutput: describeError(payload.error),
        }),
      ]
    case 'tool-output-denied':
      return [
        toolCallUpdate({
          toolCallId: payload.toolCallId,
          toolTitle: toolTitleFor(payload.toolName, serverNames),
          toolStatus: 'failed',
          toolOutput: '工具调用被拒绝',
        }),
      ]
    case 'finish':
      return [usageEvent(normalizeUsage(payload.output?.usage))]
    case 'error':
      return [errorEvent(describeError(payload.error))]
    default:
      return []
  }
}
