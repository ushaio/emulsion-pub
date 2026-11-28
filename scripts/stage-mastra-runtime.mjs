import { spawnSync } from 'node:child_process'
import { cpSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkMastraRuntime } from './check-mastra-runtime.mjs'

const repoRoot = fileURLToPath(new URL('../', import.meta.url))
const source = path.join(repoRoot, 'backend-src', 'runtime', 'mastra')
const output = path.join(repoRoot, 'backend', 'mastra-runtime')
const tempRoot = path.join(repoRoot, '.tmp')

function install(cwd, production) {
  const result = spawnSync(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
    ['install', '--frozen-lockfile', production ? '--prod' : '--prod=false'],
    { cwd, stdio: 'inherit', windowsHide: true, shell: process.platform === 'win32' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`Mastra 依赖安装失败（${result.status}）：${cwd}`)
}

if (lstatSync(output, { throwIfNoEntry: false })?.isSymbolicLink()) {
  throw new Error(`Mastra 发布目录不能是链接，请先移除目录链接：${output}`)
}
mkdirSync(tempRoot, { recursive: true })
const staged = mkdtempSync(path.join(tempRoot, 'mastra-stage-'))
try {
  install(source, false)
  const build = spawnSync(process.execPath, [
    path.join(source, 'node_modules', 'typescript', 'bin', 'tsc'),
    '-p', path.join(source, 'tsconfig.json'), '--outDir', path.join(staged, 'dist'),
  ], { cwd: source, stdio: 'inherit', windowsHide: true })
  if (build.error) throw build.error
  if (build.status !== 0) throw new Error(`Mastra 编译失败（${build.status}）`)
  for (const file of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml']) {
    cpSync(path.join(source, file), path.join(staged, file))
  }
  install(staged, true)
  await checkMastraRuntime(staged)
  mkdirSync(path.dirname(output), { recursive: true })
  rmSync(output, { recursive: true, force: true })
  renameSync(staged, output)
  console.log(`[mastra] 已准备生产运行时：${output}`)
} finally {
  rmSync(staged, { recursive: true, force: true })
}
