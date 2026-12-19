import type { Schema } from '../model/schema.ts'
import type { MoDoc, MoMark, MoNode, MoSelection } from '../model/types.ts'
import { clamp, contentSize } from '../model/document.ts'

/** 编辑器不可变状态：一次命令的输入与输出。 */
export interface EditorState {
  schema: Schema
  doc: MoDoc
  selection: MoSelection
  /** 选区为空时，下一次输入的文本将采用的 marks（null 表示跟随光标处继承）。 */
  storedMarks: MoMark[] | null
}

export function createEditorState(
  schema: Schema,
  doc: MoDoc,
  selection: MoSelection = { anchor: 0, head: 0 },
  storedMarks: MoMark[] | null = null,
): EditorState {
  return { schema, doc, selection, storedMarks }
}

export function selectionRange(state: Pick<EditorState, 'selection'>): { from: number; to: number; empty: boolean } {
  const { anchor, head } = state.selection
  return { from: Math.min(anchor, head), to: Math.max(anchor, head), empty: anchor === head }
}

export function clampSelection(doc: MoDoc, selection: MoSelection): MoSelection {
  const max = contentSize(doc)
  const anchor = clamp(selection.anchor, 0, max)
  const head = clamp(selection.head, 0, max)
  return { anchor, head }
}

export function withState(
  state: EditorState,
  doc: MoDoc,
  selection: MoSelection,
  storedMarks: MoMark[] | null = null,
): EditorState {
  return { ...state, doc, selection: clampSelection(doc, selection), storedMarks }
}

export function cursorState(state: EditorState, pos: number, storedMarks: MoMark[] | null = null): EditorState {
  return withState(state, state.doc, { anchor: pos, head: pos }, storedMarks)
}

export type MoCommand = (state: EditorState) => EditorState | null

export function isTextNode(node: MoNode): boolean {
  return node.type === 'text'
}