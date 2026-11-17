// Mastra Agent + MCPClient 装配：把一条 RunRequest 变成 Event 的 async iterator。
//
// 每轮一个子进程，无常驻状态（与 dsh/external 后端一致）：会话历史由渲染层拼进
// RunRequest.task，这里不碰 memory / storage，也不引入 @mastra/memory。
import { Agent } from '@mastra/core/agent'
import { MCPClient } from '@mastra/mcp'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { DEFAULT_INSTRUCTIONS, describeError } from './protocol.mjs'
import { mapChunk } from './stream-map.mjs'

/** provider 名：同时是 reasoningEffort 等 providerOptions 的键名。 */
export const PROVIDER_NAME = 'emulsion'

/**
 * 构造指向本机 Go 代理的语言模型。
 * baseURL 由 Go 注入（http://127.0.0.1:<port>/v1），密钥也由代理补，
 * 所以这里不能、也不需要传 apiKey。
 */
export function createModel(request) {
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
 * 有图片时改为一条 user 消息：文本 part = task，后接每张图一个 image part。
 *
 * image part 形状取自已安装 @mastra/core 1.79.0 的内部 AI SDK v5 类型
 * （dist/_types/@internal_ai-sdk-v5/…/index.d.ts: ImagePart =
 * { type: 'image', image: DataContent | URL, mediaType?: string }），
 * 这是 MessageListInput 接受的形状。Mastra 会把它转成 provider v4 的
 * { type: 'file', mediaType: 'image/*', data: { type: 'data', data: <base64> } }，
 * 再由 @ai-sdk/openai-compatible 拼成 `image_url: { url: 'data:image/…;base64,…' }`。
 */
export function buildStreamInput(request) {
  const images = request.images ?? []
  if (images.length === 0) return request.task
  return {
    role: 'user',
    content: [
      { type: 'text', text: request.task },
      // data 是 Go 侧 base64.StdEncoding 的裸 base64（不带 data: 前缀），
      // AI SDK 把字符串当作 inline base64 数据，mediaType 决定 data URL 的媒体类型。
      ...images.map((image) => ({ type: 'image', image: image.data, mediaType: image.mediaType })),
    ],
  }
}

/**
 * 只保留每个 MCP server 的 tools 白名单。
 * @mastra/mcp 的键名是 `<serverName>_<toolName>`，白名单里给的是裸 toolName。
 */
export function selectTools(tools, mcpServers) {
  const selected = {}
  const namespaces = mcpServers
    .map((server) => ({ name: server.name, allowed: new Set(server.tools) }))
    .sort((a, b) => b.name.length - a.name.length)
  for (const [key, tool] of Object.entries(tools ?? {})) {
    for (const { name, allowed } of namespaces) {
      const prefix = `${name}_`
      if (!key.startsWith(prefix)) continue
      if (allowed.has(key.slice(prefix.length))) selected[key] = tool
      break
    }
  }
  return selected
}

/**
 * 跑一轮 Agent，按到达顺序 yield Event。
 *
 * @param {object} request 校验后的 RunRequest
 * @param {object} [options]
 * @param {AbortSignal} [options.signal] 取消信号（SIGTERM/SIGINT 或 Go 侧 kill）
 * @param {(message: string) => void} [options.log] stderr 日志
 * @param {object} [options.model] 仅测试注入：替换 provider.chatModel()，避免连网
 */
export async function* streamEvents(request, options = {}) {
  const log = options.log ?? (() => {})
  const serverNames = request.mcpServers.map((server) => server.name)
  const model = options.model ?? createModel(request)

  let mcp = null
  try {
    let tools
    if (request.mcpServers.length > 0) {
      mcp = new MCPClient({
        servers: Object.fromEntries(
          request.mcpServers.map((server) => [
            server.name,
            {
              command: server.command,
              args: server.args,
              env: server.env,
              // 子进程 stderr 与 sidecar 一样走 stderr，绝不混进 stdout 的协议流。
              stderr: 'inherit',
            },
          ]),
        ),
      })
      const { tools: discovered, errors } = await mcp.listToolsWithErrors()
      for (const [name, message] of Object.entries(errors ?? {})) log(`mcp server ${name} unavailable: ${message}`)
      tools = selectTools(discovered, request.mcpServers)
    }

    const agent = new Agent({
      name: PROVIDER_NAME,
      instructions: request.instructions.trim().length > 0 ? request.instructions : DEFAULT_INSTRUCTIONS,
      model,
      tools,
    })

    // 注意：@mastra/core 1.79 不接受通过 stream 选项关闭重试；baseURL 是本机代理，
    // 代理不可用时这一轮会在 Mastra 内部重试后（实测约 6s）以 error chunk 结束。
    const streamOptions = { maxSteps: request.maxSteps }
    // @mastra/core 1.79 只认 modelSettings.temperature；顶层 temperature 会被静默丢弃
    // （实测直连 provider 的请求体里没有 temperature）。其余 modelSettings 交给 Mastra 默认值。
    if (typeof request.temperature === 'number') streamOptions.modelSettings = { temperature: request.temperature }
    if (options.signal) streamOptions.abortSignal = options.signal
    if (request.reasoningEffort) {
      streamOptions.providerOptions = { [PROVIDER_NAME]: { reasoningEffort: request.reasoningEffort } }
    }

    const output = await agent.stream(buildStreamInput(request), streamOptions)
    for await (const chunk of output.fullStream) {
      for (const event of mapChunk(chunk, { serverNames })) yield event
    }
  } finally {
    if (mcp) {
      try {
        await mcp.disconnect()
      } catch (cause) {
        log(`mcp disconnect failed: ${describeError(cause)}`)
      }
    }
  }
}

/** AbortError 判定：Mastra/AI SDK 在取消时抛的异常形状不统一，按 name 兜底。 */
export function isAbortError(cause) {
  if (!cause) return false
  if (cause.name === 'AbortError' || cause.name === 'TimeoutError') return true
  return typeof cause.message === 'string' && /aborted|abort/i.test(cause.message)
}
