#!/usr/bin/env node
/**
 * 自有下载通道更新清单（R2 里的 `releases/latest.json`）的构建、合并与校验规则。
 *
 * 清单是**多个平台共用**的一份文件（客户端只认 `releases/latest.json` 一个地址），
 * 但**各平台版本允许不一致**：macOS 可以先发 0.9.7，而 Windows 还停在 0.9.5。
 * 所以 schema_version 2 只把「版本」放在平台这一层，顶层不再有版本字段：
 *
 *   - `assets[]` 是**文件**：每个资产自带 `platform` / `arch` / `install_mode` / `version`，
 *     官网下载页与客户端按字段直接匹配，不用再从文件名里猜；
 *   - `releases{}` 是**平台（发布通道）**：每个平台一条 `version` / `published_at` / `notes`，
 *     谁发谁的版本，互不覆盖；
 *   - 顶层只有 `schema_version` / `html_url` / `generated_at`（清单写入时间）与两个数组/对象，
 *     不再写 `tag_name` / `published_at` / `body`——把全局版本写在外面只会误导读者。
 *
 * 合并规则：按「平台槽位」（资产名里去掉版本号后的后缀，如 `windows-amd64-setup.exe` /
 * `macos-arm64.dmg`）保留每个槽位的最新版本，跨版本合并也不丢别的平台；单平台发布不会
 * 把别的平台资产挤掉，也不会因为反复发版让同一平台堆多个旧版本。
 */
export const SCHEMA_VERSION = 2

// 资产名规则：emulsion-<version>-<platform...><ext>。版本可能带 -prerelease，
// 所以用已知平台段（-windows- / -macos- / -linux-）定位分隔，而不是正则贪婪匹配。
const PLATFORM_MARKERS = ['-windows-', '-macos-', '-linux-']
const PLATFORMS = ['windows', 'macos', 'linux']
const ARCHES = ['amd64', 'arm64', 'universal', '386', 'armv7l']
const INSTALL_MODES = ['installer', 'portable']
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

/** 版本号比较用的解析（保留 prerelease 原文，比较时只看核心数字）。 */
function versionCore(value) {
  return String(value || '')
    .replace(/^v/, '')
    .split('-')[0]
}

function normalizeVersion(value) {
  return String(value ?? '').trim().replace(/^v/, '')
}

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

/**
 * 把资产名拆成平台 / 架构 / 安装方式。
 *   emulsion-0.9.7-windows-amd64-setup.exe → windows / amd64 / installer
 *   emulsion-0.9.7-macos-arm64.dmg         → macos   / arm64 / installer
 *   emulsion-0.9.7-macos-universal.pkg     → macos   / universal / installer
 * 不符合命名规则时各字段为空串（清单里不参与平台划分）。
 */
export function describeAssetName(name) {
  const parts = splitAssetName(name)
  if (!parts) return { version: '', platform: '', arch: '', installMode: '', slot: String(name || '') }
  const slot = parts.slot
  const match = /^(windows|macos|linux)(?:-([A-Za-z0-9_]+))?(.*)$/.exec(slot)
  if (!match) return { version: parts.version, platform: '', arch: '', installMode: '', slot }
  return {
    version: parts.version,
    platform: match[1],
    arch: match[2] || '',
    installMode: installModeFromRest(match[3] || ''),
    slot,
  }
}

function installModeFromRest(rest) {
  const lower = String(rest || '').toLowerCase()
  if (lower === '.dmg' || lower === '.pkg' || /-(setup|installer)\.exe$/.test(lower)) return 'installer'
  if (lower === '.zip' || lower === '.appimage' || lower === '-portable.zip') return 'portable'
  return ''
}

/**
 * `--platform windows-amd64` 这样的发布参数 → 结构化平台/架构。
 * 默认按各平台的常见主产物补齐架构（windows-amd64 / macos-arm64 / linux-amd64）。
 */
export function parsePlatformSpec(value = 'windows-amd64') {
  const text = String(value || '').trim()
  const [platform, arch = ''] = text.split('-')
  if (!PLATFORMS.includes(platform)) {
    throw new Error(`未知平台 ${JSON.stringify(platform)}：只支持 ${PLATFORMS.join(' / ')}`)
  }
  const resolvedArch = arch || (platform === 'macos' ? 'arm64' : 'amd64')
  if (!ARCHES.includes(resolvedArch)) {
    throw new Error(`未知架构 ${JSON.stringify(resolvedArch)}：只支持 ${ARCHES.join(' / ')}`)
  }
  return { platform, arch: resolvedArch }
}

/** 语义化版本比较：返回 -1 / 0 / 1。 */
export function compareAssetVersions(left, right) {
  const parse = (value) => {
    const parts = versionCore(value)
      .split('.')
      .map((part) => Number.parseInt(part, 10) || 0)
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

/** 资产上的版本：优先用字段，其次从名字里取。 */
export function assetVersion(asset) {
  const field = normalizeVersion(asset?.version)
  if (field) return field
  return normalizeVersion(assetNameVersion(asset?.name))
}

/**
 * 统一资产记录形状（字段顺序固定，清单 diff 才稳定）。
 * 远端清单可能是 v1（只有 name/url/size/digest），这里按文件名补全平台字段——
 * 第一次合并时老资产会自动升级成新形状，不会因为缺字段让校验失败。
 */
export function normalizeAsset(asset) {
  const name = String(asset?.name || '')
  const described = describeAssetName(name)
  return {
    name,
    platform: asset?.platform || described.platform || '',
    arch: asset?.arch || described.arch || '',
    install_mode: asset?.install_mode || described.installMode || '',
    version: assetVersion(asset) || normalizeVersion(described.version),
    browser_download_url: String(asset?.browser_download_url || ''),
    size: Number(asset?.size) || 0,
    digest: String(asset?.digest || ''),
  }
}

/** 把本地文件变成一个清单资产记录，下载地址指向自有 CDN。 */
export function assetRecord({ name, version, publicBaseUrl, size, digest }) {
  const base = publicBaseUrl.replace(/\/+$/, '')
  const hex = String(digest || '').replace(/^sha256:/i, '')
  return normalizeAsset({
    name,
    version,
    browser_download_url: `${base}/releases/${version}/${encodeURIComponent(name)}`,
    size,
    digest: `sha256:${hex}`,
  })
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
    const normalized = normalizeAsset(asset)
    if (!normalized.name) return
    const slot = assetSlot(normalized.name)
    const existing = bySlot.get(slot)
    if (!existing) {
      bySlot.set(slot, normalized)
      return
    }
    const compare = compareAssetVersions(assetVersion(normalized), assetVersion(existing))
    if (compare > 0 || (compare === 0 && isLocal)) bySlot.set(slot, normalized)
  }
  for (const asset of remoteAssets) put(asset, false)
  for (const asset of localAssets) put(asset, true)
  return sortAssets([...bySlot.values()])
}

/** 平台家族：windows / macos / linux；其余资产各自成族。 */
function platformFamily(asset) {
  if (PLATFORMS.includes(asset?.platform)) return asset.platform
  const slot = assetSlot(asset?.name)
  if (slot.startsWith('windows-')) return 'windows'
  if (slot.startsWith('macos-')) return 'macos'
  if (slot.startsWith('linux-')) return 'linux'
  return `other:${slot}`
}

/**
 * 由资产列表重建 `releases`：每个平台一条，版本必须唯一。
 * 本次发布涉及的平台用本次的发布时间与说明；没动的平台沿用远端 lane 的信息。
 */
function buildReleases(assets, { remote, local, generatedAt }) {
  const groups = new Map()
  for (const asset of assets) {
    const platform = platformFamily(asset)
    if (platform.startsWith('other:')) {
      return { error: `无法从文件名判断平台：${asset.name}（应为 emulsion-<版本>-windows|macos|linux-...）` }
    }
    if (!asset.platform || !asset.arch) {
      return { error: `资产 ${asset.name} 的平台/架构无法识别，清单无法按平台划分` }
    }
    const version = assetVersion(asset)
    if (!VERSION_RE.test(version)) {
      return { error: `资产 ${asset.name} 的版本 ${JSON.stringify(version)} 不是合法版本号` }
    }
    if (!groups.has(platform)) groups.set(platform, [])
    groups.get(platform).push({ asset, version })
  }

  const localVersion = normalizeVersion(local?.version)
  const releases = {}
  for (const [platform, group] of [...groups.entries()].sort((a, b) => PLATFORMS.indexOf(a[0]) - PLATFORMS.indexOf(b[0]))) {
    const versions = new Set(group.map((entry) => entry.version))
    if (versions.size > 1) {
      return {
        error:
          `平台 ${platform} 的资产版本不一致（${[...versions].join(' / ')}）：` +
          '同一平台一次只能发布一个版本，请先确认这次的产物，或用 --force-manifest 显式覆盖清单',
      }
    }
    const version = [...versions][0]
    const touched = localVersion !== '' && version === localVersion
    const remoteLane = remote?.releases?.[platform]
    const laneMatches = remoteLane && normalizeVersion(remoteLane.version) === version
    // 本次发布碰到的平台用这次的说明与时间；没动的平台沿用远端 lane 的信息。
    // 远端还是 v1 清单时没有 lane，只能退回它的 body / published_at（一次性迁移，之后不再写这两个字段）。
    const remoteNotes = laneMatches ? remoteLane.notes : remote?.body
    const notes = touched
      ? String(local?.notes || '').trim()
      : String(remoteNotes ?? local?.notes ?? '').trim()
    const lanePublishedAt = touched
      ? generatedAt
      : (laneMatches && remoteLane.published_at) || remote?.published_at || generatedAt
    releases[platform] = { version, published_at: lanePublishedAt, notes }
  }
  return { releases }
}

/**
 * 校验一份清单是否自洽：客户端与官网都依赖这些不变量，所以问题必须在发布侧暴露，
 * 而不是等用户点「检查更新」时才失败。
 */
export function validateManifest(manifest) {
  const errors = []
  const laneNames = PLATFORMS.filter((platform) => manifest?.releases?.[platform])
  const assets = Array.isArray(manifest?.assets) ? manifest.assets : []

  if (manifest?.schema_version !== SCHEMA_VERSION) {
    errors.push(`schema_version 应为 ${SCHEMA_VERSION}，实际 ${JSON.stringify(manifest?.schema_version)}`)
  }
  if (!/^https:\/\//.test(String(manifest?.html_url || ''))) errors.push('html_url 必须是 HTTPS 地址')
  for (const legacy of ['tag_name', 'published_at', 'body']) {
    if (legacy in (manifest ?? {})) errors.push(`顶层不应再有 ${legacy}：版本 / 时间 / 说明都属于 releases.<platform>`)
  }
  if (assets.length === 0) errors.push('assets 不能为空')
  if (laneNames.length === 0) errors.push('releases 至少要有一个平台')

  const seenNames = new Set()
  for (const asset of assets) {
    if (seenNames.has(asset.name)) errors.push(`资产名重复：${asset.name}`)
    seenNames.add(asset.name)
    if (!PLATFORMS.includes(asset.platform)) errors.push(`资产 ${asset.name} 的 platform 无效：${JSON.stringify(asset.platform)}`)
    if (!ARCHES.includes(asset.arch)) errors.push(`资产 ${asset.name} 的 arch 无效：${JSON.stringify(asset.arch)}`)
    if (!INSTALL_MODES.includes(asset.install_mode)) {
      errors.push(`资产 ${asset.name} 的 install_mode 无效：${JSON.stringify(asset.install_mode)}`)
    }
    if (!VERSION_RE.test(String(asset.version || ''))) errors.push(`资产 ${asset.name} 的 version 无效：${JSON.stringify(asset.version)}`)
    if (!/^https:\/\//.test(String(asset.browser_download_url || ''))) errors.push(`资产 ${asset.name} 的下载地址必须是 HTTPS`)
    if (!(asset.size > 0)) errors.push(`资产 ${asset.name} 的 size 缺失`)
    if (!/^sha256:[0-9a-f]{64}$/.test(String(asset.digest || ''))) errors.push(`资产 ${asset.name} 的 digest 必须是 sha256:<64 位小写十六进制>`)
    if (!manifest?.releases?.[asset.platform]) errors.push(`资产 ${asset.name} 的平台 ${asset.platform} 没有对应的 releases.${asset.platform}`)

    // 字段与文件名必须是同一件事：官网与客户端都会用字段匹配，名字只是给人看的。
    const described = describeAssetName(asset.name)
    if (described.platform && described.platform !== asset.platform) {
      errors.push(`资产 ${asset.name} 的 platform 字段与文件名不一致（${asset.platform} vs ${described.platform}）`)
    }
    if (described.arch && described.arch !== asset.arch) {
      errors.push(`资产 ${asset.name} 的 arch 字段与文件名不一致（${asset.arch} vs ${described.arch}）`)
    }
    if (described.installMode && described.installMode !== asset.install_mode) {
      errors.push(`资产 ${asset.name} 的 install_mode 字段与文件名不一致（${asset.install_mode} vs ${described.installMode}）`)
    }
    if (described.version && normalizeVersion(described.version) !== normalizeVersion(asset.version)) {
      errors.push(`资产 ${asset.name} 的 version 字段与文件名不一致（${asset.version} vs ${described.version}）`)
    }
  }

  for (const platform of laneNames) {
    const lane = manifest.releases[platform]
    if (!VERSION_RE.test(String(lane?.version || ''))) errors.push(`releases.${platform}.version 无效：${JSON.stringify(lane?.version)}`)
    if (Number.isNaN(Date.parse(String(lane?.published_at || '')))) errors.push(`releases.${platform}.published_at 不是合法时间`)
    if (typeof lane?.notes !== 'string') errors.push(`releases.${platform}.notes 必须是字符串`)
    const laneAssets = assets.filter((asset) => asset.platform === platform)
    if (laneAssets.length === 0) errors.push(`releases.${platform} 没有任何资产`)
    for (const asset of laneAssets) {
      if (normalizeVersion(asset.version) !== normalizeVersion(lane.version)) {
        errors.push(`资产 ${asset.name} 的版本 ${asset.version} 与 releases.${platform}.version ${lane.version} 不一致`)
      }
    }
  }

  if (Number.isNaN(Date.parse(String(manifest?.generated_at || '')))) errors.push('generated_at 不是合法时间')

  return { ok: errors.length === 0, errors }
}

/**
 * 决定这次要写进 latest.json 的内容。
 *
 * @param remote 远端现有清单（读不到就是 null / undefined；v1 老形状也能读）
 * @param local  { tag, version, notes, htmlUrl, assets }
 * @param options.forceReplace true 时忽略远端资产、按本次清单整体覆盖（--force-manifest）
 * @returns {{ ok: true, manifest: object, warnings: string[] } | { ok: false, reason: string }}
 *
 * 默认（--merge）**允许跨版本**：按平台槽位合并，保留各平台最新资产。
 * 只有显式 --force-manifest 时才丢弃远端资产。
 */
export function planManifest(remote, local, { forceReplace = false, generatedAt = new Date().toISOString() } = {}) {
  const warnings = []
  const remoteAssets = Array.isArray(remote?.assets) ? remote.assets : []

  let assets
  if (!remote || forceReplace) {
    assets = sortAssets(local.assets.map(normalizeAsset))
    if (forceReplace && remoteAssets.length > 0) {
      warnings.push(`--force-manifest：忽略远端的 ${remoteAssets.length} 个资产，按本次清单覆盖。`)
    }
  } else {
    assets = mergeAssets(remoteAssets, local.assets)
    if (remote.schema_version !== SCHEMA_VERSION) {
      warnings.push(
        '远端清单是 v1 形状（没有 releases），本次合并后按平台重写为 v2：' +
          '旧资产已按文件名补全 platform / arch / install_mode / version。',
      )
    }
  }

  const built = buildReleases(assets, { remote, local, generatedAt })
  if (built.error) return { ok: false, reason: built.error }

  const manifest = {
    schema_version: SCHEMA_VERSION,
    // 发行页地址沿用远端已写好的，避免每次发布来回改。
    html_url: remote?.html_url || local.htmlUrl,
    // 清单写入时间（不是某个平台的发版时间；各平台的发布时间在 releases.<platform> 里）。
    generated_at: generatedAt,
    releases: built.releases,
    assets,
  }

  const check = validateManifest(manifest)
  if (!check.ok) return { ok: false, reason: `清单校验失败：${check.errors.join('；')}` }

  return { ok: true, warnings, manifest }
}
