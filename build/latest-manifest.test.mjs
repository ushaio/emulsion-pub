#!/usr/bin/env node
/**
 * latest.json 的构建与合并规则（build/latest-manifest.mjs）的直接用例。
 *
 * 清单是多个平台共用的一份，允许平台版本不一致：
 *   - 按平台槽位保留最新版本；
 *   - 单平台发布不丢别的平台资产；
 *   - 只有 --force-manifest 才整体覆盖。
 *
 * 跑法：node build/latest-manifest.test.mjs
 */

import assert from 'node:assert/strict'

import { assetNameVersion, assetRecord, assetSlot, compareAssetVersions, mergeAssets, planManifest, sortAssets } from './latest-manifest.mjs'

const windows = {
  name: 'emulsion-0.8.6-windows-amd64-setup.exe',
  browser_download_url: 'https://mo-dl.shaio.top/releases/0.8.6/emulsion-0.8.6-windows-amd64-setup.exe',
  size: 118,
  digest: 'sha256:aaa',
}
const dmg = {
  name: 'emulsion-0.8.6-macos-arm64.dmg',
  browser_download_url: 'https://mo-dl.shaio.top/releases/0.8.6/emulsion-0.8.6-macos-arm64.dmg',
  size: 90,
  digest: 'sha256:bbb',
}
const pkg = {
  name: 'emulsion-0.8.6-macos-arm64.pkg',
  browser_download_url: 'https://mo-dl.shaio.top/releases/0.8.6/emulsion-0.8.6-macos-arm64.pkg',
  size: 91,
  digest: 'sha256:ccc',
}

// 资产地址与校验值：digest 必须是 sha256:<hex>，客户端只认这个形状。
assert.deepEqual(assetRecord({ name: dmg.name, version: '0.8.6', publicBaseUrl: 'https://mo-dl.shaio.top/', size: 90, digest: 'bbb' }), {
  ...dmg,
  browser_download_url: `https://mo-dl.shaio.top/releases/0.8.6/${dmg.name}`,
})

// 名称解析：版本 / 平台槽位。
assert.equal(assetNameVersion(dmg.name), '0.8.6')
assert.equal(assetSlot(dmg.name), 'macos-arm64.dmg')
assert.equal(assetNameVersion('emulsion-0.9.4-beta.1-macos-arm64.dmg'), '0.9.4-beta.1')
assert.equal(assetSlot('emulsion-0.9.4-beta.1-macos-arm64.dmg'), 'macos-arm64.dmg')
assert.equal(compareAssetVersions('0.10.0', '0.9.4'), 1)
assert.equal(compareAssetVersions('0.9.4', '0.9.4'), 0)

assert.deepEqual(
  sortAssets([pkg, windows, dmg]).map((asset) => asset.name),
  [windows.name, dmg.name, pkg.name].sort(),
  '资产按名字排序，清单 diff 才稳定',
)

// 同版本合并：远端 Windows 资产必须留下，同名资产以本地为准。
assert.deepEqual(
  mergeAssets([windows, dmg], [{ ...windows, size: 200, digest: 'sha256:new', browser_download_url: 'https://example.test/w.exe' }, pkg]).map(
    (asset) => [asset.name, asset.digest],
  ),
  [
    [windows.name, 'sha256:new'],
    [dmg.name, 'sha256:bbb'],
    [pkg.name, 'sha256:ccc'],
  ].sort((left, right) => (left[0] < right[0] ? -1 : 1)),
)

// 跨平台版本不一致：远端 Windows 0.8.6 + 本次 macOS 0.9.4，两个都要保留。
const macNew = {
  name: 'emulsion-0.9.4-macos-arm64.dmg',
  browser_download_url: 'https://mo-dl.shaio.top/releases/0.9.4/emulsion-0.9.4-macos-arm64.dmg',
  size: 95,
  digest: 'sha256:ddd',
}
assert.deepEqual(
  mergeAssets([windows], [macNew]).map((asset) => asset.name),
  [windows.name, macNew.name].sort(),
)

// 同一平台槽位的不同版本：只保留最高版本。
assert.deepEqual(
  mergeAssets([windows], [{ ...windows, name: 'emulsion-0.9.4-windows-amd64-setup.exe' }]).map((asset) => asset.name),
  ['emulsion-0.9.4-windows-amd64-setup.exe'],
)

const localNew = { tag: 'v0.9.4', version: '0.9.4', notes: '## v0.9.4\n新版本\n', htmlUrl: 'https://mo.shaio.top/download', assets: [macNew] }

// 首次发布（远端没有清单）：直接写本地资产。
const fresh = planManifest(null, localNew, { publishedAt: '2026-01-01T00:00:00.000Z' })
assert.equal(fresh.ok, true)
assert.deepEqual(fresh.manifest.assets.map((a) => a.name), [macNew.name])
assert.equal(fresh.manifest.tag_name, 'v0.9.4')

// 跨版本合并（远端 Windows 0.8.6）：不再失败，保留双方资产；tag 取各平台共同版本（仍是 0.8.6），
// 避免按 tag 判断的老客户端被提前告知 0.9.4。
const cross = planManifest(
  { tag_name: 'v0.8.6', html_url: 'https://mo.shaio.top/download', assets: [windows] },
  localNew,
  { publishedAt: '2026-01-01T00:00:00.000Z' },
)
assert.equal(cross.ok, true)
assert.deepEqual(cross.manifest.assets.map((a) => a.name), [windows.name, macNew.name].sort())
assert.equal(cross.manifest.tag_name, 'v0.8.6')
assert.equal(cross.manifest.body, '## v0.9.4\n新版本')

// --force-manifest：忽略远端资产，只写本次清单。
const forced = planManifest(
  { tag_name: 'v0.8.6', html_url: 'https://mo.shaio.top/download', assets: [windows] },
  localNew,
  { forceReplace: true, publishedAt: '2026-01-01T00:00:00.000Z' },
)
assert.equal(forced.ok, true)
assert.deepEqual(forced.manifest.assets.map((a) => a.name), [macNew.name])

console.log('latest-manifest.test.mjs: all assertions passed')
