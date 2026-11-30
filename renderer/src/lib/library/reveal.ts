export function nearestLibraryScrollTop(scrollTop: number, viewportHeight: number, top: number, height: number, insetTop = 0) {
  const visibleTop = scrollTop + insetTop
  const bottom = top + height
  const visibleBottom = scrollTop + viewportHeight
  if (top >= visibleTop && bottom <= visibleBottom) return scrollTop
  if (height > viewportHeight - insetTop) {
    if (top <= visibleTop && bottom >= visibleBottom) return scrollTop
    return Math.max(0, top - insetTop)
  }
  return Math.max(0, top < visibleTop ? top - insetTop : bottom - viewportHeight)
}
