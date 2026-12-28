import {GetOfficialSession} from '@/../bindings/mo-gallery-desktop/app'

/** Go 侧 GetOfficialSession 的返回结构（app.go）。 */
export interface OfficialSession {
  base_url?: string
  username?: string
  logged_in?: boolean
  cloud_scope?: string
  token?: string
}

/**
 * 官方账号 token 只存在两处：Go 配置里的密文（official.token，AES-256-GCM）与
 * 这里的内存缓存。前端不再把它写进 localStorage —— 需要 token 的调用方走
 * getOfficialToken()，与站点会话（lib/session/site-session.ts）保持同一套规矩。
 */
let memoryToken: string | null = null

/** 会话建立 / 清除时同步内存缓存（OfficialAuthContext 维护）。 */
export function setOfficialToken(token: string | null | undefined) {
  const value = typeof token === 'string' ? token.trim() : ''
  memoryToken = value ? value : null
}

/** 直接向 Go 取当前官方会话；桥接尚未就绪时返回 null，由调用方决定是否重试。 */
export async function loadOfficialSession(): Promise<OfficialSession | null> {
  try {
    const session = (await GetOfficialSession()) as unknown as OfficialSession | null
    if (!session) return null
    setOfficialToken(session.token)
    return session
  } catch {
    return null
  }
}

/** 取官方账号 token（内存优先，未命中时向 Go 取一次）。未登录官方账号时返回 null。 */
export async function getOfficialToken(): Promise<string | null> {
  if (memoryToken) return memoryToken
  await loadOfficialSession()
  return memoryToken
}

/**
 * MO云 接口根地址：以官方会话里的 base_url 为准（与登录时写入配置的地址同源，
 * 因此不会出现「登录在 A 站、云相册读 B 站」的错位）。
 */
export async function getOfficialBaseUrl(): Promise<string> {
  const session = await loadOfficialSession()
  const base = (session?.base_url ?? '').trim()
  if (!base) throw new Error('MO 服务器地址未配置')
  return base.replace(/\/+$/, '')
}
