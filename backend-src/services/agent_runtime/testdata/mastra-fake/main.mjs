#!/usr/bin/env node
// 假 Mastra sidecar：读一行 RunRequest，按 MASTRA_FAKE_MODE 打印固定事件。
//
// 只服务 Go 侧协议测试（services/agent_runtime/mastra_test.go），不参与打包，
// 也不连网：它证明的是 Go 写了什么、读得懂什么、进程怎么收尾，而不是 Mastra
// 本身的行为。
//
// MASTRA_FAKE_MODE:
//   events（默认）  完整一轮：思考、正文、工具开始/结束、用量、最终文本、stop
//   exit1          只写 stderr 并以 1 退出，不产生任何事件
//   exit0-empty    什么都不发就以 0 退出（Go 必须补一个 error 事件）
//   sleep          发一条正文后挂住，等 Go 侧取消（杀进程树）
//
// MASTRA_FAKE_DUMP 给定时把收到的原始 stdin 落盘，测试据此断言 RunRequest。
import { readFileSync, writeFileSync } from 'node:fs'

const mode = process.env.MASTRA_FAKE_MODE || 'events'
const dumpPath = process.env.MASTRA_FAKE_DUMP || ''

const input = readFileSync(0, 'utf8')
if (dumpPath) writeFileSync(dumpPath, input)

let request = null
try {
  request = JSON.parse(input)
} catch {
  request = null
}

const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`)

if (mode === 'sleep') {
  emit({ kind: 'message_chunk', text: '等待取消' })
  setInterval(() => {}, 1 << 30)
} else if (mode === 'exit1') {
  process.stderr.write('假 sidecar 失败：假模型不可达\n')
  process.exitCode = 1
} else if (mode === 'exit0-empty') {
  // 故意不产生任何事件：验证 Go 侧不会把「什么都没说就退出」当成成功。
} else if (
  !request ||
  request.version !== 1 ||
  typeof request.baseURL !== 'string' ||
  !request.baseURL.startsWith('http://127.0.0.1:') ||
  typeof request.task !== 'string' ||
  request.task.trim() === ''
) {
  emit({ kind: 'error', error: `invalid RunRequest: ${input.slice(0, 200)}` })
  process.exitCode = 1
} else {
  emit({ kind: 'thought_chunk', text: '先读一遍请求' })
  emit({ kind: 'message_chunk', text: '第一段' })
  emit({
    kind: 'tool_call',
    toolCallId: 'call-1',
    toolTitle: 'page_read_context',
    toolKind: 'mcp',
    toolStatus: 'in_progress',
    toolInput: { page: 'ai' },
  })
  emit({
    kind: 'tool_call_update',
    toolCallId: 'call-1',
    toolTitle: 'page_read_context',
    toolStatus: 'completed',
    toolOutput: { ok: true },
  })
  emit({ kind: 'usage', usage: { inputTokens: 11, outputTokens: 5, reasoningTokens: 2, cacheReadTokens: 3 } })
  emit({ kind: 'message_final', text: '完整回答' })
  emit({ kind: 'stop', stopReason: 'completed' })
}
