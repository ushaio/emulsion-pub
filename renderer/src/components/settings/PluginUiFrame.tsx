import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  CreateDesktopStorageSource,
  TestDesktopStorageSourceConfig,
  UpdateDesktopStorageSource,
} from '@/../bindings/mo-gallery-desktop/app'
import type { PluginDescriptor, StorageSource } from '@/pages/settings/StorageTab'
import { usePreferences } from '@/store/preferences'

/**
 * 沙箱渲染插件自带的配置界面（ui@1）。
 *
 * 安全边界 —— 改这个文件之前请先读完：
 * - iframe 只给 `allow-scripts`，**不给 allow-same-origin**。插件文档因此落在
 *   不透明源上：碰不到宿主 DOM / localStorage / cookie，也拿不到 Wails 绑定，
 *   所以它没有任何环境权限。
 * - 代价是 `event.origin` 恒为字符串 `"null"`，**不能用它做鉴权**；唯一可信的
 *   校验是 `event.source === iframe.contentWindow`。
 * - 插件界面的全部能力都要经 postMessage 回到宿主，由 `handleRequest` 的白名单
 *   执行。往白名单里加方法等于给所有插件扩权，必须同时更新
 *   `storage_plugins` 的 ui@1 校验与 README。
 * - 已保存的凭据值**永不**下发给 iframe（宿主表单里「眼睛」按钮那个能力刻意不
 *   开放）：插件只能提交凭据，不能读回凭据。
 * - 静态资源走 /__plugin-ui/，响应头带 CSP `connect-src 'none'`，插件界面无法
 *   联网，也无法加载外部脚本。
 * - init 里下发的 `tokens` 是宿主当前主题的 CSS 变量字面量（配色 / 圆角），不含
 *   任何用户数据。插件界面是独立文档、拿不到宿主的样式表，只有这条通道能让它
 *   复用 desktop 的样式变量，而不是自备一套配色。
 * - 参数一律按「扁平字符串表」收口（见 stringFields），不把插件给的任意对象
 *   直接透传给宿主绑定。
 */

const BRIDGE_CHANNEL = 'mo-gallery-plugin-ui'
/** 写入型调用的上限；连接测试要等插件冷启动 + 建连，给得更宽。 */
const REQUEST_TIMEOUT_MS = 30_000
const TEST_TIMEOUT_MS = 60_000
const MAX_FIELD_COUNT = 128
const MAX_FIELD_NAME_LENGTH = 128
const MAX_FIELD_VALUE_LENGTH = 8_192

/**
 * 下发给插件界面的宿主设计令牌：键名是宿主 `--` 之后的变量名，值是宿主当前主题
 * 下解析好的字面量。插件把它写到自己文档的 `:root` 上，就能直接用
 * `var(--foreground)` 这类与 desktop 同名的变量。往名单里加令牌不需要改任何契约
 * ——插件只认自己用到的键，旧宿主不下发时插件的兜底值照旧生效。字体不在名单里：
 * 它取自根元素实际生效的 font-family（见 readHostTokens）。
 */
const HOST_TOKEN_NAMES = [
  'background',
  'foreground',
  'card',
  'popover',
  'primary',
  'primary-foreground',
  'secondary',
  'muted',
  'muted-foreground',
  'accent',
  'border',
  'input',
  'ring',
  'destructive',
  'radius',
] as const

function readHostTokens(): Record<string, string> {
  const styles = getComputedStyle(document.documentElement)
  const tokens: Record<string, string> = {}
  for (const name of HOST_TOKEN_NAMES) {
    const value = styles.getPropertyValue(`--${name}`).trim()
    if (value) tokens[name] = value
  }
  // Tailwind 的 `@theme inline` 会把字体栈直接内联进 utility，`--font-sans` 不一定
  // 留在 `:root` 上，所以字体以根元素当下真正生效的 font-family 为准。
  const fontFamily = styles.fontFamily.trim()
  if (fontFamily) tokens['font-sans'] = fontFamily
  return tokens
}

type UiInitPayload = {
  pluginId: string
  pluginName: string
  pluginVersion: string
  locale: string
  theme: 'light' | 'dark'
  editing: boolean
  sourceName: string
  config: Record<string, string>
  configSchema: unknown
  credentialSchema: unknown
  tokens: Record<string, string>
}

type BridgeRequest = { channel: string; kind: 'request'; id: number; method: string; params?: unknown }
type BridgeNotification = { channel: string; kind: 'notify'; method: string; params?: unknown }

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 把插件给的「配置 / 凭据」收口成宿主认识的扁平常量表。任何嵌套对象、数组、
 * 超长字符串或超量字段都直接判为非法 —— 这些值最终会进插件进程环境和凭据库，
 * 不接受任意结构。
 */
function stringFields(value: unknown): Record<string, string> | null {
  if (value === undefined || value === null) return {}
  if (!isPlainRecord(value)) return null
  const entries = Object.entries(value)
  if (entries.length > MAX_FIELD_COUNT) return null
  const result: Record<string, string> = {}
  for (const [key, raw] of entries) {
    if (!key || key.length > MAX_FIELD_NAME_LENGTH) return null
    if (typeof raw !== 'string' || raw.length > MAX_FIELD_VALUE_LENGTH) return null
    result[key] = raw
  }
  return result
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : '未知错误'
}

/**
 * 凭据是「只写」的，而且空值不能提交：registry 对拿到的每个凭据值无条件落库
 * （`storage_plugins/credentials.go` 的 setSourceCredentials），提交空字符串会把
 * 已保存的凭据覆盖成空。宿主自己的表单靠过滤空值来规避，插件界面也走同一条规则
 * ——「留空 = 保持原凭据」由宿主保证，不该指望每个插件作者都记得。
 */
function withoutEmptyValues(fields: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(fields).filter(([, raw]) => raw.trim() !== ''))
}

export function PluginUiFrame({ plugin, source, onClose, onPersisted, onDirtyChange }: {
  plugin: PluginDescriptor
  source?: StorageSource
  onClose: () => void
  onPersisted: (sourceId: string) => void
  /** 插件界面自己上报的「有未保存修改」状态，交给窗口标题区展示。 */
  onDirtyChange?: (dirty: boolean) => void
}) {
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const pendingRef = useRef(new Map<number, { resolve: (value: unknown) => void; reject: (reason: Error) => void; timer: number }>())
  const [dirty, setDirty] = useState(false)
  const { language } = usePreferences()

  const entry = plugin.ui?.entry ?? ''
  /**
   * 入口文档在 /__plugin-ui/ 下的路径**不是** manifest 里的 `ui/index.html`。
   * 宿主把「入口所在目录」当作这个路由的资源根（`storage_plugins/manager.go`
   * 的 `PluginUIRoot` 返回的就是 `filepath.Dir(entry)`，理由是不让界面路由够到
   * 插件自己的运行时产物），所以这里只能取入口相对该目录的名字；直接拼完整的
   * `ui/index.html` 会被解析成 `ui/ui/index.html`，整个界面变成
   * 「404 page not found」。
   */
  const entryAsset = entry.split('/').filter(Boolean).pop() ?? ''
  const src = `/__plugin-ui/${encodeURIComponent(plugin.id)}/${encodeURIComponent(entryAsset)}`

  // 主题/语言变化要重新 init，所以 initPayload 必须是稳定可比较的依赖。
  const [theme, setTheme] = useState<'light' | 'dark'>(
    () => (document.documentElement.classList.contains('dark') ? 'dark' : 'light'),
  )

  const initPayload = useMemo<UiInitPayload>(() => ({
    pluginId: plugin.id,
    pluginName: plugin.name,
    pluginVersion: plugin.version,
    locale: language,
    theme,
    editing: Boolean(source?.id),
    sourceName: source?.name ?? '',
    config: source?.config ?? {},
    configSchema: plugin.configSchema ?? null,
    credentialSchema: plugin.credentialSchema ?? null,
    tokens: readHostTokens(),
  }), [plugin, source, theme, language])

  // 监听器只注册一次，所以最新值全部走 ref 读取。
  const contextRef = useRef({ plugin, source, onClose, onPersisted, initPayload })
  useEffect(() => {
    contextRef.current = { plugin, source, onClose, onPersisted, initPayload }
  })

  // 宿主主题类名由 ThemeContext 维护；这里只做观察，不反向控制。
  useEffect(() => {
    const root = document.documentElement
    const observer = new MutationObserver(() => {
      setTheme(root.classList.contains('dark') ? 'dark' : 'light')
    })
    observer.observe(root, { attributes: true, attributeFilter: ['class'] })
    return () => observer.disconnect()
  }, [])

  // 未保存状态由窗口标题区（PageHeader 的 actions 槽）呈现：这里不自己画状态条，
  // 免得在窗口里再起一条和标题区重复的行。
  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])

  const postToFrame = useCallback((message: unknown) => {
    const target = frameRef.current?.contentWindow
    // targetOrigin 只能是 '*'：插件的文档是不透明源，无法用具名源匹配。
    // 这条消息里不含任何悄悄密值，回包也只认 event.source。
    if (target) target.postMessage(message, '*')
  }, [])

  const sendInit = useCallback(() => {
    postToFrame({ channel: BRIDGE_CHANNEL, kind: 'init', payload: contextRef.current.initPayload })
  }, [postToFrame])

  const reply = useCallback((id: number, ok: boolean, result?: unknown, error?: string) => {
    postToFrame({ channel: BRIDGE_CHANNEL, kind: 'response', id, ok, result, error })
  }, [postToFrame])

  const handleRequest = useCallback(async (id: number, method: string, params: unknown) => {
    const { plugin: currentPlugin, source: currentSource, onPersisted: persist } = contextRef.current
    switch (method) {
      // 只回读非密配置：已保存的凭据值不下发。
      case 'config.get':
        return contextRef.current.initPayload
      case 'source.save': {
        if (!isPlainRecord(params)) throw new Error('source.save 参数必须是对象')
        const config = stringFields(params.config)
        const credentials = stringFields(params.credentials)
        if (!config || !credentials) throw new Error('config / credentials 必须是字符串表')
        const name = typeof params.name === 'string' && params.name.trim() ? params.name.trim() : currentPlugin.name
        const input = {
          id: currentSource?.id,
          name,
          pluginId: currentPlugin.id,
          command: currentPlugin.command,
          args: currentPlugin.args,
          config,
          credentials: withoutEmptyValues(credentials),
          enabled: currentSource?.enabled !== false,
        }
        const saved = currentSource?.id
          ? await UpdateDesktopStorageSource(input)
          : await CreateDesktopStorageSource(input)
        const sourceId = String(saved?.id ?? '')
        // 保存成功但**不关窗**：由插件决定是继续测试还是调 ui.close 收尾。
        if (sourceId) persist(sourceId)
        return { sourceId }
      }
      case 'source.test': {
        if (!isPlainRecord(params)) throw new Error('source.test 参数必须是对象')
        const config = stringFields(params.config)
        const credentials = stringFields(params.credentials)
        if (!config || !credentials) throw new Error('config / credentials 必须是字符串表')
        // 不落库：宿主用合成来源跑一次 validate + health。留空的凭据由宿主
        // 回落到该来源已保存的凭据（仅限同一插件）。
        const health = await TestDesktopStorageSourceConfig(currentPlugin.id, currentSource?.id ?? '', config, credentials)
        return { status: health?.status ?? 'error', message: health?.message ?? '' }
      }
      default:
        // 未在白名单内的方法一律拒绝，并留一条日志便于排查插件写错方法名。
        console.warn('[plugin-ui] 未授权的宿主方法调用被拒绝:', method)
        throw new Error(`未知的宿主方法: ${method}`)
    }
  }, [])

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const frameWindow = frameRef.current?.contentWindow
      if (!frameWindow || event.source !== frameWindow) return
      const data = event.data
      if (!isPlainRecord(data) || data.channel !== BRIDGE_CHANNEL) return

      if (data.kind === 'notify') {
        const notification = data as unknown as BridgeNotification
        switch (notification.method) {
          case 'ui.ready':
            sendInit()
            break
          case 'ui.setDirty':
            setDirty(isPlainRecord(notification.params) && notification.params.dirty === true)
            break
          case 'ui.notify': {
            const params = isPlainRecord(notification.params) ? notification.params : {}
            const message = typeof params.message === 'string' ? params.message : ''
            if (!message) break
            const level = typeof params.level === 'string' ? params.level : 'info'
            if (level === 'error') toast.error(message)
            else if (level === 'success') toast.success(message)
            else if (level === 'warning') toast.warning(message)
            else toast.message(message)
            break
          }
          case 'ui.close':
            contextRef.current.onClose()
            break
          default:
            console.warn('[plugin-ui] 未知的通知被忽略:', notification.method)
        }
        return
      }

      if (data.kind !== 'request') return
      const request = data as unknown as BridgeRequest
      if (!Number.isSafeInteger(request.id)) return
      const timeout = request.method === 'source.test' ? TEST_TIMEOUT_MS : REQUEST_TIMEOUT_MS
      const timer = window.setTimeout(() => {
        pendingRef.current.delete(request.id)
        reply(request.id, false, undefined, '宿主响应超时')
      }, timeout)
      pendingRef.current.set(request.id, {
        resolve: result => reply(request.id, true, result),
        reject: error => reply(request.id, false, undefined, messageOf(error)),
        timer,
      })
      void handleRequest(request.id, String(request.method ?? ''), request.params)
        .then(result => {
          const pending = pendingRef.current.get(request.id)
          if (!pending) return
          window.clearTimeout(pending.timer)
          pendingRef.current.delete(request.id)
          pending.resolve(result)
        })
        .catch((error: unknown) => {
          const pending = pendingRef.current.get(request.id)
          if (!pending) return
          window.clearTimeout(pending.timer)
          pendingRef.current.delete(request.id)
          pending.reject(error instanceof Error ? error : new Error(messageOf(error)))
        })
    }

    window.addEventListener('message', handleMessage)
    return () => {
      window.removeEventListener('message', handleMessage)
      // 卸载时清掉在途请求，避免窗口关闭后还留着定时器。
      for (const pending of pendingRef.current.values()) window.clearTimeout(pending.timer)
      pendingRef.current.clear()
    }
  }, [handleRequest, reply, sendInit])

  // 主题/语言/来源变化时推一次新上下文；插件没就绪时这次推送会被它随后的
  // ui.ready 补上，所以不需要「是否已就绪」的额外状态。
  useEffect(() => {
    sendInit()
  }, [initPayload, sendInit])

  return (
    // 外壳不画边框、不铺卡片底色：插件界面直接落在窗口内容区上，与窗口其余部分
    // 处在同一个平面（desktop 的卡片规范由内容自己按需使用，这里不需要第二层）。
    <div className="flex min-h-0 flex-1 flex-col">
      <iframe
        ref={frameRef}
        title={`${plugin.name} 配置界面`}
        // 只给 allow-scripts：不给同源，插件界面因此拿不到宿主的一切。
        sandbox="allow-scripts"
        src={src}
        onLoad={sendInit}
        className="min-h-0 w-full flex-1 border-0 bg-transparent"
      />
    </div>
  )
}

export default PluginUiFrame
