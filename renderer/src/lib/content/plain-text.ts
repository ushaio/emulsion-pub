/**
 * 富文本（TipTap HTML / Milkdown Markdown）→ 纯文本。
 *
 * 为什么要单独一层，而且**不按 `editorType` 分派**：
 * 草稿里 `tiptapContent` 与 `milkContent` 两个字段都存在，`editorType` 只是「编辑器当前用哪个」
 * 的记录，它会落后于实际内容 —— 老草稿从 TipTap 切到 Milkdown 后，`editorType` 仍是
 * `tiptap`，而 `tiptapContent` 可能是空的、真正的内容在 `milkContent` 里。发布助手原来按
 * `editorType` 选解析方式，于是把 Markdown 原文当成 HTML 去标签（等于什么也没去），
 * 预览里出现的是一整段 `# 标题`、`**加粗**`、`:::image{...}` 的源码。
 *
 * 现在的规则：
 *   1. 取哪个字段：`editorType` 指向的先取，为空取另一个（两边都空才是空正文）；
 *   2. 怎么解析：**看内容本身** —— 含有块级 HTML 标签就按 HTML 去标签，否则按 Markdown 去标记。
 *
 * 只做纯文本推导，保留段落换行（粘贴到小红书靠它分段），不碰状态、不读全局。
 */

import { moContentToMarkdown } from '@/lib/editor/mo-content'

export interface RichTextSource {
  editorType?: string | null
  tiptapContent?: string | null
  milkContent?: string | null
  /** mo-editor 自己的正文记录（原生文档模型 JSON），按内容判断时先转成 Markdown */
  moContent?: string | null
}


/** `<br>` → 换行；块级结束标签 → 换行；其余标签直接去掉。 */
const HTML_BR_RE = /<br\s*\/?>/gi
const HTML_BLOCK_END_RE = /<\/(?:p|div|h[1-6]|li|blockquote|section|figure|figcaption|td|th|tr)>/gi
/** 已知的 HTML 标签：只剥这些，避免把正文里的 `a < b` 当成标签吃掉。 */
const HTML_BLOCK_TAG_RE =
  /<\/?(?:p|div|h[1-6]|li|ul|ol|blockquote|section|figure|figcaption|td|th|tr|table|thead|tbody|pre|code|span|strong|b|em|i|u|s|a)\b[^>]*>/gi
const HTML_MEDIA_TAG_RE = /<\/?(?:img|hr|video|audio)\b[^>]*>/gi

/** 代码围栏行（``` / ~~~）与整行指令（Milkdown 的 `:::image{...}`、Crepe 的续行 JSON）。
    行尾统一用 `[ \t]*` 而不是 `\s*`：`\s` 会连换行一起吃掉，把相邻两行粘成一行。 */
const FENCE_LINE_RE = /^[ \t]*(?:```|~~~)[^\n]*$/gm
const DIRECTIVE_LINE_RE = /^[ \t]*:::.*$/gm
const DIRECTIVE_JSON_LINE_RE = /^[ \t]*::[a-zA-Z-]+[ \t]*(?:\{.*\})?[ \t]*$/gm
const STANDALONE_JSON_LINE_RE = /^[ \t]*\{[^\n]*\}[ \t]*$/gm

/** Markdown 的图片 / 链接 / 标题 / 引用 / 列表 / 分隔线 / 表格。 */
const MD_IMAGE_INLINE_RE = /!\[[^\]]*\]\([^)]*\)/g
const MD_IMAGE_REF_RE = /!\[[^\]]*\]\[[^\]]*\]/g
const MD_LINK_INLINE_RE = /\[([^\]]*)\]\([^)]*\)/g
const MD_LINK_REF_RE = /\[([^\]]*)\]\[[^\]]*\]/g
const MD_HEADING_RE = /^#{1,6}[ \t]+/gm
const MD_QUOTE_RE = /^>[ \t]?/gm
const MD_TASK_RE = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[[ xX]\][ \t]+/gm
const MD_LIST_RE = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/gm
const MD_HR_RE = /^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/gm
const MD_TABLE_SEPARATOR_RE = /^[ \t]*\|?[ \t:|-]+\|[ \t:|-]*$/gm
const MD_TABLE_ROW_RE = /^[ \t]*\|(.*)\|[ \t]*$/gm

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
}


/** HTML → 纯文本：`<br>` 与块级结尾换成换行，其余标签去掉。 */
export function htmlToPlainText(value: string): string {
  return value
    .replace(HTML_BR_RE, '\n')
    .replace(HTML_BLOCK_END_RE, '\n')
    .replace(HTML_BLOCK_TAG_RE, '')
    .replace(HTML_MEDIA_TAG_RE, '')
}

/**
 * 从 `start`（指向 `{` 或 `[`）开始找配对的结束符，返回结束符之后的下标。
 * 引号内的内容整体跳过，避免属性值里的括号把结构算错。
 */
function skipBalanced(value: string, start: number): number {
  let depth = 0
  let quote: string | null = null
  for (let i = start; i < value.length; i += 1) {
    const char = value[i]
    if (quote) {
      if (char === '\\') {
        i += 1
        continue
      }
      if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === '{' || char === '[') depth += 1
    else if (char === '}' || char === ']') {
      depth -= 1
      if (depth <= 0) return i + 1
    }
  }
  return value.length
}

/** 属性块：`{font="pingfang" size="14"}` 这种只含 `key=value`、没有中文的块（可跨行）。 */
function isAttributeBlock(value: string, start: number): boolean {
  if (value[start] !== '{') return false
  const block = value.slice(start, skipBalanced(value, start))
  return block.includes('=') && !/[\u4e00-\u9fa5]/.test(block)
}

/**
 * 剥掉 Milkdown 指令，**支持跨行与单冒号写法**（本仓库草稿里的真实形态）：
 *   - `:::block-style{align="center"}` … `:::` —— 容器围栏，只去围栏、留内容；
 *   - `::media{kind="image" title="…" photoId="…" width="784"}` —— 整块丢掉（图片另行统计）；
 *   - `:text-style[正文]{font="optima" size="14"}` / `::text-style[正文]` —— **只留方括号里的正文**，
 *     冒号数 1~3 都算，属性块可紧跟也可另起一行；
 *   - 独立成行的 `{font="pingfang" size="14"}` —— 丢掉；
 *   - `\~` 这类转义 —— 还原成字符本身。
 *
 * 只认「冒号 + 名字」后面紧跟 `[` 或 `{` 的形态，避免把 `时间: 12:00`、`http://…` 误当指令。
 * 单行正则处理不了这些块（属性常换行书写），漏掉就整段源码进正文。
 */
export function stripMilkdownDirectives(value: string): string {
  let out = ''
  let index = 0
  while (index < value.length) {
    const char = value[index]
    if (char === ':') {
      const match = /^:{1,}([A-Za-z][\w-]*)/.exec(value.slice(index))
      if (match) {
        const afterName = index + match[0].length
        const bracket = /^[ \t]*\[([\s\S]*?)\]/.exec(value.slice(afterName))
        const braceRightAfter = /^[ \t]*\{/.exec(value.slice(afterName))
        if (bracket || braceRightAfter) {
          let next = afterName
          let inner = ''
          if (bracket) {
            inner = bracket[1]
            next += bracket[0].length
          }
          const brace = /^[ \t]*\{/.exec(value.slice(next))
          if (brace) next = skipBalanced(value, next + brace[0].length - 1)
          if (inner) out += inner
          index = next
          continue
        }
      }
    }
    if (char === '{' && isAttributeBlock(value, index)) {
      index = skipBalanced(value, index)
      continue
    }
    // 转义：`\~` → `~`（草稿里存的是转义后的文本）
    if (char === '\\' && index + 1 < value.length) {
      out += value[index + 1]
      index += 2
      continue
    }
    out += char
    index += 1
  }
  return out
}

/** Markdown → 纯文本：去掉标记，保留文字与段落。 */
export function markdownToPlainText(value: string): string {
  return (
    stripMilkdownDirectives(value)
      // 代码围栏标记行：内容保留，只去掉 ``` 与语言名
      .replace(FENCE_LINE_RE, '')
      // 指令行、以及紧随其后的 `{...}` 配置行（Milkdown 图片块 / Crepe 节点）
      .replace(DIRECTIVE_LINE_RE, '')
      .replace(DIRECTIVE_JSON_LINE_RE, '')
      .replace(STANDALONE_JSON_LINE_RE, '')
      // 图片整块丢掉（图片数另行统计，不该出现在正文文本里）
      .replace(MD_IMAGE_INLINE_RE, '')
      .replace(MD_IMAGE_REF_RE, '')
      // 分隔线 / 表格分隔行
      .replace(MD_HR_RE, '')
      .replace(MD_TABLE_SEPARATOR_RE, '')
      // 表格行：`| a | b |` → `a b`
      .replace(MD_TABLE_ROW_RE, (_match, row: string) =>
        row
          .split('|')
          .map((cell) => cell.trim())
          .filter(Boolean)
          .join(' '),
      )
      // 链接留文字
      .replace(MD_LINK_INLINE_RE, '$1')
      .replace(MD_LINK_REF_RE, '$1')
      // 混写在 Markdown 里的 HTML（Milkdown 允许）
      .replace(HTML_BR_RE, '\n')
      .replace(HTML_BLOCK_TAG_RE, '')
      .replace(HTML_MEDIA_TAG_RE, '')
      // 标题 / 引用 / 任务框 / 列表记号
      .replace(MD_HEADING_RE, '')
      .replace(MD_QUOTE_RE, '')
      .replace(MD_TASK_RE, '')
      .replace(MD_LIST_RE, '')
      // 强调：先成对去，再处理落单的 * 与 _（不碰词中间的，避免把 snake_case 拆开）
      .replace(/~~([^~\n]+)~~/g, '$1')
      .replace(/(\*\*|__)(.+?)\1/g, '$2')
      // 残留转义：`\~` / `\\~` → `~`（Milkdown 存的是转义后的文本，可能套两层；
      // 只吃「反斜杠 + 非字母数字」的组合，避免把 `C:\Users` 这类路径拆了）
      .replace(/\\(?=[^\w\s])/g, '')
      .replace(/\\(?=[^\w\s])/g, '')
      .replace(/(?<![\w*])\*(?!\s)([^*\n]+?)(?<!\s)\*(?![\w*])/g, '$1')
      .replace(/(?<![\w_])_(?!\s)([^_\n]+?)(?<!\s)_(?![\w_])/g, '$1')
      // 行内代码反引号
      .replace(/`+/g, '')
  )
}

/** 取该草稿里「有内容的那一份」正文：`editorType` 指向的先取，为空取另一个。 */
export function pickRichText(source: RichTextSource): string {
  const tiptap = typeof source.tiptapContent === 'string' ? source.tiptapContent : ''
  const milk = typeof source.milkContent === 'string' ? source.milkContent : ''
  if (source.editorType === 'mo-editor') {
    const mo = moContentToMarkdown(source.moContent)
    if (mo.trim()) return mo
    // mo-editor 记录为空时按其它记录回退，避免整篇空白
    return milk.trim() ? milk : tiptap
  }
  const preferMilk = source.editorType === 'milkdown'
  const first = preferMilk ? milk : tiptap
  const second = preferMilk ? tiptap : milk
  return first.trim() ? first : second.trim() ? second : first || second
}

/**
 * 富文本 → 纯文本（保留段落换行、去掉多余空行）。
 * 解析方式按内容判断，不看 `editorType` —— 见文件头注。
 */
export function richTextToPlainText(source: RichTextSource): string {
  const raw = pickRichText(source)
  if (!raw.trim()) return ''
  // 两步都做：先按 HTML 去标签、再按 Markdown 去标记。草稿里两种写法会混在一起
  // （Milkdown 正文里出现 `<br />` 很常见），按「像不像 HTML」二选一必然漏掉另一边。
  const stripped = markdownToPlainText(htmlToPlainText(raw))
  return decodeEntities(stripped)
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
}
