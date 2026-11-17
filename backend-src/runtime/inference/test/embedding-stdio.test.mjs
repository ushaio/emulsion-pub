/**
 * 子进程端到端：按宿主的启动方式真的拉起 `node lib/embedding-worker.mjs`，用 stdin/stdout 说协议。
 *
 * 为什么单测不够：可注入的 `write` 让协议逻辑能在进程内跑完，但**启动路径**（`main()` 有没有
 * 被触发、stdout 有没有被非协议输出污染、退出码）全部绕过。这几样恰是最容易在打包后才暴露的。
 *
 * 断言三件事：`health` 能回、`engines.name` 报的是模型名、**stdout 上除了协议帧没有任何
 * 人类可读文本**（宿主会把混进去的一行当成畸形响应，整个会话就废了）。
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { FrameDecoder, encodeControlFrame } from '../lib/embedding-frames.mjs'

const RUNTIME_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const ENTRY = join(RUNTIME_ROOT, 'lib', 'embedding-worker.mjs')

/** 起一个 worker 进程，返回 { ask, done }。 */
function startWorker() {
  const child = spawn(process.execPath, [ENTRY], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, MO_GALLERY_EMBEDDING_MODELS: join(RUNTIME_ROOT, 'definitely-not-here') },
  })
  const decoder = new FrameDecoder()
  const envelopes = []
  const extraStdout = []
  let stderr = ''

  child.stdout.on('data', (chunk) => {
    let frames
    try {
      frames = decoder.push(chunk)
    } catch (error) {
      // 协议流一旦错位，后面的断言就没有意义了——把原因直接暴露出来。
      extraStdout.push(`FRAMING FAILED: ${error.message}`)
      return
    }
    for (const frame of frames) {
      try {
        envelopes.push(JSON.parse(frame.payload.toString('utf8')))
      } catch {
        extraStdout.push(frame.payload.toString('utf8'))
      }
    }
  })
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8')
  })

  function ask(envelope) {
    child.stdin.write(encodeControlFrame(envelope))
  }

  async function waitFor(count, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs
    while (envelopes.length < count && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    return envelopes
  }

  return { child, ask, waitFor, extraStdout: () => extraStdout, stderr: () => stderr }
}

test('子进程：health 能通，且 stdout 上只有协议帧', async () => {
  const worker = startWorker()
  try {
    worker.ask({ jsonrpc: '2.0', id: 2, method: 'embedding.health' })
    const replies = await worker.waitFor(1)

    assert.ok(replies.length >= 1, `只收到 ${replies.length} 条回应；stderr=${worker.stderr()}`)
    const health = replies.find((item) => item.id === 2)?.result
    assert.equal(health.ready, false, '模型目录刻意指向不存在的位置，ready 应为 false')
    assert.ok(health.models.length >= 4)
    // 宿主拿 engine.name 当 model_id，报引擎名会让设置页显示成「emulsion-embedding」。
    assert.equal(health.engine.name, 'embeddinggemma-2')

    assert.deepEqual(worker.extraStdout(), [], 'stdout 上出现了非协议内容——宿主会把它当成畸形响应')
  } finally {
    worker.child.stdin.end()
    worker.child.kill()
  }
})

test('子进程：stdin 关闭后干净退出（退出码 0）', async () => {
  const worker = startWorker()
  worker.ask({ jsonrpc: '2.0', id: 1, method: 'embedding.health' })
  await worker.waitFor(1)
  const code = await new Promise((resolve) => {
    worker.child.on('exit', (value) => resolve(value))
    worker.child.stdin.end()
  })
  assert.equal(code, 0)
})
