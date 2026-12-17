// Event 构造：字段名与 services/agent_runtime/runtime.go 的 json tag 一一对应。
// 这道契约是「跨语言、跨进程」的唯一接口，改名要同步改 Go 侧与渲染层的消费方。
export const EVENT_KINDS = [
  'message_chunk',
  'thought_chunk',
  'tool_call',
  'tool_call_update',
  'usage',
  'message_final',
  'stop',
  'error',
] as const

export type EventKind = (typeof EVENT_KINDS)[number]

export interface Usage {
  inputTokens?: number
  outputTokens?: number
  reasoningTokens?: number
  cacheReadTokens?: number
}

export interface Event {
  kind: EventKind
  text?: string
  messageId?: string
  toolCallId?: string
  toolTitle?: string
  toolKind?: 'mcp'
  toolStatus?: string
  toolInput?: unknown
  toolOutput?: unknown
  usage?: Usage
  stopReason?: string
  error?: string
}

export function messageChunk(text: string, messageId: string): Event {
  return { kind: 'message_chunk', text: String(text ?? ''), messageId }
}

export function thoughtChunk(text: string): Event {
  return { kind: 'thought_chunk', text: String(text ?? '') }
}

export function toolCall(input: { toolCallId: string; toolTitle: string; toolInput?: unknown }): Event {
  return {
    kind: 'tool_call',
    toolCallId: String(input.toolCallId ?? ''),
    toolTitle: String(input.toolTitle ?? ''),
    toolKind: 'mcp',
    toolStatus: 'in_progress',
    toolInput: input.toolInput,
  }
}

export function toolCallUpdate(input: {
  toolCallId: string
  toolTitle: string
  toolStatus: string
  toolOutput?: unknown
  /** 结果块里有时也带着原始入参：带上它，宿主在 tool_call 那步漏了参数时还能补回来。 */
  toolInput?: unknown
}): Event {
  return {
    kind: 'tool_call_update',
    toolCallId: String(input.toolCallId ?? ''),
    toolTitle: String(input.toolTitle ?? ''),
    toolKind: 'mcp',
    toolStatus: input.toolStatus,
    toolOutput: input.toolOutput,
    ...(input.toolInput === undefined ? {} : { toolInput: input.toolInput }),
  }
}

export function usageEvent(usage: Usage): Event {
  return {
    kind: 'usage',
    usage: {
      inputTokens: usage.inputTokens ?? 0,
      outputTokens: usage.outputTokens ?? 0,
      reasoningTokens: usage.reasoningTokens ?? 0,
      cacheReadTokens: usage.cacheReadTokens ?? 0,
    },
  }
}

export function messageFinal(text: string, messageId: string): Event {
  return { kind: 'message_final', text: String(text ?? ''), messageId }
}

export function stopEvent(stopReason: 'completed' | 'cancelled'): Event {
  return { kind: 'stop', stopReason }
}

export function errorEvent(message: string): Event {
  return { kind: 'error', error: String(message ?? '') }
}

/** 终止类事件：SSE 流必须在最后给出一条，否则界面会把半截回答当成完整回答。 */
export function isTerminal(event: Event): boolean {
  return event.kind === 'stop' || event.kind === 'error'
}
