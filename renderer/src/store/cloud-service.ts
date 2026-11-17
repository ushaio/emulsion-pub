import { useEffect } from 'react'
import { create } from 'zustand'
import { Events } from '@wailsio/runtime'
import {GetCloudService, SetCloudService} from '@/../bindings/mo-gallery-desktop/app'
import { useAuth } from '@/contexts/AuthContext'
import { useOfficialAuth } from '@/contexts/OfficialAuthContext'
import { invalidateCloudData } from '@/lib/cache/cloud-data-invalidation'

/**
 * 云端入口用哪一个云服务：
 * - `self` 自部署站点（现有链路：Go 代理到站点 /api/admin/*，需站点登录）；
 * - `mo`   MO云（官网 mo-gallery-offical 的 /api/cloud/*，需官方账号登录）。
 *
 * 本模块是云服务状态的**唯一权威入口**，三件事都收敛在这里：
 * - `preference` 用户偏好，落在 Go 配置（config.Config.Cloud.Service）里，只有用户
 *   主动切换才会改写；
 * - `availability` 两朵云的登录态：`self` 要站点会话、`mo` 要官方账号，由
 *   `useCloudServiceAvailability()` 从两个 AuthContext 同步进来；
 * - `service` **有效云服务** = 偏好可用就用偏好，偏好不可用而另一朵云可用时落到
 *   另一朵（见 `resolveCloudService`）。
 *
 * 消费方（侧栏开关、头像菜单、路由门禁、`lib/api/desktop-library` 的分派）一律只读
 * `service`，不再各自拿 `isAuthenticated` 去推「现在算哪朵云」——否则断开自部署站点
 * 后会出现「开关还停在自部署、路由却把人弹去 /connect、资源库又悄悄回落本地」这种
 * 各处各判一套的分裂状态。
 *
 * 断开站点**不改写偏好**：站点接回来后有效值自动回到自部署。
 */

export type CloudService = 'self' | 'mo'

/**
 * 两朵云各自的可用性。
 *
 * `siteConnected` 用 `null` 表示「站点会话还没读回」——此时按可用处理，否则启动
 * 首帧会把偏好自部署的用户误判成 MO云（站点会话是本地读，通常只差一两帧）。
 */
export interface CloudServiceAvailability {
  siteConnected: boolean | null
  officialSignedIn: boolean
}

/** 两朵云都还没同步过登录态时的初值：站点会话未知（按可用算），官方账号按在线算。 */
const DEFAULT_AVAILABILITY: CloudServiceAvailability = {
  siteConnected: null,
  officialSignedIn: true,
}

/**
 * 云服务切换的跨窗口通知：主窗口切换后广播，设置窗口等独立 webview
 * 据此重新 hydrate（它们的 zustand 内存状态与本窗口不共享）。
 * 权威取值仍在 Go 配置，事件只当通知用，不携带业务数据。
 */
export const CLOUD_SERVICE_CHANGED_EVENT = 'cloud-service:changed'

/** Go 侧 SetCloudService 拒绝切换时返回的哨兵字符串（services.ErrCloudServiceLoginRequired）。 */
export const CLOUD_SERVICE_LOGIN_REQUIRED = 'CLOUD_LOGIN_REQUIRED'

/**
 * 只服务自部署站点的路由：MO云 模式下它们没有可用的后端，侧栏据此收起对应导航项，
 * 路由层（App.tsx 的 SiteOnlyRoute）据此把直接敲地址进来的访问落到解释页。
 *
 * /home 与 /friends 已接入云服务分派（概览卡片 / 友链管理在 MO云 模式下改走官网
 * /api/site/* 契约），因此不再算站点专属；/upload 也不在其中——它在 MO云 模式下
 * 换成直传云相册的上传面板。
 *
 * /storage（存储整理）在：它整理的是自部署站点的存储源，MO云 侧没有对应物，侧栏
 * （Sidebar 的 MO_CLOUD_HIDDEN_PATHS）本来就把它收起；列在这里是为了让直接敲
 * /storage 进来的访问落到解释页，而不是被 AuthenticatedRoute 弹去 /connect。
 */
export const SITE_ONLY_PATHS: ReadonlySet<string> = new Set<string>(['/storage'])

/** 从站点专属页面被切走后，把用户带到的落点（资源库的云端页签）。 */
export const CLOUD_SERVICE_FALLBACK_PATH = '/library?source=cloud'

/** Go/Wails 桥接启动耗时不确定，与 AuthContext 相同的退避重试节奏。 */
const HYDRATE_RETRY_DELAYS_MS = [300, 900, 1800, 3000]

function normalizeCloudService(value: unknown): CloudService {
  return value === 'mo' ? 'mo' : 'self'
}

function otherCloudService(service: CloudService): CloudService {
  return service === 'mo' ? 'self' : 'mo'
}

/** 某朵云当前是否可用：自部署看站点会话，MO云 看官方账号。 */
export function isCloudServiceAvailable(
  service: CloudService,
  availability: CloudServiceAvailability,
): boolean {
  if (service === 'self') return availability.siteConnected !== false
  return availability.officialSignedIn
}

/**
 * 有效云服务：偏好可用就用偏好；偏好不可用而另一朵云可用时落到另一朵；
 * 两朵都不可用（例如官方账号也掉线）时保留偏好，免得状态在两端来回跳。
 */
export function resolveCloudService(
  preference: CloudService,
  availability: CloudServiceAvailability,
): CloudService {
  if (isCloudServiceAvailable(preference, availability)) return preference
  const fallback = otherCloudService(preference)
  return isCloudServiceAvailable(fallback, availability) ? fallback : preference
}

interface CloudServiceState {
  /** 有效云服务：所有消费方读它。 */
  service: CloudService
  /** 用户偏好（Go 配置里的原值）；断开站点不会改写它。 */
  preference: CloudService
  availability: CloudServiceAvailability
  /** Go 侧的取值是否已读回；未就绪时不要按「自部署」去锁 UI。 */
  ready: boolean
  /** 启动时读回 Go 配置里的取值（幂等，可重复调用）。 */
  hydrate: (options?: { invalidateOnChange?: boolean }) => Promise<void>
  /**
   * 切换云服务。返回 false 表示被拒绝（通常是未登录官方账号），
   * 此时 store 保持原值，由调用方决定是弹登录表单还是提示原因。
   */
  setService: (next: CloudService) => Promise<boolean>
  /**
   * 同步两朵云的登录态（由 `useCloudServiceAvailability()` 喂入，应用内只挂一次）。
   * 有效云服务因此改判时清空云端数据并按新云重拉。
   */
  syncAvailability: (next: CloudServiceAvailability) => void
}

export const useCloudService = create<CloudServiceState>((set, get) => ({
  service: 'self',
  preference: 'self',
  availability: DEFAULT_AVAILABILITY,
  ready: false,

  hydrate: async (options) => {
    for (let attempt = 0; attempt <= HYDRATE_RETRY_DELAYS_MS.length; attempt += 1) {
      try {
        const preference = normalizeCloudService(await GetCloudService())
        // 读回后有效取值与当前不同，说明云上下文真的变了：清空云端数据并按新云重拉。
        // 不能加 ready 前置条件 —— webview 可能直接开在 /home 或 /library?source=cloud 上，
        // 页面已经用默认的 self 取过数；若等 ready 才失效，Go 配置为 mo 时会留下
        // 自部署数据继续渲染。取值没变（含读回仍是 self）时什么都不做。
        //
        // 失效只作用于本窗口（broadcast: false）：每个窗口各自读 Go 配置 hydrate，
        // 跨窗口失效统一由用户主动切换时的 localStorage 广播负责；否则设置窗口挂载
        // 时反向让主窗口多失效一轮。
        //
        // 设置窗口的事件型 hydrate 传 invalidateOnChange: false：主窗口切换时已经用
        // localStorage 广播失效过一次，本窗口再失效一次会让同一页面（如评论列表）跑两轮。
        const previousService = get().service
        const service = resolveCloudService(preference, get().availability)
        set({ preference, service, ready: true })
        if (previousService !== service && options?.invalidateOnChange !== false) {
          invalidateCloudData('service-hydrated', { broadcast: false })
        }
        return
      } catch {
        if (attempt === HYDRATE_RETRY_DELAYS_MS.length) break
        await new Promise((resolve) => setTimeout(resolve, HYDRATE_RETRY_DELAYS_MS[attempt]))
      }
    }
    // 桥接始终不可用（例如在浏览器里跑前端）时按自部署站点放行，
    // 免得把整个 UI 卡在一个读不出取值的状态上。
    set({ ready: true })
  },

  setService: async (next) => {
    const before = get()
    if (next === before.service && next === before.preference) return true

    if (next === 'self') {
      // 回落自部署站点不需要官方会话，先改内存再落盘：即使写配置失败，
      // 界面也已经从「MO云」这一侧退出，不会停在取不到 token 的状态。
      //
      // 站点会话不在时这里只改偏好，有效值仍由 resolveCloudService 兜成 MO云；
      // 调用方（云服务开关 / 站点专属解释页）据此引导用户去连接站点，站点接回来
      // 之后有效值会自动回到自部署。
      const service = resolveCloudService('self', before.availability)
      set({ preference: 'self', service, ready: true })
      if (service !== before.service) {
        invalidateCloudData('service-switched')
        void Events.Emit(CLOUD_SERVICE_CHANGED_EVENT, service).catch(() => undefined)
      }
      await SetCloudService('self').catch(() => undefined)
      return true
    }

    try {
      const preference = normalizeCloudService(await SetCloudService('mo'))
      const service = resolveCloudService(preference, get().availability)
      set({ preference, service, ready: true })
      if (service !== before.service) {
        invalidateCloudData('service-switched')
        void Events.Emit(CLOUD_SERVICE_CHANGED_EVENT, service).catch(() => undefined)
      }
      return service === 'mo'
    } catch {
      // 被 Go 拒绝（通常是未登录官方账号）：云服务未变，不能动任何数据。
      return false
    }
  },

  syncAvailability: (next) => {
    const state = get()
    if (
      state.availability.siteConnected === next.siteConnected &&
      state.availability.officialSignedIn === next.officialSignedIn
    ) {
      return
    }
    const service = resolveCloudService(state.preference, next)
    const changed = service !== state.service
    set({ availability: next, service })
    if (changed) {
      // 登录态把有效云服务改判了（典型：断开自部署站点 → 落到 MO云）：偏好没动，
      // 但云上下文变了，此前拿到的云端数据全部作废，跨窗口一起失效。
      invalidateCloudData('service-availability')
    }
  },
}))

/**
 * 把两朵云的登录态同步进 store。应用内挂一次（App.tsx 的 AppRoutes）。
 *
 * 两个 AuthContext 各自只关心自己的会话，本模块只关心「有效云服务是什么」；
 * 这里是前者喂给后者的唯一接线处，别处不要再各自用 `isAuthenticated` 去推云服务。
 */
export function useCloudServiceAvailability(): void {
  const { isAuthenticated: siteConnected, isReady: siteReady } = useAuth()
  const { isAuthenticated: officialSignedIn } = useOfficialAuth()
  const syncAvailability = useCloudService((state) => state.syncAvailability)

  useEffect(() => {
    syncAvailability({
      // 站点会话还没读回时传 null（按可用算），避免启动首帧把偏好自部署的用户误判成 MO云。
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

/** 切换被拒绝是否因为「还没登录官方账号」。 */
export function isCloudServiceLoginRequired(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return message.includes(CLOUD_SERVICE_LOGIN_REQUIRED)
}
