import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { toolsFor, resetPool } from '../dist/mcp/client.js'
import { runTurn } from '../dist/agents/run-agent.js'
import { validateRunRequest } from '../dist/protocol/run-request.js'

const fixture = path.join(import.meta.dirname, 'fixtures/fake-mcp-server.mjs')
const temporary = path.resolve(import.meta.dirname, '../../../../.tmp')
const log = () => {}
const server = (name, requestId, pidPath) => ({
  name, command: process.execPath, args: [fixture], tools: ['identity'],
  env: { EMULSION_ZINE_REQUEST_ID: requestId, ...(pidPath ? { TEST_MCP_PID_PATH: pidPath } : {}) },
})
const identity = async (tools, name) => {
  const result = await tools[`${name}_identity`].execute({}, {})
  return JSON.parse(result.content[0].text)
}
const alive = pid => {
  try { process.kill(pid, 0); return true } catch { return false }
}
async function assertStopped(pid) {
  for (let attempt = 0; attempt < 100 && alive(pid); attempt++) await setTimeout(20)
  assert.equal(alive(pid), false, `MCP process ${pid} remained alive`)
}

test('each zine request owns its connection while other MCP connections remain pooled', async () => {
  const desktop = server('desktop', '')
  const first = await toolsFor([desktop, server('zine', 'first')], log)
  const second = await toolsFor([desktop, server('zine', 'second')], log)
  try {
    const firstZine = await identity(first.tools, 'zine')
    const secondZine = await identity(second.tools, 'zine')
    const firstDesktop = await identity(first.tools, 'desktop')
    const secondDesktop = await identity(second.tools, 'desktop')
    assert.equal(firstZine.requestId, 'first')
    assert.equal(secondZine.requestId, 'second')
    assert.notEqual(firstZine.pid, secondZine.pid)
    assert.equal(firstDesktop.pid, secondDesktop.pid)
    await first.release()
    await assertStopped(firstZine.pid)
    assert.equal((await identity(second.tools, 'zine')).requestId, 'second')
    assert.equal((await identity(second.tools, 'desktop')).pid, firstDesktop.pid)
    await second.release()
    await assertStopped(secondZine.pid)
  } finally {
    await first.release()
    await second.release()
    await resetPool(log)
  }
})

test('failed and cancelled turns release their zine MCP connection without running a model', async () => {
  await mkdir(temporary, { recursive: true })
  for (const cancelled of [false, true]) {
    const pidPath = path.join(temporary, `mastra-zine-${crypto.randomUUID()}.pid`)
    const controller = new AbortController()
    if (cancelled) controller.abort()
    const request = validateRunRequest({
      version: 1, baseURL: 'http://127.0.0.1:1/v1', model: 'test:unused', task: 'edit',
      requiredTools: ['missing_tool'], mcpServers: [server('zine', 'turn', pidPath)],
    })
    try {
      const events = []
      for await (const event of runTurn(request, {
        signal: controller.signal, log,
        model: { doStream() { throw new Error('model must not run') } },
      })) events.push(event)
      assert.equal(events.at(-1).kind, cancelled ? 'stop' : 'error')
      if (cancelled) assert.equal(events.at(-1).stopReason, 'cancelled')
      else assert.match(events.at(-1).error, /missing_tool/)
      await assertStopped(Number(await readFile(pidPath, 'utf8')))
    } finally { await rm(pidPath, { force: true }) }
  }
})
