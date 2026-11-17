import type { ZineComposeProposal } from '@mo-gallery/ai-agent'
import { getProjectSpreadSize } from '@/lib/zine/layout/page-sizes'
import type { ImageSlot, Spread, ZineAsset, ZineProject } from '@/lib/zine/types'

export type QuickLayoutStyle = 'airy' | 'compact'

export interface QuickLayoutPlan {
  /** Applying a preview is valid only while its source document is unchanged. */
  source: ZineProject
  spreads: Spread[]
  changedSpreadIds: string[]
  filledCount: number
  addedSpreadCount: number
  placedCount: number
}

export function isUsableZineAsset(asset: ZineAsset) {
  return Number.isFinite(asset.width) && asset.width > 0
    && Number.isFinite(asset.height) && asset.height > 0
    && Boolean(asset.fullUrl || asset.previewUrl)
}

export function getUnusedZineAssets(project: ZineProject) {
  const used = new Set(project.spreads.flatMap((spread) => spread.slots.flatMap((slot) =>
    slot.kind === 'image' && slot.assetId ? [slot.assetId] : [])))
  return project.assets.filter((asset) => !used.has(asset.id) && isUsableZineAsset(asset))
}

function defaultTransform() {
  return { scale: 1, offsetX: 0, offsetY: 0, rotation: 0 }
}

function createPhotoSpread(assets: ZineAsset[], project: ZineProject, style: QuickLayoutStyle): Spread {
  const { pageW, pageH } = getProjectSpreadSize(project)
  const margin = Math.min(pageW, pageH) * (style === 'airy' ? 0.1 : 0.07)
  const gap = margin * 0.65
  // Keep the material order. Each page gets at most two photos; fit the
  // complete photo inside its cell instead of cropping to a fixed template.
  const leftCount = Math.ceil(assets.length / 2)
  const slots: ImageSlot[] = assets.map((asset, index) => {
    const page = index < leftCount ? 'left' : 'right'
    const count = page === 'left' ? leftCount : assets.length - leftCount
    const row = page === 'left' ? index : index - leftCount
    const cellW = pageW - margin * 2
    const cellH = (pageH - margin * 2 - gap * (count - 1)) / count
    const scale = Math.min(cellW / asset.width, cellH / asset.height)
    const w = asset.width * scale
    const h = asset.height * scale
    return {
      id: crypto.randomUUID(), kind: 'image', page,
      x: (page === 'right' ? pageW : 0) + margin + (cellW - w) / 2,
      y: margin + row * (cellH + gap) + (cellH - h) / 2,
      w, h, rotation: 0, zIndex: index + 1,
      assetId: asset.id, imageTransform: defaultTransform(),
    }
  })
  return { id: crypto.randomUUID(), role: 'content', templateId: `quick-${style}`, slots }
}

/** Local, non-destructive composition: fill empty frames, then append pages. */
export function buildQuickLayoutPlan(
  project: ZineProject,
  options: { assetIds: string[]; style: QuickLayoutStyle; appendPages: boolean },
): QuickLayoutPlan {
  const selected = new Set(options.assetIds)
  const remaining = getUnusedZineAssets(project).filter((asset) => selected.has(asset.id))
  const initialCount = remaining.length
  const changedSpreadIds: string[] = []
  let filledCount = 0
  const spreads = project.spreads.map((spread) => {
    let changed = false
    const assignments = new Map<string, ZineAsset>()
    const emptyFrames = spread.slots.filter((slot): slot is ImageSlot =>
      slot.kind === 'image' && !slot.assetId && !slot.locked
      && [slot.x, slot.y, slot.w, slot.h, slot.rotation].every(Number.isFinite) && slot.w > 0 && slot.h > 0)
      .sort((a, b) => a.page === b.page ? a.y - b.y || a.x - b.x : a.page === 'left' ? -1 : 1)
    for (const slot of emptyFrames) {
      if (!remaining.length) break
      // Log-ratio distance treats portrait and landscape symmetrically.
      // Stable ties keep the order chosen in the material tray.
      let best = 0
      let bestScore = Infinity
      remaining.forEach((asset, index) => {
        const score = Math.abs(Math.log((asset.width / asset.height) / (slot.w / slot.h)))
        if (score < bestScore) { best = index; bestScore = score }
      })
      assignments.set(slot.id, remaining.splice(best, 1)[0])
    }
    const slots = spread.slots.map((slot) => {
      const asset = assignments.get(slot.id)
      if (slot.kind !== 'image' || !asset) return slot
      changed = true
      filledCount += 1
      return { ...slot, assetId: asset.id, imageTransform: defaultTransform() }
    })
    if (!changed) return spread
    changedSpreadIds.push(spread.id)
    return { ...spread, slots }
  })
  let addedSpreadCount = 0
  if (options.appendPages) {
    const batchSize = options.style === 'airy' ? 2 : 4
    while (remaining.length) {
      const spread = createPhotoSpread(remaining.splice(0, batchSize), project, options.style)
      spreads.push(spread)
      changedSpreadIds.push(spread.id)
      addedSpreadCount += 1
    }
  }
  return { source: project, spreads, changedSpreadIds, filledCount, addedSpreadCount, placedCount: initialCount - remaining.length }
}

/** Agent ordering is authoritative: append photo-only spreads, never fill old frames. */
export function buildAgentLayoutPlan(project: ZineProject, proposal: ZineComposeProposal): QuickLayoutPlan {
  const available = new Map(getUnusedZineAssets(project).map((asset) => [asset.id, asset]))
  const seen = new Set<string>()
  const requireAsset = (id: string) => {
    const asset = available.get(id)
    if (!asset) throw new Error(`Unavailable or unknown asset: ${id}`)
    if (seen.has(id)) throw new Error(`Duplicate asset: ${id}`)
    seen.add(id)
    return asset
  }
  // Validate all references, including exclusions, before generating any pages.
  const sections = proposal.sections.map((section) => {
    if (section.style !== 'airy' && section.style !== 'compact') throw new Error('Invalid section style')
    return { style: section.style, assets: section.assetIds.map(requireAsset) }
  })
  proposal.excludedAssets.forEach(({ assetId }) => requireAsset(assetId))
  const added: Spread[] = []
  let placedCount = 0
  for (const section of sections) {
    const batchSize = section.style === 'airy' ? 2 : 4
    for (let start = 0; start < section.assets.length; start += batchSize) {
      const batch = section.assets.slice(start, start + batchSize)
      added.push(createPhotoSpread(batch, project, section.style))
      placedCount += batch.length
    }
  }
  return {
    source: project, spreads: [...project.spreads, ...added],
    changedSpreadIds: added.map((spread) => spread.id),
    filledCount: 0, addedSpreadCount: added.length, placedCount,
  }
}

export interface ZineFinishingItem {
  spreadId: string
  slotId: string
  kind: 'empty-image' | 'missing-image' | 'cover-title'
  locked: boolean
}

/** Lightweight editing hints; PDF export still performs its full preflight. */
export function getZineFinishingItems(project: ZineProject): ZineFinishingItem[] {
  const assets = new Map(project.assets.map((asset) => [asset.id, asset]))
  return project.spreads.flatMap((spread) => spread.slots.flatMap((slot): ZineFinishingItem[] => {
    const ref = { spreadId: spread.id, slotId: slot.id, locked: Boolean(slot.locked) }
    if (slot.kind === 'image') {
      if (!slot.assetId) return [{ ...ref, kind: 'empty-image' }]
      const asset = assets.get(slot.assetId)
      if (!asset || !isUsableZineAsset(asset)) return [{ ...ref, kind: 'missing-image' }]
    }
    if (spread.role === 'cover' && slot.kind === 'text' && slot.page === 'right' && !slot.content.trim()) {
      return [{ ...ref, kind: 'cover-title' }]
    }
    return []
  }))
}
