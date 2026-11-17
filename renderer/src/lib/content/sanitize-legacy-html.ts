const ALLOWED_TAGS = new Set([
  'A', 'BLOCKQUOTE', 'BR', 'CODE', 'DEL', 'DIV', 'EM', 'H1', 'H2', 'H3', 'H4',
  'HR', 'IFRAME', 'IMG', 'LI', 'OL', 'P', 'PRE', 'SPAN', 'STRONG', 'U', 'UL',
])
const ALLOWED_ATTR = new Set([
  'alt', 'class', 'data-align', 'data-media-url', 'data-photo-id', 'data-provider',
  'data-type', 'height', 'href', 'loading', 'rel', 'src', 'target', 'title', 'width',
])

function safeUrl(value: string, allowRelative = true): boolean {
  const trimmed = value.trim()
  if (!trimmed) return false
  if (allowRelative && trimmed.startsWith('/')) return true
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

/** Legacy TipTap HTML is untrusted even inside the desktop preview surface. */
export function sanitizeLegacyHtml(html: string): string {
  const container = document.createElement('div')
  container.innerHTML = html

  const walk = (root: Element) => {
    for (const node of Array.from(root.children)) {
      if (!ALLOWED_TAGS.has(node.tagName)) {
        if (['SCRIPT', 'STYLE', 'SVG', 'OBJECT', 'TEMPLATE', 'FORM'].includes(node.tagName)) {
          node.remove()
        } else {
          while (node.firstChild) root.insertBefore(node.firstChild, node)
          node.remove()
        }
        continue
      }

      for (const attribute of Array.from(node.attributes)) {
        const name = attribute.name.toLowerCase()
        if (!ALLOWED_ATTR.has(name) || name.startsWith('on') || name === 'srcdoc' || name === 'style') {
          node.removeAttribute(attribute.name)
        }
      }
      if (node.hasAttribute('href') && !safeUrl(node.getAttribute('href') ?? '')) node.removeAttribute('href')
      if (node.hasAttribute('src') && !safeUrl(node.getAttribute('src') ?? '')) node.removeAttribute('src')
      if (node.tagName === 'IFRAME' && !/^https:\/\//i.test(node.getAttribute('src') ?? '')) node.remove()
      if (node.tagName === 'A') {
        node.setAttribute('target', '_blank')
        node.setAttribute('rel', 'noreferrer noopener')
      }
      if (node.isConnected) walk(node)
    }
  }

  walk(container)
  return container.innerHTML
}
