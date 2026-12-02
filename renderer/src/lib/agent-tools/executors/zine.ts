/**
 * zine 场景的执行器（影集跨页：读快照、读操作词汇表、提交操作批次）。
 *
 * 执行体在 `lib/zine/ai/mcp-tools.ts`——它和内建模型复用同一条宿主管线
 * （authorization → simulate → commit → 可撤销改动集），这里只做两件事：
 * 按工具名登记，以及把信封 encode 成字符串（外部桥的载荷就是这段字符串）。
 *
 * `zine_submit_operations` 是 `undoable-batch`：改动一次性提交成可整批撤销的改动集，
 * 用户事后能在设计助手面板里撤掉，而不是调用前先弹一次确认。
 */
import { registerAgentTools } from '../registry'
import { zineAgentRequest } from '@/lib/zine/ai/agent-conversation'
import { ZINE_TOOL_HANDLERS, type ZineMcpEnvelope } from '@/lib/zine/ai/mcp-tools'

function encode(envelope: ZineMcpEnvelope): string {
  return JSON.stringify(envelope)
}

registerAgentTools(
  'zine',
  Object.fromEntries(
    Object.entries(ZINE_TOOL_HANDLERS).map(([name, handler]) => [
      name,
      async invocation => {
        const request = name === 'zine_operations_guide' ? undefined : zineAgentRequest(invocation.requestId)
        return encode(await handler(invocation.arguments, request?.conversationId, request?.target))
      },
    ]),
  ),
  { zine_submit_operations: 'undoable-batch' },
)
