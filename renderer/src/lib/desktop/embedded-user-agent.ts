/**
 * 内嵌网页用的浏览器 User-Agent。
 *
 * Electron 默认 UA 会带上应用名与 `Electron/<ver>`，例如：
 *   Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)
 *   Emulsion/0.9.4 Chrome/130.0.6723.191 Electron/33.2.1 Safari/537.36
 *
 * 微信文章页会把这套标记判成「非标准客户端」，直接返回
 * 「当前环境异常，完成验证后即可继续访问。」——正文根本没下发。Wails 时代内嵌页是
 * WebView2，UA 本身就是 Edge，所以那时不会碰到这个问题。
 *
 * 这里只重排 UA 的形状：平台段与 Chromium 版本照抄浏览器自己报的值，去掉应用名与
 * Electron token，得到一条标准 Chrome UA。同一账号分区下的所有内嵌页必须用同一条 UA，
 * 否则一个分区里两种 UA 交替出现，风控更容易盯上。
 */
export function embeddedUserAgent(raw: string = navigator.userAgent): string {
  const platform = /\(([^)]+)\)/.exec(raw)?.[1]
  const chrome = /Chrome\/([\d.]+)/.exec(raw)?.[1]
  if (!platform || !chrome) return raw
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`
}
