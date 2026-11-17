import {GetSiteSession} from '@/../bindings/mo-gallery-desktop/app'

/** Go 侧 GetSiteSession 的返回结构（app.go）。 */
export interface SiteSession {
  login_url?: string
  base_url?: string
  remember_login?: boolean
  token?: string
}

/**
 * 站点会话 token 只存在两处：Go 配置里的密文（api.token，AES-256-GCM）与这里的内存缓存。
 * 前端不再把它写进 localStorage —— 需要 token 的调用方走 getSiteToken()。
 */
let memoryToken: string | null = null

/** 会话建立 / 清除时同步内存缓存（AuthContext 维护）。 */
export function setSiteToken(token: string | null | undefined) {
  const value = typeof token === 'string' ? token.trim() : ''
  memoryToken = value ? value : null
}

/** 直接向 Go 取当前站点会话；桥接尚未就绪时返回 null，由调用方决定是否重试。 */
export async function loadSiteSession(): Promise<SiteSession | null> {
  try {
    const session = (await GetSiteSession()) as SiteSession | null
    if (!session) return null
    setSiteToken(session.token)
    return session
  } catch {
    return null
  }
}

/** 取站点 token（内存优先，未命中时向 Go 取一次）。未连接站点时返回 null。 */
export async function getSiteToken(): Promise<string | null> {
  if (memoryToken) return memoryToken
  await loadSiteSession()
  return memoryToken
}
