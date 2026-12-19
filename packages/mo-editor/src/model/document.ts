import type { Schema } from './schema.ts'
import type { MoDoc, MoMark, MoNode } from './types.ts'

// ---------------------------------------------------------------------------
// 基础度量
// ---------------------------------------------------------------------------

export function isTextNode(node: MoNode): boolean {
  return node.type === 'text'
}

/** 节点占用的位置长度：文本按字符数、原子节点 1、容器为 2 + 子节点总长。doc 自身不计包装。 */
export function nodeSize(node: MoNode): number {
  if (node.type === 'text') return (node.text ?? '').length
  if (!node.content) return 1
  return 2 + contentSize(node)
}

export function contentSize(node: MoNode): number {
  return (node.content ?? []).reduce((sum, child) => sum + nodeSize(child), 0)
}

export function docSize(doc: MoDoc): number {
  return contentSize(doc)
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

// ---------------------------------------------------------------------------
// 文本与 marks
// ---------------------------------------------------------------------------

export function marksEqual(a: MoMark[] | undefined, b: MoMark[] | undefined): boolean {
  return marksKey(a) === marksKey(b)
}

export function marksKey(marks: MoMark[] | undefined): string {
  if (!marks || marks.length === 0) return ''
  return normalizeMarks(marks)
    .map((mark) => `${mark.type}:${stableStringify(mark.attrs ?? {})}`)
    .join('|')
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`).join(',')}}`
}

export function normalizeMarks(marks: MoMark[] | undefined): MoMark[] {
  if (!marks || marks.length === 0) return []
  const byType = new Map<string, MoMark>()
  for (const mark of marks) {
    const attrs = mark.attrs ? { ...mark.attrs } : undefined
    if (attrs) {
      for (const key of Object.keys(attrs)) if (attrs[key] === undefined) delete attrs[key]
    }
    const next: MoMark = attrs && Object.keys(attrs).length > 0 ? { type: mark.type, attrs } : { type: mark.type }
    byType.set(mark.type, next)
  }
  return [...byType.values()].sort((a, b) => a.type.localeCompare(b.type))
}

export function textNode(text: string, marks?: MoMark[]): MoNode {
  const node: MoNode = { type: 'text', text }
  const normalized = normalizeMarks(marks)
  if (normalized.length > 0) node.marks = normalized
  return node
}

/** 合并相邻且 marks 相同的文本节点，丢掉空文本。 */
export function coalesceInline(nodes: MoNode[]): MoNode[] {
  const out: MoNode[] = []
  for (const node of nodes) {
    if (node.type === 'text') {
      const text = node.text ?? ''
      if (!text) continue
      const last = out[out.length - 1]
      if (last && last.type === 'text' && marksEqual(last.marks, node.marks)) {
        out[out.length - 1] = textNode((last.text ?? '') + text, last.marks)
        continue
      }
      out.push(textNode(text, node.marks))
      continue
    }
    out.push(node)
  }
  return out
}

export function inlineLength(nodes: MoNode[]): number {
  return nodes.reduce((sum, node) => sum + nodeSize(node), 0)
}

/** 行内内容切成 before / middle / after 三段（from、to 为相对行内内容起点的偏移）。 */
export function sliceInline(
  children: MoNode[],
  from: number,
  to: number,
): { before: MoNode[]; middle: MoNode[]; after: MoNode[] } {
  const total = inlineLength(children)
  const start = clamp(Math.min(from, to), 0, total)
  const end = clamp(Math.max(from, to), 0, total)
  const before: MoNode[] = []
  const middle: MoNode[] = []
  const after: MoNode[] = []
  let cursor = 0
  for (const child of children) {
    const size = nodeSize(child)
    const childStart = cursor
    const childEnd = cursor + size
    cursor = childEnd
    if (childEnd <= start) {
      before.push(child)
      continue
    }
    if (childStart >= end) {
      after.push(child)
      continue
    }
    if (child.type === 'text') {
      const text = child.text ?? ''
      const beforeLen = clamp(start - childStart, 0, size)
      const midFrom = clamp(start - childStart, 0, size)
      const midTo = clamp(end - childStart, 0, size)
      if (beforeLen > 0) before.push(textNode(text.slice(0, beforeLen), child.marks))
      if (midFrom < midTo) middle.push(textNode(text.slice(midFrom, midTo), child.marks))
      if (midTo < size) after.push(textNode(text.slice(midTo), child.marks))
      continue
    }
    if (start <= childStart && childEnd <= end) middle.push(child)
    else if (childEnd <= start) before.push(child)
    else after.push(child)
  }
  return {
    before: coalesceInline(before),
    middle: coalesceInline(middle),
    after: coalesceInline(after),
  }
}

export function insertInlineAt(children: MoNode[], offset: number, nodes: MoNode[]): MoNode[] {
  const { before, after } = sliceInline(children, offset, offset)
  return coalesceInline([...before, ...nodes, ...after])
}

/** 光标位置处应继承的 marks：优先取前一个字符的 marks，没有则取后一个字符。 */
export function getInlineMarksAt(children: MoNode[], offset: number): MoMark[] {
  let cursor = 0
  let before: MoMark[] | undefined
  let after: MoMark[] | undefined
  for (const child of children) {
    const size = nodeSize(child)
    const start = cursor
    const end = cursor + size
    cursor = end
    if (child.type !== 'text') continue
    if (start < offset && offset <= end) before = child.marks ?? []
    if (start <= offset && offset < end && after === undefined) after = child.marks ?? []
  }
  return normalizeMarks(
    before && before.length > 0 ? before : after ?? before ?? [],
  )
}

/**
 * 把 [from, to) 范围内的文本节点过一遍 `transform`，返回新的行内子节点数组。
 * 原子节点原样保留；区间外的文本保持原 marks。
 */
export function updateMarksInRange(
  children: MoNode[],
  from: number,
  to: number,
  transform: (marks: MoMark[], node: MoNode) => MoMark[],
): MoNode[] {
  const { before, middle, after } = sliceInline(children, from, to)
  const mapped = middle.map((child) => {
    if (child.type !== 'text') return child
    const next = normalizeMarks(transform(child.marks ?? [], child))
    return textNode(child.text ?? '', next)
  })
  return coalesceInline([...before, ...mapped, ...after])
}

export function inlineToText(nodes: MoNode[]): string {
  let out = ''
  for (const node of nodes) {
    if (node.type === 'text') out += node.text ?? ''
    else if (node.type === 'hardBreak') out += '\n'
  }
  return out
}

// ---------------------------------------------------------------------------
// 树与位置
// ---------------------------------------------------------------------------

export function parentPath(path: number[]): number[] {
  return path.slice(0, -1)
}

export function nodeAtPath(doc: MoNode, path: number[]): MoNode | null {
  let node: MoNode | undefined = doc
  for (const index of path) {
    node = node?.content?.[index]
    if (!node) return null
  }
  return node ?? null
}

/** 节点路径 → 该节点起始位置（doc 的子节点从 0 开始，容器内从 opening token 之后开始）。 */
export function pathStartPos(doc: MoNode, path: number[]): number {
  let cursor = 0
  let node: MoNode = doc
  for (let depth = 0; depth < path.length; depth++) {
    const index = path[depth]
    const children = node.content ?? []
    const target = children[index]
    if (!target) return cursor
    for (let i = 0; i < index; i++) cursor += nodeSize(children[i])
    node = target
    if (depth < path.length - 1) cursor += node.type === 'doc' ? 0 : 1
  }
  return cursor
}

export interface LeafBlock {
  node: MoNode
  path: number[]
  start: number
  end: number
  parentPath: number[]
  indexInParent: number
  textblock: boolean
}

/** 按文档顺序列出所有叶子块（文本块与块级原子节点），附带起止位置。 */
export function collectLeafBlocks(doc: MoDoc, schema: Schema): LeafBlock[] {
  const leaves: LeafBlock[] = []
  const visit = (node: MoNode, path: number[], start: number, isDoc: boolean) => {
    const end = start + (isDoc ? contentSize(node) : nodeSize(node))
    if (!isDoc) {
      if (node.type === 'text') return
      const spec = schema.nodes[node.type]
      if (spec?.textblock || !node.content) {
        leaves.push({
          node,
          path,
          start,
          end,
          parentPath: parentPath(path),
          indexInParent: path[path.length - 1] ?? 0,
          textblock: Boolean(spec?.textblock),
        })
        return
      }
    }
    let cursor = isDoc ? start : start + 1
    ;(node.content ?? []).forEach((child, index) => {
      visit(child, [...path, index], cursor, false)
      cursor += nodeSize(child)
    })
  }
  visit(doc, [], 0, true)
  return leaves
}

export function findTextblockAt(doc: MoDoc, schema: Schema, pos: number): LeafBlock | null {
  for (const leaf of collectLeafBlocks(doc, schema)) {
    if (leaf.textblock && pos >= leaf.start + 1 && pos <= leaf.end - 1) return leaf
  }
  return null
}

export function findLeafAt(doc: MoDoc, schema: Schema, pos: number): LeafBlock | null {
  let fallback: LeafBlock | null = null
  for (const leaf of collectLeafBlocks(doc, schema)) {
    if (leaf.start <= pos && pos <= leaf.end) {
      if (leaf.textblock && pos >= leaf.start + 1 && pos <= leaf.end - 1) return leaf
      fallback ??= leaf
    }
  }
  return fallback
}

export function findLeafBefore(doc: MoDoc, schema: Schema, pos: number): LeafBlock | null {
  let found: LeafBlock | null = null
  for (const leaf of collectLeafBlocks(doc, schema)) {
    if (leaf.end <= pos) found = leaf
    else break
  }
  return found
}

export function findLeafAfter(doc: MoDoc, schema: Schema, pos: number): LeafBlock | null {
  for (const leaf of collectLeafBlocks(doc, schema)) {
    if (leaf.start >= pos) return leaf
  }
  return null
}

/** 从某条路径向上找到最近的指定类型祖先路径。 */
export function findAncestorPath(doc: MoNode, path: number[], type: string): number[] | null {
  for (let depth = path.length; depth >= 1; depth--) {
    const candidate = path.slice(0, depth)
    const node = nodeAtPath(doc, candidate)
    if (node?.type === type) return candidate
  }
  return null
}

/** 修改指定路径的节点；返回 null 表示从父节点内容中移除。沿路径复制，不改旧对象。 */
export function mapNodeAt(
  doc: MoNode,
  path: number[],
  fn: (node: MoNode) => MoNode | null,
): MoDoc {
  const rec = (node: MoNode, depth: number): MoNode | null => {
    if (depth === path.length) return fn(node)
    const children = node.content ?? []
    const index = path[depth]
    if (index == null || index < 0 || index >= children.length) return node
    const updated = rec(children[index], depth + 1)
    const nextChildren = [...children]
    if (updated === null) nextChildren.splice(index, 1)
    else nextChildren[index] = updated
    return { ...node, content: nextChildren }
  }
  const result = rec(doc, 0)
  return (result ?? doc) as MoDoc
}

/** 在指定父节点内容的 index 位置插入若干子节点。 */
export function insertChildrenAt(
  doc: MoDoc,
  parentPathValue: number[],
  index: number,
  nodes: MoNode[],
): MoDoc {
  return mapNodeAt(doc, parentPathValue, (parent) => {
    const children = [...(parent.content ?? [])]
    children.splice(index, 0, ...nodes)
    return { ...parent, content: children }
  })
}

/** 把节点路径替换成新节点；`next` 传 null 表示删除（doc 根不会被删除）。 */
export function replaceNodeAt(doc: MoDoc, path: number[], next: MoNode | null): MoDoc {
  if (path.length === 0) return (next ?? doc) as MoDoc
  return mapNodeAt(doc, path, () => next)
}

/** 从路径向上收集祖先节点（由近到远）。 */
export function ancestorsOf(doc: MoNode, path: number[]): Array<{ node: MoNode; path: number[] }> {
  const out: Array<{ node: MoNode; path: number[] }> = []
  for (let depth = path.length - 1; depth >= 0; depth--) {
    const ancestorPath = path.slice(0, depth)
    const node = nodeAtPath(doc, ancestorPath)
    if (node) out.push({ node, path: ancestorPath })
  }
  return out
}

export function emptyDoc(schema: Schema): MoDoc {
  return { type: 'doc', content: [schema.createNode('paragraph', undefined, [])] }
}