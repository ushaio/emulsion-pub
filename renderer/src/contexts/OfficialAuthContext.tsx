import { invalidateCloudData, onCloudAuthFailure, resetCloudAuthFailureLatch } from '@/lib/cache/cloud-data-invalidation'
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'

import { loadOfficialSession, setOfficialToken, type OfficialSession } from '@/lib/official/cloud-session'
import {GetOfficialAuthState, GetOfficialSession, OfficialLogout} from '@/../bindings/mo-gallery-desktop/app'

export interface OfficialUser {
  id: string
  username: string
  role: string
}

/**
 * 「上次登录的官方账号」本地缓存，只存 id / username / role，**不含 token**
 * （token 始终只以密文留在 Go 配置里）。
 *
 * 它存在的唯一目的是给启动提供乐观初值：首帧就能判断「已登录 / 未登录」，
 * 不必等 Go 侧校验（有 token 时那次校验要请求官网 /api/auth/me，断网时最长
 * 要 10 秒），因此刷新时不会出现整屏 Loading，也不会先闪一帧登录页。
 * 与站点会话的 localStorage `mo-gallery-user` 是同一范式（见 AuthContext）。
 */
const OFFICIAL_USER_KEY = 'mo-gallery-official-user'

function readStoredOfficialUser(): OfficialUser | null {
  try {
    const raw = localStorage.getItem(OFFICIAL_USER_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as OfficialUser | null
    return parsed && typeof parsed.username === 'string' ? parsed : null
  } catch {
    return null
  }
}

function writeStoredOfficialUser(user: OfficialUser | null) {
  try {
    if (user) localStorage.setItem(OFFICIAL_USER_KEY, JSON.stringify(user))
    else localStorage.removeItem(OFFICIAL_USER_KEY)
  } catch {
    // 隐私模式等写不进 localStorage 时静默跳过：缓存只是首屏乐观初值，
    // 缺失时照常走 Go 侧校验，只是首帧会短暂按未登录渲染。
  }
}

export interface OfficialAuthStateInfo {
  logged_in: boolean
  base_url: string
  username: string
  remember_login: boolean
  /** 上次勾选「记住登录」时保存的账号名；退出登录后仍在，登录表单据此回填。 */
  saved_username?: string
  /** 保存的账号密码（Go 侧解密后回传）；没保存时为空串。 */
  saved_password?: string
}

interface OfficialAuthContextType {
  user: OfficialUser | null
  baseUrl: string
  cloudScope: string
  isAuthenticated: boolean
  /**
   * 官方会话启动校验是否完成。
   *
   * 不再用作启动门禁（App.tsx 曾以它渲染整屏 Loading）：首帧的登录态取自
   * 上面的本地缓存，这里只表示「后台校正跑完了」。
   */
  isReady: boolean
  login: (user: OfficialUser) => void
  logout: () => Promise<void>
}

const OfficialAuthContext = createContext<OfficialAuthContextType | null>(null)

// Go/Wails 桥接启动耗时不确定，与 AuthContext 相同的退避重试节奏。
const RESTORE_RETRY_DELAYS_MS = [300, 900, 1800, 3000]

export function OfficialAuthProvider({ children }: { children: ReactNode }) {
  // 首帧就用本地缓存的官方账号渲染（乐观放行），后台校验再校正/清除，
  // 这样刷新时不会为一屏 Loading 或一帧登录页停顿。
  const [user, setUser] = useState<OfficialUser | null>(readStoredOfficialUser)
  const [baseUrl, setBaseUrl] = useState('')
  const [cloudScope, setCloudScope] = useState('')
  const [isReady, setIsReady] = useState(false)

  useEffect(() => {
    let cancelled = false
    let retryTimer: ReturnType<typeof setTimeout> | undefined

    const scheduleRetry = (attempt: number) => {
      const delay = RESTORE_RETRY_DELAYS_MS[Math.min(attempt, RESTORE_RETRY_DELAYS_MS.length - 1)]
      retryTimer = setTimeout(() => {
        void tryRestore(attempt + 1)
      }, delay)
    }

    const tryRestore = async (attempt: number) => {
      try {
        const state = (await GetOfficialAuthState()) as unknown as OfficialAuthStateInfo
        if (cancelled) return
        setBaseUrl(state.base_url || '')
        if (state.logged_in) {
          // 断网宽限场景 Go 只能回传缓存用户名（没勾「记住登录」时甚至没有
          // 用户名），所以 username 允许为空、id/role 沿用本地缓存，
          // 不能因为回传不全就把用户当成未登录踢回登录页。
          const cached = readStoredOfficialUser()
          const nextUser: OfficialUser = {
            id: cached?.id ?? '',
            username: state.username || cached?.username || '',
            role: cached?.role ?? '',
          }
          setUser(nextUser)
          writeStoredOfficialUser(nextUser)
        } else {
          // 未登录 / token 已被官网判定失效（Go 侧已清 token）：
          // 一并清掉乐观缓存，路由会自然回落到登录页。
          // 此前本地还有乐观用户 → 这是一次真实的会话失效，云端数据要统一作废。
          if (readStoredOfficialUser()) invalidateCloudData('session-invalid')
          setUser(null)
          writeStoredOfficialUser(null)
        }
        setIsReady(true)
      } catch {
        // 桥接尚未就绪时退避重试；重试耗尽后按当前缓存放行，
        // 避免开发模式（无 Wails 环境）一直被当成未登录。
        if (cancelled) return
        if (attempt >= RESTORE_RETRY_DELAYS_MS.length - 1) {
          setIsReady(true)
          return
        }
        scheduleRetry(attempt)
      }
    }

    void tryRestore(0)

    return () => {
      cancelled = true
      if (retryTimer) clearTimeout(retryTimer)
    }
  }, [])

  // MO 会话失效（401 / SESSION_CHANGED）时官方 token 已不可用：丢弃本地会话镜像，
  // isAuthenticated 变 false 后现成的门禁会把页面切到未登录态（资源库回落本地源、
  // 照片日志回落草稿、设置页按能力收敛），不会继续渲染上一朵云 / 已过期的内容。
  // 刻意不调 OfficialLogout()（token 已废，再请求只会又 401），也不复位闩锁
  // （复位会把「一次失效只触发一轮」的保证打开，重新登录成功时才复位）。
  useEffect(() => onCloudAuthFailure(() => {
    setCloudScope('')
    setOfficialToken(null)
    writeStoredOfficialUser(null)
    setUser(null)
  }), [])

  const login = useCallback((nextUser: OfficialUser) => {
    setCloudScope('')
    // 重新登录会轮换 cloud_scope（sha256(base+token)），所有带旧 scope 的
    // /__mo-cloud 代理地址全部失效——必须统一失效全部云端数据（含概览里的
    // recentPhotos 代理地址），否则首页照片 404，直到手动刷新。
    resetCloudAuthFailureLatch()
    invalidateCloudData('session-changed')
    writeStoredOfficialUser(nextUser)
    setUser(nextUser)
  }, [])

  const logout = useCallback(async () => {
    setCloudScope('')
    setOfficialToken(null)
    resetCloudAuthFailureLatch()
    invalidateCloudData('session-changed')
    writeStoredOfficialUser(null)
    await OfficialLogout().catch(() => undefined)
    setUser(null)
  }, [])

  /**
   * 把「已持久化的官方服务器地址」取回上下文。
   *
   * 地址的权威副本在 Go 配置里（official.base_url）：登录 / 注册成功时，登录表单里填的
   * 地址会被 Go 写回配置，而本上下文的 baseUrl 只在 App 启动时取过一次。登录后不同步的话，
   * 退出登录时登录表单重新挂载只能拿到启动时那份旧快照（拿不到则退回组件里的字面默认值），
   * 表现成「退出登录后地址变回默认」；更糟的是表单里那个值会被下一次登录当成用户输入写回
   * 配置，把真正配置的地址覆盖掉。
   */
  const syncBaseUrl = useCallback(async () => {
    try {
      // 只读地址，不碰 token —— token 的内存副本由下面那个 effect 统一维护，
      // 两件事分开做，避免同一份状态被两处并发写。
      const session = (await GetOfficialSession()) as unknown as OfficialSession | null
      const next = (session?.base_url ?? '').trim()
      if (next) setBaseUrl(next)
    } catch {
      // 桥接尚未就绪时保留旧值：登录表单另有本地默认值兜底，不因一次读失败卡住门禁。
    }
  }, [])

  // 登录 / 注册 / 退出登录都会走到这里。退出时也必须重新取一次：登录表单此时才挂载，
  // 它的初值就取自这里。
  useEffect(() => {
    void syncBaseUrl()
  }, [user, syncBaseUrl])

  // 官方 token 平时只在 Go 侧以密文存在（official.token）；上下文一变就把它取回内存，
  // 供 MO云 接口调用（lib/official/cloud.ts）使用 —— 它不进 localStorage。
  useEffect(() => {
    let cancelled = false
    if (user) {
      void loadOfficialSession().then(session => {
        if (!cancelled) setCloudScope(session?.cloud_scope ?? '')
      })
    } else {
      setOfficialToken(null)
      setCloudScope('')
    }
    return () => { cancelled = true }
  }, [user])

  return (
    <OfficialAuthContext.Provider value={{
      user,
      baseUrl,
      cloudScope,
      isAuthenticated: !!user,
      isReady,
      login,
      logout,
    }}>
      {children}
    </OfficialAuthContext.Provider>
  )
}

export function useOfficialAuth() {
  const ctx = useContext(OfficialAuthContext)
  if (!ctx) throw new Error('useOfficialAuth must be used within OfficialAuthProvider')
  return ctx
}
