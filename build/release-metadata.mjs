#!/usr/bin/env node
/**
 * 发布元数据的唯一实现。被三处共用，任何一处都不再自己解析 RELEASE.md：
 *   - `.github/workflows/release.yml` 的 prepare（读版本 + 校验各平台版本文件）与 Windows 发版的取正文；
 *   - `.github/workflows/release-macos.yml`（macOS 单 job 发版）；
 *   - `build/package-macos.sh`（打包前 gate）与 `build/publish-r2.mjs`（本地 / CI 的 R2 发布）。
 *
 * 版本与正文规则（与 CI 历史行为逐字一致）：
 *   版本 = RELEASE.md 里第一条 `## vX.Y.Z`（允许第四段 `<100` 的修订号与 `-prerelease` 后缀）标题；
 *   正文 = 该标题到下一个同级标题之间的内容（必须非空）。
 *   macOS 的 `CFBundleShortVersionString` 取前三段，`CFBundleVersion` 把第三段映射为
 *   `patch * 100 + revision`（见 build/darwin/Info.plist 与 RELEASE.md 的说明）。
 *
 * 用法：
 *   node build/release-metadata.mjs                              # 校验并打印 tag / version
 *   node build/release-metadata.mjs --github-output              # 额外把 TAG/VERSION 追加到 $GITHUB_OUTPUT
 *   node build/release-metadata.mjs --write-notes release-notes.md   # 把发行说明写到文件
 *   node build/release-metadata.mjs --json                        # 以 JSON 打印（含正文）
 *   node build/release-metadata.mjs --print version                # 只打印单个字段（tag / version / notes）
 *
 * 退出码：0 = 全部一致；1 = 版本不一致或 RELEASE.md 不合法（发布流程据此失败关闭）。
 */

import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// 不依赖 import.meta.dirname（Node 20.11+）：CI 里这个脚本可能在没 setup-node 的
// job（release.yml 的 prepare）里跑，只能用 runner 预装的 node。
export const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))

const headingPattern = /^## v[0-9]+\.[0-9]+\.[0-9]+(?:\.[0-9]+)?(?:-[0-9A-Za-z.-]+)?(?:\s|$)/
// 版本号会进 R2 对象路径与文件名，这里把允许的字符钉死（与 headingPattern 等价的显式检查）。
const versionPattern = /^[0-9]+\.[0-9]+\.[0-9]+(?:\.[0-9]+)?(?:-[0-9A-Za-z.-]+)?$/

export class ReleaseMetadataError extends Error {}

/** 读 RELEASE.md 里最新的那条发布标题：{ tag, version, notes }。 */
export function readRelease(root = repoRoot) {
  const lines = readFileSync(join(root, 'RELEASE.md'), 'utf8').split(/\r?\n/)
  const start = lines.findIndex((line) => headingPattern.test(line))
  if (start === -1) {
    throw new ReleaseMetadataError('RELEASE.md 里找不到形如 `## v1.2.3` 或 `## v1.2.3.4` 的发布标题')
  }
  const tag = lines[start].replace(/^##\s+/, '').split(/\s/)[0]
  const version = tag.replace(/^v/, '')
  if (!versionPattern.test(version)) throw new ReleaseMetadataError(`版本号不合法（会污染 R2 路径与文件名）：${version}`)
  const end = lines.findIndex((line, index) => index > start && headingPattern.test(line))
  const notes = lines.slice(start + 1, end === -1 ? undefined : end).join('\n').trim()
  if (!notes) throw new ReleaseMetadataError(`RELEASE.md 中 ${tag} 的正文是空的（发布流程会直接失败）`)
  return { tag, version, notes: `${notes}\n` }
}

/** macOS 的两段版本号：短版本取前三段，构建版本把第四段折进第三段。 */
export function macosVersionFields(version) {
  const parts = version.split('-')[0].split('.').map(Number)
  if ((parts.length !== 3 && parts.length !== 4) || (parts.length === 4 && parts[3] >= 100)) {
    throw new ReleaseMetadataError('发布版本需要三段数字，或第四段小于 100 的四段版本')
  }
  const shortVersion = parts.slice(0, 3).join('.')
  const buildVersion = parts.length === 4 ? `${parts[0]}.${parts[1]}.${parts[2] * 100 + parts[3]}` : shortVersion
  return { parts, shortVersion, buildVersion }
}

/**
 * 校验各版本文件与 RELEASE.md 一致，返回不一致项的描述数组（空数组表示一致）。
 *
 * Electron 版：发行版本以根 package.json 的 version 为准（electron-builder 打包直接读它）。
 * renderer/package.json 是前端 workspace 包的版本，本身不参与发行；但渲染器的「关于」页
 * 曾直接 import 它，0.9.12 漏同步后显示成 0.9.11、更新检查据此误判「有新版」，所以这里一并
 * 校验，让版本漂移在出包前就失败（渲染器现在改读注入的 __EMULSION_VERSION__）。
 * backend-src/package.json 是 Go 后端的兜底元数据（构建脚本已改用 -ldflags 注入根版本），
 * 但它仍会被 //go:embed 进二进制、在没走构建脚本的本地构建里当版本用，所以一并校验，
 * 避免再一次出现「安装包 0.9.6、后端自报 0.9.3」的错位。
 * 原 wails 版还校验 build/config.yml、build/windows/info.json、build/darwin/Info.plist、
 * wails_tools.nsh，这些文件在 Electron 仓库里不存在，已移除。
 */
export function versionMismatches({ version, root = repoRoot }) {
  const readJson = (path) => JSON.parse(readFileSync(join(root, path), 'utf8'))
  const checks = [
    ['package.json', readJson('package.json').version],
    ['renderer/package.json', readJson('renderer/package.json').version],
    ['backend-src/package.json', readJson('backend-src/package.json').version],
  ]
  return checks
    .filter(([, actual, required = version]) => actual !== required)
    .map(([label, actual, required = version]) => `${label} (${actual ?? 'missing'}) must match release version metadata (${required})`)
}

/** 读 RELEASE.md + 校验各平台版本文件，任何不一致都抛 ReleaseMetadataError。 */
export function resolveRelease(root = repoRoot) {
  const release = readRelease(root)
  const mismatches = versionMismatches({ version: release.version, root })
  if (mismatches.length > 0) {
    throw new ReleaseMetadataError(
      [
        ...mismatches,
        'Update desktop versions and RELEASE.md so they agree before releasing.',
      ].join('\n'),
    )
  }
  return release
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
function main() {
  const argv = process.argv.slice(2)
  const flag = (name) => argv.includes(`--${name}`)
  const value = (name) => {
    const index = argv.indexOf(`--${name}`)
    return index === -1 ? undefined : argv[index + 1]
  }

  let release
  try {
    release = resolveRelease()
  } catch (error) {
    console.error(`✗ ${error.message}`)
    console.error('  改完版本文件再跑一次：node build/release-metadata.mjs')
    return 1
  }

  const notesPath = value('write-notes')
  if (notesPath) writeFileSync(resolve(notesPath), release.notes)

  // 给 shell 流程用（package-macos.sh 需要版本号拼资产名）：
  // 只打印一个字段，失败时的 ✗ 提示仍然走 stderr 与退出码。
  const printField = value('print')
  if (printField) {
    if (!(printField in release)) {
      console.error(`✗ --print 只支持 tag / version / notes，收到 ${printField}`)
      return 1
    }
    process.stdout.write(`${release[printField].trim()}\n`)
    return 0
  }

  if (flag('github-output')) {
    const output = process.env.GITHUB_OUTPUT
    if (!output) {
      console.error('✗ --github-output 需要设置 $GITHUB_OUTPUT（只在 GitHub Actions 步骤里可用）')
      return 1
    }
    appendFileSync(output, `TAG=${release.tag}\nVERSION=${release.version}\n`)
  }

  if (flag('json')) {
    console.log(JSON.stringify(release, null, 2))
  } else {
    console.log(`✓ 发布元数据一致：${release.tag}（版本 ${release.version}）`)
    if (notesPath) console.log(`  发行说明已写入 ${notesPath}`)
  }
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exit(main())
}
