#!/usr/bin/env node
/**
 * 本地发布到 R2 —— 与 `.github/workflows/release.yml` 里 «Generate CDN release manifest»
 * + «Upload release assets to R2» 两步逐字同构，但直接在本机跑，不需要 GitHub Actions。
 *
 * 用它的时候通常是 CI 配额用尽（free 套餐的 Actions 分钟/存储配额），而版本又必须发出去。
 *
 * 用法：
 *   node build/publish-r2.mjs --dry-run                 # 只算 sha256 与清单，不联网
 *   node build/publish-r2.mjs --selftest                # 只验证凭据能否在该桶里写/删对象
 *   node build/publish-r2.mjs                           # 上传安装包 + latest.json，并清理旧版本
 *   node build/publish-r2.mjs --no-prune                # 上传但不清理旧版本目录
 *   node build/publish-r2.mjs \
 *     --asset release-assets/emulsion-0.8.6-macos-arm64.dmg \
 *     --asset release-assets/emulsion-0.8.6-macos-arm64.pkg \
 *     --platform macos-arm64 --merge                    # macOS 多资产发布（见下）
 *
 * `--asset` 可以重复给多个文件（缺省仍是从 build/bin 里挑最近修改的那个安装包）；
 * `--platform` 决定资产名里的平台与架构段（`windows-amd64` / `macos-arm64` / `macos-universal`），缺省 windows-amd64。
 * `--merge` 会在上传前**读回远端 releases/latest.json 并按平台合并**：这份清单是各平台共用的一份，
 * 单平台发布不会把别的平台资产挤掉；且**允许平台版本不一致**——每个平台槽位保留版本最高的资产，
 * 版本 / 发布时间 / 发布说明写进各自的 `releases.<platform>`，顶层不再有版本字段。
 * 需要丢弃远端资产、整体覆盖时才用 `--force-manifest`。合并规则见 build/latest-manifest.mjs。
 *   node build/publish-r2.mjs --selftest-multipart      # 造一个 35 MiB 对象验证分块上传/读回
 *   node build/publish-r2.mjs --selftest-multipart --fail-after-part 1   # 测试钩子：故意中断，再跑一次验证续传
 *   node build/publish-r2.mjs --list-prefix releases/   # 诊断：列出桶里该前缀下的对象
 *   node build/publish-r2.mjs --delete-prefix <前缀>    # 诊断：删掉该前缀下的对象（真删，不给空前缀）
 *
 * 大于 16 MiB 的文件自动走分块上传（Multipart Upload）：16 MiB 一块、逐块重试（最多 6 次、
 * 指数退避），uploadId 与已完成分块写进系统临时目录的状态文件，中断后重跑本命令即从断点续传。
 * 原因：单次 PUT 传 118 MB 的安装包时，国内链路经常写到一半被重置（ECONNRESET），整包白传。
 *
 * 凭据（缺一不可，均为 R2 S3 兼容令牌，**必须对该桶有对象读写权限**）：
 *   R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY
 *   R2_ACCOUNT_ID（默认端点 https://<account>.r2.cloudflarestorage.com，或用 R2_ENDPOINT 直接覆盖）
 * 桶与公开域名（必填，不再有兜底默认值；与 CI 变量组一致）：
 *   R2_DOWNLOAD_BUCKET、R2_PUBLIC_BASE_URL
 * 也可用 --r2-env-file <path> 从文件读取上述变量（KEY=VALUE，支持 # 注释与引号）。
 *   注意参数名**不能**叫 --env-file：Node 22 自己也有 --env-file，它会在脚本之前吃掉这个参数并
 *   在文件不存在时直接以 "node: <path>: not found" 退出（见 Taskfile 的 publish:r2）。
 *
 * 版本与清单内容一律从仓库现状推导，与 CI 同规则：
 *   版本 = RELEASE.md 第一条 `## vX.Y.Z` 标题（读取与版本文件校验都在 build/release-metadata.mjs）；
 *   tag = v + 版本；正文 = 该标题到下一个标题之间的内容；
 *   资产名按 CI 规则生成为 emulsion-<版本>-<平台><后缀>（.dmg / .pkg / -setup.exe）。
 */

import { createHash, createHmac } from 'node:crypto'
import {
  closeSync,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { request } from 'node:https'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

import { assetVersion, assetRecord, parsePlatformSpec, planManifest } from './latest-manifest.mjs'
import { ReleaseMetadataError, readRelease } from './release-metadata.mjs'

const repoRoot = resolve(import.meta.dirname, '..')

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
/** 可重复参数：`--asset a --asset b` → ['a', 'b']。 */
const values = (name) => {
  const collected = []
  argv.forEach((arg, index) => {
    if (arg !== `--${name}`) return
    const next = argv[index + 1]
    if (next && !next.startsWith('--')) collected.push(next)
  })
  return collected
}

const dryRun = flag('dry-run')
const selfTest = flag('selftest')
const selfTestMultipart = flag('selftest-multipart')
const failAfterPart = Number(value('fail-after-part', '0'))
const noPrune = flag('no-prune')
const envFile = value('r2-env-file')
const platform = value('platform', 'windows-amd64')
const explicitAssets = values('asset')
const mergeManifest = flag('merge')
const forceManifest = flag('force-manifest')
const listPrefix = value('list-prefix')
const deletePrefix = value('delete-prefix')

// ---------------------------------------------------------------------------
// 环境
// ---------------------------------------------------------------------------
function loadEnvFile(path) {
  const text = readFileSync(path, 'utf8')
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
    if (!match) continue
    let [, key, raw] = match
    if (!(key in process.env)) {
      process.env[key] = raw.trim().replace(/^(['"])(.*)\1$/, '$2')
    }
  }
}

if (envFile) {
  const path = resolve(repoRoot, envFile)
  if (!existsSync(path)) fail(`--r2-env-file 指向的文件不存在：${path}`)
  loadEnvFile(path)
}

const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim()
const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim()
const accountId = process.env.R2_ACCOUNT_ID?.trim()
const explicitEndpoint = process.env.R2_ENDPOINT?.trim()
// 端点必须是账号级：老配置常把桶名写进路径（官网 .env 就是这样），这里统一裁掉。
const endpoint =
  explicitEndpoint?.replace(/^(https?:\/\/[^/]+).*$/, '$1') ||
  (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : '')
const bucket = process.env.R2_DOWNLOAD_BUCKET?.trim()
const publicBaseUrl = process.env.R2_PUBLIC_BASE_URL?.trim().replace(/\/+$/, '')

function fail(message) {
  console.error(`✗ ${message}`)
  process.exit(1)
}

// --platform 只在这里解析一次：清单里的 platform / arch 字段与资产名都从它来，不会两处各写一半。
const platformSpec = (() => {
  try {
    return parsePlatformSpec(platform)
  } catch (error) {
    fail(error.message)
  }
})()

if (!bucket || !publicBaseUrl) {
  fail(
    '缺少 R2_DOWNLOAD_BUCKET / R2_PUBLIC_BASE_URL：这两个不再有兜底默认值，必须显式提供\n' +
      '  （Codemagic 变量组 r2_publish、本地 --r2-env-file 或直接环境变量）。',
  )
}

if (!dryRun && (!accessKeyId || !secretAccessKey || !endpoint)) {
  fail(
    '缺少 R2 凭据：需要 R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY 与 R2_ACCOUNT_ID（或 R2_ENDPOINT）。\n' +
      '  这些值对 GitHub Actions 来说是仓库 secrets（R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY），\n' +
      '  本机跑需要自己给出能读写该桶的令牌，例如：\n' +
      '    $env:R2_ACCOUNT_ID="…"; $env:R2_ACCESS_KEY_ID="…"; $env:R2_SECRET_ACCESS_KEY="…"\n' +
      '  或把它们写进一个不提交的文件再 `--r2-env-file .env.r2`。',
  )
}

// ---------------------------------------------------------------------------
// 版本 / 说明 / 资产（与 CI 同规则）
// ---------------------------------------------------------------------------
// 版本与正文的解析、以及各平台版本文件的一致性校验都在 build/release-metadata.mjs 里
// （CI 的 prepare、macOS 工作流与 package-macos.sh 共用同一份实现），这里只负责把
// 它的错误格式化成这一行 ✗ 提示。
function resolveRelease() {
  try {
    return readRelease(repoRoot)
  } catch (error) {
    if (error instanceof ReleaseMetadataError) fail(error.message)
    throw error
  }
}

/**
 * 本次要发布的本地文件：--asset 给几个就发几个；缺省从常见产物目录里挑最近打的安装包。
 * 依次看 build/bin（wails 版）、release-assets（Electron 的 package-macos.sh）、release（electron-builder 默认输出）。
 */
function resolveAssets() {
  if (explicitAssets.length > 0) {
    return explicitAssets.map((asset) => {
      const path = resolve(repoRoot, asset)
      if (!existsSync(path)) fail(`--asset 指向的文件不存在：${path}`)
      return path
    })
  }
  const dirs = [
    join(repoRoot, 'build', 'bin'),
    join(repoRoot, 'release-assets'),
    join(repoRoot, 'release'),
  ]
  const candidates = []
  for (const dir of dirs) {
    if (!existsSync(dir)) continue
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      try {
        if (!statSync(full).isFile()) continue
      } catch {
        continue
      }
      if (
        name.endsWith('-installer.exe') ||
        name.endsWith('-setup.exe') ||
        name.endsWith('.dmg') ||
        name.endsWith('.pkg')
      ) {
        candidates.push(full)
      }
    }
  }
  if (candidates.length === 0) {
    fail(
      'release-assets / release / build/bin 里找不到安装包（期望 *.dmg / *.pkg / *-setup.exe / *-installer.exe）。先打包，或用 --asset 指定文件。',
    )
  }
  candidates.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  if (candidates.length > 1) {
    console.log(`· 找到多个候选安装包，取最近修改的那个：${basename(candidates[0])}`)
    for (const other of candidates.slice(1)) console.log(`  （忽略 ${basename(other)}）`)
  }
  return [candidates[0]]
}

/** 读回桶里的 releases/latest.json；404 表示还没发布过，返回 null。 */
async function readRemoteManifest() {
  const response = await signedRequest({ method: 'GET', key: 'releases/latest.json' })
  if (response.status === 404) return null
  const text = assertOk('读取远端 releases/latest.json', response)
  try {
    return JSON.parse(text)
  } catch (error) {
    fail(
      `远端 releases/latest.json 不是合法 JSON：${error.message}\n` +
        '  先确认桶里那份清单的内容，必要时用 --list-prefix releases/ 看一眼。',
    )
  }
}

function assetFileName(version, sourcePath) {
  const lower = sourcePath.toLowerCase()
  const suffix = lower.endsWith('.dmg') ? '.dmg' : lower.endsWith('.pkg') ? '.pkg' : '-setup.exe'
  return `emulsion-${version}-${platformSpec.platform}-${platformSpec.arch}${suffix}`
}

async function sha256File(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

// ---------------------------------------------------------------------------
// SigV4（S3 兼容），只依赖 node:crypto + node:https
// ---------------------------------------------------------------------------
const endpointUrl = endpoint ? new URL(endpoint) : null
const host = endpointUrl?.host ?? 'invalid.endpoint'

const sha256Hex = (data) => createHash('sha256').update(data).digest('hex')
const hmac = (key, data) => createHmac('sha256', key).update(data).digest()

/** 规范 URI：逐段百分号编码，保留 `/`（S3 不允许二次编码）。 */
function canonicalUri(key) {
  if (!key) return `/${bucket}/`
  const segments = key.split('/').map((segment) => encodeURIComponent(segment))
  return `/${bucket}/${segments.join('/')}`
}

/**
 * 规范查询串：SigV4 要求按参数名排序（并逐个百分号编码），`delete` 与 `delete=` 也不是同一个
 * 签名 —— 所以统一过一遍这里，而不是把调用方给的字符串原样塞进规范请求。
 */
function canonicalizeQuery(query) {
  if (!query) return ''
  return [...new URLSearchParams(query).entries()]
    .sort(([a, av], [b, bv]) => (a === b ? (av < bv ? -1 : av > bv ? 1 : 0) : a < b ? -1 : 1))
    .map(([name, val]) => `${encodeURIComponent(name)}=${encodeURIComponent(val)}`)
    .join('&')
}

function signedRequest({ method, key, query = '', body = Buffer.alloc(0), contentType, cacheControl }) {
  const canonicalQuery = canonicalizeQuery(query)
  const now = new Date()
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const dateStamp = amzDate.slice(0, 8)
  const payloadHash = sha256Hex(body)
  const uri = canonicalUri(key)

  const headers = {
    host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    ...(contentType ? { 'content-type': contentType } : {}),
    ...(cacheControl ? { 'cache-control': cacheControl } : {}),
  }
  const signedHeaderNames = Object.keys(headers).sort()
  const canonicalHeaders = signedHeaderNames.map((name) => `${name}:${headers[name]}\n`).join('')
  const signedHeaders = signedHeaderNames.join(';')

  const canonicalRequest = [method, uri, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join('\n')
  const scope = `${dateStamp}/auto/s3/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n')
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, dateStamp), 'auto'), 's3'), 'aws4_request')
  const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex')

  return new Promise((resolvePromise, rejectPromise) => {
    const req = request(
      {
        method,
        host: endpointUrl.hostname,
        port: endpointUrl.port || 443,
        path: canonicalQuery ? `${uri}?${canonicalQuery}` : uri,
        headers: {
          ...headers,
          Authorization:
            `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, ` +
            `SignedHeaders=${signedHeaders}, Signature=${signature}`,
          'Content-Length': body.length,
        },
      },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () =>
          resolvePromise({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }),
        )
      },
    )
    req.on('error', rejectPromise)
    if (body.length) req.write(body)
    req.end()
  })
}

function assertOk(label, response) {
  const text = response.body.toString('utf8')
  if (response.status >= 200 && response.status < 300) {
    console.log(`✓ ${label}（HTTP ${response.status}）`)
    return text
  }
  console.error(`✗ ${label} 失败：HTTP ${response.status}`)
  console.error(text.slice(0, 2000))
  process.exit(1)
}

/** 流式 PUT：先算 sha256 再上传（R2 要求 x-amz-content-sha256 是内容的哈希）。 */
/** 小对象一次 PUT 传完（清单、探针等）。 */
async function putObjectSimple(key, filePath, contentType, cacheControl) {
  const payloadHash = await sha256File(filePath)
  const size = statSync(filePath).size
  const now = new Date()
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const dateStamp = amzDate.slice(0, 8)
  const uri = canonicalUri(key)
  const headers = {
    host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    'content-type': contentType,
    'cache-control': cacheControl,
  }
  const signedHeaderNames = Object.keys(headers).sort()
  const canonicalHeaders = signedHeaderNames.map((name) => `${name}:${headers[name]}\n`).join('')
  const signedHeaders = signedHeaderNames.join(';')
  const canonicalRequest = ['PUT', uri, '', canonicalHeaders, signedHeaders, payloadHash].join('\n')
  const scope = `${dateStamp}/auto/s3/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n')
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, dateStamp), 'auto'), 's3'), 'aws4_request')
  const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex')

  return new Promise((resolvePromise, rejectPromise) => {
    const req = request(
      {
        method: 'PUT',
        host: endpointUrl.hostname,
        port: endpointUrl.port || 443,
        path: uri,
        headers: {
          ...headers,
          Authorization:
            `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, ` +
            `SignedHeaders=${signedHeaders}, Signature=${signature}`,
          'Content-Length': size,
        },
      },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => resolvePromise({ status: res.statusCode, body: Buffer.concat(chunks) }))
      },
    )
    req.on('error', rejectPromise)
    const stream = createReadStream(filePath)
    stream.on('error', rejectPromise)
    stream.pipe(req)
  })
}

/**
 * 分块上传（S3 兼容 Multipart Upload）。单次 PUT 传 118 MB 的安装包时，国内链路经常
 * 写到一半被重置（ECONNRESET），整包白传；分块后每块独立重试，且 uploadId 与已完成分块
 * 会落到临时状态文件里，重跑本命令即从断点续传。
 */
const PART_SIZE = 16 * 1024 * 1024
const MAX_PART_ATTEMPTS = 6
const RETRYABLE_CODES = new Set([
  'ECONNRESET',
  'EPIPE',
  'ETIMEDOUT',
  'ECONNREFUSED',
  'ECONNABORTED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EAI_AGAIN',
  'ENOTFOUND',
])

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

function httpError(label, response) {
  const error = new Error(
    `${label} 失败：HTTP ${response.status} ${response.body.toString('utf8').slice(0, 300)}`,
  )
  error.retryable = response.status >= 500 || response.status === 429
  return error
}

function isRetryable(error) {
  if (error?.retryable) return true
  if (RETRYABLE_CODES.has(error?.code)) return true
  return /socket hang up|premature close|ECONNRESET|EPIPE/i.test(error?.message ?? '')
}

/** 指数退避重试；只重试网络类错误与 5xx/429，签名类 4xx 立刻抛出（重试没有意义）。 */
async function withRetry(label, action, attempts = MAX_PART_ATTEMPTS) {
  let last
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await action()
    } catch (error) {
      last = error
      if (!isRetryable(error) || attempt === attempts) break
      const wait = Math.min(30_000, 1_000 * 2 ** (attempt - 1))
      console.warn(
        `  · ${label} 第 ${attempt} 次失败（${error.code ?? error.message}），${Math.round(wait / 1000)}s 后重试`,
      )
      await sleep(wait)
    }
  }
  throw last
}

/** 断点状态文件：同一 bucket + key 固定一个，只存 uploadId 与已完成的分块。 */
function multipartStatePath(key) {
  const dir = join(tmpdir(), 'emulsion-r2-upload')
  mkdirSync(dir, { recursive: true })
  return join(dir, `${sha256Hex(`${bucket}\n${key}`).slice(0, 20)}.json`)
}

/** 同步读文件区间 [start, end)（每块最多 16 MiB，循环补齐短读）。 */
function readFileSyncRange(filePath, start, end) {
  const length = end - start
  const buffer = Buffer.alloc(length)
  const fd = openSync(filePath, 'r')
  try {
    let offset = 0
    while (offset < length) {
      const read = readSync(fd, buffer, offset, length - offset, start + offset)
      if (read <= 0) throw new Error(`读 ${filePath} 的 [${start}, ${end}) 时提前结束（已读 ${offset} 字节）`)
      offset += read
    }
  } finally {
    closeSync(fd)
  }
  return buffer
}

async function startMultipartUpload(key, contentType, cacheControl) {
  const response = await signedRequest({
    method: 'POST',
    key,
    query: query({ uploads: '' }),
    contentType,
    cacheControl,
  })
  if (response.status < 200 || response.status >= 300) throw httpError('开启分块上传', response)
  const uploadId = /<UploadId>([^<]+)<\/UploadId>/.exec(response.body.toString('utf8'))?.[1]
  if (!uploadId) fail('开启分块上传失败：响应里没有 UploadId')
  return uploadId
}

/** 列出该 uploadId 下已存在的分块；返回 null 表示这个 uploadId 已作废（NoSuchUpload）。 */
async function listUploadParts(key, uploadId) {
  const response = await signedRequest({ method: 'GET', key, query: query({ uploadId }) })
  if (response.status === 404) return null
  if (response.status < 200 || response.status >= 300) throw httpError('列出已上传的分块', response)
  const parts = []
  for (const block of response.body.toString('utf8').matchAll(/<Part>[\s\S]*?<\/Part>/g)) {
    const number = Number(/<PartNumber>(\d+)<\/PartNumber>/.exec(block[0])?.[1])
    const etag = /<ETag>([^<]+)<\/ETag>/.exec(block[0])?.[1]
    if (number && etag) parts.push({ number, etag })
  }
  return parts.sort((left, right) => left.number - right.number)
}

async function uploadPart(key, uploadId, number, chunk) {
  return withRetry(`第 ${number} 块`, async () => {
    const response = await signedRequest({
      method: 'PUT',
      key,
      query: query({ partNumber: String(number), uploadId }),
      body: chunk,
    })
    if (response.status < 200 || response.status >= 300) throw httpError(`上传第 ${number} 块`, response)
    const etag = response.headers?.etag
    if (!etag) fail(`第 ${number} 块上传成功但响应里没有 ETag`)
    return etag
  })
}

async function putObjectMultipart(key, filePath, contentType, cacheControl) {
  const size = statSync(filePath).size
  const mtimeMs = statSync(filePath).mtimeMs
  const total = Math.ceil(size / PART_SIZE)
  const statePath = multipartStatePath(key)
  let uploadId = ''
  let parts = []

  if (existsSync(statePath)) {
    try {
      const state = JSON.parse(readFileSync(statePath, 'utf8'))
      // 大小或修改时间对不上说明本地文件被重打过包，绝不能拿旧分块拼出新对象。
      if (state.key === key && state.size === size && state.mtimeMs === mtimeMs) {
        const remote = await listUploadParts(key, state.uploadId)
        if (remote) {
          uploadId = state.uploadId
          parts = remote
          console.log(`· 续传上次未完成的分块上传：已完成 ${parts.length}/${total} 块`)
        }
      }
    } catch (error) {
      console.warn(`  · 忽略坏掉的断点状态（${error.message}）`)
    }
  }

  if (!uploadId) {
    uploadId = await startMultipartUpload(key, contentType, cacheControl)
    parts = []
    console.log(`· 分块上传：${total} 块 × ${PART_SIZE / 1024 / 1024} MiB`)
  }

  const done = new Set(parts.map((part) => part.number))
  for (let number = 1; number <= total; number++) {
    if (done.has(number)) continue
    const start = (number - 1) * PART_SIZE
    const end = Math.min(size, start + PART_SIZE)
    const chunk = readFileSyncRange(filePath, start, end)
    const etag = await uploadPart(key, uploadId, number, chunk)
    parts = [...parts.filter((part) => part.number !== number), { number, etag }].sort(
      (left, right) => left.number - right.number,
    )
    writeFileSync(statePath, JSON.stringify({ key, size, mtimeMs, uploadId, parts }))
    console.log(
      `  ✓ 第 ${number}/${total} 块（${((end - start) / 1024 / 1024).toFixed(1)} MiB，` +
        `${Math.round((number / total) * 100)}%）`,
    )
    if (failAfterPart && number >= failAfterPart) {
      throw new Error(`（测试钩子 --fail-after-part）第 ${number} 块已落盘并记入断点，故意在这里中断`)
    }
  }

  const xml =
    '<CompleteMultipartUpload>' +
    parts
      .map((part) => `<Part><PartNumber>${part.number}</PartNumber><ETag>${part.etag}</ETag></Part>`)
      .join('') +
    '</CompleteMultipartUpload>'
  const body = Buffer.from(xml, 'utf8')
  const response = await signedRequest({
    method: 'POST',
    key,
    query: query({ uploadId }),
    body,
    contentType: 'application/xml',
  })
  if (response.status < 200 || response.status >= 300) throw httpError('完成分块上传', response)
  rmSync(statePath, { force: true })
  return response
}

/** 大文件走分块上传，小文件（latest.json、探针）一次 PUT。 */
async function putObject(key, filePath, contentType, cacheControl) {
  if (statSync(filePath).size > PART_SIZE) {
    return putObjectMultipart(key, filePath, contentType, cacheControl)
  }
  return putObjectSimple(key, filePath, contentType, cacheControl)
}

function query(objects) {
  return new URLSearchParams(objects).toString()
}

async function listKeys(prefix) {
  const keys = []
  let continuationToken = ''
  for (;;) {
    const params = { 'list-type': '2', prefix, 'max-keys': '1000' }
    if (continuationToken) params['continuation-token'] = continuationToken
    const response = await signedRequest({ method: 'GET', key: undefined, query: query(params) })
    const text = assertOk(`列出 ${prefix || '/'} 下的对象`, response)
    for (const match of text.matchAll(/<Key>([^<]*)<\/Key>/g)) keys.push(match[1])
    const truncated = /<IsTruncated>true<\/IsTruncated>/.test(text)
    if (!truncated) break
    continuationToken = /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(text)?.[1] ?? ''
    if (!continuationToken) break
  }
  return keys
}

async function deleteKeys(keys) {
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?><Delete><Quiet>true</Quiet>` +
    keys.map((key) => `<Object><Key>${key.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</Key></Object>`).join('') +
    `</Delete>`
  const response = await signedRequest({
    method: 'POST',
    key: undefined,
    query: 'delete',
    body: Buffer.from(xml, 'utf8'),
    contentType: 'application/xml',
  })
  assertOk(`批量删除 ${keys.length} 个旧对象`, response)
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
const release = resolveRelease()
console.log(`版本        ${release.version}`)
console.log(`tag         ${release.tag}`)
console.log(`桶          ${bucket}`)
console.log(`公开域      ${publicBaseUrl}`)
console.log(`端点        ${endpoint || '(dry-run，未解析)'}`)
console.log('')

if (selfTest) {
  const stamp = Date.now()
  const key = `_r2-publish-selftest-${stamp}.txt`
  const probePath = join(tmpdir(), `r2-publish-selftest-${stamp}.txt`)
  writeFileSync(probePath, `r2 publish selftest ${new Date().toISOString()}\n`)
  console.log(`自检：在 ${bucket} 里写入、读回、删除 ${key}`)
  assertOk('写入探针对象', await putObject(key, probePath, 'text/plain', 'no-store'))
  const readBack = await signedRequest({ method: 'GET', key })
  assertOk('读回探针对象', readBack)
  console.log(`  内容：${readBack.body.toString('utf8').trim()}`)
  const stale = await listKeys('_r2-publish-selftest-')
  if (stale.length === 0) console.log('· 没有残留探针对象')
  else await deleteKeys(stale)
  console.log('✓ 凭据对该桶可写、可读、可删 —— 可以正式发布')
  process.exit(0)
}

if (selfTestMultipart) {
  const key = '_r2-publish-selftest-multipart.bin'
  const localPath = join(tmpdir(), 'r2-selftest-multipart.bin')
  const totalBytes = PART_SIZE * 2 + 3 * 1024 * 1024
  // 复用同一份临时文件（不重写，mtime 不变）——这样「中断后重跑」能真的走到断点续传。
  if (!existsSync(localPath) || statSync(localPath).size !== totalBytes) {
    const bytes = Buffer.alloc(totalBytes)
    for (let offset = 0; offset + 4 <= bytes.length; offset += 64) {
      bytes.writeUInt32LE((offset * 2654435761) >>> 0, offset)
    }
    writeFileSync(localPath, bytes)
  }
  const bytes = readFileSync(localPath)
  console.log(
    `分块自检：本地文件 ${(bytes.length / 1024 / 1024).toFixed(1)} MiB（${localPath}），` +
      `分块上传到 ${bucket}，再读回比对 sha256`,
  )
  assertOk('分块上传大对象', await putObject(key, localPath, 'application/octet-stream', 'no-store'))
  const readBack = await signedRequest({ method: 'GET', key })
  assertOk('读回大对象', readBack)
  const same = sha256Hex(readBack.body) === sha256Hex(bytes)
  console.log(
    same
      ? `✓ 读回 ${readBack.body.length} 字节，sha256 与本地一致`
      : `✗ 内容不一致：本地 ${bytes.length} 字节 / 远端 ${readBack.body.length} 字节`,
  )
  await deleteKeys([key])
  rmSync(localPath, { force: true })
  process.exit(same ? 0 : 1)
}

// 诊断：看看桶里到底有什么（--list-prefix），或清掉指定前缀下的对象（--delete-prefix）。
if (listPrefix !== undefined) {
  const keys = await listKeys(listPrefix)
  console.log(`前缀 ${JSON.stringify(listPrefix)} 下 ${keys.length} 个对象：`)
  for (const key of keys) console.log(`  ${key}`)
  process.exit(0)
}

if (deletePrefix !== undefined) {
  if (!deletePrefix) fail('--delete-prefix 需要非空前缀（不允许清空整个桶）')
  const keys = await listKeys(deletePrefix)
  if (keys.length === 0) console.log(`前缀 ${JSON.stringify(deletePrefix)} 下没有对象`)
  else {
    for (const key of keys) console.log(`  删除 ${key}`)
    await deleteKeys(keys)
  }
  process.exit(0)
}

const assetPaths = resolveAssets()
// 清单里的资产记录与本地文件路径分开存：前者要原样落到 latest.json，不能夹带本地字段。
const localAssets = []
const localPathsByName = new Map()
for (const assetPath of assetPaths) {
  const name = assetFileName(release.version, assetPath)
  localPathsByName.set(name, assetPath)
  localAssets.push(
    assetRecord({
      name,
      version: release.version,
      publicBaseUrl,
      size: statSync(assetPath).size,
      digest: await sha256File(assetPath),
    }),
  )
}

const local = {
  tag: release.tag,
  version: release.version,
  notes: release.notes,
  // 发行页只指向自有下载页：客户端与官网都不再从 GitHub 取更新，清单里也不再出现
  // GitHub 链接（官网把它当 releaseUrl 展示，指向 github.com 的 tag 页会 404）。
  // --merge 合并时保留远端写好的发行页地址，不来回改。
  htmlUrl: 'https://mo.shaio.top/download',
  assets: localAssets,
}

// --merge：先把远端清单读回来，按「平台槽位」合并（允许各平台版本不一致，见 build/latest-manifest.mjs）。
let remoteManifest = null
if (mergeManifest) {
  if (dryRun) {
    console.log('· --dry-run 不联网，跳过远端 latest.json 合并（正式发布会读回并合并）')
  } else {
    remoteManifest = await readRemoteManifest()
    if (remoteManifest) {
      const lanes = Object.keys(remoteManifest.releases ?? {})
      const shape = remoteManifest.schema_version === 2 ? `平台 ${lanes.join(' / ') || '(无)'}` : 'v1 形状'
      console.log(`· 远端 latest.json：${shape}（${remoteManifest.assets?.length ?? 0} 个资产）`)
    } else {
      console.log('· 桶里还没有 releases/latest.json，按首次发布处理')
    }
  }
}

const plan = planManifest(remoteManifest, local, { forceReplace: forceManifest })
if (!plan.ok) fail(plan.reason)
for (const warning of plan.warnings) console.log(`· ${warning}`)
const manifest = plan.manifest

const outDir = dirname(assetPaths[0])
const manifestPath = join(outDir, 'latest.json')
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)

for (const asset of localAssets) {
  console.log(`安装包      ${localPathsByName.get(asset.name)}`)
  console.log(`            ${asset.size} B  ${asset.digest}  →  ${asset.name}`)
}
console.log(`清单        ${manifestPath}（${manifest.assets.length} 个资产 / ${Object.keys(manifest.releases).length} 个平台）`)
for (const [platformName, lane] of Object.entries(manifest.releases)) {
  console.log(`平台        ${platformName}: ${lane.version}  ${lane.published_at}`)
}
console.log('')
console.log(JSON.stringify(manifest, null, 2))
console.log('')

if (dryRun) {
  console.log('dry-run：未上传任何对象。')
  process.exit(0)
}

// 先传安装包、最后才换 latest.json：清单如果比包先落地，客户端会下到 404。
const manifestKey = 'releases/latest.json'
for (const asset of localAssets) {
  const remoteAssetKey = `releases/${release.version}/${asset.name}`
  console.log(`上传安装包 → ${remoteAssetKey}`)
  let assetResponse
  try {
    assetResponse = await putObject(
      remoteAssetKey,
      localPathsByName.get(asset.name),
      'application/octet-stream',
      'public, max-age=31536000, immutable',
    )
  } catch (error) {
    fail(
      `上传安装包中断：${error.code ?? error.message}\n` +
        '  分块进度已记在系统临时目录，直接重跑本命令即从已完成的块继续（不必从头再传）。',
    )
  }
  assertOk('上传安装包', assetResponse)
}

console.log(`上传清单 → ${manifestKey}`)
assertOk(
  '上传清单',
  await putObject(manifestKey, manifestPath, 'application/json', 'public, max-age=300'),
)

if (noPrune) {
  console.log('· 跳过旧版本清理（--no-prune）')
} else {
  // 清单可能同时引用多个版本（各平台版本不一致），这些版本目录都必须保留，否则会把
  // 别的平台正在用的安装包删掉。
  const keepVersions = new Set(manifest.assets.map((asset) => assetVersion(asset)).filter(Boolean))
  keepVersions.add(release.version)
  console.log(`清理 releases/ 下除 ${manifestKey} 与清单引用版本目录之外的旧对象`)
  const stale = (await listKeys('releases/')).filter(
    (key) => key !== manifestKey && ![...keepVersions].some((version) => key.startsWith(`releases/${version}/`)),
  )
  if (stale.length === 0) console.log('· 没有需要清理的旧对象')
  else await deleteKeys(stale)
}

console.log('')
console.log(`完成：${publicBaseUrl}/${manifestKey}`)
