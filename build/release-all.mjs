#!/usr/bin/env node
/**
 * 一键发版：**同时**触发 CodeMagic 的 macOS 构建与本地 Windows 打包，最后核对一份清单。
 *
 * 为什么有它：macOS 只能在 CodeMagic 上打（本机没有 Apple 工具链），Windows 只能在本机
 * 打（CodeMagic 的 Windows 机器不是这条发布链的既定路径），于是每次发版都是「点一次
 * CodeMagic 页面 + 开一个终端跑 pnpm dist + 再手动 publish」三处操作、三个容易忘的步骤。
 * 这个脚本把三处收成一件事，并把最容易出错的前提（版本文件不一致、代码没推上去、
 * 工作区有未提交改动）在动手前当场拦下。
 *
 * 用法：
 *   node build/release-all.mjs                  # 弹菜单：1) 只发布 Windows 2) 只发布 macOS 3) 全部发布
 *   node build/release-all.mjs --build-only     # 同上，但只出包不发版（macOS 走 macos-pkg，Windows 不写 R2）
 *   node build/release-all.mjs --dry-run        # 只做前置检查并打印计划，不触发、不打包、不上传
 *   node build/release-all.mjs --no-wait        # 触发 CodeMagic 后立刻返回，不等构建结果
 *   node build/release-all.mjs --windows-only   # 跳过菜单，只发 Windows
 *   node build/release-all.mjs --macos-only     # 跳过菜单，只发 macOS
 *   node build/release-all.mjs --wait-minutes 90   # 等构建的上限（默认 60 分钟）
 *
 * 凭据（都不进仓库）：
 *   ../.secrets/r2-download.env    R2 凭据，与 publish:r2 用的是同一份
 *                                  （R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY /
 *                                  R2_DOWNLOAD_BUCKET / R2_PUBLIC_BASE_URL）
 *   ../.secrets/codemagic.env      CODEMAGIC_API_TOKEN（Codemagic → Account settings → API token）
 *                                  可选 CODEMAGIC_APP_ID、CODEMAGIC_WORKFLOW_ID
 *                                  也可以直接用同名环境变量，文件只是省去每次 export。
 *
 * ---------------------------------------------------------------------------
 * 三条不变量（改这个脚本前先读）
 * ---------------------------------------------------------------------------
 * 1. **CodeMagic 建的是远端代码，不是本机工作区。** 所以触发前必须「没有未提交改动」且
 *    「HEAD 已经推到远端」——否则 macOS 包和 Windows 包来自两个不同的提交，两个平台
 *    版本号相同、内容不同，是最难查的一类线上问题。确认接受这个错位才加 --allow-dirty。
 * 2. **两边都往同一份 releases/latest.json 里合并。** 清单按平台槽位合并（见
 *    build/latest-manifest.mjs），所以先后顺序不影响结果；但两次读-改-写如果正好撞上，
 *    仍可能丢掉另一平台那一条。因此最后一定回读清单核对两个平台，Windows 那条要是被
 *    挤掉就自动补发一次（merge 是幂等的）。
 * 3. **版本只有一个来源**：RELEASE.md 顶部那条 `## vX.Y.Z`，且必须与 package.json、
 *    backend-src/package.json 一致（build/release-metadata.mjs 负责校验）。脚本不猜版本。
 *
 * 触发走 Codemagic 的 REST API：`POST https://api.codemagic.io/builds`
 * （`{ appId, workflowId, branch }` → `{ buildId }`）；状态查询走 v3
 * `GET https://codemagic.io/api/v3/builds/<id>`，读 `data.status`。
 * 注意：API 启动的构建**不受** codemagic.yaml 里 triggering 段的约束，所以发版 channel
 * 那条「只能手动启动」的规则在这里依然成立——这个脚本就是那个「手动」。
 */

import { spawn } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'

import { ReleaseMetadataError, repoRoot, resolveRelease } from './release-metadata.mjs'

// ---------------------------------------------------------------------------
// 参数
// ---------------------------------------------------------------------------
const argv = process.argv.slice(2)
const flag = (name) => argv.includes(`--${name}`)
const value = (name, fallback = undefined) => {
  const index = argv.indexOf(`--${name}`)
  if (index === -1) return fallback
  const next = argv[index + 1]
  return next && !next.startsWith('--') ? next : fallback
}

const dryRun = flag('dry-run')
const buildOnly = flag('build-only')
const noWait = flag('no-wait')
const flagWindowsOnly = flag('windows-only')
const flagMacosOnly = flag('macos-only')
const allowDirty = flag('allow-dirty')
/** 显式指定 CodeMagic 要建的 ref；不给就用当前分支。 */
const explicitRef = { branch: value('branch'), tag: value('tag') }

const r2EnvFile = resolve(repoRoot, value('r2-env-file', '../.secrets/r2-download.env'))
const codemagicEnvFile = resolve(repoRoot, value('codemagic-env-file', '../.secrets/codemagic.env'))

/** 发版通道会自己写 R2；只出包的通道不会。 */
const WORKFLOW_RELEASE = value('workflow', 'macos-pkg-release')
const WORKFLOW_BUILD_ONLY = value('workflow-build', 'macos-pkg')
const workflowId = buildOnly ? WORKFLOW_BUILD_ONLY : WORKFLOW_RELEASE

const CODEMAGIC_API = 'https://api.codemagic.io'
/** 状态查询走 v3（响应把构建包在 data 里），触发仍走 /builds。 */
const CODEMAGIC_STATUS_API = 'https://codemagic.io/api/v3'
const POLL_INTERVAL_MS = 30_000
const POLL_TIMEOUT_MS = Number(value('wait-minutes', '60')) * 60_000

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------
const tty = process.stdout.isTTY
const paint = (code) => (text) => (tty ? `\u001b[${code}m${text}\u001b[0m` : text)
const dim = paint('2')
const bold = paint('1')
const green = paint('32')
const red = paint('31')
const yellow = paint('33')
const cyan = paint('36')

function step(text) {
  console.log(`\n${cyan('==>')} ${bold(text)}`)
}
function info(text) {
  console.log(`    ${text}`)
}
function warn(text) {
  console.log(`    ${yellow('!')} ${text}`)
}
function fail(message) {
  console.error(`\n${red('✗')} ${message}`)
  process.exit(1)
}

/**
 * 平台选择菜单。命令行给了 `--windows-only` / `--macos-only` 就不弹，直接照办（便于
 * 脚本串联）；但**不接受空回车**：发版是往公网写东西，必须明确敲 1 / 2 / 3。
 */
const PLATFORM_OPTIONS = [
  {
    key: '1',
    mode: 'windows',
    title: '只发布 Windows',
    detail: '本机 pnpm dist 打包，并把 windows lane 合并进 R2 清单',
  },
  {
    key: '2',
    mode: 'macos',
    title: '只发布 macOS',
    detail: '触发 CodeMagic 打包，构建完成后由它自己写 macos lane',
  },
  {
    key: '3',
    mode: 'both',
    title: '全部发布（Windows + macOS）',
    detail: '两边并行，最后回读清单核对两个平台',
  },
]

/** 问一次并等一行输入；stdin 提前结束（管道/CI）时 reject，避免挂着不动。 */
function askOnce(question) {
  return new Promise((resolveAnswer, rejectAnswer) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    let answered = false
    rl.question(question, (answer) => {
      answered = true
      rl.close()
      resolveAnswer(answer)
    })
    rl.on('close', () => {
      if (!answered) rejectAnswer(new Error('stdin closed'))
    })
  })
}

async function choosePlatform() {
  if (flagWindowsOnly && flagMacosOnly) fail('--windows-only 与 --macos-only 不能同时给')
  if (flagWindowsOnly) return 'windows'
  if (flagMacosOnly) return 'macos'

  if (dryRun) info(dim('（--dry-run：下面照样要选平台，只是不会真的执行）'))

  console.log(`\n    ${bold('请选择要发布的内容')}`)
  for (const option of PLATFORM_OPTIONS) {
    console.log(`      ${cyan(option.key)}) ${option.title}`)
    console.log(`         ${dim(option.detail)}`)
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    let answer
    try {
      answer = await askOnce(`\n    ${cyan('输入 1 / 2 / 3 后回车')}：`)
    } catch {
      fail(
        '没有读到选择（stdin 已结束）。\n' +
        '   在终端里直接跑 pnpm release:all 就能弹菜单；非交互场景用 --windows-only / --macos-only。',
      )
    }
    const trimmed = answer.trim()
    const matched = PLATFORM_OPTIONS.find((option) => option.key === trimmed)
    if (matched) {
      info(`${green('✓')} 已选择：${matched.title}`)
      return matched.mode
    }
    if (!trimmed) warn('没有输入：发版要明确选一个，不能直接回车')
    else warn(`无法识别「${trimmed}」，请输入 1、2 或 3`)
  }
  fail('连续 3 次没有有效选择，已退出（未做任何改动）')
}

/** 读 KEY=VALUE 文件（支持 # 注释、单双引号、export 前缀）。文件不存在返回空对象。 */
function readEnvFile(path) {
  if (!existsSync(path)) return {}
  const out = {}
  for (const rawLine of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
    if (!match) continue
    let text = match[2].trim()
    if (
      (text.startsWith('"') && text.endsWith('"')) ||
      (text.startsWith("'") && text.endsWith("'"))
    ) {
      text = text.slice(1, -1)
    }
    out[match[1]] = text
  }
  return out
}

/** 环境变量优先，其次 env 文件。 */
function envValue(name, envFileValues) {
  const fromProcess = process.env[name]?.trim()
  return fromProcess || envFileValues[name]?.trim() || ''
}

function run(command, args, { cwd = repoRoot, allowFailure = false } = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    info(dim(`$ ${command} ${args.join(' ')}`))
    // Windows 上 pnpm / git 是 .cmd 包装，必须经 shell 才能执行。
    const child = spawn(command, args, {
      cwd,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    })
    child.on('error', rejectPromise)
    child.on('close', (code) => {
      if (code === 0 || allowFailure) return resolvePromise(code ?? 0)
      rejectPromise(new Error(`${command} ${args.join(' ')} 退出码 ${code}`))
    })
  })
}

/** 取一行标准输出（不打印），用于 git 这类要读值的命令。 */
function capture(command, args, { cwd = repoRoot } = {}) {
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, {
      cwd,
      shell: process.platform === 'win32',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    let out = ''
    child.stdout?.on('data', (chunk) => {
      out += String(chunk)
    })
    child.on('error', () => resolvePromise(''))
    child.on('close', () => resolvePromise(out.trim()))
  })
}

async function fetchJson(url, { token, method = 'GET', body } = {}) {
  const headers = { accept: 'application/json', 'content-type': 'application/json' }
  if (token) headers['x-auth-token'] = token
  const response = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
    cache: 'no-store',
  })
  const text = await response.text()
  let payload = null
  try {
    payload = text ? JSON.parse(text) : null
  } catch {
    payload = null
  }
  return { response, payload, text }
}

// ---------------------------------------------------------------------------
// 前置检查
// ---------------------------------------------------------------------------
let release
try {
  release = resolveRelease()
} catch (error) {
  if (error instanceof ReleaseMetadataError) {
    fail(`发布元数据不一致，先把版本文件改齐：\n   ${error.message}`)
  }
  throw error
}

/** 平台选择在 main() 里决定（命令行参数优先，否则弹菜单）。 */
let needsMacos = true
let needsWindows = true
const publishing = !buildOnly

const r2Env = readEnvFile(r2EnvFile)
const codemagicEnv = readEnvFile(codemagicEnvFile)

async function preflight() {
  let ref = null

  step(`发布版本 ${release.tag}（${release.version}）`)
  info(`模式：${publishing ? '发版（两边都写 R2）' : '只出包（不发版）'}`)
  info(`平台：${needsMacos ? 'macOS (Codemagic)' : '—'} + ${needsWindows ? 'Windows (本地)' : '—'}`)

  /* ---- 本地打包与远端构件的错位检查 ---- */
  if (needsMacos) {
    const head = await capture('git', ['rev-parse', 'HEAD'])
    if (!head) fail('取不到当前提交，确认这是 git 仓库且 git 在 PATH 上')

    ref = explicitRef.tag ? { kind: 'tag', name: explicitRef.tag } : null
    if (!ref && explicitRef.branch) ref = { kind: 'branch', name: explicitRef.branch }
    if (!ref) {
      const branch = await capture('git', ['rev-parse', '--abbrev-ref', 'HEAD'])
      if (!branch || branch === 'HEAD') {
        fail(
          '当前是 detached HEAD（通常因为检出了某个 tag），CodeMagic 需要分支名或 tag 名：\n' +
          '   用 --branch master 或 --tag v0.9.8 指定。',
        )
      }
      ref = { kind: 'branch', name: branch }
    }

    const dirty = await capture('git', ['status', '--porcelain', '--untracked-files=no'])
    if (dirty) {
      const lines = dirty.split('\n')
      if (!allowDirty) {
        fail(
          `工作区有 ${lines.length} 个已跟踪文件未提交。CodeMagic 打的是**远端**提交，\n` +
          `   本地 Windows 包打的是**当前工作区**，两边会来自不同代码。先 commit 并 push；\n` +
          `   确认接受这个错位才加 --allow-dirty。\n     ${lines.slice(0, 6).join('\n     ')}`,
        )
      }
      warn(`工作区有 ${lines.length} 个未提交改动（--allow-dirty）：两个平台的包可能来自不同代码`)
    }

    if (ref.kind === 'branch') {
      // CodeMagic clone 之后 checkout 的是远端分支，所以远端必须已经有这个提交
      await run('git', ['fetch', '--quiet', 'origin', ref.name], { allowFailure: true })
      const remoteHead = await capture('git', ['rev-parse', `origin/${ref.name}`])
      if (!remoteHead) fail(`远端没有 origin/${ref.name}，先推上去：git push -u origin ${ref.name}`)
      if (remoteHead !== head && !allowDirty) {
        fail(
          `本地 ${head.slice(0, 8)} 与 origin/${ref.name} ${remoteHead.slice(0, 8)} 不一致。\n` +
          `   CodeMagic 只会看到远端那个提交，先 git push origin ${ref.name} 再来。`,
        )
      }
      info(green(`✓ 远端代码就是当前提交（origin/${ref.name} @ ${head.slice(0, 8)}）`))
    } else {
      info(`CodeMagic 按 tag ${ref.name} 构建（tag 指向的提交由远端仓库决定）`)
    }
    info(dim(`CodeMagic workflow：${workflowId}`))
  }

  /* ---- 只打 Windows 时也要提一句：本地包会带上未提交改动 ---- */
  if (needsWindows && !needsMacos) {
    const dirty = await capture('git', ['status', '--porcelain', '--untracked-files=no'])
    if (dirty) {
      warn(
        `工作区有 ${dirty.split('\n').length} 个未提交改动：本次 Windows 包会包含它们` +
        '（只发 Windows 时不拦，但发出去的版本号和已发布的一致，内容并不一致）',
      )
    }
  }

  /* ---- 凭据 ---- */
  if (needsMacos) {
    const token = envValue('CODEMAGIC_API_TOKEN', codemagicEnv)
    if (!token) {
      fail(
        `缺少 CODEMAGIC_API_TOKEN。\n` +
        `   在 Codemagic → Account settings → API token 生成，写进 ${codemagicEnvFile}：\n` +
        `     CODEMAGIC_API_TOKEN=xxxx\n` +
        `   或只打 Windows：node build/release-all.mjs --windows-only`,
      )
    }
    codemagicEnv.CODEMAGIC_API_TOKEN = token
    info(green('✓ CodeMagic API token 已就绪'))
  }

  if (publishing && needsWindows) {
    const required = [
      'R2_ACCOUNT_ID',
      'R2_ACCESS_KEY_ID',
      'R2_SECRET_ACCESS_KEY',
      'R2_DOWNLOAD_BUCKET',
      'R2_PUBLIC_BASE_URL',
    ]
    const missing = required.filter((key) => !envValue(key, r2Env))
    if (missing.length > 0) {
      fail(`R2 凭据不齐，缺少：${missing.join(' / ')}\n   文件：${r2EnvFile}（与 pnpm publish:r2 共用）`)
    }
    for (const key of required) r2Env[key] = envValue(key, r2Env)
    info(green(`✓ R2 凭据已就绪（桶 ${r2Env.R2_DOWNLOAD_BUCKET}）`))
  }

  return ref
}

// ---------------------------------------------------------------------------
// CodeMagic
// ---------------------------------------------------------------------------
async function resolveAppId(token) {
  const configured = value('app-id') || envValue('CODEMAGIC_APP_ID', codemagicEnv)
  if (configured) return configured

  const { payload } = await fetchJson(`${CODEMAGIC_API}/apps`, { token })
  const applications = payload?.applications ?? []
  if (applications.length === 0) {
    fail('CodeMagic 账号下没有应用：先按 codemagic.yaml 顶部说明 Add application')
  }
  // 应用名就是 Add application 时默认取的仓库名
  const exact = applications.find((app) => app.appName === 'emulsion')
  const fuzzy = applications.filter((app) => /emulsion/i.test(app.appName ?? ''))
  const found = exact ?? (fuzzy.length === 1 ? fuzzy[0] : undefined)
  if (!found) {
    fail(
      `无法确定 CodeMagic 应用，候选：\n   ${applications
        .map((app) => `${app.appName} (${app._id})`)
        .join('\n   ')}\n` +
      `   用 --app-id 指定，或写进 ${codemagicEnvFile} 的 CODEMAGIC_APP_ID。`,
    )
  }
  info(`CodeMagic 应用：${found.appName}（${found._id}）`)
  return found._id
}

async function triggerCodemagic(ref) {
  step(`触发 CodeMagic：${workflowId}（${ref.kind} ${ref.name}）`)
  const token = codemagicEnv.CODEMAGIC_API_TOKEN
  const appId = await resolveAppId(token)

  if (dryRun) {
    info(dim('--dry-run：不实际触发'))
    return null
  }

  // 分支用 branch，tag 用 tag——两者只能给一个（Codemagic 的接口要求二选一）
  const body = { appId, workflowId, ...(ref.kind === 'tag' ? { tag: ref.name } : { branch: ref.name }) }
  const { response, payload, text } = await fetchJson(`${CODEMAGIC_API}/builds`, {
    token,
    method: 'POST',
    body,
  })
  if (!response.ok || !payload?.buildId) {
    fail(`CodeMagic 触发失败（HTTP ${response.status}）：${text.slice(0, 500)}`)
  }

  const buildId = payload.buildId
  const url = `https://codemagic.io/app/${appId}/build/${buildId}`
  info(green(`✓ 已触发：${url}`))
  info(dim(`buildId ${buildId}`))
  return { appId, buildId, url }
}

const TERMINAL = new Set(['finished', 'failed', 'canceled', 'timeout', 'skipped'])

async function waitForCodemagic(build) {
  step('等待 CodeMagic 构建（macOS 一般 15–25 分钟）')
  const token = codemagicEnv.CODEMAGIC_API_TOKEN
  const startedAt = Date.now()
  const deadline = startedAt + POLL_TIMEOUT_MS
  let lastStatus = ''

  while (Date.now() < deadline) {
    const { payload } = await fetchJson(`${CODEMAGIC_STATUS_API}/builds/${build.buildId}`, { token })
    // v3 把构建包在 data 里；老形状可能在 build 里，两种都认
    const status = payload?.data?.status ?? payload?.build?.status ?? payload?.status ?? ''
    if (!status) {
      warn('状态接口没回 data.status，30 秒后重试')
    } else if (status !== lastStatus) {
      const minutes = Math.round((Date.now() - startedAt) / 60_000)
      const suffix = TERMINAL.has(status) ? '' : `（已等 ${minutes} 分钟）`
      info(`${new Date().toLocaleTimeString()} · ${status}${suffix}`)
      lastStatus = status
    }

    if (TERMINAL.has(status)) return status
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS))
  }
  warn(`等待超时（${POLL_TIMEOUT_MS / 60_000} 分钟），构建可能仍在跑：${build.url}`)
  return 'timeout'
}

// ---------------------------------------------------------------------------
// Windows 本地打包 + 发布
// ---------------------------------------------------------------------------
/** 产物文件名由 electron-builder.yml 的 artifactName 决定：Emulsion-<版本>-x64.exe。 */
function findWindowsInstaller(version) {
  const dir = join(repoRoot, 'release')
  if (!existsSync(dir)) return null
  return (
    readdirSync(dir)
      .filter((name) => name.toLowerCase().endsWith('.exe'))
      .filter((name) => name.includes(version))
      .map((name) => join(dir, name))
      .filter((path) => statSync(path).isFile())
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0] ?? null
  )
}

async function buildWindows() {
  step('本地打 Windows 安装包（pnpm dist）')
  if (dryRun) {
    info(dim('--dry-run：跳过 pnpm dist'))
    return null
  }
  await run('pnpm', ['dist'])
  const installer = findWindowsInstaller(release.version)
  if (!installer) {
    fail(`打包完成但 release/ 里没有含版本 ${release.version} 的 .exe，检查 electron-builder.yml 的 artifactName`)
  }
  info(green(`✓ 产物：${installer}`))
  return installer
}

async function publishWindows(installer) {
  step('Windows 包写入 R2（按平台合并）')
  if (!publishing) {
    info(dim('只出包模式：跳过 R2 上传'))
    return
  }
  if (!installer) {
    warn('没有 Windows 安装包，跳过上传')
    return
  }
  if (dryRun) {
    info(dim(`--dry-run：将执行 publish-r2.mjs --asset ${installer} --platform windows-amd64 --merge`))
    return
  }
  await run('node', [
    'build/publish-r2.mjs',
    '--asset',
    installer,
    '--platform',
    'windows-amd64',
    '--merge',
    '--r2-env-file',
    r2EnvFile,
  ])
  info(green('✓ Windows lane 已写入清单'))
}

// ---------------------------------------------------------------------------
// 清单核对（两个平台都在、版本都对）
// ---------------------------------------------------------------------------
async function readManifest() {
  const base = envValue('R2_PUBLIC_BASE_URL', r2Env).replace(/\/+$/, '') || 'https://mo-dl.shaio.top'
  // 加时间戳绕过 CDN 缓存，读的必须是刚写进去的那一份
  const url = `${base}/releases/latest.json?ts=${Date.now()}`
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(20_000) })
  if (!response.ok) throw new Error(`清单读取失败 HTTP ${response.status}：${url}`)
  return response.json()
}

const PLATFORMS = ['windows', 'macos']

async function verifyManifest({ repairWindows }) {
  step('核对线上清单：两个平台各自的版本')
  if (dryRun) {
    info(dim('--dry-run：跳过清单核对'))
    return null
  }

  let manifest
  try {
    manifest = await readManifest()
  } catch (error) {
    warn(String(error?.message ?? error))
    return false
  }

  const lanes = manifest?.releases ?? {}
  const assets = Array.isArray(manifest?.assets) ? manifest.assets : []
  let allOk = true
  for (const platform of PLATFORMS) {
    if ((platform === 'windows' && !needsWindows) || (platform === 'macos' && !needsMacos)) continue
    const lane = lanes[platform]
    const hasAsset = assets.some((asset) => asset.platform === platform)
    const ok = lane?.version === release.version && hasAsset
    allOk &&= ok
    console.log(
      `    ${ok ? green('✓') : red('✗')} ${platform.padEnd(7)} ${lane?.version || '(缺版本)'}` +
      ` · ${lane?.published_at || '无发布时间'} · ${hasAsset ? '有安装包' : '无安装包'}`,
    )
  }

  const windowsBroken =
    needsWindows &&
    publishing &&
    repairWindows &&
    (lanes.windows?.version !== release.version || !assets.some((a) => a.platform === 'windows'))
  if (windowsBroken) {
    warn('Windows lane 没落在清单里（很可能被同一次并发合并挤掉），补发一次（merge 幂等）')
    await publishWindows(findWindowsInstaller(release.version))
    return verifyManifest({ repairWindows: false })
  }

  return allOk
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
async function main() {
  console.log(bold('\nEmulsion 一键发版'))
  console.log(dim('  macOS → Codemagic（远端代码） · Windows → 本机（当前工作区）\n'))

  const choice = await choosePlatform()
  needsWindows = choice !== 'macos'
  needsMacos = choice !== 'windows'

  const ref = await preflight()

  if (dryRun) {
    if (needsMacos) await triggerCodemagic(ref)
    if (needsWindows) {
      await publishWindows(findWindowsInstaller(release.version) ?? '<release/*.exe>')
    }
    info(green('\n✓ 前置检查通过（--dry-run：没有触发构建，也没有上传）'))
    return
  }

  // macOS 那条要十几分钟，先点起来，本机再并行打包，总时长 ≈ max(两条)，而不是相加。
  const codemagicBuild = needsMacos ? await triggerCodemagic(ref) : null
  const installer = needsWindows ? await buildWindows() : null

  // Windows 先发：它只要一两分钟，而 macOS 的发布要等整条构建结束。平台槽位合并与先后
  // 顺序无关（见 build/latest-manifest.mjs），先发能把整体等待压到最短。
  if (installer) await publishWindows(installer)

  let macosStatus = 'skipped'
  if (codemagicBuild) {
    macosStatus = noWait ? 'triggered' : await waitForCodemagic(codemagicBuild)
    if (macosStatus === 'finished') info(green('✓ CodeMagic 构建成功，macOS lane 已由它自己写入 R2'))
    else if (macosStatus === 'triggered') info(dim('（--no-wait：不等结果，稍后自己看构建页）'))
    else warn(`CodeMagic 构建状态：${macosStatus}（macOS 那条不会进清单，构建页：${codemagicBuild.url}）`)
  }

  const verified = publishing ? await verifyManifest({ repairWindows: Boolean(installer) }) : null

  step('结果')
  info(`版本 ${release.tag}`)
  if (installer) info(`Windows 包：${installer}`)
  if (codemagicBuild) info(`macOS 构建：${codemagicBuild.url}（${macosStatus}）`)
  if (verified === true) {
    const platforms = [needsWindows ? 'Windows' : '', needsMacos ? 'macOS' : ''].filter(Boolean).join(' 与 ')
    info(green(`✓ 清单里 ${platforms} 的版本都是 ${release.version}`))
  } else if (verified === false) warn('清单核对未通过，看上面每平台的版本行')
  else info(dim('本次没有核对清单（未发布）'))

  if (
    macosStatus === 'failed' ||
    macosStatus === 'canceled' ||
    macosStatus === 'timeout' ||
    verified === false
  ) {
    process.exit(1)
  }
}

main().catch((error) => {
  console.error(`\n${red('✗')} ${error?.message ?? error}`)
  process.exit(1)
})
