import { layoutLibraryJustifiedRows, LIBRARY_TILE_GAP } from '../../components/ui/library/justified-layout'
import { layoutLibraryMasonryColumns } from '../../components/ui/library/masonry-layout'

export interface SelectionRect { left: number; top: number; width: number; height: number }

export function librarySelectionRects(ratios: number[], mode: 'crop' | 'fit' | 'masonry', width: number, tile: number): SelectionRect[] {
  const gap = LIBRARY_TILE_GAP
  const columns = Math.max(1, Math.floor(width / tile))
  const columnWidth = (width - (columns - 1) * gap) / columns
  if (mode === 'crop') return ratios.map((_, index) => ({
    left: (index % columns) * (columnWidth + gap), top: Math.floor(index / columns) * (Math.round(columnWidth) + gap),
    width: columnWidth, height: Math.round(columnWidth),
  }))
  const result: SelectionRect[] = []
  if (mode === 'masonry') {
    layoutLibraryMasonryColumns(ratios, { columnCount: columns, columnWidth }).forEach((column, index) => {
      for (const entry of column.entries) result[entry.index] = { left: index * (columnWidth + gap), top: entry.top, width: columnWidth, height: entry.height - gap }
    })
    return result
  }
  const rows = layoutLibraryJustifiedRows(ratios, { containerWidth: width, tile })
  rows.forEach((row, index) => {
    const values = ratios.slice(row.start, row.start + row.count)
    const bases = values.map(ratio => tile * ratio)
    const sum = bases.reduce((a, b) => a + b, 0)
    const available = width - (row.count - 1) * gap
    const extra = available - sum
    const weights = values.map(ratio => Math.round(ratio * 100))
    const totalWeight = weights.reduce((a, b) => a + b, 0) + (index === rows.length - 1 ? 100000 : 0)
    let left = 0
    values.forEach((_, offset) => {
      const itemWidth = extra >= 0 ? bases[offset] + extra * weights[offset] / totalWeight : available * bases[offset] / sum
      result[row.start + offset] = { left, top: index * (tile + gap), width: itemWidth, height: tile }
      left += itemWidth + gap
    })
  })
  return result
}

export function intersectsSelection(a: SelectionRect, b: SelectionRect) {
  return a.left < b.left + b.width && a.left + a.width > b.left && a.top < b.top + b.height && a.top + a.height > b.top
}

export function createMarqueeHitTest(ids: readonly string[], rects: readonly SelectionRect[], selectableIds: readonly string[] = ids) {
  const allowed = new Set(selectableIds)
  const entries = ids.map((id, index) => ({ id, index, rect: rects[index], maxBottom: 0 }))
    .filter((entry) => allowed.has(entry.id))
    .sort((a, b) => a.rect.top - b.rect.top)
  let bottom = -Infinity
  for (const entry of entries) entry.maxBottom = bottom = Math.max(bottom, entry.rect.top + entry.rect.height)
  return (rect: SelectionRect) => {
    let low = 0
    let high = entries.length
    while (low < high) {
      const mid = (low + high) >> 1
      if (entries[mid].maxBottom <= rect.top) low = mid + 1
      else high = mid
    }
    const hits: typeof entries = []
    for (let index = low; index < entries.length && entries[index].rect.top < rect.top + rect.height; index++) {
      if (intersectsSelection(entries[index].rect, rect)) hits.push(entries[index])
    }
    return hits.sort((a, b) => a.index - b.index).map((entry) => entry.id)
  }
}

export function combineMarqueeSelection(base: readonly string[], hits: readonly string[], mode: 'replace' | 'add' | 'toggle') {
  if (mode === 'replace') return [...hits]
  const result = new Set(base)
  for (const id of hits) {
    if (mode === 'toggle' && result.has(id)) result.delete(id)
    else result.add(id)
  }
  return [...result]
}
