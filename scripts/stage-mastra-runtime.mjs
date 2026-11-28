import { spawnSync } from 'node:child_process'
import { lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkMastraRuntime } from './check-mastra-runtime.mjs'

const repoRoot = fileURLToPath(new URL('../', import.meta.url))
const source = path.join(repoRoot, 'backend-src', 'runtime', 'mastra')
const output = path.join(repoRoot, 'backend', 'mastra-runtime')
const tempRoot = path.join(repoRoot, '.tmp')

function run(program, args, cwd = source) {
  const result = spawnSync(program, args, { cwd, stdio: 'inherit', windowsHide: true })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`Mastra 构建失败（${result.status}）：${program}`)
}

function install() {
  const result = spawnSync(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
    ['install', '--frozen-lockfile', '--prod=false'],
    { cwd: source, stdio: 'inherit', windowsHide: true, shell: process.platform === 'win32' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`Mastra 依赖安装失败（${result.status}）：${source}`)
}

if (lstatSync(output, { throwIfNoEntry: false })?.isSymbolicLink()) {
  throw new Error(`Mastra 发布目录不能是链接，请先移除目录链接：${output}`)
}
mkdirSync(tempRoot, { recursive: true })
const staged = mkdtempSync(path.join(tempRoot, 'mastra-stage-'))
try {
  install()
  run(process.execPath, [
    path.join(source, 'node_modules', 'typescript', 'bin', 'tsc'),
    '-p', path.join(source, 'tsconfig.json'), '--noEmit',
  ])
  run(process.execPath, [path.join(source, 'build-bundle.mjs'), staged])
  await checkMastraRuntime(staged)
  mkdirSync(path.dirname(output), { recursive: true })
  rmSync(output, { recursive: true, force: true })
  renameSync(staged, output)
  console.log(`[mastra] 已准备生产运行时：${output}`)
} finally {
  rmSync(staged, { recursive: true, force: true })
}
