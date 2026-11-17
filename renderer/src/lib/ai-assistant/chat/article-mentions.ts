import { ReadArticle } from '@/../bindings/mo-gallery-desktop/app'
import type { AiArticleSummaryDTO } from '@/../bindings/mo-gallery-desktop/models'
import type { AgentMentionCandidate } from '@/lib/agent/composer-mentions'

/**
 * 文章提及：在 AI 对话的输入框里用 `@文章:标题` 直接点名一篇文章，这一轮就围着它聊。
 *
 * 为什么是「文本 + 引用映射」而不是一枚 chip：chip 需要给输入框加一套新状态（选中后
 * 变成不可编辑的块、删除要额外处理），而 `@` 菜单本来就是插文本，文章顺着插文本这条
 * 路走，输入框、键盘操作、撤销全都是现成的。代价是 token 里只有标题 —— 标题会重名，
 * 所以选中的那一刻把「这枚 token 指向哪个 key」记进宿主的 Map，发送时按 token 原样
 * 匹配取回，不做任何文本解析。
 */

/** 一次最多列几篇文章：菜单是给人翻的，再多也翻不动；真要找某篇就打字筛。 */
export const ARTICLE_MENTION_LIMIT = 20

/** 候选列表右侧那枚短标签：只说「这是篇文章」，标题已经在左边了。 */
const ARTICLE_MENTION_TAG = '@文章'

/** 输入框里文章 token 的前缀。 */
export const ARTICLE_MENTION_PREFIX = `${ARTICLE_MENTION_TAG}:`

/** 标题在 token 里最多留多少个字：再长就把整句话挤没了，正文照样能读到全文。 */
const ARTICLE_MENTION_TITLE_MAX = 24

/** 一篇文章往提示词里塞多少字：长篇全文会把上下文挤爆，超了给个截断说明让它自己读。 */
const ARTICLE_MENTION_BODY_MAX = 12000

export type ArticleMentionRef = {
  key: string
  title: string
}

function articleKindLabel(kind: string, language: string): string {
  const zh = language === 'zh'
  switch (kind) {
    case 'blog':
      return zh ? '博客' : 'Blog'
    case 'story':
      return zh ? '故事' : 'Story'
    case 'quick_story':
      return zh ? '快速稿' : 'Quick story'
    default:
      return kind || (zh ? '文章' : 'Article')
  }
}

function articleMentionDate(article: AiArticleSummaryDTO): string {
  const raw = article.contentDate || article.updatedAtIso || article.createdAt || ''
  return raw.slice(0, 10)
}

/**
 * 文章标题 → 插进输入框的 token。标题里的换行/连续空白压成一个空格，否则一个 token
 * 会把输入框撑成好几行。
 */
export function articleMentionToken(title: string): string {
  const flat = (title || '').replace(/\s+/gu, ' ').trim() || '（无标题）'
  const short = flat.length > ARTICLE_MENTION_TITLE_MAX
    ? `${flat.slice(0, ARTICLE_MENTION_TITLE_MAX)}…`
    : flat
  return `${ARTICLE_MENTION_PREFIX}${short}`
}

/**
 * 文章列表 → `@` 菜单候选。`id` 用文章 key（发送时靠它读正文），`token` 只是列表右侧
 * 那枚短标签，真正插进输入框的是 `insert`（带标题）。
 */
export function buildArticleMentionCandidates(
  articles: AiArticleSummaryDTO[],
  language: string,
): AgentMentionCandidate[] {
  return articles.map(article => {
    const title = (article.title || '').trim() || (language === 'zh' ? '（无标题）' : 'Untitled')
    const meta = [
      articleKindLabel(article.kind, language),
      article.wordCount > 0
        ? (language === 'zh' ? `${article.wordCount} 字` : `${article.wordCount} words`)
        : '',
      articleMentionDate(article),
    ].filter(Boolean)
    return {
      id: article.key,
      kind: 'article' as const,
      label: title,
      description: meta.join(' · '),
      token: ARTICLE_MENTION_TAG,
      insert: articleMentionToken(title),
    }
  })
}

function articleMentionBlock(
  ref: ArticleMentionRef,
  detail: { title?: string; kind?: string; body?: string; wordCount?: number; folderPath?: string } | null,
): string {
  const title = (detail?.title || ref.title || '（无标题）').trim()
  const body = (detail?.body || '').trim()
  const header = [
    '【用户指定的文章】',
    `标题：${title}`,
    detail?.kind ? `类型：${detail.kind}` : '',
    `工作区键：${ref.key}`,
    detail?.folderPath ? `文件夹：${detail.folderPath}` : '',
    detail?.wordCount ? `字数：${detail.wordCount}` : '',
  ].filter(Boolean)
  const content = body.length > ARTICLE_MENTION_BODY_MAX
    ? `${body.slice(0, ARTICLE_MENTION_BODY_MAX)}\n\n（正文过长，以上只是开头部分；需要后面的内容请用 read_article 读取 ${ref.key}）`
    : body || '（这篇还没有正文）'
  return [...header, '', content, '【文章结束】'].join('\n')
}

/**
 * 本轮被点名的文章 → 拼进提示词的一段前缀。
 *
 * 返回的文本只进 `input.prompt`，不进 `userPrompt`：气泡里仍然只有用户自己写的那句话，
 * 而完整提示词会随 `metadata.modelPrompt` 存档，所以下一轮模型照样看得到正文。
 */
export async function buildArticleMentionContext(refs: ArticleMentionRef[]): Promise<string> {
  if (refs.length === 0) return ''
  const blocks = await Promise.all(refs.map(async ref => {
    try {
      const detail = await ReadArticle(ref.key)
      return articleMentionBlock(ref, detail)
    } catch (error) {
      console.warn('[AI mention] Failed to read article:', error)
      return articleMentionBlock(ref, null).replace(
        '【文章结束】',
        `（正文读取失败，请用 read_article 读取 ${ref.key}）\n【文章结束】`,
      )
    }
  }))
  return `${blocks.join('\n\n')}\n\n以上是用户本轮点名要讨论的文章，回答请围绕它展开。\n\n`
}
