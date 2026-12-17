// 一个 Agent 循环，服务所有 scene。
//
// 与旧实现的关键差别：这里不再区分 chat / task 两个 Agent——instructions 与工具
// 白名单本来就在 RunRequest 里，两套构造函数只会让「同一个模型在两处行为不同」。
// 会话历史仍由渲染层拼进 task，本服务不碰 memory / storage。
import { Agent } from '@mastra/core/agent'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { COMMUNICATION_INSTRUCTIONS, DEFAULT_INSTRUCTIONS, type RunRequest } from '../protocol/run-request.js'
import { mapChunk } from '../protocol/stream-map.js'
import { errorEvent, messageFinal, stopEvent, type Event } from '../protocol/event.js'
import { toolsFor } from '../mcp/client.js'
import { requireTools } from '../mcp/select-tools.js'
import { describeError, type LogFn } from '../runtime/log.js'

/** provider 名：同时是 reasoningEffort 等 providerOptions 的键名。 */
export const PROVIDER_NAME = 'emulsion'

/** 指向本机 Go 代理的语言模型：baseURL 由 Go 注入，密钥由代理补。 */
export function createModel(request: Pick<RunRequest, 'baseURL' | 'model'>) {
  const provider = createOpenAICompatible({
    name: PROVIDER_NAME,
    baseURL: request.baseURL,
    // stream_options.include_usage：只有带上它，OpenAI 兼容代理才会在末尾回 usage。
    includeUsage: true,
  })
  return provider.chatModel(request.model)
}

/**
 * agent.stream 的输入。无图片时保持纯字符串（history 已拼在 task 里）；
 * 有图片时改成一条 user 消息：文本 part = task，后接每张图一个 image part。
 * image part 形状取自已安装 @mastra/core 1.79.0 内部 AI SDK v5 的 ImagePart。
 */
export function buildStreamInput(request: RunRequest): unknown {
  const images = request.images ?? []
  if (images.length === 0) return request.task
  return {
    role: 'user',
    content: [
      { type: 'text', text: request.task },
      // data 是 Go 侧 base64.StdEncoding 的裸 base64（不带 data: 前缀）。
      ...images.map((image) => ({ type: 'image', image: image.data, mediaType: image.mediaType })),
    ],
  }
}

/** AbortError 判定：Mastra / AI SDK 在取消时抛的异常形状不统一，按 name 兜底。 */
export function isAbortError(cause: unknown): boolean {
  if (!cause || typeof cause !== 'object') return false
  const name = (cause as { name?: unknown }).name
  if (name === 'AbortError' || name === 'TimeoutError') return true
  const message = (cause as { message?: unknown }).message
  return typeof message === 'string' && /aborted|abort/i.test(message)
}

export interface RunTurnOptions {
  signal: AbortSignal
  log: LogFn
  /** 仅测试注入：替换 createModel()，避免连网。 */
  model?: unknown
}

/**
 * 跑一轮，按到达顺序 yield Event，并保证最后一定有一条终止事件：
 * 取消 → stop(cancelled)，正常 → message_final + stop(completed)，失败 → error。
 * 半截回答绝不能被当成完整回答。
 */
export async function* runTurn(request: RunRequest, options: RunTurnOptions): AsyncGenerator<Event> {
  const { signal, log } = options
  const serverNames = request.mcpServers.map((server) => server.name)
  let text = ''
  let step = 0
  let textSegment = 0
  let continuingText = false
  let finishReason: unknown
  let cancelled = false
  let releaseTools: (() => Promise<void>) | undefined

  try {
    const acquired = await toolsFor(request.mcpServers, log)
    releaseTools = acquired.release
    const tools = acquired.tools
    signal.throwIfAborted()
    requireTools(tools, serverNames, request.requiredTools)
    const agent = new Agent({
      // id 是 Mastra 1.79 的必填项（用于 registry 与 trace）；name 才是给人看的。
      id: PROVIDER_NAME,
      name: PROVIDER_NAME,
      instructions: [request.instructions.trim().length > 0 ? request.instructions : DEFAULT_INSTRUCTIONS, COMMUNICATION_INSTRUCTIONS].join('\n\n'),
      model: (options.model ?? createModel(request)) as never,
      // MCP 工具的运行时类型由 @mastra/mcp 决定，这里只做交接。
      tools: (Object.keys(tools).length > 0 ? tools : undefined) as never,
    })

    const streamOptions: Record<string, unknown> = { maxSteps: request.maxSteps }
    // @mastra/core 1.79 只认 modelSettings.temperature；顶层 temperature 会被静默丢弃。
    if (typeof request.temperature === 'number') streamOptions.modelSettings = { temperature: request.temperature }
    streamOptions.abortSignal = signal
    if (request.reasoningEffort) {
      streamOptions.providerOptions = { [PROVIDER_NAME]: { reasoningEffort: request.reasoningEffort } }
    }

    const output = (await agent.stream(buildStreamInput(request) as never, streamOptions as never)) as {
      fullStream: AsyncIterable<unknown>
    }
    for await (const chunk of output.fullStream) {
      if (signal.aborted) {
        cancelled = true
        break
      }
      const part = chunk as { type: string; payload?: { stepResult?: { reason?: unknown } } }
      if (part.type === 'step-start') {
        step += 1
        text = ''
        continuingText = false
      }
      if (part.type === 'finish') finishReason = part.payload?.stepResult?.reason
      for (const event of mapChunk(chunk, { serverNames })) {
        if (event.kind === 'message_chunk') {
          if (!continuingText) {
            textSegment += 1
            text = ''
            continuingText = true
          }
          event.messageId = `step-${step}-text-${textSegment}`
          text += event.text ?? ''
        }
        if (event.kind === 'thought_chunk' || event.kind === 'tool_call' || event.kind === 'tool_call_update') continuingText = false
        if (event.kind === 'error') {
          // error 是终止事件：交给调用方判失败，不再补 completed。
          yield event
          return
        }
        yield event
      }
    }
  } catch (cause) {
    if (signal.aborted || isAbortError(cause)) {
      cancelled = true
    } else {
      log('error', 'turn failed', { error: describeError(cause), stack: (cause as Error)?.stack })
      yield errorEvent(describeError(cause))
      return
    }
  } finally {
    await releaseTools?.()
  }

  if (cancelled || signal.aborted) {
    yield stopEvent('cancelled')
    return
  }
  if (finishReason !== 'stop') {
    yield errorEvent(`Agent 未完成答复（${String(finishReason)}），已保留执行过程。`)
    return
  }
  yield messageFinal(text, `step-${step}-text-${textSegment}`)
  yield stopEvent('completed')
}
