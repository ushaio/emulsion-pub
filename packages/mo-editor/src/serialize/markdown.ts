import { coalesceInline, normalizeMarks } from '../model/document.ts'
import { defaultSchema } from '../model/schema.ts'
import type { Schema } from '../model/schema.ts'
import type { MoDoc, MoMark, MoNode } from '../model/types.ts'

// ---------------------------------------------------------------------------
// Markdown -> 文档模型
// ---------------------------------------------------------------------------

function leadingSpaces(line: string): number {
  return line.match(/^\s*/)?.[0].length ?? 0
}

const BLOCK_START = /^\s{0,3}(#{1,6}\s|```|>\s?|[-*+]\s|\d+[.)]\s)/
const HR_LINE = /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/
/** 块级指令起始行：`::media{…}`（叶子指令）或 `:::name{…}`（容器指令）。 */
const DIRECTIVE_LINE = /^\s{0,3}:{2,3}[A-Za-z][\w-]*/
const DIRECTIVE_CONTAINER_OPEN = /^\s{0,3}:::[A-Za-z][\w-]*/
const DIRECTIVE_CONTAINER_CLOSE = /^\s{0,3}:::\s*$/
const DIRECTIVE_LEAF = /^\s{0,3}::([A-Za-z][\w-]*)\{.*\}\s*$/
/** GFM 表格分隔行：`| --- | --- |` 或 `--- | ---`。 */
const TABLE_DELIMITER = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/

export function parseMarkdown(markdown: string, schema: Schema = defaultSchema): MoDoc {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const blocks = parseBlocks(lines, schema)
  return { type: 'doc', content: blocks.length > 0 ? blocks : [schema.createNode('paragraph', undefined, [])] }
}

function parseBlocks(lines: string[], schema: Schema): MoNode[] {
  const blocks: MoNode[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i++
      continue
    }

    const fence = line.match(/^\s{0,3}```([\w+#-]*)\s*$/)
    if (fence) {
      const language = fence[1] ?? ''
      const codeLines: string[] = []
      i++
      while (i < lines.length && !/^\s{0,3}```\s*$/.test(lines[i])) {
        codeLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++
      const text = codeLines.join('\n')
      blocks.push(
        schema.createNode('codeBlock', { language }, text ? [{ type: 'text', text }] : []),
      )
      continue
    }

    if (HR_LINE.test(line) && !/^\s*[-*+]\s+/.test(line)) {
      blocks.push(schema.createNode('horizontalRule'))
      i++
      continue
    }

    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/)
    if (heading) {
      blocks.push(
        schema.createNode(
          'heading',
          { level: heading[1].length },
          parseInline(heading[2], schema),
        ),
      )
      i++
      continue
    }

    if (/^\s{0,3}>\s?/.test(line)) {
      const quoteLines: string[] = []
      while (i < lines.length && (/^\s{0,3}>\s?/.test(lines[i]) || !lines[i].trim())) {
        if (!lines[i].trim()) {
          const next = lines[i + 1]
          if (next === undefined || !/^\s{0,3}>\s?/.test(next)) break
          quoteLines.push('')
        } else {
          quoteLines.push(lines[i].replace(/^\s{0,3}>\s?/, ''))
        }
        i++
      }
      const inner = parseBlocks(quoteLines, schema)
      blocks.push(
        schema.createNode(
          'blockquote',
          undefined,
          inner.length > 0 ? inner : [schema.createNode('paragraph', undefined, [])],
        ),
      )
      continue
    }

    const listItem = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/)
    if (listItem) {
      const parsed = parseList(lines, i, schema)
      blocks.push(parsed.node)
      i = parsed.next
      continue
    }

    // 指令块：容器指令逐行收集到匹配的 `:::` 结尾，叶子指令收一行；原文整体存进 raw 属性
    if (DIRECTIVE_LINE.test(line)) {
      if (DIRECTIVE_CONTAINER_OPEN.test(line)) {
        const rawLines: string[] = [line]
        let depth = 1
        i++
        while (i < lines.length) {
          const inner = lines[i]
          if (DIRECTIVE_CONTAINER_CLOSE.test(inner)) {
            rawLines.push(inner)
            depth -= 1
            i++
            if (depth === 0) break
            continue
          }
          if (DIRECTIVE_CONTAINER_OPEN.test(inner)) depth += 1
          rawLines.push(inner)
          i++
        }
        blocks.push(schema.createNode('directiveBlock', { raw: rawLines.join('\n') }))
        continue
      }
      if (DIRECTIVE_LEAF.test(line)) {
        blocks.push(schema.createNode('directiveBlock', { raw: line.trim() }))
        i++
        continue
      }
    }

    // GFM 表格：mo-editor 暂无表格块，整张表按原文保留（directiveBlock.raw），切回 Milkdown 仍可解析
    if (line.includes('|') && TABLE_DELIMITER.test(lines[i + 1] ?? '')) {
      const rawLines: string[] = [line, lines[i + 1]]
      i += 2
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rawLines.push(lines[i])
        i++
      }
      blocks.push(schema.createNode('directiveBlock', { raw: rawLines.join('\n') }))
      continue
    }

    // 段落：连续的非空行，直到下一个块级起始标记
    const paragraphLines: string[] = [line.trim()]
    i++
    while (
      i < lines.length &&
      lines[i].trim() &&
      !BLOCK_START.test(lines[i]) &&
      !HR_LINE.test(lines[i]) &&
      !DIRECTIVE_LINE.test(lines[i])
    ) {
      paragraphLines.push(lines[i].trim())
      i++
    }
    blocks.push(schema.createNode('paragraph', undefined, parseInline(paragraphLines.join('\n'), schema)))
  }
  return blocks
}

function parseList(lines: string[], startIndex: number, schema: Schema): { node: MoNode; next: number } {
  const firstMatch = lines[startIndex].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/)!
  const baseIndent = firstMatch[1].length
  const ordered = /\d/.test(firstMatch[2])
  const startNumber = ordered ? Number.parseInt(firstMatch[2], 10) || 1 : 1
  const items: MoNode[] = []
  let i = startIndex

  const isSameKindMarker = (text: string): RegExpMatchArray | null => {
    const match = text.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/)
    if (!match) return null
    if (match[1].length !== baseIndent) return null
    if (/\d/.test(match[2]) !== ordered) return null
    return match
  }

  while (i < lines.length) {
    const match = isSameKindMarker(lines[i])
    if (!match) {
      if (!lines[i].trim()) {
        let j = i + 1
        while (j < lines.length && !lines[j].trim()) j++
        if (j < lines.length && isSameKindMarker(lines[j])) {
          i = j
          continue
        }
      }
      break
    }
    const itemLines: string[] = [match[3]]
    i++
    while (i < lines.length) {
      const nextLine = lines[i]
      if (!nextLine.trim()) {
        let j = i + 1
        while (j < lines.length && !lines[j].trim()) j++
        if (j < lines.length && leadingSpaces(lines[j]) > baseIndent) {
          itemLines.push('')
          i++
          continue
        }
        if (j < lines.length && isSameKindMarker(lines[j])) {
          i = j
          break
        }
        if (j < lines.length && leadingSpaces(lines[j]) > baseIndent) {
          itemLines.push('')
          i++
          continue
        }
        break
      }
      if (leadingSpaces(nextLine) > baseIndent) {
        itemLines.push(nextLine.slice(Math.min(nextLine.length, baseIndent + 2)))
        i++
        continue
      }
      break
    }
    const innerBlocks = parseBlocks(itemLines, schema)
    items.push(
      schema.createNode(
        'listItem',
        undefined,
        innerBlocks.length > 0 ? innerBlocks : [schema.createNode('paragraph', undefined, [])],
      ),
    )
  }

  const node = schema.createNode(
    ordered ? 'orderedList' : 'bulletList',
    ordered && startNumber !== 1 ? { start: startNumber } : undefined,
    items,
  )
  return { node, next: i }
}

/** Milkdown（remark-directive）的字体 token，与 `packages/milkdown/src/text-style.ts` 的 FONT_FAMILIES 一致。 */
const MO_FONT_TOKENS = new Set(['sans', 'song', 'hei', 'pingfang', 'kai', 'mono', 'optima'])

function parseTextDirectiveAttrs(source: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const regex = /([A-Za-z][\w-]*)="((?:[^"\\]|\\.)*)"/g
  let match: RegExpExecArray | null
  while ((match = regex.exec(source))) attrs[match[1]] = match[2].replace(/\\"/g, '"')
  return attrs
}

/** `:text-style[文字]{font="hei" size="32" color="#f00" background="…" underline="true"}` → marks。 */
function textStyleMarksFromDirectiveAttrs(attrs: Record<string, string>): MoMark[] {
  const style: Record<string, unknown> = {}
  if (attrs.font && MO_FONT_TOKENS.has(attrs.font)) style.fontFamily = attrs.font
  if (attrs.size && /^\d{1,2}$/.test(attrs.size)) style.fontSize = `${attrs.size}px`
  if (attrs.color) style.color = attrs.color
  if (attrs.background) style.backgroundColor = attrs.background
  const marks: MoMark[] = []
  if (Object.keys(style).length > 0) marks.push({ type: 'textStyle', attrs: style })
  if (attrs.underline === 'true') marks.push({ type: 'underline' })
  return marks
}

function sanitizeDirectiveAttrValue(value: string): string {
  return value.replace(/["{}\\]/g, '').trim()
}

/** 强调标记的首尾空白要放在标记外面，否则 `**粗体 **` 这类写法在 CommonMark 里不成立。 */
function wrapEmphasis(value: string, marker: string): string {
  const match = value.match(/^(\s*)([\s\S]*?)(\s*)$/)
  if (!match || !match[2]) return value
  return `${match[1]}${marker}${match[2]}${marker}${match[3]}`
}

function withMark(marks: MoMark[], mark: MoMark): MoMark[] {
  return normalizeMarks([...marks.filter((entry) => entry.type !== mark.type), mark])
}

function text(value: string, marks: MoMark[]): MoNode {
  const node: MoNode = { type: 'text', text: value }
  const normalized = normalizeMarks(marks)
  if (normalized.length > 0) node.marks = normalized
  return node
}

function findClosing(textValue: string, from: number, marker: string): number {
  const index = textValue.indexOf(marker, from)
  if (index <= from) return -1
  return index
}

function findSingleClose(textValue: string, from: number, ch: string): number {
  for (let i = from; i < textValue.length; i++) {
    if (textValue[i] !== ch) continue
    if (textValue[i - 1] === ' ' || textValue[i - 1] === '\n') continue
    if (textValue[i + 1] === ch) {
      i++
      continue
    }
    if (i === from) continue
    return i
  }
  return -1
}

/**
 * 读取 `:text-style[...]{...}` 及其退化 / 被转义写法：
 * - 标准写法：`:text-style[文字]{font="pingfang" size="14"}`
 * - 旧版 mo-editor 写回：`:text-style\[文字\]{…}` 或 `\[文字\]{…}`
 * - Milkdown 重存后的残留：`\[文字]{font="pingfang" size="14"}` / `[文字]{font="…"}`
 * 返回指令内的文字、属性原文与结束下标；不是指令时返回 null。
 */
function readTextStyleDirectiveAt(
  source: string,
  index: number,
): { inner: string; attrsSource: string; endIndex: number } | null {
  let cursor = index
  let hasPrefix = false
  if (source.startsWith(':text-style', cursor)) {
    hasPrefix = true
    cursor += ':text-style'.length
  }
  if (source[cursor] === '\\' && source[cursor + 1] === '[') cursor += 1
  if (source[cursor] !== '[') return null
  const openIndex = cursor
  let depth = 1
  let scan = openIndex + 1
  let innerEnd = -1
  let afterIndex = -1
  while (scan < source.length) {
    const ch = source[scan]
    if (ch === '\\' && source[scan + 1] === ']') {
      const next = scan + 2
      if (source[next] === '{' || (source[next] === '\\' && source[next + 1] === '{')) {
        innerEnd = scan
        afterIndex = next
        break
      }
      scan += 2
      continue
    }
    if (ch === '[') depth += 1
    else if (ch === ']') {
      depth -= 1
      if (depth === 0) {
        innerEnd = scan
        afterIndex = scan + 1
        break
      }
    }
    scan += 1
  }
  if (innerEnd < 0 || afterIndex < 0) return null
  if (source[afterIndex] === '\\') afterIndex += 1
  if (source[afterIndex] !== '{') return null
  const braceEnd = source.indexOf('}', afterIndex + 1)
  if (braceEnd < 0) return null
  const attrsSource = source.slice(afterIndex + 1, braceEnd)
  const attrs = parseTextDirectiveAttrs(attrsSource)
  const keys = Object.keys(attrs)
  const styleKeys = ['font', 'size', 'color', 'background', 'underline']
  if (keys.length === 0 || !keys.every((key) => styleKeys.includes(key))) return null
  let inner = source.slice(openIndex + 1, innerEnd)
  inner = inner.replace(/\\\]/g, ']').replace(/\\\[/g, '[')
  void hasPrefix
  return { inner, attrsSource, endIndex: braceEnd + 1 }
}

export function parseInline(source: string, schema: Schema = defaultSchema, marks: MoMark[] = []): MoNode[] {
  const out: MoNode[] = []
  let buffer = ''
  let i = 0
  const flush = () => {
    if (buffer) {
      out.push(text(buffer, marks))
      buffer = ''
    }
  }
  while (i < source.length) {
    const ch = source[i]
    // remark-directive 文本指令（Milkdown 的字体 / 字号 / 颜色 / 背景 / 下划线），兼容被旧版写坏的退化形式
    if (ch === ':' || ch === '[' || (ch === '\\' && source[i + 1] === '[')) {
      const directive = readTextStyleDirectiveAt(source, i)
      if (directive) {
        const extraMarks = textStyleMarksFromDirectiveAttrs(parseTextDirectiveAttrs(directive.attrsSource))
        flush()
        out.push(
          ...parseInline(
            directive.inner,
            schema,
            extraMarks.length > 0 ? normalizeMarks([...marks, ...extraMarks]) : marks,
          ),
        )
        i = directive.endIndex
        continue
      }
    }
    if (ch === '\\' && i + 1 < source.length && /[\\`*_{}[\]()#+\-.!~<>=]/.test(source[i + 1])) {
      buffer += source[i + 1]
      i += 2
      continue
    }
    if (ch === '`') {
      const end = source.indexOf('`', i + 1)
      if (end > i + 1) {
        flush()
        out.push(text(source.slice(i + 1, end), withMark(marks, { type: 'code' })))
        i = end + 1
        continue
      }
    }
    if (ch === '!' && source[i + 1] === '[') {
      const match = /^!\[([^\]]*)\]\(\s*<?([^)\s>]*)>?(?:\s+"([^"]*)")?\s*\)/.exec(source.slice(i))
      if (match) {
        flush()
        out.push(
          schema.createNode('image', {
            src: match[2] ?? '',
            alt: match[1] ?? '',
            title: match[3] ?? null,
          }),
        )
        i += match[0].length
        continue
      }
    }
    if (ch === '[') {
      const match = /^\[([^\]]+)\]\(\s*<?([^)\s>]*)>?(?:\s+"([^"]*)")?\s*\)/.exec(source.slice(i))
      if (match) {
        flush()
        const attrs: Record<string, unknown> = { href: match[2] ?? '' }
        if (match[3]) attrs.title = match[3]
        out.push(...parseInline(match[1], schema, withMark(marks, { type: 'link', attrs })))
        i += match[0].length
        continue
      }
    }
    if (source.startsWith('**', i)) {
      const end = findClosing(source, i + 2, '**')
      if (end > 0) {
        flush()
        out.push(...parseInline(source.slice(i + 2, end), schema, withMark(marks, { type: 'bold' })))
        i = end + 2
        continue
      }
    }
    if (source.startsWith('~~', i)) {
      const end = findClosing(source, i + 2, '~~')
      if (end > 0) {
        flush()
        out.push(...parseInline(source.slice(i + 2, end), schema, withMark(marks, { type: 'strike' })))
        i = end + 2
        continue
      }
    }
    if (ch === '*' || ch === '_') {
      if (source[i + 1] !== ' ' && source[i + 1] !== ch) {
        const end = findSingleClose(source, i + 1, ch)
        if (end > 0) {
          flush()
          out.push(...parseInline(source.slice(i + 1, end), schema, withMark(marks, { type: 'italic' })))
          i = end + 1
          continue
        }
      }
    }
    if (ch === '\n') {
      flush()
      out.push(schema.createNode('hardBreak'))
      i++
      continue
    }
    buffer += ch
    i++
  }
  flush()
  return coalesceInline(out)
}

// ---------------------------------------------------------------------------
// 文档模型 -> Markdown
// ---------------------------------------------------------------------------

function escapeInline(value: string): string {
  return value.replace(/[\\`*_[\]~]/g, (char) => `\\${char}`)
}

function renderInline(nodes: MoNode[], schema: Schema): string {
  let out = ''
  for (const node of nodes) {
    if (node.type === 'text') {
      let value = node.text ?? ''
      const marks = node.marks ?? []
      const has = (type: string) => marks.some((mark) => mark.type === type)
      const mark = (type: string) => marks.find((entry) => entry.type === type)
      if (has('code')) value = `\`${value}\``
      else value = escapeInline(value)
      if (has('bold')) value = wrapEmphasis(value, '**')
      if (has('italic')) value = wrapEmphasis(value, '*')
      if (has('strike')) value = wrapEmphasis(value, '~~')
      const styleParts: string[] = []
      const textStyle = mark('textStyle')
      if (textStyle) {
        const attrs = textStyle.attrs ?? {}
        const font = typeof attrs.fontFamily === 'string' ? attrs.fontFamily : ''
        if (MO_FONT_TOKENS.has(font)) styleParts.push(`font="${font}"`)
        const sizeRaw = attrs.fontSize != null ? String(attrs.fontSize).trim() : ''
        const sizeNumber = Number.parseInt(sizeRaw, 10)
        if (Number.isFinite(sizeNumber) && sizeNumber >= 8 && sizeNumber <= 96 && /^\d+(px)?$/.test(sizeRaw)) {
          styleParts.push(`size="${sizeNumber}"`)
        }
        if (attrs.color) styleParts.push(`color="${sanitizeDirectiveAttrValue(String(attrs.color))}"`)
        if (attrs.backgroundColor) styleParts.push(`background="${sanitizeDirectiveAttrValue(String(attrs.backgroundColor))}"`)
      }
      if (has('underline')) styleParts.push('underline="true"')
      if (styleParts.length > 0) value = `:text-style[${value}]{${styleParts.join(' ')}}`
      const link = mark('link')
      if (link) {
        const href = String(link.attrs?.href ?? '')
        const title = link.attrs?.title ? ` "${String(link.attrs.title)}"` : ''
        value = `[${value}](${href}${title})`
      }
      out += value
      continue
    }
    if (node.type === 'image') {
      const src = String(node.attrs?.src ?? '')
      const alt = String(node.attrs?.alt ?? '')
      const title = node.attrs?.title ? ` "${String(node.attrs.title)}"` : ''
      out += `![${alt}](${src}${title})`
      continue
    }
    if (node.type === 'hardBreak') {
      out += '\n'
      continue
    }
    const spec = schema.nodes[node.type]
    const custom = spec?.toMarkdown?.(node, renderInline(node.content ?? [], schema), { schema })
    if (custom !== null && custom !== undefined) out += custom
    else out += renderInline(node.content ?? [], schema)
  }
  return out
}

function indentLines(lines: string[], prefix: string): string[] {
  return lines.map((line) => (line ? prefix + line : line))
}

function renderList(node: MoNode, schema: Schema): string[] {
  const lines: string[] = []
  const ordered = node.type === 'orderedList'
  const start = ordered ? Number(node.attrs?.start ?? 1) || 1 : 1
  ;(node.content ?? []).forEach((item, index) => {
    const marker = ordered ? `${start + index}. ` : '- '
    const continuation = ' '.repeat(marker.length)
    const blocks = item.content ?? []
    if (blocks.length === 0) {
      lines.push(marker.trimEnd())
      return
    }
    blocks.forEach((block, blockIndex) => {
      const rendered = renderBlockLines(block, schema)
      rendered.forEach((line, lineIndex) => {
        if (blockIndex === 0 && lineIndex === 0) lines.push(marker + line)
        else lines.push(line ? continuation + line : '')
      })
    })
  })
  return lines
}

function renderBlockLines(node: MoNode, schema: Schema): string[] {
  switch (node.type) {
    case 'paragraph': {
      const inline = renderInline(node.content ?? [], schema)
      return inline.split('\n')
    }
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level ?? 1)))
      return [`${'#'.repeat(level)} ${renderInline(node.content ?? [], schema)}`]
    }
    case 'blockquote': {
      const inner: string[] = []
      ;(node.content ?? []).forEach((child, index) => {
        if (index > 0) inner.push('')
        inner.push(...renderBlockLines(child, schema))
      })
      return indentLines(inner, '> ')
    }
    case 'bulletList':
    case 'orderedList':
      return renderList(node, schema)
    case 'codeBlock': {
      const language = String(node.attrs?.language ?? '')
      const textValue = (node.content ?? []).map((child) => child.text ?? '').join('')
      return ['```' + language, ...textValue.split('\n'), '```']
    }
    case 'horizontalRule':
      return ['---']
    case 'directiveBlock': {
      const raw = String(node.attrs?.raw ?? '')
      return raw ? raw.split('\n') : ['']
    }
    case 'listItem': {
      const out: string[] = []
      ;(node.content ?? []).forEach((child) => out.push(...renderBlockLines(child, schema)))
      return out
    }
    default: {
      const spec = schema.nodes[node.type]
      const content = renderInline(node.content ?? [], schema)
      const custom = spec?.toMarkdown?.(node, content, { schema })
      if (custom !== null && custom !== undefined) return custom.split('\n')
      return content ? content.split('\n') : ['']
    }
  }
}

export function serializeMarkdown(doc: MoDoc, schema: Schema = defaultSchema): string {
  const blocks = (doc.content ?? []).map((block) => renderBlockLines(block, schema).join('\n'))
  return blocks.join('\n\n')
}

/**
 * 修复被旧版 mo-editor 写坏的 Milkdown 行内文字样式指令。
 *
 * 旧版本不识别 `:text-style[文字]{font="pingfang" size="14"}`，把方括号转义后写回；
 * Milkdown 再保存时指令名被解析成空指令丢掉，正文里只剩 `\[文字]{font="pingfang" size="14"}`。
 * 这里把这类残留（以及旧写法的 `:text-style\[…\]{…}`）还原成标准指令；不碰代码块。
 */
export function repairTextStyleDirectives(markdown: string): string {
  if (!markdown || !markdown.includes('{')) return markdown
  const pattern = /(:text-style)?\\?\[((?:[^\]\\\n]|\\.)+?)\\?\]\\?\{((?:(?:font|size|color|background|underline)="[^"]*"\s*)+)\}/g
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  let inFence = false
  const repaired = lines.map((line) => {
    if (/^\s{0,3}```/.test(line)) {
      inFence = !inFence
      return line
    }
    if (inFence) return line
    return line.replace(
      pattern,
      (_match: string, _prefix: string | undefined, textValue: string, attrs: string) =>
        `:text-style[${textValue}]{${attrs.trim()}}`,
    )
  })
  return repaired.join('\n')
}