/**
 * 发布内容**按平台分别转化**。
 *
 * 为什么不共用一条转换链：三个平台要的东西根本不同 ——
 *   - 公众号（`wechat_mp`）：**内联样式 HTML**（图片要绝对地址、样式不能依赖外部 CSS），
 *     由 `draftWechatHtmlOf` → `buildStoryAsWechatArticleHtml` 生成；
 *   - 小红书（`xiaohongshu`）：**纯文本**（小红书不收富文本，加粗 / 标题层级 / 引用粘过去全丢），
 *     `#话题` 原样保留，由 `richTextToPlainText` 生成；
 *   - 其它平台：还没有发布实现，先在这里留出口，别让调用方各自拼字符串。
 *
 * 另一个约束：**预览与发布必须取同一份结果**。发布助手的右列预览、卡片上的「复制正文」、
 * 真正的发布调用都走 `publishContentOf`，否则「预览里看到的」和「复制/推送出去的」会不一致
 * ——之前正是这条路径两边各算一次，正文显示成 Milkdown 原文。
 */
import type { MountPlatform } from '@/lib/article-sync/platform-mounts'
import {
  draftEditorTypeOf,
  draftPlainBodyOf,
  draftPlainTextOf,
  draftWechatHtmlOf,
  type DraftEditorType,
} from '@/lib/article-sync/publish-draft'

export interface PublishContent {
  platform: MountPlatform
  title: string
  /** 该平台接收的正文形态：公众号是 HTML，小红书是纯文本。 */
  kind: 'html' | 'text'
  /** 正文纯文本（预览按段渲染用，不含标题）；小红书「填入草稿」填的就是它。 */
  body: string
  /** 要进剪贴板的完整文本（标题 + 空行 + 正文）：小红书的「复制标题与正文」用它。 */
  clipboardText: string
  /** 公众号正文 HTML；仅 `wechat_mp` 有值。 */
  html?: string
  /** 草稿实际该用的编辑器（公众号预览渲染正文时要它）。 */
  editorType: DraftEditorType
}

/** 把一篇草稿转成「发到这个平台的内容」。 */
export function publishContentOf(
  platform: MountPlatform,
  record: Record<string, unknown>,
  title: string,
): PublishContent {
  const base = {
    platform,
    title,
    body: draftPlainBodyOf(record),
    clipboardText: draftPlainTextOf(record, title),
    editorType: draftEditorTypeOf(record),
  }

  // 公众号：正文要带内联样式的 HTML，图片换成可被抓取的绝对地址
  if (platform === 'wechat_mp') {
    return { ...base, kind: 'html', html: draftWechatHtmlOf(record, title) }
  }

  // 小红书及其它「只能复制纯文本」的平台：不发 HTML，也不做平台外的自动改写
  return { ...base, kind: 'text' }
}
