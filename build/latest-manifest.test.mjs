#!/usr/bin/env node
/**
 * latest.json 的构建、合并与校验规则（build/latest-manifest.mjs）的直接用例。
 *
 * 清单是多个平台共用的一份，允许平台版本不一致：
 *   - assets 是文件，自带 platform / arch / install_mode / version；
 *   - releases 按平台挂版本 / 发布时间 / 说明；
 *   - 顶层 tag_name / published_at / body 是给老客户端的兼容层；
 *   - 单平台发布不丢别的平台资产，只有 --force-manifest 才整体覆盖。
 *
 * 跑法：node build/latest-manifest.test.mjs
 */

import assert from 'node:assert/strict'

import {
  assetNameVersion,
  assetRecord,
  assetSlot,
  assetVersion,
  compareAssetVersions,
  describeAssetName,
  mergeAssets,
  parsePlatformSpec,
  planManifest,
  sortAssets,
  validateManifest,
} from './latest-manifest.mjs'

const digestA = `sha256:${'a'.repeat(64)}`
const digestB = `sha256:${'b'.repeat(64)}`
const digestC = `sha256:${'c'.repeat(64)}`
const digestD = `sha256:${'d'.repeat(64)}`

// v1 形状的远端资产（没有结构化字段）：合并时要自动补全，不能因为缺字段让校验失败。
const windows = {
  name: 'emulsion-0.8.6-windows-amd64-setup.exe',
  browser_download_url: 'https://mo-dl.shaio.top/releases/0.8.6/emulsion-0.8.6-windows-amd64-setup.exe',
  size: 118,
  digest: digestA,
}
const dmg = {
  name: 'emulsion-0.8.6-macos-arm64.dmg',
  browser_download_url: 'https://mo-dl.shaio.top/releases/0.8.6/emulsion-0.8.6-macos-arm64.dmg',
  size: 90,
  digest: digestB,
}
const pkg = {
  name: 'emulsion-0.8.6-macos-arm64.pkg',
  browser_download_url: 'https://mo-dl.shaio.top/releases/0.8.6/emulsion-0.8.6-macos-arm64.pkg',
  size: 91,
  digest: digestC,
}

// 资产地址与校验值：digest 统一成 sha256:<64 位小写十六进制>。
assert.deepEqual(assetRecord({ name: dmg.name, version: '0.8.6', publicBaseUrl: 'https://mo-dl.shaio.top/', size: 90, digest: 'b'.repeat(64) }), {
  name: dmg.name,
  platform: 'macos',
  arch: 'arm64',
  install_mode: 'installer',
  version: '0.8.6',
  browser_download_url: `https://mo-dl.shaio.top/releases/0.8.6/${dmg.name}`,
  size: 90,
  digest: digestB,
})

// 名称解析：版本 / 平台槽位 / 结构化字段。
assert.equal(assetNameVersion(dmg.name), '0.8.6')
assert.equal(assetSlot(dmg.name), 'macos-arm64.dmg')
assert.equal(assetNameVersion('emulsion-0.9.4-beta.1-macos-arm64.dmg'), '0.9.4-beta.1')
assert.equal(assetSlot('emulsion-0.9.4-beta.1-macos-arm64.dmg'), 'macos-arm64.dmg')
assert.deepEqual(describeAssetName('emulsion-0.9.7-windows-amd64-setup.exe'), {
  version: '0.9.7', platform: 'windows', arch: 'amd64', installMode: 'installer', slot: 'windows-amd64-setup.exe',
})
assert.equal(describeAssetName('emulsion-0.9.7-macos-universal.dmg').arch, 'universal')
assert.equal(describeAssetName('emulsion-0.9.7-linux-amd64.AppImage').installMode, 'portable')
assert.equal(describeAssetName('emulsion-0.9.7-linux-amd64.AppImage').platform, 'linux')
assert.equal(describeAssetName('random-file.zip').platform, '')
assert.equal(compareAssetVersions('0.10.0', '0.9.4'), 1)
assert.equal(compareAssetVersions('0.9.4', '0.9.4'), 0)
assert.deepEqual(parsePlatformSpec('macos-arm64'), { platform: 'macos', arch: 'arm64' })
assert.deepEqual(parsePlatformSpec('windows-amd64'), { platform: 'windows', arch: 'amd64' })
assert.throws(() => parsePlatformSpec('darwin-arm64'), /未知平台/)

assert.deepEqual(
  sortAssets([pkg, windows, dmg]).map((asset) => asset.name),
  [windows.name, dmg.name, pkg.name].sort(),
  '资产按名字排序，清单 diff 才稳定',
)

// 同版本合并：远端别的平台资产必须留下，同名资产以本地为准；v1 远端资产自动补全字段。
assert.deepEqual(
  mergeAssets([windows, dmg], [{ ...windows, size: 200, digest: digestD }, pkg]).map(
    (asset) => [asset.name, asset.digest, asset.platform, asset.arch, asset.install_mode, asset.version],
  ),
  [
    [windows.name, digestD, 'windows', 'amd64', 'installer', '0.8.6'],
    [dmg.name, digestB, 'macos', 'arm64', 'installer', '0.8.6'],
    [pkg.name, digestC, 'macos', 'arm64', 'installer', '0.8.6'],
  ].sort((left, right) => (left[0] < right[0] ? -1 : 1)),
)

// 跨平台版本不一致：远端 Windows 0.8.6 + 本次 macOS 0.9.4，两个都要保留。
const macNew = {
  name: 'emulsion-0.9.4-macos-arm64.dmg',
  browser_download_url: 'https://mo-dl.shaio.top/releases/0.9.4/emulsion-0.9.4-macos-arm64.dmg',
  size: 95,
  digest: digestD,
}
assert.deepEqual(
  mergeAssets([windows], [assetRecord({ name: macNew.name, version: '0.9.4', publicBaseUrl: 'https://mo-dl.shaio.top', size: 95, digest: 'd'.repeat(64) })]).map((asset) => asset.name),
  [windows.name, macNew.name].sort(),
)
assert.equal(assetVersion(mergeAssets([windows], [])[0]), '0.8.6')

// 同一平台槽位的不同版本：只保留最高版本。
assert.deepEqual(
  mergeAssets([windows], [{ ...windows, name: 'emulsion-0.9.4-windows-amd64-setup.exe' }]).map((asset) => asset.name),
  ['emulsion-0.9.4-windows-amd64-setup.exe'],
)

const generatedAt = '2026-01-01T00:00:00.000Z'
const localNew = {
  tag: 'v0.9.4',
  version: '0.9.4',
  notes: '## v0.9.4\n新版本\n',
  htmlUrl: 'https://mo.shaio.top/download',
  assets: [assetRecord({ name: macNew.name, version: '0.9.4', publicBaseUrl: 'https://mo-dl.shaio.top', size: 95, digest: 'd'.repeat(64) })],
}

// 首次发布（远端没有清单）：直接写本地资产，版本/时间/说明进 releases.macos。
const fresh = planManifest(null, localNew, { generatedAt })
assert.equal(fresh.ok, true)
assert.equal(fresh.manifest.schema_version, 2)
assert.equal(fresh.manifest.generated_at, generatedAt)
assert.deepEqual(fresh.manifest.assets.map((asset) => asset.name), [macNew.name])
assert.deepEqual(fresh.manifest.releases.macos, { version: '0.9.4', published_at: generatedAt, notes: '## v0.9.4\n新版本' })
assert.deepEqual(Object.keys(fresh.manifest), ['schema_version', 'html_url', 'generated_at', 'releases', 'assets'], '顶层只有结构性字段，没有全局版本')
assert.equal(validateManifest(fresh.manifest).ok, true)

// 跨版本合并（远端 Windows 0.8.6，v1 形状）：保留双方资产；两个平台各自一条 lane，
// 谁都没有被对方的版本覆盖。v1 远端的说明/时间只在迁移时作为没动平台的兜底来源。
const cross = planManifest(
  { tag_name: 'v0.8.6', html_url: 'https://mo.shaio.top/download', published_at: '2025-12-01T00:00:00.000Z', body: '## v0.8.6\n旧说明', assets: [windows] },
  localNew,
  { generatedAt },
)
assert.equal(cross.ok, true)
assert.deepEqual(cross.manifest.assets.map((asset) => asset.name), [windows.name, macNew.name].sort())
assert.deepEqual(cross.manifest.releases.windows, {
  version: '0.8.6',
  published_at: '2025-12-01T00:00:00.000Z',
  notes: '## v0.8.6\n旧说明',
}, '没动的平台沿用远端 lane 的发布时间与说明')
assert.deepEqual(cross.manifest.releases.macos, { version: '0.9.4', published_at: generatedAt, notes: '## v0.9.4\n新版本' })
assert.equal(cross.manifest.tag_name, undefined, '顶层不再有全局版本')
assert.equal(cross.manifest.published_at, undefined)
assert.equal(cross.manifest.body, undefined)
assert.equal(validateManifest(cross.manifest).ok, true)

// 老清单（v1）的资产被合并进来后也带上了结构化字段，官网和客户端不用区分两代清单。
for (const asset of cross.manifest.assets) {
  assert.ok(asset.platform && asset.arch && asset.install_mode && asset.version, `${asset.name} 缺结构化字段`)
}

// --force-manifest：忽略远端资产，只写本次清单。
const forced = planManifest(
  { tag_name: 'v0.8.6', html_url: 'https://mo.shaio.top/download', assets: [windows] },
  localNew,
  { forceReplace: true, generatedAt },
)
assert.equal(forced.ok, true)
assert.deepEqual(forced.manifest.assets.map((asset) => asset.name), [macNew.name])
assert.deepEqual(Object.keys(forced.manifest.releases), ['macos'])

// 同一平台两个版本混在一起：必须失败关闭，不能写出自相矛盾的清单。
const mixed = planManifest(null, {
  ...localNew,
  assets: [
    ...localNew.assets,
    assetRecord({ name: 'emulsion-0.9.3-macos-arm64.dmg', version: '0.9.3', publicBaseUrl: 'https://mo-dl.shaio.top', size: 1, digest: 'c'.repeat(64) }),
  ],
}, { generatedAt })
assert.equal(mixed.ok, false)
assert.match(mixed.reason, /平台 macos 的资产版本不一致/)

// 字段与文件名不一致（手改清单/拼错参数）同样要拦下。
const inconsistent = {
  ...fresh.manifest,
  assets: [{ ...fresh.manifest.assets[0], arch: 'amd64' }],
}
const check = validateManifest(inconsistent)
assert.equal(check.ok, false)
assert.match(check.errors.join(), /arch 字段与文件名不一致/)

// digest 截断、缺 size 这类会让客户端下载校验失败的问题，发布时就报出来。
const badDigest = validateManifest({
  ...fresh.manifest,
  assets: [{ ...fresh.manifest.assets[0], digest: 'sha256:abc' }],
})
assert.equal(badDigest.ok, false)
assert.match(badDigest.errors.join(), /digest/)

console.log('latest-manifest.test.mjs: all assertions passed')
