import type { MoDoc, MoMark, MoNode } from './types.ts'

/**
 * 节点规格。
 *
 * - `content` 是内容表达式（`inline*` / `block+` / `paragraph block*` / `a | b`），
 *   与 ProseMirror 的写法保持相近，方便后续从 Milkdown 迁移规则。
 * - `textblock: true` 表示「可直接容纳行内内容的文本块」，光标与行内命令以它为落点。
 * - `atom: true` 表示没有可编辑内容的叶子节点（图片、换行、分割线）。
 * - `toHTML` / `toMarkdown` 供自定义节点覆盖内置序列化逻辑。
 */
export interface NodeSpec {
  group?: string | string[]
  content?: string
  inline?: boolean
  atom?: boolean
  textblock?: boolean
  /** 默认 true；代码块等不允许任何 mark 的节点设为 false。 */
  allowMarks?: boolean
  attrs?: Record<string, { default?: unknown }>
  /** 自定义节点在 DOM 视图里的标签名；缺省块级为 div、行内为 span。 */
  tagName?: string
  toHTML?: (node: MoNode, info: RenderInfo) => string | null
  toMarkdown?: (node: MoNode, content: string, info: RenderInfo) => string | null
}

export interface MarkSpec {
  attrs?: Record<string, { default?: unknown }>
}

export interface SchemaSpec {
  topNode?: string
  nodes: Record<string, NodeSpec>
  marks: Record<string, MarkSpec>
}

export interface RenderInfo {
  schema: Schema
}

/** 内置节点。字重、字号、颜色等不另建节点，统一走 marks（textStyle），避免组合爆炸。 */
export const builtinNodes: Record<string, NodeSpec> = {
  doc: { content: 'block+' },
  paragraph: {
    group: 'block',
    textblock: true,
    content: 'inline*',
    attrs: { textAlign: { default: 'left' } },
  },
  heading: {
    group: 'block',
    textblock: true,
    content: 'inline*',
    attrs: { level: { default: 1 }, textAlign: { default: 'left' } },
  },
  blockquote: { group: 'block', content: 'block+' },
  bulletList: { group: 'block', content: 'listItem+' },
  orderedList: {
    group: 'block',
    content: 'listItem+',
    attrs: { start: { default: 1 } },
  },
  listItem: { content: 'block+' },
  codeBlock: {
    group: 'block',
    textblock: true,
    content: 'text*',
    allowMarks: false,
    attrs: { language: { default: '' } },
  },
  horizontalRule: { group: 'block', atom: true },
  /**
   * 原样保留的块级指令（Milkdown 的 `::media{…}` 媒体卡、`:::text-style{…}` 样式容器等）。
   * MoEditor 不解释其内部语义，但读写往返时原文无损保留，切换编辑器不会破坏其它编辑器的专有块。
   */
  directiveBlock: { group: 'block', atom: true, attrs: { raw: { default: '' } } },
  hardBreak: { group: 'inline', inline: true, atom: true },
  image: {
    group: 'inline',
    inline: true,
    atom: true,
    attrs: {
      src: { default: '' },
      alt: { default: '' },
      title: { default: null },
      width: { default: null },
    },
  },
  text: { group: 'inline', inline: true },
}

/** 内置行内样式。 */
export const builtinMarks: Record<string, MarkSpec> = {
  bold: {},
  italic: {},
  underline: {},
  strike: {},
  code: {},
  link: {
    attrs: { href: { default: '' }, title: { default: null } },
  },
  textStyle: {
    attrs: {
      fontFamily: { default: null },
      fontSize: { default: null },
      color: { default: null },
      backgroundColor: { default: null },
    },
  },
}

// ---------------------------------------------------------------------------
// 内容表达式解析与匹配
// ---------------------------------------------------------------------------

type ContentExpr =
  | { kind: 'name'; name: string }
  | { kind: 'seq'; items: ContentExpr[] }
  | { kind: 'alt'; options: ContentExpr[] }
  | { kind: 'repeat'; expr: ContentExpr; min: number; max: number | null }

function tokenize(source: string): string[] {
  const tokens: string[] = []
  const regex = /\s*([()|*+?]|[A-Za-z_][\w-]*)/g
  let match: RegExpExecArray | null
  let consumed = 0
  while ((match = regex.exec(source))) {
    tokens.push(match[1])
    consumed = match.index + match[0].length
  }
  if (source.slice(consumed).trim()) throw new Error(`无法解析内容表达式：${source}`)
  return tokens
}

function parseContentExpr(source: string): ContentExpr {
  const tokens = tokenize(source)
  let index = 0
  const peek = () => tokens[index]
  const next = () => tokens[index++]

  function parseAlt(): ContentExpr {
    const options = [parseSeq()]
    while (peek() === '|') {
      next()
      options.push(parseSeq())
    }
    return options.length === 1 ? options[0] : { kind: 'alt', options }
  }

  function parseSeq(): ContentExpr {
    const items: ContentExpr[] = []
    while (peek() && peek() !== ')' && peek() !== '|') items.push(parseAtom())
    if (items.length === 0) throw new Error(`内容表达式缺少节点名：${source}`)
    return items.length === 1 ? items[0] : { kind: 'seq', items }
  }

  function parseAtom(): ContentExpr {
    let expr: ContentExpr
    const token = next()
    if (token === '(') {
      expr = parseAlt()
      if (next() !== ')') throw new Error(`内容表达式括号不匹配：${source}`)
    } else {
      expr = { kind: 'name', name: token }
    }
    const postfix = peek()
    if (postfix === '*' || postfix === '+' || postfix === '?') {
      next()
      expr = {
        kind: 'repeat',
        expr,
        min: postfix === '+' ? 1 : 0,
        max: postfix === '?' ? 1 : null,
      }
    }
    return expr
  }

  const result = parseAlt()
  if (index < tokens.length) throw new Error(`内容表达式无法解析：${source}`)
  return result
}

function nameMatches(name: string, nodeType: string, schema: Schema): boolean {
  if (name === nodeType) return true
  if (name === 'inline') return schema.isInline(nodeType)
  if (name === 'text') return nodeType === 'text'
  const spec = schema.nodes[nodeType]
  if (!spec) return false
  const groups = Array.isArray(spec.group) ? spec.group : spec.group ? [spec.group] : []
  return groups.includes(name)
}

/**
 * 返回从 index 出发能匹配到哪些结束下标（去重）。表达式都很短，
 * 用集合递推即可，不需要 NFA 编译。
 */
function matchEnds(
  expr: ContentExpr,
  nodes: MoNode[],
  startIndexes: number[],
  schema: Schema,
): number[] {
  switch (expr.kind) {
    case 'name': {
      const out: number[] = []
      for (const index of startIndexes) {
        const node = nodes[index]
        if (node && nameMatches(expr.name, node.type, schema)) out.push(index + 1)
      }
      return dedupe(out)
    }
    case 'seq': {
      let current = startIndexes
      for (const item of expr.items) {
        if (current.length === 0) break
        current = matchEnds(item, nodes, current, schema)
      }
      return dedupe(current)
    }
    case 'alt': {
      const out: number[] = []
      for (const option of expr.options) out.push(...matchEnds(option, nodes, startIndexes, schema))
      return dedupe(out)
    }
    case 'repeat': {
      let frontier = dedupe(startIndexes)
      const accepted = expr.min === 0 ? [...frontier] : []
      let count = 0
      while (frontier.length > 0) {
        if (expr.max !== null && count >= expr.max) break
        const next = matchEnds(expr.expr, nodes, frontier, schema).filter((value) => !frontier.includes(value))
        count += 1
        if (next.length === 0) break
        frontier = next
        if (count >= expr.min) accepted.push(...next)
        if (expr.max === null && count > nodes.length + 1) break
      }
      return dedupe(accepted)
    }
  }
}

function dedupe(values: number[]): number[] {
  return [...new Set(values)]
}

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

export class Schema {
  readonly nodes: Record<string, NodeSpec>
  readonly marks: Record<string, MarkSpec>
  readonly topNode: string
  private exprCache = new Map<string, ContentExpr | null>()

  constructor(spec: Partial<SchemaSpec> = {}) {
    this.nodes = { ...builtinNodes, ...(spec.nodes ?? {}) }
    this.marks = { ...builtinMarks, ...(spec.marks ?? {}) }
    this.topNode = spec.topNode ?? 'doc'
  }

  node(name: string): NodeSpec | undefined {
    return this.nodes[name]
  }

  mark(name: string): MarkSpec | undefined {
    return this.marks[name]
  }

  isTextblock(name: string): boolean {
    return Boolean(this.nodes[name]?.textblock)
  }

  isInline(name: string): boolean {
    if (name === 'text') return true
    return Boolean(this.nodes[name]?.inline)
  }

  allowsMark(nodeName: string, markName: string): boolean {
    const spec = this.nodes[nodeName]
    if (!spec) return false
    if (spec.allowMarks === false) return false
    return Boolean(this.marks[markName])
  }

  defaultAttrs(nodeName: string): Record<string, unknown> {
    const attrs: Record<string, unknown> = {}
    for (const [key, attr] of Object.entries(this.nodes[nodeName]?.attrs ?? {})) {
      if (attr.default !== undefined) attrs[key] = attr.default
    }
    return attrs
  }

  markDefaultAttrs(markName: string): Record<string, unknown> {
    const attrs: Record<string, unknown> = {}
    for (const [key, attr] of Object.entries(this.marks[markName]?.attrs ?? {})) {
      if (attr.default !== undefined) attrs[key] = attr.default
    }
    return attrs
  }

  createNode(
    type: string,
    attrs?: Record<string, unknown>,
    content?: MoNode[],
    marks?: MoMark[],
  ): MoNode {
    const node: MoNode = { type }
    const merged = { ...this.defaultAttrs(type), ...(attrs ?? {}) }
    if (Object.keys(merged).length > 0) node.attrs = merged
    if (marks && marks.length > 0) node.marks = marks
    if (content !== undefined) node.content = content
    return node
  }

  /** 内容是否完整匹配 `content` 表达式。 */
  contentMatches(node: MoNode): boolean {
    const spec = this.nodes[node.type]
    if (!spec) return false
    if (!spec.content) return node.content === undefined || node.content.length === 0
    const expr = this.compileExpr(spec.content)
    if (!expr) return false
    const nodes = node.content ?? []
    return matchEnds(expr, nodes, [0], this).includes(nodes.length)
  }

  /** 校验整棵文档树，返回错误列表（空数组即合法）。 */
  validate(doc: MoNode): string[] {
    const errors: string[] = []
    const visit = (node: MoNode, path: number[]) => {
      const where = path.length ? path.join('.') : node.type
      const spec = this.nodes[node.type]
      if (!spec) {
        errors.push(`[${where}] 未知节点类型 ${node.type}`)
        return
      }
      if (node.type === 'text') {
        if (typeof node.text !== 'string' || node.text.length === 0) {
          errors.push(`[${where}] 文本节点内容为空`)
        }
        if (node.content && node.content.length > 0) errors.push(`[${where}] 文本节点不能包含子节点`)
        for (const mark of node.marks ?? []) {
          if (!this.marks[mark.type]) errors.push(`[${where}] 未知 mark ${mark.type}`)
        }
        return
      }
      if (node.text !== undefined) errors.push(`[${where}] 非文本节点不能带 text`)
      if (spec.content) {
        if (!this.contentMatches(node)) errors.push(`[${where}] 内容不符合 ${spec.content}`)
      } else if (node.content && node.content.length > 0) {
        errors.push(`[${where}] 叶子节点不能有子节点`)
      }
      if (spec.allowMarks === false && node.marks?.length) {
        errors.push(`[${where}] 该节点不允许 marks`)
      }
      for (const mark of node.marks ?? []) {
        if (!this.marks[mark.type]) errors.push(`[${where}] 未知 mark ${mark.type}`)
      }
      ;(node.content ?? []).forEach((child, index) => {
        if (child.type === 'text' && spec.allowMarks === false && child.marks?.length) {
          errors.push(`[${where}.${index}] 文本块不允许 marks`)
        }
        visit(child, [...path, index])
      })
    }
    visit(doc, [])
    return errors
  }

  private compileExpr(source: string): ContentExpr | null {
    if (this.exprCache.has(source)) return this.exprCache.get(source) ?? null
    let compiled: ContentExpr | null = null
    try {
      compiled = parseContentExpr(source)
    } catch {
      compiled = null
    }
    this.exprCache.set(source, compiled)
    return compiled
  }
}

export function createSchema(spec: Partial<SchemaSpec> = {}): Schema {
  return new Schema(spec)
}

export const defaultSchema = new Schema()