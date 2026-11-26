// macOS 打包入口。用同一个 Node 进程持有参数，逐步启动 pnpm、Go 和 Apple 工具。
import { spawnSync } from 'node:child_process'
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const repoRoot = fileURLToPath(new URL('../', import.meta.url))
const env = process.env
const log = (message) => console.log(`\n==> ${message}`)
const warn = (message) => console.error(`warning: ${message}`)

function run(program, args, options = {}) {
  const result = spawnSync(program, args, { cwd: repoRoot, stdio: 'inherit', ...options })
  if (result.status === 0) return
  const reason = result.error?.message ?? (result.signal ? `信号 ${result.signal}` : `退出码 ${result.status}`)
  throw Object.assign(new Error(`${path.basename(program)} 执行失败（${reason}）`), { exitCode: result.status ?? 1 })
}

function packageMac() {
  const { values } = parseArgs({
    options: {
      arch: { type: 'string' },
      'output-dir': { type: 'string', default: 'release-assets' },
      'skip-install': { type: 'boolean' },
      'require-signing': { type: 'boolean' },
      'skip-notarize': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) {
    console.log(`Emulsion macOS 打包脚本（Electron + electron-builder）。

用法：bash scripts/package-macos.sh [options]

  --arch <arm64|x64>     目标架构，缺省本机架构
  --output-dir <dir>     产物目录，缺省 release-assets/
  --skip-install         不跑 pnpm install
  --require-signing      缺少 Apple 签名/公证凭据时直接失败
  --skip-notarize        即使有凭据也不提交公证
  -h | --help            打印本帮助`)
    return
  }
  if (process.platform !== 'darwin') throw new Error('macOS 打包只能在 macOS 上执行。')

  const requestedArch = values.arch ?? process.arch
  const arch = new Map([
    ['arm64', 'arm64'], ['aarch64', 'arm64'], ['x64', 'x64'], ['amd64', 'x64'], ['x86_64', 'x64'],
  ]).get(requestedArch)
  if (!arch) throw new Error(`--arch 只支持 arm64 / x64（收到：${requestedArch}）`)
  if (!values['output-dir']) throw new Error('--output-dir 不能为空。')
  const outputDir = path.resolve(repoRoot, values['output-dir'])
  log(`目标架构：${arch}`)

  const {
    MACOS_CERTIFICATE_P12_BASE64: certificate,
    MACOS_CERTIFICATE_PASSWORD: certificatePassword,
    MACOS_SIGNING_IDENTITY: signingIdentity,
    APPLE_ID: appleId,
    APPLE_TEAM_ID: teamId,
    APPLE_APP_SPECIFIC_PASSWORD: applePassword,
  } = env
  const sign = Boolean(certificate && certificatePassword && signingIdentity)
  const notarize = sign && !values['skip-notarize'] && Boolean(appleId && teamId && applePassword)
  if (!sign) {
    if (values['require-signing']) {
      throw new Error('缺少签名凭据（MACOS_CERTIFICATE_P12_BASE64 / MACOS_CERTIFICATE_PASSWORD / MACOS_SIGNING_IDENTITY）。')
    }
    warn('未提供 Apple 签名凭据：本次产出未签名 DMG，只能本地验证，不要拿去发布。')
  } else if (!notarize && !values['skip-notarize']) {
    if (values['require-signing']) {
      throw new Error('缺少公证凭据（APPLE_ID / APPLE_TEAM_ID / APPLE_APP_SPECIFIC_PASSWORD）。')
    }
    warn('已签名但缺少公证凭据：跳过公证。')
  }

  let signingDir
  let keychainPath
  try {
    if (sign) {
      log('导入签名证书到临时 keychain')
      signingDir = mkdtempSync(path.join(tmpdir(), 'emulsion-signing-'))
      keychainPath = path.join(signingDir, 'emulsion-macos.keychain-db')
      const certificatePath = path.join(signingDir, 'emulsion-signing.p12')
      writeFileSync(certificatePath, Buffer.from(certificate, 'base64'), { mode: 0o600 })
      run('security', ['create-keychain', '-p', certificatePassword, keychainPath])
      run('security', ['set-keychain-settings', '-lut', '21600', keychainPath])
      run('security', ['unlock-keychain', '-p', certificatePassword, keychainPath])
      run('security', ['import', certificatePath, '-P', certificatePassword, '-A', '-t', 'cert', '-f', 'pkcs12', '-k', keychainPath])
      run('security', ['list-keychains', '-d', 'user', '-s', keychainPath])
      run('security', ['default-keychain', '-s', keychainPath])
      run('security', ['set-key-partition-list', '-S', 'apple-tool:,apple:', '-s', '-k', certificatePassword, keychainPath], {
        stdio: ['inherit', 'ignore', 'inherit'],
      })
      rmSync(certificatePath)
    }

    if (!values['skip-install']) {
      log('安装依赖（pnpm install --frozen-lockfile）')
      run('pnpm', ['install', '--frozen-lockfile'])
    }
    log('构建前端（renderer/dist）')
    run('pnpm', ['build:renderer'])

    // ONNX 推理运行时是独立 workspace（不在根 pnpm-workspace.yaml 里），必须单独装：
    // build-backend 会把它 stage 到 backend/inference/<平台>，缺了 onnxruntime-node
    // 那一步直接失败（语义搜索与人脸就只剩「缺少原生运行时」的报错）。
    const inferenceAddon = path.join(repoRoot, 'backend-src', 'runtime', 'inference', 'node_modules', 'onnxruntime-node', 'package.json')
    if (!existsSync(inferenceAddon)) {
      log('安装 ONNX 推理运行时依赖（backend-src/runtime/inference）')
      run('pnpm', ['install', '--prod', '--frozen-lockfile'], { cwd: path.join(repoRoot, 'backend-src', 'runtime', 'inference') })
    }

    log(`构建 Go sidecar（darwin/${arch}）`)
    run(process.execPath, ['scripts/build-backend.mjs', '--platform', 'darwin', '--arch', arch])
    chmodSync(path.join(repoRoot, 'backend', 'emulsion-backend'), 0o755)

    log(`electron-builder 打包 macOS（${arch}）`)
    const signingEnv = sign ? { CSC_NAME: signingIdentity } : { CSC_IDENTITY_AUTO_DISCOVERY: 'false' }
    run('pnpm', ['exec', 'electron-builder', '--mac', `--${arch}`, '--publish', 'never', '--config', 'electron-builder.yml'], {
      env: { ...env, ...signingEnv },
    })

    const { version } = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
    const releaseDir = path.join(repoRoot, 'release')
    const suffix = `-${version}-macos-${arch}` // 对应 electron-builder.yml 的 mac.artifactName
    const files = (statSync(releaseDir, { throwIfNoEntry: false })?.isDirectory()
      ? readdirSync(releaseDir, { withFileTypes: true }) : [])
      .filter((file) => file.isFile() && (file.name.endsWith(`${suffix}.dmg`) || file.name.endsWith(`${suffix}.zip`)))
      .map((file) => file.name)
    const dmgs = files.filter((file) => file.endsWith('.dmg'))
    if (dmgs.length === 0) throw new Error(`release/ 里没有 ${version} 的 ${arch} DMG。`)
    for (const name of files) {
      if (statSync(path.join(releaseDir, name)).size === 0) throw new Error(`产物为空：${name}`)
    }
    mkdirSync(outputDir, { recursive: true })
    const artifacts = files.map((name) => path.join(outputDir, name))
    if (outputDir !== releaseDir) {
      for (const name of files) copyFileSync(path.join(releaseDir, name), path.join(outputDir, name))
    }

    if (notarize) {
      log('提交 Apple 公证（notarytool）并 stapling')
      for (const name of dmgs) {
        const dmg = path.join(outputDir, name)
        run('xcrun', ['notarytool', 'submit', dmg, '--apple-id', appleId, '--team-id', teamId, '--password', applePassword, '--wait'])
        run('xcrun', ['stapler', 'staple', dmg])
      }
    }

    log('产物校验')
    run('shasum', ['-a', '256', ...artifacts])
    const signingStatus = notarize ? '已签名并公证' : sign ? '已签名（未公证）' : '未签名'
    console.log(`\n完成：${signingStatus}的 macOS ${arch} 包。`)
  } finally {
    if (keychainPath) {
      const cleanup = spawnSync('security', ['delete-keychain', keychainPath], { stdio: 'ignore' })
      if (cleanup.status !== 0) warn('无法删除打包临时 keychain。')
    }
    if (signingDir) {
      try {
        rmSync(signingDir, { recursive: true, force: true })
      } catch {
        warn('无法删除打包临时目录。')
      }
    }
  }
}

try {
  packageMac()
} catch (error) {
  console.error(`error: ${error.message}`)
  process.exitCode = error.exitCode ?? 1
}
