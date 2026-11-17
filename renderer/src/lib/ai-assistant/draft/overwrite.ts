/**
 * 「保存到原文章」的落点解析。
 *
 * 文章工作区里有两类键，写入口不同：
 *  - `blog_draft_<id>`：博客草稿，写入口按 blogId 认；
 *  - `story_editor_<id>`：叙事草稿，写入口保留完整键（它自己会认前缀）。
 *
 * 其它形态（未知来源、键不完整）一律不支持覆盖 —— 调用方据此退回「另存为副本」。
 */
export type ArticleOverwriteTarget =
  | { kind: 'blog'; blogId: string }
  | { kind: 'story'; key: string }

const BLOG_PREFIX = 'blog_draft_'
const STORY_PREFIX = 'story_editor_'

export function resolveArticleOverwriteTarget(key: string): ArticleOverwriteTarget | null {
  const trimmed = key.trim()
  if (trimmed.startsWith(BLOG_PREFIX) && trimmed.length > BLOG_PREFIX.length) {
    return { kind: 'blog', blogId: trimmed.slice(BLOG_PREFIX.length) }
  }
  if (trimmed.startsWith(STORY_PREFIX) && trimmed.length > STORY_PREFIX.length) {
    return { kind: 'story', key: trimmed }
  }
  return null
}
