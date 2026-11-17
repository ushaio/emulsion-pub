/**
 * 云上下文失效的统一入口。
 *
 * 「云上下文」由两件事共同决定，任一变到另一朵云 / 另一个身份，此前拿到的
 * 云端数据就全部作废：
 * - `service`：`'self'`（自部署站点）| `'mo'`（MO云）。用户偏好的权威值在 Go 配置，
 *   前端由 `store/cloud-service.ts` 结合两朵云的登录态折算成**有效云服务**——
 *   断开自部署站点后有效值落到 MO云，同样是一次云上下文变化；
 * - MO 侧会话身份 `cloudScope = sha256(base+token)`，重登会轮换，旧 scope 的
 *   `/__mo-cloud/<scope>/...` 资源地址全部失效。
 *
 * 本模块把「云上下文变了 → 哪些数据作废」收敛成一处声明 + 一处调用：
 * - 域键（`overview` / `photos` / ...）= **写操作影响面**，由
 *   `invalidateDesktopCacheForMutation` / `invalidateDesktopCacheForApiRequest`
 *   在写操作后按块失效；
 * - `'cloud-scope'` = **云身份变化**，所有「数据随云上下文作废」的云端列表
 *   额外订阅它。
 *
 * `invalidateCloudData()` 一次做完「清持久缓存 + 清内存页缓存 + bump 域版本号
 * + bump `cloud-scope` + 跨窗口广播」；页面只订阅这套信号，不再各自用
 * `cloudService` 进数据加载依赖或一次性 ref 守卫。
 */

import { invalidateDesktopCache, type DesktopCacheDomain } from './app-cache'

export type CloudDataInvalidationReason =
  | 'service-switched'
  | 'service-hydrated'
  | 'service-availability'
  | 'session-changed'
  | 'session-invalid'

/**
 * 云端域：数据随云上下文变化而作废。
 * 刻意不含 `'local-library'` —— 本机资源库走本地 SQLite，与云无关。
 */
export const CLOUD_SCOPED_CACHE_DOMAINS = [
  'overview',
  'equipment',
  'photos',
  'albums',
  'tags',
  'film-rolls',
  'stories',
  'friends',
  'settings',
  'storage-sources',
] as const satisfies readonly DesktopCacheDomain[]

/** 云上下文变化时的统一失效信号（`DataRevisionKey`）。 */
export const CLOUD_SCOPE_REVISION_KEY = 'cloud-scope' as const

/**
 * 清空全部云端域缓存并广播统一的失效信号。
 *
 * `reason` 只用于可读性与开发期日志，不影响行为。
 * `broadcast` 默认 true（跨窗口生效）；启动 hydrate 传 false —— 每个窗口各自读
 * Go 配置，本窗口失效即可，避免设置窗口挂载时反向让主窗口多失效一轮。
 */
export function invalidateCloudData(
  reason: CloudDataInvalidationReason,
  options?: { broadcast?: boolean },
): void {
  if (import.meta.env.DEV) {
    console.debug(`[cloud-data] invalidate (${reason})`)
  }
  invalidateDesktopCache([...CLOUD_SCOPED_CACHE_DOMAINS], {
    broadcast: options?.broadcast ?? true,
    extraRevisions: [CLOUD_SCOPE_REVISION_KEY],
  })
}

/**
 * MO 云请求判定为「需登录 / 会话失效」时的入口。
 *
 * 带一次性闩锁：第一次触发后置位并失效，之后直到
 * `resetCloudAuthFailureLatch()`（重新登录 / 登出成功）前都短路，
 * 避免「列表重载 → 又 401 → 再失效」的风暴。它是「同一次会话失效只失效一轮」
 * 的保证，与 `invalidateCloudData` 的幂等无关。
 */
let authFailureLatched = false

/**
 * 「会话已失效」的监听者。
 *
 * `notifyCloudAuthFailure` 只负责作废缓存，页面上已挂载的内存列表还需要有人清空；
 * 这里把「清空本地会话镜像 → 依赖会话的页面回落到未登录态」接上去，
 * 由 `OfficialAuthContext` 订阅。
 */
const authFailureListeners = new Set<() => void>()

/** 订阅「MO 会话刚刚被判失效」。返回取消订阅函数。 */
export function onCloudAuthFailure(listener: () => void): () => void {
  authFailureListeners.add(listener)
  return () => {
    authFailureListeners.delete(listener)
  }
}

export function notifyCloudAuthFailure(): void {
  if (authFailureLatched) return
  authFailureLatched = true
  invalidateCloudData('session-invalid')
  // 监听者与缓存的失效同一轮触发，且只在闩锁第一次置位时触发。
  for (const listener of [...authFailureListeners]) listener()
}

/** 重新登录或登出成功后复位闩锁，让下一次会话失效仍能触发失效。 */
export function resetCloudAuthFailureLatch(): void {
  authFailureLatched = false
}
