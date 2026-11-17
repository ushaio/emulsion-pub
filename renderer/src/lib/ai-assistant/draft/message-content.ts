/**
 * 把一条 AI 回复拆成「普通对话」与「整篇正文」两类片段。
 *
 * 背景：让模型的改写结果先在对话里出现（而不是只弹一个浮窗），但正文是 Markdown，
 * 里面还有 `::media{...}` 这类媒体卡指令 —— 直接丢给 `react-markdown` 就成了一屏源码，
 * 正是用户抱怨的「输出变成文件源格式」。
 *
 * 所以约定一层围栏：模型把整篇正文放进 ```milkdown 代码块。这里把这个块挑出来交给
 * 只读渲染器（`MilkdownContent`，与预览、发布、冲突弹窗同一套），其余部分照常用
 * `react-markdown` 渲染。跟代码块按语言高亮是同一个思路。
 */

/** 认作「正文」的围栏语言。`article` / `milk` 只是给模型的容错，主用 `milkdown`。 */
export const ARTICLE_FENCE_LANGUAGES = new Set(['milkdown', 'milk', 'article'])

export type MessageContentBlock =
  | { kind: 'markdown'; source: string }
  | { kind: 'article'; source: string }

/** ``` + 可选语言 + 行尾空白；前后多余空格容错（列表里的围栏可能被缩进）。 */
const FENCE_PATTERN = /^```([A-Za-z0-9_+-]*)[ \t]*$/

/** 模型偶尔把围栏标记贴在一句话末尾（`……。```milkdown`）：先拆成独立一行，后面整段才认得出。 */
const GLUED_ARTICLE_FENCE = /([^\n`])```(milkdown|milk|article)[ \t]*(?=\r?\n|$)/gi

/** 正文里出现媒体卡/样式指令的痕迹：模型没按约定加围栏时用它兜底。 */
const DIRECTIVE_PATTERN = /(?:::{1,2}[A-Za-z][\w-]*\{|:[A-Za-z][\w-]*\[)/

/** 叶/容器指令（`::media{…}` / `:::block-style{…}`）：属性块以 `}` 收尾。 */
const LEAF_DIRECTIVE_OPEN = /:{2,3}[A-Za-z][\w-]*\{/g

/** 行内指令（`:text-style[…]`）：内容以 `]` 收尾。 */
const TEXT_DIRECTIVE_OPEN = /:[A-Za-z][\w-]*\[/g

/**
 * 把贴在一句话末尾的围栏标记拆出来。
 *
 * 只在标记后面就是行尾时动手：正文里正常书写的反引号（行内代码）不受影响。
 */
function splitGluedArticleFences(content: string): string {
  return content.replace(GLUED_ARTICLE_FENCE, '$1\n```$2')
}

/**
 * 流式渲染前的收尾处理：把**尚未写完**的指令语法藏起来，避免正文渲染器把
 * `::media{...}` 那一长串 JSON 当成普通文字显示出来 —— 用户看到的就是「原文件内容」。
 *
 * 只处理最后一行：出现换行就说明模型已经写完了上一行的语法。
 *
 *  - 叶/容器指令没等到 `}`：从指令开头整段隐去，等写完后再一次性渲染成图片卡。
 *    这类属性里是几百字的 JSON，露出半截最刺眼。
 *  - 行内指令没等到 `]`：只去掉指令前缀，让里面的正文继续流式显示，不让整段文字干等。
 */
export function trimIncompleteStreamingDirectives(source: string): string {
  if (!source) return source
  const newline = source.lastIndexOf('\n')
  const head = newline >= 0 ? source.slice(0, newline + 1) : ''
  let tail = newline >= 0 ? source.slice(newline + 1) : source
  if (!tail) return source

  const openAt = findUnclosedLeafDirective(tail)
  if (openAt >= 0) tail = tail.slice(0, openAt)

  return head + stripIncompleteTextDirectives(tail)
}

/** 最后一条还没闭合的叶/容器指令的起始下标；都闭合了返回 -1。 */
function findUnclosedLeafDirective(line: string): number {
  for (const match of line.matchAll(LEAF_DIRECTIVE_OPEN)) {
    const index = match.index ?? 0
    // 属性值里的 `{` / `}` 是 JSON（拼图的 images），引号内的不算层级；
    // 不能用「行尾是不是 `}`」判断：JSON 里的最后一个对象就可能正好以 `}` 结尾。
    if (findAttributeEnd(line, index + match[0].length) < 0) return index
  }
  return -1
}

/**
 * 从属性块起点开始找配对的 `}`，跳过多字节引号（`&quot;` / `&#x22;` 这种实体不会被
 * 当成引号）之间的内容。没等到闭合就返回 -1。
 */
function findAttributeEnd(text: string, start: number): number {
  let quoted = false
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]
    if (char === '\\') {
      index += 1
      continue
    }
    if (char === '"') {
      quoted = !quoted
      continue
    }
    if (!quoted && char === '}') return index
  }
  return -1
}

/** 去掉未闭合的行内指令外壳，保留其中已经流出来的正文。 */
function stripIncompleteTextDirectives(line: string): string {
  let output = line
  let searchFrom = 0
  while (true) {
    TEXT_DIRECTIVE_OPEN.lastIndex = searchFrom
    const match = TEXT_DIRECTIVE_OPEN.exec(output)
    if (!match) break
    const rest = output.slice(match.index)
    const close = rest.indexOf(']')
    if (close < 0) {
      // 还没有 ]：去掉 `:text-style[` 这一段前缀，里面的文字照常显示。
      output = output.slice(0, match.index) + rest.slice(match[0].length)
      searchFrom = match.index
      continue
    }
    // ] 之后的属性块（`{font="…"}`）也可能还没写完：只去掉这段尾巴。
    const after = rest.slice(close + 1)
    const attrOpen = after.indexOf('{')
    if (attrOpen >= 0 && findAttributeEnd(after, attrOpen + 1) < 0) {
      output = output.slice(0, match.index) + rest.slice(0, close + 1 + attrOpen)
      break
    }
    searchFrom = match.index + match[0].length
  }
  return output
}

export function splitMessageContent(content: string): MessageContentBlock[] {
  if (!content) return []
  content = splitGluedArticleFences(content)

  const lines = content.split(/\r?\n/)
  const blocks: MessageContentBlock[] = []
  let markdown: string[] = []
  const flushMarkdown = () => {
    const source = markdown.join('\n')
    if (source.trim()) blocks.push({ kind: 'markdown', source })
    markdown = []
  }

  let index = 0
  while (index < lines.length) {
    const open = FENCE_PATTERN.exec(lines[index].trim())
    if (!open) {
      markdown.push(lines[index])
      index += 1
      continue
    }

    const language = open[1].toLowerCase()
    const body: string[] = []
    let cursor = index + 1
    let closed = false
    while (cursor < lines.length) {
      if (lines[cursor].trim() === '```') {
        closed = true
        cursor += 1
        break
      }
      body.push(lines[cursor])
      cursor += 1
    }

    if (ARTICLE_FENCE_LANGUAGES.has(language)) {
      flushMarkdown()
      // 只去掉首尾的空行：正文内部的空行是段落分隔，去掉就把段落并在一起了。
      const source = body.join('\n').replace(/^(?:[ \t]*\n)+/, '').replace(/(?:\n[ \t]*)+$/, '')
      if (source.trim()) blocks.push({ kind: 'article', source })
      index = cursor
      continue
    }

    // 其它语言（以及无语言标记的）代码块原样留给 Markdown 渲染器：围栏内部也可能有 ```，
    // 已经通过 cursor 跳过整段，不会把里面的行误判成新的围栏。
    markdown.push(lines.slice(index, closed ? cursor : lines.length).join('\n'))
    index = cursor
  }
  flushMarkdown()

  // 兜底：模型忘了加围栏，但正文里带着 `::media{...}` 这类指令 —— 只在指令出现、
  // 且没有已识别的正文块时才把「文章区段」当正文渲染。文章区段从第一个像正文的行
  // （Markdown 标题或媒体指令）开始：它之前的话是聊天引导语，留在对话流里。此前这里
  // 把整条消息都吞进预览，AI 的开场白与收尾也跟着变成了"正文"（2026-10-25 反馈）。
  if (!blocks.some((block) => block.kind === 'article') && DIRECTIVE_PATTERN.test(content)) {
    const articleStart = lines.findIndex((line) => /^#{1,6} /.test(line.trim()) || DIRECTIVE_PATTERN.test(line))
    if (articleStart > 0) {
      // 上面的扫描已把这些行收进 markdown 块，这里整组换成拆好的两段，避免重复。
      const leadIn = lines.slice(0, articleStart).join('\n').trim()
      const article = lines.slice(articleStart).join('\n').trim()
      const rebuilt: MessageContentBlock[] = []
      if (leadIn) rebuilt.push({ kind: 'markdown', source: leadIn })
      if (article) rebuilt.push({ kind: 'article', source: article })
      return rebuilt
    }
    return [{ kind: 'article', source: content.trim() }]
  }

  return blocks
}

/**
 * 复制用：把正文围栏的外壳去掉，只留里面那份 Markdown。
 *
 * 围栏是给渲染看的一层壳，用户复制出去的是正文本身；真正的代码块（其它语言）不受影响。
 * 没有任何正文围栏时原样返回，函数对普通对话是透明的。
 */
export function stripArticleFences(content: string): string {
  if (!content || !content.includes('```')) return content
  content = splitGluedArticleFences(content)

  const lines = content.split(/\r?\n/)
  const output: string[] = []

  let index = 0
  while (index < lines.length) {
    const open = FENCE_PATTERN.exec(lines[index].trim())
    if (!open) {
      output.push(lines[index])
      index += 1
      continue
    }

    const body: string[] = []
    let cursor = index + 1
    let closed = false
    while (cursor < lines.length) {
      if (lines[cursor].trim() === '```') {
        closed = true
        cursor += 1
        break
      }
      body.push(lines[cursor])
      cursor += 1
    }

    if (ARTICLE_FENCE_LANGUAGES.has(open[1].toLowerCase())) {
      // 尾巴补一个空行：围栏后面常跟着一句说明，直接拼上去会和正文最后一段并成一段。
      output.push(...body, '')
    } else {
      output.push(lines.slice(index, closed ? cursor : lines.length).join('\n'))
    }
    index = cursor
  }

  return output.join('\n').trim()
}
