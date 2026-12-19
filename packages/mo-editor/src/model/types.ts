/**
 * MoEditor 文档模型。
 *
 * 一套与具体渲染 / 编辑器框架无关的纯 JSON 结构：文档是一棵树，块节点通过
 * `content` 嵌套（列表、引用），行内节点（文本、图片、换行）挂在文本块下，
 * 行内样式用 `marks` 表达。所有命令只产出新的文档对象，不改旧对象 ——
 * 撤销栈因此只需要保留快照，插件与未来协同编辑也能直接比较两份文档。
 */

export interface MoMark {
  type: string
  attrs?: Record<string, unknown>
}

export interface MoNode {
  type: string
  attrs?: Record<string, unknown>
  /** 仅行内文本节点使用 */
  text?: string
  /** 行内样式（粗体 / 斜体 / 链接 / 文字样式等） */
  marks?: MoMark[]
  /** 子节点；叶子节点（图片、分割线等原子节点）没有该字段 */
  content?: MoNode[]
}

export interface MoDoc extends MoNode {
  type: 'doc'
  content: MoNode[]
}

/** JSON 形式的文档（兼容旧版对外的 `MoJsonContent` 名称）。 */
export type MoJsonContent = MoNode

/** 选区：与 ProseMirror 相同的平铺位置模型，anchor 为起点、head 为活动端。 */
export interface MoSelection {
  anchor: number
  head: number
}

export interface MoRange {
  from: number
  to: number
}