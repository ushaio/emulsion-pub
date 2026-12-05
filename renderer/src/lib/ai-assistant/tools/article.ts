/**
 * 文章工作区的只读工具：让 Agent 自己去找文章、读正文，而不是反问用户「你把文章贴进来」。
 *
 * 背景（2026-10 用户报障）：内建模型的工具循环跑在前端（见 docs/ai-floating-ball.md），
 * 而「有哪些文章、正文写了什么」只有 Go 侧知道（文章工作区是磁盘目录，一篇文章一个
 * 文件夹）。没有这两个工具时，用户一句「最近写的文章」，助手手里一个工具都没有，
 * 只能反过来要求用户粘贴 —— 那正是当时的原始现象。
 *
 * 只读：ListArticles / ReadArticle 都不写盘。
 *
 * 返回值不用手动拆解：Wails 绑定返回的是 class 实例（`AiArticleDetailDTO`，其 `assets`
 * 还是 `AiArticleAssetDTO` 实例），而 AI SDK 的消息 schema 只接受纯 JSON —— 这里展开成
 * `{...article}` 也去不掉嵌套的实例。共享层会统一净化工具返回值（ai-agent 的
 * runtime/vercel-ai/tool-output.ts），所以本文件只需保证返回的是普通对象集合即可。
 */
import type { EditorAiRuntimeTool } from '@mo-gallery/ai-agent'
import { ListArticles, ReadArticle } from '@/../bindings/mo-gallery-desktop/app'

export const LIST_ARTICLES_TOOL = 'list_articles'
export const READ_ARTICLE_TOOL = 'read_article'

/** 正文单次最多返回多少字符：整篇塞进上下文会挤掉对话本身。 */
export const ARTICLE_BODY_DEFAULT_LIMIT = 12000
export const ARTICLE_BODY_MAX_LIMIT = 40000
/** 与 Go 侧 aiArticleMaxLimit / aiArticleDefaultLimit 一致：按发布状态筛选时先取满再筛再截。 */
const ARTICLE_LIST_MAX_LIMIT = 200
const ARTICLE_LIST_DEFAULT_LIMIT = 20

const LIST_ARTICLES_DESCRIPTION = [
  'List the articles in the user\'s local article workspace, newest first.',
  'Each item carries the stable key, title, kind (story/blog/quick_story), category, tags, content date, isPublished, word count, asset count, the absolute path of its on-disk folder, and a short excerpt.',
  'count is the number returned, not the total number of articles in the workspace.',
  'isPublished === false means the article has not been published. Pass published: false to get only unpublished articles, true for only published ones; omit for both. When the user asks to publish, work from the exact list returned by published: false.',
  'story, blog and quick_story are all articles: include every returned unpublished item, not only story drafts. Never claim two articles are duplicates from their titles alone; compare their excerpts or read both with read_article.',
  'Pass query to filter by keyword — it matches the title, category, tags, content date and the body text, and the excerpt then centers on the hit.',
  'Call this instead of asking the user to paste an article: it is how you find out what they have written.',
  'Only when the request actually refers to their articles. A bare number, a stray word or a fragment with no task in it is not a search: ask the user what they want instead of guessing.',
  'Then call read_article with one of the returned keys to read an actual body.',
].join(' ')

const LIST_ARTICLES_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    query: {
      type: 'string',
      description: 'Optional keyword to filter by, e.g. "山谷" or "十月". Matches title, category, tags and body text.',
    },
    published: {
      type: 'boolean',
      description: 'Only return articles by publish state: false for unpublished drafts, true for published ones. Omit for both.',
    },
    limit: {
      type: 'integer',
      description: 'Maximum number of articles to return. Default 20, maximum 200.',
    },
  },
  additionalProperties: false,
}

const READ_ARTICLE_DESCRIPTION = [
  'Read one article: its metadata, its full body text, and the list of assets it uses.',
  'Pass the key returned by list_articles. The body is Markdown when available (bodyFormat "markdown"), otherwise the editor\'s own snapshot.',
  'Long bodies are truncated; the result then carries bodyOffset / bodyChars / bodyTruncated — call again with offset = bodyOffset + bodyChars to continue reading.',
  'Do not invent article content: if you have not read it with this tool, say so.',
].join(' ')

const READ_ARTICLE_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    key: {
      type: 'string',
      // 不要给具体的示例 key：模型会把示例当成真 key 直接传进来（2026-10-28 实测，
      // 它直接抄了示例里的 key，白白失败一轮）。
      description: 'The exact `key` value returned by list_articles. Call list_articles first; never guess or reuse an example key.',
    },
    offset: {
      type: 'integer',
      description: 'Character offset into the body; omit to start at the beginning.',
    },
    limit: {
      type: 'integer',
      description: `Maximum characters to return. Default ${ARTICLE_BODY_DEFAULT_LIMIT}, maximum ${ARTICLE_BODY_MAX_LIMIT}.`,
    },
  },
  required: ['key'],
  additionalProperties: false,
}

/** 注入本轮用户消息尾部的一句话：工具在不在这里，只有宿主知道，模型看不见。 */
export const ARTICLE_TOOLS_HINT = [
  'The user\'s own articles live in a local workspace and the tools list_articles and read_article read them.',
  'Call list_articles first whenever the request refers to their articles, drafts or writing ("我最近写的文章", "帮我看看我的稿子"), instead of asking them to paste anything.',
  'A message with no task in it (a bare number, a stray word) is not a reference to their articles: do not search to find out what it means and do not pick an article to work on — ask what they want.',
].join(' ')

export async function executeListArticles(args: unknown): Promise<unknown> {
  const value = args && typeof args === 'object' ? (args as Record<string, unknown>) : {}
  const query = typeof value.query === 'string' ? value.query.trim() : ''
  const published = typeof value.published === 'boolean' ? value.published : undefined
  const limit = typeof value.limit === 'number' && value.limit > 0 ? Math.floor(value.limit) : 0
  try {
    // 按发布状态筛选时先按上限取再筛：只取 limit 篇再筛，会被最近若干篇已发布
    // 文章把草稿挤出窗口，正好造出「漏列一篇」的错。
    const articles = await ListArticles(published === undefined ? limit : ARTICLE_LIST_MAX_LIMIT, query)
    const matched = published === undefined
      ? articles
      : articles.filter(article => article.isPublished === published)
    const result = limit > 0
      ? matched.slice(0, limit)
      : published === undefined ? matched : matched.slice(0, ARTICLE_LIST_DEFAULT_LIMIT)
    return {
      count: result.length,
      ...(published === undefined ? {} : { published }),
      query: query || undefined,
      articles: result.map((article) => ({ ...article })),
      note: result.length === 0
        ? published === false
          ? '没有未发布的文章。'
          : published === true
            ? '没有已发布的文章。'
            : '没有找到文章。文章工作区可能是空的，或者关键词没命中 —— 换个关键词再试，或直接问用户。'
        : undefined,
    }
  } catch (cause) {
    return { error: cause instanceof Error ? cause.message : '读取文章列表失败' }
  }
}

export async function executeReadArticle(args: unknown): Promise<unknown> {
  const value = args && typeof args === 'object' ? (args as Record<string, unknown>) : {}
  const key = typeof value.key === 'string' ? value.key.trim() : ''
  if (!key) return { error: '缺少 key：请先用 list_articles 找到要读的文章，再把它返回的 key 传进来。' }
  const offset = typeof value.offset === 'number' && value.offset > 0 ? Math.floor(value.offset) : 0
  const requested = typeof value.limit === 'number' && value.limit > 0 ? Math.floor(value.limit) : ARTICLE_BODY_DEFAULT_LIMIT
  const limit = Math.min(requested, ARTICLE_BODY_MAX_LIMIT)
  try {
    const article = await ReadArticle(key)
    if (!article) return { error: `没有找到这篇文章：${key}` }
    const body = article.body ?? ''
    const slice = body.slice(offset, offset + limit)
    const bodyChars = slice.length
    const fullyRead = offset === 0 && bodyChars >= body.length
    return {
      ...article,
      body: slice,
      bodyChars,
      bodyOffset: offset,
      bodyTotalChars: body.length,
      bodyTruncated: !fullyRead && offset + bodyChars < body.length,
      note: !fullyRead && offset + bodyChars < body.length
        ? `正文还没读完，继续读就把 offset 设为 ${offset + bodyChars}。`
        : undefined,
    }
  } catch (cause) {
    return { error: cause instanceof Error ? cause.message : '读取文章失败' }
  }
}

/**
 * 给内建模型装文章工具。
 *
 * 只要模型支持工具调用就装上：文章在任何页面都可能被提到（AI 助手页、浮窗），
 * 而这两个工具是只读的，误调一次也只是白读一次。
 */
export function buildArticleTools(): Record<string, EditorAiRuntimeTool> {
  return {
    [LIST_ARTICLES_TOOL]: {
      description: LIST_ARTICLES_DESCRIPTION,
      inputSchema: LIST_ARTICLES_INPUT_SCHEMA as unknown as Record<string, unknown>,
      execute: async (value: unknown) => executeListArticles(value),
    },
    [READ_ARTICLE_TOOL]: {
      description: READ_ARTICLE_DESCRIPTION,
      inputSchema: READ_ARTICLE_INPUT_SCHEMA as unknown as Record<string, unknown>,
      execute: async (value: unknown) => executeReadArticle(value),
    },
  }
}
