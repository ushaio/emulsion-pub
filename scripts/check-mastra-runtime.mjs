import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkMastraTurns } from './mastra-smoke.mjs'

export async function checkMastraRuntime(root, node = process.execPath) {
  assert.ok(statSync(path.join(root, 'dist/index.js')).isFile(), 'Mastra 缺少 dist/index.js')
  assert.ok(statSync(path.join(root, 'package.json')).isFile(), 'Mastra 缺少 package.json')
  assert.ok(statSync(path.join(root, 'node_modules')).isDirectory(), 'Mastra 缺少 node_modules')
  const token = randomBytes(24).toString('hex')
  const env = { ...process.env }
  delete env.NODE_PATH
  delete env.NODE_OPTIONS
  const child = spawn(node, [path.join(root, 'dist/index.js')], {
    cwd: root,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...env,
      EMULSION_MASTRA_TOKEN: token,
      EMULSION_MASTRA_PORT: '0',
      EMULSION_MASTRA_PARENT_PID: String(process.pid),
      EMULSION_MASTRA_LOG_LEVEL: 'info',
    },
  })
  let output = ''
  const closed = new Promise((resolve) => child.once('close', resolve))
  try {
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Mastra 启动超时\n${output}`)), 30_000)
      const finish = (error, value) => {
        clearTimeout(timer)
        if (error) reject(error)
        else resolve(value)
      }
      child.once('error', (error) => finish(error))
      child.once('close', (code) => finish(new Error(`Mastra 启动失败（${code}）\n${output}`)))
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk) => {
        output = (output + chunk).slice(-16_384)
        const ready = output.match(/EMULSION_MASTRA_READY (\{[^\r\n]+\})\r?\n/)
        if (ready) {
          try {
            const payload = JSON.parse(ready[1])
            assert.ok(Number.isInteger(payload.port) && payload.port > 0 && payload.port <= 65535)
            finish(null, payload.port)
          } catch (error) {
            finish(error)
          }
        }
      })
    })
    const url = `http://127.0.0.1:${port}/health`
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000),
    })
    assert.equal(response.status, 200, 'Mastra 健康检查失败')
    const health = await response.json()
    assert.equal(health.ok, true)
    assert.equal(health.pid, child.pid)
    const unauthorized = await fetch(url, { signal: AbortSignal.timeout(5000) })
    await unauthorized.arrayBuffer()
    assert.equal(unauthorized.status, 401, 'Mastra 必须拒绝未授权请求')
    await checkMastraTurns(`http://127.0.0.1:${port}`, token, node)
    console.log(`[mastra] 启动、鉴权、模型流式响应与 MCP 工具校验通过：${root}`)
  } finally {
    child.kill('SIGKILL')
    await closed
  }
}

export default async function afterPack(context) {
  const resources = context.electronPlatformName === 'darwin'
    ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
    : path.join(context.appOutDir, 'resources')
  await checkMastraRuntime(path.join(resources, 'backend', 'mastra'))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await checkMastraRuntime(path.resolve(process.argv[2]), process.argv[3])
}
