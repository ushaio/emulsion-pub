#!/usr/bin/env node
/**
 * 自有下载通道更新清单（R2 里的 `releases/latest.json`）的构建与合并规则。
 *
 * 清单是**多个平台共用**的一份文件（客户端只认 `releases/latest.json` 一个地址），
 * 但**允许各平台版本不一致**：macOS 可以先发 0.9.4，而 Windows 还停在 0.9.2。
 *   1. 合并时按「平台槽位」（资产名里去掉版本号后的后缀，如 `windows-amd64-setup.exe` /
 *      `macos-arm64.dmg`）保留每个槽位的最新版本，跨版本也合并不丢别的平台；
 *   2. 客户端（services/updater.go）先按平台选中资产，再用**资产名里的版本**判断是否有更新，
 *      而不是用统一的 `tag_name`；
 *   3. `tag_name` 取「所有平台家族已到达的共同版本」（各平台最高版本取最小值）：这样按 tag 判断的
 *      老客户端不会被提前告知别的平台的新版本而陷入更新循环；新客户端按资产版本判断，不受影响。
 *
 * 清单与 GitHub Release 同形：`tag_name` / `html_url` / `published_at` / `body` / `assets`，
 * 每个资产 `digest` 必须是 `sha256:<hex>`（客户端拿不到校验值会拒绝下载）。
 */

// 资产名规则：emulsion-<version>-<platform...><ext>。版本可能带 -prerelease，
// 所以用已知平台段（-windows- / -macos- / -linux-）定位分隔，而不是正则贪婪匹配。
const PLATFORM_MARKERS = ['-windows-', '-macos-', '-linux-']

function splitAssetName(name) {
  const text = String(name || '')
  if (!text.startsWith('emulsion-')) return null
  const rest = text.slice('emulsion-'.length)
  for (const marker of PLATFORM_MARKERS) {
    const index = rest.indexOf(marker)
    if (index > 0) return { version: rest.slice(0, index), slot: rest.slice(index + 1) }
  }
  return null
}

/** 从资产名里取版本（取不到返回空串）。 */
export function assetNameVersion(name) {
  const parts = splitAssetName(name)
  return parts ? parts.version : ''
}

/** 从资产名里取「平台槽位」（去掉版本号后的部分）；不符合命名规则时退回整个名字。 */
export function assetSlot(name) {
  const parts = splitAssetName(name)
  return parts ? parts.slot : String(name || '')
}

/** 语义化版本比较：返回 -1 / 0 / 1。 */
export function compareAssetVersions(left, right) {
  const parse = (value) => {
    const core = String(value || '').replace(/^v/, '').split('-')[0]
    const parts = core.split('.').map((part) => Number.parseInt(part, 10) || 0)
    return [parts[0] || 0, parts[1] || 0, parts[2] || 0, parts[3] || 0]
  }
  const a = parse(left)
  const b = parse(right)
  for (let index = 0; index < 4; index += 1) {
    if (a[index] < b[index]) return -1
    if (a[index] > b[index]) return 1
  }
  return 0
}

/** 把本地文件变成一个清单资产记录，下载地址指向自有 CDN。 */
export function assetRecord({ name, version, publicBaseUrl, size, digest }) {
  const base = publicBaseUrl.replace(/\/+$/, '')
  return {
    name,
    browser_download_url: `${base}/releases/${version}/${encodeURIComponent(name)}`,
    size,
    digest: `sha256:${digest}`,
  }
}

/** 资产按名字排序，让清单 diff 稳定（与 CI 生成的清单一致）。 */
export function sortAssets(assets) {
  return [...assets].sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
}

/**
 * 按平台槽位合并：每个槽位只保留版本最高的资产；版本相同则以本次发布（local）为准。
 * 这样单平台发布会保留别的平台的最新资产，也不会因为反复发版让同一平台堆多个旧版本。
 */
export function mergeAssets(remoteAssets = [], localAssets = []) {
  const bySlot = new Map()
  const put = (asset, isLocal) => {
    if (!asset?.name) return
    const slot = assetSlot(asset.name)
    const existing = bySlot.get(slot)
    if (!existing) {
      bySlot.set(slot, asset)
      return
    }
    const compare = compareAssetVersions(assetNameVersion(asset.name), assetNameVersion(existing.name))
    if (compare > 0 || (compare === 0 && isLocal)) bySlot.set(slot, asset)
  }
  for (const asset of remoteAssets) put(asset, false)
  for (const asset of localAssets) put(asset, true)
  return sortAssets([...bySlot.values()])
}

/** 平台家族：windows / macos / linux；其余资产各自成族。 */
function platformFamily(slot) {
  if (slot.startsWith('windows-')) return 'windows'
  if (slot.startsWith('macos-')) return 'macos'
  if (slot.startsWith('linux-')) return 'linux'
  return `other:${slot}`
}

/**
 * 计算清单的 tag：每个平台家族取最高版本，再在所有家族里取最低的（共同版本）。
 * 只有 macOS 发版、Windows 还在旧版本时，tag 停在旧版本——老客户端（按 tag 判断）不会误报更新；
 * 新客户端按自身资产版本判断，照常能更到新版本。首次只有单平台时直接取该版本。
 */
function releaseTag(assets, fallback) {
  const byFamily = new Map()
  for (const asset of assets) {
    const version = assetNameVersion(asset.name)
    if (!version) continue
    const family = platformFamily(assetSlot(asset.name))
    const current = byFamily.get(family)
    if (!current || compareAssetVersions(version, current) > 0) byFamily.set(family, version)
  }
  if (byFamily.size === 0) return `v${fallback}`
  let common = null
  for (const version of byFamily.values()) {
    if (common === null || compareAssetVersions(version, common) < 0) common = version
  }
  return `v${common}`
}

/**
 * 决定这次要写进 latest.json 的内容。
 *
 * @param remote 远端现有清单（读不到就是 null / undefined）
 * @param local  { tag, version, notes, htmlUrl, assets }
 * @param options.forceReplace true 时忽略远端资产、按本次清单整体覆盖（--force-manifest）
 * @returns {{ ok: true, manifest: object, warnings: string[] }}
 *
 * 默认（--merge）**允许跨版本**：按平台槽位合并，保留各平台最新资产。
 * 只有在显式 --force-manifest 时才丢弃远端资产。
 */
export function planManifest(remote, local, { forceReplace = false, publishedAt = new Date().toISOString() } = {}) {
  const warnings = []
  const remoteTag = remote?.tag_name
  const remoteAssets = Array.isArray(remote?.assets) ? remote.assets : []

  let assets
  if (!remote || forceReplace) {
    assets = sortAssets(local.assets)
    if (forceReplace && remoteAssets.length > 0) {
      warnings.push(
        `--force-manifest：忽略远端 ${remoteTag ?? '(无 tag)'} 的 ${remoteAssets.length} 个资产，按本次清单覆盖。`,
      )
    }
  } else {
    assets = mergeAssets(remoteAssets, local.assets)
    if (remoteTag && remoteTag !== local.tag) {
      warnings.push(
        `远端 latest.json 停在 ${remoteTag}，按平台合并后保留各平台最新资产（共 ${assets.length} 个），tag 取最高版本。`,
      )
    }
  }

  const tag = releaseTag(assets, local.version)
  return {
    ok: true,
    warnings,
    manifest: {
      tag_name: tag,
      // 发行页地址沿用远端已写好的，避免每次发布来回改。
      html_url: remote?.html_url || local.htmlUrl,
      published_at: publishedAt,
      body: local.notes.trim(),
      assets,
    },
  }
}
