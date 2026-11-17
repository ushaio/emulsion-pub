export const DESKTOP_PLUGIN_API_VERSION = '1' as const
export const DESKTOP_PLUGIN_CORE_API_VERSION = '1' as const
export const NODE_RUNTIME = 'node22' as const

/**
 * 插件自带 web 配置界面的能力域。Go 侧同一组字面量在
 * `storage_plugins/types.go`（`uiDomain` / `uiAPIVersion` /
 * `uiCapabilityConfig`），改动必须成对进行。
 */
export const DESKTOP_PLUGIN_UI_DOMAIN = 'ui' as const
export const DESKTOP_PLUGIN_UI_API_VERSION = '1' as const
export const DESKTOP_PLUGIN_UI_CONFIG_CAPABILITY = 'ui.config' as const

export type PluginType = 'node' | 'executable'
export interface PluginRuntime {
  type: PluginType
  version?: string
  entry: string
}

export interface PluginContribution {
  domain: string
  apiVersion: string
  capabilities: Capability[]
}

export type Capability =
  | 'plugin.health'
  | 'source.validate'
  | 'object.put'
  | 'object.get'
  | 'object.stat'
  | 'object.list'
  | 'object.move'
  | 'object.delete'
  | 'object.getUrl'
  | 'ui.config'
  | (string & {})

/**
 * 插件自带的 web 配置界面（`ui@1`）。entry 是包内相对路径，必须是 HTML；宿主
 * 会把该文件所在目录作为静态资源树，在沙箱 iframe 里渲染。声明了 ui 就必须同时
 * 有 `{ domain: 'ui', apiVersion: '1', capabilities: ['ui.config'] }`。
 *
 * 界面本身没有环境权限：它跑在没有 same-origin 的 iframe 里，CSP 封掉全部网络，
 * 只能通过 postMessage 读写当前这一个数据源的配置。`permissions` 描述的是**插件
 * 进程**需要什么（例如 s3 兼容源需要 `network:configured-endpoint`），与界面无关，
 * 因此这里不做限制。
 *
 * 界面代码请用 `@mo-gallery/plugin-sdk/ui` 的 `createPluginUiClient()`，不要
 * 引入本模块之外的 Node API。
 */
export interface PluginManifestUI {
  entry: string
}

export interface PluginManifest {
  id: string
  version: string
  coreApiVersion?: string
  apiVersion?: string
  name?: string
  description?: string
  type?: PluginType
  runtime?: string | PluginRuntime
  entry?: string
  platforms?: string[]
  capabilities?: Capability[]
  contributions?: PluginContribution[]
  permissions?: string[]
  configSchema?: Record<string, unknown>
  credentialSchema?: Record<string, unknown>
  /** 声明后宿主改用插件自带的界面渲染，而不是按 configSchema 生成表单。 */
  ui?: PluginManifestUI
}

export interface ValidateRequest {
  sourceId: string
  config: Record<string, string>
}

export interface ValidateResult {
  valid: boolean
  error?: string
}

export interface HealthRequest {
  sourceId: string
}

export interface HealthResult {
  status: 'ready' | 'degraded' | 'error' | string
  message?: string
}

export interface PutRequest {
  sourceId: string
  transferId: string
  size: number
  key: string
  contentType?: string
  checksum?: string
  idempotencyKey?: string
}

export interface GetRequest {
  sourceId: string
  key: string
  transferId: string
}

export interface StatRequest {
  sourceId: string
  key: string
}

export interface ListRequest {
  sourceId: string
  prefix?: string
  cursor?: string
  limit?: number
}

export interface MoveRequest {
  sourceId: string
  fromKey: string
  toKey: string
}

export interface DeleteRequest {
  sourceId: string
  key: string
}

export interface UrlRequest {
  sourceId: string
  key: string
}

export type UrlType = 'public' | 'signed' | 'temporary' | 'local' | string

export interface ObjectInfo {
  key: string
  url?: string
  urlType?: UrlType
  size: number
  contentType?: string
  checksum?: string
  version?: string
  expiresAt?: string
}

export interface ListResult {
  objects: ObjectInfo[]
  nextCursor?: string
  hasMore?: boolean
}

export interface TransferHandle {
  id: string
  size: number
}

export interface TransferChunk {
  data: Uint8Array
  offset: number
  next: number
  eof: boolean
}

export interface TransferReader {
  read(offset: number, length?: number, signal?: AbortSignal): Promise<TransferChunk>
  stream(options?: { offset?: number; chunkSize?: number; signal?: AbortSignal }): AsyncGenerator<Uint8Array>
}

export interface PluginContext {
  readonly config: Readonly<Record<string, string>>
  readonly credentials: CredentialReader
  readonly transfer: TransferReaderFactory
  readonly transferWriter: TransferWriterFactory
  readonly log: PluginLogger
  request<T = unknown>(method: string, params?: unknown, options?: RpcRequestOptions): Promise<T>
}

export interface CredentialReader {
  get(name: string): string | undefined
  require(name: string): string
}

export interface TransferReaderFactory {
  open(handle: TransferHandle): TransferReader
}

export interface TransferWriteResult {
  offset: number
  next: number
  size: number
}

export interface TransferWriter {
  write(offset: number, data: Uint8Array, signal?: AbortSignal): Promise<TransferWriteResult>
}

export interface TransferWriterFactory {
  open(handle: TransferHandle): TransferWriter
}

export interface PluginLogger {
  debug(message: string, fields?: Record<string, unknown>): void
  info(message: string, fields?: Record<string, unknown>): void
  warn(message: string, fields?: Record<string, unknown>): void
  error(message: string, fields?: Record<string, unknown>): void
}

export type PluginMethod<Request, Response> = (
  request: Request,
  context: PluginContext,
) => Promise<Response>

export interface StoragePlugin {
  manifest: PluginManifest
  validate: PluginMethod<ValidateRequest, ValidateResult>
  health: PluginMethod<HealthRequest, HealthResult>
  put: PluginMethod<PutRequest, ObjectInfo>
  getUrl: PluginMethod<UrlRequest, ObjectInfo>
  get?: PluginMethod<GetRequest, ObjectInfo>
  stat?: PluginMethod<StatRequest, ObjectInfo>
  list?: PluginMethod<ListRequest, ListResult>
  move?: PluginMethod<MoveRequest, ObjectInfo>
  delete?: PluginMethod<DeleteRequest, void>
}

export interface RpcRequestOptions {
  signal?: AbortSignal
  timeoutMs?: number
}

export interface RpcRequest {
  jsonrpc: '2.0'
  id?: number
  method: string
  params?: unknown
}

export interface RpcResponse {
  jsonrpc: '2.0'
  id: number
  result?: unknown
  error?: RpcErrorPayload
}

export interface RpcErrorPayload {
  code: string | number
  message: string
  data?: unknown
}
