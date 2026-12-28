import { useEffect } from 'react'
import { create } from 'zustand'
import { useAuth } from '@/contexts/AuthContext'
import { useOfficialAuth } from '@/contexts/OfficialAuthContext'
import { invalidateCloudData } from '@/lib/cache/cloud-data-invalidation'

/**
 * 云服务状态（双连接并存）。
 *
 * 自部署站点（Go 代理到站点 /api/admin/*，需站点会话）与 MO云（官网 /api/cloud/*，
 * 需官方账号）是**两朵各自独立的云**：登录态互不影响、可以同时在线的；不再存在
 * 「当前只选一朵」的互斥偏好。两朵云各自可用的入口：
 * - 资源库：来源页签「自部署 / MO云 / 本地」分别进入（见 features/library/source.ts）；
 * - 上传：跟随当前进来的云端来源选择链路；
 * - MO云 侧栏容量 / 通知：官方账号在线即显示。
 *
 * 仍有一部分窄槽位页面（首页概览、友链、设置、AI 生图等）只有一份数据位置，
 * 它们的后端按**站点优先**回落：站点已连接（含尚未读回的乐观态）→ 自部署；
 * 站点未连接 → MO云（官方账号登录是应用启动门禁，通常始终在线）。这个派生值就是
 * store 里的 `service`（也可按需通过 `resolveCloudService` 计算）。
 */

export type CloudService = 'self' | 'mo'

/**
 * 两朵云各自的连接态。
 *
 * `siteConnected` 用 `null` 表示「站点会话还没读回」——此时按已连接（自部署优先）处理，
 * 否则启动首帧会把实际连着站点的用户先判成 MO云（站点会话是本地读，通常只差一两帧）。
 */
export interface CloudServiceAvailability {
  siteConnected: boolean | null
  officialSignedIn: boolean
}

/** 两朵云都还没同步过登录态时的初值。 */
const DEFAULT_AVAILABILITY: CloudServiceAvailability = {
  siteConnected: null,
  officialSignedIn: false,
}

/**
 * 站点专属页面：没有站点会话时没有可用的后端，侧栏据此收起对应导航项，
 * 路由层（App.tsx 的 SiteOnlyRoute）据此把直接敲地址进来的访问落到解释页。
 *
 * /home 与 /friends 已接入云服务分派（概览卡片 / 友链管理在无站点会话时改走官网
 * /api/site/* 契约），因此不再算站点专属；资源库内的上传面板按来源选择上传链路。
 */
export const SITE_ONLY_PATHS: ReadonlySet<string> = new Set<string>(['/storage'])

/** 没有站点会话时的落点：MO云 的云端资源库（自部署云端此时不可用）。 */
export const CLOUD_SERVICE_FALLBACK_PATH = '/library?source=mo-cloud'

/** 某朵云当前是否可用：自部署看站点会话，MO云 看官方账号。 */
export function isCloudServiceAvailable(
  service: CloudService,
  availability: CloudServiceAvailability,
): boolean {
  if (service === 'self') return availability.siteConnected !== false
  return availability.officialSignedIn
}

/**
 * 默认业务云服务（站点优先）：站点已连接 / 尚未读回 → `self`，站点明确未连接 → `mo`。
 * 用于只有一份数据位置的页面与未显式传入 service 的 API 调用。
 */
export function resolveCloudService(availability: CloudServiceAvailability): CloudService {
  return availability.siteConnected === false ? 'mo' : 'self'
}

interface CloudServiceState {
  /** 站点优先的默认云服务：窄槽位页面与未指定作用域的调用读它。 */
  service: CloudService
  availability: CloudServiceAvailability
  ready: boolean
  /** 同步两朵云的连接态（由 `useCloudServiceAvailability()` 喂入，应用内只挂一次）。 */
  syncAvailability: (next: CloudServiceAvailability) => void
}

export const useCloudService = create<CloudServiceState>((set, get) => ({
  service: 'self',
  availability: DEFAULT_AVAILABILITY,
  ready: false,

  syncAvailability: (next) => {
    const state = get()
    const unchanged =
      state.ready &&
      state.availability.siteConnected === next.siteConnected &&
      state.availability.officialSignedIn === next.officialSignedIn
    if (unchanged) return
    const service = resolveCloudService(next)
    const changed = service !== state.service
    set({ availability: next, service, ready: true })
    if (changed) {
      // 站点连接态翻转会改变默认后端（如断开站点 → 落到 MO云）：此前拿到的云端数据
      // 全部作废，跨窗口一起失效。
      invalidateCloudData('service-availability')
    }
  },
}))

/**
 * 把两朵云的连接态同步进 store。应用内挂一次（App.tsx 的 AppRoutes）。
 */
export function useCloudServiceAvailability(): void {
  const { isAuthenticated: siteConnected, isReady: siteReady } = useAuth()
  const { isAuthenticated: officialSignedIn } = useOfficialAuth()
  const syncAvailability = useCloudService((state) => state.syncAvailability)

  useEffect(() => {
    syncAvailability({
      // 站点会话还没读回时传 null（按已连接算），避免启动首帧把站点用户误判成 MO云。
      siteConnected: siteReady ? siteConnected : null,
      officialSignedIn,
    })
  }, [officialSignedIn, siteConnected, siteReady, syncAvailability])
}

/**
 * 云服务能力声明：UI 按能力渲染（而不是按服务身份写分支），
 * 使两朵云共用同一套组件。能力差异只应源于数据/接口的有无，
 * 官网补齐接口后把对应能力翻为 true 即可，UI 无需改动。
 */
export interface CloudServiceCapabilities {
  /** 照片类型（数字/胶片）筛选：依赖照片级胶片元数据，MO云 照片暂无。 */
  photoTypeFilter: boolean
}

const CLOUD_SERVICE_CAPABILITIES: Record<CloudService, CloudServiceCapabilities> = {
  self: { photoTypeFilter: true },
  mo: { photoTypeFilter: false },
}

export function cloudCapabilities(service: CloudService): CloudServiceCapabilities {
  return CLOUD_SERVICE_CAPABILITIES[service]
}