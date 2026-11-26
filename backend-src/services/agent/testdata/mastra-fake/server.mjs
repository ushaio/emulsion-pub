#!/usr/bin/env node
// 假 Mastra 服务：只服务 Go 侧端到端测试（services/agent/mastra_server_test.go），
// 不参与打包，也不连网。它证明的是「supervisor 拉起的进程能被探活、能收 RunRequest、
// 能按 SSE 回事件、能被取消」，而不是 Mastra 本身的行为。
//
// MASTRA_FAKE_MODE:
//   events（默认）  完整一轮：思考、正文、工具开始/结束、用量、最终文本、stop
//   never-settles  只发一条正文就关流（Go 必须补一个 error 事件）
//   sleep          发一条正文后挂住，等 /cancel 或客户端断开
//   exit1          监听前就以 1 退出（supervisor 必须报「启动后立即退出」）
//
// MASTRA_FAKE_DUMP 给定时把收到的 RunRequest 落盘，测试据此断言请求体。
import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'

const mode = process.env.MASTRA_FAKE_MODE || 'events'
const dumpPath = process.env.MASTRA_FAKE_DUMP || ''
const port = Number.parseInt(process.env.EMULSION_MASTRA_PORT || '0', 10)
const token = process.env.EMULSION_MASTRA_TOKEN || ''

if (mode === 'exit1') {
  process.stderr.write('假 Mastra 服务失败：故意退出\n')
  process.exit(1)
}

const writeEvent = (res, event) => {
  res.write(`data: ${JSON.stringify(event)}\n\n`)
}

const readBody = (req) =>
  new Promise((resolve) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
  })

const server = createServer(async (req, res) => {
  if (req.headers.authorization !== `Bearer ${token}`) {
    res.writeHead(401, { 'content-type': 'application/json' })
    res.end('{"ok":false,"error":"unauthorised"}')
    return
  }
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, version: 'fake', pid: process.pid, uptimeMs: 1, runs: 0 }))
    return
  }
  if (req.url === '/cancel') {
    await readBody(req)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":true,"cancelled":true}')
    return
  }
  if (req.url !== '/run' || req.method !== 'POST') {
    res.writeHead(404)
    res.end()
    return
  }

  const body = await readBody(req)
  if (dumpPath) writeFileSync(dumpPath, body)

  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-store',
    'x-run-id': 'fake-run-1',
  })

  writeEvent(res, { kind: 'thought_chunk', text: '先读一遍请求' })
  writeEvent(res, { kind: 'message_chunk', text: '第一段' })
  writeEvent(res, {
    kind: 'tool_call',
    toolCallId: 'call-1',
    toolTitle: 'page_read_context',
    toolKind: 'mcp',
    toolStatus: 'in_progress',
    toolInput: { page: 'ai' },
  })
  writeEvent(res, {
    kind: 'tool_call_update',
    toolCallId: 'call-1',
    toolTitle: 'page_read_context',
    toolKind: 'mcp',
    toolStatus: 'completed',
    toolOutput: { ok: true },
  })
  writeEvent(res, {
    kind: 'usage',
    usage: { inputTokens: 11, outputTokens: 5, reasoningTokens: 2, cacheReadTokens: 3 },
  })
  writeEvent(res, { kind: 'message_final', text: '完整回答' })

  if (mode === 'never-settles') {
    res.end()
    return
  }
  if (mode === 'sleep') {
    // 不写 stop：等客户端断开（Go 取消）或 /cancel 后，再由 Go 侧补 stop(cancelled)。
    req.on('close', () => {
      if (!res.writableEnded) res.end()
    })
    return
  }
  writeEvent(res, { kind: 'stop', stopReason: 'completed' })
  res.end()
})

server.listen(port, '127.0.0.1', () => {
  process.stderr.write(`EMULSION_MASTRA_READY ${JSON.stringify({ port, pid: process.pid })}\n`)
})

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close(() => process.exit(0))
  })
}
