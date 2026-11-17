/**
 * 渲染式 diff 的区块对齐（纯函数，不碰 React）。
 *
 * 「云端 vs 本地」比的不是 markdown / HTML 源码，而是**发布后的渲染结果**：
 * 调用方先用发布侧同一套渲染器把两侧正文渲染成 HTML，这里把 HTML 拆成顶层区块、
 * 按结构指纹做 LCS 对齐，返回一行一块的左右配对表。
 *
 * 为什么按顶层区块而不是按源码行：源码的行在渲染后与视觉行没有对应关系（一段里的
 * 硬换行、markdown 的软换行、一条媒体指令都各占一行源码），按行 diff 得到的只是
 * 「源码差异」。段落 / 列表 / 图片卡 / 引用这些顶层区块才是渲染后能对齐的单位，
 * 因此左边一段旧文字与右边一段新文字能落在同一行里并排比较。
 */

import { diffSequence, type DiffRow } from './diff'

export interface ContentBlock {
  /** 该区块自身的 HTML（已是渲染结果，调用方直接注入即可）。 */
  html: string
  /**
   * 对齐用的结构指纹：标签骨架 + 文本 + 少量有语义的属性（src / href / 媒体卡 JSON…）。
   *
   * 刻意的取舍：class、style、id 等纯表现属性不进指纹 —— 两侧样式类名不同但读者看到的
   * 是同一段文字时，不该被判成「改过」。反过来，图片换了、链接换了、文字改了都会进指纹。
   */
  key: string
}

export type BlockRow = DiffRow<ContentBlock>

export interface BlockDiff {
  rows: BlockRow[]
  localBlocks: number
  remoteBlocks: number
}

/**
 * 进指纹的属性白名单。
 *
 * `src` 与 `data-photo-id` 二选一由 fingerprint 处理：有 photoId 时以 photoId 为准
 * （两侧都会按同一张照片解析出同样的地址，url 的差异只是解析产物）。
 */
const KEPT_ATTRIBUTES = new Set([
  'alt',
  'checked',
  'colspan',
  'data-milkdown-media',
  'data-photo-id',
  'href',
  'rowspan',
  'src',
  'title',
  'type',
])

/** 把渲染好的正文 HTML 拆成顶层区块。 */
export function splitContentBlocks(html: string): ContentBlock[] {
  if (!html || typeof DOMParser === 'undefined') return []
  const parsed = new DOMParser().parseFromString(html, 'text/html')
  const { nodes, wrapperClass } = unwrapWrapper(Array.from(parsed.body.children))
  // 摊平包装 div 会丢掉它身上的样式类（Milkdown 正文靠 `.milkdown-content` 排版，
  // 媒体卡、图注的样式都挂在这个祖先上），所以把类名重新套回每个区块外面。
  const wrapper = wrapperClass ? `<div class="${wrapperClass}">` : ''
  return nodes.map((element) => ({
    html: wrapper ? `${wrapper}${element.outerHTML}</div>` : element.outerHTML,
    key: fingerprint(element),
  }))
}

/**
 * 两侧 HTML 的对齐表。行类型：`same` 两侧同构、`modify` 两侧都有但不同、
 * `del` 仅本地、`add` 仅云端。
 */
export function buildBlockDiff(localHtml: string, remoteHtml: string): BlockDiff {
  const localBlocks = splitContentBlocks(localHtml)
  const remoteBlocks = splitContentBlocks(remoteHtml)
  return {
    rows: diffSequence(localBlocks, remoteBlocks, (block) => block.key),
    localBlocks: localBlocks.length,
    remoteBlocks: remoteBlocks.length,
  }
}

/**
 * 渲染器会在正文外面套一层包装 div（milkdown 那层还带 `.milkdown-content`）。
 * 把「单层包装」逐级摊平，露出真正的顶层区块，否则整篇文章会是一个大块、无从对齐。
 * 摊平过程中被去掉的包装类名一并返回，调用方负责重新套回去（样式不能丢）。
 */
function unwrapWrapper(nodes: Element[]): { nodes: Element[]; wrapperClass: string } {
  let current = nodes
  const classes: string[] = []
  while (current.length === 1 && current[0].tagName === 'DIV' && current[0].children.length > 0) {
    const className = current[0].getAttribute('class')
    if (className) classes.push(className)
    current = Array.from(current[0].children)
  }
  return { nodes: current, wrapperClass: classes.join(' ').replace(/"/g, '') }
}

/** 区块指纹：标签骨架 + 文本 + 有语义的属性（见 KEPT_ATTRIBUTES）。 */
function fingerprint(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    // 文本节点内的空白按渲染口径折叠（HTML 里连续空白只显示一个），避免缩进差异算成改动。
    return (node.textContent ?? '').replace(/\s+/g, ' ')
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return ''

  const element = node as Element
  const tag = element.tagName.toLowerCase()
  const photoId = element.getAttribute('data-photo-id')
  const attributes = Array.from(element.attributes)
    // 有 photoId 的图片以 photoId 为身份，src 只是解析产物，不进指纹。
    .filter((attribute) => KEPT_ATTRIBUTES.has(attribute.name) && !(attribute.name === 'src' && photoId))
    .map((attribute) => `${attribute.name}=${JSON.stringify(attribute.value)}`)
    .sort()
  const children = Array.from(element.childNodes).map(fingerprint).join('')
  return `<${tag}${attributes.length > 0 ? ` ${attributes.join(' ')}` : ''}>${children}</${tag}>`
}
