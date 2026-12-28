/**
 * 社媒平台能力表（「社媒平台」页与 AI 对话里的账号接入卡片共用）：
 *
 * - `PLATFORM_WEB_URL`：每个平台对应的网页版首页 —— 有网页版的平台可以在应用内走「登录接入」；
 * - `PLATFORM_ADD_DISABLED`：暂时不开放「新增账号」的平台 → 给用户看的原因。
 *   与 Go 侧 `platformAddDisabled`（app_platform_web.go）保持一致，前端负责置灰并给出解释，
 *   Go 侧在 `OpenPlatformWindow` 里兜底拦截。
 *
 * ⚠ 语义只是「不能再加新号」：这些平台已有账号照常可用（内嵌网页照常能看、「信息更新 / 退出账号」
 * 也不受影响）。Meta 系（Instagram / Threads）与 X 的自动化风控过严（接口常返回
 * checkpoint_required），先关掉新增入口；将来风控放宽或改走官方 OAuth 后删掉对应条目即可恢复。
 */

/** 每个平台对应的网页版首页；右侧内容区直接嵌入它，复用应用 WebView 里的登录态。 */
export const PLATFORM_WEB_URL: Record<string, string> = {
  wechat_mp: 'https://mp.weixin.qq.com/',
  xiaohongshu: 'https://www.xiaohongshu.com/',
  weibo: 'https://weibo.com/',
  bilibili: 'https://member.bilibili.com/',
  douyin: 'https://creator.douyin.com/',
  zhihu: 'https://www.zhihu.com/creator',
  shipinhao: 'https://channels.weixin.qq.com/',
  instagram: 'https://www.instagram.com/',
  threads: 'https://www.threads.net/',
  x: 'https://x.com/',
}

export const PLATFORM_ADD_DISABLED: Record<string, string> = {
  instagram: 'Instagram（Meta）风控过严，暂不支持新增账号',
  threads: 'Threads（Meta）风控过严，暂不支持新增账号',
  x: 'X 风控过严，暂不支持新增账号',
}

export function addBlockedReason(slug?: string): string {
  if (!slug) return ''
  return PLATFORM_ADD_DISABLED[slug] ?? ''
}

/** 该平台是否已实现「应用内登录接入」：有网页版入口且未被暂时禁用新增。 */
export function platformSupportsLogin(slug?: string): boolean {
  if (!slug) return false
  return Boolean(PLATFORM_WEB_URL[slug]) && !addBlockedReason(slug)
}