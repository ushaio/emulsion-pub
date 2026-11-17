/**
 * 官网 API 请求头：声明调用来源。
 *
 * 桌面端跑在 WebView 里，UA 与普通 Chrome 无法区分；不发这个头，
 * 官网审计日志只能把请求记成「网页端」。所有直连官网的 fetch 都要带上。
 */
export const OFFICIAL_CLIENT_HEADERS = { 'X-Emulsion-Client': 'desktop' } as const
