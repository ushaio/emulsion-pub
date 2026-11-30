import type { KeyboardEvent, MouseEvent } from 'react'

export function clearLibrarySelectionOnBackground(event: MouseEvent<HTMLElement>, clear: () => void) {
  const target = event.target as HTMLElement
  if (event.ctrlKey || event.metaKey || event.shiftKey || !event.currentTarget.contains(target)) return
  if (target.closest('button, a, input, [role="button"], [data-slot="scroll-area-scrollbar"], [data-local-library-count-bar]')) return
  clear()
}

export function handleLibrarySelectionKey(event: KeyboardEvent<HTMLElement>, selectAll: () => void, clear: () => void) {
  const target = event.target as HTMLElement
  if (event.defaultPrevented || event.altKey || !event.currentTarget.contains(target)) return
  if (target.closest('input, textarea, select, [contenteditable="true"]')) return
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
    event.preventDefault()
    event.stopPropagation()
    selectAll()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    clear()
  }
}
