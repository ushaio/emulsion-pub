import { defaultSchema } from '../model/schema.ts'
import type { Schema } from '../model/schema.ts'
import type { MoNode } from '../model/types.ts'

/** 文本转义：只在文本内容里需要，属性值走 escapeAttr。 */
export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function escapeAttr(value: string): string {
  return escapeHtml(value).replaceAll("'", '&#39;')
}

/** Milkdown 字体 token → CSS font-family（与 packages/milkdown/src/text-style.ts 一致）。 */
const FONT_TOKEN_CSS: Record<string, string> = {
  sans: 'ui-sans-serif, system-ui, sans-serif',
  song: '"SimSun", "STSong", "Songti SC", "Noto Serif SC", serif',
  hei: '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif',
  pingfang: '"PingFang SC", "PingFang TC", "Hiragino Sans GB", sans-serif',
  kai: '"KaiTi", "STKaiti", "Kaiti SC", serif',
  mono: 'ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, monospace',
  optima: '"Optima", "Optima-Regular", "PingFang TC", "Helvetica Neue", sans-serif',
}

function styleFromTextStyle(attrs: Record<string, unknown> | undefined): string {
  if (!attrs) return ''
  const parts: string[] = []
  if (attrs.fontFamily) {
    const family = String(attrs.fontFamily)
    parts.push(`font-family:${FONT_TOKEN_CSS[family] ?? family}`)
  }
  if (attrs.fontSize) parts.push(`font-size:${typeof attrs.fontSize === 'number' ? `${attrs.fontSize}px` : String(attrs.fontSize)}`)
  if (attrs.color) parts.push(`color:${String(attrs.color)}`)
  if (attrs.backgroundColor) parts.push(`background-color:${String(attrs.backgroundColor)}`)
  return parts.join(';')
}

function renderText(node: MoNode): string {
  let out = escapeHtml(node.text ?? '')
  for (const mark of node.marks ?? []) {
    switch (mark.type) {
      case 'bold':
        out = `<strong>${out}</strong>`
        break
      case 'italic':
        out = `<em>${out}</em>`
        break
      case 'underline':
        out = `<u>${out}</u>`
        break
      case 'strike':
        out = `<s>${out}</s>`
        break
      case 'code':
        out = `<code>${out}</code>`
        break
      case 'link': {
        const href = String(mark.attrs?.href ?? '')
        const title = mark.attrs?.title ? ` title="${escapeAttr(String(mark.attrs.title))}"` : ''
        out = `<a href="${escapeAttr(href)}"${title} target="_blank" rel="noopener noreferrer">${out}</a>`
        break
      }
      case 'textStyle': {
        const style = styleFromTextStyle(mark.attrs)
        if (style) out = `<span style="${escapeAttr(style)}">${out}</span>`
        break
      }
      default:
        break
    }
  }
  return out
}

function alignAttr(node: MoNode): string {
  const align = node.attrs?.textAlign
  if (align && align !== 'left') return ` style="text-align:${escapeAttr(String(align))}"`
  return ''
}

export function renderNodeHtml(node: MoNode, schema: Schema = defaultSchema): string {
  if (node.type === 'text') return renderText(node)
  const children = () => (node.content ?? []).map((child) => renderNodeHtml(child, schema)).join('')
  const spec = schema.nodes[node.type]
  const custom = spec?.toHTML?.(node, { schema })
  if (custom !== null && custom !== undefined) return custom

  switch (node.type) {
    case 'doc':
      return children()
    case 'paragraph':
      return `<p${alignAttr(node)}>${children()}</p>`
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level ?? 1)))
      return `<h${level}${alignAttr(node)}>${children()}</h${level}>`
    }
    case 'blockquote':
      return `<blockquote>${children()}</blockquote>`
    case 'bulletList':
      return `<ul>${children()}</ul>`
    case 'orderedList': {
      const start = Number(node.attrs?.start ?? 1)
      return `<ol${start !== 1 ? ` start="${start}"` : ''}>${children()}</ol>`
    }
    case 'listItem':
      return `<li>${children()}</li>`
    case 'codeBlock': {
      const language = String(node.attrs?.language ?? '')
      const code = escapeHtml((node.content ?? []).map((child) => child.text ?? '').join(''))
      return `<pre><code${language ? ` class="language-${escapeAttr(language)}"` : ''}>${code}</code></pre>`
    }
    case 'horizontalRule':
      return '<hr>'
    case 'directiveBlock':
      return `<div data-mo-type="directiveBlock" class="mo-directive-block">${escapeHtml(String(node.attrs?.raw ?? ''))}</div>`
    case 'hardBreak':
      return '<br>'
    case 'image': {
      const src = escapeAttr(String(node.attrs?.src ?? ''))
      const alt = escapeAttr(String(node.attrs?.alt ?? ''))
      const title = node.attrs?.title ? ` title="${escapeAttr(String(node.attrs.title))}"` : ''
      const width = node.attrs?.width ? ` style="width:${escapeAttr(String(node.attrs.width))}"` : ''
      return `<img src="${src}" alt="${alt}"${title}${width}>`
    }
    default: {
      const tag = spec?.tagName ?? (spec?.inline ? 'span' : 'div')
      return `<${tag} data-mo-type="${escapeAttr(node.type)}">${children()}</${tag}>`
    }
  }
}

export function renderHTML(doc: MoNode, schema: Schema = defaultSchema): string {
  return renderNodeHtml(doc, schema)
}

export function renderTextContent(doc: MoNode): string {
  const parts: string[] = []
  const visit = (node: MoNode) => {
    if (node.type === 'text') {
      parts.push(node.text ?? '')
      return
    }
    if (node.type === 'hardBreak') {
      parts.push('\n')
      return
    }
    if (node.type === 'paragraph' || node.type === 'heading') {
      parts.push((node.content ?? []).map((child) => renderTextContentNode(child)).join(''))
      parts.push('\n')
      return
    }
    for (const child of node.content ?? []) visit(child)
  }
  const renderTextContentNode = (node: MoNode): string => {
    if (node.type === 'text') return node.text ?? ''
    if (node.type === 'hardBreak') return '\n'
    return (node.content ?? []).map(renderTextContentNode).join('')
  }
  visit(doc)
  return parts.join('').replace(/\n+$/, '')
}