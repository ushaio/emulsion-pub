#!/usr/bin/env node
/**
 * 自有下载通道更新清单（R2 里的 `releases/latest.json`）的构建与合并规则。
 *
 * 为什么单独成模块：清单是**三个平台共用**的一份文件（客户端只认
 * `releases/latest.json` 一个地址），所以任何一次单平台发布都不能把别的平台的资产挤掉。
 * Windows 由 `.github/workflows/release.yml` 写清单，macOS 由
 * `.github/workflows/release-macos.yml` 调 `build/publish-r2.mjs --merge` 写清单，
 * 两边都必须遵守这里的合并规则，规则本身则由 `build/latest-manifest.test.mjs` 覆盖。
 *
 * 与 GitHub Release 的清单同形：`tag_name` / `html_url` / `published_at` / `body` / `assets`，
 * 其中每个资产的 `digest` 必须是 `sha256:<hex>` —— 桌面端拿不到校验值会直接拒绝下载
 * （见 services/updater.go）。
 */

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
 * 同版本合并：远端已有的资产原样保留，同名资产以本次发布的为准（例如重打同一个 dmg）。
 * 返回的是并集，绝不会因为只发 macOS 就把 Windows 的资产丢掉。
 */
export function mergeAssets(remoteAssets = [], localAssets = []) {
  const merged = new Map()
  for (const asset of remoteAssets) if (asset?.name) merged.set(asset.name, asset)
  for (const asset of localAssets) if (asset?.name) merged.set(asset.name, asset)
  return sortAssets([...merged.values()])
}

/**
 * 决定这次要写进 latest.json 的内容。
 *
 * @param remote 远端现有清单（读不到就是 null / undefined）
 * @param local  { tag, version, notes, htmlUrl, assets }
 * @returns {{ ok: true, manifest: object, warnings: string[] } | { ok: false, reason: string, warnings: string[] }}
 *
 * 跨版本时的策略是**失败关闭**：远端清单还停在别的 tag 说明本次是「跳过了主发布流程」
 * 或「版本号顺序不对」，直接覆盖会把另一平台的资产从清单里抹掉（客户端按平台后缀挑资产，
 * 抹掉就等于该平台收不到更新）。确认要覆盖必须显式 --force-manifest，此时远端资产不再并入。
 */
export function planManifest(remote, local, { allowVersionSwitch = false, publishedAt = new Date().toISOString() } = {}) {
  const warnings = []
  const remoteTag = remote?.tag_name
  const sameTag = Boolean(remoteTag) && remoteTag === local.tag
  const remoteAssetCount = Array.isArray(remote?.assets) ? remote.assets.length : 0

  if (remoteTag && !sameTag && !allowVersionSwitch) {
    return {
      ok: false,
      warnings,
      reason:
        `远端 latest.json 描述的是 ${remoteTag}，本次要发布 ${local.tag}` +
        '（这份清单三个平台共用，跨版本覆盖会把另一平台的资产挤掉）。\n' +
        '  先跑主发布流程 .github/workflows/release.yml，或加 --force-manifest 明确接受覆盖。',
    }
  }

  if (remoteTag && !sameTag) {
    warnings.push(
      `远端 latest.json 停在 ${remoteTag}（${remoteAssetCount} 个资产），按 --force-manifest 覆盖为 ${local.tag}：` +
        '这些资产不再出现在清单里。',
    )
  }

  const assets = sameTag ? mergeAssets(remote.assets, local.assets) : sortAssets(local.assets)
  if (sameTag) {
    const kept = mergeAssets(remote.assets, []).filter((asset) => !local.assets.some((local) => local.name === asset.name))
    if (kept.length > 0) {
      warnings.push(`保留远端同版本的 ${kept.length} 个资产：${kept.map((asset) => asset.name).join(', ')}`)
    }
  }

  return {
    ok: true,
    warnings,
    manifest: {
      tag_name: local.tag,
      // 同版本合并时保留远端写好的发行页地址（CI 与本地发布写的地址不同，不要来回改）。
      html_url: (sameTag && remote.html_url) || local.htmlUrl,
      published_at: publishedAt,
      body: local.notes.trim(),
      assets,
    },
  }
}
