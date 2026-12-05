import type { EditorAiStreamEvent, EditorAiUsage } from '@mo-gallery/ai-agent'
import { normalizeAgentToolName } from '@/lib/agent-tools/tool-name'

type AgentStreamHandlers = {
  signal?: AbortSignal
  onChunk: (text: string) => void
  onContent?: (text: string) => void
  onEvent: (event: EditorAiStreamEvent) => void
  onUsage: (usage: EditorAiUsage) => void
  /** 后端按场景解析出来的子进程工作目录（kind: "workspace"，一轮开头先到）。 */
  onWorkspace?: (workspace: string) => void
}

/**
 * 消费桌面 Agent runtime 的 NDJSON 事件流。外部 CLI Agent（Claude Code /
 * Codex / opencode）共用同一条传输：Go 侧把各家 CLI 的原生输出归一成
 * agent_runtime.Event 再逐行写回，因此这里只认 `kind`，不认后端。
 */
export async function consumeAgentStream(response: Response, handlers: AgentStreamHandlers): Promise<string> {
  if (!response.ok) throw new Error(await response.text() || `Agent request failed (${response.status})`)
  if (!response.body) throw new Error('Agent stream unavailable')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let pending = ''
  let content = ''
  let stopped = false
  const responseId = crypto.randomUUID()
  // 跨工具调用的多段思考必须各用各的 id：共用一个 id 会被 reducer 追加成一整块，
  // 分段丢失、句子粘连，计时也只算到第一次工具调用。
  let lastVisibleKind: 'text' | 'reasoning' | 'tool' | null = null
  let textSegment = 0
  let reasoningSegment = 0
  handlers.onEvent({ type: 'response-start', id: responseId })
  const dispatch = (line: string) => {
    if (!line.trim()) return
    const value: unknown = JSON.parse(line)
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Agent event')
    const event = value as Record<string, unknown>
    switch (event.kind) {
      case 'workspace': {
        // 工作目录是按场景算出来的（设置里已经看不到），界面靠这条事件显示它。
        if (typeof event.workspace === 'string' && event.workspace) handlers.onWorkspace?.(event.workspace)
        break
      }
      case 'message_chunk':
      case 'thought_chunk': {
        if (typeof event.text !== 'string') throw new Error('Invalid Agent text event')
        const kind = event.kind === 'message_chunk' ? 'text' : 'reasoning'
        if (kind === 'reasoning' && lastVisibleKind !== 'reasoning') reasoningSegment += 1
        if (kind === 'text' && lastVisibleKind !== 'text') textSegment += 1
        lastVisibleKind = kind
        const type = kind === 'text' ? 'text-delta' : 'reasoning-delta'
        const segment = kind === 'text' ? textSegment : reasoningSegment
        handlers.onEvent({ type, id: `${responseId}-${type}-${segment}`, text: event.text })
        if (kind === 'text') { content += event.text; handlers.onChunk(event.text) }
        break
      }
      case 'message_final': {
        if (typeof event.text !== 'string') throw new Error('Invalid Agent final event')
        if (event.text.startsWith(content)) {
          const suffix = event.text.slice(content.length)
          if (suffix) {
            if (lastVisibleKind !== 'text') textSegment += 1
            lastVisibleKind = 'text'
            handlers.onChunk(suffix)
            handlers.onEvent({ type: 'text-delta', id: `${responseId}-text-delta-${textSegment}`, text: suffix })
          }
        }
        content = event.text
        handlers.onContent?.(content)
        break
      }
      case 'tool_call':
      case 'tool_call_update': {
        lastVisibleKind = 'tool'
        // 同一 ToolCallID 上的 started/completed 必须合并成一个 trace 块，
        // 否则工具卡片会重复出现且永远停在 running。
        const id = typeof event.toolCallId === 'string' ? event.toolCallId : ''
        if (!id) break
        // Mastra 给成 `desktop_library_search_assets`、Claude Code 给成
        // `mcp__desktop__...`：还原成目录里的裸名，工具卡片才认得出这条结果。
        const rawName = [event.toolTitle, event.toolKind].find(value => typeof value === 'string' && value) as string | undefined ?? 'tool'
        const name = normalizeAgentToolName(rawName)
        // 参数只在「真的带回来了」时才往下传：tool_call_update 大多只有结果，把它当成
        // `input: null` 传下去会把 tool_call 阶段记好的入参覆盖成空 —— Mastra 的调用链
        // 就是这样丢掉参数的（卡片点开只有输出、没有入参）。
        const input = event.toolInput ?? undefined
        if (event.kind === 'tool_call') {
          handlers.onEvent({ type: 'tool-input-start', id, name })
          handlers.onEvent({
            type: 'tool-call', id, name,
            ...(input === undefined ? {} : { input }),
          })
          break
        }
        if (event.toolStatus === 'failed') {
          const output = event.toolOutput
          handlers.onEvent({
            type: 'tool-error', id, name,
            ...(input === undefined ? {} : { input }),
            error: typeof output === 'string' ? output : JSON.stringify(output ?? '工具执行失败'),
          })
          break
        }
        handlers.onEvent({
          type: 'tool-result', id, name,
          ...(input === undefined ? {} : { input }),
          output: event.toolOutput ?? null,
        })
        break
      }
      case 'usage': {
        if (!event.usage || typeof event.usage !== 'object' || Array.isArray(event.usage)) throw new Error('Invalid Agent usage event')
        const source = event.usage as Record<string, unknown>
        const usage: EditorAiUsage = {}
        for (const key of ['inputTokens', 'outputTokens', 'reasoningTokens', 'cacheReadTokens'] as const) {
          const tokenCount = source[key]
          if (typeof tokenCount === 'number' && Number.isFinite(tokenCount) && tokenCount >= 0) usage[key] = tokenCount
        }
        handlers.onUsage(usage)
        break
      }
      case 'error': throw new Error(typeof event.error === 'string' ? event.error : 'Agent runtime failed')
      case 'stop':
        if (event.stopReason === 'cancelled') throw new DOMException('The operation was aborted', 'AbortError')
        if (event.stopReason !== 'completed') throw new Error('Agent turn did not complete')
        stopped = true
        break
    }
  }
  try {
    for (;;) {
      handlers.signal?.throwIfAborted()
      const { value, done } = await reader.read()
      pending += decoder.decode(value, { stream: !done })
      let newline = pending.indexOf('\n')
      while (newline >= 0) {
        dispatch(pending.slice(0, newline))
        pending = pending.slice(newline + 1)
        newline = pending.indexOf('\n')
      }
      if (pending.length > 16 * 1024 * 1024) throw new Error('Agent stream line exceeds limit')
      if (done) break
    }
    dispatch(pending)
    handlers.signal?.throwIfAborted()
    if (!stopped) throw new Error('Agent stream ended before completion')
    handlers.onEvent({ type: 'response-end', id: responseId })
    return content
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
