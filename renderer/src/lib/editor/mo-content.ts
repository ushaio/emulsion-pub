/**
 * 各编辑器「各自一条记录」的转换工具。
 *
 * - TipTap 的记录：`tiptapContent` / `tiptapContentJson`（HTML / JSON）
 * - Milkdown 的记录：`milkContent`（Markdown）
 * - mo-editor 的记录：`moContent`（MoEditor 原生文档模型 JSON）
 *
 * 三个编辑器各自保留自己的记录，互相不覆盖。每条记录写入时在 `contentUpdatedAt`
 * 里记下时间戳；切换编辑器时以「最近更新且内容非空的那条记录」为唯一真源，
 * 先转成 Markdown，再写入目标编辑器的格式。
 */

import { parseMarkdown, repairTextStyleDirectives, serializeMarkdown } from '@mo-gallery/mo-editor'
import type { MoDoc } from '@mo-gallery/mo-editor'
import { convertMarkdownToHtml } from '@mo-gallery/tiptap-editor/markdown-converter'
import { convertToMilkdown } from '@mo-gallery/milkdown/migration'
import { getMilkdownMedia } from '@mo-gallery/milkdown/media'
import type { EditorType } from '@mo-gallery/api-client'

/** 参与互转的三个编辑器（顺序固定，供遍历与稳定排序使用）。 */
export const CONTENT_EDITOR_KINDS: readonly EditorType[] = ['tiptap', 'milkdown', 'mo-editor']

export type ContentUpdatedAtMap = Partial<Record<EditorType, string>> | null | undefined

export interface ContentRecordSource {
  editorType: EditorType
  contentEditorTypes?: EditorType[]
  tiptapContent?: string | null
  tiptapContentJson?: unknown | null
  milkContent?: string | null
  moContent?: string | null
  contentUpdatedAt?: ContentUpdatedAtMap
}

type EditableRecordSource = ContentRecordSource & {
  editorType: EditorType
  contentEditorTypes: EditorType[]
}

/** Markdown → mo-editor 的原生文档记录（JSON 字符串）。 */
export function markdownToMoContent(markdown: string): string {
  try {
    return JSON.stringify(parseMarkdown(repairTextStyleDirectives(markdown)))
  } catch {
    return JSON.stringify(parseMarkdown(''))
  }
}

/** mo-editor 的原生文档记录 → Markdown（预览 / 发布 / 切换编辑器时用）。 */
export function moContentToMarkdown(moContent: string | null | undefined): string {
  if (!moContent) return ''
  try {
    const parsed = JSON.parse(moContent) as MoDoc
    if (parsed && parsed.type === 'doc' && Array.isArray(parsed.content)) {
      return serializeMarkdown(parsed)
    }
    return ''
  } catch {
    // 兼容把 Markdown 直接存进来的情况
    return repairTextStyleDirectives(moContent)
  }
}

/** 把 Milkdown 专有的行内/块级指令折成 TipTap 能理解的普通 Markdown。 */
function normalizeMilkdownDirectivesForTiptap(markdown: string): string {
  return markdown
    // :text-style[文字]{...} → 文字（去掉样式指令，保留文字）
    .replace(/:text-style\[((?:[^\]\\]|\\.)*)\]\{[^}]*\}/g, (_match, text: string) => text.replace(/\\([[\]])/g, '$1'))
    // :::text-style{...} ... ::: 容器标记 → 去掉标记，保留内部正文
    .replace(/^:::[\w-]+\{[^}]*\}\s*$/gm, '')
    .replace(/^:::\s*$/gm, '')
    // ::media{...} 媒体指令 → Markdown 图片 / 链接
    .replace(/^::media\{[^\n]*\}\s*$/gm, (line: string) => {
      const media = getMilkdownMedia(line)[0]
      if (!media) return ''
      const toImage = (src?: string, alt?: string) => src ? `![${(alt ?? '').replace(/[[\]]/g, '')}](${src})` : ''
      if (media.kind === 'image') return toImage(media.src, media.title)
      if (media.images?.length) {
        return media.images.map((image) => toImage(image.src, image.alt ?? undefined)).filter(Boolean).join('\n\n')
      }
      if (media.kind === 'link' && media.src) return `[${media.title ?? media.src}](${media.src})`
      return ''
    })
    .replace(/\n{3,}/g, '\n\n')
}

/** Markdown → TipTap 的 HTML 记录。 */
export function markdownToTiptapHtml(markdown: string): string {
  try {
    return convertMarkdownToHtml(normalizeMilkdownDirectivesForTiptap(markdown))
  } catch {
    return markdown
  }
}

/** 某条记录（按编辑器类型取对应字段）→ Markdown。 */
export function recordToMarkdown(source: ContentRecordSource, kind: EditorType): string {
  if (kind === 'milkdown') return repairTextStyleDirectives(source.milkContent ?? '')
  if (kind === 'mo-editor') return repairTextStyleDirectives(moContentToMarkdown(source.moContent))
  // TipTap：HTML / JSON → Markdown（与「转换到 Milkdown」同一套解析）
  return convertToMilkdown({
    tiptapContent: source.tiptapContent ?? '',
    tiptapContentJson: source.tiptapContentJson ?? null,
  })
}

/** 编辑器当前输出的实时内容 → Markdown（TipTap 输出 HTML，其余输出 Markdown）。 */
export function liveContentToMarkdown(kind: EditorType, raw: string): string {
  if (kind === 'tiptap') {
    return convertToMilkdown({ tiptapContent: raw, tiptapContentJson: null })
  }
  return repairTextStyleDirectives(raw)
}

/** 某条记录是否有实质内容。 */
export function hasRecordContent(source: ContentRecordSource, kind: EditorType): boolean {
  if (kind === 'tiptap') {
    return Boolean((source.tiptapContent ?? '').trim()) || source.tiptapContentJson != null
  }
  if (kind === 'milkdown') return Boolean((source.milkContent ?? '').trim())
  return Boolean(moContentToMarkdown(source.moContent).trim())
}

function timestampOf(source: ContentRecordSource, kind: EditorType): number {
  const raw = source.contentUpdatedAt?.[kind]
  if (!raw) return Number.NEGATIVE_INFINITY
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY
}

/**
 * 选出这篇文章的「最新版本」记录。
 *
 * 规则：
 * 1. 有 `contentUpdatedAt` 时，取时间戳最大的记录（同为最大时优先 `editorType` 指向的那条，
 *    且优先有内容的记录）；
 * 2. 没有任何时间戳（历史数据）时，优先 `editorType` 指向的记录；它为空再依次兜底
 *    milkdown → tiptap → mo-editor。
 */
export function latestEditorRecord(source: ContentRecordSource): { editorType: EditorType; markdown: string } {
  const maxTs = Math.max(...CONTENT_EDITOR_KINDS.map((kind) => timestampOf(source, kind)))
  let chosen: EditorType
  if (maxTs > Number.NEGATIVE_INFINITY) {
    const newest = CONTENT_EDITOR_KINDS.filter((kind) => timestampOf(source, kind) === maxTs)
    const newestWithContent = newest.filter((kind) => hasRecordContent(source, kind))
    const pool = newestWithContent.length > 0 ? newestWithContent : newest
    chosen = pool.includes(source.editorType) ? source.editorType : pool[0]
  } else if (hasRecordContent(source, source.editorType)) {
    chosen = source.editorType
  } else if (hasRecordContent(source, 'milkdown')) {
    chosen = 'milkdown'
  } else if (hasRecordContent(source, 'tiptap')) {
    chosen = 'tiptap'
  } else if (hasRecordContent(source, 'mo-editor')) {
    chosen = 'mo-editor'
  } else {
    chosen = source.editorType
  }
  return { editorType: chosen, markdown: recordToMarkdown(source, chosen) }
}

/** 当前最新记录 → Markdown（tiptap 记录也会转换；预览 / 发布 / 纯文本等消费端统一入口）。 */
export function editorRecordMarkdown(source: ContentRecordSource): string {
  return latestEditorRecord(source).markdown
}

function recordPatch(kind: EditorType, markdown: string): Record<string, unknown> {
  if (kind === 'tiptap') return { tiptapContent: markdownToTiptapHtml(markdown), tiptapContentJson: null }
  if (kind === 'mo-editor') return { moContent: markdownToMoContent(markdown) }
  return { milkContent: markdown }
}

/**
 * 把编辑器当前输出写回它自己的记录，并刷新该记录的更新时间。
 *
 * `content` 的格式由编辑器决定：TipTap 是 HTML，Milkdown / mo-editor 是 Markdown。
 * 其它编辑器的记录保持不动。
 */
export function withEditorContent<T extends EditableRecordSource>(
  story: T,
  content: string,
  options: { editorType?: EditorType; json?: unknown; now?: string } = {},
): T {
  const kind = options.editorType ?? story.editorType
  const now = options.now ?? new Date().toISOString()
  const types = story.contentEditorTypes ?? []
  const contentEditorTypes = types.includes(kind) ? types : [...types, kind]
  const contentUpdatedAt: ContentUpdatedAtMap = { ...(story.contentUpdatedAt ?? {}), [kind]: now }

  if (kind === 'tiptap') {
    return {
      ...story,
      tiptapContent: content,
      tiptapContentJson: options.json ?? null,
      contentEditorTypes,
      contentUpdatedAt,
    } as T
  }
  if (kind === 'mo-editor') {
    return {
      ...story,
      moContent: markdownToMoContent(content),
      contentEditorTypes,
      contentUpdatedAt,
    } as T
  }
  return {
    ...story,
    milkContent: content,
    contentEditorTypes,
    contentUpdatedAt,
  } as T
}

/** 兼容旧名：写回当前编辑器记录并刷新时间（TipTap 传 HTML，其余传 Markdown）。 */
export function withEditorMarkdown<T extends EditableRecordSource>(
  story: T,
  markdown: string,
  editorType: EditorType = story.editorType,
  now?: string,
): T {
  return withEditorContent(story, markdown, { editorType, now })
}

/**
 * 切换编辑器时生成新的文章记录。
 *
 * 先确定源版本：
 * - 当前打开的编辑器若就是最近更新的记录（或还没有任何时间戳），它的实时内容 `liveContent`
 *   会被写回自己的记录并刷新时间，作为唯一真源；
 * - 若另一条记录的更新时间严格晚于当前编辑器记录（例如刚从别处同步/恢复），以那条最新记录为准。
 *
 * 然后把源版本转成 Markdown，写入目标编辑器的格式，刷新目标记录时间并更新 `editorType`。
 * 调用方需注意：转换结果必须由用户手动保存，不得触发自动保存。
 */
export function withSwitchedEditor<T extends EditableRecordSource>(
  story: T,
  next: EditorType,
  liveContent?: string,
  now: string = new Date().toISOString(),
): T {
  const currentKind = story.editorType
  const hasLive = typeof liveContent === 'string'
  const latest = latestEditorRecord(story)
  const otherIsNewer =
    latest.editorType !== currentKind && timestampOf(story, latest.editorType) > timestampOf(story, currentKind)

  let base: T = story
  let sourceMarkdown: string

  if (hasLive && !otherIsNewer) {
    // 当前编辑器实时内容是最新版本：写回当前记录并刷新时间
    base = withEditorContent(story, liveContent, { editorType: currentKind, now })
    if (next === currentKind) return base
    sourceMarkdown = liveContentToMarkdown(currentKind, liveContent)
  } else {
    sourceMarkdown = latest.markdown
    if (next === currentKind && latest.editorType === currentKind) return story
  }

  const targetPatch = recordPatch(next, sourceMarkdown)
  const types = base.contentEditorTypes ?? []
  const contentEditorTypes = types.includes(next) ? types : [...types, next]
  const contentUpdatedAt: ContentUpdatedAtMap = { ...(base.contentUpdatedAt ?? {}), [next]: now }

  return {
    ...base,
    ...targetPatch,
    editorType: next,
    contentEditorTypes,
    contentUpdatedAt,
  } as T
}