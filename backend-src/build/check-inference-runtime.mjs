// Verify the staged inference runtime before it goes into an installer.
//
// A missing or half-pruned tree is exactly what makes the app report
// “embedding 推理缺少原生 ONNX 运行时” (storage_plugins/face_runtime.go looks for
// node_modules/onnxruntime-node/package.json, embedding.go looks for
// lib/embedding-worker.mjs), so packaging should fail here instead of shipping.
import { existsSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const repoRoot = path.dirname(fileURLToPath(new URL('../', import.meta.url)))

const NODE_PLATFORM = {
  'windows-amd64': ['win32', 'x64'],
  'windows-arm64': ['win32', 'arm64'],
  'darwin-amd64': ['darwin', 'x64'],
  'darwin-arm64': ['darwin', 'arm64'],
  'linux-amd64': ['linux', 'x64'],
  'linux-arm64': ['linux', 'arm64'],
}

const REQUIRED = [
  'package.json',
  'main.js',
  path.join('lib', 'embedding-worker.mjs'),
  path.join('node_modules', 'onnxruntime-node', 'package.json'),
  path.join('node_modules', 'onnxruntime-common', 'package.json'),
  path.join('node_modules', '@huggingface', 'tokenizers', 'package.json'),
]

function checkPlatform(baseDir, platform) {
  const dir = path.join(baseDir, platform)
  const nodeTarget = NODE_PLATFORM[platform]
  if (!nodeTarget) throw new Error(`不支持的平台 ${platform}，可用：${Object.keys(NODE_PLATFORM).join('、')}`)
  if (!existsSync(dir)) throw new Error(`缺少 ${path.relative(repoRoot, dir)}：先跑 fetch-inference-runtime.mjs`)
  for (const required of REQUIRED) {
    if (!existsSync(path.join(dir, required))) {
      throw new Error(`${platform} 缺 ${required}（${path.relative(repoRoot, dir)}）`)
    }
  }
  const binDir = path.join(dir, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6', ...nodeTarget)
  if (!existsSync(binDir)) {
    throw new Error(`${platform} 缺 onnxruntime 原生库（${path.relative(repoRoot, binDir)}）`)
  }
  const size = (dirSize(dir) / (1024 * 1024)).toFixed(1)
  console.log(`[inference] ${platform} 就绪（${size} MB）`)
}

function dirSize(dir) {
  let total = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    total += entry.isDirectory() ? dirSize(full) : statSync(full).size
  }
  return total
}

function main() {
  const { values } = parseArgs({
    options: {
      platform: { type: 'string' },
      // --dir 与 --root 同义：Taskfile 里的既有调用传的是 --root。
      dir: { type: 'string' },
      root: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) {
    console.log(`校验 staging 出来的 ONNX 推理运行时。

用法：node backend-src/build/check-inference-runtime.mjs [options]

  --platform <goos-goarch|universal>  要校验的平台，缺省校验目录下所有已 stage 的平台
  --dir/--root <dir>                  staging 根目录（其下是 <平台> 子目录），缺省 backend/inference
  -h | --help                         打印本帮助`)
    return
  }

  const baseDir = path.resolve(values.dir || values.root || path.join(repoRoot, 'backend', 'inference'))
  let platforms
  if (values.platform === 'universal') {
    platforms = ['darwin-arm64', 'darwin-x64']
  } else if (values.platform) {
    platforms = [values.platform]
  } else {
    platforms = existsSync(baseDir)
      ? readdirSync(baseDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)
      : []
    if (platforms.length === 0) throw new Error(`没有任何已 stage 的平台：${path.relative(repoRoot, baseDir)}`)
  }
  for (const platform of platforms) checkPlatform(baseDir, platform)
}

try {
  main()
} catch (error) {
  console.error(`error: ${error.message}`)
  process.exit(1)
}
