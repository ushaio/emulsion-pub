// 构建 Go sidecar：从本仓库自带的 ../backend-src（emulsion-desktop-v3 的 Go 后端 fork，
// 只多了 Electron sidecar 相关改动，见 backend-src/SIDECAR_MODIFICATIONS.md）编译。
// 业务逻辑不改，只在包装层加了 -electron-rpc 入口。
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'

const here = path.dirname(fileURLToPath(import.meta.url))
const backendSrc = path.resolve(here, '..', 'backend-src')
const rendererDist = path.resolve(here, '..', 'renderer', 'dist')
const out = path.resolve(here, '..', 'backend', 'emulsion-backend.exe')

if (!fs.existsSync(path.join(backendSrc, 'main.go'))) {
  console.error(`找不到 backend-src：${backendSrc}`)
  process.exit(1)
}

// main.go 里 //go:embed all:frontend/dist —— 把 renderer/dist 同步到 embed 位。
const embedDist = path.join(backendSrc, 'frontend', 'dist')
if (fs.existsSync(rendererDist)) {
  fs.rmSync(embedDist, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(embedDist), { recursive: true })
  fs.cpSync(rendererDist, embedDist, { recursive: true })
  console.log('[build-backend] 已同步 renderer/dist -> backend-src/frontend/dist')
} else if (!fs.existsSync(path.join(embedDist, 'index.html'))) {
  console.error('[build-backend] 缺少 renderer/dist，先执行 pnpm build:renderer')
  process.exit(1)
}

fs.mkdirSync(path.dirname(out), { recursive: true })
console.log(`[build-backend] go build ${backendSrc} -> ${out}`)
const r = spawnSync('go', ['build', '-o', out, '.'], {
  cwd: backendSrc,
  stdio: 'inherit',
  env: { ...process.env, CGO_ENABLED: '0' },
})
if (r.status !== 0) {
  console.error('[build-backend] 构建失败')
  process.exit(r.status ?? 1)
}
console.log('[build-backend] 完成')
