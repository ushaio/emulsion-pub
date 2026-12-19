import type { Schema } from '../model/schema.ts'
import type { MoDoc, MoMark, MoNode, MoSelection } from '../model/types.ts'
import {
  ancestorsOf,
  clamp,
  coalesceInline,
  collectLeafBlocks,
  contentSize,
  docSize,
  findAncestorPath,
  findLeafAfter,
  findLeafAt,
  findLeafBefore,
  findTextblockAt,
  getInlineMarksAt,
  inlineLength,
  inlineToText,
  insertChildrenAt,
  insertInlineAt,
  mapNodeAt,
  marksKey,
  nodeAtPath,
  nodeSize,
  normalizeMarks,
  pathStartPos,
  replaceNodeAt,
  sliceInline,
  updateMarksInRange,
} from '../model/document.ts'
import type { EditorState } from './state.ts'
import { cursorState, selectionRange, withState } from './state.ts'

const LIST_TYPES = new Set(['bulletList', 'orderedList'])

// ---------------------------------------------------------------------------
// 查询辅助
// ---------------------------------------------------------------------------

function topLevelRanges(doc: MoDoc): Array<{ start: number; end: number }> {
  let cursor = 0
  return doc.content.map((child) => {
    const start = cursor
    cursor += nodeSize(child)
    return { start, end: cursor }
  })
}

function topLevelIndexAt(doc: MoDoc, pos: number): number {
  const ranges = topLevelRanges(doc)
  for (let i = 0; i < ranges.length; i++) {
    if (pos >= ranges[i].start && pos < ranges[i].end) return i
  }
  return Math.max(0, ranges.length - 1)
}

function coveredTopLevel(doc: MoDoc, from: number, to: number): { first: number; last: number } {
  const ranges = topLevelRanges(doc)
  if (from === to) {
    const index = topLevelIndexAt(doc, from)
    return { first: index, last: index }
  }
  let first = -1
  let last = -1
  for (let i = 0; i < ranges.length; i++) {
    if (ranges[i].start < to && ranges[i].end > from) {
      if (first < 0) first = i
      last = i
    }
  }
  if (first < 0) {
    const index = topLevelIndexAt(doc, from)
    return { first: index, last: index }
  }
  return { first, last }
}

function marksAtPosition(doc: MoDoc, schema: Schema, pos: number): MoMark[] {
  const leaf = findTextblockAt(doc, schema, pos)
  if (!leaf) return []
  if (schema.allowsMark(leaf.node.type, 'bold') === false && leaf.node.type === 'codeBlock') return []
  return normalizeMarks(getInlineMarksAt(leaf.node.content ?? [], pos - (leaf.start + 1)))
}

function samePath(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

function textblockAllowsMarks(schema: Schema, node: MoNode, markName: string): boolean {
  return schema.allowsMark(node.type, markName)
}

function markMatches(existing: MoMark, target: MoMark): boolean {
  if (existing.type !== target.type) return false
  if (!target.attrs || Object.keys(target.attrs).length === 0) return true
  return Object.entries(target.attrs).every(([key, value]) => (existing.attrs ?? {})[key] === value)
}

function pickAttrs(schema: Schema, type: string, attrs: Record<string, unknown> = {}): Record<string, unknown> | undefined {
  const spec = schema.nodes[type]
  const defaults = schema.defaultAttrs(type)
  const out: Record<string, unknown> = { ...defaults }
  for (const key of Object.keys(spec?.attrs ?? {})) {
    if (attrs[key] !== undefined) out[key] = attrs[key]
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function paragraph(schema: Schema, content: MoNode[] = []): MoNode {
  return schema.createNode('paragraph', undefined, content)
}

function leafEndPath(doc: MoDoc, path: number[]): number {
  const node = nodeAtPath(doc, path)
  if (!node) return 0
  const start = pathStartPos(doc, path)
  return start + nodeSize(node) - 1
}

// ---------------------------------------------------------------------------
// 删除
// ---------------------------------------------------------------------------

function deleteInNode(node: MoNode, start: number, from: number, to: number, schema: Schema): MoNode | null {
  const end = start + nodeSize(node)
  if (from <= start && to >= end) return null
  if (end <= from || start >= to) return node
  const spec = schema.nodes[node.type]
  if (spec?.textblock) {
    const inner = start + 1
    const len = inlineLength(node.content ?? [])
    const { before, after } = sliceInline(node.content ?? [], clamp(from - inner, 0, len), clamp(to - inner, 0, len))
    return { ...node, content: coalesceInline([...before, ...after]) }
  }
  if (!node.content) return node
  let cursor = start + 1
  const next: MoNode[] = []
  for (const child of node.content) {
    const cStart = cursor
    const cEnd = cursor + nodeSize(child)
    cursor = cEnd
    if (cEnd <= from || cStart >= to) {
      next.push(child)
      continue
    }
    const updated = deleteInNode(child, cStart, from, to, schema)
    if (updated) next.push(updated)
  }
  if (next.length === 0) return null
  return { ...node, content: next }
}

function keepBeforeNode(node: MoNode, start: number, pos: number, schema: Schema): MoNode | null {
  const end = start + nodeSize(node)
  if (pos >= end) return node
  if (pos <= start) return null
  const spec = schema.nodes[node.type]
  if (spec?.textblock) {
    const inner = start + 1
    const len = inlineLength(node.content ?? [])
    const { before } = sliceInline(node.content ?? [], 0, clamp(pos - inner, 0, len))
    return { ...node, content: before }
  }
  if (!node.content) return null
  let cursor = start + 1
  const next: MoNode[] = []
  for (const child of node.content) {
    const cStart = cursor
    const cEnd = cursor + nodeSize(child)
    cursor = cEnd
    if (cEnd <= pos) {
      next.push(child)
      continue
    }
    if (cStart >= pos) break
    const kept = keepBeforeNode(child, cStart, pos, schema)
    if (kept) next.push(kept)
    break
  }
  if (next.length === 0) return null
  return { ...node, content: next }
}

function keepAfterNode(node: MoNode, start: number, pos: number, schema: Schema): MoNode | null {
  const end = start + nodeSize(node)
  if (pos <= start) return node
  if (pos >= end) return null
  const spec = schema.nodes[node.type]
  if (spec?.textblock) {
    const inner = start + 1
    const len = inlineLength(node.content ?? [])
    const { after } = sliceInline(node.content ?? [], clamp(pos - inner, 0, len), len)
    return { ...node, content: after }
  }
  if (!node.content) return null
  let cursor = start + 1
  const next: MoNode[] = []
  for (const child of node.content) {
    const cStart = cursor
    const cEnd = cursor + nodeSize(child)
    cursor = cEnd
    if (cEnd <= pos) continue
    if (cStart >= pos) {
      next.push(child)
      continue
    }
    const kept = keepAfterNode(child, cStart, pos, schema)
    if (kept) next.push(kept)
  }
  if (next.length === 0) return null
  return { ...node, content: next }
}

function joinBlocks(first: MoNode, last: MoNode): MoNode | null {
  if (first.type === last.type) {
    if (first.type === 'bulletList' || first.type === 'orderedList' || first.type === 'blockquote') {
      return { ...first, content: [...(first.content ?? []), ...(last.content ?? [])] }
    }
    if (first.type === 'paragraph' || first.type === 'heading' || first.type === 'codeBlock') {
      return { ...first, content: coalesceInline([...(first.content ?? []), ...(last.content ?? [])]) }
    }
  }
  const textblockTypes = new Set(['paragraph', 'heading'])
  if (textblockTypes.has(first.type) && textblockTypes.has(last.type)) {
    return { ...first, content: coalesceInline([...(first.content ?? []), ...(last.content ?? [])]) }
  }
  return null
}

function ensureDocContent(schema: Schema, content: MoNode[]): MoNode[] {
  return content.length > 0 ? content : [paragraph(schema)]
}

export function deleteRange(state: EditorState, fromValue: number, toValue: number): EditorState | null {
  const { doc, schema } = state
  const max = docSize(doc)
  const from = clamp(Math.min(fromValue, toValue), 0, max)
  const to = clamp(Math.max(fromValue, toValue), 0, max)
  if (from === to) return state
  const children = doc.content
  const ranges = topLevelRanges(doc)
  let first = -1
  let last = -1
  for (let i = 0; i < children.length; i++) {
    if (ranges[i].start < to && ranges[i].end > from) {
      if (first < 0) first = i
      last = i
    }
  }
  if (first < 0) return state

  if (first === last) {
    const next = deleteInNode(children[first], ranges[first].start, from, to, schema)
    const nextContent = [...children]
    if (next) nextContent[first] = next
    else nextContent.splice(first, 1)
    const nextDoc: MoDoc = { ...doc, content: ensureDocContent(schema, nextContent) }
    const pos = clamp(from, 0, docSize(nextDoc))
    return cursorState({ ...state, doc: nextDoc }, pos)
  }

  const firstKept = keepBeforeNode(children[first], ranges[first].start, from, schema)
  const lastKept = keepAfterNode(children[last], ranges[last].start, to, schema)
  const middle: MoNode[] = []
  if (firstKept && lastKept) {
    const merged = joinBlocks(firstKept, lastKept)
    if (merged) middle.push(merged)
    else middle.push(firstKept, lastKept)
  } else if (firstKept) middle.push(firstKept)
  else if (lastKept) middle.push(lastKept)
  const nextContent = [...children.slice(0, first), ...middle, ...children.slice(last + 1)]
  const nextDoc: MoDoc = { ...doc, content: ensureDocContent(schema, nextContent) }
  const pos = clamp(from, 0, docSize(nextDoc))
  return cursorState({ ...state, doc: nextDoc }, pos)
}

export function deleteSelection(state: EditorState): EditorState | null {
  const { from, to, empty } = selectionRange(state)
  if (empty) return null
  return deleteRange(state, from, to)
}

// ---------------------------------------------------------------------------
// 文本输入与分段
// ---------------------------------------------------------------------------

function insertParagraphAtBoundary(state: EditorState, pos: number, content: MoNode[] = []): EditorState {
  const { doc, schema } = state
  const block = paragraph(schema, content)
  const leaf = findLeafAt(doc, schema, pos)
  if (!leaf) {
    const nextDoc: MoDoc = { ...doc, content: [block] }
    return cursorState({ ...state, doc: nextDoc }, 1)
  }
  let index = leaf.indexInParent + 1
  if (pos <= leaf.start) index = leaf.indexInParent
  let nextDoc = insertChildrenAt(doc, leaf.parentPath, index, [block])
  const newPos = pathStartPos(nextDoc, [...leaf.parentPath, index]) + 1
  return cursorState({ ...state, doc: nextDoc }, newPos)
}

function insertTextAt(state: EditorState, text: string): EditorState {
  const { doc, schema } = state
  const pos = selectionRange(state).from
  const leaf = findTextblockAt(doc, schema, pos)
  if (!leaf) return insertParagraphAtBoundary(state, pos, [ { type: 'text', text } ])
  const isCode = leaf.node.type === 'codeBlock'
  const offset = pos - (leaf.start + 1)
  const children = leaf.node.content ?? []
  const { before, after } = sliceInline(children, offset, offset)
  const marks = isCode ? [] : (state.storedMarks ?? normalizeMarks(getInlineMarksAt(children, offset)))
  const next = coalesceInline([
    ...before,
    { type: 'text', text, ...(marks.length ? { marks } : {}) },
    ...after,
  ])
  const nextDoc = mapNodeAt(doc, leaf.path, () => ({ ...leaf.node, content: next }))
  return cursorState({ ...state, doc: nextDoc }, pos + text.length)
}

export function insertText(state: EditorState, text: string): EditorState | null {
  if (!text) return null
  let s = state
  const { empty, from, to } = selectionRange(s)
  if (!empty) {
    const deleted = deleteRange(s, from, to)
    if (!deleted) return null
    s = deleted
  }
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) {
      const pos = selectionRange(s).from
      const leaf = findTextblockAt(s.doc, s.schema, pos)
      if (leaf?.node.type === 'codeBlock') {
        s = insertTextAt(s, '\n')
      } else {
        const split = splitBlock(s)
        if (!split) s = insertTextAt(s, '\n')
        else s = split
      }
    }
    if (lines[i]) s = insertTextAt(s, lines[i])
  }
  return s
}

/** 把光标位置所在的块拆成两块（Enter）。代码块内退化为插入换行。 */
export function splitBlock(state: EditorState): EditorState | null {
  const { schema } = state
  let s = state
  const { from, to } = selectionRange(s)
  if (from !== to) {
    const deleted = deleteRange(s, from, to)
    if (!deleted) return null
    s = deleted
  }
  const pos = selectionRange(s).from
  const leaf = findTextblockAt(s.doc, schema, pos)
  if (!leaf) return insertParagraphAtBoundary(s, pos)
  if (leaf.node.type === 'codeBlock') return insertText(s, '\n')
  const offset = pos - (leaf.start + 1)
  const children = leaf.node.content ?? []
  const { before, after } = sliceInline(children, offset, offset)
  const left: MoNode = { ...leaf.node, content: before }
  const parentPathValue = leaf.path.slice(0, -1)
  const idx = leaf.path[leaf.path.length - 1]
  const parentNode = nodeAtPath(s.doc, parentPathValue)
  if (!parentNode) return null

  const newType = leaf.node.type === 'heading' ? 'paragraph' : leaf.node.type
  const newBlock = schema.createNode(newType, undefined, after)

  if (parentNode.type === 'listItem') {
    if (offset === 0 && (parentNode.content?.length ?? 0) === 1) return liftOutOfList(s)
    let nextDoc = mapNodeAt(s.doc, leaf.path, () => left)
    const itemIdx = parentPathValue[parentPathValue.length - 1]
    const listPath = parentPathValue.slice(0, -1)
    const newItem = schema.createNode('listItem', undefined, [newBlock])
    nextDoc = insertChildrenAt(nextDoc, listPath, itemIdx + 1, [newItem])
    const newPos = pathStartPos(nextDoc, [...listPath, itemIdx + 1, 0]) + 1
    return cursorState({ ...s, doc: nextDoc }, newPos)
  }

  let nextDoc = mapNodeAt(s.doc, leaf.path, () => left)
  nextDoc = insertChildrenAt(nextDoc, parentPathValue, idx + 1, [newBlock])
  const newPos = pathStartPos(nextDoc, [...parentPathValue, idx + 1]) + 1
  return cursorState({ ...s, doc: nextDoc }, newPos)
}

function prevCodePointPos(doc: MoDoc, schema: Schema, pos: number): number {
  if (pos <= 0) return 0
  const leaf = findTextblockAt(doc, schema, pos)
  if (!leaf) return pos - 1
  const offset = pos - (leaf.start + 1)
  const { before } = sliceInline(leaf.node.content ?? [], 0, offset)
  let step = 1
  const last = before[before.length - 1]
  if (last && last.type === 'text') {
    const text = last.text ?? ''
    if (text.length >= 2) {
      const code = text.charCodeAt(text.length - 1)
      if (code >= 0xdc00 && code <= 0xdfff) step = 2
    }
  }
  return pos - step
}

// ---------------------------------------------------------------------------
// 列表 / 引用结构操作
// ---------------------------------------------------------------------------

/** 把选区所在的 listItem 提升出列表，变成列表之后的普通块。 */
export function liftOutOfList(state: EditorState): EditorState | null {
  const { doc, schema } = state
  const pos = selectionRange(state).from
  const leaf = findTextblockAt(doc, schema, pos)
  if (!leaf) return null
  const itemPath = findAncestorPath(doc, leaf.path, 'listItem')
  if (!itemPath) return null
  const item = nodeAtPath(doc, itemPath)
  const listPath = itemPath.slice(0, -1)
  const listNode = nodeAtPath(doc, listPath)
  const outerPath = listPath.slice(0, -1)
  const outerNode = nodeAtPath(doc, outerPath)
  if (!item || !listNode || !outerNode) return null
  const itemBlocks = item.content ?? []
  if (itemBlocks.length === 0) return null

  let nextDoc = replaceNodeAt(doc, itemPath, null)
  const remainingList = nodeAtPath(nextDoc, listPath)
  let insertIdx = outerPath.length >= 0 ? listPath[listPath.length - 1] + 1 : 0
  if (!remainingList || (remainingList.content?.length ?? 0) === 0) {
    if (remainingList) nextDoc = replaceNodeAt(nextDoc, listPath, null)
    insertIdx = listPath[listPath.length - 1]
  }
  nextDoc = insertChildrenAt(nextDoc, outerPath, insertIdx, itemBlocks)
  const newPos = pathStartPos(nextDoc, [...outerPath, insertIdx]) + 1
  return cursorState({ ...state, doc: nextDoc }, newPos)
}

export function joinBackward(state: EditorState): EditorState | null {
  const { doc, schema } = state
  const { from, to, empty } = selectionRange(state)
  if (!empty) return deleteRange(state, from, to)
  const pos = from
  const leaf = findTextblockAt(doc, schema, pos)
  if (!leaf) {
    const prev = findLeafBefore(doc, schema, pos)
    if (prev && !prev.textblock && prev.end === pos) return deleteRange(state, prev.start, prev.end)
    return null
  }
  const inner = leaf.start + 1
  if (pos > inner) return deleteRange(state, prevCodePointPos(doc, schema, pos), pos)

  // 光标在文本块开头
  const itemPath = findAncestorPath(doc, leaf.path, 'listItem')
  if (itemPath && itemPath.length === leaf.path.length - 1 && leaf.path[leaf.path.length - 1] === 0) {
    const itemIdx = itemPath[itemPath.length - 1]
    if (itemIdx === 0) return liftOutOfList(state)
    const listPath = itemPath.slice(0, -1)
    const prevItemPath = [...listPath, itemIdx - 1]
    const prevItem = nodeAtPath(doc, prevItemPath)
    const currentItem = nodeAtPath(doc, itemPath)
    if (!prevItem || !currentItem) return null
    const cursorBeforeMerge = pathStartPos(doc, prevItemPath) + nodeSize(prevItem) - 1
    let nextDoc = mapNodeAt(doc, prevItemPath, () => ({
      ...prevItem,
      content: [...(prevItem.content ?? []), ...(currentItem.content ?? [])],
    }))
    nextDoc = replaceNodeAt(nextDoc, itemPath, null)
    return cursorState({ ...state, doc: nextDoc }, cursorBeforeMerge)
  }

  const prev = findLeafBefore(doc, schema, leaf.start)
  if (!prev) return null
  if (!prev.textblock) return deleteRange(state, prev.start, prev.end)
  if (samePath(prev.parentPath, leaf.parentPath)) {
    const cursor = prev.end - 1
    const merged: MoNode = {
      ...prev.node,
      content: coalesceInline([...(prev.node.content ?? []), ...(leaf.node.content ?? [])]),
    }
    let nextDoc = mapNodeAt(doc, leaf.path, () => null)
    nextDoc = mapNodeAt(nextDoc, prev.path, () => merged)
    return cursorState({ ...state, doc: nextDoc }, cursor)
  }
  return null
}

export function joinForward(state: EditorState): EditorState | null {
  const { doc, schema } = state
  const { from, to, empty } = selectionRange(state)
  if (!empty) return deleteRange(state, from, to)
  const pos = from
  const leaf = findTextblockAt(doc, schema, pos)
  if (!leaf) return null
  if (pos < leaf.end - 1) {
    let step = 1
    const { after } = sliceInline(leaf.node.content ?? [], pos - (leaf.start + 1), pos - (leaf.start + 1))
    const first = after[0]
    if (first && first.type === 'text') {
      const text = first.text ?? ''
      if (text.length >= 2) {
        const code = text.charCodeAt(0)
        if (code >= 0xd800 && code <= 0xdbff) step = 2
      }
    }
    return deleteRange(state, pos, pos + step)
  }
  const next = findLeafAfter(doc, schema, leaf.end)
  if (!next) return null
  if (!next.textblock) return deleteRange(state, next.start, next.end)
  if (!samePath(next.parentPath, leaf.parentPath)) return null
  const merged: MoNode = {
    ...leaf.node,
    content: coalesceInline([...(leaf.node.content ?? []), ...(next.node.content ?? [])]),
  }
  let nextDoc = mapNodeAt(doc, next.path, () => null)
  nextDoc = mapNodeAt(nextDoc, leaf.path, () => merged)
  return cursorState({ ...state, doc: nextDoc }, pos)
}

function unwrapListItems(list: MoNode): MoNode[] {
  const blocks: MoNode[] = []
  for (const item of list.content ?? []) blocks.push(...(item.content ?? []))
  return blocks
}

export function toggleList(state: EditorState, listType: 'bulletList' | 'orderedList'): EditorState | null {
  const { doc, schema } = state
  if (!schema.nodes[listType]) return null
  const { from, to } = selectionRange(state)
  const { first, last } = coveredTopLevel(doc, from, to)
  const covered = doc.content.slice(first, last + 1)

  const allTarget = covered.length > 0 && covered.every((child) => child.type === listType)
  const replacement: MoNode[] = []
  if (allTarget) {
    for (const child of covered) replacement.push(...unwrapListItems(child))
  } else {
    const blocks: MoNode[] = []
    const flushBlocks = () => {
      if (blocks.length === 0) return
      const items = blocks.splice(0).map((block) => schema.createNode('listItem', undefined, [block]))
      const prev = replacement[replacement.length - 1]
      if (prev && prev.type === listType) {
        replacement[replacement.length - 1] = { ...prev, content: [...(prev.content ?? []), ...items] }
      } else {
        replacement.push(schema.createNode(listType, undefined, items))
      }
    }
    for (const child of covered) {
      if (LIST_TYPES.has(child.type)) {
        flushBlocks()
        if (child.type === listType) replacement.push(child)
        else replacement.push({ ...child, type: listType, attrs: pickAttrs(schema, listType, {}) })
      } else {
        blocks.push(child)
      }
    }
    flushBlocks()
  }

  const nextContent = [...doc.content.slice(0, first), ...replacement, ...doc.content.slice(last + 1)]
  const nextDoc: MoDoc = { ...doc, content: ensureDocContent(schema, nextContent) }
  const rangeStart = pathStartPos(nextDoc, [first])
  const leaf = collectLeafBlocks(nextDoc, schema).find((entry) => entry.textblock && entry.start >= rangeStart - 1)
  const newPos = leaf ? leaf.start + 1 : clamp(from, 0, docSize(nextDoc))
  return cursorState({ ...state, doc: nextDoc }, newPos)
}

export function toggleBlockquote(state: EditorState): EditorState | null {
  const { doc, schema } = state
  const { from, to } = selectionRange(state)
  const { first, last } = coveredTopLevel(doc, from, to)
  const covered = doc.content.slice(first, last + 1)
  if (covered.length === 0) return null
  const anyQuote = covered.some((child) => child.type === 'blockquote')
  let replacement: MoNode[]
  if (anyQuote) {
    replacement = []
    for (const child of covered) {
      if (child.type === 'blockquote') replacement.push(...(child.content ?? []))
      else replacement.push(child)
    }
  } else {
    replacement = [schema.createNode('blockquote', undefined, covered)]
  }
  const nextContent = [...doc.content.slice(0, first), ...replacement, ...doc.content.slice(last + 1)]
  const nextDoc: MoDoc = { ...doc, content: ensureDocContent(schema, nextContent) }
  const rangeStart = pathStartPos(nextDoc, [first])
  const leaf = collectLeafBlocks(nextDoc, schema).find((entry) => entry.textblock && entry.start >= rangeStart - 1)
  const newPos = leaf ? leaf.start + 1 : clamp(from, 0, docSize(nextDoc))
  return cursorState({ ...state, doc: nextDoc }, newPos)
}

// ---------------------------------------------------------------------------
// 行内样式
// ---------------------------------------------------------------------------

function leavesInRange(state: EditorState, from: number, to: number, markName?: string) {
  const { doc, schema } = state
  return collectLeafBlocks(doc, schema).filter((leaf) => {
    if (!leaf.textblock) return false
    if (markName && !textblockAllowsMarks(schema, leaf.node, markName)) return false
    return Math.max(from, leaf.start + 1) < Math.min(to, leaf.end - 1)
  })
}

function textMarksInRange(state: EditorState, from: number, to: number): MoMark[][] {
  const { doc, schema } = state
  const out: MoMark[][] = []
  for (const leaf of collectLeafBlocks(doc, schema)) {
    if (!leaf.textblock) continue
    const inner = leaf.start + 1
    const lFrom = Math.max(from, inner) - inner
    const lTo = Math.min(to, leaf.end - 1) - inner
    if (lFrom >= lTo) continue
    const { middle } = sliceInline(leaf.node.content ?? [], lFrom, lTo)
    for (const node of middle) if (node.type === 'text') out.push(node.marks ?? [])
  }
  return out
}

function applyToTextRange(
  state: EditorState,
  from: number,
  to: number,
  transform: (marks: MoMark[], node: MoNode) => MoMark[],
  markName?: string,
): MoDoc {
  const { doc, schema } = state
  let nextDoc = doc
  for (const leaf of leavesInRange(state, from, to, markName)) {
    const inner = leaf.start + 1
    const len = inlineLength(leaf.node.content ?? [])
    const lFrom = clamp(Math.max(from, inner) - inner, 0, len)
    const lTo = clamp(Math.min(to, leaf.end - 1) - inner, 0, len)
    if (lFrom >= lTo) continue
    const content = updateMarksInRange(leaf.node.content ?? [], lFrom, lTo, transform)
    nextDoc = mapNodeAt(nextDoc, leaf.path, () => ({ ...leaf.node, content }))
  }
  return nextDoc
}

function upsertMark(marks: MoMark[], mark: MoMark): MoMark[] {
  return normalizeMarks([...marks.filter((entry) => entry.type !== mark.type), mark])
}

/** 布尔型 mark 的切换（粗体 / 斜体 / 删除线等）。 */
export function toggleMark(state: EditorState, mark: MoMark): EditorState | null {
  const { doc, schema } = state
  if (!schema.marks[mark.type]) return null
  const { from, to, empty } = selectionRange(state)
  if (empty) {
    if (!findTextblockAt(doc, schema, from) || !textblockAllowsMarks(schema, findTextblockAt(doc, schema, from)!.node, mark.type)) return null
    const current = normalizeMarks(state.storedMarks ?? marksAtPosition(doc, schema, from))
    const exists = current.some((entry) => markMatches(entry, mark))
    const next = exists ? current.filter((entry) => entry.type !== mark.type) : upsertMark(current, mark)
    return { ...state, storedMarks: normalizeMarks(next) }
  }
  const runs = textMarksInRange(state, from, to)
  if (runs.length === 0) return null
  const allHave = runs.every((marks) => marks.some((entry) => markMatches(entry, mark)))
  const nextDoc = applyToTextRange(
    state,
    from,
    to,
    (marks) => (allHave ? marks.filter((entry) => entry.type !== mark.type) : upsertMark(marks, mark)),
    mark.type,
  )
  return { ...state, doc: nextDoc, storedMarks: null }
}

/** 设置 / 合并带属性的 mark（textStyle、link）。attrs 里为 null 的字段会被移除。 */
export function setMark(state: EditorState, mark: MoMark): EditorState | null {
  const { doc, schema } = state
  if (!schema.marks[mark.type]) return null
  const { from, to, empty } = selectionRange(state)
  const merge = (marks: MoMark[]): MoMark[] => {
    const existing = marks.find((entry) => entry.type === mark.type)
    const attrs: Record<string, unknown> = { ...(existing?.attrs ?? {}) }
    for (const [key, value] of Object.entries(mark.attrs ?? {})) {
      if (value === null || value === undefined || value === '') delete attrs[key]
      else attrs[key] = value
    }
    const kept = marks.filter((entry) => entry.type !== mark.type)
    if (Object.keys(attrs).length === 0) return normalizeMarks(kept)
    return normalizeMarks([...kept, { type: mark.type, attrs }])
  }
  if (empty) {
    const leaf = findTextblockAt(doc, schema, from)
    if (!leaf || !textblockAllowsMarks(schema, leaf.node, mark.type)) return null
    const current = normalizeMarks(state.storedMarks ?? marksAtPosition(doc, schema, from))
    return { ...state, storedMarks: merge(current) }
  }
  const nextDoc = applyToTextRange(state, from, to, (marks) => merge(marks), mark.type)
  return { ...state, doc: nextDoc, storedMarks: null }
}

/** 移除 mark；带 attrs 时只移除/清空对应属性，否则移除整个 mark。 */
export function removeMark(
  state: EditorState,
  markType: string,
  attrs?: Record<string, unknown> | null,
): EditorState | null {
  const { doc, schema } = state
  if (!schema.marks[markType]) return null
  const { from, to, empty } = selectionRange(state)
  const strip = (marks: MoMark[]): MoMark[] => {
    if (!attrs) return normalizeMarks(marks.filter((entry) => entry.type !== markType))
    return normalizeMarks(
      marks.flatMap((entry) => {
        if (entry.type !== markType) return [entry]
        const nextAttrs = { ...(entry.attrs ?? {}) }
        for (const key of Object.keys(attrs)) delete nextAttrs[key]
        return Object.keys(nextAttrs).length > 0 ? [{ type: markType, attrs: nextAttrs }] : []
      }),
    )
  }
  if (empty) {
    const leaf = findTextblockAt(doc, schema, from)
    if (!leaf) return null
    const current = normalizeMarks(state.storedMarks ?? marksAtPosition(doc, schema, from))
    return { ...state, storedMarks: strip(current) }
  }
  const nextDoc = applyToTextRange(state, from, to, (marks) => strip(marks))
  return { ...state, doc: nextDoc, storedMarks: null }
}

// ---------------------------------------------------------------------------
// 块类型
// ---------------------------------------------------------------------------

function convertInlineForType(node: MoNode, type: string): MoNode[] {
  if (type === 'codeBlock') {
    const text = inlineToText(node.content ?? [])
    return text ? [{ type: 'text', text }] : []
  }
  return coalesceInline(node.content ?? [])
}

export function setBlockType(
  state: EditorState,
  type: string,
  attrs?: Record<string, unknown>,
): EditorState | null {
  const { doc, schema } = state
  const spec = schema.nodes[type]
  if (!spec?.textblock) return null
  const { from, to, empty } = selectionRange(state)
  const leaves = empty
    ? [findTextblockAt(doc, schema, from)].filter((leaf): leaf is NonNullable<typeof leaf> => Boolean(leaf))
    : collectLeafBlocks(doc, schema).filter((leaf) => leaf.textblock && Math.max(from, leaf.start + 1) < Math.min(to, leaf.end - 1))
  if (leaves.length === 0) return null
  let nextDoc = doc
  for (const leaf of leaves) {
    nextDoc = mapNodeAt(nextDoc, leaf.path, () => {
      const mergedAttrs = { ...(leaf.node.attrs ?? {}), ...(attrs ?? {}) }
      const nextAttrs = pickAttrs(schema, type, mergedAttrs)
      const nextNode: MoNode = { type, content: convertInlineForType(leaf.node, type) }
      if (nextAttrs) nextNode.attrs = nextAttrs
      return nextNode
    })
  }
  return { ...state, doc: nextDoc, storedMarks: type === 'codeBlock' ? null : state.storedMarks }
}

export function setAlign(state: EditorState, align: 'left' | 'center' | 'right'): EditorState | null {
  const { doc, schema } = state
  const { from, to, empty } = selectionRange(state)
  const leaves = empty
    ? [findTextblockAt(doc, schema, from)].filter((leaf): leaf is NonNullable<typeof leaf> => Boolean(leaf))
    : collectLeafBlocks(doc, schema).filter((leaf) => leaf.textblock && Math.max(from, leaf.start + 1) < Math.min(to, leaf.end - 1))
  let nextDoc = doc
  let changed = false
  for (const leaf of leaves) {
    if (!schema.nodes[leaf.node.type]?.attrs?.textAlign) continue
    changed = true
    nextDoc = mapNodeAt(nextDoc, leaf.path, () => ({ ...leaf.node, attrs: { ...(leaf.node.attrs ?? {}), textAlign: align } }))
  }
  if (!changed) return null
  return { ...state, doc: nextDoc }
}

export function clearFormatting(state: EditorState): EditorState | null {
  const { doc, schema } = state
  const { from, to, empty } = selectionRange(state)
  let s = state
  if (!empty) {
    const nextDoc = applyToTextRange(s, from, to, () => [])
    s = { ...s, doc: nextDoc }
  }
  const aligned = setAlign(s, 'left')
  if (aligned) s = aligned
  const paragraphState = setBlockType(s, 'paragraph', { textAlign: 'left' })
  if (paragraphState) s = paragraphState
  return { ...s, storedMarks: empty ? [] : null }
}

// ---------------------------------------------------------------------------
// 整块插入（分割线、粘贴 Markdown 等）
// ---------------------------------------------------------------------------

function focusAfterBlocks(state: EditorState, nextDoc: MoDoc, parentPath: number[], insertIndex: number, inserted: MoNode[]): EditorState {
  const lastIndex = insertIndex + inserted.length - 1
  const lastNode = inserted[inserted.length - 1]
  if (!lastNode) {
    const pos = pathStartPos(nextDoc, [...parentPath, Math.max(0, insertIndex - 1)])
    return cursorState({ ...state, doc: nextDoc }, pos)
  }
  const lastPath = [...parentPath, lastIndex]
  const spec = state.schema.nodes[lastNode.type]
  const start = pathStartPos(nextDoc, lastPath)
  const pos = spec?.textblock ? start + nodeSize(lastNode) - 1 : start + nodeSize(lastNode)
  return cursorState({ ...state, doc: nextDoc }, pos)
}

/** 在光标处插入若干块级节点（原子块或解析好的文档块）。 */
export function insertBlockNodes(state: EditorState, nodes: MoNode[]): EditorState | null {
  if (nodes.length === 0) return null
  const { schema } = state
  let s = state
  const { from, to } = selectionRange(s)
  if (from !== to) {
    const deleted = deleteRange(s, from, to)
    if (!deleted) return null
    s = deleted
  }
  const pos = selectionRange(s).from
  const leaf = findTextblockAt(s.doc, schema, pos)
  const trailingFor = (after: MoNode[], template: MoNode): MoNode[] => {
    return after.length > 0 ? [{ ...template, content: after }] : []
  }

  if (!leaf) {
    // 落在空段落的开头（例如空文档 pos=0）：直接替换掉这个空段落，避免留下多余空段
    const nextLeaf = findLeafAt(s.doc, schema, pos)
    if (
      nextLeaf &&
      nextLeaf.textblock &&
      nextLeaf.path.length === 1 &&
      (nextLeaf.node.content ?? []).length === 0 &&
      pos <= nextLeaf.start + 1
    ) {
      const insertIdx = nextLeaf.path[0]
      let nextDoc = replaceNodeAt(s.doc, nextLeaf.path, null)
      nextDoc = insertChildrenAt(nextDoc, [], insertIdx, nodes)
      return focusAfterBlocks(s, nextDoc, [], insertIdx, nodes)
    }
    const prev = findLeafBefore(s.doc, schema, pos)
    if (prev && prev.path.length !== 1) return null
    const insertIdx = prev ? prev.indexInParent + 1 : 0
    const nextDoc = insertChildrenAt(s.doc, [], insertIdx, nodes)
    return focusAfterBlocks(s, nextDoc, [], insertIdx, nodes)
  }

  const inner = leaf.start + 1
  const offset = pos - inner
  const children = leaf.node.content ?? []
  const { before, after } = sliceInline(children, offset, offset)

  if (offset === 0 && children.length === 0 && leaf.path.length === 1 && leaf.node.type === 'paragraph') {
    const insertIdx = leaf.path[0]
    let nextDoc = replaceNodeAt(s.doc, leaf.path, null)
    const trailing = trailingFor([], leaf.node)
    const inserted = [...nodes, ...trailing]
    nextDoc = insertChildrenAt(nextDoc, [], insertIdx, inserted)
    return focusAfterBlocks(s, nextDoc, [], insertIdx, inserted)
  }

  const left: MoNode = { ...leaf.node, content: before }
  const parentPathValue = leaf.path.slice(0, -1)
  const idx = leaf.path[leaf.path.length - 1]
  let nextDoc = mapNodeAt(s.doc, leaf.path, () => left)
  const trailing = trailingFor(after, leaf.node)
  const inserted = [...nodes, ...trailing]
  nextDoc = insertChildrenAt(nextDoc, parentPathValue, idx + 1, inserted)
  return focusAfterBlocks(s, nextDoc, parentPathValue, idx + 1, inserted)
}

export function insertBlock(state: EditorState, node: MoNode): EditorState | null {
  return insertBlockNodes(state, [node])
}

/** 在当前光标处插入行内节点（硬换行等），不拆分文本块。 */
export function insertInlineNodes(state: EditorState, nodes: MoNode[]): EditorState | null {
  if (nodes.length === 0) return null
  const { schema } = state
  let s = state
  const { from, to } = selectionRange(s)
  if (from !== to) {
    const deleted = deleteRange(s, from, to)
    if (!deleted) return null
    s = deleted
  }
  const pos = selectionRange(s).from
  const leaf = findTextblockAt(s.doc, schema, pos)
  if (!leaf) return null
  const offset = pos - (leaf.start + 1)
  const content = insertInlineAt(leaf.node.content ?? [], offset, nodes)
  const nextDoc = mapNodeAt(s.doc, leaf.path, () => ({ ...leaf.node, content }))
  const size = nodes.reduce((sum, node) => sum + nodeSize(node), 0)
  return cursorState({ ...s, doc: nextDoc }, pos + size)
}

export function insertHorizontalRule(state: EditorState): EditorState | null {
  return insertBlockNodes(state, [state.schema.createNode('horizontalRule')])
}

// ---------------------------------------------------------------------------
// 选区辅助（供视图 / 自动化调用）
// ---------------------------------------------------------------------------

export function selectAll(state: EditorState): EditorState {
  const max = docSize(state.doc)
  return withState(state, state.doc, { anchor: 0, head: max })
}

export function setSelection(state: EditorState, anchor: number, head: number = anchor): EditorState {
  return withState(state, state.doc, { anchor, head })
}

export function replaceSelection(state: EditorState, selection: MoSelection): EditorState {
  return withState(state, state.doc, selection)
}

export function getTextBetween(doc: MoDoc, from: number, to: number, schema: Schema): string {
  const parts: string[] = []
  for (const leaf of collectLeafBlocks(doc, schema)) {
    if (!leaf.textblock) continue
    const inner = leaf.start + 1
    const lFrom = clamp(Math.max(from, inner) - inner, 0, inlineLength(leaf.node.content ?? []))
    const lTo = clamp(Math.min(to, leaf.end - 1) - inner, 0, inlineLength(leaf.node.content ?? []))
    if (lFrom >= lTo) continue
    const { middle } = sliceInline(leaf.node.content ?? [], lFrom, lTo)
    parts.push(inlineToText(middle))
  }
  return parts.join('\n')
}

/** 祖先链上是否包含某个节点类型（用于格式状态）。 */
export function inAncestor(doc: MoDoc, path: number[], type: string): boolean {
  return ancestorsOf(doc, path).some((entry) => entry.node.type === type)
}

export { contentSize }