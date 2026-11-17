/**
 * article_propose_draft 工具：把聊天里已经展示过的成文落为本地草稿。
 *
 * 为什么是工具而不是消息上的一个按钮：成文是 Agent 驱动的流程（与 page_apply_edit
 * 同一个思路）——模型把文章写进 ```milkdown 围栏块让用户看见成品，同一轮调本工具，
 * 应用弹出预览确认卡，用户点「存为文章」才真正创建。工具调用就是确认步，模型不需要
 * （也不应该）再问一句「要保存吗」。
 *
 * 与 page-tools.ts 相同的两副面孔：
 *
 * - 内建 Agent：`buildArticleDraftTools({conversationId})` 在 `editor-ai-local.ts` 注册，
 *   执行时带 conversationId（预览卡要挂在正确的对话下）；
 * - 外部 CLI（Claude Code / Codex / opencode / DSH）：Go 侧 desktop MCP 目录宣传同名
 *   工具，`page-mcp-bridge.ts` 转发到这里执行，conversationId 记空串（任何宿主都接）。
 *
 * 两边的名称、描述与入参 schema 必须一致 —— 改一边必须同步另一边。
 */
import type { EditorAiRuntimeTool } from '@mo-gallery/ai-agent'
import {
  hasArticleDraftSurface,
  requestArticleDraft,
} from '@/lib/ai-assistant/draft/article'
import { countMediaWithoutSource } from './media-guard'

/** 工具名：与 Go 侧 MCP 目录（`mcp__desktop__article_propose_draft`）一致。 */
export const ARTICLE_PROPOSE_DRAFT_TOOL = 'article_propose_draft'

/** 与 Go 侧目录逐字一致的描述（`services/desktop_mcp.go` DesktopMCPArticleProposeDraft）。 */
export const ARTICLE_PROPOSE_DRAFT_DESCRIPTION = [
  'Save the finished article as a new local draft in the Emulsion desktop app.',
  'Pass the article Markdown as `markdown` (image cards as ::media{...} directives, src/photoId copied verbatim from the conversation) and a short `title`.',
  'Only include a ::media directive for an image whose src or photoId you actually have; never emit an empty placeholder directive.',
  'When the piece is a rewrite of an article the user already owns, also pass that article\'s exact `key` (as returned by list_articles) as `sourceKey`: the app then shows the original and the rewrite side by side and the user can save over the original or save a copy.',
  'Show the same article to the user first, inside a fenced block tagged milkdown so the chat panel renders it as formatted text; the `markdown` argument takes the same content without the fence.',
  'The fence contains the article only, starting with its `# title` line — lead-in and closing words stay OUTSIDE the fence as normal chat text.',
  'The app shows a preview card and creates the local draft only after the user confirms, so the result reports created, refused (with the reason) or cancelled.',
].join(' ')

export const ARTICLE_PROPOSE_DRAFT_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    title: {
      type: 'string',
      description: 'Article title. Short, in the user\'s language.',
    },
    markdown: {
      type: 'string',
      description: 'The complete article in Markdown, ::media{src="..." photoId="..."} directives for images. Pass the Markdown itself, without the milkdown code fence.',
    },
    sourceKey: {
      type: 'string',
      description: 'The exact `key` of the existing article this rewrite is based on, as returned by list_articles / read_article. Omit for a brand-new piece; never guess.',
    },
  },
  required: ['title', 'markdown'],
  additionalProperties: false,
}

/** 注入到最后一条用户消息尾部的提示：成文别留在聊天里，落稿是流程的一部分。 */
export const ARTICLE_DRAFT_TOOL_HINT = [
  'When the article is finished and the user expects a draft (a one-shot generation, or they asked to save it), reply in a fixed three-part shape: one or two lead-in sentences OUTSIDE the fence, then the article alone inside a ```milkdown fenced block whose first line is the `# title`, then optionally one closing sentence outside the fence. Never put conversational text inside the fence — the chat renders the fence through the article preview and everything else as normal chat.',
  'Call article_propose_draft in the same turn with that same Markdown as "markdown" and a short "title" — the tool call is the confirmation step, do not ask first.',
  'If you rewrote an article the user already owns (you read it with list_articles / read_article), pass its exact `key` as "sourceKey" so the app can show the original next to the rewrite; omit it only for a brand-new piece.',
].join(' ')

/**
 * 工具执行体：两副面孔共用。返回值是给模型的一句话——它能据此决定收尾还是补救，
 * 所以失败原因必须具体。
 */
export async function executeArticleProposeDraft(
  args: unknown,
  context: { signal?: AbortSignal; toolCallId?: string } | undefined,
  conversationId = '',
  anchorMessageId = '',
): Promise<string> {
  const value = args && typeof args === 'object' ? args as Record<string, unknown> : {}
  const title = typeof value.title === 'string' ? value.title.trim() : ''
  const markdown = typeof value.markdown === 'string' ? value.markdown.trim() : ''
  const sourceKey = typeof value.sourceKey === 'string' ? value.sourceKey.trim() : ''
  if (!title) return '没有落稿：title 不能为空。'
  if (!markdown) return '没有落稿：markdown 不能为空，要给出完整的文章正文。'
  // 图片卡的 src 是模型最容易「编」的地方：指令存在但属性残缺，草稿里就是一张裂图。
  // 这里只拦最离谱的（整张卡拿不到任何图片地址），属性合法性交给渲染器与用户预览。
  // 判定必须按解析后的媒体节点做：拼图的地址在 images 的 JSON 里，按行找 `src=` 会把
  // 合法拼图误判成裂图（见 media-guard.ts）。
  const brokenMedia = countMediaWithoutSource(markdown)
  if (brokenMedia > 0) {
    return `没有落稿：有 ${brokenMedia} 条 ::media 指令缺少可用的图片地址。单图需要 src（或 photoId），拼图需要 images 里至少一项带 src / photoId。请从对话给定的图片信息里原样复制。`
  }
  if (!hasArticleDraftSurface()) {
    return '没有落稿：当前没有可弹确认卡的聊天界面（用户可能没开对话面板）。请把文章保留在回复里，并说明稍后可在文章页手动新建粘贴。'
  }
  const settlement = await requestArticleDraft({
    id: context?.toolCallId || crypto.randomUUID(),
    conversationId,
    title,
    markdown,
    ...(sourceKey ? { sourceKey } : {}),
    ...(anchorMessageId ? { anchorMessageId } : {}),
    signal: context?.signal,
  })
  if (settlement.kind === 'created') {
    return `已创建本地草稿（${settlement.draftKey}），用户在预览卡里确认过；文章尚未发布，之后的发布由用户在文章页自行决定。`
  }
  if (settlement.kind === 'cancelled') {
    return '用户取消了这次落稿，草稿没有创建。不要自动重试，先问清楚要改哪里。'
  }
  return '没有落稿：确认卡超时未处理（用户可能离开了）。文章内容保留在对话里，用户回来后可再发起一次。'
}

/** 给内建模型装工具；预览卡没挂载时不装（装了也只能失败）。 */
export function buildArticleDraftTools(input: { conversationId: string; anchorMessageId?: string }): Record<string, EditorAiRuntimeTool> {
  if (!hasArticleDraftSurface()) return {}
  return {
    [ARTICLE_PROPOSE_DRAFT_TOOL]: {
      description: ARTICLE_PROPOSE_DRAFT_DESCRIPTION,
      inputSchema: ARTICLE_PROPOSE_DRAFT_INPUT_SCHEMA as unknown as Record<string, unknown>,
      execute: async (value: unknown, context) => executeArticleProposeDraft(
        value,
        context,
        input.conversationId,
        input.anchorMessageId ?? '',
      ),
    },
  }
}
