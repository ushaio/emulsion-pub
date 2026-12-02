// 构建 Go sidecar：从本仓库自带的 ../backend-src（emulsion-desktop-v3 的 Go 后端 fork，
// 只多了 Electron sidecar 相关改动，见 backend-src/SIDECAR_MODIFICATIONS.md）编译。
// 业务逻辑不改，只在包装层加了 -electron-rpc 入口。
//
// 目标平台/架构默认取当前宿主（macOS 上就是 darwin/arm64），也可显式覆盖：
//   node scripts/build-backend.mjs --platform darwin --arch arm64
//   GOOS=darwin GOARCH=arm64 node scripts/build-backend.mjs
//
// Windows 产物是 emulsion-backend.exe，macOS/Linux 是 emulsion-backend（无扩展名）。
// macOS/Linux 用 wails v3 的 CGO-free 后端：CGO_ENABLED=0 时必须加 -tags purego，
// 否则 wails 的 buildguard 会直接报错（见 wails v3 internal/buildguard）。
import { spawnSync } from 'node:child_process'
import { createPublicKey } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..')
const backendSrc = path.join(repoRoot, 'backend-src')
const rendererDist = path.join(repoRoot, 'renderer', 'dist')

// 版本号只有一个来源：根 package.json（与 RELEASE.md 由 release-metadata 校验对齐）。
// 后端以前靠 //go:embed backend-src/package.json 自带版本，那份副本是 Wails 时代的旧文件，
// 发版时没人记得同步，于是 0.9.6 的包里后端仍自报 0.9.3——这里改成构建时用 -ldflags -X 注入。
const appVersion = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version
if (!appVersion) {
  console.error('[build-backend] 根 package.json 缺少 version，无法注入后端版本号')
  process.exit(1)
}

// `production` 标签决定 buildmode_production.go 里的 isDevBuild=false；缺了它，
// go build 默认选中 buildmode_dev.go，正式安装包里的后端会被前端判成「开发构建」：
// 关于页多出「· 开发构建」、启动不检查更新、插件市场跳过版本门槛、还开 pprof 端口。
// 本地需要开发态后端时显式加 --dev（或 EMULSION_BACKEND_DEV=1）。
const devBuild = process.argv.includes('--dev') || process.env.EMULSION_BACKEND_DEV === '1'

function argValue(name) {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

const hostPlatform =
  process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'darwin' : process.platform
const hostArch = ({ x64: 'amd64', arm64: 'arm64', ia32: '386' })[process.arch] || process.arch

const targetPlatform = argValue('--platform') || process.env.GOOS || hostPlatform
const archAliases = { arm64: 'arm64', aarch64: 'arm64', x64: 'amd64', x86_64: 'amd64', amd64: 'amd64', ia32: '386', '386': '386' }
const rawArch = argValue('--arch') || process.env.GOARCH || hostArch
const targetArch = archAliases[rawArch] || rawArch
const exeSuffix = targetPlatform === 'windows' ? '.exe' : ''
const wechatPython = spawnSync(process.execPath, [path.join(here, 'stage-wechat-python.mjs'), targetPlatform, targetArch], { stdio: 'inherit' })
if (wechatPython.status !== 0) process.exit(wechatPython.status ?? 1)
const out = path.resolve(here, '..', 'backend', `emulsion-backend${exeSuffix}`)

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

// macOS / Linux 在 CGO_ENABLED=0 下必须走 purego 后端，否则 wails buildguard 会报
// “undefined: requires_CGO_ENABLED_1_or_build_tag_purego”。Windows 不需要该标签。
// 正式构建带 production（isDevBuild=false），本地开发构建用 --dev 省略它。
const goTags = []
if (!devBuild) goTags.push('production')
if (targetPlatform === 'darwin' || targetPlatform === 'linux') goTags.push('purego')
const buildTags = goTags.length ? ['-tags', goTags.join(',')] : []

// 插件信任公钥：PLUGIN_SIGNING_PUBLIC_KEY 是 PEM，发布流程把它转成 base64(SPKI DER) 后用
// -ldflags -X 注入 storage_plugins.BundledPluginSigningPublicKey（与 wails3 发布同一套规则）。
// 未设置时不动，回落到 backend-src 里的内置公钥。旧公钥同理、可选。
function pemToSpkiBase64(pem) {
  const text = String(pem || '').trim()
  if (!text) return ''
  try {
    return createPublicKey(text).export({ type: 'spki', format: 'der' }).toString('base64')
  } catch (e) {
    console.error(`[build-backend] 插件公钥解析失败：${e.message}`)
    process.exit(1)
  }
}
// 默认剥离符号表与 DWARF（-s -w），降低二进制被反编译定位校验点的便利度。
// 同时把根 package.json 的版本号注入 main.desktopVersion，后端对外上报的桌面版本
// （插件市场兼容提示、MCP clientInfo、云端用量）才与安装包一致。
const ldflags = ['-s', '-w', `-X main.desktopVersion=${appVersion}`]
if (process.env.PLUGIN_SIGNING_PUBLIC_KEY) {
  const b64 = pemToSpkiBase64(process.env.PLUGIN_SIGNING_PUBLIC_KEY)
  if (b64) ldflags.push(`-X mo-gallery-desktop/storage_plugins.BundledPluginSigningPublicKey=${b64}`)
}
if (process.env.PLUGIN_SIGNING_LEGACY_PUBLIC_KEY) {
  const b64 = pemToSpkiBase64(process.env.PLUGIN_SIGNING_LEGACY_PUBLIC_KEY)
  if (b64) ldflags.push(`-X mo-gallery-desktop/storage_plugins.BundledLegacyPluginSigningPublicKey=${b64}`)
}
const ldflagArg = ldflags.length ? ['-ldflags', ldflags.join(' ')] : []

fs.mkdirSync(path.dirname(out), { recursive: true })
console.log(`[build-backend] 版本 ${appVersion}（${devBuild ? '开发构建：无 production' : '正式构建：production'}）`)
console.log(`[build-backend] GOOS=${targetPlatform} GOARCH=${targetArch} go build -> ${out}`)
const r = spawnSync('go', ['build', '-trimpath', ...buildTags, ...ldflagArg, '-o', out, '.'], {
  cwd: backendSrc,
  stdio: 'inherit',
  env: { ...process.env, CGO_ENABLED: '0', GOOS: targetPlatform, GOARCH: targetArch },
})
if (r.status !== 0) {
  console.error('[build-backend] 构建失败')
  process.exit(r.status ?? 1)
}
if (targetPlatform !== 'windows') {
  try {
    fs.chmodSync(out, 0o755)
  } catch {}
}

// ONNX 推理运行时与 sidecar 一起进包：Go 侧 ResolveInferenceRuntimeDir 从
// resources/backend/inference/<平台> 找 onnxruntime-node（开发态是 backend/inference），
// 缺了它语义搜索与人脸都只会报「embedding 推理缺少原生 ONNX 运行时」。正式构建缺这份
// 就失败，别把必然报错的安装包发出去；本地 --dev 构建只告警，免得装依赖这一步挡住开发。
const inferencePlatform = `${targetPlatform}-${targetArch}`
const staged = spawnSync(
  process.execPath,
  [path.join(backendSrc, 'build', 'fetch-inference-runtime.mjs'), '--platform', inferencePlatform],
  { cwd: repoRoot, stdio: 'inherit' },
)
if (staged.status !== 0) {
  if (!devBuild) {
    console.error('[build-backend] ONNX 推理运行时 staging 失败')
    process.exit(staged.status ?? 1)
  }
  console.warn('[build-backend] ONNX 推理运行时未 stage：语义搜索与人脸会报「缺少原生 ONNX 运行时」')
}
const mastra = spawnSync(process.execPath, [path.join(here, 'stage-mastra-runtime.mjs')], {
  cwd: repoRoot,
  stdio: 'inherit',
})
if (mastra.status !== 0) {
  console.error('[build-backend] Mastra 运行时构建或启动校验失败')
  process.exit(mastra.status ?? 1)
}
console.log('[build-backend] 完成')
