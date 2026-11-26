// Stage the installed inference runtime (onnxruntime-node + tokenizer library +
// the embedding worker entry) into a tree the app can ship and load at run time.
//
// Source: backend-src/runtime/inference, after
//   pnpm install --prod --frozen-lockfile
// there (hoisted node_modules: the addon must sit at node_modules/onnxruntime-node,
// which is also the marker storage_plugins' ResolveInferenceRuntimeDir looks for).
//
// Output: <repo>/backend/inference/<goos-goarch> by default — i.e. next to
// backend/emulsion-backend.exe, so the development tree and the packaged app
// (resources/backend/inference/<platform>) share one relative layout. Wails-era
// callers pass --out build/bin/resources/inference/<platform> instead.
//
// Why pruning matters: onnxruntime-node ships darwin/linux/win32 (amd64 + arm64)
// binaries, ~287 MB unpacked; only the target platform's bin/napi-v6 subtree is
// kept, which brings a Windows x64 install down to ~65 MB.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const backendSrc = fileURLToPath(new URL('../', import.meta.url))
const repoRoot = path.dirname(backendSrc)
const inferenceSrc = path.join(backendSrc, 'runtime', 'inference')

// Go's GOOS-GOARCH → onnxruntime-node's bin/napi-v6/<node platform>/<node arch>.
const NODE_PLATFORM = {
  'windows-amd64': ['win32', 'x64'],
  'windows-arm64': ['win32', 'arm64'],
  'darwin-amd64': ['darwin', 'x64'],
  'darwin-arm64': ['darwin', 'arm64'],
  'linux-amd64': ['linux', 'x64'],
  'linux-arm64': ['linux', 'arm64'],
}

const hostPlatform =
  process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'darwin' : process.platform
const hostArch = ({ x64: 'amd64', arm64: 'arm64', ia32: '386' })[process.arch] || process.arch

function sizeOf(dir) {
  let total = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    total += entry.isDirectory() ? sizeOf(full) : statSync(full).size
  }
  return total
}

function fail(message) {
  console.error(`error: ${message}`)
  process.exit(1)
}

function stageOne(targetPlatform, source, out) {
  const nodeTarget = NODE_PLATFORM[targetPlatform]
  if (!nodeTarget) {
    fail(`不支持的平台 ${targetPlatform}，可用：${Object.keys(NODE_PLATFORM).join('、')}、darwin-universal`)
  }
  const [nodeOs, nodeArch] = nodeTarget

  const addonManifest = path.join(source, 'node_modules', 'onnxruntime-node', 'package.json')
  if (!existsSync(addonManifest)) {
    fail(
      `找不到 ${addonManifest}：先在 ${path.relative(repoRoot, source)} 执行 ` +
        'pnpm install --prod --frozen-lockfile（node-linker=hoisted 已在 pnpm-workspace.yaml 里钉好）',
    )
  }
  for (const required of ['package.json', 'main.js', path.join('lib', 'embedding-worker.mjs')]) {
    if (!existsSync(path.join(source, required))) {
      fail(`源目录缺 ${required}：${source}`)
    }
  }

  console.log(`[inference] ${path.relative(repoRoot, source)} → ${path.relative(repoRoot, out)}（${targetPlatform}）`)
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })

  // 入口、worker 脚本与依赖树一起搬；白名单只列非依赖文件，node_modules 整棵按
  // onnxruntime-node 的运行时闭包保留（onnxruntime-common、global-agent 及其
  // 纯 JS 依赖都在这儿，README 也说过没有按包裁剪的白名单）。
  cpSync(path.join(source, 'package.json'), path.join(out, 'package.json'))
  cpSync(path.join(source, 'main.js'), path.join(out, 'main.js'))
  cpSync(path.join(source, 'lib'), path.join(out, 'lib'), { recursive: true })
  const nodeModulesOut = path.join(out, 'node_modules')
  mkdirSync(nodeModulesOut, { recursive: true })
  for (const entry of readdirSync(path.join(source, 'node_modules'), { withFileTypes: true })) {
    // .pnpm 是 pnpm 的内容寻址仓库，.bin 只有开发机的快捷方式；两者都不该进包。
    if (entry.name === '.pnpm' || entry.name === '.bin' || entry.name.startsWith('.')) continue
    cpSync(path.join(source, 'node_modules', entry.name), path.join(nodeModulesOut, entry.name), {
      recursive: true,
      dereference: true,
    })
  }

  // 只留目标平台的库：bin/napi-v6 下其余平台、以及本平台其它架构都删掉。
  const binRoot = path.join(nodeModulesOut, 'onnxruntime-node', 'bin', 'napi-v6')
  if (!existsSync(binRoot)) {
    fail(`onnxruntime-node 缺 bin/napi-v6：${binRoot}（安装脚本可能被 pnpm 拦了）`)
  }
  for (const os of readdirSync(binRoot, { withFileTypes: true })) {
    if (!os.isDirectory()) continue
    if (os.name !== nodeOs) {
      rmSync(path.join(binRoot, os.name), { recursive: true, force: true })
      continue
    }
    for (const archEntry of readdirSync(path.join(binRoot, os.name), { withFileTypes: true })) {
      if (archEntry.isDirectory() && archEntry.name !== nodeArch) {
        rmSync(path.join(binRoot, os.name, archEntry.name), { recursive: true, force: true })
      }
    }
  }
  if (!existsSync(path.join(binRoot, nodeOs, nodeArch))) {
    fail(`缺目标平台的库：${path.join(binRoot, nodeOs, nodeArch)}`)
  }

  const megabytes = sizeOf(out) / (1024 * 1024)
  console.log(`[inference] 完成：${path.relative(repoRoot, out)}（${megabytes.toFixed(1)} MB）`)
}

function stage() {
  const { values } = parseArgs({
    options: {
      platform: { type: 'string' },
      source: { type: 'string' },
      out: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) {
    console.log(`把 ONNX 推理运行时 stage 成随包目录。

用法：node backend-src/build/fetch-inference-runtime.mjs [options]

  --platform <goos-goarch>  目标平台，缺省本机（如 windows-amd64、darwin-arm64；
                            darwin-universal 同时产出 arm64 与 amd64 两份）
  --source <dir>            已 pnpm install 的 runtime/inference，缺省 backend-src/runtime/inference
  --out <dir>               输出目录，缺省 backend/inference/<platform>
  -h | --help               打印本帮助`)
    return
  }

  const platform = values.platform || `${hostPlatform}-${hostArch}`
  if (platform === 'darwin-universal' && values.out) {
    fail('darwin-universal 会产出两个平台目录，不能配 --out；请分别 stage darwin-arm64 / darwin-amd64')
  }
  const source = path.resolve(values.source || inferenceSrc)
  const targets =
    platform === 'darwin-universal'
      ? ['darwin-arm64', 'darwin-amd64']
      : [platform]
  for (const target of targets) {
    const out = path.resolve(values.out || path.join(repoRoot, 'backend', 'inference', target))
    stageOne(target, source, out)
  }
}

try {
  stage()
} catch (error) {
  fail(error.message)
}
