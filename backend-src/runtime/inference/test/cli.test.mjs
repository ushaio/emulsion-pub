// 端到端：真的起进程，验证 stdout 只有协议行、退出码与用法错误。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const entry = join(dirname(fileURLToPath(import.meta.url)), '..', 'main.js')

function run(args, input = '') {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, ...args], { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
    // 单次模式下子进程会先退出，写入端拿到 EPIPE 是预期内的，不要当失败。
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}

async function makeModelsDir() {
  return await mkdtemp(join(tmpdir(), 'emulsion-inference-cli-'))
}

const responses = (stdout) => stdout.split('\n').filter((line) => line.length > 0).map((line) => JSON.parse(line))

test('--serve 逐行应答，stdin 关闭后退出码 0', async () => {
  const dir = await makeModelsDir()
  const { code, stdout, stderr } = await run(
    ['--models-dir', dir, '--serve'],
    `${JSON.stringify({ id: 'a', method: 'health' })}\n${JSON.stringify({ id: 'b', method: 'face.dance' })}\n`,
  )
  assert.equal(code, 0)
  const lines = responses(stdout)
  assert.equal(lines.length, 2)
  assert.equal(lines[0].id, 'a')
  assert.equal(lines[0].ok, true)
  assert.equal(lines[1].id, 'b')
  assert.equal(lines[1].error.code, 'UNSUPPORTED')
  assert.match(stderr, /stdin closed, exiting/)
})

test('不带 --serve 时只处理第一条请求', async () => {
  const dir = await makeModelsDir()
  const { code, stdout } = await run(
    ['--models-dir', dir],
    `${JSON.stringify({ id: 'first', method: 'health' })}\n${JSON.stringify({ id: 'second', method: 'health' })}\n`,
  )
  assert.equal(code, 0)
  const lines = responses(stdout)
  assert.equal(lines.length, 1)
  assert.equal(lines[0].id, 'first')
})

test('畸形行得到 BAD_REQUEST，进程照常退出', async () => {
  const dir = await makeModelsDir()
  const { code, stdout } = await run(['--models-dir', dir, '--serve'], '{oops\n')
  assert.equal(code, 0)
  const [line] = responses(stdout)
  assert.equal(line.id, null)
  assert.equal(line.error.code, 'BAD_REQUEST')
})

test('末行缺少换行时不处理该行（协议要求 \\n 结尾），但会记一条 stderr', async () => {
  const dir = await makeModelsDir()
  const { code, stdout, stderr } = await run(['--models-dir', dir, '--serve'], '{"id":"x","method":"health"}')
  assert.equal(code, 0)
  assert.deepEqual(responses(stdout), [])
  assert.match(stderr, /without newline/)
})

test('--version 打印服务与 Node 版本', async () => {
  const { code, stdout } = await run(['--version'])
  assert.equal(code, 0)
  assert.match(stdout, /^emulsion-inference \d+\.\d+\.\d+ \(node v\d+\./)
})

test('--help 说明必需参数', async () => {
  const { code, stdout } = await run(['--help'])
  assert.equal(code, 0)
  assert.match(stdout, /--models-dir <dir>/)
  assert.match(stdout, /--serve/)
})

test('缺少 --models-dir 时退出码 2 并给出用法', async () => {
  const { code, stdout, stderr } = await run([])
  assert.equal(code, 2)
  assert.equal(stdout, '')
  assert.match(stderr, /--models-dir is required/)
})

test('未知参数退出码 2', async () => {
  const { code, stderr } = await run(['--models-dir', 'x', '--nope'])
  assert.equal(code, 2)
  assert.match(stderr, /unknown argument: --nope/)
})

test('--models-dir=<dir> 等号写法可用', async () => {
  const dir = await makeModelsDir()
  const { code, stdout } = await run([`--models-dir=${dir}`], `${JSON.stringify({ id: 'eq', method: 'health' })}\n`)
  assert.equal(code, 0)
  assert.equal(responses(stdout)[0].id, 'eq')
})
