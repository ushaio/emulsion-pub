/**
 * 浏览器端的插件配置界面客户端（`ui@1`）。
 *
 * 这个模块只在插件的**界面**代码里用，不要在插件进程（`dist/main.js`）里引入 ——
 * 界面跑在宿主的沙箱 iframe 中，而进程是另一个 Node 环境。
 *
 * 能力与限制（宿主侧白名单，见 emulsion-desktop-v3 的 PluginUiFrame.tsx）：
 * - 只能读回非密配置、提交配置、触发连接测试、上报未保存状态、弹出宿主提示、
 *   关闭窗口。
 * - **不能**读取已保存的凭据值：凭据只能写。编辑已有来源时留空表示保持原值。
 * - **不能**联网：宿主给界面下发的 CSP 是 `connect-src 'none'`，`fetch` /
 *   `XMLHttpRequest` / `WebSocket` / `EventSource` 一律被拒。需要网络的逻辑放在
 *   插件进程里，界面只负责收集参数。
 * - **不能**访问宿主 DOM、localStorage、cookie，也拿不到宿主的绑定 —— 界面文档
 *   落在不透明源上。
 *
 * ```ts
 * import { createPluginUiClient } from '@mo-gallery/plugin-sdk/ui'
 *
 * const client = createPluginUiClient()
 * client.onInit(context => render(context))
 * // 保存后流程由界面自己决定：先测连接，再收尾关窗
 * await client.saveSource({ name, config, credentials })
 * const health = await client.testSource({ config, credentials })
 * if (health.status === 'ready') client.close()
 * ```
 */

export const PLUGIN_UI_BRIDGE_CHANNEL = 'mo-gallery-plugin-ui'

const DEFAULT_TIMEOUT_MS = 30_000

export interface PluginUiSourceContext {
  editing: boolean
  sourceId: string
  sourceName: string
  /** 非密配置的当前值。凭据值永远不会出现在这里。 */
  config: Record<string, string>
}

export interface PluginUiInitPayload extends PluginUiSourceContext {
  pluginId: string
  pluginName: string
  pluginVersion: string
  locale: string
  theme: 'light' | 'dark'
  configSchema: unknown
  credentialSchema: unknown
  /**
   * 宿主当前主题的设计令牌：键名是宿主 CSS 变量 `--` 之后的名字，值是解析好的
   * 字面量（例如 `{ foreground: '#0F0F0F', border: '#E5E5E5', radius: '0.5rem' }`）。
   *
   * 界面跑在不透明源的沙箱 iframe 里，读不到宿主的样式表；把它们写到自己的
   * `document.documentElement.style` 上，就能用 `var(--foreground)` 这类与 desktop
   * 同名的变量，从而复用宿主的字体/配色/圆角规范，而不是自备一套。
   *
   * 旧宿主可能不下发这个字段，所以样式里要留兜底值。令牌是公开的视觉常量，
   * 不含任何用户数据。
   */
  tokens?: Record<string, string>
}

export interface PluginUiHealthResult {
  status: string
  message?: string
}

export interface PluginUiSaveResult {
  sourceId: string
}

export interface PluginUiClient {
  /** 最近一次收到的上下文；在首个 init 之前是 undefined。 */
  readonly context: PluginUiInitPayload | undefined
  /** 订阅上下文（首次加载与主题/语言变化都会触发）。返回取消订阅函数。 */
  onInit(listener: (context: PluginUiInitPayload) => void): () => void
  /** 主动拉一次上下文，用于界面重新渲染后自愈。 */
  getConfig(): Promise<PluginUiInitPayload>
  /** 提交配置。成功**不关窗**，由界面决定是否继续测试或 close()。 */
  saveSource(input: { name?: string; config: Record<string, string>; credentials?: Record<string, string> }): Promise<PluginUiSaveResult>
  /** 试连接：不落库、不写凭据库。留空的凭据由宿主回落到已保存的值。 */
  testSource(input: { config: Record<string, string>; credentials?: Record<string, string> }): Promise<PluginUiHealthResult>
  /** 上报「有未保存改动」，宿主标题栏会显示状态。 */
  setDirty(dirty: boolean): void
  /** 让宿主弹一条提示（界面自己的 toast 也可以，这个走宿主主题）。 */
  notify(message: string, level?: 'info' | 'success' | 'warning' | 'error'): void
  /** 关闭配置窗口。 */
  close(): void
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (reason: Error) => void
  timer: ReturnType<typeof setTimeout>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function createPluginUiClient(options: { timeoutMs?: number } = {}): PluginUiClient {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const host = window.parent
  const pending = new Map<number, PendingRequest>()
  const listeners = new Set<(context: PluginUiInitPayload) => void>()
  let nextRequestId = 1
  let context: PluginUiInitPayload | undefined

  const post = (message: unknown) => {
    // 宿主文档与界面不同源，无法用具名源匹配；消息里只有配置，没有凭据。
    host.postMessage(message, '*')
  }
  const notifyHost = (method: string, params?: unknown) => post({ channel: PLUGIN_UI_BRIDGE_CHANNEL, kind: 'notify', method, params })

  const handleMessage = (event: MessageEvent) => {
    // 只认宿主窗口。沙箱文档的 event.origin 是 "null"，不能用于鉴权。
    if (event.source !== host) return
    const data = event.data
    if (!isRecord(data) || data.channel !== PLUGIN_UI_BRIDGE_CHANNEL) return

    if (data.kind === 'init' && isRecord(data.payload)) {
      context = data.payload as unknown as PluginUiInitPayload
      for (const listener of listeners) listener(context)
      return
    }
    if (data.kind !== 'response' || typeof data.id !== 'number') return
    const request = pending.get(data.id)
    if (!request) return
    pending.delete(data.id)
    clearTimeout(request.timer)
    if (data.ok === true) {
      request.resolve(data.result)
      return
    }
    request.reject(new Error(typeof data.error === 'string' ? data.error : '宿主调用失败'))
  }

  const request = <T>(method: string, params?: unknown): Promise<T> => {
    const id = nextRequestId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`宿主未在 ${timeoutMs}ms 内响应 ${method}`))
      }, timeoutMs)
      pending.set(id, { resolve: value => resolve(value as T), reject, timer })
      post({ channel: PLUGIN_UI_BRIDGE_CHANNEL, kind: 'request', id, method, params })
    })
  }

  window.addEventListener('message', handleMessage)
  // 宿主也会在 iframe load 时主动推 init，这里再报一次 ready 是为了覆盖
  // 「界面脚本比 load 事件更晚执行」的情况；两边都幂等。
  notifyHost('ui.ready')

  return {
    get context() {
      return context
    },
    onInit(listener) {
      listeners.add(listener)
      if (context) listener(context)
      return () => listeners.delete(listener)
    },
    async getConfig() {
      const payload = await request<PluginUiInitPayload>('config.get')
      context = payload
      return payload
    },
    async saveSource(input) {
      const result = await request<PluginUiSaveResult>('source.save', {
        name: input.name,
        config: input.config ?? {},
        credentials: input.credentials ?? {},
      })
      return { sourceId: String(result?.sourceId ?? '') }
    },
    testSource(input) {
      return request<PluginUiHealthResult>('source.test', {
        config: input.config ?? {},
        credentials: input.credentials ?? {},
      })
    },
    setDirty(dirty) {
      notifyHost('ui.setDirty', { dirty: dirty === true })
    },
    notify(message, level = 'info') {
      notifyHost('ui.notify', { message, level })
    },
    close() {
      notifyHost('ui.close')
    },
  }
}
