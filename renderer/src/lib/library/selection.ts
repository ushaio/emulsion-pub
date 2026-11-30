export interface LibrarySelectionIntent {
  toggle?: boolean
  range?: boolean
}

export function selectLibraryItem(
  orderedIds: readonly string[],
  selectedIds: readonly string[],
  anchorId: string | null,
  id: string,
  intent: LibrarySelectionIntent = {},
) {
  const index = orderedIds.indexOf(id)
  if (index < 0) return { selectedIds: [...selectedIds], anchorId }
  const anchorIndex = anchorId === null ? -1 : orderedIds.indexOf(anchorId)
  if (intent.range && anchorIndex >= 0) {
    const range = orderedIds.slice(Math.min(anchorIndex, index), Math.max(anchorIndex, index) + 1)
    return { selectedIds: intent.toggle ? [...new Set([...selectedIds, ...range])] : range, anchorId }
  }
  const next = intent.toggle
    ? selectedIds.includes(id) ? selectedIds.filter((selected) => selected !== id) : [...selectedIds, id]
    : [id]
  return { selectedIds: next, anchorId: id }
}
