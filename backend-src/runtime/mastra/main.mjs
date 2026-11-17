#!/usr/bin/env node
// Emulsion Desktop Mastra agent sidecar 入口。
//
//   <node> main.mjs
//
// - stdin：一行 RunRequest JSON（读完即关闭），协议见 design.md 第 2 节。
// - stdout：每行一个 Event JSON（NDJSON），**只**有协议行。
// - stderr：日志、栈、MCP 子进程输出。
// - 取消：SIGTERM / SIGINT → abort → stop{cancelled}；错误 → error 事件 + exit 1。
import process from 'node:process'
import { errorEvent, messageFinal, parseRunRequest, serializeEvent, stopEvent, describeError } from './lib/protocol.mjs'
import { isAbortError, streamEvents } from './lib/agent.mjs'

const SERVICE_NAME = 'emulsion-mastra'

function log(message) {
  process.stderr.write(`[${SERVICE_NAME}] ${message}\n`)
}

// Mastra 与 MCP 子进程都用 console.* 打日志，而 Node 的 console 默认写 stdout；
// 一行人类可读文本混进协议流就会让 Go 判成畸形 NDJSON。全部改道 stderr。
for (const method of ['log', 'info', 'debug', 'warn', 'error', 'trace', 'dir']) {
  console[method] = (...args) => {
    const text = args.map((value) => (typeof value === 'string' ? value : inspect(value))).join(' ')
    process.stderr.write(`[${SERVICE_NAME}] ${text}\n`)
  }
}

function inspect(value) {
  if (value instanceof Error) return value.stack ?? `${value.name}: ${value.message}`
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function write(event) {
  process.stdout.write(serializeEvent(event))
}

/** 等 stdout 排空：process.exit() 会截断管道里还没刷出的字节。 */
function flush() {
  return new Promise((resolve) => process.stdout.write('', () => resolve()))
}

/** 读完整个 stdin（Go 写完一行就关流；这里容忍无换行结尾）。 */
function readStdin() {
  return new Promise((resolve, reject) => {
    const chunks = []
    process.stdin.on('data', (chunk) => chunks.push(chunk))
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    process.stdin.on('error', reject)
    process.stdin.resume()
  })
}

function firstLine(text) {
  for (const line of text.split('\n')) {
    const trimmed = line.replace(/\r$/, '')
    if (trimmed.trim().length > 0) return trimmed
  }
  return ''
}

async function main() {
  const input = await readStdin()
  const line = firstLine(input)
  if (line.length === 0) {
    write(errorEvent('RunRequest is missing on stdin'))
    await flush()
    process.exitCode = 1
    return
  }

  let request
  try {
    request = parseRunRequest(line)
  } catch (cause) {
    log(`invalid RunRequest: ${describeError(cause)}`)
    write(errorEvent(describeError(cause)))
    await flush()
    process.exitCode = 1
    return
  }

  const controller = new AbortController()
  let cancelled = false
  const cancel = (signal) => {
    if (cancelled) return
    cancelled = true
    log(`received ${signal}, cancelling the turn`)
    controller.abort()
  }
  process.on('SIGTERM', () => cancel('SIGTERM'))
  process.on('SIGINT', () => cancel('SIGINT'))

  let text = ''
  let failed = false
  try {
    for await (const event of streamEvents(request, { signal: controller.signal, log })) {
      if (event.kind === 'message_chunk') text += event.text
      if (event.kind === 'error') {
        // error 是终止事件：Go 侧据此把本轮判为失败，之后不能再宣称 completed。
        failed = true
        write(event)
        break
      }
      write(event)
    }
  } catch (cause) {
    if (cancelled || isAbortError(cause)) {
      cancelled = true
    } else {
      log(`turn failed: ${cause?.stack ?? describeError(cause)}`)
      write(errorEvent(describeError(cause)))
      failed = true
    }
  }

  if (cancelled) {
    write(stopEvent('cancelled'))
  } else if (!failed) {
    write(messageFinal(text))
    write(stopEvent('completed'))
  }
  await flush()
  process.exitCode = failed ? 1 : 0
}

main().catch(async (cause) => {
  log(`fatal: ${cause?.stack ?? describeError(cause)}`)
  write(errorEvent(describeError(cause)))
  await flush()
  process.exitCode = 1
})
