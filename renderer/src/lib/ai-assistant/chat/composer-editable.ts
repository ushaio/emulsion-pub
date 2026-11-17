/**
 * composer 输入区改成 contenteditable 之后，那棵子树不再由 React 渲染：文字、技能标签、
 * 占位符全部由这里按「纯文本 + 一个标签偏移量」重建。
 *
 * 之所以要这么绕：`<textarea>` 里塞不进元素，标签只能靠首行 `text-indent` 让位、再绝对
 * 定位盖上去，于是它永远只能待在开头。换成 contenteditable 后标签就是一个真实的
 * `contenteditable="false"` 节点，浏览器自己负责换行与折行，用户把光标放到它前面打字，
 * 它自然就夹在句子中间了。
 *
 * 这套工具因此把「屏幕上的 DOM」与「要发给模型的那串字」分开：标签与占位符都不参与
 * 文本，`readEditableText` 读出来的就是用户真正写下的字 —— 技能提示词另在发送时拼。
 */

export const SKILL_CHIP_ATTR = 'data-composer-skill'
/** 占位提示挂在这条属性上，由 CSS `::after` 画出来 —— 它必须是伪元素。 */
export const PLACEHOLDER_TEXT_ATTR = 'data-composer-placeholder-text'
/**
 * 「命令式文本」（`/skill-id`、`@mcp:server`、`@文章:标题`）挂在这条属性上，属性值就是
 * 它代表的原文。屏幕上它是一枚标签，发给模型的仍是那串字 —— 与技能标签的区别就在这里：
 * 技能标签不贡献字符，提及标签贡献自己那串原文。
 */
export const MENTION_TOKEN_ATTR = 'data-composer-mention'

/**
 * 宿主手里的输入区句柄。原先它是一枚 `HTMLTextAreaElement`，现在那棵 DOM 由
 * 本模块全权管理，于是「读光标 / 改文字」变成这组方法 —— 语义没变，只是换成
 * 纯文本加偏移量的说法。
 */
export type ComposerInputHandle = {
  focus: (options?: FocusOptions) => void
  getText: () => string
  setText: (text: string) => void
  getCaret: () => number | null
  setCaret: (offset: number) => void
  /**
   * 把 `[start, end)` 那段字换成一枚提及标签，`token` 就是它代表的原文。
   * 宿主选中候选时走这条：字符串仍是宿主自己拼的那串，只是输入框里画成了标签。
   */
  insertMention: (token: string, range: { start: number; end: number }) => void
}

function isSkipped(node: Node): boolean {
  if (node.nodeType !== Node.ELEMENT_NODE) return false
  return (node as HTMLElement).hasAttribute(SKILL_CHIP_ATTR)
}

function isMentionToken(node: Node): boolean {
  return node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).hasAttribute(MENTION_TOKEN_ATTR)
}

/** 提及标签代表的那串原文（也是它在纯文本里的长度）。 */
function mentionTokenText(element: HTMLElement): string {
  return element.getAttribute(MENTION_TOKEN_ATTR) ?? ''
}

/** 浏览器自己插进来的块级容器（有些粘贴路径会绕过我们的拦截）。 */
const BLOCK_TAGS = new Set(['DIV', 'P', 'LI', 'UL', 'OL', 'PRE', 'BLOCKQUOTE'])

interface WalkState { seen: boolean }

function collectText(node: Node, out: string[], state: WalkState): void {
  if (node.nodeType === Node.TEXT_NODE) {
    const value = node.nodeValue ?? ''
    if (!value) return
    out.push(value)
    state.seen = true
    return
  }
  // `range.cloneContents()` 交出来的是 DocumentFragment（nodeType 11），
  // 既不等于 TEXT_NODE 也不等于 ELEMENT_NODE，漏掉它会让「从开头到光标」恒为 0 个字。
  if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
    node.childNodes.forEach(child => collectText(child, out, state))
    return
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return
  if (isSkipped(node)) return
  // 提及标签按属性值计数，不读子节点 —— 子节点只是它此刻的长相，原文才是要发出去的字。
  if (isMentionToken(node)) {
    const value = mentionTokenText(node as HTMLElement)
    if (value) {
      out.push(value)
      state.seen = true
    }
    return
  }
  const element = node as HTMLElement
  if (element.tagName === 'BR') {
    // 换行规整成单个 `\n`：输入区是纯文本语义，连续空行折成一个也对得上。
    if (state.seen && !out[out.length - 1]?.endsWith('\n')) out.push('\n')
    return
  }
  const isBlock = BLOCK_TAGS.has(element.tagName)
  if (isBlock && state.seen && !out[out.length - 1]?.endsWith('\n')) out.push('\n')
  element.childNodes.forEach(child => collectText(child, out, state))
  if (isBlock && element.childNodes.length > 0) state.seen = true
}

function textOf(node: Node): string {
  const out: string[] = []
  collectText(node, out, { seen: false })
  return out.join('')
}

/** 输入区当前的可发送文本（标签与占位符不计）。 */
export function readEditableText(root: HTMLElement): string {
  return textOf(root)
}

/** 标签左侧已经有多少个字 —— 重建那棵树时靠它把标签放回原处。 */
export function readChipOffset(root: HTMLElement): number | null {
  let offset = 0
  for (const child of Array.from(root.childNodes)) {
    if (child.nodeType === Node.ELEMENT_NODE && (child as HTMLElement).hasAttribute(SKILL_CHIP_ATTR)) return offset
    offset += textOf(child).length
  }
  return null
}

/**
 * 光标在第几个字。用 range 的 `cloneContents` 量「从头到光标」那一段的纯文本长度，
 * 这样标签（`contenteditable="false"`，光标进不去）要么整块被跳过、要么根本不参与计数，
 * 不必再为它做偏移修正。
 */
export function readCaretOffset(root: HTMLElement): number | null {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  if (!root.contains(range.startContainer)) return null
  const before = document.createRange()
  before.selectNodeContents(root)
  try {
    before.setEnd(range.startContainer, range.startOffset)
  } catch {
    return null
  }
  return textOf(before.cloneContents()).length
}

type OffsetPoint = { node: Node; offset: number }

/**
 * 把「第几个字」翻译成 DOM 里的一个点；`offset` 超出末尾时返回 `null`。
 *
 * 提及标签是原子节点：`contenteditable="false"` 里本来就放不进光标，所以落在它内部的
 * 偏移一律吸附到它前面（正好落在末尾时则算到它后面）。
 */
function locateOffset(root: HTMLElement, offset: number): OffsetPoint | null {
  let remaining = Math.max(0, offset)
  const target: { value: OffsetPoint | null } = { value: null }
  const state: WalkState = { seen: false }
  const visit = (node: Node): boolean => {
    if (node.nodeType === Node.TEXT_NODE) {
      const length = node.nodeValue?.length ?? 0
      if (!length) return false
      if (remaining <= length) {
        target.value = { node, offset: remaining }
        return true
      }
      remaining -= length
      state.seen = true
      return false
    }
    if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
      for (const child of Array.from(node.childNodes)) if (visit(child)) return true
      return false
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return false
    const element = node as HTMLElement
    if (isSkipped(element)) return false
    if (isMentionToken(element)) {
      const length = mentionTokenText(element).length
      if (remaining < length) {
        const parent = element.parentNode
        if (parent) target.value = { node: parent, offset: Array.prototype.indexOf.call(parent.childNodes, element) }
        return true
      }
      remaining -= length
      state.seen = true
      return false
    }
    if (element.tagName === 'BR') {
      if (remaining <= 0) {
        const parent = element.parentNode
        if (parent) target.value = { node: parent, offset: Array.prototype.indexOf.call(parent.childNodes, element) }
        return true
      }
      remaining -= 1
      state.seen = true
      return false
    }
    // 与 collectText 同一套换行规则：块级容器之间算一个换行，否则偏移会差一位。
    const isBlock = BLOCK_TAGS.has(element.tagName)
    if (isBlock && state.seen) {
      if (remaining <= 0) {
        target.value = { node: element, offset: 0 }
        return true
      }
      remaining -= 1
    }
    for (const child of Array.from(element.childNodes)) if (visit(child)) return true
    if (isBlock && element.childNodes.length > 0) state.seen = true
    return false
  }
  for (const child of Array.from(root.childNodes)) if (visit(child)) break
  return target.value
}

/** 把光标放到第 `offset` 个字的位置；越界就落到末尾。 */
export function writeCaretOffset(root: HTMLElement, offset: number): void {
  const selection = window.getSelection()
  if (!selection) return
  const point = locateOffset(root, offset)
  const range = document.createRange()
  if (point) {
    range.setStart(point.node, point.offset)
    range.collapse(true)
  } else {
    range.selectNodeContents(root)
    range.collapse(false)
  }
  selection.removeAllRanges()
  selection.addRange(range)
}

/**
 * 把输入区里 `[start, end)` 那段字换成一枚提及标签，标签后补一个空格并把光标落在其后。
 *
 * 与 `renderEditableContent` 的分工：这里只动目标那一段，其余节点（包括已经画好的别的
 * 标签、技能标签）原样留着 —— 选候选时重建整棵树会踩掉 IME 组合态与光标。
 */
export function replaceTextWithMention(root: HTMLElement, token: string, range: { start: number; end: number }): void {
  if (!token) return
  const selection = window.getSelection()
  if (!selection) return
  const node = createMentionToken(token)
  const from = locateOffset(root, Math.min(range.start, range.end))
  const to = locateOffset(root, Math.max(range.start, range.end))
  if (!from || !to) {
    // 兜底：偏移对不上（文本刚被别处改过）就接在末尾，至少别把选中的候选丢掉。
    root.appendChild(node)
    root.appendChild(document.createTextNode(' '))
    caretAfter(selection, root.lastChild ?? node)
    return
  }
  const domRange = document.createRange()
  domRange.setStart(from.node, from.offset)
  domRange.setEnd(to.node, to.offset)
  domRange.deleteContents()
  domRange.insertNode(node)
  const space = document.createTextNode(' ')
  node.parentNode?.insertBefore(space, node.nextSibling)
  const caret = document.createRange()
  caret.setStart(space, 1)
  caret.collapse(true)
  selection.removeAllRanges()
  selection.addRange(caret)
}

/**
 * 把光标放到节点之后。
 */
function caretAfter(selection: Selection, node: Node): void {
  const range = document.createRange()
  range.setStartAfter(node)
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)
}

/**
 * 在光标处插入纯文本。
 *
 * 输入区是 `contenteditable="plaintext-only"`，Chromium 在这个模式下把换行写成文本节点里
 * 真正的 `\n`（既不插 `<br>` 也不包 `<div>`），配合 `white-space: pre-wrap` 直接就是换行。
 * 所以这里也照同样的方式插：一枚带 `\n` 的文本节点，DOM 保持扁平。
 * 单行且浏览器肯接的时候优先 `execCommand('insertText')`，它进浏览器自己的撤销栈。
 */
export function insertPlainText(root: HTMLElement, text: string): void {
  if (!text) return
  root.focus({ preventScroll: true })
  if (!text.includes('\n')) {
    try {
      if (document.execCommand('insertText', false, text)) return
    } catch {
      // 落到下面的手写插入
    }
  }
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0 || !root.contains(selection.getRangeAt(0).startContainer)) {
    root.appendChild(document.createTextNode(text))
    return
  }
  const range = selection.getRangeAt(0)
  range.deleteContents()
  const node = document.createTextNode(text)
  range.insertNode(node)
  caretAfter(selection, node)
}

const REMOVE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>'

function createChip(options: { id: string; label: string; title: string; removeLabel: string; onRemove: () => void }): HTMLElement {
  const chip = document.createElement('span')
  chip.className = 'assistant-composer-skill'
  chip.setAttribute(SKILL_CHIP_ATTR, options.id)
  chip.setAttribute('contenteditable', 'false')
  chip.setAttribute('title', options.title)

  const label = document.createElement('span')
  label.className = 'assistant-composer-skill__label'
  label.textContent = options.label
  chip.appendChild(label)

  const remove = document.createElement('button')
  remove.type = 'button'
  remove.className = 'assistant-composer-skill__remove'
  remove.setAttribute('aria-label', options.removeLabel)
  remove.innerHTML = REMOVE_ICON
  // 标签是命令式建的 DOM，React 挂不上事件，只能自己绑。
  remove.addEventListener('click', event => {
    event.preventDefault()
    event.stopPropagation()
    options.onRemove()
  })
  chip.appendChild(remove)
  return chip
}

export type ComposerContent = {
  text: string
  chip: { id: string; label: string; title: string } | null
  chipOffset: number | null
  placeholder: string
  removeLabel: string
  onRemoveChip: () => void
  /**
   * 文本里哪几段是「命令式文本」（`/skill`、`@mcp:id`、`@文章:标题`）。
   * 只影响长相：命中的片段画成标签，原文一个字符都不少。
   */
  mentions?: readonly string[]
}

/** 一枚提及标签：屏幕上是药丸，属性里存着它代表的原文。 */
function createMentionToken(token: string): HTMLElement {
  const node = document.createElement('span')
  node.className = 'assistant-composer-mention-token'
  node.setAttribute(MENTION_TOKEN_ATTR, token)
  node.setAttribute('contenteditable', 'false')
  node.setAttribute('title', token)
  node.textContent = token
  return node
}

/** 兜底字形：恢复草稿时拿不到候选表，仍按命令长相认出 `/skill`、`@mcp:server`。 */
const SLASH_COMMAND_RE = /^\/[A-Za-z0-9][\w.:-]*/
const MCP_MENTION_RE = /^@mcp:[\w.:-]+/

/** 在 `index` 处识别一枚提及并返回它的原文；认不出返回 `null`。 */
function matchMentionAt(text: string, index: number, tokens: readonly string[]): string | null {
  const known = tokens.find(token => text.startsWith(token, index))
  if (known) return known
  const rest = text.slice(index)
  return rest.match(SLASH_COMMAND_RE)?.[0] ?? rest.match(MCP_MENTION_RE)?.[0] ?? null
}

/**
 * 把一段文本按已知的提及原文切开，命中的画成标签、其余仍是文本节点。
 *
 * 只在词首识别（行首或前面是空白），避免把 `a/b`、`x@mcp:y` 这种正文误判。
 * 已知原文长的先试：`@文章:AI 时代` 与 `@文章:AI` 同时存在时，短的会把长的开头吃掉。
 */
function appendTextWithMentions(root: HTMLElement, text: string, mentions: readonly string[]): void {
  if (!text) return
  const tokens = Array.from(new Set(mentions.filter(Boolean))).sort((a, b) => b.length - a.length)
  let cursor = 0
  let plainStart = 0
  while (cursor < text.length) {
    const atWordStart = cursor === 0 || /\s/.test(text[cursor - 1] ?? '')
    const hit = atWordStart ? matchMentionAt(text, cursor, tokens) : null
    if (hit) {
      if (plainStart < cursor) root.appendChild(document.createTextNode(text.slice(plainStart, cursor)))
      root.appendChild(createMentionToken(hit))
      cursor += hit.length
      plainStart = cursor
      continue
    }
    cursor += 1
  }
  if (plainStart < text.length) root.appendChild(document.createTextNode(text.slice(plainStart)))
}

/**
 * 占位提示：有字就摘掉，没字就挂上去。
 *
 * 它只能是一条属性 + 伪元素，不能是一枚真节点 —— 真节点（哪怕
 * `contenteditable="false"`）会被 Chromium 当成可以落光标的地方，用户点上去打字是打
 * 不出来的。伪元素不在 DOM 里，光标永远落不到它内部。
 *
 * 挂在输入区自己身上还有个额外好处：伪元素排在全部子节点之后，标签存在时它就紧跟着
 * 标签，视觉上正好是「[标签] 描述你想创作的画面…」。
 */
export function setPlaceholderText(root: HTMLElement, text: string, label: string): void {
  if (text) root.removeAttribute(PLACEHOLDER_TEXT_ATTR)
  else root.setAttribute(PLACEHOLDER_TEXT_ATTR, label)
}

/**
 * 内容读起来是空的、DOM 里却还留着 `<br>` 或空段落时，把子节点清干净。
 *
 * 占位提示是 `::after` 伪元素，它永远排在最后一个子节点之后：用户把字退格删光之后，
 * `plaintext-only` 的输入区会留下一个 `<br>`，提示就跟着掉到第二行（看着像「上一行被
 * 吃掉了」）。文本为空时这里直接清空 DOM，伪元素就回到第一行开头。
 *
 * 有技能标签时不动 —— 那时空内容里仍然有真节点，而且提示本来就该接在标签右边。
 */
export function clearEmptyEditable(root: HTMLElement): void {
  if (root.childNodes.length === 0) return
  if (readEditableText(root) !== '') return
  if (root.querySelector(`[${SKILL_CHIP_ATTR}]`)) return
  root.textContent = ''
  if (document.activeElement !== root) return
  const selection = window.getSelection()
  if (!selection) return
  const range = document.createRange()
  range.selectNodeContents(root)
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)
}

/**
 * 按「文本 + 标签偏移 + 已知提及」整棵重建。只在文本与 DOM 不一致时调用
 * （外部写入模板、切换会话、恢复草稿等）—— 用户自己打字时两者本来就相等。
 */
export function renderEditableContent(root: HTMLElement, content: ComposerContent): void {
  root.textContent = ''
  const { text, chip } = content
  const mentions: readonly string[] = content.mentions ?? []
  const offset = chip ? Math.min(Math.max(content.chipOffset ?? 0, 0), text.length) : 0
  if (chip) {
    if (offset > 0) appendTextWithMentions(root, text.slice(0, offset), mentions)
    root.appendChild(createChip({ ...chip, removeLabel: content.removeLabel, onRemove: content.onRemoveChip }))
    const rest = text.slice(offset)
    if (rest) appendTextWithMentions(root, rest, mentions)
  } else {
    appendTextWithMentions(root, text, mentions)
  }
  setPlaceholderText(root, text, content.placeholder)
}
