import { PHOTO_FORMATS } from '@/features/library/local/types'

/** 资源库白名单里的图片格式，加上常见扩展名别名（jpg→jpeg、heic→heif…）。 */
const IMAGE_EXTENSIONS = [...new Set([...PHOTO_FORMATS, 'jpg', 'jpe', 'tif', 'heic'])]
  .sort((left, right) => right.length - left.length)
  .join('|')

const FILE_NAME_BODY = `[^\\s()\\[\\]{}（）【】,，、;；:："'“”‘’<>/\\\\]+\\.(?:${IMAGE_EXTENSIONS})`
const INLINE_FILE_NAME = new RegExp(`^${FILE_NAME_BODY}$`, 'i')
const ANY_FILE_NAME = new RegExp(FILE_NAME_BODY, 'gi')
/** 前一个字符必须是空白或标点，避免把「是P1130915.JPG」整段当文件名。 */
const TEXT_FILE_NAME = new RegExp(
  `(^|[\\s([{（【“"'‘’、，,；;:：])(${FILE_NAME_BODY})(?=$|[\\s)\\]}）】、，,；;:。"'“”‘’<>])`,
  'gi',
)
/** 回复里经常只写相机文件名的主干（P1130924），不带扩展名。 */
const BARE_FILE_NAME = new RegExp(
  `(^|[\\s([{（【“"'‘’、，,；;:：])([A-Za-z][A-Za-z0-9_-]{2,})(?=$|[\\s)\\]}）】、，,；;:。"'“”‘’<>])`,
  'gi',
)

type MdNode = {
  type: string
  value?: string
  url?: string
  children?: MdNode[]
}

/** 行内代码是否整段就是一个图片文件名。 */
export function matchImageFileName(value: string): string | null {
  const match = INLINE_FILE_NAME.exec(value.trim())
  return match ? match[0] : null
}

/**
 * 从一条消息的 trace 里收集出现过的图片文件名。回复可能只写 `P1130924`，
 * 正文/工具结果里却是 `P1130924.JPG`，所以按主干再匹配一次。
 */
export function collectImageFileNames(value: unknown): ReadonlySet<string> {
  const names = new Set<string>()
  const visit = (item: unknown, depth: number) => {
    if (depth > 8) return
    if (typeof item === 'string') {
      for (const match of item.matchAll(ANY_FILE_NAME)) names.add(match[0].toLowerCase())
      return
    }
    if (!item || typeof item !== 'object') return
    if (Array.isArray(item)) {
      for (const entry of item) visit(entry, depth + 1)
      return
    }
    for (const [key, entry] of Object.entries(item)) {
      if ((key === 'fileName' || key === 'title' || key === 'alt' || key === 'name') && typeof entry === 'string') {
        const match = INLINE_FILE_NAME.exec(entry.trim())
        if (match) names.add(match[0].toLowerCase())
      }
      visit(entry, depth + 1)
    }
  }
  visit(value, 0)
  return names
}

type Match = { start: number, end: number, name: string }

function collectMatches(value: string, stems: ReadonlySet<string>): Match[] {
  const matches: Match[] = []
  for (const match of value.matchAll(TEXT_FILE_NAME)) {
    const name = match[2]
    if (!name) continue
    const start = (match.index ?? 0) + (match[1]?.length ?? 0)
    matches.push({ start, end: start + name.length, name })
  }
  for (const match of value.matchAll(BARE_FILE_NAME)) {
    const name = match[2]
    if (!name || !stems.has(name.toLowerCase())) continue
    const start = (match.index ?? 0) + (match[1]?.length ?? 0)
    matches.push({ start, end: start + name.length, name })
  }
  if (matches.length < 2) return matches
  const sorted = matches.sort((left, right) => left.start - right.start || right.end - left.end)
  const kept: Match[] = []
  for (const match of sorted) {
    if (kept.length > 0 && match.start < kept[kept.length - 1].end) continue
    kept.push(match)
  }
  return kept
}

function splitText(value: string, stems: ReadonlySet<string>): MdNode[] | null {
  const matches = collectMatches(value, stems)
  if (matches.length === 0) return null
  const nodes: MdNode[] = []
  let last = 0
  for (const match of matches) {
    if (match.start > last) nodes.push({ type: 'text', value: value.slice(last, match.start) })
    nodes.push({
      type: 'link',
      url: `#file-ref:${encodeURIComponent(match.name)}`,
      children: [{ type: 'text', value: match.name }],
    })
    last = match.end
  }
  if (last < value.length) nodes.push({ type: 'text', value: value.slice(last) })
  return nodes
}

function walk(node: MdNode, stems: ReadonlySet<string>) {
  if (!node.children) return
  for (let index = 0; index < node.children.length; index += 1) {
    const child = node.children[index]
    if (child.type === 'text') {
      const replacement = splitText(child.value ?? '', stems)
      if (!replacement) continue
      node.children.splice(index, 1, ...replacement)
      index += replacement.length - 1
      continue
    }
    if (child.type === 'link' || child.type === 'inlineCode' || child.type === 'code' || child.type === 'html') continue
    walk(child, stems)
  }
}

/** 把正文里的图片文件名转成 `#file-ref:<name>` 链接，交给 `a` 渲染器画预览。 */
export function remarkImageFileNames(options: { fileNames?: ReadonlySet<string> } = {}) {
  const stems = new Set<string>()
  for (const name of options.fileNames ?? []) stems.add(name.replace(/\.[^.]+$/, '').toLowerCase())
  return (tree: MdNode) => walk(tree, stems)
}
