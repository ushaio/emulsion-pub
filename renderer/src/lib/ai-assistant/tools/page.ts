/**
 * 「当前页面」这两个工具（读 + 改）的两副面孔，共用同一份定义与同一个执行体：
 *
 * - 内建 / 桌面模型：作为首方 runtime 工具进工具循环（`buildPageContextTools`，在
 *   `editor-ai-local.ts` 里与 Agent 扩展工具合并）；
 * - 外部 CLI（Claude Code / Codex / opencode）：走 Go 侧的 desktop MCP server，
 *   由 `page-mcp-bridge.ts` 在渲染层回答同名工具。
 *
 * 两边的名称、描述、入参与返回值必须一致 —— 否则「同一个工具」在不同 Agent 下的行为不同，
 * 用户换一个 Agent 就得重新学一遍怎么用。
 *
 * 注意这里不是「把正文塞进用户消息」：用户只要提问，AI 自己去调这些工具读。读不到就不问，
 * 读得到也不会污染对话框。
 */
import type { EditorAiRuntimeTool } from '@mo-gallery/ai-agent'
import { applyArticlePageEdit, hasArticlePageContext, hasArticlePageWriter, readArticlePageContext } from '@/lib/ai-assistant/page/context'
import {
  ARTICLE_SNAPSHOT_DEFAULT_LIMIT,
  ARTICLE_SNAPSHOT_MAX_LIMIT,
  buildArticleSnapshot,
} from '@/lib/ai-assistant/page/snapshot'

/** 工具名：Go 侧 MCP 里是 `mcp__desktop__page_read_context`，名字必须与之一致。 */
export const PAGE_READ_CONTEXT_TOOL = 'page_read_context'

export const PAGE_READ_CONTEXT_DESCRIPTION = [
  'Read the page the user currently has open in the desktop app.',
  'For an article this returns its title, the absolute path of its on-disk folder (the body is content/milkdown.md and dragged-in local files live in assets/), the Markdown body, and the images referenced by the body.',
  'Call it whenever the user refers to "this article", "my draft" or "the current page" instead of asking them to paste the content.',
  'Long bodies come back truncated together with the offset to continue from.',
].join(' ')

export const PAGE_READ_CONTEXT_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    offset: {
      type: 'integer',
      description: 'Character offset into the snapshot text; omit to start at the beginning.',
    },
    limit: {
      type: 'integer',
      description: `Maximum characters to return. Default ${ARTICLE_SNAPSHOT_DEFAULT_LIMIT}, maximum ${ARTICLE_SNAPSHOT_MAX_LIMIT}.`,
    },
  },
  additionalProperties: false,
}

/**
 * 注入到本轮用户消息尾部的一句话：工具在不在这里，只有宿主知道，模型看不见。
 *
 * 追加到最后一条用户消息而不是 system（与 Agent 扩展上下文同样的理由）：system 前缀每轮
 * 变化会让 prefix cache 永远命中不了。
 */
export const PAGE_CONTEXT_TOOL_HINT = [
  'The user has a document open in the desktop editor and the page_read_context tool reads it.',
  'Call that tool first whenever the request refers to the open document, instead of asking the user to paste it.',
].join(' ')

/** 工具名：与 Go 侧 MCP 里的 `mcp__desktop__page_apply_edit` 同名。 */
export const PAGE_APPLY_EDIT_TOOL = 'page_apply_edit'

export const PAGE_APPLY_EDIT_DESCRIPTION = [
  'Edit the article the user has open in the desktop editor, in place.',
  'Pass the rewritten Markdown as `replace`, plus a target: `find` — a snippet of the current body copied verbatim (plain text, blocks joined by blank lines) — or `scope: "document"` to replace the whole article.',
  'Use scope "document" for global requests ("polish this"); it is the only way to get a whole-article diff. `find` must match exactly one place; if it matches none, or more than once, nothing is changed and the error explains why.',
  'The app shows the user a word-level diff before/after and only writes when they confirm, so call this instead of telling the user what to change.',
  'Return value tells you what happened: a confirmed replacement, a refusal, or the user cancelling.',
].join(' ')

export const PAGE_APPLY_EDIT_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    find: {
      type: 'string',
      description: 'The existing text to replace: copied verbatim from the body (before calling page_read_context), unique within the document. Omit when scope is "document".',
    },
    replace: {
      type: 'string',
      description: 'The replacement text, in Markdown. Must be the complete rewrite of the target range (the whole article when scope is "document"). Pass the Markdown itself — no ```milkdown fence.',
    },
    label: {
      type: 'string',
      description: 'Short action name shown in the confirmation dialog, e.g. "Polished opening".',
    },
    scope: {
      type: 'string',
      enum: ['document'],
      description: 'Pass "document" to replace the whole article — required for global requests like "polish this", because the diff is then the entire article.',
    },
  },
  required: ['replace'],
  additionalProperties: false,
}

/** 只有存在写通道时才注入；读得到 ≠ 改得了（只读模式、编辑器未就绪时是后者）。 */
export const PAGE_EDIT_TOOL_HINT = [
  'Writing changes back into the open document is done with page_apply_edit: pass the rewritten Markdown as `replace` together with either `find` (a snippet copied verbatim from the body) or `scope: "document"` for the whole article.',
  'A plain request such as "polish this" is an instruction to act, and it means the whole article: write the revised Markdown as your reply body, then call page_apply_edit with `scope: "document"` and that same Markdown as `replace`, in the same turn. Use `find` instead only when the user pointed at one sentence or paragraph.',
  'Put that reply body inside a ```milkdown fenced code block: the chat panel renders blocks with that tag through the same renderer as the editor preview, so the user sees formatted text (headings, image cards, captions) instead of raw Markdown. The `replace` argument carries the same Markdown without the fence.',
  'Do not answer with a plan, a list of suggestions, or a question like "shall I apply it?" — the tool call IS the confirmation step: the app then shows a word-level before/after diff and writes only after the user confirms.',
  'Read the body with page_read_context first unless it is already in this conversation, and copy the ::media{...} directives through unchanged — a missing one deletes that image card and the whole edit is rejected.',
  'Only ask a question first when a fact only the user knows is missing, or when the target genuinely cannot be inferred; then ask once, in one sentence. Do not write content/milkdown.md on disk as a way to edit the open article — that file is only read at load time.',
  'After the tool returns, reply in one or two sentences about what changed. Do not paste the article again and do not ask "anything else?".',
].join(' ')

/**
 * 工具执行体：两副面孔共用，交给模型的就是那段可读快照。
 */
export async function executePageReadContext(args: unknown): Promise<string> {
  const value = args && typeof args === 'object' ? args as Record<string, unknown> : {}
  const context = await readArticlePageContext()
  if (!context) return '当前应用里没有打开任何可读页面。'
  return buildArticleSnapshot(context, {
    offset: typeof value.offset === 'number' ? value.offset : undefined,
    limit: typeof value.limit === 'number' ? value.limit : undefined,
  }).text
}

/**
 * 工具执行体：按原文定位替换，用户确认后才落盘。
 *
 * 返回值是给模型的一句话，不是给用户看的界面文案 —— 它要能据此决定下一步（补上下文、
 * 缩小范围、或者就此收手），所以失败原因必须具体到「哪里不满足」。
 */
export async function executePageApplyEdit(args: unknown): Promise<string> {
  const value = args && typeof args === 'object' ? args as Record<string, unknown> : {}
  const find = typeof value.find === 'string' ? value.find : ''
  const replace = typeof value.replace === 'string' ? value.replace : ''
  const label = typeof value.label === 'string' ? value.label : undefined
  const scope = value.scope === 'document' ? 'document' as const : undefined
  if (!scope && !find.trim()) return '没有改动：find 不能为空，要给出正文里原样存在的一段文字；整篇改写请传 scope: "document"。'
  if (!replace.trim()) return '没有改动：replace 不能为空，要给出替换后的文字。'
  const result = await applyArticlePageEdit({ find, replace, label, scope })
  if (result.ok) return '已替换正文，用户在浮窗里确认过这次改动；撤销一步即可回到原样。'
  if (result.cancelled) return '用户放弃了这次修改，正文没有变化。不要自动重试，先问清楚要改成什么样。'
  return `没有改动：${result.reason ?? '原因未知。'}`
}

/**
 * 给内建模型装工具。
 *
 * 能力面统一之后，这两个工具始终摆在模型面前：不在文章编辑页时执行体会回一句
 * 「当前没有打开的页面」，模型据此请用户先打开文章，而不是假装自己能改。页面可读
 * 但正文只读时，写入会由执行体给出具体原因。
 */
export function buildPageContextTools(): Record<string, EditorAiRuntimeTool> {
  return {
    [PAGE_READ_CONTEXT_TOOL]: {
      description: PAGE_READ_CONTEXT_DESCRIPTION,
      inputSchema: PAGE_READ_CONTEXT_INPUT_SCHEMA as unknown as Record<string, unknown>,
      execute: async (value: unknown) => executePageReadContext(value),
    },
    [PAGE_APPLY_EDIT_TOOL]: {
      description: PAGE_APPLY_EDIT_DESCRIPTION,
      inputSchema: PAGE_APPLY_EDIT_INPUT_SCHEMA as unknown as Record<string, unknown>,
      execute: async (value: unknown) => executePageApplyEdit(value),
    },
  }
}

/** 本轮要追加到用户消息尾部的工具提示：无论页面开没开都说明当前状态。 */
export function buildPageToolsHint(): string {
  const canRead = hasArticlePageContext()
  const canWrite = hasArticlePageWriter()
  return [
    canRead
      ? PAGE_CONTEXT_TOOL_HINT
      : 'No document is open in the editor right now. page_read_context and page_apply_edit are available but will report that; ask the user to open the article they mean (or find it with list_articles / read_article) before promising an edit.',
    canRead && !canWrite
      ? 'The open page is read-only right now, so page_apply_edit cannot write to it; say so instead of pretending the change landed.'
      : '',
    canWrite ? PAGE_EDIT_TOOL_HINT : '',
  ].filter(Boolean).join('\n\n')
}
