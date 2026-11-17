/**
 * 内嵌网页（<webview>）元素注册表。
 *
 * 把 PlatformWebPane 里真实渲染的 `<webview>` 元素暴露给工具条（前进/后退/刷新/地址条）
 * 读取状态与下发导航。为什么需要它：以前工具条走 Go 的 PlatformWebState/Nav（原生
 * WebContentsView 由主进程控制）；换成 DOM 里的 <webview> 后，导航与状态都在渲染进程里，
 * 直接读元素方法最准（canGoBack/canGoForward/getURL 都是实时的）。
 *
 * 元素方法在 dom-ready 之前可能抛错，调用方要 try/catch。
 */

export interface WebviewElement extends HTMLElement {
  getURL(): string
  canGoBack(): boolean
  canGoForward(): boolean
  goBack(): void
  goForward(): void
  reload(): void
  loadURL(url: string): Promise<void> | void
  getWebContentsId?(): number
}

const registry = new Map<string, WebviewElement>()

export function registerWebview(key: string, el: WebviewElement | null): void {
  if (el) registry.set(key, el)
  else registry.delete(key)
}

export function getWebview(key: string): WebviewElement | null {
  return registry.get(key) ?? null
}

/**
 * 每个账号一个持久分区，命名与旧 WebContentsView 完全一致（`persist:platform-<账号键>`），
 * 这样切换过去后**原登录态直接复用**。子页签（`账号键/page-xxx`）也落到同一个账号分区，
 * 不能各用各的，否则子页会掉登录。
 */
export function webviewPartition(instanceKey: string): string {
  const accountKey = instanceKey.split('/')[0]
  return `persist:platform-${accountKey}`
}
