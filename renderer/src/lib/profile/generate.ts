/**
 * 从「文章叙事」生成个人画像。
 *
 * 材料来自文章工作区（Go 侧 `ListArticles` / `ReadArticle`，只读、不碰网络），
 * 生成走本机模型源 —— 与运营简报同一条通道（`generateEditorAiText` + 默认文本模型），
 * 因此不需要新的 Go 接口，也不需要把文章正文送到云端。
 *
 * 两条刻意保留的边界：
 *  1. **只读标题/标签/摘要 + 少量正文片段**，不把整批文章灌给模型：画像要的是
 *     「长期写什么」，不是某一篇的细节；塞满上下文只会让它复述文章。
 *  2. 模型返回的必须是 JSON。解析失败时**不猜**——由调用方决定把原文放进自述，
 *     并在界面上提示「这次没解析成结构化字段」，而不是把一段散文硬拆成字段。
 */
import { generateEditorAiText } from '@mo-gallery/ai-agent'

import { ListArticles, ReadArticle } from '@/../bindings/mo-gallery-desktop/app'
import type { AiArticleSummaryDTO } from '@/../bindings/mo-gallery-desktop/models'
import { getLocalEndpoint, resolveAgentRoleModel } from '@/lib/api/editor-ai-local'

/** 默认读几篇文章。再多对「写出我是谁」没有增量，只增加耗时。 */
export const PROFILE_ARTICLE_LIMIT = 8
/** 其中前几篇取正文片段：摘要已经能表达主题，正文用来判断语气。 */
export const PROFILE_BODY_ARTICLE_COUNT = 4
/** 每篇正文截断，避免单篇长文挤掉其它样本。 */
export const PROFILE_BODY_CHARS = 1200

export interface ProfileGenerationMeta {
  articleCount: number
  titles: string[]
  model: string
  generatedAt: string
}

export interface GeneratedProfile {
  displayName: string
  headline: string
  audience: string
  topics: string[]
  tone: string
  bio: string
  meta: ProfileGenerationMeta
}

export interface GenerateProfileOptions {
  /** 读多少篇（默认 PROFILE_ARTICLE_LIMIT）。 */
  limit?: number
  onProgress?: (step: string) => void
  signal?: AbortSignal
}

/**
 * 把 Milkdown 源码压成给模型看的文字。
 *
 * 不需要做到「完美还原」：`::media{...}` 这类指令里可能嵌 JSON（带引号与花括号），
 * 正则未必剥得干净，残留的少量语法不会让模型误解主旨；但整段指令留在正文里会
 * 占掉宝贵字数，所以先粗剥一遍再截断。
 */
export function stripArticleMarkup(text: string): string {
  return text
    .replace(/^:::[^\n]*$/gm, '')
    .replace(/::[\w-]+\{[^\n]*\}/g, '')
    .replace(/\{[^{}\n]{0,200}\}/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&#x?[0-9a-f]+;|&[a-z]+;/gi, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const PROFILE_SYSTEM_PROMPT = [
  '你是一名内容顾问，负责根据作者已有的文章归纳出 TA 的个人画像。这份画像之后会被当作写作背景设定使用。',
  '',
  '硬性要求：',
  '1. 只根据给出的材料推断。经历、头衔、数据、成绩一律不许编造；看不出来就留空或写「未体现」。',
  '2. 不要复述任何一篇文章，不要出现「本文」「这篇文章」这类措辞。',
  '3. 用简体中文。',
  '',
  '只输出一个 JSON 对象，不要代码块之外的解释，字段如下：',
  '{',
  '  "displayName": "作者署名；材料里看不出来就给空串",',
  '  "headline": "一句话定位，不超过 40 字，说清写什么、对谁、凭什么",',
  '  "audience": "读者画像，不超过 80 字",',
  '  "topics": ["长期关注的主题，3–6 个短词"],',
  '  "tone": "语言风格一句话，不超过 40 字，要具体（例如：多用短句、先给结论、少形容词）",',
  '  "bio": "详细自述 150–300 字：关注范围、常用方法或证据来源、明确不做什么"',
  '}',
].join('\n')

function summariseArticle(article: AiArticleSummaryDTO): string {
  const bits = [
    `- 标题：${article.title || '(无标题)'}`,
    article.kind ? `  类型：${article.kind}` : '',
    article.category ? `  分类：${article.category}` : '',
    article.tags ? `  标签：${article.tags}` : '',
    article.wordCount > 0 ? `  字数：${article.wordCount}` : '',
    article.excerpt ? `  摘要：${article.excerpt}` : '',
  ].filter(Boolean)
  return bits.join('\n')
}

function buildUserPrompt(
  articles: AiArticleSummaryDTO[],
  bodies: { title: string; text: string }[],
): string {
  const bodyBlock = bodies.map((item) => `《${item.title}》正文片段：\n${item.text}`).join('\n\n')
  return [
    `以下是这位作者最近的 ${articles.length} 篇文章（按最近保存排序）：`,
    '',
    articles.map(summariseArticle).join('\n\n'),
    bodyBlock ? `\n\n以下是其中几篇的正文片段（已截断）：\n\n${bodyBlock}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

/** 从模型回复里剥出 JSON。解析不出来返回 null —— 由调用方决定怎么兜底。 */
export function parseProfileResponse(text: string): Omit<GeneratedProfile, 'meta'> | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const raw = (fenced?.[1] ?? text).trim()
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(raw.slice(start, end + 1))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null

  const record = parsed as Record<string, unknown>
  const asText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
  const topics = Array.isArray(record.topics)
    ? record.topics
        .map((item) => (typeof item === 'string' ? item.trim() : ''))
        .filter(Boolean)
        .slice(0, 12)
    : []

  const result = {
    displayName: asText(record.displayName),
    headline: asText(record.headline),
    audience: asText(record.audience),
    topics,
    tone: asText(record.tone),
    bio: asText(record.bio),
  }
  // 全空说明模型没按格式给：当作解析失败，不要产出一份空白画像。
  if (!result.displayName && !result.headline && !result.bio) return null
  return result
}

/**
 * 读文章 → 让本机模型归纳 → 返回结构化画像（不含保存动作）。
 *
 * 抛错时页面原样提示：不返回部分结果，避免用户把「读了 0 篇」的半成品存成画像。
 */
export async function generateProfileFromArticles(
  options: GenerateProfileOptions = {},
): Promise<GeneratedProfile> {
  const limit = Math.max(1, Math.min(20, options.limit ?? PROFILE_ARTICLE_LIMIT))
  options.onProgress?.('读取文章列表…')

  const listed = await ListArticles(limit * 3, '')
  const articles = (listed ?? [])
    .filter((item) => item && item.key && (item.title || item.excerpt))
    .slice(0, limit)

  if (articles.length === 0) {
    throw new Error('文章工作区里还没有可用的文章：先写几篇，或用「手动维护」自己填。')
  }

  const bodies: { title: string; text: string }[] = []
  const bodyTargets = articles.slice(0, PROFILE_BODY_ARTICLE_COUNT)
  for (const [index, article] of bodyTargets.entries()) {
    options.onProgress?.(`阅读第 ${index + 1}/${bodyTargets.length} 篇正文…`)
    try {
      const detail = await ReadArticle(article.key)
      const text = stripArticleMarkup(detail?.body ?? '').slice(0, PROFILE_BODY_CHARS)
      if (text) bodies.push({ title: article.title || '(无标题)', text })
    } catch {
      // 单篇读失败不算失败：摘要已在材料里，少一篇正文不影响归纳。
    }
  }

  options.onProgress?.('让本机模型归纳画像…')
  const [endpoint, model] = await Promise.all([
    getLocalEndpoint(),
    resolveAgentRoleModel(undefined, 'text'),
  ])

  const text = await generateEditorAiText({
    endpoint,
    model,
    temperature: 0.35,
    signal: options.signal,
    messages: [
      { role: 'system', text: PROFILE_SYSTEM_PROMPT },
      { role: 'user', text: buildUserPrompt(articles, bodies) },
    ],
  })

  const parsed = parseProfileResponse(text)
  if (!parsed) {
    throw new Error(
      '模型这次没有返回可解析的 JSON，画像没有生成。可以重试一次；若反复出现，检查「模型配置」里的默认文本模型是否支持结构化输出。',
    )
  }

  return {
    ...parsed,
    meta: {
      articleCount: articles.length,
      titles: articles.map((item) => item.title || '(无标题)'),
      model,
      generatedAt: new Date().toISOString(),
    },
  }
}
